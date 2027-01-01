/**
 * Phase 10: Numbered Payment Receipts, Reversals, Manual Refunds & Over/Underpayment Credits
 *
 * Verifies:
 *   1. Migration 0181 applies, rolls back (.down.sql), and re-applies cleanly
 *   2. Numbered payment receipt PDF generated on payment approval (RCP-YYYYMMDD-XXXXXX, %PDF-, immutable triggers)
 *   3. Tenant isolation (404 cross-tenant) & RBAC (403 non-platform-admin on settlement routes)
 *   4. Maker-checker enforcement (403 SELF_APPROVAL_FORBIDDEN + DB CHECK constraint)
 *   5. Partial & full refunds up to net paid; manual payout (bank_transfer / mobile_money + reference)
 *   6. Overpayment -> excess credited -> apply credit to later invoice AND refund credit
 *   7. Underpayment -> partially_paid invoice + partial_payment receipt + shortfall tracking
 *   8. Reversal (exact revert to prior state) AND reversal after a later upgrade (read_only grace)
 *   9. Reversal blocked while unpaid refund is pending/approved (PENDING_REFUND_EXISTS)
 *  10. Idempotency replay/conflict and concurrent refund/reversal/approval/payout races
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  createStandardSubscriptionInvoice,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  submitManualPayment,
  updateSubscriptionPlan,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (
    method: string,
    pathname: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {}
  ) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      csrf = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown) => req('PUT', p, b),
  };
}

async function run() {
  const srv = await startTestServer();
  try {
    const db = srv.db;

    // 1. Verify migration 0181 down -> up round-trip cleanly
    const downSql = await fs.readFile(
      path.resolve('db/migrations/0181_payment_receipts_reversals_refunds_credits.down.sql'),
      'utf8'
    );
    const upSql = await fs.readFile(
      path.resolve('db/migrations/0181_payment_receipts_reversals_refunds_credits.up.sql'),
      'utf8'
    );
    await db.withSystemDb(async tx => {
      await tx.exec(downSql);
      await tx.exec(upSql);
    });
    console.log('✓ migration 0181 down/up round-trip passed');

    // Login first platform admin
    const { client: admin1Raw, csrfToken: admin1Csrf } = await loginAdmin(srv.baseUrl);
    const admin1 = wrapClient(admin1Raw, admin1Csrf);
    const admin1Status = await admin1.get('/api/auth/status');
    const admin1UserId = Number(admin1Status.data.user.id);
    const admin1Username = String(admin1Status.data.user.username);

    await db.withSystemDb(async tx => {
      await grantPlatformAdmin(
        tx,
        { userId: admin1UserId, username: admin1Username },
        admin1UserId,
        'Phase 10 test bootstrap'
      );
      // Ensure seller profile is complete so invoicing works
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'PrintFlow Systems Ltd',
          address: 'Plot 12, Lilongwe',
          phone: '+265999000111',
          email: 'billing@printflow.mw',
          tpin: '12345678',
          paymentInstructions: {
            bank: [
              {
                bankName: 'Standard Bank',
                accountName: 'PrintFlow Systems Ltd',
                accountNumber: '9100001234567',
              },
            ],
            mobileMoney: [],
          },
        },
        { userId: admin1UserId, username: admin1Username }
      );

      // Ensure starter / silver / gold plans have non-zero prices
      const allPlans = await tx.query<{ id: number; slug: string }>(
        `SELECT id, slug FROM subscription_plans WHERE is_quote_only = FALSE ORDER BY sort_order ASC`
      );
      const priceMap = new Map<string, string>();
      let idx = 1;
      for (const p of allPlans.rows) {
        const monthly = `${10000 * idx}.00`;
        const annual = `${100000 * idx}.00`;
        priceMap.set(p.slug, monthly);
        await updateSubscriptionPlan(tx, {
          planId: Number(p.id),
          monthlyPrice: monthly,
          annualPrice: annual,
          annualPriceOverride: true,
          overrideReason: 'phase10 test pricing',
          reason: 'phase10 test pricing',
          actor: { userId: admin1UserId, username: admin1Username },
        });
        idx += 1;
      }
      assert.ok(allPlans.rows.length >= 2, 'Need at least two priced non-quote-only plans');
    });

    // Register Tenant A (owner) + Second Platform Admin + Tenant B (for cross-tenant checks)
    const tenantARaw = await createCookieClient(srv.baseUrl);
    const tenantA = wrapClient(tenantARaw);
    const regA = await tenantA.post('/api/auth/register', {
      username: 'owner_a_p10',
      email: 'owner_a_p10@example.test',
      password: 'Password123!',
      displayName: 'Owner A',
      companyName: 'Alpha Print Co',
    });
    assert.equal(regA.status, 201, `register tenantA failed: ${regA.text}`);
    await tenantA.post('/api/auth/login', { username: 'owner_a_p10', password: 'Password123!' });
    const statusA = await tenantA.get('/api/auth/status');
    const companyAId = Number(statusA.data.activeCompany.id);
    const userAId = Number(statusA.data.user.id);

    const admin2Raw = await createCookieClient(srv.baseUrl);
    const admin2 = wrapClient(admin2Raw);
    const regAdmin2 = await admin2.post('/api/auth/register', {
      username: 'plat_admin_2',
      email: 'plat_admin_2@example.test',
      password: 'Password123!',
      displayName: 'Platform Admin 2',
      companyName: 'Admin2 Org',
    });
    assert.equal(regAdmin2.status, 201, `register admin2 failed: ${regAdmin2.text}`);
    await admin2.post('/api/auth/login', { username: 'plat_admin_2', password: 'Password123!' });
    const statusAdmin2 = await admin2.get('/api/auth/status');
    const admin2UserId = Number(statusAdmin2.data.user.id);

    const tenantBRaw = await createCookieClient(srv.baseUrl);
    const tenantB = wrapClient(tenantBRaw);
    const regB = await tenantB.post('/api/auth/register', {
      username: 'owner_b_p10',
      email: 'owner_b_p10@example.test',
      password: 'Password123!',
      displayName: 'Owner B',
      companyName: 'Beta Print Co',
    });
    assert.equal(regB.status, 201, `register tenantB failed: ${regB.text}`);
    await tenantB.post('/api/auth/login', { username: 'owner_b_p10', password: 'Password123!' });
    const statusB = await tenantB.get('/api/auth/status');
    const companyBId = Number(statusB.data.activeCompany.id);

    await db.withSystemDb(async tx => {
      await grantPlatformAdmin(
        tx,
        { userId: admin1UserId, username: admin1Username },
        admin2UserId,
        'Second platform admin for maker-checker'
      );
      // Mark company A and B as production (non-demo) with trial subscriptions
      await tx.query(
        `UPDATE companies SET account_classification = 'production' WHERE id IN ($1, $2)`,
        [companyAId, companyBId]
      );
    });

    // Pick two non-quote-only plans sorted by sort_order ASC
    const { lowPlan, highPlan } = await db.withSystemDb(async tx => {
      const r = await tx.query<{ slug: string }>(
        `SELECT slug FROM subscription_plans WHERE is_quote_only = FALSE AND is_active = TRUE ORDER BY sort_order ASC, id ASC LIMIT 2`
      );
      const low = (await getPlanBySlug(tx, r.rows[0].slug))!;
      const high = (await getPlanBySlug(tx, r.rows[1].slug))!;
      return { lowPlan: low, highPlan: high };
    });

    // Ensure Tenant A starts on trial of lowPlan
    const beforeSubA = await db.withSystemDb(tx => getCompanySubscription(tx, companyAId));
    assert.ok(beforeSubA, 'Tenant A should have a subscription row');
    const initialStatus = beforeSubA.status;

    // 2. Non-platform-admin RBAC: Tenant A cannot access platform settlement endpoints
    const rbacRev = await tenantA.get('/api/platform/reversals');
    assert.equal(rbacRev.status, 403);
    const rbacRef = await tenantA.post('/api/platform/refunds', {
      refundSource: 'tenant_credit',
      companyId: companyAId,
      amount: '100.00',
      reason: 'unauthorized',
    });
    assert.equal(rbacRef.status, 403);
    console.log('✓ platform settlement RBAC rejects non-admins (403)');

    // 3. Create invoice -> submit payment -> approve -> verify numbered receipt PDF & immutability
    const { inv1, pay1 } = await db.withSystemDb(async tx => {
      const created = await createStandardSubscriptionInvoice(tx, {
        companyId: companyAId,
        invoiceType: 'new',
        planSlug: lowPlan.slug,
        billingCycle: 'monthly',
        createdBy: userAId,
        actorScope: 'owner',
      });
      const sub = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId: Number(created.invoice.id),
        paymentMethod: 'bank_transfer',
        paymentReference: 'BANK-P10-001',
        amountPaid: created.invoice.total_amount,
        actor: { userId: userAId, username: 'owner_a_p10', scope: 'owner' },
      });
      return { inv1: created.invoice, pay1: sub };
    });

    const approveRes = await admin1.post(`/api/platform/payments/${pay1.id}/verify`, {
      decision: 'approve',
    });
    assert.equal(approveRes.status, 200, `approve failed: ${approveRes.text}`);
    assert.ok(approveRes.data.receipt?.receipt_number, 'Receipt number must be issued on approval');
    const receipt1Id = Number(approveRes.data.receipt.id);
    const receipt1Number = String(approveRes.data.receipt.receipt_number);
    assert.match(receipt1Number, /^RCP-\d{8}-[A-Z0-9]{6}$/);

    // Verify receipt PDF downloads cleanly with proper headers for Tenant A and Platform Admin
    const tenantAPdf = await tenantARaw.request('GET', `/api/subscriptions/receipts/${receipt1Id}/pdf`);
    assert.equal(tenantAPdf.status, 200, `tenant receipt PDF failed: ${tenantAPdf.text}`);
    assert.match(String(tenantAPdf.headers.get('content-type') || ''), /application\/pdf/);
    assert.equal(tenantAPdf.headers.get('cache-control'), 'no-store');
    assert.equal(tenantAPdf.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(tenantAPdf.text.startsWith('%PDF-'), 'Receipt PDF must start with %PDF-');

    const tenantAPayPdf = await tenantARaw.request('GET', `/api/subscriptions/payments/${pay1.id}/receipt/pdf`);
    assert.equal(tenantAPayPdf.status, 200);
    assert.ok(tenantAPayPdf.text.startsWith('%PDF-'));

    const platPdf = await admin1Raw.request('GET', `/api/platform/receipts/${receipt1Id}/pdf`);
    assert.equal(platPdf.status, 200);
    assert.ok(platPdf.text.startsWith('%PDF-'));

    // Cross-tenant isolation: Tenant B CANNOT download Tenant A's receipt PDF
    const crossPdf = await tenantBRaw.request('GET', `/api/subscriptions/receipts/${receipt1Id}/pdf`);
    assert.equal(crossPdf.status, 404);
    const crossPayPdf = await tenantBRaw.request('GET', `/api/subscriptions/payments/${pay1.id}/receipt/pdf`);
    assert.equal(crossPayPdf.status, 404);

    // DB immutability triggers block UPDATE and DELETE on receipt row
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_payment_receipts SET amount_received = 1.00 WHERE id = $1`, [
            receipt1Id,
          ])
        ),
      /immutable/i
    );
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`DELETE FROM subscription_payment_receipts WHERE id = $1`, [receipt1Id])
        ),
      /immutable/i
    );
    console.log(`✓ numbered receipt PDF (${receipt1Number}), privacy, and immutability verified`);

    // 4. Partial refund, maker-checker refusal, concurrent refund race, manual payout
    const halfAmt = (Number(inv1.total_amount) / 2).toFixed(2);
    const overAmt = (Number(inv1.total_amount) + 1.0).toFixed(2);

    // Reject refund exceeding net paid
    const tooBig = await admin1.post('/api/platform/refunds', {
      refundSource: 'payment',
      paymentSubmissionId: pay1.id,
      amount: overAmt,
      reason: 'Too large refund test',
    });
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.data.code, 'REFUND_EXCEEDS_NET_PAID');

    // Request partial refund (50%) with idempotency key
    const refIdemKey = `ref-p10-${pay1.id}-half`;
    const refReq1 = await admin1.post(
      '/api/platform/refunds',
      {
        refundSource: 'payment',
        paymentSubmissionId: pay1.id,
        amount: halfAmt,
        reason: 'Partial goodwill refund',
      },
      { 'Idempotency-Key': refIdemKey }
    );
    assert.equal(refReq1.status, 201, `refund req failed: ${refReq1.text}`);
    const refund1Id = Number(refReq1.data.refund.id);

    // Idempotent replay with same key & payload returns 200 and same refund ID
    const refReplay = await admin1.post(
      '/api/platform/refunds',
      {
        refundSource: 'payment',
        paymentSubmissionId: pay1.id,
        amount: halfAmt,
        reason: 'Partial goodwill refund',
      },
      { 'Idempotency-Key': refIdemKey }
    );
    assert.equal(refReplay.status, 200);
    assert.equal(refReplay.data.idempotentReplay, true);
    assert.equal(Number(refReplay.data.refund.id), refund1Id);

    // Same idempotency key with DIFFERENT amount -> 409 conflict
    const refConflict = await admin1.post(
      '/api/platform/refunds',
      {
        refundSource: 'payment',
        paymentSubmissionId: pay1.id,
        amount: '10.00',
        reason: 'Different amount',
      },
      { 'Idempotency-Key': refIdemKey }
    );
    assert.equal(refConflict.status, 409);
    assert.equal(refConflict.data.code, 'IDEMPOTENCY_KEY_CONFLICT');

    // Reversal blocked while unpaid refund is pending!
    const blockedRev = await admin1.post(`/api/platform/payments/${pay1.id}/reversals`, {
      reasonCode: 'bounced',
      reason: 'Should fail while refund pending',
    });
    assert.equal(blockedRev.status, 409);
    assert.equal(blockedRev.data.code, 'PENDING_REFUND_EXISTS');

    // Concurrent race: two 60% refunds against the remaining 50% must both fail (or only allow within balance)
    const sixtyPct = (Number(inv1.total_amount) * 0.6).toFixed(2);
    const [race1, race2] = await Promise.all([
      admin1.post('/api/platform/refunds', {
        refundSource: 'payment',
        paymentSubmissionId: pay1.id,
        amount: sixtyPct,
        reason: 'Concurrent race 1',
      }),
      admin2.post('/api/platform/refunds', {
        refundSource: 'payment',
        paymentSubmissionId: pay1.id,
        amount: sixtyPct,
        reason: 'Concurrent race 2',
      }),
    ]);
    assert.equal(race1.status, 400);
    assert.equal(race2.status, 400);

    // Maker-checker: admin1 CANNOT approve their own refund request!
    const selfApproveRef = await admin1.post(`/api/platform/refunds/${refund1Id}/decide`, {
      decision: 'approve',
    });
    assert.equal(selfApproveRef.status, 403);
    assert.equal(selfApproveRef.data.code, 'SELF_APPROVAL_FORBIDDEN');

    // DB CHECK constraint also blocks self-approval directly
    await assert.rejects(() =>
      db.withSystemDb(tx =>
        tx.query(`UPDATE subscription_refunds SET approved_by = requested_by, status = 'approved' WHERE id = $1`, [
          refund1Id,
        ])
      )
    );

    // Second platform admin approves (concurrent double approve -> both return 200 cleanly)
    const [appR1, appR2] = await Promise.all([
      admin2.post(`/api/platform/refunds/${refund1Id}/decide`, {
        decision: 'approve',
        decisionNotes: 'Verified by second admin',
      }),
      admin2.post(`/api/platform/refunds/${refund1Id}/decide`, {
        decision: 'approve',
        decisionNotes: 'Verified by second admin',
      }),
    ]);
    assert.equal(appR1.status, 200);
    assert.equal(appR2.status, 200);

    // Manual payout requires valid reference
    const badPayout = await admin1.post(`/api/platform/refunds/${refund1Id}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'X',
    });
    assert.equal(badPayout.status, 400);

    const payout1 = await admin1.post(`/api/platform/refunds/${refund1Id}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'BANK-REF-P10-01',
    });
    assert.equal(payout1.status, 200, `payout failed: ${payout1.text}`);
    assert.equal(payout1.data.refund.status, 'paid');

    // Replay payout with identical method & ref returns 200 idempotentReplay
    const payoutReplay = await admin1.post(`/api/platform/refunds/${refund1Id}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'BANK-REF-P10-01',
    });
    assert.equal(payoutReplay.status, 200);
    assert.equal(payoutReplay.data.idempotentReplay, true);

    // Verify payment detail shows exact net_paid = remaining 50%
    const detailAfterRef = await admin1.get(`/api/platform/payments/${pay1.id}`);
    assert.equal(detailAfterRef.status, 200);
    assert.equal(detailAfterRef.data.payment.refunded_amount, halfAmt);
    assert.equal(detailAfterRef.data.payment.net_paid, halfAmt);
    assert.equal(detailAfterRef.data.payment.available_to_refund, halfAmt);

    // Tenant A sees refund in billing history; Tenant B does not
    const tenantARefs = await tenantA.get('/api/subscriptions/refunds');
    assert.equal(tenantARefs.status, 200);
    assert.equal(tenantARefs.data.refunds.length, 1);
    assert.equal(tenantARefs.data.refunds[0].payout_reference, 'BANK-REF-P10-01');
    const tenantBRefs = await tenantB.get('/api/subscriptions/refunds');
    assert.equal(tenantBRefs.data.refunds.length, 0);
    console.log('✓ partial refund, maker-checker, idempotency, concurrency & manual payout verified');

    // 5. Concurrent payment reversal race & exact revert (no later upgrade yet on a fresh payment? Let's test exact revert on Tenant B!)
    const { invB, payB } = await db.withSystemDb(async tx => {
      const created = await createStandardSubscriptionInvoice(tx, {
        companyId: companyBId,
        invoiceType: 'new',
        planSlug: lowPlan.slug,
        billingCycle: 'monthly',
        createdBy: Number(statusB.data.user.id),
        actorScope: 'owner',
      });
      const sub = await submitManualPayment(tx, {
        companyId: companyBId,
        invoiceId: Number(created.invoice.id),
        paymentMethod: 'airtel_money',
        paymentReference: 'AIRTEL-B-001',
        amountPaid: created.invoice.total_amount,
        actor: { userId: Number(statusB.data.user.id), username: 'owner_b_p10', scope: 'owner' },
      });
      await verifyManualPayment(tx, {
        submissionId: Number(sub.id),
        decision: 'approve',
        actor: { userId: admin1UserId, username: admin1Username },
      });
      return { invB: created.invoice, payB: sub };
    });
    const subBActive = await db.withSystemDb(tx => getCompanySubscription(tx, companyBId));
    assert.equal(subBActive?.status, 'active');

    // Concurrent reversal request race: exactly one succeeds (201), one gets 409 REVERSAL_ALREADY_EXISTS
    const [revRace1, revRace2] = await Promise.all([
      admin1.post(`/api/platform/payments/${payB.id}/reversals`, {
        reasonCode: 'bounced',
        reason: 'Cheque bounced 1',
      }),
      admin2.post(`/api/platform/payments/${payB.id}/reversals`, {
        reasonCode: 'bounced',
        reason: 'Cheque bounced 2',
      }),
    ]);
    const revStatuses = [revRace1.status, revRace2.status].sort();
    assert.deepEqual(revStatuses, [201, 409], `Expected [201, 409], got ${revStatuses}`);
    const winnerRev = revRace1.status === 201 ? revRace1 : revRace2;
    const winnerRequester = revRace1.status === 201 ? admin1 : admin2;
    const checker = revRace1.status === 201 ? admin2 : admin1;
    const revBId = Number(winnerRev.data.reversal.id);

    // Maker-checker blocks self-approval of reversal
    const selfRev = await winnerRequester.post(`/api/platform/reversals/${revBId}/decide`, {
      decision: 'approve',
    });
    assert.equal(selfRev.status, 403);
    assert.equal(selfRev.data.code, 'SELF_APPROVAL_FORBIDDEN');

    // Second admin approves exact revert
    const approveRevB = await checker.post(`/api/platform/reversals/${revBId}/decide`, {
      decision: 'approve',
      decisionNotes: 'Confirmed bounced transfer',
    });
    assert.equal(approveRevB.status, 200, `approve reversal failed: ${approveRevB.text}`);
    assert.equal(approveRevB.data.reversal.reversal_mode, 'exact_revert');
    const subBAfterRev = await db.withSystemDb(tx => getCompanySubscription(tx, companyBId));
    assert.equal(subBAfterRev?.status, initialStatus);
    const invBAfter = await db.withSystemDb(tx =>
      tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invB.id])
    );
    assert.equal(invBAfter.rows[0].status, 'reversed');
    // Original payment submission remains untouched as 'approved'
    const payBAfter = await db.withSystemDb(tx =>
      tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [payB.id])
    );
    assert.equal(payBAfter.rows[0].status, 'approved');
    console.log('✓ exact payment reversal, concurrent reversal race & maker-checker verified');

    // 6. Reversal AFTER a later upgrade (Tenant A: already paid lowPlan -> now upgrade to highPlan -> reverse pay1)
    const { upgradePay } = await db.withSystemDb(async tx => {
      const upg = await createUpgradeProrationInvoice(tx, {
        companyId: companyAId,
        targetPlanSlug: highPlan.slug,
        billingCycle: 'monthly',
        createdBy: admin1UserId,
        idempotencyKey: `upg-p10-${companyAId}`,
        isPlatformAdmin: true,
        actorScope: 'platform_admin',
      });
      const sub = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId: Number(upg.invoice.id),
        paymentMethod: 'bank_transfer',
        paymentReference: 'UPG-P10-HIGH',
        amountPaid: upg.invoice.total_amount,
        actor: { userId: userAId, username: 'owner_a_p10', scope: 'owner' },
      });
      await verifyManualPayment(tx, {
        submissionId: Number(sub.id),
        decision: 'approve',
        actor: { userId: admin1UserId, username: admin1Username },
      });
      return { upgradePay: sub };
    });
    assert.ok(upgradePay.id);

    const revAReq = await admin1.post(`/api/platform/payments/${pay1.id}/reversals`, {
      reasonCode: 'fraudulent',
      reason: 'Chargeback on original payment after upgrade',
    });
    assert.equal(revAReq.status, 201, `revAReq failed: ${revAReq.text}`);
    const revAId = Number(revAReq.data.reversal.id);
    // Amount reversed is net paid (the remaining 50% after the earlier partial refund!)
    assert.equal(revAReq.data.reversal.reversed_amount, halfAmt);

    const approveRevA = await admin2.post(`/api/platform/reversals/${revAId}/decide`, {
      decision: 'approve',
      decisionNotes: 'Move to read-only grace pending reconciliation',
    });
    assert.equal(approveRevA.status, 200, `approveRevA failed: ${approveRevA.text}`);
    assert.equal(approveRevA.data.reversal.reversal_mode, 'after_later_upgrade_read_only');
    const subAAfterUpgRev = await db.withSystemDb(tx => getCompanySubscription(tx, companyAId));
    assert.equal(subAAfterUpgRev?.status, 'read_only');
    console.log('✓ reversal after later upgrade moves to read_only grace pending reconciliation');

    // 7. Overpayment -> excess tenant credit -> apply to later invoice + refund remainder
    const invOver = await db.withSystemDb(tx =>
      createStandardSubscriptionInvoice(tx, {
        companyId: companyBId,
        invoiceType: 'new',
        planSlug: lowPlan.slug,
        billingCycle: 'monthly',
        createdBy: admin1UserId,
        isPlatformAdmin: true,
        actorScope: 'platform_admin',
      })
    );
    const totalB = Number(invOver.invoice.total_amount);
    const overReceived = (totalB + 7500).toFixed(2);
    const overRes = await admin1.post(
      `/api/platform/invoices/${invOver.invoice.id}/overpayment`,
      {
        amountReceived: overReceived,
        paymentMethod: 'bank_transfer',
        paymentReference: 'OVER-B-001',
        notes: 'Customer sent extra MWK 7,500',
      },
      { 'Idempotency-Key': `over-b-${invOver.invoice.id}` }
    );
    assert.equal(overRes.status, 201, `overpayment failed: ${overRes.text}`);
    assert.equal(overRes.data.creditBalance, '7500.00');

    // Tenant credit ledger is append-only (immutability trigger)
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`DELETE FROM subscription_tenant_credits WHERE company_id = $1`, [companyBId])
        ),
      /immutable/i
    );

    // Apply MWK 3,000 of Tenant B's credit toward a new invoice, leaving 4,500 credit
    const invApply = await db.withSystemDb(tx =>
      createStandardSubscriptionInvoice(tx, {
        companyId: companyBId,
        invoiceType: 'renewal',
        planSlug: lowPlan.slug,
        billingCycle: 'monthly',
        createdBy: admin1UserId,
        isPlatformAdmin: true,
        actorScope: 'platform_admin',
      })
    );
    const applyRes = await admin1.post(
      `/api/platform/invoices/${invApply.invoice.id}/apply-credit`,
      { amount: '3000.00', notes: 'Apply partial credit' },
      { 'Idempotency-Key': `apply-b-${invApply.invoice.id}` }
    );
    assert.equal(applyRes.status, 201, `apply credit failed: ${applyRes.text}`);
    assert.equal(applyRes.data.creditBalance, '4500.00');
    assert.equal(applyRes.data.settled, false);
    assert.ok(applyRes.data.receipt?.receipt_number);

    // Record explicit underpayment on invApply (remaining balance = totalB - 3000)
    const underAmt = '2000.00';
    const underRes = await admin1.post(
      `/api/platform/invoices/${invApply.invoice.id}/underpayment`,
      {
        amountReceived: underAmt,
        paymentMethod: 'tnm_mpamba',
        paymentReference: 'MPAMBA-PART-01',
        notes: 'First partial instalment',
      },
      { 'Idempotency-Key': `under-b-${invApply.invoice.id}` }
    );
    assert.equal(underRes.status, 201, `underpayment failed: ${underRes.text}`);
    assert.equal(underRes.data.invoiceStatus, 'partially_paid');
    assert.equal(underRes.data.remainingBalance, (totalB - 3000 - 2000).toFixed(2));
    assert.ok(underRes.data.receipt?.receipt_number);

    // Refund remaining MWK 4,500 overpayment credit via maker-checker + manual mobile_money payout
    const credRefReq = await admin1.post('/api/platform/refunds', {
      refundSource: 'tenant_credit',
      companyId: companyBId,
      amount: '4500.00',
      reason: 'Refund unused overpayment excess',
    });
    assert.equal(credRefReq.status, 201, `credit refund req failed: ${credRefReq.text}`);
    const credRefId = Number(credRefReq.data.refund.id);
    const credRefApprove = await admin2.post(`/api/platform/refunds/${credRefId}/decide`, {
      decision: 'approve',
    });
    assert.equal(credRefApprove.status, 200);
    const credRefPaid = await admin1.post(`/api/platform/refunds/${credRefId}/payout`, {
      payoutMethod: 'mobile_money',
      payoutReference: 'MM-REFUND-4500',
    });
    assert.equal(credRefPaid.status, 200);
    assert.equal(credRefPaid.data.refund.status, 'paid');

    // Cross-tenant credit check: Tenant A sees 0.00, NOT Tenant B's credit entries
    const creditsA = await tenantA.get('/api/subscriptions/credits');
    assert.equal(creditsA.status, 200);
    assert.equal(creditsA.data.balance, '0.00');
    const creditsB = await tenantB.get('/api/subscriptions/credits');
    assert.equal(creditsB.status, 200);
    // Tenant B still has the MWK 2,000 from the underpayment receipt!
    assert.equal(creditsB.data.balance, '2000.00');
    console.log('✓ overpayment credit, apply-credit, underpayment (partially_paid), and credit refund verified');

    // 8. Historical self-approved refund (created under 0189) payout under 0190 without rewriting history
    const mig0189DownSql = await fs.readFile(
      path.resolve('db/migrations/0189_single_superuser_approval_policy.down.sql'),
      'utf8'
    );
    const mig0190UpSql = await fs.readFile(
      path.resolve('db/migrations/0190_enforce_refund_reversal_maker_checker.up.sql'),
      'utf8'
    );
    const { legacyRefundId, origApprovedAt } = await db.withSystemDb(async tx => {
      // Simulate pre-0190 state where single-superuser 0189 allowed approved_by = requested_by.
      await tx.query(`ALTER TABLE subscription_refunds DROP CONSTRAINT IF EXISTS chk_sub_refund_maker_checker`);
      await tx.query(`DROP TRIGGER IF EXISTS trg_sub_refund_maker_checker ON subscription_refunds`);
      const ins = await tx.query<{ id: number; approved_at: string }>(
        `INSERT INTO subscription_refunds (
           company_id, refund_source, amount, currency, reason, status,
           requested_by, requested_at, approved_by, approved_at, decision_notes
         ) VALUES (
           $1, 'tenant_credit', 500.00, 'MWK', 'Pre-0190 single-superuser refund',
           'approved', $2, NOW() - INTERVAL '2 days', $2, NOW() - INTERVAL '1 day',
           'Approved under 0189 single-superuser policy'
         )
         RETURNING id, approved_at::text`,
        [companyBId, admin1UserId]
      );
      await tx.exec(mig0190UpSql);
      return {
        legacyRefundId: Number(ins.rows[0].id),
        origApprovedAt: String(ins.rows[0].approved_at),
      };
    });

    // Direct SQL self-approval on a new/requested row is strictly blocked by trg_sub_refund_maker_checker (23514)
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(
            `INSERT INTO subscription_refunds (
               company_id, refund_source, amount, currency, reason, status,
               requested_by, approved_by, approved_at
             ) VALUES ($1, 'tenant_credit', 100.00, 'MWK', 'New self-approve attempt', 'approved', $2, $2, NOW())`,
            [companyBId, admin1UserId]
          )
        ),
      (err: any) => err?.code === '23514'
    );

    // Mutating amount or approved_by on the historical self-approved row is strictly blocked (23514)
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_refunds SET amount = 999.00 WHERE id = $1`, [legacyRefundId])
        ),
      (err: any) => err?.code === '23514'
    );
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_refunds SET approved_by = $2 WHERE id = $1 AND status = 'approved' AND amount = 500.00`, [
            legacyRefundId,
            admin1UserId,
          ])
        ),
      (err: any) => err?.code === '23514'
    );

    // Payout without payoutNotes fails closed (400 LEGACY_PAYOUT_NOTE_REQUIRED)
    const missingNotePayout = await admin1.post(`/api/platform/refunds/${legacyRefundId}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'BANK-LEGACY-500',
    });
    assert.equal(missingNotePayout.status, 400);
    assert.equal(missingNotePayout.data.code, 'LEGACY_PAYOUT_NOTE_REQUIRED');

    // Payout WITH payoutNotes succeeds, preserves requested_by === approved_by & approved_at, and writes legacySelfApproved audit metadata
    const legacyPaid = await admin1.post(`/api/platform/refunds/${legacyRefundId}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'BANK-LEGACY-500',
      payoutNotes: 'Verified bank transfer for historical 0189 refund',
    });
    assert.equal(legacyPaid.status, 200, `legacy payout failed: ${legacyPaid.text}`);
    assert.equal(legacyPaid.data.refund.status, 'paid');
    assert.equal(Number(legacyPaid.data.refund.requested_by), admin1UserId);
    assert.equal(Number(legacyPaid.data.refund.approved_by), admin1UserId);

    const legacyCheck = await db.withSystemDb(async tx => {
      const refRow = await tx.query<{ requested_by: number; approved_by: number; approved_at: string; status: string }>(
        `SELECT requested_by, approved_by, approved_at::text, status FROM subscription_refunds WHERE id = $1`,
        [legacyRefundId]
      );
      const audRow = await tx.query<{ new_state: any }>(
        `SELECT new_state FROM subscription_audit_events
          WHERE entity_type = 'subscription_refunds' AND entity_id = $1 AND event_type = 'REFUND_PAID'
          ORDER BY id DESC LIMIT 1`,
        [legacyRefundId]
      );
      return { ref: refRow.rows[0], auditNew: audRow.rows[0]?.new_state };
    });
    assert.equal(legacyCheck.ref.status, 'paid');
    assert.equal(Number(legacyCheck.ref.requested_by), admin1UserId);
    assert.equal(Number(legacyCheck.ref.approved_by), admin1UserId);
    assert.equal(legacyCheck.ref.approved_at, origApprovedAt);
    assert.equal(legacyCheck.auditNew?.legacySelfApproved, true);
    assert.equal(Number(legacyCheck.auditNew?.originalRequestedBy), admin1UserId);
    assert.equal(Number(legacyCheck.auditNew?.originalApprovedBy), admin1UserId);

    // Idempotent replay succeeds cleanly
    const legacyReplay = await admin1.post(`/api/platform/refunds/${legacyRefundId}/payout`, {
      payoutMethod: 'bank_transfer',
      payoutReference: 'BANK-LEGACY-500',
      payoutNotes: 'Verified bank transfer for historical 0189 refund',
    });
    assert.equal(legacyReplay.status, 200);
    assert.equal(legacyReplay.data.idempotentReplay, true);
    void mig0189DownSql;
    console.log('✓ historical self-approved 0189 refund payout under 0190 (immutable history + audited) verified');

    console.log('\nPASS: phase10-receipts-reversals-refunds-credits');
  } finally {
    await srv.close();
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
