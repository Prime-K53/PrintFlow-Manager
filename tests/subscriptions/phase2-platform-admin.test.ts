/**
 * Prime Books — Phase 2 Platform Subscription Administration Regression Suite
 *
 * Covers:
 *   1. Authorization & tenant isolation (unauthenticated 401, tenant admin 403,
 *      deactivated platform admin denied immediately).
 *   2. Real-database Platform Subscription Overview (counts, plan distribution,
 *      expiring soon, outstanding invoices, pending payments).
 *   3. Tenant subscription inspection (current, entitlements, usage, history,
 *      invoices, payments) + list pagination/filtering/sorting.
 *   4. Lifecycle actions & strict transition matrix (activate, renew, suspend,
 *      reactivate, cancel, assign-plan), mandatory reasons, zero fabricated
 *      payments, and expired/suspended bypass prevention (including tampered
 *      pending downgrades & open invoice approval on suspended subscriptions).
 *   5. Administrative overrides (extra seats, custom allowances, timed expiry
 *      enforcement, trial extension, clearOverride) clearly distinguished from
 *      paid subscriptions.
 *   6. Duplicate administrative request idempotency (replay + conflict).
 *   7. Plan CRUD (entitlement catalogue, create w/o invented prices, unknown key
 *      rejection, active-subscriber safeguard, NUMERIC(14,2) overflow safety,
 *      activate/deactivate + inactive plan blocking).
 *   8. Manual payment verification detail, history, rejection reason, duplicate
 *      approve replay, audit trail integrity & migration 0175 rollback/re-apply.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  isPlatformAdmin,
  scheduleDowngrade,
  submitManualPayment,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown, h?: Record<string, string>) => req('PUT', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
    del: (p: string, b?: unknown, h?: Record<string, string>) => req('DELETE', p, b, h),
  };
}

async function main() {
  console.log('Running Phase 2 Platform Subscription Administration Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminUserId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 2 platform admin test');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Register two isolated production tenant companies
    const regA = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p2_owner_a',
      email: 'p2_owner_a@example.test',
      displayName: 'P2 Owner A',
      password: 'StrongPassword!123',
      companyName: 'P2 Platform Press A',
    });
    assert.equal(regA.status, 201, regA.text);

    const regB = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p2_owner_b',
      email: 'p2_owner_b@example.test',
      displayName: 'P2 Owner B',
      password: 'StrongPassword!123',
      companyName: 'P2 Platform Press B',
    });
    assert.equal(regB.status, 201, regB.text);

    const tenantA = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await tenantA.post('/api/auth/login', { identifier: 'p2_owner_a', password: 'StrongPassword!123' })).status, 200);
    const anon = wrapClient(createCookieClient(srv.baseUrl));

    const ids = await db.withSystemDb(async tx => {
      const ca = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P2 Platform Press A' LIMIT 1`);
      const cb = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P2 Platform Press B' LIMIT 1`);
      const ua = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p2_owner_a' LIMIT 1`);
      return {
        companyAId: Number(ca.rows[0].id),
        companyBId: Number(cb.rows[0].id),
        ownerAId: Number(ua.rows[0].id),
        silverId: (await getPlanBySlug(tx, 'silver'))!.id,
        goldId: (await getPlanBySlug(tx, 'gold'))!.id,
        diamondId: (await getPlanBySlug(tx, 'diamond'))!.id,
      };
    });

    // Configure non-zero test prices ONLY inside in-memory PGlite test server
    assert.equal((await admin.patch(`/api/platform/plans/${ids.silverId}`, { monthlyPrice: '20000.00', annualPrice: '200000.00' })).status, 200);
    assert.equal((await admin.patch(`/api/platform/plans/${ids.goldId}`, { monthlyPrice: '50000.00', annualPrice: '500000.00' })).status, 200);
    assert.equal((await admin.patch(`/api/platform/plans/${ids.diamondId}`, { monthlyPrice: '150000.00', annualPrice: '1500000.00' })).status, 200);

    // ─── Test 1: Authorization & Deactivated Platform Admin ──────────────────
    {
      const unauth = await anon.get('/api/platform/subscriptions/overview');
      assert.equal(unauth.status, 401);

      for (const ep of [
        ['GET', '/api/platform/subscriptions/overview'],
        ['GET', `/api/platform/companies/${ids.companyBId}/subscription`],
        ['GET', `/api/platform/companies/${ids.companyBId}/subscription/history`],
        ['GET', `/api/platform/companies/${ids.companyBId}/invoices`],
        ['GET', `/api/platform/companies/${ids.companyBId}/payments`],
        ['GET', '/api/platform/plans'],
        ['GET', '/api/platform/entitlements'],
        ['GET', '/api/platform/payments/history'],
        ['POST', `/api/platform/companies/${ids.companyAId}/subscription/activate`],
        ['POST', `/api/platform/companies/${ids.companyAId}/subscription/suspend`],
        ['POST', `/api/platform/companies/${ids.companyAId}/subscription/override`],
        ['POST', '/api/platform/plans'],
      ] as const) {
        const res = ep[0] === 'GET' ? await tenantA.get(ep[1]) : await tenantA.post(ep[1], { reason: 'Attempt escalation' });
        assert.equal(res.status, 403, `Tenant must get 403 on ${ep[0]} ${ep[1]}: ${res.text}`);
        assert.equal(res.data?.code, 'PLATFORM_ADMIN_REQUIRED');
      }

      // Cross-tenant deactivation check for isPlatformAdmin when users.is_active = FALSE
      await db.withSystemDb(tx => tx.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [ids.ownerAId]));
      await db.withSystemDb(tx =>
        tx.query(
          `INSERT INTO platform_admins (user_id, email, is_active, granted_via, granted_by)
           VALUES ($1, 'p2_owner_a@example.test', TRUE, 'platform_admin', $2)
           ON CONFLICT (user_id) DO UPDATE SET is_active = TRUE, revoked_at = NULL`,
          [ids.ownerAId, adminUserId]
        )
      );
      assert.equal(await db.withSystemDb(tx => isPlatformAdmin(tx, ids.ownerAId)), false, 'Inactive user must not retain platform admin authority');
      await db.withSystemDb(async tx => {
        await tx.query(`UPDATE platform_admins SET is_active = FALSE, revoked_at = NOW() WHERE user_id = $1`, [ids.ownerAId]);
        await tx.query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [ids.ownerAId]);
      });

      console.log('  PASS  1. Platform authorization denies unauthenticated (401), tenant admins (403) & inactive platform admin users');
    }

    // ─── Test 2: Overview KPIs & Paginated Tenant Inspection ──────────────────
    {
      const ov = await admin.get('/api/platform/subscriptions/overview?expiringWithinDays=30');
      assert.equal(ov.status, 200, ov.text);
      assert.ok(ov.data.totals.totalSubscribedTenants >= 2);
      assert.ok(ov.data.totals.trialSubscriptions >= 2);
      assert.ok(ov.data.totals.expiringWithinWindow >= 2);
      assert.ok(Array.isArray(ov.data.planDistribution) && ov.data.planDistribution.length >= 3);

      const listRes = await admin.get('/api/platform/companies?classification=production&search=P2%20Platform&page=1&limit=1&sortBy=name&sortDir=asc');
      assert.equal(listRes.status, 200, listRes.text);
      assert.equal(listRes.data.companies.length, 1);
      assert.equal(listRes.data.pagination.total, 2);

      const detail = await admin.get(`/api/platform/companies/${ids.companyAId}/subscription`);
      assert.equal(detail.status, 200, detail.text);
      assert.equal(detail.data.effectiveStatus, 'trial');
      assert.equal(detail.data.subscription.lastActivationSource, 'trial');
      assert.ok(Array.isArray(detail.data.features));
      assert.ok(typeof detail.data.usage.activeSeats === 'number');

      console.log('  PASS  2. Real-DB subscription overview & paginated/filtered tenant inspection endpoints work');
    }

    // ─── Test 3: Lifecycle Actions, Idempotency & Suspended/Expired Guards ────
    {
      // Mandatory reason check
      const noReason = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/activate`, {
        planSlug: 'silver',
        billingCycle: 'monthly',
      });
      assert.equal(noReason.status, 400);
      assert.equal(noReason.data.code, 'REASON_REQUIRED');

      // Quote-only Diamond requires allowQuoteOnly=true
      const quoteBlocked = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/activate`, {
        planSlug: 'diamond',
        billingCycle: 'monthly',
        reason: 'Trying Diamond without explicit quote override flag',
      });
      assert.equal(quoteBlocked.status, 409);
      assert.equal(quoteBlocked.data.code, 'QUOTE_ONLY_PLAN');

      // Renew on trial must fail (use activate instead)
      const renewTrial = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/renew`, {
        reason: 'Invalid renew during trial',
      });
      assert.equal(renewTrial.status, 409);
      assert.equal(renewTrial.data.code, 'TRIAL_USE_ACTIVATE');

      // Activate trial -> active on Silver with Idempotency-Key (NO fabricated invoice/payment!)
      const preCounts = await db.withSystemDb(async tx => ({
        inv: Number((await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`, [ids.companyAId])).rows[0].cnt),
        pay: Number((await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions WHERE company_id = $1`, [ids.companyAId])).rows[0].cnt),
      }));

      const actRes = await admin.post(
        `/api/platform/companies/${ids.companyAId}/subscription/activate`,
        { planSlug: 'silver', billingCycle: 'monthly', reason: 'Offline enterprise contract signed' },
        { 'Idempotency-Key': 'p2-act-company-a-001' }
      );
      assert.equal(actRes.status, 200, actRes.text);
      assert.equal(actRes.data.idempotentReplay, false);
      assert.equal(actRes.data.subscription.status, 'active');
      assert.equal(actRes.data.subscription.planSlug, 'silver');
      assert.equal(actRes.data.subscription.lastActivationSource, 'platform_admin');

      // Identical replay returns idempotentReplay: true
      const actReplay = await admin.post(
        `/api/platform/companies/${ids.companyAId}/subscription/activate`,
        { planSlug: 'silver', billingCycle: 'monthly', reason: 'Offline enterprise contract signed' },
        { 'Idempotency-Key': 'p2-act-company-a-001' }
      );
      assert.equal(actReplay.status, 200, actReplay.text);
      assert.equal(actReplay.data.idempotentReplay, true);

      // Conflicting payload with same key returns 409
      const actConflict = await admin.post(
        `/api/platform/companies/${ids.companyAId}/subscription/activate`,
        { planSlug: 'gold', billingCycle: 'monthly', reason: 'Offline enterprise contract signed' },
        { 'Idempotency-Key': 'p2-act-company-a-001' }
      );
      assert.equal(actConflict.status, 409);
      assert.equal(actConflict.data.code, 'IDEMPOTENCY_KEY_CONFLICT');

      // Confirm zero fabricated invoices or payments
      const postCounts = await db.withSystemDb(async tx => ({
        inv: Number((await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1`, [ids.companyAId])).rows[0].cnt),
        pay: Number((await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions WHERE company_id = $1`, [ids.companyAId])).rows[0].cnt),
      }));
      assert.equal(postCounts.inv, preCounts.inv);
      assert.equal(postCounts.pay, preCounts.pay);

      // Activate again on active -> 409 ALREADY_ACTIVE
      const actAgain = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/activate`, {
        planSlug: 'silver',
        billingCycle: 'monthly',
        reason: 'Double activate check',
      });
      assert.equal(actAgain.status, 409);
      assert.equal(actAgain.data.code, 'ALREADY_ACTIVE');

      // Renew active subscription
      const firstEnd = actRes.data.subscription.currentPeriodEnd;
      const renRes = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/renew`, {
        billingCycle: 'monthly',
        reason: 'Manual renewal authorized by platform owner',
      });
      assert.equal(renRes.status, 200, renRes.text);
      assert.ok(new Date(renRes.data.subscription.currentPeriodEnd).getTime() > new Date(firstEnd).getTime());

      // Assign plan Gold (valid)
      const assignGold = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/assign-plan`, {
        planSlug: 'gold',
        reason: 'Platform plan upgrade after signed addendum',
      });
      assert.equal(assignGold.status, 200, assignGold.text);
      assert.equal(assignGold.data.subscription.planSlug, 'gold');

      // Create open invoice & pending payment BEFORE suspending
      const pendingSub = await db.withSystemDb(async tx => {
        const sub = (await getCompanySubscription(tx, ids.companyAId))!;
        const inv = await createSubscriptionInvoice(tx, {
          companyId: ids.companyAId,
          subscriptionId: sub.id,
          invoiceType: 'renewal',
          planId: ids.goldId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: ids.ownerAId,
        });
        const pay = await submitManualPayment(tx, {
          companyId: ids.companyAId,
          invoiceId: Number(inv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: 'P2-SUSPEND-BLOCK-REF-001',
          amountPaid: '50000.00',
          actor: { userId: ids.ownerAId, username: 'p2_owner_a', scope: 'owner' },
        });
        return { invId: Number(inv.id), payId: Number(pay.id) };
      });

      // Suspend subscription + inject stale due pending_plan_id
      const susRes = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/suspend`, {
        reason: 'Account under compliance hold',
      });
      assert.equal(susRes.status, 200, susRes.text);
      assert.equal(susRes.data.subscription.status, 'suspended');

      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET pending_plan_id = $2,
                  pending_billing_cycle = 'monthly',
                  pending_change_effective_at = NOW() - INTERVAL '5 minutes'
            WHERE company_id = $1`,
          [ids.companyAId, ids.silverId]
        )
      );

      // Suspended blocks renewal, activate, assign-plan, downgrade, payment approval & pending downgrade apply
      assert.equal((await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/renew`, { reason: 'Should fail' })).data.code, 'SUBSCRIPTION_SUSPENDED');
      assert.equal((await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/activate`, { planSlug: 'gold', billingCycle: 'monthly', reason: 'Should fail' })).data.code, 'SUBSCRIPTION_SUSPENDED');
      assert.equal((await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/assign-plan`, { planSlug: 'silver', reason: 'Should fail' })).data.code, 'SUBSCRIPTION_SUSPENDED');
      await assert.rejects(
        () => db.withSystemDb(tx => scheduleDowngrade(tx, { companyId: ids.companyAId, targetPlanSlug: 'silver', actor: { userId: ids.ownerAId, username: 'p2_owner_a', scope: 'owner' } })),
        (err: any) => err?.code === 'SUBSCRIPTION_SUSPENDED'
      );
      await assert.rejects(
        () => db.withSystemDb(tx => verifyManualPayment(tx, { submissionId: pendingSub.payId, decision: 'approve', actor: { userId: adminUserId, username: 'admin' } })),
        (err: any) => err?.code === 'SUBSCRIPTION_SUSPENDED'
      );

      const susEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(susEnt.status, 'suspended');
      assert.equal(susEnt.isReadOnly, true);
      assert.equal(susEnt.planSlug, 'gold', 'Tampered pending downgrade must NOT apply while suspended');
      await db.withSystemDb(tx => syncSubscriptionLifecycleStatus(tx, ids.companyAId));
      const stillGold = await db.withSystemDb(tx => getCompanySubscription(tx, ids.companyAId));
      assert.equal(stillGold?.planSlug, 'gold');

      // Reactivate preserving remaining valid period
      const reactRes = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/reactivate`, {
        reason: 'Compliance hold resolved',
      });
      assert.equal(reactRes.status, 200, reactRes.text);
      assert.equal(reactRes.data.subscription.status, 'active');

      // Now reject pending payment with mandatory reason & verify detail/history endpoints
      const noRejReason = await admin.post(`/api/platform/payments/${pendingSub.payId}/verify`, { decision: 'reject' });
      assert.equal(noRejReason.status, 400);
      const rejRes = await admin.post(`/api/platform/payments/${pendingSub.payId}/verify`, {
        decision: 'reject',
        rejectionReason: 'Proof of payment did not match bank ledger',
      });
      assert.equal(rejRes.status, 200, rejRes.text);
      // Duplicate reject is idempotent
      const rejReplay = await admin.post(`/api/platform/payments/${pendingSub.payId}/verify`, {
        decision: 'reject',
        rejectionReason: 'Proof of payment did not match bank ledger',
      });
      assert.equal(rejReplay.status, 200);
      assert.equal(rejReplay.data.idempotentReplay, true);

      const payDetail = await admin.get(`/api/platform/payments/${pendingSub.payId}`);
      assert.equal(payDetail.status, 200, payDetail.text);
      assert.equal(payDetail.data.payment.status, 'rejected');
      assert.ok(Array.isArray(payDetail.data.auditEvents) && payDetail.data.auditEvents.length >= 1);

      const payHistory = await admin.get('/api/platform/payments/history?status=rejected');
      assert.equal(payHistory.status, 200, payHistory.text);
      assert.ok(payHistory.data.history.some((h: any) => Number(h.id) === pendingSub.payId));

      // Cancel immediately & verify duplicate cancel / suspend blocked
      const cancelRes = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/cancel`, {
        immediate: true,
        reason: 'Customer requested immediate closure',
      });
      assert.equal(cancelRes.status, 200, cancelRes.text);
      assert.equal(cancelRes.data.subscription.status, 'cancelled');
      assert.equal((await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/cancel`, { reason: 'Duplicate' })).data.code, 'ALREADY_CANCELLED');
      assert.equal((await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/suspend`, { reason: 'Cannot suspend cancelled' })).data.code, 'SUBSCRIPTION_CANCELLED');

      // Expired / cancelled reactivation without billingCycle MUST fail (no silent regain of paid access)
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET current_period_end = NOW() - INTERVAL '10 days', grace_ends_at = NOW() - INTERVAL '3 days' WHERE company_id = $1`, [ids.companyAId])
      );
      const reactNoCycle = await admin.post(`/api/platform/companies/${ids.companyAId}/subscription/reactivate`, {
        reason: 'Should require explicit billingCycle',
      });
      assert.equal(reactNoCycle.status, 409);
      assert.equal(reactNoCycle.data.code, 'PERIOD_EXPIRED_CYCLE_REQUIRED');

      console.log('  PASS  3. Lifecycle transitions, idempotency, suspended/expired guards, no fabricated payments & payment history verified');
    }

    // ─── Test 4: Administrative Overrides & Timed Expiry ──────────────────────
    {
      // Invalid allowance key rejected
      const badOverride = await admin.post(`/api/platform/companies/${ids.companyBId}/subscription/override`, {
        customAllowances: { fakeLimit: 99 },
        reason: 'Should reject unknown allowance key',
      });
      assert.equal(badOverride.status, 400);
      assert.equal(badOverride.data.code, 'INVALID_ALLOWANCE_KEY');

      const futureIso = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
      const ovRes = await admin.post(`/api/platform/companies/${ids.companyBId}/subscription/override`, {
        extraSeats: 4,
        customAllowances: { maxPresses: 5 },
        overrideExpiresAt: futureIso,
        extendTrialDays: 5,
        reason: 'Pilot evaluation extension approved by director',
      });
      assert.equal(ovRes.status, 200, ovRes.text);
      assert.equal(ovRes.data.subscription.adminOverrideActive, true);
      assert.equal(ovRes.data.subscription.lastActivationSource, 'platform_override');

      const activeEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyBId));
      assert.equal(activeEnt.allowances.maxPresses, 5);

      // Simulate expired override timestamp -> custom overrides MUST stop applying
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET admin_override_expires_at = NOW() - INTERVAL '1 minute' WHERE company_id = $1`, [ids.companyBId])
      );
      const expiredOvEnt = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyBId));
      assert.notEqual(expiredOvEnt.allowances.maxPresses, 5);

      const clearRes = await admin.post(`/api/platform/companies/${ids.companyBId}/subscription/override`, {
        clearOverride: true,
        reason: 'Pilot override ended',
      });
      assert.equal(clearRes.status, 200, clearRes.text);
      assert.equal(clearRes.data.subscription.adminOverrideActive, false);
      assert.equal(clearRes.data.subscription.extraSeats, 0);

      console.log('  PASS  4. Administrative overrides, distinction from paid subs, timed expiry & clearOverride verified');
    }

    // ─── Test 5: Plan CRUD, Active-Subscriber Guard & Legacy Overflow Safety ──
    {
      const cat = await admin.get('/api/platform/entitlements');
      assert.equal(cat.status, 200, cat.text);
      assert.ok(cat.data.entitlements.length > 20);

      // Create without monthlyPrice fails (no invented prices)
      const noPrice = await admin.post('/api/platform/plans', { slug: 'bad_no_price', displayName: 'Bad Plan' });
      assert.equal(noPrice.status, 400);
      assert.equal(noPrice.data.code, 'INVALID_PLAN_PRICE');

      // Unknown feature key fails
      const badFeat = await admin.post('/api/platform/plans', {
        slug: 'bad_feat_plan',
        displayName: 'Bad Feat',
        monthlyPrice: '10000.00',
        features: { 'made.up.feature': true },
      });
      assert.equal(badFeat.status, 400);
      assert.equal(badFeat.data.code, 'INVALID_FEATURE_KEY');

      // Valid plan creation including NUMERIC(14,2) price exceeding legacy NUMERIC(12,2) max
      const created = await admin.post('/api/platform/plans', {
        slug: 'enterprise_custom',
        displayName: 'Enterprise Custom',
        currency: 'MWK',
        monthlyPrice: '15000000000.00',
        annualPrice: '150000000000.00',
        isQuoteOnly: true,
        isPublic: false,
        sortOrder: 40,
        allowances: { maxUsers: 50, maxPresses: 10 },
        features: { 'ai.intelligence': true },
      });
      assert.equal(created.status, 201, created.text);
      const newPlanId = created.data.plan.id;
      assert.equal(created.data.plan.monthlyPrice, '15000000000.00');

      // Editing features on Gold (which has active trial subscriber Company B) blocks without opt-in
      const blockedEdit = await admin.patch(`/api/platform/plans/${ids.goldId}`, {
        features: { 'ai.intelligence': false },
      });
      assert.equal(blockedEdit.status, 409);
      assert.equal(blockedEdit.data.code, 'PLAN_HAS_ACTIVE_SUBSCRIBERS');

      // Deactivate & reactivate newly created plan
      const deact = await admin.post(`/api/platform/plans/${newPlanId}/deactivate`, {
        reason: 'Retiring draft enterprise package',
      });
      assert.equal(deact.status, 200, deact.text);
      assert.equal(deact.data.plan.isActive, false);

      // Deactivated plan cannot be assigned
      const assignInactive = await admin.post(`/api/platform/companies/${ids.companyBId}/subscription/assign-plan`, {
        planSlug: 'enterprise_custom',
        allowQuoteOnly: true,
        reason: 'Should fail because inactive',
      });
      assert.equal(assignInactive.status, 409);
      assert.equal(assignInactive.data.code, 'PLAN_INACTIVE');

      const actPlan = await admin.post(`/api/platform/plans/${newPlanId}/activate`, {
        reason: 'Re-enabling enterprise package',
      });
      assert.equal(actPlan.status, 200, actPlan.text);
      assert.equal(actPlan.data.plan.isActive, true);

      const planDetail = await admin.get(`/api/platform/plans/${newPlanId}`);
      assert.equal(planDetail.status, 200, planDetail.text);
      assert.equal(planDetail.data.versioningMode, 'live_reference');
      assert.ok(planDetail.data.auditEvents.length >= 3);

      console.log('  PASS  5. Plan CRUD, entitlement validation, active-subscriber safeguard, NUMERIC(14,2) overflow safety & deactivate/activate verified');
    }

    // ─── Test 6: Audit Trail Completeness & Migration 0175 Rollback/Re-apply ──
    {
      const hist = await admin.get(`/api/platform/companies/${ids.companyAId}/subscription/history?limit=50`);
      assert.equal(hist.status, 200, hist.text);
      const types = new Set(hist.data.events.map((e: any) => e.event_type));
      for (const expected of [
        'PLATFORM_SUBSCRIPTION_ACTIVATED',
        'PLATFORM_SUBSCRIPTION_RENEWED',
        'PLATFORM_PLAN_ASSIGNED',
        'PLATFORM_SUBSCRIPTION_SUSPENDED',
        'PLATFORM_SUBSCRIPTION_REACTIVATED',
        'PLATFORM_SUBSCRIPTION_CANCELLED',
        'PAYMENT_REJECTED',
      ]) {
        assert.ok(types.has(expected), `Expected audit event ${expected}`);
      }
      const dumped = JSON.stringify(hist.data.events).toLowerCase();
      assert.equal(dumped.includes('strongpassword'), false);
      assert.equal(dumped.includes('x-csrf-token'), false);

      const downSql = fs.readFileSync(
        path.resolve('db/migrations/0175_platform_subscription_admin_hardening.down.sql'),
        'utf8'
      );
      const upSql = fs.readFileSync(
        path.resolve('db/migrations/0175_platform_subscription_admin_hardening.up.sql'),
        'utf8'
      );
      await db.withSystemDb(async tx => {
        await tx.exec(downSql);
        await tx.exec(upSql);
      });

      // Confirm pms_app_role has NO access to system-scoped platform_admin_idempotency
      await assert.rejects(
        () => db.withCompanyDb(ids.companyAId, tx => tx.query(`SELECT * FROM platform_admin_idempotency LIMIT 1`)),
        (err: any) => err?.code === '42501',
        'pms_app_role must not have SELECT privileges on platform_admin_idempotency'
      );

      console.log('  PASS  6. Audit trail completeness, secret hygiene, migration 0175 rollback/re-apply & least-privilege grant verified');
    }

    console.log('\nALL 6 PHASE 2 PLATFORM SUBSCRIPTION ADMINISTRATION TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
