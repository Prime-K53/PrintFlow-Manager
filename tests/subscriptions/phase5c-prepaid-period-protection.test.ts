/**
 * Prime Books — Phase 5C: Finding J Prepaid Period Protection Regression Suite
 *
 * Verifies that self-service upgrade_proration NEVER erases prepaid renewal
 * periods or allows stale/concurrent requests to shorten a paid-through date,
 * while keeping normal mid-period upgrades, grace upgrades, payment rejection/
 * resubmission, idempotent approval, scheduled downgrades, and cancellations
 * working identically under existing approved rules.
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  activateOrRenewSubscription,
  addCalendarMonths,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  hasPrepaidFuturePeriod,
  requestCancellationAtPeriodEnd,
  scheduleDowngrade,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';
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
  console.log('Running Phase 5C Prepaid Period Protection Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    await loginAdmin(srv.baseUrl);
    const adminId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 5C test');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Disposable test-only plan prices via versioned pricing (never committed or applied to production)
    const eff = new Date();
    await db.withSystemDb(async tx => {
      const specs: Array<{ slug: string; monthly: string; annual: string }> = [
        { slug: 'silver', monthly: '50000.00', annual: '500000.00' },
        { slug: 'gold', monthly: '100000.00', annual: '1000000.00' },
        { slug: 'diamond', monthly: '250000.00', annual: '2500000.00' },
      ];
      for (const spec of specs) {
        const plan = (await getPlanBySlug(tx, spec.slug))!;
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: spec.slug,
          planId: plan.id,
          planDisplayName: plan.displayName,
          billingCycle: 'monthly',
          unitPrice: spec.monthly,
          currency: 'MWK',
          effectiveFrom: eff,
          notifyTenants: false,
          reason: 'Phase 5C test seed',
          actor: { userId: adminId, username: 'admin' },
          now: eff,
        });
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: spec.slug,
          planId: plan.id,
          planDisplayName: plan.displayName,
          billingCycle: 'annual',
          unitPrice: spec.annual,
          currency: 'MWK',
          effectiveFrom: eff,
          notifyTenants: false,
          reason: 'Phase 5C test seed',
          actor: { userId: adminId, username: 'admin' },
          now: eff,
        });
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
        username: `p5c_${slug}`,
        email: `p5c_${slug}@example.test`,
        displayName: `P5C ${slug}`,
        password: 'StrongPassword!123',
        companyName: `P5C Press ${slug}`,
      });
      assert.equal(reg.status, 201, reg.text);
      const client = wrapClient(raw);
      await client.post('/api/auth/login', {
        username: `p5c_${slug}`,
        password: 'StrongPassword!123',
      });
      const ids = await db.withSystemDb(async tx => {
        const r = await tx.query<{ company_id: number; id: number }>(
          `SELECT cm.company_id, u.id
             FROM users u
             JOIN company_memberships cm ON cm.user_id = u.id
            WHERE u.username = $1 LIMIT 1`,
          [`p5c_${slug}`]
        );
        return { companyId: Number(r.rows[0].company_id), userId: Number(r.rows[0].id) };
      });
      const ev = await client.post('/api/subscriptions/payments/evidence', {
        originalName: `receipt-${slug}.pdf`,
        contentType: 'application/pdf',
        contentBase64: Buffer.from(`%PDF-1.4\nPrimeBooks Phase5C ${slug}\n`).toString('base64'),
      });
      assert.equal(ev.status, 201, ev.text);
      return { client, ...ids, evidenceId: Number(ev.data.evidence.id), username: `p5c_${slug}` };
    };

    const payAndApprove = async (
      tenant: { companyId: number; userId: number; evidenceId: number; username: string },
      invoiceId: number,
      amountPaid: string,
      ref: string
    ) => {
      const pay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: tenant.companyId,
          invoiceId,
          paymentMethod: 'bank_transfer',
          paymentReference: ref,
          amountPaid,
          paidOn: '2026-12-26',
          evidenceStoredFileId: tenant.evidenceId,
          actor: { userId: tenant.userId, username: tenant.username, scope: 'owner' },
        })
      );
      const appr = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: pay.id,
          decision: 'approve',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      return { paymentId: pay.id, approval: appr };
    };

    const { silverId, goldId } = await db.withSystemDb(async tx => ({
      silverId: (await getPlanBySlug(tx, 'silver'))!.id,
      goldId: (await getPlanBySlug(tx, 'gold'))!.id,
    }));

    // 1. Early renewal followed by upgrade -> Option 3 prepaid quote/invoice preserves paid-through date; entitlements switch only on approval
    {
      const t = await createTenant('early_ren');
      const inv1 = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5c-t1-new' }
      );
      assert.equal(inv1.status, 201, inv1.text);
      await payAndApprove(t, Number(inv1.data.invoice.id), '50000.00', 'P5C-T1-NEW-001');
      const subAfterNew = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const inv2 = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5c-t1-ren' }
      );
      assert.equal(inv2.status, 201, inv2.text);
      await payAndApprove(t, Number(inv2.data.invoice.id), '50000.00', 'P5C-T1-REN-002');
      const subAfterRenew = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(
        hasPrepaidFuturePeriod({
          currentPeriodStart: subAfterRenew.currentPeriodStart,
          currentPeriodEnd: subAfterRenew.currentPeriodEnd,
        }),
        true
      );
      assert.ok(new Date(subAfterRenew.currentPeriodEnd!).getTime() > new Date(subAfterNew.currentPeriodEnd!).getTime());

      const quote = await t.client.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quote.status, 200, quote.text);
      assert.equal(quote.data.upgradeMode, 'prepaid_stacked');
      assert.equal(quote.data.pricingRule, 'option_3_locked_current_target_rate');
      assert.equal(quote.data.periods.length, 2);
      assert.equal(quote.data.basePeriodEnd, subAfterRenew.currentPeriodEnd);

      const upInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p5c-t1-upg' }
      );
      assert.equal(upInv.status, 201, upInv.text);
      assert.equal(upInv.data.invoice.metadata.upgradeMode, 'prepaid_stacked');
      assert.equal(upInv.data.invoice.metadata.basePeriodEnd, subAfterRenew.currentPeriodEnd);

      // Direct unguarded activation without preservePrepaidPeriod still fails closed
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            activateOrRenewSubscription(tx, {
              companyId: t.companyId,
              planId: goldId,
              billingCycle: 'monthly',
              invoiceType: 'upgrade_proration',
              actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
      );

      // While invoice is unpaid, tenant remains on Silver and paid-through is preserved
      const unpaidSub = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const entBefore = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(unpaidSub.currentPeriodEnd, subAfterRenew.currentPeriodEnd);
      assert.equal(unpaidSub.planSlug, 'silver');
      assert.equal(hasEntitlement(entBefore, 'inventory.advanced'), false);

      // After payment approval, plan switches to Gold while exact prepaid period dates are preserved
      await payAndApprove(t, Number(upInv.data.invoice.id), String(upInv.data.invoice.total_amount), 'P5C-T1-UPG-003');
      const paidSub = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const entAfter = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(paidSub.currentPeriodStart, subAfterRenew.currentPeriodStart);
      assert.equal(paidSub.currentPeriodEnd, subAfterRenew.currentPeriodEnd);
      assert.equal(paidSub.planSlug, 'gold');
      assert.equal(hasEntitlement(entAfter, 'inventory.advanced'), true);
      console.log('  PASS  1. Early renewal + Option 3 upgrade preserves paid-through date & waits for payment approval');
    }

    // 2. Multiple prepaid renewals (2 early renewals = 3 months paid) followed by Option 3 upgrade
    {
      const t = await createTenant('multi_ren');
      const invNew = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5c-t2-new' }
      );
      await payAndApprove(t, Number(invNew.data.invoice.id), '50000.00', 'P5C-T2-NEW-001');
      const invRen1 = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5c-t2-ren1' }
      );
      await payAndApprove(t, Number(invRen1.data.invoice.id), '50000.00', 'P5C-T2-REN-002');
      const invRen2 = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5c-t2-ren2' }
      );
      await payAndApprove(t, Number(invRen2.data.invoice.id), '50000.00', 'P5C-T2-REN-003');
      const sub3Months = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const quote = await t.client.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quote.status, 200, quote.text);
      assert.equal(quote.data.periods.length, 3);
      assert.equal(quote.data.periods[1].amountDue, '50000.00');
      assert.equal(quote.data.periods[2].amountDue, '50000.00');

      const upInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p5c-t2-upg' }
      );
      assert.equal(upInv.status, 201, upInv.text);
      assert.equal(upInv.data.invoice.metadata.periods.length, 3);

      // Unpaid upgrade keeps Silver and full 3-month paid-through window
      const afterCheck = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(afterCheck.currentPeriodEnd, sub3Months.currentPeriodEnd);
      assert.equal(afterCheck.planSlug, 'silver');

      // Approval upgrades to Gold without shortening the 3-month paid-through window
      await payAndApprove(t, Number(upInv.data.invoice.id), String(upInv.data.invoice.total_amount), 'P5C-T2-UPG-004');
      const paid3 = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(paid3.currentPeriodStart, sub3Months.currentPeriodStart);
      assert.equal(paid3.currentPeriodEnd, sub3Months.currentPeriodEnd);
      assert.equal(paid3.planSlug, 'gold');
      console.log('  PASS  2. Multiple prepaid renewals (3 months) upgrade cleanly under Option 3 without period loss');
    }

    // 3. Normal upgrade without early renewal + metadata snapshot + Gold granted only after verification
    {
      const t = await createTenant('normal_upg');
      const invNew = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5c-t3-new' }
      );
      await payAndApprove(t, Number(invNew.data.invoice.id), '50000.00', 'P5C-T3-NEW-001');
      const baseSub = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const quote = await t.client.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quote.status, 200, quote.text);
      assert.ok(Number(quote.data.unusedCredit) > 0);

      const upInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p5c-t3-upg' }
      );
      assert.equal(upInv.status, 201, upInv.text);
      assert.equal(upInv.data.invoice.metadata.basePeriodEnd, baseSub.currentPeriodEnd);

      // Pending invoice must NOT grant Gold before verified payment
      const entBefore = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(hasEntitlement(entBefore, 'inventory.advanced'), false);

      // Payment rejection + resubmission with new reference
      const badPay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: t.companyId,
          invoiceId: Number(upInv.data.invoice.id),
          paymentMethod: 'bank_transfer',
          paymentReference: 'P5C-T3-UPG-REJ-001',
          amountPaid: String(upInv.data.invoice.total_amount),
          paidOn: '2026-12-26',
          evidenceStoredFileId: t.evidenceId,
          actor: { userId: t.userId, username: t.username, scope: 'owner' },
        })
      );
      const rej = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: badPay.id,
          decision: 'reject',
          rejectionReason: 'Unreadable slip',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      assert.equal(rej.status, 'rejected');
      assert.equal(
        hasEntitlement(await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId)), 'inventory.advanced'),
        false
      );

      // Resubmit with fresh reference & approve -> Gold granted; duplicate approval is idempotent
      const { paymentId: goodPayId } = await payAndApprove(
        t,
        Number(upInv.data.invoice.id),
        String(upInv.data.invoice.total_amount),
        'P5C-T3-UPG-OK-002'
      );
      const afterUpg = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const entAfter = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, t.companyId));
      assert.equal(afterUpg.planSlug, 'gold');
      assert.equal(hasEntitlement(entAfter, 'inventory.advanced'), true);

      const dup = await db.withSystemDb(tx =>
        verifyManualPayment(tx, {
          submissionId: goodPayId,
          decision: 'approve',
          actor: { userId: adminId, username: 'admin' },
        })
      );
      assert.equal(dup.idempotentReplay, true);
      const afterDup = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(afterDup.currentPeriodEnd, afterUpg.currentPeriodEnd);
      console.log('  PASS  3. Normal upgrade, reject/resubmit & duplicate approval idempotency verified');
    }

    // 4. Upgrade during a grace period (full charge, zero credit, succeeds cleanly)
    {
      const t = await createTenant('grace_upg');
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET plan_id = $2,
                  status = 'active',
                  billing_cycle = 'monthly',
                  current_period_start = $3,
                  current_period_end = $4,
                  grace_ends_at = $5
            WHERE company_id = $1`,
          [
            t.companyId,
            silverId,
            new Date(Date.now() - 33 * 86400_000).toISOString(),
            new Date(Date.now() - 2 * 86400_000).toISOString(),
            new Date(Date.now() + 5 * 86400_000).toISOString(),
          ]
        )
      );
      const quote = await t.client.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quote.status, 200, quote.text);
      assert.equal(quote.data.unusedCredit, '0.00');
      assert.equal(quote.data.amountDue, '100000.00');

      const upInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p5c-t4-grace' }
      );
      assert.equal(upInv.status, 201, upInv.text);
      assert.equal(upInv.data.invoice.proration_credit, '0.00');
      assert.equal(upInv.data.invoice.total_amount, '100000.00');

      await payAndApprove(t, Number(upInv.data.invoice.id), '100000.00', 'P5C-T4-GRACE-001');
      const sub = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      assert.equal(sub.status, 'active');
      assert.equal(sub.planSlug, 'gold');
      console.log('  PASS  4. Upgrade during grace period succeeds cleanly with 0.00 credit & full Gold cycle');
    }

    // 5. Stale upgrade invoice created BEFORE an intervening early renewal rolls back atomically
    {
      const t = await createTenant('stale_race');
      const invNew = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5c-t5-new' }
      );
      await payAndApprove(t, Number(invNew.data.invoice.id), '50000.00', 'P5C-T5-NEW-001');

      // Step A: upgrade invoice issued while NO prepaid future period exists yet
      const staleUpInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'upgrade_proration' },
        { 'Idempotency-Key': 'p5c-t5-stale-upg' }
      );
      assert.equal(staleUpInv.status, 201, staleUpInv.text);
      const stalePay = await db.withSystemDb(tx =>
        submitManualPayment(tx, {
          companyId: t.companyId,
          invoiceId: Number(staleUpInv.data.invoice.id),
          paymentMethod: 'bank_transfer',
          paymentReference: 'P5C-T5-STALE-UPG-001',
          amountPaid: String(staleUpInv.data.invoice.total_amount),
          paidOn: '2026-12-26',
          evidenceStoredFileId: t.evidenceId,
          actor: { userId: t.userId, username: t.username, scope: 'owner' },
        })
      );

      // Step B: intervening early renewal settles BEFORE stale upgrade is verified
      const renInv = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5c-t5-ren' }
      );
      await payAndApprove(t, Number(renInv.data.invoice.id), '50000.00', 'P5C-T5-REN-002');
      const afterRen = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      // Step C: approving stale upgrade MUST fail closed and roll back atomically
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            verifyManualPayment(tx, {
              submissionId: stalePay.id,
              decision: 'approve',
              actor: { userId: adminId, username: 'admin' },
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW'
      );

      const postRollback = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;
      const payState = await db.withSystemDb(tx =>
        tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [stalePay.id])
      );
      const invState = await db.withSystemDb(tx =>
        tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [Number(staleUpInv.data.invoice.id)])
      );
      assert.equal(postRollback.currentPeriodEnd, afterRen.currentPeriodEnd);
      assert.equal(postRollback.planSlug, 'silver');
      assert.equal(payState.rows[0].status, 'pending_verification');
      assert.equal(invState.rows[0].status, 'pending_verification');

      // Direct stale expectedPeriodEnd check (even without future period_start)
      const now = new Date();
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions SET current_period_start = $2, current_period_end = $3 WHERE company_id = $1`,
          [t.companyId, now.toISOString(), addCalendarMonths(now, 1).toISOString()]
        )
      );
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            activateOrRenewSubscription(tx, {
              companyId: t.companyId,
              planId: goldId,
              billingCycle: 'monthly',
              invoiceType: 'upgrade_proration',
              expectedPeriodEnd: new Date(now.getTime() + 10 * 86400_000).toISOString(),
              actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
              now,
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_PERIOD_CHANGED'
      );

      // Direct UPGRADE_WOULD_SHORTEN_PAID_PERIOD check (e.g. annual periodEnd > 1-month upgrade)
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions SET current_period_start = $2, current_period_end = $3 WHERE company_id = $1`,
          [t.companyId, now.toISOString(), addCalendarMonths(now, 12).toISOString()]
        )
      );
      await assert.rejects(
        () =>
          db.withSystemDb(tx =>
            activateOrRenewSubscription(tx, {
              companyId: t.companyId,
              planId: goldId,
              billingCycle: 'monthly',
              invoiceType: 'upgrade_proration',
              actor: { userId: adminId, username: 'admin', scope: 'platform_admin' },
              now,
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'UPGRADE_WOULD_SHORTEN_PAID_PERIOD'
      );
      console.log('  PASS  5. Stale upgrade invoice, expectedPeriodEnd drift & period shortening all roll back atomically');
    }

    // 6. Scheduled downgrade and cancellation alongside a prepaid renewal preserve full paid-through date
    {
      const t = await createTenant('sched_prepaid');
      const invNew = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5c-t6-new' }
      );
      await payAndApprove(t, Number(invNew.data.invoice.id), '100000.00', 'P5C-T6-NEW-001');
      const invRen = await t.client.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5c-t6-ren' }
      );
      await payAndApprove(t, Number(invRen.data.invoice.id), '100000.00', 'P5C-T6-REN-002');
      const subPrepaid = (await db.withSystemDb(tx => getCompanySubscription(tx, t.companyId)))!;

      const downSub = await db.withSystemDb(tx =>
        scheduleDowngrade(tx, {
          companyId: t.companyId,
          targetPlanSlug: 'silver',
          billingCycle: 'monthly',
          actor: { userId: t.userId, username: t.username, scope: 'owner' },
        })
      );
      assert.equal(downSub.pendingChangeEffectiveAt, subPrepaid.currentPeriodEnd);

      const entMidPrepaid = await db.withSystemDb(tx =>
        resolveCompanyEntitlements(tx, t.companyId, new Date(new Date(subPrepaid.currentPeriodEnd!).getTime() - 1000))
      );
      assert.equal(entMidPrepaid.planSlug, 'gold');
      assert.equal(entMidPrepaid.isWritable, true);

      const cancelSub = await db.withSystemDb(tx =>
        requestCancellationAtPeriodEnd(tx, {
          companyId: t.companyId,
          reason: 'Cancel at end of prepaid term',
          actor: { userId: t.userId, username: t.username, scope: 'owner' },
        })
      );
      assert.equal(cancelSub.cancelAtPeriodEnd, true);
      assert.equal(cancelSub.currentPeriodEnd, subPrepaid.currentPeriodEnd);
      const entBeforeEnd = await db.withSystemDb(tx =>
        resolveCompanyEntitlements(tx, t.companyId, new Date(new Date(subPrepaid.currentPeriodEnd!).getTime() - 1000))
      );
      const entAfterEnd = await db.withSystemDb(tx =>
        resolveCompanyEntitlements(tx, t.companyId, new Date(new Date(subPrepaid.currentPeriodEnd!).getTime() + 1000))
      );
      assert.equal(entBeforeEnd.isWritable, true);
      assert.equal(entAfterEnd.status, 'cancelled');
      assert.equal(entAfterEnd.isReadOnly, true);
      console.log('  PASS  6. Scheduled downgrade & cancellation alongside prepaid renewal preserve full paid-through date');
    }

    console.log('\nPhase 5C Prepaid Period Protection Regression Suite: ALL 6 TEST GROUPS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
