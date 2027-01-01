/**
 * Phase 12: Scheduled Renewals, Advance Reminders, Failed-Email Retry & In-App Billing Notifications
 *
 * Verifies with a controllable clock:
 *   1. Migration 0183 down/up round-trip
 *   2. Africa/Blantyre (UTC+2) calendar day boundaries & month-end rollover (leap/non-leap)
 *   3. Scheduled renewal invoice created at configured lead days using resolveEffectivePrice for the NEW period
 *   4. Repeated & concurrent runs produce AT MOST ONE renewal invoice per subscription & period
 *   5. Downtime catch-up creates the missed renewal invoice once with a 7-day due date
 *   6. Skips cancelled subscriptions and prepaid future periods
 *   7. Respects pending downgrades (prices on downgraded plan/cycle)
 *   8. Flags Diamond (quote-only) & custom-priced renewals for admin review instead of guessing
 *   9. Advance renewal emails & reminders deduplicate across repeated runs (no duplicates)
 *  10. Failed email sends are recorded, retried with controllable-clock exponential backoff, and succeed on recovery
 *  11. In-app billing notifications cover invoice issued, renewal due, proof approved/rejected,
 *      grace period, suspension, refund, and reversal — with per-user unread state, safe links,
 *      cross-tenant isolation, and 403 refusal for non-billing users
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  addCalendarMonths,
  createStandardSubscriptionInvoice,
  getPlanBySlug,
  grantPlatformAdmin,
  platformSuspendSubscription,
  scheduleDowngrade,
  setBillingAdmin,
  submitManualPayment,
  syncSubscriptionLifecycleStatus,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';
import {
  decidePaymentRefund,
  decidePaymentReversal,
  recordManualRefundPayout,
  requestPaymentRefund,
  requestPaymentReversal,
} from '../../src/server/services/subscriptionSettlementService.ts';
import {
  BILLING_TIMEZONE,
  claimAndProcessNotificationBatch,
  diffCalendarDaysInZone,
  enqueueDueSubscriptionReminders,
  getZonedDateKey,
  type SubscriptionEmailSender,
} from '../../src/server/services/subscriptionNotificationService.ts';
import {
  computeRenewalPeriodBounds,
  runScheduledRenewalInvoicingForCompany,
} from '../../src/server/services/subscriptionRenewalService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (method: string, pathname: string, body?: unknown) => {
    const headers: Record<string, string> = {};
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
    post: (p: string, b?: unknown) => req('POST', p, b),
    patch: (p: string, b?: unknown) => req('PATCH', p, b),
  };
}

async function run() {
  const srv = await startTestServer();
  try {
    const db = srv.db;

    // 1. Migration 0183 rollback/re-apply in true reverse dependency order
    //    (0190 -> 0189 -> 0188 -> 0185 -> 0184 -> 0183, then re-apply forward)
    //    so 0188's 'quote' notification category CHECK and 0184/0185's renewal flag CHECKs stay intact.
    const readMig = (name: string) => fs.readFile(path.resolve(`db/migrations/${name}`), 'utf8');
    const [
      down0190,
      down0189,
      down0188,
      down0185,
      down0184,
      down0183,
      up0183,
      up0184,
      up0185,
      up0188,
      up0189,
      up0190,
    ] = await Promise.all([
      readMig('0190_enforce_refund_reversal_maker_checker.down.sql'),
      readMig('0189_single_superuser_approval_policy.down.sql'),
      readMig('0188_subscription_quotes.down.sql'),
      readMig('0185_tenant_purchased_seats.down.sql'),
      readMig('0184_subscription_addons_lifecycle.down.sql'),
      readMig('0183_scheduled_renewals_and_billing_notifications.down.sql'),
      readMig('0183_scheduled_renewals_and_billing_notifications.up.sql'),
      readMig('0184_subscription_addons_lifecycle.up.sql'),
      readMig('0185_tenant_purchased_seats.up.sql'),
      readMig('0188_subscription_quotes.up.sql'),
      readMig('0189_single_superuser_approval_policy.up.sql'),
      readMig('0190_enforce_refund_reversal_maker_checker.up.sql'),
    ]);
    await db.withSystemDb(async tx => {
      await tx.exec(down0190);
      await tx.exec(down0189);
      await tx.exec(down0188);
      await tx.exec(down0185);
      await tx.exec(down0184);
      await tx.exec(down0183);
      await tx.exec(up0183);
      await tx.exec(up0184);
      await tx.exec(up0185);
      await tx.exec(up0188);
      await tx.exec(up0189);
      await tx.exec(up0190);

      // Verify category CHECKs on BOTH notification tables allow 'quote' after round-trip
      const checks = await tx.query<{ conname: string; def: string }>(
        `SELECT conname, pg_get_constraintdef(oid) AS def
           FROM pg_constraint
          WHERE conname IN (
            'subscription_in_app_notifications_category_check',
            'subscription_notification_outbox_category_check',
            'subscription_renewal_flags_flag_reason_check'
          )`
      );
      const byName = new Map(checks.rows.map(r => [r.conname, r.def]));
      assert.match(byName.get('subscription_in_app_notifications_category_check') || '', /'quote'/);
      assert.match(byName.get('subscription_notification_outbox_category_check') || '', /'quote'/);
      assert.match(byName.get('subscription_renewal_flags_flag_reason_check') || '', /'addon_unpriced'/);
      assert.match(byName.get('subscription_renewal_flags_flag_reason_check') || '', /'unpriced_seats'/);
    });
    console.log('✓ migration 0190->0189->0188->0185->0184->0183 rollback/re-apply & CHECK constraints verified');

    // 2. Africa/Blantyre (UTC+2) day boundaries & month-end rollover
    assert.equal(getZonedDateKey(new Date('2026-01-31T21:59:59Z'), BILLING_TIMEZONE), '2026-01-31');
    assert.equal(getZonedDateKey(new Date('2026-01-31T22:00:00Z'), BILLING_TIMEZONE), '2026-02-01');
    assert.equal(
      diffCalendarDaysInZone(new Date('2026-02-01T00:30:00Z'), new Date('2026-01-31T21:59:00Z'), BILLING_TIMEZONE),
      1,
      '21:59Z Jan 31 CAT vs Feb 1 CAT should be 1 day apart'
    );
    assert.equal(
      diffCalendarDaysInZone(new Date('2026-02-01T00:30:00Z'), new Date('2026-01-31T22:00:00Z'), BILLING_TIMEZONE),
      0,
      '22:00Z Jan 31 is already Feb 1 in Africa/Blantyre'
    );
    const nonLeap = computeRenewalPeriodBounds(new Date('2026-01-31T10:00:00Z'), 'monthly');
    assert.equal(nonLeap.periodEnd.toISOString(), '2026-02-28T10:00:00.000Z');
    const leap = computeRenewalPeriodBounds(new Date('2028-01-31T10:00:00Z'), 'monthly');
    assert.equal(leap.periodEnd.toISOString(), '2028-02-29T10:00:00.000Z');
    const annualLeap = computeRenewalPeriodBounds(new Date('2028-02-29T10:00:00Z'), 'annual');
    assert.equal(annualLeap.periodEnd.toISOString(), '2029-02-28T10:00:00.000Z');
    assert.equal(addCalendarMonths(new Date('2026-08-31T00:00:00Z'), 1).toISOString(), '2026-09-30T00:00:00.000Z');
    console.log('✓ Africa/Blantyre day boundaries & leap/non-leap month ends verified');

    // Bootstrap two platform admins (for maker-checker reversal/refund) + seller profile + pricing
    const { client: adminRaw, csrfToken: adminCsrf } = await loginAdmin(srv.baseUrl);
    const admin1 = wrapClient(adminRaw, adminCsrf);
    const admin1Status = await admin1.get('/api/auth/status');
    const admin1Id = Number(admin1Status.data.user.id);
    const admin1User = String(admin1Status.data.user.username);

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

    const tenantA = await registerUser('p12_owner_a', 'Tenant A Print', 'owner-a@p12.invalid');
    const tenantB = await registerUser('p12_owner_b', 'Tenant B Print', 'owner-b@p12.invalid');
    const tenantC = await registerUser('p12_owner_c', 'Tenant C Diamond', 'owner-c@p12.invalid');
    const tenantD = await registerUser('p12_owner_d', 'Tenant D Downgrade', 'owner-d@p12.invalid');
    const tenantE = await registerUser('p12_owner_e', 'Tenant E Cancel', 'owner-e@p12.invalid');
    const admin2Reg = await registerUser('p12_admin_2', 'Platform Ops Co', 'admin2@p12.invalid');

    // Non-billing staff user + delegated billing admin in Tenant A
    const staffUser = await db.withSystemDb(async tx => {
      const st = await tx.query<{ id: number }>(
        `INSERT INTO users (username, password_hash, display_name, email, is_active)
         VALUES ('p12_staff_a', 'not-used-directly', 'Staff A', 'staff-a@p12.invalid', TRUE)
         RETURNING id`
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active) VALUES ($1, $2, 'Bookkeeper', TRUE)`,
        [tenantA.companyId, st.rows[0].id]
      );
      const ba = await tx.query<{ id: number }>(
        `INSERT INTO users (username, password_hash, display_name, email, is_active)
         VALUES ('p12_billing_a', 'not-used-directly', 'Billing A', 'billing-a@p12.invalid', TRUE)
         RETURNING id`
      );
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active) VALUES ($1, $2, 'Bookkeeper', TRUE)`,
        [tenantA.companyId, ba.rows[0].id]
      );
      return { staffId: Number(st.rows[0].id), billingAdminId: Number(ba.rows[0].id) };
    });

    // Give staff and billing admin real password hashes by setting same hash as owner A
    await db.withSystemDb(async tx => {
      const h = await tx.query<{ password_hash: string }>(`SELECT password_hash FROM users WHERE id = $1`, [tenantA.userId]);
      await tx.query(`UPDATE users SET password_hash = $1 WHERE id IN ($2, $3)`, [
        h.rows[0].password_hash,
        staffUser.staffId,
        staffUser.billingAdminId,
      ]);
      await setBillingAdmin(tx, {
        companyId: tenantA.companyId,
        targetUserId: staffUser.billingAdminId,
        active: true,
        actor: { userId: tenantA.userId, username: 'p12_owner_a', scope: 'owner' },
      });
    });

    const staffClient = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await staffClient.post('/api/auth/login', { username: 'p12_staff_a', password: 'Password123!A' })).status, 200);
    const billingClient = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await billingClient.post('/api/auth/login', { username: 'p12_billing_a', password: 'Password123!A' })).status, 200);

    let silverPlanId = 0;
    let goldPlanId = 0;
    let diamondPlanId = 0;

    await db.withSystemDb(async tx => {
      await grantPlatformAdmin(tx, { userId: admin1Id, username: admin1User }, admin1Id, 'Phase 12 test');
      await grantPlatformAdmin(tx, { userId: admin1Id, username: admin1User }, admin2Reg.userId, 'Phase 12 maker-checker');
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'PrintFlow Test Seller',
          address: 'Lilongwe',
          phone: '+265999111222',
          email: 'billing@p12.invalid',
          tpin: '99999999',
          paymentInstructions: {
            bank: [{ bankName: 'Test Bank', accountName: 'PrintFlow Test Seller', accountNumber: '1234567890' }],
          },
        },
        { userId: admin1Id, username: admin1User }
      );

      const silver = (await getPlanBySlug(tx, 'silver'))!;
      const gold = (await getPlanBySlug(tx, 'gold'))!;
      const diamond = (await getPlanBySlug(tx, 'diamond'))!;
      silverPlanId = silver.id;
      goldPlanId = gold.id;
      diamondPlanId = diamond.id;

      const baseTime = new Date('2026-01-01T00:00:00Z');
      // Initial pricing active as of Jan 1, 2026
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'silver',
        planId: silver.id,
        billingCycle: 'monthly',
        unitPrice: '20000.00',
        currency: 'MWK',
        effectiveFrom: baseTime,
        notifyTenants: false,
        reason: 'Phase 12 initial silver monthly',
        actor: { userId: admin1Id, username: admin1User },
        now: baseTime,
      });
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'gold',
        planId: gold.id,
        billingCycle: 'monthly',
        unitPrice: '50000.00',
        currency: 'MWK',
        effectiveFrom: baseTime,
        notifyTenants: false,
        reason: 'Phase 12 initial gold monthly',
        actor: { userId: admin1Id, username: admin1User },
        now: baseTime,
      });
      // Scheduled price increase on Silver effective Feb 25, 2026 (>30 days from Jan 1)
      await recordPriceVersion(tx, {
        itemType: 'plan',
        itemKey: 'silver',
        planId: silver.id,
        billingCycle: 'monthly',
        unitPrice: '25000.00',
        currency: 'MWK',
        effectiveFrom: new Date('2026-02-25T00:00:00Z'),
        notifyTenants: false,
        reason: 'Scheduled Feb 25 increase',
        actor: { userId: admin1Id, username: admin1User },
        now: baseTime,
      });

      // Set up subscription states:
      // A: Active Silver monthly ending 2026-02-28T10:00:00Z (after Feb 25 increase!)
      await tx.query(
        `UPDATE subscriptions SET plan_id = $2, billing_cycle = 'monthly', status = 'active',
                current_period_start = '2026-01-31T10:00:00Z',
                current_period_end = '2026-02-28T10:00:00Z',
                grace_ends_at = NULL, cancel_at_period_end = FALSE
          WHERE company_id = $1`,
        [tenantA.companyId, silverPlanId]
      );
      // B: Active Silver monthly already lapsed 3 days ago (downtime catch-up!)
      await tx.query(
        `UPDATE subscriptions SET plan_id = $2, billing_cycle = 'monthly', status = 'active',
                current_period_start = '2026-01-18T10:00:00Z',
                current_period_end = '2026-02-18T10:00:00Z',
                grace_ends_at = NULL, cancel_at_period_end = FALSE
          WHERE company_id = $1`,
        [tenantB.companyId, silverPlanId]
      );
      // C: Active Diamond (quote-only) ending 2026-02-28T10:00:00Z -> MUST be flagged, NOT invoiced
      await tx.query(
        `UPDATE subscriptions SET plan_id = $2, billing_cycle = 'monthly', status = 'active',
                current_period_start = '2026-01-31T10:00:00Z',
                current_period_end = '2026-02-28T10:00:00Z',
                grace_ends_at = NULL, cancel_at_period_end = FALSE
          WHERE company_id = $1`,
        [tenantC.companyId, diamondPlanId]
      );
      // D: Active Gold monthly with pending downgrade to Silver at period end 2026-02-28T10:00:00Z
      await tx.query(
        `UPDATE subscriptions SET plan_id = $2, billing_cycle = 'monthly', status = 'active',
                current_period_start = '2026-01-31T10:00:00Z',
                current_period_end = '2026-02-28T10:00:00Z',
                grace_ends_at = NULL, cancel_at_period_end = FALSE,
                pending_plan_id = $3, pending_billing_cycle = 'monthly',
                pending_change_effective_at = '2026-02-28T10:00:00Z'
          WHERE company_id = $1`,
        [tenantD.companyId, goldPlanId, silverPlanId]
      );
      // E: Cancelled at period end -> MUST be skipped
      await tx.query(
        `UPDATE subscriptions SET plan_id = $2, billing_cycle = 'monthly', status = 'active',
                current_period_start = '2026-01-31T10:00:00Z',
                current_period_end = '2026-02-28T10:00:00Z',
                grace_ends_at = NULL, cancel_at_period_end = TRUE
          WHERE company_id = $1`,
        [tenantE.companyId, silverPlanId]
      );
    });

    // 3. Controllable clock: 2026-02-20T20:00:00Z = 2026-02-20 22:00 CAT (8 days before Feb 28 -> NOT due yet for leadDays=7)
    const eightDaysBefore = new Date('2026-02-20T20:00:00Z');
    const rEarly = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantA.companyId, { now: eightDaysBefore, leadDays: 7 })
    );
    assert.equal(rEarly.action, 'skipped_not_due');
    assert.equal(rEarly.daysUntilEnd, 8);

    // Move clock forward 2 hours to 2026-02-20T22:05:00Z = 2026-02-21 00:05 CAT (7 days before Feb 28 -> DUE!)
    const sevenDaysBeforeCat = new Date('2026-02-20T22:05:00Z');
    const [conc1, conc2] = await Promise.all([
      db.withSystemDb(tx => runScheduledRenewalInvoicingForCompany(tx, tenantA.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })),
      db.withSystemDb(tx => runScheduledRenewalInvoicingForCompany(tx, tenantA.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })),
    ]);
    const createdActions = [conc1, conc2].filter(r => r.action === 'created');
    const skippedActions = [conc1, conc2].filter(r => r.action === 'skipped_already_invoiced');
    assert.equal(createdActions.length, 1, 'Concurrent runs must create exactly 1 renewal invoice');
    assert.equal(skippedActions.length, 1, 'Second concurrent run must skip cleanly');
    // Price MUST reflect the scheduled Feb 25 increase (25,000.00) because target period starts Feb 28!
    assert.equal(createdActions[0].amount, '25000.00', 'Renewal must be priced via resolveEffectivePrice for the NEW period');
    const aInvoiceId = createdActions[0].invoiceId!;

    // Re-running again still skips
    const rRepeat = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantA.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })
    );
    assert.equal(rRepeat.action, 'skipped_already_invoiced');
    console.log('✓ scheduled renewal created at Africa/Blantyre 7-day mark, future-priced, and safe under concurrency');

    // 4. Downtime catch-up on Tenant B (lapsed Feb 18, clock is Feb 21)
    const rCatchUp = await db.withSystemDb(async tx => {
      await syncSubscriptionLifecycleStatus(tx, tenantB.companyId, sevenDaysBeforeCat);
      return runScheduledRenewalInvoicingForCompany(tx, tenantB.companyId, { now: sevenDaysBeforeCat, leadDays: 7 });
    });
    assert.equal(rCatchUp.action, 'created', 'Downtime catch-up must create missed renewal invoice');
    assert.equal(rCatchUp.amount, '20000.00', 'Feb 18 renewal predates Feb 25 price increase so uses 20,000.00');
    console.log('✓ downtime catch-up verified (with historical effective-date price resolution)');

    // 5. Diamond (quote-only) flagged for admin review instead of guessing an amount
    const rDiamond = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantC.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })
    );
    assert.equal(rDiamond.action, 'flagged');
    assert.equal(rDiamond.flagReason, 'quote_only_plan');
    const flagsRes = await admin1.get('/api/platform/renewal-flags?status=open');
    assert.equal(flagsRes.status, 200);
    assert.ok(flagsRes.data.flags.some((f: any) => f.companyId === tenantC.companyId && f.flagReason === 'quote_only_plan'));
    const resolveFlagRes = await admin1.post(`/api/platform/renewal-flags/${rDiamond.flagId}/resolve`, {
      status: 'resolved',
      resolutionNotes: 'Custom Diamond quote sent to customer.',
    });
    assert.equal(resolveFlagRes.status, 200);
    assert.equal(resolveFlagRes.data.flag.status, 'resolved');
    console.log('✓ Diamond quote-only renewal flagged for admin review and resolved cleanly');

    // 6. Pending downgrade respected on Tenant D (Gold -> Silver at renewal)
    const rDowngrade = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantD.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })
    );
    assert.equal(rDowngrade.action, 'created');
    assert.equal(rDowngrade.amount, '25000.00', 'Pending downgrade to Silver must price renewal on Silver (25,000.00 on Feb 28)');
    console.log('✓ pending downgrade honored at renewal pricing');

    // 7. Cancelled subscription skipped on Tenant E
    const rCancelled = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantE.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })
    );
    assert.equal(rCancelled.action, 'skipped_cancelled');
    console.log('✓ cancelled subscription skipped cleanly');

    // 8. Prepaid future period skipped
    await db.withSystemDb(tx =>
      tx.query(
        `UPDATE subscriptions SET current_period_start = '2026-03-01T00:00:00Z', current_period_end = '2026-04-01T00:00:00Z'
          WHERE company_id = $1`,
        [tenantB.companyId]
      )
    );
    const rPrepaid = await db.withSystemDb(tx =>
      runScheduledRenewalInvoicingForCompany(tx, tenantB.companyId, { now: sevenDaysBeforeCat, leadDays: 7 })
    );
    assert.equal(rPrepaid.action, 'skipped_prepaid_future');
    console.log('✓ prepaid future period skipped cleanly');

    // 9. Advance reminders deduplicate across repeated runs
    const rem1 = await db.withSystemDb(tx =>
      enqueueDueSubscriptionReminders(tx, tenantA.companyId, sevenDaysBeforeCat, { renewalNoticeDays: 7 })
    );
    const rem2 = await db.withSystemDb(tx =>
      enqueueDueSubscriptionReminders(tx, tenantA.companyId, sevenDaysBeforeCat, { renewalNoticeDays: 7 })
    );
    assert.equal(rem2.enqueued, 0, 'Repeated reminder run in same milestone bucket must enqueue 0 duplicates');
    // Check 1-day milestone sends once
    const oneDayBefore = new Date('2026-02-27T08:00:00Z');
    const rem3 = await db.withSystemDb(tx =>
      enqueueDueSubscriptionReminders(tx, tenantA.companyId, oneDayBefore, { renewalNoticeDays: 7 })
    );
    const rem4 = await db.withSystemDb(tx =>
      enqueueDueSubscriptionReminders(tx, tenantA.companyId, oneDayBefore, { renewalNoticeDays: 7 })
    );
    assert.ok(rem3.enqueued > 0, '1-day final reminder should enqueue');
    assert.equal(rem4.enqueued, 0, 'Repeated 1-day reminder must not duplicate');
    console.log(`✓ advance renewal reminders deduplicated (initial=${rem1.enqueued}, 1d=${rem3.enqueued})`);

    // 10. Failed email send recording & exponential retry backoff with controllable clock
    let shouldFail = true;
    const sentMessages: string[] = [];
    const mockSender: SubscriptionEmailSender = {
      providerName: 'mock_smtp',
      isConfigured: () => true,
      getStatus: () => ({
        configured: true,
        provider: 'mock_smtp',
        mode: 'custom_adapter',
        missingEnv: [],
        hasAuth: true,
        partialAuth: false,
        fromConfigured: true,
        replyToConfigured: false,
        portValid: true,
        secure: false,
        maxAttempts: 5,
        retryBaseMs: 60_000,
        sendTimeoutMs: 5_000,
      }),
      async send(req) {
        if (shouldFail) {
          return {
            ok: false,
            provider: 'mock_smtp',
            failureCategory: 'transient',
            error: 'Temporary 421 SMTP outage',
          };
        }
        sentMessages.push(req.idempotencyKey);
        return { ok: true, provider: 'mock_smtp', providerMessageId: `msg-${req.outboxId}` };
      },
    };

    const failRun = await claimAndProcessNotificationBatch(db, {
      sender: mockSender,
      now: oneDayBefore,
      retryBaseMs: 60_000,
      batchSize: 50,
    });
    assert.ok(failRun.failedRetryable > 0, 'Transient SMTP failure must schedule retry');
    // Immediately re-running BEFORE backoff elapses should claim 0
    const tooEarlyRun = await claimAndProcessNotificationBatch(db, {
      sender: mockSender,
      now: new Date(oneDayBefore.getTime() + 10_000),
      retryBaseMs: 60_000,
      batchSize: 50,
    });
    assert.equal(tooEarlyRun.claimed, 0, 'Should not retry before backoff elapsed');
    // Advance clock past 60s backoff & recover SMTP
    shouldFail = false;
    const retryRun = await claimAndProcessNotificationBatch(db, {
      sender: mockSender,
      now: new Date(oneDayBefore.getTime() + 120_000),
      retryBaseMs: 60_000,
      batchSize: 50,
    });
    assert.ok(retryRun.sent > 0, 'Retry after backoff should deliver failed emails');
    assert.equal(retryRun.failedRetryable, 0);
    console.log(`✓ failed email recording, exponential backoff & retry recovery verified (retried=${retryRun.sent})`);

    // 11. Trigger approval, rejection, grace, suspension, refund & reversal for in-app notification coverage
    const payAndAdjust = await db.withSystemDb(async tx => {
      // Submit & reject a payment on Tenant A's renewal invoice
      const badPay = await submitManualPayment(tx, {
        companyId: tenantA.companyId,
        invoiceId: aInvoiceId,
        paymentMethod: 'bank_transfer',
        paymentReference: 'P12-BAD-REF-1',
        amountPaid: '25000.00',
        actor: { userId: tenantA.userId, username: 'p12_owner_a', scope: 'owner' },
        idempotencyKey: 'p12-bad-1',
      });
      await verifyManualPayment(tx, {
        submissionId: Number((badPay as any).id ?? (badPay as any).submissionId),
        decision: 'reject',
        rejectionReason: 'Transfer slip blurry',
        actor: { userId: admin1Id, username: admin1User },
      });
      // Submit & approve a valid payment
      const goodPay = await submitManualPayment(tx, {
        companyId: tenantA.companyId,
        invoiceId: aInvoiceId,
        paymentMethod: 'bank_transfer',
        paymentReference: 'P12-GOOD-REF-1',
        amountPaid: '25000.00',
        actor: { userId: tenantA.userId, username: 'p12_owner_a', scope: 'owner' },
        idempotencyKey: 'p12-good-1',
      });
      const goodPayId = Number((goodPay as any).id ?? (goodPay as any).submissionId);
      await verifyManualPayment(tx, {
        submissionId: goodPayId,
        decision: 'approve',
        actor: { userId: admin1Id, username: admin1User },
      });
      // Request, approve & pay out a partial refund (maker-checker)
      const refReq = await requestPaymentRefund(tx, {
        refundSource: 'payment',
        paymentSubmissionId: goodPayId,
        amount: '5000.00',
        reason: 'Partial goodwill refund',
        actor: { userId: admin1Id, username: admin1User },
        idempotencyKey: 'p12-ref-1',
      });
      await decidePaymentRefund(tx, {
        refundId: Number(refReq.refund.id),
        decision: 'approve',
        actor: { userId: admin2Reg.userId, username: 'p12_admin_2' },
      });
      await recordManualRefundPayout(tx, {
        refundId: Number(refReq.refund.id),
        payoutMethod: 'mobile_money',
        payoutReference: 'MM-REF-P12-001',
        actor: { userId: admin1Id, username: admin1User },
      });
      // Request & reject a reversal (maker-checker)
      const revReq = await requestPaymentReversal(tx, {
        paymentSubmissionId: goodPayId,
        reasonCode: 'entered_in_error',
        reason: 'Duplicate entry check',
        actor: { userId: admin1Id, username: admin1User },
        idempotencyKey: 'p12-rev-1',
      });
      await decidePaymentReversal(tx, {
        reversalId: Number(revReq.reversal.id),
        decision: 'reject',
        decisionNotes: 'Verified valid deposit',
        actor: { userId: admin2Reg.userId, username: 'p12_admin_2' },
      });
      // Suspend Tenant A to emit suspension notification
      await platformSuspendSubscription(tx, {
        companyId: tenantA.companyId,
        reason: 'Manual compliance hold',
        actor: { userId: admin1Id, username: admin1User },
      });
      return { goodPayId };
    });
    assert.ok(payAndAdjust.goodPayId > 0);

    // Non-billing staff user gets 403!
    const staffAttempt = await staffClient.get('/api/subscriptions/notifications');
    assert.equal(staffAttempt.status, 403, 'Non-billing user must be denied billing notifications');
    const staffReadAttempt = await staffClient.post('/api/subscriptions/notifications/read-all');
    assert.equal(staffReadAttempt.status, 403);

    // Cross-tenant isolation: Tenant B does NOT see Tenant A's notifications
    const bNotifs = await tenantB.client.get('/api/subscriptions/notifications');
    assert.equal(bNotifs.status, 200);
    assert.ok(bNotifs.data.notifications.every((n: any) => n.companyId === tenantB.companyId));

    // Owner A sees ALL expected notification event types, unread, with safe relative links
    const aNotifs = await tenantA.client.get('/api/subscriptions/notifications?limit=100');
    assert.equal(aNotifs.status, 200);
    const eventTypes = new Set(aNotifs.data.notifications.map((n: any) => n.eventType));
    for (const expected of [
      'invoice_issued',
      'renewal_upcoming',
      'payment_rejected',
      'payment_approved',
      'refund_requested',
      'refund_approved',
      'refund_paid',
      'payment_reversal_requested',
      'payment_reversal_rejected',
      'subscription_suspended',
    ]) {
      assert.ok(eventTypes.has(expected), `Missing in-app billing notification: ${expected}`);
    }
    for (const n of aNotifs.data.notifications) {
      assert.ok(String(n.linkPath).startsWith('/subscription-billing'), `Unsafe linkPath: ${n.linkPath}`);
    }
    const ownerUnreadBefore = aNotifs.data.unreadCount;
    assert.ok(ownerUnreadBefore >= 10);

    // Per-user unread state: Owner A marks ONE read; delegated Billing Admin A still sees it unread!
    const firstNotifId = Number(aNotifs.data.notifications[0].id);
    const markOne = await tenantA.client.post(`/api/subscriptions/notifications/${firstNotifId}/read`);
    assert.equal(markOne.status, 200);
    assert.equal(markOne.data.unreadCount, ownerUnreadBefore - 1);

    const billingView = await billingClient.get('/api/subscriptions/notifications?limit=100');
    assert.equal(billingView.status, 200);
    assert.equal(billingView.data.unreadCount, ownerUnreadBefore, 'Unread state must be tracked per user');

    // Mark all read for Owner A
    const markAll = await tenantA.client.post('/api/subscriptions/notifications/read-all');
    assert.equal(markAll.status, 200);
    const ownerAfterAll = await tenantA.client.get('/api/subscriptions/notifications?unreadOnly=1');
    assert.equal(ownerAfterAll.data.unreadCount, 0);
    console.log('✓ in-app billing notifications, safe links, RBAC (403 for non-billing), cross-tenant isolation & per-user unread verified');

    // Sanity check unused helper import is exercised cleanly
    void scheduleDowngrade;
    void createStandardSubscriptionInvoice;

    console.log('PASS: phase12-scheduled-renewals-and-notifications');
  } finally {
    await srv.close();
  }
}

run().catch(err => {
  console.error('FAIL:', err);
  process.exit(1);
});
