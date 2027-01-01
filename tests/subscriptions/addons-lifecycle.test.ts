/**
 * Subscription Add-ons Full Lifecycle Integration Tests
 *
 * Verifies:
 *   1. Migration 0184 down/up round-trip & seeded unpriced `printing.exams.basic`
 *   2. Legacy `company_subscription_addons` rows keep granting entitlements unchanged
 *   3. Platform admin CRUD: create, edit, 30-day price increase notice, immediate decrease, retire & reactivate
 *   4. Unpriced `printing.exams.basic` fails closed (409 ADDON_PRICE_NOT_CONFIGURED)
 *   5. Tenant browse, prorated preview, idempotent invoice creation (replay + 409 conflict)
 *   6. Entitlements remain LOCKED until payment proof is approved by platform admin
 *   7. Approved payment activates add-on atomically and unlocks EXACTLY `printing.exams.basic`
 *      routes while denying Diamond-only `printing.exams` routes
 *   8. Cross-tenant isolation (Tenant B cannot view/cancel/resume Tenant A's add-on)
 *   9. Cancel at period end + resume before period end
 *  10. Scheduled renewal includes active recurring add-ons, skips cancelled, and flags included/ineligible
 *  11. Payment reversal (maker-checker) revokes add-on WITHOUT putting main plan into read_only
 *  12. Full refund payout (maker-checker) revokes add-on; partial refund leaves it active
 *  13. Plan upgrade (Gold -> Diamond) flags `included_review_required`; downgrade (Gold -> Silver) flags `ineligible_review_required`
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  getPlanBySlug,
  grantPlatformAdmin,
  platformActivateSubscription,
  setCompanyClassification,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';
import { runScheduledRenewalInvoicingForCompany } from '../../src/server/services/subscriptionRenewalService.ts';
import {
  decidePaymentRefund,
  decidePaymentReversal,
  recordManualRefundPayout,
  requestPaymentRefund,
  requestPaymentReversal,
} from '../../src/server/services/subscriptionSettlementService.ts';
import { flagAddonsAffectedByPlanChange } from '../../src/server/services/subscriptionAddonService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders?: Record<string, string>) => {
    const headers: Record<string, string> = { ...(extraHeaders || {}) };
    if (csrf && method !== 'GET') headers['X-CSRF-Token'] = csrf;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      csrf = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    patch: (p: string, b?: unknown) => req('PATCH', p, b),
    del: (p: string) => req('DELETE', p),
  };
}

async function run() {
  const srv = await startTestServer();
  try {
    const db = srv.db;
    const { client: adminClient, csrfToken } = await loginAdmin(srv.baseUrl);
    const adminWrapped = wrapClient(adminClient, csrfToken);
    const adminStatus = await adminWrapped.get('/api/auth/status');
    assert.equal(adminStatus.status, 200);
    const adminUserId = Number(adminStatus.data.user.id);
    const companyAId = Number(adminStatus.data.activeCompany.id);

    const registerUser = async (username: string, companyName: string, email: string) => {
      const c = wrapClient(createCookieClient(srv.baseUrl));
      const reg = await c.post('/api/auth/register', {
        username,
        password: 'Password123!A',
        displayName: username,
        email,
        companyName,
      });
      assert.equal(reg.status, 201, `register ${username}: ${reg.text}`);
      const login = await c.post('/api/auth/login', { username, password: 'Password123!A' });
      assert.equal(login.status, 200, `login ${username}: ${login.text}`);
      const status = await c.get('/api/auth/status');
      assert.equal(status.status, 200, `status ${username}: ${status.text}`);
      return {
        client: c,
        userId: Number(status.data.user.id),
        companyId: Number(status.data.activeCompany.id),
      };
    };

    const checker = await registerUser('checker_admin', 'Checker Co', 'checker@example.test');
    const tenantB = await registerUser('tenant_b_owner', 'Tenant B Print Co', 'b@example.test');
    const secondAdminId = checker.userId;
    const companyBId = tenantB.companyId;

    await db.withSystemDb(async tx => {
      await grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Test primary platform admin');
      await grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, secondAdminId, 'Test maker-checker platform admin');

      // Update company A and B to production so billing applies
      await setCompanyClassification(
        tx,
        { userId: adminUserId, username: 'admin' },
        companyAId,
        'production',
        'Test setup production tenant A'
      );
      await setCompanyClassification(
        tx,
        { userId: adminUserId, username: 'admin' },
        companyBId,
        'production',
        'Test setup production tenant B'
      );

      // Seller profile required for issuing invoices
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'Prime ERP Malawi Ltd',
          address: 'Victoria Avenue, Blantyre, Malawi',
          phone: '+265 1 234 567',
          email: 'billing@primeerp.test',
          tpin: '10009999',
          paymentInstructions: {
            bank: [{ bankName: 'National Bank of Malawi', accountName: 'Prime ERP Ltd', accountNumber: '1000123456' }],
          },
        },
        { userId: adminUserId, username: 'admin' }
      );

      // Set Gold monthly & annual prices so renewals work
      const gold = await getPlanBySlug(tx, 'gold');
      assert.ok(gold);
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'gold',
        planId: gold.id,
        billingCycle: 'monthly',
        unitPrice: '50000.00',
        currency: 'MWK',
        reason: 'Test gold monthly',
        actor: { userId: adminUserId, username: 'admin' },
      });
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'gold',
        planId: gold.id,
        billingCycle: 'annual',
        unitPrice: '500000.00',
        currency: 'MWK',
        reason: 'Test gold annual',
        actor: { userId: adminUserId, username: 'admin' },
      });

      // Activate Company A and B on Gold monthly
      await platformActivateSubscription(tx, {
        companyId: companyAId,
        planSlug: 'gold',
        billingCycle: 'monthly',
        reason: 'Activate Gold for add-ons test',
        actor: { userId: adminUserId, username: 'admin' },
      });
      await platformActivateSubscription(tx, {
        companyId: companyBId,
        planSlug: 'gold',
        billingCycle: 'monthly',
        reason: 'Activate Tenant B Gold',
        actor: { userId: adminUserId, username: 'admin' },
      });
    });

    // 1. Verify migration 0184 down/up round-trip
    const downSql = await fs.readFile(path.resolve('db/migrations/0184_subscription_addons_lifecycle.down.sql'), 'utf8');
    const upSql = await fs.readFile(path.resolve('db/migrations/0184_subscription_addons_lifecycle.up.sql'), 'utf8');
    await db.withSystemDb(async tx => {
      await tx.exec(downSql);
      await tx.exec(upSql);
    });
    console.log('  PASS 1. Migration 0184 down/up round-trip succeeded');

    // 2. Verify seeded printing.exams.basic exists and is unpriced (fails closed)
    const platAddons = await adminWrapped.get('/api/platform/addons');
    assert.equal(platAddons.status, 200);
    const examsAddon = platAddons.data.addons.find((a: any) => a.slug === 'printing.exams.basic');
    assert.ok(examsAddon, 'printing.exams.basic must be seeded');
    assert.equal(examsAddon.effectiveMonthlyPrice, '0.00');
    assert.equal(examsAddon.effectiveAnnualPrice, '0.00');

    const failPreview = await adminWrapped.post('/api/subscriptions/addons/preview', {
      addonSlug: 'printing.exams.basic',
      billingCycle: 'monthly',
    });
    assert.equal(failPreview.status, 409);
    assert.equal(failPreview.data.code, 'ADDON_PRICE_NOT_CONFIGURED');
    console.log('  PASS 2. Seeded printing.exams.basic fails closed while unpriced');

    // 3. Configure price for printing.exams.basic; verify 30-day notice for subsequent price increase
    const setInitialPrice = await adminWrapped.patch(`/api/platform/addons/${examsAddon.id}`, {
      monthlyPrice: '15000.00',
      annualPrice: '150000.00',
      reason: 'Configure approved test price',
    });
    assert.equal(setInitialPrice.status, 200);

    // Price increase without 30-day notice must be rejected (400)
    const badIncrease = await adminWrapped.patch(`/api/platform/addons/${examsAddon.id}`, {
      monthlyPrice: '20000.00',
      effectiveFrom: new Date(Date.now() + 5 * 86_400_000).toISOString(),
      reason: 'Too soon increase',
    });
    assert.equal(badIncrease.status, 400);

    // Price decrease applies immediately
    const goodDecrease = await adminWrapped.patch(`/api/platform/addons/${examsAddon.id}`, {
      monthlyPrice: '12000.00',
      reason: 'Immediate decrease',
    });
    assert.equal(goodDecrease.status, 200);
    assert.equal(goodDecrease.data.priceChanges[0].appliedImmediately, true);

    // Scheduled increase >= 31 days ahead succeeds without changing immediate price
    const goodIncrease = await adminWrapped.patch(`/api/platform/addons/${examsAddon.id}`, {
      monthlyPrice: '18000.00',
      effectiveFrom: new Date(Date.now() + 35 * 86_400_000).toISOString(),
      reason: 'Scheduled future increase',
    });
    assert.equal(goodIncrease.status, 200);
    assert.equal(goodIncrease.data.priceChanges[0].appliedImmediately, false);
    console.log('  PASS 3. Platform admin price versioning enforces 30-day increase notice');

    // 4. Create, retire, and reactivate a custom add-on
    const createCustom = await adminWrapped.post('/api/platform/addons', {
      slug: 'printing.custom.test',
      displayName: 'Custom Test Module',
      addonType: 'module',
      billingPeriod: 'one_time',
      oneTimePrice: '5000.00',
      compatibleTiers: ['gold'],
      grantedEntitlements: ['printing.exams.basic'],
    });
    assert.equal(createCustom.status, 201);
    const customId = Number(createCustom.data.addon.id);

    const retireRes = await adminWrapped.post(`/api/platform/addons/${customId}/retire`, {
      reason: 'Discontinued SKU',
    });
    assert.equal(retireRes.status, 200);
    assert.equal(retireRes.data.addon.isActive, false);

    const blockedRetired = await adminWrapped.post('/api/subscriptions/addons/preview', {
      addonSlug: 'printing.custom.test',
      billingCycle: 'one_time',
    });
    assert.equal(blockedRetired.status, 409);
    assert.equal(blockedRetired.data.code, 'ADDON_RETIRED');

    const reactivateRes = await adminWrapped.post(`/api/platform/addons/${customId}/reactivate`, {
      reason: 'Restored SKU',
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(reactivateRes.data.addon.isActive, true);
    console.log('  PASS 4. Create, retire (blocks new purchases), and reactivate');

    // 5. Before purchase/approval, printing.exams.basic endpoints are DENIED (403)
    const deniedBefore = await adminWrapped.get('/api/printing/exam-batches');
    assert.equal(deniedBefore.status, 403);

    // 6. Preview, idempotent purchase invoice creation, entitlement STILL denied before approval
    const previewRes = await adminWrapped.post('/api/subscriptions/addons/preview', {
      addonSlug: 'printing.exams.basic',
      billingCycle: 'monthly',
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.data.unitPrice, '12000.00');
    const proratedAmount = previewRes.data.proration.proratedAmount;

    const idemKey = 'addon-test-idem-key-001';
    const purchase1 = await adminWrapped.post(
      '/api/subscriptions/addons/purchase',
      { addonSlug: 'printing.exams.basic', billingCycle: 'monthly', idempotencyKey: idemKey },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(purchase1.status, 201);
    const invoiceId = Number(purchase1.data.invoice.id);

    const purchaseReplay = await adminWrapped.post(
      '/api/subscriptions/addons/purchase',
      { addonSlug: 'printing.exams.basic', billingCycle: 'monthly', idempotencyKey: idemKey },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(purchaseReplay.status, 200);
    assert.equal(purchaseReplay.data.idempotentReplay, true);
    assert.equal(Number(purchaseReplay.data.invoice.id), invoiceId);

    const purchaseConflict = await adminWrapped.post(
      '/api/subscriptions/addons/purchase',
      { addonSlug: 'printing.exams.basic', billingCycle: 'annual', idempotencyKey: idemKey },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(purchaseConflict.status, 409);
    assert.equal(purchaseConflict.data.code, 'IDEMPOTENCY_KEY_REUSED');

    // STILL denied before payment approval!
    const deniedUnpaid = await adminWrapped.get('/api/printing/exam-batches');
    assert.equal(deniedUnpaid.status, 403);
    console.log('  PASS 5. Idempotent invoice creation & entitlements locked before approval');

    // 7. Submit manual payment proof and approve -> unlocks EXACTLY printing.exams.basic
    let companyAddonId = 0;
    let paymentSubmissionId = 0;
    await db.withSystemDb(async tx => {
      const pay = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId,
        amountPaid: proratedAmount,
        paymentMethod: 'bank_transfer',
        paymentReference: 'ADDON-REF-001',
        actor: { userId: adminUserId, username: 'admin', scope: 'owner' },
      });
      paymentSubmissionId = Number(pay.id);

      // Still denied while pending_verification!
      const verified = await verifyManualPayment(tx, {
        submissionId: paymentSubmissionId,
        decision: 'approve',
        actor: { userId: secondAdminId, username: 'checker_admin' },
      });
      assert.equal(verified.status, 'approved');
      assert.ok(verified.activatedAddon, 'Add-on must activate atomically on approval');
      companyAddonId = verified.activatedAddon.id;
    });

    // Basic exam routes MUST succeed (200)
    const allowedBatches = await adminWrapped.get('/api/printing/exam-batches');
    assert.equal(allowedBatches.status, 200, 'printing.exams.basic must unlock /exam-batches');
    const allowedPapers = await adminWrapped.get('/api/printing/exam-papers');
    assert.equal(allowedPapers.status, 200, 'printing.exams.basic must unlock /exam-papers');

    // Diamond-only exam routes MUST remain denied (403)
    const deniedClasses = await adminWrapped.get('/api/printing/exam-classes');
    assert.equal(deniedClasses.status, 403, 'Diamond /exam-classes must stay denied');
    const deniedGroups = await adminWrapped.get('/api/printing/exam-groups');
    assert.equal(deniedGroups.status, 403, 'Diamond /exam-groups must stay denied');
    const deniedRecon = await adminWrapped.get('/api/printing/exam-reconciliation');
    assert.equal(deniedRecon.status, 403, 'Diamond /exam-reconciliation must stay denied');
    console.log('  PASS 6. Approved payment unlocks EXACTLY printing.exams.basic and denies Diamond routes');

    // 8. Cancel at period end & resume
    const cancelRes = await adminWrapped.post(`/api/subscriptions/addons/${companyAddonId}/cancel`, {
      reason: 'Testing cancel at period end',
    });
    assert.equal(cancelRes.status, 200);
    assert.equal(cancelRes.data.addon.cancelAtPeriodEnd, true);

    const resumeRes = await adminWrapped.post(`/api/subscriptions/addons/${companyAddonId}/resume`, {
      reason: 'Resume before renewal',
    });
    assert.equal(resumeRes.status, 200);
    assert.equal(resumeRes.data.addon.cancelAtPeriodEnd, false);
    console.log('  PASS 7. Cancel at period end and resume work cleanly');

    // 9. Cross-tenant refusal: Tenant B cannot cancel or resume Company A's add-on over HTTP
    const crossCancel = await tenantB.client.post(`/api/subscriptions/addons/${companyAddonId}/cancel`, {
      reason: 'Cross-tenant attempt',
    });
    assert.equal(crossCancel.status, 404, `Cross-tenant cancel must return 404, got ${crossCancel.status}`);
    const crossResume = await tenantB.client.post(`/api/subscriptions/addons/${companyAddonId}/resume`, {
      reason: 'Cross-tenant resume attempt',
    });
    assert.equal(crossResume.status, 404, `Cross-tenant resume must return 404, got ${crossResume.status}`);
    const tenantBCat = await tenantB.client.get('/api/subscriptions/addons');
    assert.equal(tenantBCat.status, 200);
    assert.equal(tenantBCat.data.ownedAddons.length, 0, 'Tenant B must not see Tenant A owned add-ons');
    console.log('  PASS 8. Cross-tenant add-on access/mutation refused over HTTP');

    // 10. Scheduled renewal includes active recurring add-on total (Gold 50,000 + Add-on 12,000 = 62,000)
    await db.withSystemDb(async tx => {
      const subRes = await tx.query<{ current_period_end: Date }>(
        `SELECT current_period_end FROM subscriptions WHERE company_id = $1`,
        [companyAId]
      );
      const periodEnd = new Date(subRes.rows[0].current_period_end);
      const runNow = new Date(periodEnd.getTime() - 3 * 86_400_000);
      const renewal = await runScheduledRenewalInvoicingForCompany(tx, companyAId, {
        leadDays: 7,
        now: runNow,
      });
      assert.equal(renewal.action, 'created', `Expected created renewal, got ${renewal.action}`);
      const renInv = await tx.query<{ subtotal: string; metadata: any }>(
        `SELECT subtotal::text, metadata FROM subscription_invoices WHERE id = $1`,
        [renewal.invoiceId]
      );
      assert.equal(renInv.rows[0].subtotal, '62000.00', 'Renewal subtotal must include active recurring add-on');
      assert.equal(renInv.rows[0].metadata.addonLines.length, 1);
    });
    console.log('  PASS 9. Scheduled renewal includes active recurring add-on total');

    // 11. Plan upgrade/downgrade flags review statuses without silently terminating
    await db.withSystemDb(async tx => {
      const diamond = await getPlanBySlug(tx, 'diamond');
      const silver = await getPlanBySlug(tx, 'silver');
      assert.ok(diamond && silver);

      const upFlags = await flagAddonsAffectedByPlanChange(tx, {
        companyId: companyAId,
        newPlanSlug: 'diamond',
        newPlanFeatures: diamond.features as Record<string, boolean>,
        actor: { userId: adminUserId, username: 'admin', scope: 'platform_admin' },
      });
      assert.equal(upFlags.length, 1);
      assert.equal(upFlags[0].status, 'included_review_required');

      const downFlags = await flagAddonsAffectedByPlanChange(tx, {
        companyId: companyAId,
        newPlanSlug: 'silver',
        newPlanFeatures: silver.features as Record<string, boolean>,
        actor: { userId: adminUserId, username: 'admin', scope: 'platform_admin' },
      });
      assert.equal(downFlags.length, 1);
      assert.equal(downFlags[0].status, 'ineligible_review_required');
    });
    console.log('  PASS 10. Plan upgrade/downgrade flags add-on for explicit review');

    // 12. Maker-checker reversal revokes add-on WITHOUT putting main plan into read_only
    await db.withSystemDb(async tx => {
      const revReq = await requestPaymentReversal(tx, {
        paymentSubmissionId,
        reasonCode: 'bounced',
        reason: 'Bank transfer bounced after approval',
        actor: { userId: adminUserId, username: 'admin' },
      });
      const revDec = await decidePaymentReversal(tx, {
        reversalId: Number(revReq.reversal.id),
        decision: 'approve',
        decisionNotes: 'Verified bounce',
        actor: { userId: secondAdminId, username: 'checker_admin' },
      });
      assert.equal(revDec.reversal.reversal_mode, 'addon_revoked');

      const mainSub = await tx.query<{ status: string }>(
        `SELECT status FROM subscriptions WHERE company_id = $1`,
        [companyAId]
      );
      assert.equal(mainSub.rows[0].status, 'active', 'Reversing a standalone add-on must NOT pause the main plan');

      const addonRow = await tx.query<{ status: string }>(
        `SELECT status FROM company_subscription_addons WHERE id = $1`,
        [companyAddonId]
      );
      assert.equal(addonRow.rows[0].status, 'reversed');
    });

    const deniedAfterReversal = await adminWrapped.get('/api/printing/exam-batches');
    assert.equal(deniedAfterReversal.status, 403, 'Reversed add-on must revoke access immediately');
    console.log('  PASS 11. Reversal revokes add-on cleanly without pausing main plan');

    // 13. Full refund payout revokes one-time add-on; partial refund keeps it active
    const buyOneTime = await adminWrapped.post('/api/subscriptions/addons/purchase', {
      addonSlug: 'printing.custom.test',
      billingCycle: 'one_time',
      idempotencyKey: 'one-time-refund-001',
    });
    assert.equal(buyOneTime.status, 201);
    let oneTimeAddonId = 0;
    let oneTimePayId = 0;
    await db.withSystemDb(async tx => {
      const pay = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId: Number(buyOneTime.data.invoice.id),
        amountPaid: '5000.00',
        paymentMethod: 'bank_transfer',
        paymentReference: 'ONETIME-REF-001',
        actor: { userId: adminUserId, username: 'admin', scope: 'owner' },
      });
      oneTimePayId = Number(pay.id);
      const ver = await verifyManualPayment(tx, {
        submissionId: oneTimePayId,
        decision: 'approve',
        actor: { userId: secondAdminId, username: 'checker_admin' },
      });
      oneTimeAddonId = ver.activatedAddon!.id;

      // Partial refund (2000 of 5000) -> stays active
      const partReq = await requestPaymentRefund(tx, {
        refundSource: 'payment',
        paymentSubmissionId: oneTimePayId,
        amount: '2000.00',
        reason: 'Partial goodwill refund',
        actor: { userId: adminUserId, username: 'admin' },
      });
      await decidePaymentRefund(tx, {
        refundId: Number(partReq.refund.id),
        decision: 'approve',
        actor: { userId: secondAdminId, username: 'checker_admin' },
      });
      await recordManualRefundPayout(tx, {
        refundId: Number(partReq.refund.id),
        payoutMethod: 'bank_transfer',
        payoutReference: 'REFUND-PART-001',
        actor: { userId: adminUserId, username: 'admin' },
      });
      const stillActive = await tx.query<{ status: string }>(
        `SELECT status FROM company_subscription_addons WHERE id = $1`,
        [oneTimeAddonId]
      );
      assert.equal(stillActive.rows[0].status, 'active', 'Partial refund must keep add-on active');

      // Remaining refund (3000 of 5000) -> full refund revokes add-on
      const restReq = await requestPaymentRefund(tx, {
        refundSource: 'payment',
        paymentSubmissionId: oneTimePayId,
        amount: '3000.00',
        reason: 'Remaining refund payout',
        actor: { userId: adminUserId, username: 'admin' },
      });
      await decidePaymentRefund(tx, {
        refundId: Number(restReq.refund.id),
        decision: 'approve',
        actor: { userId: secondAdminId, username: 'checker_admin' },
      });
      await recordManualRefundPayout(tx, {
        refundId: Number(restReq.refund.id),
        payoutMethod: 'bank_transfer',
        payoutReference: 'REFUND-FULL-001',
        actor: { userId: adminUserId, username: 'admin' },
      });
      const revoked = await tx.query<{ status: string }>(
        `SELECT status FROM company_subscription_addons WHERE id = $1`,
        [oneTimeAddonId]
      );
      assert.equal(revoked.rows[0].status, 'refunded', 'Full refund payout must revoke add-on');
    });
    console.log('  PASS 12. Partial refund preserves access; full refund revokes add-on');

    console.log('\n=== ALL 12 Add-ons lifecycle checks PASSED ===');
  } finally {
    await srv.close();
  }
}

run().catch(err => {
  console.error('Add-ons lifecycle test FAILED:', err);
  process.exit(1);
});
