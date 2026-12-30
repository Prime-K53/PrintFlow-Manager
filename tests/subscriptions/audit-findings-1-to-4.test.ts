/**
 * Regression test suite for subscription audit findings 1-4:
 *   1. read_only downgrade: does not grant write access, does not mutate plan/cycle
 *      or resolved entitlements without payment, and is blocked in scheduleDowngrade,
 *      syncSubscriptionLifecycleStatus, resolveCompanyEntitlements, and HTTP route.
 *   2. Shared server-side eligibility function (evaluatePlanTransitionEligibility)
 *      enforced across quote, invoice creation, payment submission, and payment approval,
 *      and exposed to the UI via GET /api/subscriptions/current (planTransitions) and
 *      GET /api/subscriptions/invoices (paymentEligibility).
 *   3. Block annual -> monthly mid-term on active/grace across quote, invoice, submit,
 *      and approve; require strictly higher sortOrder for upgrades even when price is higher.
 *   4. Allow cancelled and read_only customers to start a new annual subscription
 *      end-to-end (UI eligibility, invoice creation, payment submission, approval).
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  evaluatePlanTransitionEligibility,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  scheduleDowngrade,
  submitManualPayment,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';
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
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
  };
}

async function main() {
  console.log('Running Subscription Audit Findings 1-4 Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await loginAdmin(srv.baseUrl);
    const adminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Audit findings 1-4');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Disposable test-only plan prices (no migrations, no prod changes).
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
            reason: 'Audit findings 1-4 test seed',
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
        username: `af_${slug}`,
        email: `af_${slug}@example.test`,
        displayName: `AF ${slug}`,
        password: 'StrongPassword!123',
        companyName: `AF Press ${slug}`,
      });
      assert.equal(reg.status, 201, reg.text);
      const tenant = wrapClient(raw);
      const login = await tenant.post('/api/auth/login', {
        username: `af_${slug}`,
        password: 'StrongPassword!123',
      });
      assert.equal(login.status, 200, login.text);
      const ids = await db.withSystemDb(async tx => {
        const r = await tx.query<{ company_id: number; id: number }>(
          `SELECT cm.company_id, u.id
             FROM users u
             JOIN company_memberships cm ON cm.user_id = u.id
            WHERE u.username = $1 LIMIT 1`,
          [`af_${slug}`]
        );
        return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
      });
      const ev = await tenant.post('/api/subscriptions/payments/evidence', {
        originalName: `receipt-${slug}.pdf`,
        contentType: 'application/pdf',
        contentBase64: Buffer.from(`%PDF-1.4\nPrimeBooks ${slug}\n`).toString('base64'),
      });
      assert.equal(ev.status, 201, ev.text);
      return { tenant, ...ids, evidenceId: Number(ev.data.evidence.id), username: `af_${slug}` };
    };

    const submitPay = (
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

    // ─── Finding 1: read_only downgrade blocked everywhere & never mutates plan without payment ───
    {
      const t = await createTenant('ro_downgrade');
      await activatePlan(t, 'gold', 'monthly', 'af-ro');

      // Put subscription into read_only (past grace window).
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

      // HTTP POST /api/subscriptions/downgrade must reject 409 SUBSCRIPTION_READ_ONLY
      const httpRes = await t.tenant.post('/api/subscriptions/downgrade', {
        planSlug: 'silver',
        billingCycle: 'monthly',
      });
      assert.equal(httpRes.status, 409, httpRes.text);
      assert.equal(httpRes.data.code, 'SUBSCRIPTION_READ_ONLY');

      // Direct service call must also reject
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            scheduleDowngrade(tx, {
              companyId: t.companyId,
              targetPlanSlug: 'silver',
              billingCycle: 'monthly',
              actor: { userId: t.userId, username: t.username, scope: 'owner' },
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_READ_ONLY'
      );

      // Even if a legacy pending downgrade row exists in DB (pre-fix), neither read-time
      // entitlement resolution nor syncSubscriptionLifecycleStatus may apply it or grant writes.
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'active',
                  pending_plan_id = $2,
                  pending_billing_cycle = 'monthly',
                  pending_change_effective_at = NOW() - INTERVAL '1 day'
            WHERE company_id = $1`,
          [t.companyId, silverId]
        )
      );

      const ent = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(ent.status, 'read_only');
      assert.equal(ent.isWritable, false);
      assert.equal(ent.isReadOnly, true);
      assert.equal(ent.planSlug, 'gold', 'Pre-sync read_only must NOT resolve pending downgrade plan');

      const synced = await db.withSystemDb(tx => syncSubscriptionLifecycleStatus(tx, t.companyId));
      assert.equal(synced!.status, 'read_only');
      assert.equal(synced!.planSlug, 'gold', 'sync must NOT mutate plan_id on read_only without payment');
      assert.equal(synced!.pendingPlanId, silverId, 'pending downgrade stays untouched until resolved');
      console.log('  PASS  Finding 1: read_only downgrade blocked in API/service/sync/entitlements without mutating plan or granting writes');
    }

    // ─── Finding 2: Unified server eligibility exposed to UI on /current & /invoices ───
    {
      const t = await createTenant('ui_elig');
      await activatePlan(t, 'silver', 'monthly', 'af-ui');

      const curRes = await t.tenant.get('/api/subscriptions/current');
      assert.equal(curRes.status, 200, curRes.text);
      assert.ok(Array.isArray(curRes.data.planTransitions), 'GET /current must expose planTransitions');

      const goldMonthlyOpt = curRes.data.planTransitions.find(
        (x: any) => x.planSlug === 'gold' && x.billingCycle === 'monthly'
      );
      assert.equal(goldMonthlyOpt?.allowed, true);
      assert.equal(goldMonthlyOpt?.action, 'upgrade_proration');

      const goldAnnualOpt = curRes.data.planTransitions.find(
        (x: any) => x.planSlug === 'gold' && x.billingCycle === 'annual'
      );
      assert.equal(goldAnnualOpt?.allowed, false);
      assert.equal(goldAnnualOpt?.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      // Seed a stale upgrade invoice and confirm GET /invoices reports paymentEligibility.allowed = false and omits raw metadata
      const subBefore = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const staleInv = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: subBefore.id,
          invoiceType: 'upgrade_proration',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: t.userId,
          metadata: { internalSecret: 'should-not-leak' },
        })
      );
      const invRes = await t.tenant.get('/api/subscriptions/invoices');
      assert.equal(invRes.status, 200, invRes.text);
      const matched = invRes.data.invoices.find((i: any) => Number(i.id) === Number(staleInv.id));
      assert.ok(matched, 'stale invoice should appear in list');
      assert.equal(matched.metadata, undefined, 'internal metadata should not be leaked to tenant');
      assert.equal(matched.paymentEligibility?.allowed, false);
      assert.equal(matched.paymentEligibility?.code, 'UPGRADE_PLAN_NOT_HIGHER');
      console.log('  PASS  Finding 2: /current planTransitions and /invoices paymentEligibility exposed from shared evaluator');
    }

    // ─── Finding 3a: annual -> monthly mid-term blocked across quote, invoice, submit, approve, UI ───
    {
      const t = await createTenant('ann_to_mon');
      await activatePlan(t, 'silver', 'annual', 'af-a2m');
      const before = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      // UI transition exposure
      const curRes = await t.tenant.get('/api/subscriptions/current');
      const goldMonthlyUi = curRes.data.planTransitions.find(
        (x: any) => x.planSlug === 'gold' && x.billingCycle === 'monthly'
      );
      assert.equal(goldMonthlyUi?.allowed, false);
      assert.equal(goldMonthlyUi?.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const silverMonthlyUi = curRes.data.planTransitions.find(
        (x: any) => x.planSlug === 'silver' && x.billingCycle === 'monthly'
      );
      assert.equal(silverMonthlyUi?.allowed, false);
      assert.equal(silverMonthlyUi?.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      // Quote
      const q = await t.tenant.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(q.status, 409, q.text);
      assert.equal(q.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      // Invoice creation (upgrade_proration and renewal)
      const invUpg = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'af-a2m-upg' }
      );
      assert.equal(invUpg.status, 409, invUpg.text);
      assert.equal(invUpg.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      const invRen = await t.tenant.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'af-a2m-ren' }
      );
      assert.equal(invRen.status, 409, invRen.text);
      assert.equal(invRen.data.code, 'BILLING_CYCLE_SWITCH_DISABLED');

      // Pre-existing invoice submission & approval
      const preInv = await db.withSystemDb(tx =>
        createSubscriptionInvoice(tx, {
          companyId: t.companyId,
          subscriptionId: before.id,
          invoiceType: 'upgrade_proration',
          planId: goldId,
          billingCycle: 'monthly',
          subtotal: '100000.00',
          createdBy: t.userId,
        })
      );
      await assert.rejects(
        () => submitPay(t, Number(preInv.id), '100000.00', 'AF-A2M-SUBMIT'),
        (err: any) => err?.statusCode === 409 && err?.code === 'BILLING_CYCLE_SWITCH_DISABLED'
      );
      const payId = await db.withSystemDb(async tx => {
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by
           ) VALUES ($1, $2, $3, 'bank_transfer', 'AF-A2M-APPR', 'AFA2MAPPR', 100000.00, 'MWK', 'pending_verification', $4)
           RETURNING id`,
          [t.companyId, before.id, Number(preInv.id), t.userId]
        );
        await tx.query(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [Number(preInv.id)]);
        return Number(r.rows[0].id);
      });
      await assert.rejects(
        () => approvePay(payId),
        (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_CYCLE_MISMATCH'
      );
      const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(after.billingCycle, 'annual');
      assert.equal(after.planSlug, 'silver');
      console.log('  PASS  Finding 3a: annual->monthly mid-term blocked across UI, quote, invoice, submit, and approve');
    }

    // ─── Finding 3b: Strictly higher sortOrder required for upgrades (even if price is higher) ───
    {
      const silverPlan = await db.withSystemDb(tx => getPlanBySlug(tx, 'silver'));
      assert.ok(silverPlan);
      const sameSortHigherPrice = {
        ...silverPlan,
        id: 99999,
        slug: 'silver_expensive_same_order',
        sortOrder: silverPlan.sortOrder,
        monthlyPrice: '999999.00',
        annualPrice: '9999999.00',
      };
      for (const stage of ['quote', 'invoice', 'submit', 'approve'] as const) {
        const res = evaluatePlanTransitionEligibility({
          action: stage === 'submit' || stage === 'approve' ? 'payment_activation' : 'upgrade_proration',
          stage,
          invoiceType: 'upgrade_proration',
          effectiveStatus: 'active',
          currentPlan: silverPlan,
          targetPlan: sameSortHigherPrice,
          currentBillingCycle: 'monthly',
          targetBillingCycle: 'monthly',
          isManualPayment: stage === 'submit' || stage === 'approve',
          requireNonZeroPrice: true,
        });
        assert.equal(res.allowed, false, `stage=${stage} must reject same sortOrder higher price`);
        assert.equal(res.code, 'UPGRADE_PLAN_NOT_HIGHER', `stage=${stage} expected UPGRADE_PLAN_NOT_HIGHER, got ${res.code}`);
      }
      console.log('  PASS  Finding 3b: same/lower sortOrder with higher price rejected across quote, invoice, submit, and approve');
    }

    // ─── Finding 4: cancelled & read_only customers can start a new annual subscription ───
    {
      for (const status of ['cancelled', 'read_only'] as const) {
        const t = await createTenant(`new_ann_${status}`);
        await activatePlan(t, 'silver', 'monthly', `af-na-${status}`);
        await db.withSystemDb(tx =>
          tx.query(
            status === 'cancelled'
              ? `UPDATE subscriptions SET status = 'cancelled', cancelled_at = NOW() WHERE company_id = $1`
              : `UPDATE subscriptions
                    SET status = 'read_only',
                        current_period_end = NOW() - INTERVAL '15 days',
                        grace_ends_at = NOW() - INTERVAL '8 days'
                  WHERE company_id = $1`,
            [t.companyId]
          )
        );

        const curRes = await t.tenant.get('/api/subscriptions/current');
        const annualOpt = curRes.data.planTransitions.find(
          (x: any) => x.planSlug === 'gold' && x.billingCycle === 'annual'
        );
        assert.equal(annualOpt?.allowed, true, `${status} must allow new annual in /current planTransitions`);
        assert.equal(annualOpt?.action, 'new');

        const invRes = await t.tenant.post(
          '/api/subscriptions/invoices',
          { planSlug: 'gold', billingCycle: 'annual', invoiceType: 'new' },
          { 'Idempotency-Key': `af-na-${status}-ann` }
        );
        assert.equal(invRes.status, 201, invRes.text);
        const invList = await t.tenant.get('/api/subscriptions/invoices');
        const row = invList.data.invoices.find((i: any) => Number(i.id) === Number(invRes.data.invoice.id));
        assert.equal(row?.paymentEligibility?.allowed, true, `${status} new annual invoice must be payable`);

        const pay = await submitPay(
          t,
          Number(invRes.data.invoice.id),
          String(invRes.data.invoice.total_amount),
          `AF-NA-${status.toUpperCase()}`
        );
        await approvePay(pay.id);

        const after = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
        assert.equal(after.status, 'active');
        assert.equal(after.planSlug, 'gold');
        assert.equal(after.billingCycle, 'annual');
        assert.ok(after.currentPeriodEnd && new Date(after.currentPeriodEnd).getTime() > Date.now() + 300 * 86400_000);
      }
      console.log('  PASS  Finding 4: cancelled and read_only customers can start, pay, and activate a new annual subscription');
    }

    console.log('ALL AUDIT FINDINGS 1-4 REGRESSION TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Audit findings 1-4 suite FAILED:', err);
  process.exit(1);
});
