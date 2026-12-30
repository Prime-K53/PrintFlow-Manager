/**
 * PrintFlow Manager — Part A (Resume Cancelled Subscription) &
 * Part B Guard / Rounding / Stacked Prepaid / Price Change / Reversal Tests.
 *
 * Covers:
 *   1. Active paid tenant cancels at period end -> resumes before period ends:
 *      - chargedAmount === '0.00', no new invoices created
 *      - exact period dates (start, end, grace) and plan/cycle untouched (never extended)
 *      - CANCELLATION_WITHDRAWN audit event & subscription_resumed notification queued
 *      - renewal invoicing is re-enabled and creates exactly 1 renewal invoice (never duplicated)
 *   2. Renewal invoice issued BEFORE cancel -> cancel -> resume -> renewal sweep -> still 1 invoice
 *   3. Trial tenant cancels -> resumes before trialEndsAt -> trialEndsAt untouched, renewalInvoicingEnabled=false
 *   4. After period ends (both unsynced active+cancelAtPeriodEnd AND synced cancelled):
 *      - POST /api/subscriptions/resume returns 409 PERIOD_ENDED_NEW_PURCHASE_REQUIRED
 *      - Normal new purchase invoice ('new') succeeds afterward
 *   5. Platform-admin immediate cancel before period end -> 409 ADMIN_CANCELLED_REQUIRES_REVIEW
 *   6. Suspended subscription -> 409 SUBSCRIPTION_SUSPENDED
 *   7. Idempotency replay (same key + same payload) -> idempotentReplay: true, no duplicate audit/notification;
 *      different payload with same key -> 409 IDEMPOTENCY_KEY_REUSED;
 *      not scheduled for cancellation -> 409 NOT_SCHEDULED_FOR_CANCELLATION
 *   8. Security & tenant isolation:
 *      - Unauthenticated -> 401
 *      - Non-owner delegated Billing Admin -> 403
 *      - Cross-company param -> rejected; Tenant B cannot affect Tenant A
 *   9. Rounding (HALF_UP minor units), several stacked prepaid periods, price change between periods:
 *      - Part B stays blocked with 409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW (no invoice created)
 *  10. Reversal of one payment (maker-checker) in a multi-period prepaid scenario
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  activateOrRenewSubscription,
  addCalendarMonths,
  calculateUpgradeProration,
  checkPrepaidUpgradeMetadataValid,
  createStandardSubscriptionInvoice,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  hasPrepaidFuturePeriod,
  platformCancelSubscription,
  platformSuspendSubscription,
  resumeCancelledSubscription,
  setBillingAdmin,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { recordPriceVersion, resolveEffectivePrice } from '../../src/server/services/subscriptionPricingService.ts';
import { runScheduledRenewalInvoicingForCompany } from '../../src/server/services/subscriptionRenewalService.ts';
import {
  decidePaymentReversal,
  requestPaymentReversal,
} from '../../src/server/services/subscriptionSettlementService.ts';
import { hasEntitlement, resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
  };
}

async function main() {
  console.log('Running Part A Resume & Prepaid Guard / Rounding / Price-Change / Reversal Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await loginAdmin(srv.baseUrl);
    const { adminId, checkerAdminId } = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Part A test maker');
      await seedTestSellerProfile(tx, id);

      // Create second platform admin strictly for maker-checker reversal approval.
      const u2 = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, is_active)
         VALUES ('parta_checker', 'parta_checker@example.test', 'unused-test-hash', 'Checker Admin', TRUE)
         RETURNING id`
      );
      const checkerId = Number(u2.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, checkerId, 'Part A test checker');
      return { adminId: id, checkerAdminId: checkerId };
    });

    // Configure disposable test plan prices via versioned pricing (Silver 50k / Gold 100k MWK monthly)
    const testNow = new Date();
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      const gold = (await getPlanBySlug(tx, 'gold'))!;
      const diamond = (await getPlanBySlug(tx, 'diamond'))!;

      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'silver',
        planId: silver.id,
        planDisplayName: silver.displayName,
        billingCycle: 'monthly',
        unitPrice: '50000.00',
        currency: 'MWK',
        reason: 'Test setup',
        actor: { userId: adminId, username: 'admin' },
        now: testNow,
      });
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'gold',
        planId: gold.id,
        planDisplayName: gold.displayName,
        billingCycle: 'monthly',
        unitPrice: '100000.00',
        currency: 'MWK',
        reason: 'Test setup',
        actor: { userId: adminId, username: 'admin' },
        now: testNow,
      });
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'diamond',
        planId: diamond.id,
        planDisplayName: diamond.displayName,
        billingCycle: 'monthly',
        unitPrice: '250000.00',
        currency: 'MWK',
        reason: 'Test setup',
        actor: { userId: adminId, username: 'admin' },
        now: testNow,
      });
      await tx.query(`
        UPDATE subscription_plans
           SET monthly_price = CASE slug WHEN 'silver' THEN 50000.00 WHEN 'gold' THEN 100000.00 WHEN 'diamond' THEN 250000.00 END,
               annual_price  = CASE slug WHEN 'silver' THEN 500000.00 WHEN 'gold' THEN 1000000.00 WHEN 'diamond' THEN 2500000.00 END
         WHERE slug IN ('silver', 'gold', 'diamond')
      `);
    });

    const createTenant = async (slug: string) => {
      const raw = createCookieClient(srv.baseUrl);
      const reg = await wrapClient(raw).post('/api/auth/register', {
        username: `pa_${slug}`,
        email: `pa_${slug}@example.test`,
        displayName: `PA ${slug}`,
        password: 'StrongPassword!123',
        companyName: `PA Press ${slug}`,
      });
      assert.equal(reg.status, 201, reg.text);
      const client = wrapClient(raw);
      const login = await client.post('/api/auth/login', {
        username: `pa_${slug}`,
        password: 'StrongPassword!123',
      });
      assert.equal(login.status, 200, login.text);
      const ids = await db.withSystemDb(async tx => {
        const r = await tx.query<{ company_id: number; id: number }>(
          `SELECT cm.company_id, u.id
             FROM users u
             JOIN company_memberships cm ON cm.user_id = u.id
            WHERE u.username = $1 LIMIT 1`,
          [`pa_${slug}`]
        );
        return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
      });
      const ev = await client.post('/api/subscriptions/payments/evidence', {
        originalName: `receipt-${slug}.pdf`,
        contentType: 'application/pdf',
        contentBase64: Buffer.from(`%PDF-1.4\nPrintFlow PartA ${slug}\n`).toString('base64'),
      });
      assert.equal(ev.status, 201, ev.text);
      return { client, ...ids, evidenceId: Number(ev.data.evidence.id), username: `pa_${slug}` };
    };

    const payAndApprove = async (
      tenant: { companyId: number; userId: number; evidenceId: number; username: string },
      invoiceId: number,
      amountPaid: string,
      ref: string,
      now?: Date
    ) => {
      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: tenant.companyId,
          invoiceId,
          paymentMethod: 'bank_transfer',
          paymentReference: ref,
          amountPaid,
          paidOn: new Date().toISOString().slice(0, 10),
          evidenceStoredFileId: tenant.evidenceId,
          actor: { userId: tenant.userId, username: tenant.username, scope: 'owner' },
        })
      );
      const verified = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: Number(pay.id),
          decision: 'approve',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      return { submissionId: Number(pay.id), verified };
    };

    // ── 1. Active paid tenant cancels & resumes before period end (HTTP + DB) ──
    const tA = await createTenant('active_resume');
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      await activateOrRenewSubscription(tx, {
        companyId: tA.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: new Date(),
      });
    });

    const beforeCancel = await db.withSystemDb(tx => getCompanySubscription(tx, tA.companyId));
    assert.ok(beforeCancel);
    const invCountBefore = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`,
        [tA.companyId]
      );
      return Number(r.rows[0].cnt);
    });

    const cancelRes = await tA.client.post('/api/subscriptions/cancel', { reason: 'Testing pause' });
    assert.equal(cancelRes.status, 200, cancelRes.text);
    assert.equal(cancelRes.data.subscription.cancelAtPeriodEnd, true);

    // Unauthenticated rejected (401)
    const anon = wrapClient(createCookieClient(srv.baseUrl));
    const anonRes = await anon.post('/api/subscriptions/resume', {});
    assert.equal(anonRes.status, 401);

    // Renewal sweep while cancelled MUST skip
    const periodEnd = new Date(beforeCancel.currentPeriodEnd!);
    const fiveDaysBeforeEnd = new Date(periodEnd.getTime() - 5 * 24 * 60 * 60 * 1000);
    const sweepWhileCancelled = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tA.companyId, { now: fiveDaysBeforeEnd, leadDays: 7 })
    );
    assert.equal(sweepWhileCancelled.action, 'skipped_cancelled');

    // Resume via API with Idempotency-Key
    const idemKey = 'resume-key-tA-001';
    const resumeRes = await tA.client.post(
      '/api/subscriptions/resume',
      { reason: 'Changed mind' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(resumeRes.status, 200, resumeRes.text);
    assert.equal(resumeRes.data.idempotentReplay, false);
    assert.equal(resumeRes.data.renewalInvoicingEnabled, true);
    assert.equal(resumeRes.data.chargedAmount, '0.00');
    assert.equal(resumeRes.data.subscription.cancelAtPeriodEnd, false);
    assert.equal(resumeRes.data.subscription.currentPeriodStart, beforeCancel.currentPeriodStart);
    assert.equal(resumeRes.data.subscription.currentPeriodEnd, beforeCancel.currentPeriodEnd);
    assert.equal(resumeRes.data.subscription.graceEndsAt, beforeCancel.graceEndsAt);
    assert.equal(resumeRes.data.subscription.planId, beforeCancel.planId);
    assert.equal(resumeRes.data.subscription.billingCycle, beforeCancel.billingCycle);

    // No new invoices created by resume itself
    const invCountAfterResume = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`,
        [tA.companyId]
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(invCountAfterResume, invCountBefore);

    // Idempotent replay with same key & same payload -> idempotentReplay: true, no extra audit event
    const replayRes = await tA.client.post(
      '/api/subscriptions/resume',
      { reason: 'Changed mind' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(replayRes.status, 200, replayRes.text);
    assert.equal(replayRes.data.idempotentReplay, true);
    assert.equal(replayRes.data.chargedAmount, '0.00');

    const auditAndNotif = await db.withSystemDb(async tx => {
      const a = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
          WHERE company_id = $1 AND event_type = 'CANCELLATION_WITHDRAWN'`,
        [tA.companyId]
      );
      const n = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_notification_outbox
          WHERE company_id = $1 AND event_type = 'subscription_resumed'`,
        [tA.companyId]
      );
      return { auditCount: Number(a.rows[0].cnt), notifCount: Number(n.rows[0].cnt) };
    });
    assert.equal(auditAndNotif.auditCount, 1);
    assert.equal(auditAndNotif.notifCount, 1);

    // Reusing same key with different payload -> 409 IDEMPOTENCY_KEY_REUSED
    const reusedRes = await tA.client.post(
      '/api/subscriptions/resume',
      { reason: 'Different reason' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(reusedRes.status, 409, reusedRes.text);
    assert.equal(reusedRes.data.code, 'IDEMPOTENCY_KEY_REUSED');

    // Calling resume again with a new key when not scheduled -> 409 NOT_SCHEDULED_FOR_CANCELLATION
    const alreadyActiveRes = await tA.client.post(
      '/api/subscriptions/resume',
      {},
      { 'Idempotency-Key': 'resume-key-tA-002' }
    );
    assert.equal(alreadyActiveRes.status, 409, alreadyActiveRes.text);
    assert.equal(alreadyActiveRes.data.code, 'NOT_SCHEDULED_FOR_CANCELLATION');

    // Re-cancelling and reusing old key -> 409 IDEMPOTENCY_KEY_REUSED (cannot withdraw a new cancel with old key)
    await tA.client.post('/api/subscriptions/cancel', { reason: 'Second cancel' });
    const oldKeyNewCancel = await tA.client.post(
      '/api/subscriptions/resume',
      { reason: 'Changed mind' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(oldKeyNewCancel.status, 409, oldKeyNewCancel.text);
    assert.equal(oldKeyNewCancel.data.code, 'IDEMPOTENCY_KEY_REUSED');

    // Resume again with fresh key -> succeeds
    const resumeAgain = await tA.client.post(
      '/api/subscriptions/resume',
      {},
      { 'Idempotency-Key': 'resume-key-tA-003' }
    );
    assert.equal(resumeAgain.status, 200, resumeAgain.text);

    // Now renewal sweep creates EXACTLY 1 renewal invoice; running again returns skipped_already_invoiced
    const sweep1 = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tA.companyId, { now: fiveDaysBeforeEnd, leadDays: 7 })
    );
    assert.equal(sweep1.action, 'created', JSON.stringify(sweep1));
    const sweep2 = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tA.companyId, { now: fiveDaysBeforeEnd, leadDays: 7 })
    );
    assert.equal(sweep2.action, 'skipped_already_invoiced');

    // ── 2. Renewal invoice created BEFORE cancel -> cancel -> resume -> sweep -> STILL 1 invoice ──
    const tPreInv = await createTenant('pre_inv_resume');
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      await activateOrRenewSubscription(tx, {
        companyId: tPreInv.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: new Date(),
      });
    });
    const subPre = (await db.withSystemDb(tx => getCompanySubscription(tx, tPreInv.companyId)))!;
    const sweepPreWindow = new Date(new Date(subPre.currentPeriodEnd!).getTime() - 4 * 24 * 60 * 60 * 1000);
    const createdBeforeCancel = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tPreInv.companyId, { now: sweepPreWindow, leadDays: 7 })
    );
    assert.equal(createdBeforeCancel.action, 'created');
    assert.equal((await tPreInv.client.post('/api/subscriptions/cancel', {})).status, 200);
    assert.equal((await tPreInv.client.post('/api/subscriptions/resume', {})).status, 200);
    const sweepAfterResume = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tPreInv.companyId, { now: sweepPreWindow, leadDays: 7 })
    );
    assert.equal(sweepAfterResume.action, 'skipped_already_invoiced');
    const renewalInvCount = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_invoices
          WHERE company_id = $1 AND invoice_type = 'renewal'`,
        [tPreInv.companyId]
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(renewalInvCount, 1);

    // ── 3. Trial tenant cancels & resumes before trialEndsAt ──
    const tTrial = await createTenant('trial_resume');
    const trialBefore = (await db.withSystemDb(tx => getCompanySubscription(tx, tTrial.companyId)))!;
    assert.equal(trialBefore.status, 'trial');
    assert.equal((await tTrial.client.post('/api/subscriptions/cancel', {})).status, 200);
    const trialResume = await tTrial.client.post('/api/subscriptions/resume', {});
    assert.equal(trialResume.status, 200, trialResume.text);
    assert.equal(trialResume.data.renewalInvoicingEnabled, false);
    assert.equal(trialResume.data.chargedAmount, '0.00');
    assert.equal(trialResume.data.subscription.trialEndsAt, trialBefore.trialEndsAt);
    assert.equal(trialResume.data.subscription.cancelAtPeriodEnd, false);

    // ── 4. Cross-tenant isolation & RBAC (non-owner billing admin refused 403) ──
    const tB = await createTenant('tenant_b');
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      await activateOrRenewSubscription(tx, {
        companyId: tA.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: new Date(),
      });
    });
    await tA.client.post('/api/subscriptions/cancel', {});
    // Tenant B trying to pass Tenant A's companyId must be rejected
    const crossRes = await tB.client.post(`/api/subscriptions/resume?companyId=${tA.companyId}`, {});
    assert.ok(crossRes.status === 400 || crossRes.status === 403, `Expected 400/403, got ${crossRes.status}`);
    // Confirm Tenant A is STILL cancelAtPeriodEnd=true
    const tAAfterCross = (await db.withSystemDb(tx => getCompanySubscription(tx, tA.companyId)))!;
    assert.equal(tAAfterCross.cancelAtPeriodEnd, true);

    // Delegated Billing Admin (non-owner) gets 403 on owner-only resume
    await db.withSystemDb(async tx => {
      const ba = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, password_hash, display_name, is_active)
         VALUES ('pa_ba_user', 'pa_ba@example.test', $1, 'BA User', TRUE)
         RETURNING id`,
        [
          (await tx.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE username = 'pa_active_resume'`)).rows[0].password_hash,
        ]
      );
      const baId = Number(ba.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
         VALUES ($1, $2, 'Bookkeeper', TRUE, TRUE)`,
        [tA.companyId, baId]
      );
      await setBillingAdmin(tx, {
        companyId: tA.companyId,
        targetUserId: baId,
        active: true,
        actor: { userId: tA.userId, username: tA.username, scope: 'owner' },
      });
    });
    const baClient = wrapClient(createCookieClient(srv.baseUrl));
    const baLogin = await baClient.post('/api/auth/login', {
      username: 'pa_ba_user',
      password: 'StrongPassword!123',
    });
    assert.equal(baLogin.status, 200, baLogin.text);
    const baResume = await baClient.post('/api/subscriptions/resume', {});
    assert.equal(baResume.status, 403, baResume.text);

    // ── 5. After period ends -> resume refused (409 PERIOD_ENDED_NEW_PURCHASE_REQUIRED) & new purchase allowed ──
    const tExpired = await createTenant('after_period_end');
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      await activateOrRenewSubscription(tx, {
        companyId: tExpired.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: new Date(),
      });
      // Backdate period into the past with cancel_at_period_end = TRUE (unsynced DB status still 'active')
      await tx.query(
        `UPDATE subscriptions
            SET cancel_at_period_end = TRUE,
                current_period_start = NOW() - INTERVAL '40 days',
                current_period_end   = NOW() - INTERVAL '10 days',
                grace_ends_at        = NOW() - INTERVAL '3 days',
                ends_at              = NOW() - INTERVAL '10 days'
          WHERE company_id = $1`,
        [tExpired.companyId]
      );
    });
    const expResume = await tExpired.client.post('/api/subscriptions/resume', {});
    assert.equal(expResume.status, 409, expResume.text);
    assert.equal(expResume.data.code, 'PERIOD_ENDED_NEW_PURCHASE_REQUIRED');

    // Synced status = 'cancelled' after period end also refuses resume
    await db.withSystemDb(tx =>
      tx.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1`, [
        tExpired.companyId,
      ])
    );
    const expSyncedResume = await tExpired.client.post('/api/subscriptions/resume', {});
    assert.equal(expSyncedResume.status, 409, expSyncedResume.text);
    assert.equal(expSyncedResume.data.code, 'PERIOD_ENDED_NEW_PURCHASE_REQUIRED');

    // Normal new purchase invoice succeeds after period end
    const newInvRes = await tExpired.client.post(
      '/api/subscriptions/invoices',
      { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
      { 'Idempotency-Key': 'new-after-cancel-001' }
    );
    assert.equal(newInvRes.status, 201, newInvRes.text);
    assert.equal(newInvRes.data.invoice.invoice_type, 'new');

    // ── 6. Platform-admin immediate cancel before period end -> 409 ADMIN_CANCELLED_REQUIRES_REVIEW ──
    const tAdminCancel = await createTenant('admin_cancel');
    await db.withSystemDb(async tx => {
      const silver = (await getPlanBySlug(tx, 'silver'))!;
      await activateOrRenewSubscription(tx, {
        companyId: tAdminCancel.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: new Date(),
      });
      await platformCancelSubscription(tx, {
        companyId: tAdminCancel.companyId,
        immediate: true,
        reason: 'Policy termination test',
        actor: { userId: adminId, username: 'admin' },
      });
    });
    const adminCancelResume = await tAdminCancel.client.post('/api/subscriptions/resume', {});
    assert.equal(adminCancelResume.status, 409, adminCancelResume.text);
    assert.equal(adminCancelResume.data.code, 'ADMIN_CANCELLED_REQUIRES_REVIEW');

    // ── 7. Suspended subscription -> 409 SUBSCRIPTION_SUSPENDED ──
    const tSusp = await createTenant('suspended');
    await db.withSystemDb(async tx => {
      await platformSuspendSubscription(tx, {
        companyId: tSusp.companyId,
        reason: 'Compliance hold',
        actor: { userId: adminId, username: 'admin' },
      });
    });
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          resumeCancelledSubscription(tx, {
            companyId: tSusp.companyId,
            actor: { userId: tSusp.userId, username: tSusp.username, scope: 'owner' },
          })
        ),
      (err: any) => err?.code === 'SUBSCRIPTION_SUSPENDED'
    );

    // ── 8. Rounding (HALF_UP minor units) verification ──
    // Exact half-cent tie-break (rounds UP): 100.01 * 1 / 2 = 50.005 -> 50.01
    const tie = calculateUpgradeProration({
      currentPeriodAmount: '100.01',
      targetPeriodAmount: '200.00',
      currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-06-03T00:00:00.000Z'),
      now: new Date('2026-06-02T00:00:00.000Z'), // 1 / 2 day remaining
    });
    assert.equal(tie.unusedCredit, '50.01');
    assert.equal(tie.amountDue, '149.99');

    // Recurring decimal rounding: 50,000.00 * 10 / 30 = 16,666.6666... -> 16,666.67
    const thirdUp = calculateUpgradeProration({
      currentPeriodAmount: '50000.00',
      targetPeriodAmount: '100000.00',
      currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'), // 30 days
      now: new Date('2026-06-21T00:00:00.000Z'), // 10 days remaining
    });
    assert.equal(thirdUp.unusedCredit, '16666.67');
    assert.equal(thirdUp.amountDue, '83333.33');

    // Recurring decimal rounding down: 50,000.00 * 1 / 30 = 1,666.6666... -> 1,666.67; 50,000 * 2 / 30 = 3,333.3333... -> 3,333.33
    const twoThirtieths = calculateUpgradeProration({
      currentPeriodAmount: '50000.00',
      targetPeriodAmount: '100000.00',
      currentPeriodStart: new Date('2026-06-01T00:00:00.000Z'),
      currentPeriodEnd: new Date('2026-07-01T00:00:00.000Z'),
      now: new Date('2026-06-29T00:00:00.000Z'), // 2 days remaining
    });
    assert.equal(twoThirtieths.unusedCredit, '3333.33');
    assert.equal(twoThirtieths.amountDue, '96666.67');

    // ── 9. Several prepaid periods + scheduled price change between periods: Part B stays blocked ──
    const tPrepaid = await createTenant('prepaid_multi');
    const silver = (await db.withSystemDb(tx => getPlanBySlug(tx, 'silver')))!;
    const gold = (await db.withSystemDb(tx => getPlanBySlug(tx, 'gold')))!;
    const p1Start = new Date();
    const p1End = addCalendarMonths(p1Start, 1);
    await db.withSystemDb(async tx => {
      // Activate initial Silver period
      await activateOrRenewSubscription(tx, {
        companyId: tPrepaid.companyId,
        planId: silver.id,
        billingCycle: 'monthly',
        actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
        now: p1Start,
      });
    });

    // Pay & approve 1st prepaid renewal -> period 2
    const invR1 = await db.withSystemDb(tx =>
      createStandardSubscriptionInvoice(tx, {
        companyId: tPrepaid.companyId,
        planSlug: 'silver',
        billingCycle: 'monthly',
        invoiceType: 'renewal',
        idempotencyKey: 'pp-r1-001',
        createdBy: tPrepaid.userId,
        actorScope: 'owner',
      })
    );
    const payR1 = await payAndApprove(tPrepaid, Number(invR1.invoice.id), String(invR1.invoice.total_amount), 'PP-REF-R1');

    // Schedule a price increase 45 days in the future (between prepaid period 2 and period 3)
    const futureIncreaseDate = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
    await db.withSystemDb(tx =>
      recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'silver',
        planId: silver.id,
        planDisplayName: silver.displayName,
        billingCycle: 'monthly',
        unitPrice: '60000.00',
        currency: 'MWK',
        effectiveFrom: futureIncreaseDate,
        notifyTenants: false,
        reason: 'Scheduled increase between prepaid periods',
        actor: { userId: adminId, username: 'admin' },
      })
    );

    // Pay & approve 2nd prepaid renewal -> period 3 (current_period_start is now ~1 month in future!)
    const invR2 = await db.withSystemDb(tx =>
      createStandardSubscriptionInvoice(tx, {
        companyId: tPrepaid.companyId,
        planSlug: 'silver',
        billingCycle: 'monthly',
        invoiceType: 'renewal',
        idempotencyKey: 'pp-r2-001',
        createdBy: tPrepaid.userId,
        actorScope: 'owner',
      })
    );
    const payR2 = await payAndApprove(tPrepaid, Number(invR2.invoice.id), String(invR2.invoice.total_amount), 'PP-REF-R2');

    const subMultiPrepaid = (await db.withSystemDb(tx => getCompanySubscription(tx, tPrepaid.companyId)))!;
    assert.equal(
      hasPrepaidFuturePeriod({
        currentPeriodStart: subMultiPrepaid.currentPeriodStart,
        currentPeriodEnd: subMultiPrepaid.currentPeriodEnd,
      }),
      true,
      'Subscription with stacked renewals must register as prepaid future period'
    );
    const invBeforeUpgradeAttempt = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`,
        [tPrepaid.companyId]
      );
      return Number(r.rows[0].cnt);
    });

    // Self-service upgrade quote & invoice MUST stay blocked (Part B left unbuilt pending rule decision)
    const qBlocked = await tPrepaid.client.post('/api/subscriptions/upgrade-quote', {
      planSlug: 'gold',
      billingCycle: 'monthly',
    });
    assert.equal(qBlocked.status, 409, qBlocked.text);
    assert.equal(qBlocked.data.code, 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW');

    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          createUpgradeProrationInvoice(tx, {
            companyId: tPrepaid.companyId,
            targetPlanSlug: gold.slug,
            billingCycle: 'monthly',
            idempotencyKey: 'pp-upg-blocked-001',
            createdBy: tPrepaid.userId,
            actorScope: 'owner',
          })
        ),
      (err: any) => err?.code === 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
    );

    const invAfterUpgradeAttempt = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`,
        [tPrepaid.companyId]
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(invAfterUpgradeAttempt, invBeforeUpgradeAttempt, 'Blocked prepaid upgrade must not create an invoice');

    // ── 10. Reversal of ONE prepaid payment (latest R2) restores exact pre-R2 snapshot ──
    const preR2End = new Date(subMultiPrepaid.currentPeriodEnd!);
    const revReq = await db.withSystemDb(tx =>
      requestPaymentReversal(tx, {
        paymentSubmissionId: payR2.submissionId,
        reasonCode: 'bounced',
        reason: 'Bank transfer for 2nd prepaid renewal bounced',
        idempotencyKey: 'pp-rev-r2-001',
        actor: { userId: adminId, username: 'admin' },
      })
    );
    // Maker cannot self-approve
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          decidePaymentReversal(tx, {
            reversalId: Number(revReq.reversal.id),
            decision: 'approve',
            actor: { userId: adminId, username: 'admin' },
          })
        ),
      (err: any) => err?.code === 'SELF_APPROVAL_FORBIDDEN'
    );
    // Second platform admin approves reversal -> reverts period end back by 1 month (preserving R1!)
    const revApproved = await db.withSystemDb(tx =>
      decidePaymentReversal(tx, {
        reversalId: Number(revReq.reversal.id),
        decision: 'approve',
        decisionNotes: 'Confirmed bounced in bank feed',
        actor: { userId: checkerAdminId, username: 'parta_checker' },
      })
    );
    assert.equal(revApproved.reversal.status, 'approved');
    const subAfterRev = (await db.withSystemDb(tx => getCompanySubscription(tx, tPrepaid.companyId)))!;
    assert.ok(
      new Date(subAfterRev.currentPeriodEnd!).getTime() < preR2End.getTime(),
      'Reversing R2 must shorten paid-through back to pre-R2 snapshot'
    );
    assert.equal(subAfterRev.status, 'active');
    assert.ok(payR1.submissionId > 0);
    // Confirm R1 invoice remains paid while R2 is reversed
    const statuses = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number; status: string }>(
        `SELECT id, status FROM subscription_invoices WHERE id IN ($1, $2)`,
        [invR1.invoice.id, invR2.invoice.id]
      );
      return Object.fromEntries(r.rows.map(row => [row.id, row.status]));
    });
    assert.equal(statuses[invR1.invoice.id], 'paid');
    assert.equal(statuses[invR2.invoice.id], 'reversed');

    // ── 11. Part B Option 3: full receipt chain, price change between periods, scheduled Gold increase, rollover & reversals ──
    {
      const tOpt3 = await createTenant('opt3_full');

      // Reset Silver to 50k active now for clean 3-period actual-paid history (50k, 50k, 45k)
      const opt3Now = new Date();
      await db.withSystemDb(async tx => {
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'silver',
          planId: silver.id,
          planDisplayName: silver.displayName,
          billingCycle: 'monthly',
          unitPrice: '50000.00',
          currency: 'MWK',
          effectiveFrom: opt3Now,
          notifyTenants: false,
          reason: 'Option 3 baseline Silver',
          actor: { userId: adminId, username: 'admin' },
          now: opt3Now,
        });
      });

      // Period 1 (new): 50,000 MWK
      const i1 = await tOpt3.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'opt3-p1' }
      );
      assert.equal(i1.status, 201, i1.text);
      const p1 = await payAndApprove(tOpt3, Number(i1.data.invoice.id), '50000.00', 'OPT3-P1-REF');

      // Period 2 (prepaid renewal): 50,000 MWK
      const i2 = await tOpt3.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'opt3-p2' }
      );
      assert.equal(i2.status, 201, i2.text);
      const p2 = await payAndApprove(tOpt3, Number(i2.data.invoice.id), '50000.00', 'OPT3-P2-REF');

      // Immediate Silver price decrease to 45,000 MWK between prepaid periods
      const decNow = new Date();
      await db.withSystemDb(async tx => {
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'silver',
          planId: silver.id,
          planDisplayName: silver.displayName,
          billingCycle: 'monthly',
          unitPrice: '45000.00',
          currency: 'MWK',
          effectiveFrom: decNow,
          notifyTenants: false,
          reason: 'Option 3 Silver decrease between periods',
          actor: { userId: adminId, username: 'admin' },
          now: decNow,
        });
      });

      // Period 3 (prepaid renewal): 45,000 MWK actually paid
      const i3 = await tOpt3.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'opt3-p3' }
      );
      assert.equal(i3.status, 201, i3.text);
      assert.equal(i3.data.invoice.total_amount, '45000.00');
      const p3 = await payAndApprove(tOpt3, Number(i3.data.invoice.id), '45000.00', 'OPT3-P3-REF');

      // Scheduled Gold increase 100,000 -> 120,000 MWK in 45 days (must NOT apply to already-prepaid periods)
      const goldIncreaseDate = new Date(Date.now() + 45 * 24 * 60 * 60 * 1000);
      await db.withSystemDb(async tx => {
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'gold',
          planId: gold.id,
          planDisplayName: gold.displayName,
          billingCycle: 'monthly',
          unitPrice: '120000.00',
          currency: 'MWK',
          effectiveFrom: goldIncreaseDate,
          notifyTenants: false,
          reason: 'Option 3 scheduled Gold increase',
          actor: { userId: adminId, username: 'admin' },
        });
      });

      const sub3 = (await db.withSystemDb(tx => getCompanySubscription(tx, tOpt3.companyId)))!;

      // GET /api/subscriptions/current shows allowed Option 3 upgrade transition
      const curRes = await tOpt3.client.get('/api/subscriptions/current');
      assert.equal(curRes.status, 200, curRes.text);
      const goldTrans = curRes.data.planTransitions?.find((tr: any) => tr.planSlug === 'gold' && tr.billingCycle === 'monthly');
      assert.ok(goldTrans, 'Expected gold monthly transition');
      assert.equal(goldTrans.allowed, true);
      assert.equal(goldTrans.label, 'Upgrade (prepaid periods)');

      // Quote returns exact Option 3 breakdown at today's 100,000 MWK Gold rate
      const quoteRes = await tOpt3.client.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quoteRes.status, 200, quoteRes.text);
      assert.equal(quoteRes.data.upgradeMode, 'prepaid_stacked');
      assert.equal(quoteRes.data.pricingRule, 'option_3_locked_current_target_rate');
      assert.equal(quoteRes.data.targetUnitPrice, '100000.00');
      assert.equal(quoteRes.data.scheduledNextPrice?.unitPrice, '120000.00');
      assert.equal(quoteRes.data.periods.length, 3);
      assert.equal(quoteRes.data.periods[0].kind, 'current');
      assert.equal(quoteRes.data.periods[0].actualPaidAmount, '50000.00');
      assert.equal(quoteRes.data.periods[1].kind, 'prepaid_future');
      assert.equal(quoteRes.data.periods[1].actualPaidAmount, '50000.00');
      assert.equal(quoteRes.data.periods[1].amountDue, '50000.00');
      assert.equal(quoteRes.data.periods[2].kind, 'prepaid_future');
      assert.equal(quoteRes.data.periods[2].actualPaidAmount, '45000.00');
      assert.equal(quoteRes.data.periods[2].amountDue, '55000.00');

      // Create upgrade invoice -> entitlements stay Silver while unpaid
      const upgInvRes = await tOpt3.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'opt3-upg-001' }
      );
      assert.equal(upgInvRes.status, 201, upgInvRes.text);
      const upgInvId = Number(upgInvRes.data.invoice.id);
      const upgMeta = upgInvRes.data.invoice.metadata;
      const entUnpaid = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, tOpt3.companyId));
      assert.equal(entUnpaid.planSlug, 'silver');
      assert.equal(hasEntitlement(entUnpaid, 'inventory.advanced'), false);

      // (a) Unpaid upgrade when Period 1 rolls over -> UPGRADE_PERIOD_ROLLED_OVER
      const afterRollover = new Date(new Date(upgMeta.activePeriodEnd).getTime() + 1000);
      const rolloverCheck = await db.withSystemDb(tx =>
        checkPrepaidUpgradeMetadataValid(tx, {
          companyId: tOpt3.companyId,
          metadata: upgMeta,
          currentPeriodStart: sub3.currentPeriodStart,
          currentPeriodEnd: sub3.currentPeriodEnd,
          now: afterRollover,
        })
      );
      assert.equal(rolloverCheck.allowed, false);
      assert.equal(rolloverCheck.code, 'UPGRADE_PERIOD_ROLLED_OVER');

      // Pending reversal on an underlying prepaid payment blocks submitting/approving upgrade
      const pendingRev = await db.withSystemDb(tx =>
        requestPaymentReversal(tx, {
          paymentSubmissionId: p2.submissionId,
          reasonCode: 'bounced',
          reason: 'Suspected bounce during unpaid upgrade',
          idempotencyKey: 'opt3-rev-pending-p2',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      const pendingCheck = await db.withSystemDb(tx =>
        checkPrepaidUpgradeMetadataValid(tx, {
          companyId: tOpt3.companyId,
          metadata: upgMeta,
          currentPeriodStart: sub3.currentPeriodStart,
          currentPeriodEnd: sub3.currentPeriodEnd,
        })
      );
      assert.equal(pendingCheck.allowed, false);
      assert.equal(pendingCheck.code, 'PREPAID_UNDERLYING_REVERSAL_PENDING');

      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            submitManualPayment(tx, {
              companyId: tOpt3.companyId,
              invoiceId: upgInvId,
              paymentMethod: 'bank_transfer',
              paymentReference: 'OPT3-UPG-BLOCKED',
              amountPaid: String(upgInvRes.data.invoice.total_amount),
              paidOn: new Date().toISOString().slice(0, 10),
              evidenceStoredFileId: tOpt3.evidenceId,
              actor: { userId: tOpt3.userId, username: tOpt3.username, scope: 'owner' },
            })
          ),
        (err: any) => err?.code === 'PREPAID_UNDERLYING_REVERSAL_PENDING'
      );

      // Reject the pending reversal -> upgrade payment submission and approval now succeed
      await db.withSystemDb(tx =>
        decidePaymentReversal(tx, {
          reversalId: Number(pendingRev.reversal.id),
          decision: 'reject',
          decisionNotes: 'Cleared bank statement',
          actor: { userId: checkerAdminId, username: 'parta_checker' },
        })
      );
      await payAndApprove(tOpt3, upgInvId, String(upgInvRes.data.invoice.total_amount), 'OPT3-UPG-PAID-001');

      const subUpgraded = (await db.withSystemDb(tx => getCompanySubscription(tx, tOpt3.companyId)))!;
      const entUpgraded = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, tOpt3.companyId));
      assert.equal(subUpgraded.planSlug, 'gold');
      assert.equal(subUpgraded.currentPeriodStart, sub3.currentPeriodStart);
      assert.equal(subUpgraded.currentPeriodEnd, sub3.currentPeriodEnd);
      assert.equal(hasEntitlement(entUpgraded, 'inventory.advanced'), true);

      // Scheduled Gold increase applies to the next unbilled renewal after effectiveFrom
      const nextRenewalPrice = await db.withSystemDb(tx =>
        resolveEffectivePrice(tx, {
          companyId: tOpt3.companyId,
          itemType: 'plan',
          itemKey: 'gold',
          billingCycle: 'monthly',
          asOf: new Date(goldIncreaseDate.getTime() + 24 * 60 * 60 * 1000),
          isRenewal: true,
        })
      );
      assert.equal(nextRenewalPrice.unitPrice, '120000.00');

      // (b) Reversal AFTER upgrade -> after_later_upgrade_read_only, preserves gold plan record & sets read_only
      const revAfter = await db.withSystemDb(tx =>
        requestPaymentReversal(tx, {
          paymentSubmissionId: p3.submissionId,
          reasonCode: 'bounced',
          reason: 'Late bank reversal after Option 3 upgrade',
          idempotencyKey: 'opt3-rev-after-p3',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      const revAfterDecided = await db.withSystemDb(tx =>
        decidePaymentReversal(tx, {
          reversalId: Number(revAfter.reversal.id),
          decision: 'approve',
          decisionNotes: 'Confirmed reversal post-upgrade',
          actor: { userId: checkerAdminId, username: 'parta_checker' },
        })
      );
      assert.equal(revAfterDecided.reversal.status, 'approved');
      assert.equal(revAfterDecided.reversal.reversal_mode, 'after_later_upgrade_read_only');
      const subPostRevAfter = (await db.withSystemDb(tx => getCompanySubscription(tx, tOpt3.companyId)))!;
      assert.equal(subPostRevAfter.planSlug, 'gold');
      assert.equal(subPostRevAfter.status, 'read_only');
      assert.ok(p1.submissionId > 0);

      // (c) Reversal BEFORE upgrade -> stale upgrade invoice blocked (PREPAID_UNDERLYING_PAYMENT_REVERSED / SUBSCRIPTION_PERIOD_CHANGED)
      const tOpt3PreRev = await createTenant('opt3_prerev');
      const pr1 = await tOpt3PreRev.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'opt3pr-p1' }
      );
      await payAndApprove(tOpt3PreRev, Number(pr1.data.invoice.id), '45000.00', 'OPT3PR-P1-REF');
      const pr2 = await tOpt3PreRev.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'opt3pr-p2' }
      );
      const pr2Pay = await payAndApprove(tOpt3PreRev, Number(pr2.data.invoice.id), '45000.00', 'OPT3PR-P2-REF');

      const prUpgInv = await tOpt3PreRev.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'opt3pr-upg' }
      );
      assert.equal(prUpgInv.status, 201, prUpgInv.text);
      const prUpgId = Number(prUpgInv.data.invoice.id);
      const prUpgPay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: tOpt3PreRev.companyId,
          invoiceId: prUpgId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'OPT3PR-UPG-REF',
          amountPaid: String(prUpgInv.data.invoice.total_amount),
          paidOn: new Date().toISOString().slice(0, 10),
          evidenceStoredFileId: tOpt3PreRev.evidenceId,
          actor: { userId: tOpt3PreRev.userId, username: tOpt3PreRev.username, scope: 'owner' },
        })
      );

      // Reverse underlying P2 BEFORE upgrade approval
      const preRevReq = await db.withSystemDb(tx =>
        requestPaymentReversal(tx, {
          paymentSubmissionId: pr2Pay.submissionId,
          reasonCode: 'bounced',
          reason: 'Bounced before upgrade approval',
          idempotencyKey: 'opt3pr-rev-p2',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      await db.withSystemDb(tx =>
        decidePaymentReversal(tx, {
          reversalId: Number(preRevReq.reversal.id),
          decision: 'approve',
          decisionNotes: 'Reversed before upgrade',
          actor: { userId: checkerAdminId, username: 'parta_checker' },
        })
      );

      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId: Number(prUpgPay.id),
              decision: 'approve',
              actor: { userId: adminId, username: 'admin' },
            })
          ),
        (err: any) =>
          err?.statusCode === 409 &&
          (err?.code === 'PREPAID_UNDERLYING_PAYMENT_REVERSED' || err?.code === 'SUBSCRIPTION_PERIOD_CHANGED')
      );
      const subPreRevFinal = (await db.withSystemDb(tx => getCompanySubscription(tx, tOpt3PreRev.companyId)))!;
      assert.equal(subPreRevFinal.planSlug, 'silver');
    }

    console.log('✅ All Part A Resume & Part B Option 3 / Rounding / Price-Change / Reversal tests PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('❌ Test suite failed:', err);
  process.exit(1);
});
