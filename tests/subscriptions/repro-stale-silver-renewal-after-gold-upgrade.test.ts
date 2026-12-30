/**
 * Regression test: RENEWAL_PLAN_MISMATCH guard in activateOrRenewSubscription.
 *
 * Covers:
 *   1. Active Gold subscription after mid-period upgrade: stale Silver renewal
 *      approval MUST fail with 409 RENEWAL_PLAN_MISMATCH and roll back cleanly.
 *   2. Grace status: renewal invoice for wrong plan MUST fail with 409 RENEWAL_PLAN_MISMATCH.
 *   3. Read-only status: renewal invoice for wrong plan MUST fail with 409 RENEWAL_PLAN_MISMATCH.
 *   4. Billing cycle mismatch (same plan, monthly -> annual) MUST fail with 409 RENEWAL_PLAN_MISMATCH.
 *   5. Cancelled status: renewal invoice for wrong plan MUST fail with 409 RENEWAL_PLAN_MISMATCH.
 *   6. Matching renewal (same plan and billing cycle) still succeeds cleanly.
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
import { hasEntitlement, resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';

function wrapClient(client: CookieClient) {
  let csrf: string | null = null;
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
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
  };
}

async function main() {
  console.log('Running RENEWAL_PLAN_MISMATCH Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await loginAdmin(srv.baseUrl);
    const adminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Renewal mismatch regression');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Disposable test-only plan prices (never applied to production).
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
            reason: 'Renewal mismatch test seed',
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

    const createTenant = async (slug: string) => {
      const raw = createCookieClient(srv.baseUrl);
      const reg = await wrapClient(raw).post('/api/auth/register', {
        username: `ren_mm_${slug}`,
        email: `ren_mm_${slug}@example.test`,
        displayName: `RenMM ${slug}`,
        password: 'StrongPassword!123',
        companyName: `RenMM Press ${slug}`,
      });
      assert.equal(reg.status, 201, reg.text);
      const tenant = wrapClient(raw);
      const login = await tenant.post('/api/auth/login', {
        username: `ren_mm_${slug}`,
        password: 'StrongPassword!123',
      });
      assert.equal(login.status, 200, login.text);
      const ids = await db.withSystemDb(async tx => {
        const r = await tx.query<{ company_id: number; id: number }>(
          `SELECT cm.company_id, u.id
             FROM users u
             JOIN company_memberships cm ON cm.user_id = u.id
            WHERE u.username = $1 LIMIT 1`,
          [`ren_mm_${slug}`]
        );
        return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
      });
      const ev = await tenant.post('/api/subscriptions/payments/evidence', {
        originalName: `receipt-${slug}.pdf`,
        contentType: 'application/pdf',
        contentBase64: Buffer.from(`%PDF-1.4\nPrimeBooks ${slug}\n`).toString('base64'),
      });
      assert.equal(ev.status, 201, ev.text);
      return { tenant, ...ids, evidenceId: Number(ev.data.evidence.id), username: `ren_mm_${slug}` };
    };

    const submitPay = async (
      t: { companyId: number; userId: number; evidenceId: number; username: string },
      invoiceId: number,
      amountPaid: string,
      ref: string
    ) =>
      db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: t.companyId,
          invoiceId,
          paymentMethod: 'bank_transfer',
          paymentReference: ref,
          amountPaid,
          paidOn: '2026-12-26',
          evidenceStoredFileId: t.evidenceId,
          actor: { userId: t.userId, username: t.username, scope: 'owner' },
        })
      );

    const approvePay = (submissionId: number) =>
      db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId,
          decision: 'approve',
          actor: { userId: adminId, username: 'admin' },
        })
      );

    const activateSilverMonthly = async (t: Awaited<ReturnType<typeof createTenant>>, tag: string) => {
      const invNew = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': `${tag}-new` }
      );
      assert.equal(invNew.status, 201, invNew.text);
      const p = await submitPay(t, Number(invNew.data.invoice.id), String(invNew.data.invoice.total_amount), `${tag.toUpperCase()}-NEW`);
      await approvePay(p.id);
    };

    const assertPaymentAndInvoicePending = async (paymentId: number, invoiceId: number) => {
      const state = await db.withSystemDb(async tx => {
        const pay = (await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [paymentId])).rows[0];
        const inv = (await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invoiceId])).rows[0];
        return { payStatus: pay.status, invStatus: inv.status };
      });
      assert.equal(state.payStatus, 'pending_verification', 'Rolled-back payment must remain pending_verification');
      assert.equal(state.invStatus, 'pending_verification', 'Rolled-back invoice must remain pending_verification');
    };

    // 1. Active Gold after upgrade: stale Silver renewal MUST reject with 409 RENEWAL_PLAN_MISMATCH
    {
      const t = await createTenant('active');
      await activateSilverMonthly(t, 'rmm-active');

      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-active-ren' }
      );
      assert.equal(invRen.status, 201, invRen.text);
      const renPay = await submitPay(t, Number(invRen.data.invoice.id), String(invRen.data.invoice.total_amount), 'RMM-ACTIVE-REN');

      const invUpg = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'rmm-active-upg' }
      );
      assert.equal(invUpg.status, 201, invUpg.text);
      const upgPay = await submitPay(t, Number(invUpg.data.invoice.id), String(invUpg.data.invoice.total_amount), 'RMM-ACTIVE-UPG');
      await approvePay(upgPay.id);

      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(before.planSlug, 'gold');

      await assert.rejects(
        () => approvePay(renPay.id),
        (err: any) => err?.statusCode === 409 && err?.code === 'RENEWAL_PLAN_MISMATCH'
      );

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      const approvedTotal = await db.withSystemDb(async tx =>
        (
          await tx.query<{ total: string }>(
            `SELECT COALESCE(SUM(amount_paid), 0)::text AS total
               FROM subscription_payment_submissions
              WHERE company_id = $1 AND status = 'approved'`,
            [t.companyId]
          )
        ).rows[0].total
      );
      assert.equal(after.status, 'active');
      assert.equal(after.planSlug, 'gold');
      assert.equal(after.billingCycle, 'monthly');
      assert.equal(after.currentPeriodStart, before.currentPeriodStart);
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      assert.equal(hasEntitlement(ent, 'inventory.advanced'), true);
      assert.equal(approvedTotal, '100000.00');
      await assertPaymentAndInvoicePending(renPay.id, Number(invRen.data.invoice.id));
      console.log('  PASS  1. Active Gold rejects stale Silver renewal with 409 RENEWAL_PLAN_MISMATCH');
    }

    // 2. Grace status: plan mismatch MUST reject with 409 RENEWAL_PLAN_MISMATCH
    {
      const t = await createTenant('grace');
      await activateSilverMonthly(t, 'rmm-grace');
      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-grace-ren' }
      );
      assert.equal(invRen.status, 201, invRen.text);
      const renPay = await submitPay(t, Number(invRen.data.invoice.id), String(invRen.data.invoice.total_amount), 'RMM-GRACE-REN');

      // Upgrade to Gold, then move subscription into 'grace'.
      const invUpg = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'rmm-grace-upg' }
      );
      assert.equal(invUpg.status, 201, invUpg.text);
      const upgPay = await submitPay(t, Number(invUpg.data.invoice.id), String(invUpg.data.invoice.total_amount), 'RMM-GRACE-UPG');
      await approvePay(upgPay.id);
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'grace',
                  current_period_start = NOW() - INTERVAL '33 days',
                  current_period_end = NOW() - INTERVAL '2 days',
                  grace_ends_at = NOW() + INTERVAL '5 days'
            WHERE company_id = $1`,
          [t.companyId]
        )
      );
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(before.status, 'grace');
      assert.equal(before.planSlug, 'gold');

      await assert.rejects(
        () => approvePay(renPay.id),
        (err: any) => err?.statusCode === 409 && err?.code === 'RENEWAL_PLAN_MISMATCH'
      );

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'grace');
      assert.equal(after.planSlug, 'gold');
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      await assertPaymentAndInvoicePending(renPay.id, Number(invRen.data.invoice.id));
      console.log('  PASS  2. Grace Gold rejects stale Silver renewal with 409 RENEWAL_PLAN_MISMATCH');
    }

    // 3. Read-only status: plan mismatch MUST reject with 409 RENEWAL_PLAN_MISMATCH
    {
      const t = await createTenant('readonly');
      await activateSilverMonthly(t, 'rmm-ro');
      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-ro-ren' }
      );
      assert.equal(invRen.status, 201, invRen.text);
      const renPay = await submitPay(t, Number(invRen.data.invoice.id), String(invRen.data.invoice.total_amount), 'RMM-RO-REN');

      const invUpg = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'rmm-ro-upg' }
      );
      assert.equal(invUpg.status, 201, invUpg.text);
      const upgPay = await submitPay(t, Number(invUpg.data.invoice.id), String(invUpg.data.invoice.total_amount), 'RMM-RO-UPG');
      await approvePay(upgPay.id);
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'read_only',
                  current_period_start = NOW() - INTERVAL '45 days',
                  current_period_end = NOW() - INTERVAL '15 days',
                  grace_ends_at = NOW() - INTERVAL '8 days'
            WHERE company_id = $1`,
          [t.companyId]
        )
      );
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(before.status, 'read_only');
      assert.equal(before.planSlug, 'gold');

      await assert.rejects(
        () => approvePay(renPay.id),
        (err: any) => err?.statusCode === 409 && err?.code === 'RENEWAL_PLAN_MISMATCH'
      );

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'read_only');
      assert.equal(after.planSlug, 'gold');
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      await assertPaymentAndInvoicePending(renPay.id, Number(invRen.data.invoice.id));
      console.log('  PASS  3. Read-only Gold rejects stale Silver renewal with 409 RENEWAL_PLAN_MISMATCH');
    }

    // 4. Billing cycle mismatch (same plan: monthly subscription vs annual renewal invoice)
    {
      const t = await createTenant('cycle');
      await activateSilverMonthly(t, 'rmm-cycle');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(before.planSlug, 'silver');
      assert.equal(before.billingCycle, 'monthly');

      const invRenAnnual = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-cycle-ren-annual' }
      );
      assert.equal(invRenAnnual.status, 409, invRenAnnual.text);
      assert.equal(invRenAnnual.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      // Pre-existing open annual renewal invoice: payment submission blocked too
      const legacyAnnualInv = await db.withSystemDb(async tx => {
        const silver = (await getPlanBySlug(tx, 'silver'))!;
        return createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'renewal',
          planId: silver.id,
          billingCycle: 'annual',
          subtotal: silver.annualPrice,
          createdBy: t.userId,
        });
      });
      await assert.rejects(
        () => submitPay(t, Number(legacyAnnualInv.id), String(legacyAnnualInv.total_amount), 'RMM-CYCLE-ANNUAL-BLK'),
        (err: any) => err?.statusCode === 409 && err?.code === 'BILLING_CYCLE_SWITCH_DISABLED'
      );

      // Defense-in-depth: pre-existing pending payment still rejected on approval with RENEWAL_PLAN_MISMATCH
      const legacyPayId = await db.withSystemDb(async tx => {
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'RMM-CYCLE-ANNUAL', 'RMMCYCLEANNUAL', $4::NUMERIC(14,2), 'MWK', 'pending_verification', $5)
           RETURNING id`,
          [t.companyId, before.id, Number(legacyAnnualInv.id), String(legacyAnnualInv.total_amount), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(legacyAnnualInv.id)]);
        return Number(r.rows[0].id);
      });

      await assert.rejects(
        () => approvePay(legacyPayId),
        (err: any) => err?.statusCode === 409 && err?.code === 'RENEWAL_PLAN_MISMATCH'
      );

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.planSlug, 'silver');
      assert.equal(after.billingCycle, 'monthly');
      assert.equal(after.currentPeriodStart, before.currentPeriodStart);
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      await assertPaymentAndInvoicePending(legacyPayId, Number(legacyAnnualInv.id));
      console.log('  PASS  4. Monthly Silver rejects annual Silver renewal with 409 RENEWAL_PLAN_MISMATCH');
    }

    // 5. Cancelled status: plan mismatch MUST reject with 409 RENEWAL_PLAN_MISMATCH
    {
      const t = await createTenant('cancelled');
      await activateSilverMonthly(t, 'rmm-cancel');
      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-cancel-ren' }
      );
      assert.equal(invRen.status, 201, invRen.text);
      const renPay = await submitPay(t, Number(invRen.data.invoice.id), String(invRen.data.invoice.total_amount), 'RMM-CANCEL-REN');

      const invUpg = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'rmm-cancel-upg' }
      );
      assert.equal(invUpg.status, 201, invUpg.text);
      const upgPay = await submitPay(t, Number(invUpg.data.invoice.id), String(invUpg.data.invoice.total_amount), 'RMM-CANCEL-UPG');
      await approvePay(upgPay.id);
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1`, [t.companyId])
      );

      await assert.rejects(
        () => approvePay(renPay.id),
        (err: any) => err?.statusCode === 409 && err?.code === 'RENEWAL_PLAN_MISMATCH'
      );

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'cancelled');
      assert.equal(after.planSlug, 'gold');
      await assertPaymentAndInvoicePending(renPay.id, Number(invRen.data.invoice.id));
      console.log('  PASS  5. Cancelled Gold rejects stale Silver renewal with 409 RENEWAL_PLAN_MISMATCH');
    }

    // 6. Matching renewal (same plan and cycle) still succeeds
    {
      const t = await createTenant('matching');
      await activateSilverMonthly(t, 'rmm-match');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'rmm-match-ren' }
      );
      assert.equal(invRen.status, 201, invRen.text);
      const renPay = await submitPay(t, Number(invRen.data.invoice.id), String(invRen.data.invoice.total_amount), 'RMM-MATCH-REN');
      await approvePay(renPay.id);

      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'active');
      assert.equal(after.planSlug, 'silver');
      assert.equal(after.billingCycle, 'monthly');
      assert.ok(new Date(after.currentPeriodEnd!).getTime() > new Date(before.currentPeriodEnd!).getTime());
      console.log('  PASS  6. Matching Silver monthly renewal still extends period cleanly');
    }

    console.log('ALL 6 RENEWAL_PLAN_MISMATCH REGRESSION CHECKS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Regression suite FAILED:', err);
  process.exit(1);
});
