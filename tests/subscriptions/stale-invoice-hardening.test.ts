/**
 * Regression suite: stale 'new' invoices, stale upgrade_proration approvals,
 * and strict invoiceType validation on POST /api/subscriptions/invoices.
 *
 * Covers:
 *   1. Missing or unknown invoiceType returns 400 INVALID_INVOICE_TYPE.
 *   2. Creating 'new' invoice on active subscription returns 409 SUBSCRIPTION_ALREADY_ACTIVE
 *      (same plan, higher plan, lower plan, and cycle switch).
 *   3. Creating 'new' invoice on grace subscription (explicit & derived unsynced) returns
 *      409 SUBSCRIPTION_ALREADY_ACTIVE.
 *   4. Approving a stale Silver 'new' invoice on active Gold rejects 409 SUBSCRIPTION_ALREADY_ACTIVE
 *      and rolls back cleanly with Gold entitlements preserved.
 *   5. Approving a stale Silver 'new' invoice on grace Gold rejects 409 SUBSCRIPTION_ALREADY_ACTIVE
 *      and rolls back cleanly.
 *   6. Approving a stale Gold upgrade_proration after Platform Admin assigned Diamond
 *      (same period end) rejects 409 UPGRADE_PLAN_NOT_HIGHER and preserves Diamond.
 *   7. Approving a stale Gold upgrade_proration when already on Gold rejects 409 UPGRADE_PLAN_NOT_HIGHER.
 *   8. Approving an upgrade_proration that changes billing cycle (monthly -> annual)
 *      rejects 409 UPGRADE_CYCLE_MISMATCH and preserves monthly cycle.
 *   9. Platform Admin direct renew options (plan/cycle change) remain unchanged.
 *  10. Valid 'new' invoice creation on trial & cancelled (higher tier) still succeeds.
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  platformAssignSubscriptionPlan,
  platformRenewSubscription,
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
  console.log('Running Stale Invoice & Upgrade Hardening Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await loginAdmin(srv.baseUrl);
    const adminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Stale invoice hardening');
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
            reason: 'Stale invoice test seed',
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

    const { silverId, goldId } = await db.withSystemDb(async tx => ({
      silverId: (await getPlanBySlug(tx, 'silver'))!.id,
      goldId: (await getPlanBySlug(tx, 'gold'))!.id,
    }));

    const createTenant = async (slug: string) => {
      const raw = createCookieClient(srv.baseUrl);
      const reg = await wrapClient(raw).post('/api/auth/register', {
        username: `sih_${slug}`,
        email: `sih_${slug}@example.test`,
        displayName: `SIH ${slug}`,
        password: 'StrongPassword!123',
        companyName: `SIH Press ${slug}`,
      });
      assert.equal(reg.status, 201, reg.text);
      const tenant = wrapClient(raw);
      const login = await tenant.post('/api/auth/login', {
        username: `sih_${slug}`,
        password: 'StrongPassword!123',
      });
      assert.equal(login.status, 200, login.text);
      const ids = await db.withSystemDb(async tx => {
        const r = await tx.query<{ company_id: number; id: number }>(
          `SELECT cm.company_id, u.id
             FROM users u
             JOIN company_memberships cm ON cm.user_id = u.id
            WHERE u.username = $1 LIMIT 1`,
          [`sih_${slug}`]
        );
        return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
      });
      const ev = await tenant.post('/api/subscriptions/payments/evidence', {
        originalName: `receipt-${slug}.pdf`,
        contentType: 'application/pdf',
        contentBase64: Buffer.from(`%PDF-1.4\nPrimeBooks ${slug}\n`).toString('base64'),
      });
      assert.equal(ev.status, 201, ev.text);
      return { tenant, ...ids, evidenceId: Number(ev.data.evidence.id), username: `sih_${slug}` };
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

    const activatePlan = async (
      t: Awaited<ReturnType<typeof createTenant>>,
      planSlug: 'silver' | 'gold',
      billingCycle: 'monthly' | 'annual',
      tag: string
    ) => {
      const inv = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug, billingCycle, invoiceType: 'new' },
        { 'Idempotency-Key': `${tag}-new` }
      );
      assert.equal(inv.status, 201, inv.text);
      const p = await submitPay(t, Number(inv.data.invoice.id), String(inv.data.invoice.total_amount), `${tag.toUpperCase()}-NEW`);
      await approvePay(p.id);
    };

    const assertPending = async (paymentId: number, invoiceId: number) => {
      const row = await db.withSystemDb(async tx => ({
        pay: (await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [paymentId])).rows[0].status,
        inv: (await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [invoiceId])).rows[0].status,
      }));
      assert.equal(row.pay, 'pending_verification');
      assert.equal(row.inv, 'pending_verification');
    };

    // 1. Missing or unknown invoiceType returns 400 INVALID_INVOICE_TYPE
    {
      const t = await createTenant('invtype');
      for (const badBody of [
        { planSlug: 'silver', billingCycle: 'monthly' },
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: '' },
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'downgrade' },
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'addon' },
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 123 },
      ]) {
        const res = await t.tenant.post('/api/subscriptions/invoices', badBody);
        assert.equal(res.status, 400, JSON.stringify(badBody) + ' -> ' + res.text);
        assert.equal(res.data.code, 'INVALID_INVOICE_TYPE');
      }
      // Invalid billingCycle still returns INVALID_BILLING_CYCLE
      const badCycle = await t.tenant.post('/api/subscriptions/invoices', {
        planSlug: 'silver',
        billingCycle: 'weekly',
        invoiceType: 'new',
      });
      assert.equal(badCycle.status, 400);
      assert.equal(badCycle.data.code, 'INVALID_BILLING_CYCLE');
      console.log('  PASS  1. Missing or unknown invoiceType rejected with 400 INVALID_INVOICE_TYPE');
    }

    // 2. Creating 'new' on active subscription returns 409 SUBSCRIPTION_ALREADY_ACTIVE
    {
      const t = await createTenant('new_active');
      await activatePlan(t, 'gold', 'monthly', 'sih-na');
      for (const reqBody of [
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'new' },
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { planSlug: 'gold', billingCycle: 'annual', invoiceType: 'new' },
      ]) {
        const res = await t.tenant.post('/api/subscriptions/invoices', reqBody);
        assert.equal(res.status, 409, res.text);
        assert.equal(res.data.code, 'SUBSCRIPTION_ALREADY_ACTIVE');
      }
      console.log('  PASS  2. Creating "new" on active subscription rejected (409 SUBSCRIPTION_ALREADY_ACTIVE)');
    }

    // 3. Creating 'new' on grace subscription (explicit and unsynced derived) returns 409 SUBSCRIPTION_ALREADY_ACTIVE
    {
      const t = await createTenant('new_grace');
      await activatePlan(t, 'gold', 'monthly', 'sih-ng');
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
      const resGrace = await t.tenant.post('/api/subscriptions/invoices', {
        planSlug: 'silver',
        billingCycle: 'monthly',
        invoiceType: 'new',
      });
      assert.equal(resGrace.status, 409, resGrace.text);
      assert.equal(resGrace.data.code, 'SUBSCRIPTION_ALREADY_ACTIVE');

      // Stale DB status='active' past period_end within grace window -> derived 'grace'
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET status = 'active' WHERE company_id = $1`, [t.companyId])
      );
      const resDerivedGrace = await t.tenant.post('/api/subscriptions/invoices', {
        planSlug: 'silver',
        billingCycle: 'monthly',
        invoiceType: 'new',
      });
      assert.equal(resDerivedGrace.status, 409, resDerivedGrace.text);
      assert.equal(resDerivedGrace.data.code, 'SUBSCRIPTION_ALREADY_ACTIVE');
      console.log('  PASS  3. Creating "new" on explicit and derived grace rejected (409 SUBSCRIPTION_ALREADY_ACTIVE)');
    }

    // 4. Approving stale Silver 'new' invoice on active Gold rejects & rolls back
    {
      const t = await createTenant('stale_new_active');
      await activatePlan(t, 'gold', 'monthly', 'sih-sna');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const stale = await db.withSystemDb(async tx => {
        const inv = await createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'new',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: t.userId,
        });
        await assert.rejects(
          () =>
            submitManualPayment(tx, {
              companyId: t.companyId,
              invoiceId: Number(inv.id),
              paymentMethod: 'bank_transfer',
              paymentReference: 'SIH-STALE-NEW-ACT-BLK',
              amountPaid: '50000.00',
              evidenceStoredFileId: t.evidenceId,
              actor: { userId: t.userId, username: t.username, scope: 'owner' },
            }),
          (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_ALREADY_ACTIVE'
        );
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'SIH-STALE-NEW-ACT', 'SIHSTALENEWACT', 50000.00, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [t.companyId, before.id, Number(inv.id), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(inv.id)]);
        return { invId: Number(inv.id), payId: Number(r.rows[0].id) };
      });
      await assert.rejects(
        () => approvePay(stale.payId),
        (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_ALREADY_ACTIVE'
      );
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(after.planSlug, 'gold');
      assert.equal(after.currentPeriodStart, before.currentPeriodStart);
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      assert.equal(hasEntitlement(ent, 'inventory.advanced'), true);
      await assertPending(stale.payId, stale.invId);
      console.log('  PASS  4. Stale Silver "new" approval on active Gold rejected (409 SUBSCRIPTION_ALREADY_ACTIVE)');
    }

    // 5. Approving stale Silver 'new' invoice on grace Gold rejects & rolls back
    {
      const t = await createTenant('stale_new_grace');
      await activatePlan(t, 'gold', 'monthly', 'sih-sng');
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
      const stale = await db.withSystemDb(async tx => {
        const inv = await createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'new',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: t.userId,
        });
        await assert.rejects(
          () =>
            submitManualPayment(tx, {
              companyId: t.companyId,
              invoiceId: Number(inv.id),
              paymentMethod: 'bank_transfer',
              paymentReference: 'SIH-STALE-NEW-GRACE-BLK',
              amountPaid: '50000.00',
              evidenceStoredFileId: t.evidenceId,
              actor: { userId: t.userId, username: t.username, scope: 'owner' },
            }),
          (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_ALREADY_ACTIVE'
        );
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'SIH-STALE-NEW-GRACE', 'SIHSTALENEWGRACE', 50000.00, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [t.companyId, before.id, Number(inv.id), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(inv.id)]);
        return { invId: Number(inv.id), payId: Number(r.rows[0].id) };
      });
      await assert.rejects(
        () => approvePay(stale.payId),
        (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_ALREADY_ACTIVE'
      );
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'grace');
      assert.equal(after.planSlug, 'gold');
      await assertPending(stale.payId, stale.invId);
      console.log('  PASS  5. Stale Silver "new" approval on grace Gold rejected (409 SUBSCRIPTION_ALREADY_ACTIVE)');
    }

    // 6. Stale Gold upgrade_proration after Platform Admin assigned Diamond (same period end)
    {
      const t = await createTenant('gold_over_diamond');
      await activatePlan(t, 'silver', 'monthly', 'sih-god');
      const invGold = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'sih-god-gold' }
      );
      assert.equal(invGold.status, 201, invGold.text);
      const pGold = await submitPay(t, Number(invGold.data.invoice.id), String(invGold.data.invoice.total_amount), 'SIH-GOD-GOLD');

      await db.withSystemDb(tx =>
        platformAssignSubscriptionPlan(tx, {
          companyId: t.companyId,
          planSlug: 'diamond',
          allowQuoteOnly: true,
          reason: 'Enterprise contract executed',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(before.planSlug, 'diamond');

      await assert.rejects(
        () => approvePay(pGold.id),
        (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_PLAN_NOT_HIGHER'
      );
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(after.planSlug, 'diamond');
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      assert.equal(hasEntitlement(ent, 'ai.intelligence'), true);
      await assertPending(pGold.id, Number(invGold.data.invoice.id));
      console.log('  PASS  6. Stale Gold upgrade rejected on Diamond (409 UPGRADE_PLAN_NOT_HIGHER); Diamond preserved');
    }

    // 7. Stale Gold upgrade_proration when already on Gold (same tier)
    {
      const t = await createTenant('gold_same_tier');
      await activatePlan(t, 'gold', 'monthly', 'sih-gst');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const stale = await db.withSystemDb(async tx => {
        const inv = await createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'upgrade_proration',
          planId: goldId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: t.userId,
        });
        await assert.rejects(
          () =>
            submitManualPayment(tx, {
              companyId: t.companyId,
              invoiceId: Number(inv.id),
              paymentMethod: 'bank_transfer',
              paymentReference: 'SIH-GOLD-SAME-BLK',
              amountPaid: '50000.00',
              evidenceStoredFileId: t.evidenceId,
              actor: { userId: t.userId, username: t.username, scope: 'owner' },
            }),
          (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_PLAN_NOT_HIGHER'
        );
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'SIH-GOLD-SAME', 'SIHGOLDSAME', 50000.00, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [t.companyId, before.id, Number(inv.id), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(inv.id)]);
        return { invId: Number(inv.id), payId: Number(r.rows[0].id) };
      });
      await assert.rejects(
        () => approvePay(stale.payId),
        (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_PLAN_NOT_HIGHER'
      );
      await assertPending(stale.payId, stale.invId);
      console.log('  PASS  7. Stale Gold upgrade on same Gold tier rejected (409 UPGRADE_PLAN_NOT_HIGHER)');
    }

    // 8. Monthly -> annual disabled at quote, invoice creation, and payment submission;
    //    defense-in-depth approval of pre-existing annual upgrade still rejects UPGRADE_CYCLE_MISMATCH.
    {
      const t = await createTenant('upg_cycle');
      await activatePlan(t, 'silver', 'monthly', 'sih-uc');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const quoteAnnual = await t.tenant.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'annual',
      });
      assert.equal(quoteAnnual.status, 409, quoteAnnual.text);
      assert.equal(quoteAnnual.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const invUpgAnnual = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'annual', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'sih-uc-gold-annual' }
      );
      assert.equal(invUpgAnnual.status, 409, invUpgAnnual.text);
      assert.equal(invUpgAnnual.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const legacyAnnualUpg = await db.withSystemDb(async tx => {
        const gold = (await getPlanBySlug(tx, 'gold'))!;
        return createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'upgrade_proration',
          planId: gold.id,
          billingCycle: 'annual',
          subtotal: gold.annualPrice,
          createdBy: t.userId,
        });
      });

      await assert.rejects(
        () => submitPay(t, Number(legacyAnnualUpg.id), String(legacyAnnualUpg.total_amount), 'SIH-UC-ANNUAL-BLK'),
        (err: any) => err?.statusCode === 409 && err?.code === 'BILLING_CYCLE_SWITCH_DISABLED'
      );

      const legacyPayId = await db.withSystemDb(async tx => {
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'SIH-UC-ANNUAL', 'SIHUCANNUAL', $4::NUMERIC(14,2), 'MWK', 'pending_verification', $5)
           RETURNING id`,
          [t.companyId, before.id, Number(legacyAnnualUpg.id), String(legacyAnnualUpg.total_amount), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(legacyAnnualUpg.id)]);
        return Number(r.rows[0].id);
      });

      await assert.rejects(
        () => approvePay(legacyPayId),
        (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_CYCLE_MISMATCH'
      );
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.planSlug, 'silver');
      assert.equal(after.billingCycle, 'monthly');
      assert.equal(after.currentPeriodEnd, before.currentPeriodEnd);
      await assertPending(legacyPayId, Number(legacyAnnualUpg.id));
      console.log('  PASS  8. Monthly->annual blocked at quote, invoice & payment submission; approval guard preserved');
    }

    // 9. Platform Admin direct renew options (plan/cycle change) remain unchanged
    {
      const t = await createTenant('plat_renew_ok');
      await activatePlan(t, 'silver', 'monthly', 'sih-pr');
      const renewed = await db.withSystemDb(tx =>
        platformRenewSubscription(tx, {
          companyId: t.companyId,
          planSlug: 'gold',
          billingCycle: 'annual',
          reason: 'Platform admin approved plan and cycle renewal',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      assert.equal(renewed.planSlug, 'gold');
      assert.equal(renewed.billingCycle, 'annual');
      console.log('  PASS  9. Platform Admin direct renew optional plan/cycle change remains unchanged');
    }

    // 10. Valid 'new' invoice on trial & cancelled (higher tier) still succeeds
    {
      const t = await createTenant('new_valid');
      const invTrial = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'sih-nv-trial' }
      );
      assert.equal(invTrial.status, 201, invTrial.text);

      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1`, [t.companyId])
      );
      const invCancel = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'sih-nv-cancel' }
      );
      assert.equal(invCancel.status, 201, invCancel.text);
      const pCancel = await submitPay(t, Number(invCancel.data.invoice.id), String(invCancel.data.invoice.total_amount), 'SIH-NV-CANCEL');
      await approvePay(pCancel.id);
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.status, 'active');
      assert.equal(after.planSlug, 'gold');
      console.log('  PASS  10. Valid "new" on trial and cancelled subscriptions still succeeds');
    }

    // 11. Cancelled/read_only customers MAY start a new annual subscription;
    //     read_only renewal/upgrade monthly->annual switches remain blocked; trial still allows annual.
    {
      const trialTenant = await createTenant('m2a_trial');
      const trialAnnualInv = await trialTenant.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'new' },
        { 'Idempotency-Key': 'sih-m2a-trial-annual' }
      );
      assert.equal(trialAnnualInv.status, 201, trialAnnualInv.text);

      const exTenant = await createTenant('m2a_existing');
      await activatePlan(exTenant, 'silver', 'monthly', 'sih-m2a-init');
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1`, [exTenant.companyId])
      );
      const cancelledAnnualNew = await exTenant.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'annual', invoiceType: 'new' },
        { 'Idempotency-Key': 'sih-m2a-cancel-annual' }
      );
      assert.equal(cancelledAnnualNew.status, 201, cancelledAnnualNew.text);
      assert.equal(cancelledAnnualNew.data.invoice.billing_cycle, 'annual');

      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'read_only', cancelled_at = NULL,
                  current_period_end = NOW() - INTERVAL '10 days',
                  grace_ends_at = NOW() - INTERVAL '3 days'
            WHERE company_id = $1`,
          [exTenant.companyId]
        )
      );
      const roAnnualQuote = await exTenant.tenant.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'silver',
        billingCycle: 'annual',
      });
      assert.equal(roAnnualQuote.status, 409, roAnnualQuote.text);
      assert.equal(roAnnualQuote.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const roAnnualRen = await exTenant.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'sih-m2a-ro-annual' }
      );
      assert.equal(roAnnualRen.status, 409, roAnnualRen.text);
      assert.equal(roAnnualRen.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const roAnnualNew = await exTenant.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'new' },
        { 'Idempotency-Key': 'sih-m2a-ro-annual-new' }
      );
      assert.equal(roAnnualNew.status, 201, roAnnualNew.text);
      const roPay = await submitPay(
        exTenant,
        Number(roAnnualNew.data.invoice.id),
        String(roAnnualNew.data.invoice.total_amount),
        'SIH-RO-ANNUAL-NEW'
      );
      await approvePay(roPay.id);
      const roAfter = (await db.withSystemDb(tx => getCompanySubscription(tx, exTenant.companyId)))!;
      assert.equal(roAfter.status, 'active');
      assert.equal(roAfter.billingCycle, 'annual');
      console.log('  PASS  11. Cancelled/read_only can start new annual subscription; renewal/upgrade switches stay blocked; trial allows annual');
    }

    console.log('ALL 11 STALE INVOICE & UPGRADE HARDENING TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Stale invoice hardening suite FAILED:', err);
  process.exit(1);
});
