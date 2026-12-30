/**
 * Phase 6 Launch Readiness & Manual Payment Workflow Integration Tests (PGlite).
 *
 * Covers:
 *   1. Overview launchReadiness counts (unpricedActivePlansCount, ineligibleOpenInvoicesCount)
 *   2. GET /api/platform/invoices eligibility enrichment, ineligible/eligible filtering, status/type/search filters
 *   3. POST /api/platform/invoices/:invoiceId/void:
 *      - voids open/rejected invoice without deleting it, records INVOICE_VOIDED audit event
 *      - idempotent replay on already void invoice
 *      - rejects reason < 3 chars (400)
 *      - rejects paid invoice (409 INVOICE_ALREADY_PAID)
 *      - rejects invoice with pending_verification payment (409 PENDING_PAYMENT_EXISTS)
 *   4. GET /api/platform/payments bulk filters (search, paymentMethod, amountMismatch=true)
 *   5. GET /api/platform/payments/history bulk filters (search including rejection_reason, paymentMethod, status)
 *   6. RBAC: tenant user denied (403) on /api/platform/invoices and /void
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';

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
    return { status: r.status, text: r.text, data: r.json };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
  };
}

async function main() {
  console.log('Running Phase 6 Launch Readiness & Workflow Integration Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 6 launch readiness');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // 1. Before setting prices, overview launchReadiness must report unpriced active standard plans (silver, gold)
    const preOverview = await admin.get('/api/platform/subscriptions/overview');
    assert.equal(preOverview.status, 200, preOverview.text);
    assert.ok(preOverview.data.launchReadiness, 'overview must include launchReadiness');
    assert.ok(
      preOverview.data.launchReadiness.unpricedActivePlansCount >= 2,
      `expected >= 2 unpriced active plans, got ${preOverview.data.launchReadiness.unpricedActivePlansCount}`
    );
    assert.equal(preOverview.data.launchReadiness.ineligibleOpenInvoicesCount, 0);
    console.log('  PASS  1. Overview reports unpricedActivePlansCount for placeholder 0.00 plans');

    // Configure disposable test prices (no migration/seed change)
    await db.withSystemDb(async tx => {
      const eff = new Date();
      for (const spec of [
        { slug: 'silver', monthly: '50000.00', annual: '500000.00' },
        { slug: 'gold', monthly: '100000.00', annual: '1000000.00' },
        { slug: 'diamond', monthly: '250000.00', annual: '2500000.00' },
      ]) {
        const plan = (await getPlanBySlug(tx, spec.slug))!;
        for (const [billingCycle, unitPrice] of [['monthly', spec.monthly], ['annual', spec.annual]] as const) {
          await recordPriceVersion(tx, {
            itemType: 'plan',
            itemKey: spec.slug,
            planId: plan.id,
            planDisplayName: plan.displayName,
            billingCycle,
            unitPrice,
            currency: 'MWK',
            effectiveFrom: eff,
            notifyTenants: false,
            reason: 'Phase 6 test seed',
            actor: { userId: adminId, username: 'admin' },
            now: eff,
          });
        }
      }
      await tx.query(`
        UPDATE subscription_plans
           SET monthly_price = CASE slug WHEN 'silver' THEN 50000.00 WHEN 'gold' THEN 100000.00 WHEN 'diamond' THEN 250000.00 END,
               annual_price  = CASE slug WHEN 'silver' THEN 500000.00 WHEN 'gold' THEN 1000000.00 WHEN 'diamond' THEN 2500000.00 END
         WHERE slug IN ('silver', 'gold', 'diamond')
      `);
    });

    const pricedOverview = await admin.get('/api/platform/subscriptions/overview');
    assert.equal(pricedOverview.data.launchReadiness.unpricedActivePlansCount, 0);

    const { silverId, goldId } = await db.withSystemDb(async tx => ({
      silverId: (await getPlanBySlug(tx, 'silver'))!.id,
      goldId: (await getPlanBySlug(tx, 'gold'))!.id,
    }));

    // Register tenant
    const rawTenant = createCookieClient(srv.baseUrl);
    const tenant = wrapClient(rawTenant);
    const reg = await tenant.post('/api/auth/register', {
      username: 'p6_owner',
      email: 'p6_owner@example.test',
      displayName: 'P6 Owner',
      password: 'StrongPassword!123',
      companyName: 'Kalahari Print House',
    });
    assert.equal(reg.status, 201, reg.text);
    const login = await tenant.post('/api/auth/login', {
      username: 'p6_owner',
      password: 'StrongPassword!123',
    });
    assert.equal(login.status, 200, login.text);

    const { companyId, userId } = await db.withSystemDb(async tx => {
      const r = await tx.query<{ company_id: number; id: number }>(
        `SELECT cm.company_id, u.id
           FROM users u
           JOIN company_memberships cm ON cm.user_id = u.id
          WHERE u.username = 'p6_owner' LIMIT 1`
      );
      return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
    });

    // Activate Silver monthly first so we have a paid invoice and an active sub
    const newInvRes = await tenant.post(
      '/api/subscriptions/invoices',
      { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
      { 'Idempotency-Key': 'p6-silver-new' }
    );
    assert.equal(newInvRes.status, 201, newInvRes.text);
    const paidInvoiceId = Number(newInvRes.data.invoice.id);

    const firstPay = await db.withSystemDb(tx =>
      submitManualPayment(tx, {
        companyId,
        invoiceId: paidInvoiceId,
        paymentMethod: 'bank_transfer',
        paymentReference: 'P6-PAID-001',
        amountPaid: String(newInvRes.data.invoice.total_amount),
        paidOn: '2026-12-26',
        actor: { userId, username: 'p6_owner', scope: 'owner' },
      })
    );
    await db.withSystemDb(tx =>
      verifyManualPayment(tx, {
        submissionId: firstPay.id,
        decision: 'approve',
        actor: { userId: adminId, username: 'admin' },
      })
    );

    const sub = (await db.withSystemDb(tx => getCompanySubscription(tx, companyId)))!;

    // Seed: (a) ineligible stale upgrade invoice (silver->silver), (b) eligible renewal invoice with pending mismatch payment
    const staleInv = await db.withSystemDb(tx =>
      createSubscriptionInvoice(tx, {
        companyId,
        subscriptionId: sub.id,
        invoiceType: 'upgrade_proration',
        planId: silverId,
        billingCycle: 'monthly',
        subtotal: '50000.00',
        createdBy: userId,
      })
    );
    const staleInvId = Number(staleInv.id);

    const goldInv = await db.withSystemDb(tx =>
      createSubscriptionInvoice(tx, {
        companyId,
        subscriptionId: sub.id,
        invoiceType: 'upgrade_proration',
        planId: goldId,
        billingCycle: 'monthly',
        subtotal: '50000.00',
        createdBy: userId,
      })
    );
    const goldInvId = Number(goldInv.id);

    // Seed a legacy/pre-validation mismatched pending payment row directly (submitManualPayment rejects underpayments at submission time)
    const mismatchPayId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(
        `INSERT INTO subscription_payment_submissions (
           company_id, subscription_id, invoice_id, payment_method, payment_reference,
           normalized_reference, amount_paid, currency, status, submitted_by
         ) VALUES ($1, $2, $3, 'airtel_money', 'P6-MISMATCH-999', 'P6MISMATCH999', 49000.00, 'MWK', 'pending_verification', $4)
         RETURNING id`,
        [companyId, sub.id, goldInvId, userId]
      );
      await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [goldInvId]);
      return Number(r.rows[0].id);
    });
    const mismatchPay = { id: mismatchPayId };

    // 2. Overview ineligibleOpenInvoicesCount & GET /api/platform/invoices filters
    const ov2 = await admin.get('/api/platform/subscriptions/overview');
    assert.equal(ov2.data.launchReadiness.ineligibleOpenInvoicesCount, 1);

    const ineligRes = await admin.get('/api/platform/invoices?status=actionable&eligibility=ineligible&search=Kalahari');
    assert.equal(ineligRes.status, 200, ineligRes.text);
    assert.equal(ineligRes.data.ineligibleOpenCount, 1);
    assert.equal(ineligRes.data.invoices.length, 1);
    assert.equal(Number(ineligRes.data.invoices[0].id), staleInvId);
    assert.equal(ineligRes.data.invoices[0].eligibility.allowed, false);
    assert.equal(ineligRes.data.invoices[0].eligibility.code, 'UPGRADE_PLAN_NOT_HIGHER');

    const eligRes = await admin.get('/api/platform/invoices?status=actionable&eligibility=eligible&invoiceType=upgrade_proration');
    assert.equal(eligRes.status, 200, eligRes.text);
    assert.equal(eligRes.data.invoices.length, 1);
    assert.equal(Number(eligRes.data.invoices[0].id), goldInvId);
    assert.equal(eligRes.data.invoices[0].eligibility.allowed, true);
    assert.equal(eligRes.data.invoices[0].pending_payment_count, 1);
    console.log('  PASS  2. /api/platform/invoices flags ineligible invoices and filters cleanly');

    // 3. Bulk filters on /api/platform/payments (search, paymentMethod, amountMismatch=true)
    const payFilter = await admin.get('/api/platform/payments?status=pending_verification&paymentMethod=airtel_money&amountMismatch=true&search=MISMATCH');
    assert.equal(payFilter.status, 200, payFilter.text);
    assert.equal(payFilter.data.payments.length, 1);
    assert.equal(Number(payFilter.data.payments[0].id), mismatchPay.id);

    const payNoMatch = await admin.get('/api/platform/payments?status=pending_verification&paymentMethod=bank_transfer');
    assert.equal(payNoMatch.status, 200, payNoMatch.text);
    assert.equal(payNoMatch.data.payments.length, 0);
    console.log('  PASS  3. /api/platform/payments bulk filters (search, method, amountMismatch) work');

    // 4. Void invoice guardrails & success + audit trail
    const shortReason = await admin.post(`/api/platform/invoices/${staleInvId}/void`, { reason: 'no' });
    assert.equal(shortReason.status, 400, shortReason.text);

    const paidVoid = await admin.post(`/api/platform/invoices/${paidInvoiceId}/void`, { reason: 'Should fail on paid invoice' });
    assert.equal(paidVoid.status, 409, paidVoid.text);
    assert.equal(paidVoid.data.code, 'INVOICE_ALREADY_PAID');

    const pendingVoid = await admin.post(`/api/platform/invoices/${goldInvId}/void`, { reason: 'Blocked by pending payment' });
    assert.equal(pendingVoid.status, 409, pendingVoid.text);
    assert.equal(pendingVoid.data.code, 'PENDING_PAYMENT_EXISTS');

    const voidOk = await admin.post(`/api/platform/invoices/${staleInvId}/void`, {
      reason: 'Stale non-upgrade invoice voided during launch audit',
    });
    assert.equal(voidOk.status, 200, voidOk.text);
    assert.equal(voidOk.data.invoice.status, 'void');

    const voidReplay = await admin.post(`/api/platform/invoices/${staleInvId}/void`, {
      reason: 'Replay void check',
    });
    assert.equal(voidReplay.status, 200, voidReplay.text);
    assert.equal(voidReplay.data.idempotentReplay, true);

    const auditCount = await db.withSystemDb(async tx => {
      const r = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
           FROM subscription_audit_events
          WHERE event_type = 'INVOICE_VOIDED' AND entity_id = $1`,
        [staleInvId]
      );
      return Number(r.rows[0].cnt);
    });
    assert.equal(auditCount, 1, 'Expected exactly one INVOICE_VOIDED audit event');

    // Overview ineligible count must now drop to 0
    const ov3 = await admin.get('/api/platform/subscriptions/overview');
    assert.equal(ov3.data.launchReadiness.ineligibleOpenInvoicesCount, 0);
    console.log('  PASS  4. Void invoice enforces guardrails, records audit event, and is idempotent');

    // 5. Reject payment and verify history search filter matches rejection_reason
    const rejRes = await admin.post(`/api/platform/payments/${mismatchPay.id}/verify`, {
      decision: 'reject',
      rejectionReason: 'Amount underpaid by 1000 MWK',
    });
    assert.equal(rejRes.status, 200, rejRes.text);

    const histSearch = await admin.get('/api/platform/payments/history?status=rejected&paymentMethod=airtel_money&search=underpaid');
    assert.equal(histSearch.status, 200, histSearch.text);
    assert.equal(histSearch.data.history.length, 1);
    assert.equal(Number(histSearch.data.history[0].id), mismatchPay.id);
    console.log('  PASS  5. /api/platform/payments/history filters by decision, method, and rejection reason');

    // 6. RBAC: tenant user cannot access /api/platform/invoices or void
    const tenantInv = await tenant.get('/api/platform/invoices');
    assert.equal(tenantInv.status, 403, tenantInv.text);
    const tenantVoid = await tenant.post(`/api/platform/invoices/${goldInvId}/void`, { reason: 'Unauthorized void' });
    assert.equal(tenantVoid.status, 403, tenantVoid.text);
    console.log('  PASS  6. Tenant user denied (403) on platform invoice audit & void routes');

    console.log('ALL PHASE 6 LAUNCH READINESS TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Phase 6 launch readiness suite FAILED:', err);
  process.exit(1);
});
