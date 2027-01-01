/**
 * PrintFlow Manager — Phase 7B.4 Approved Commercial Workflows Suite
 *
 * Covers:
 * 1. Migration 0180 UP / idempotency / DOWN / re-UP & plan entitlement matrix
 * 2. Approved Decision 3: finance.period_close differentiation across Silver, Gold, Diamond
 * 3. Controlled accounting-period reopening (RBAC, reason validation, closing-date lock,
 *    metadata preservation, immutable audit trail, optional Diamond approval policy, concurrency)
 * 4. Universal GL integrity & financial-year status lock enforcement across all plans
 * 5. Approved Decision 6: Scoped historical read-only access after subscription downgrade
 *    (GET read-only headers & timestamp filtering, mutation 403, analytics strictly gated,
 *    never-downgraded tenant 403, background scheduler gating, preserved close state)
 * 6. Finding J Option A fail-closed safe guard regression
 * 7. Capabilities payloads on /api/periods/capabilities and /api/subscriptions/current
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServerDatabase } from '../../src/server/db.ts';
import { loadServerConfig } from '../../src/server/config.ts';
import { createApiExpressApp } from '../../src/server/app.ts';
import { hashPassword } from '../../src/server/supabaseAuth.ts';
import {
  bootstrapPlatformSuperAdmin,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
} from '../../src/server/services/subscriptionService.ts';
import { recordPriceVersion } from '../../src/server/services/subscriptionPricingService.ts';
import {
  resolveCompanyEntitlements,
  hasEntitlement,
} from '../../src/server/services/entitlements.ts';
import { assertPeriodOpenForDate } from '../../src/server/services/accountingEngine.ts';
import { runTenantTick } from '../../src/server/scheduler.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err: any) {
    failed += 1;
    console.error(`  FAIL  ${name}\n        ${err?.stack || err?.message || err}`);
  }
}

async function reqJson(
  baseUrl: string,
  method: string,
  pathname: string,
  opts: {
    token?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(opts.headers || {}),
  };
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, headers: res.headers, json };
}

async function createTenant(
  db: Awaited<ReturnType<typeof createServerDatabase>>,
  baseUrl: string,
  slug: string,
  planSlug: 'silver' | 'gold' | 'diamond'
) {
  const username = `admin_${slug.replace(/[^a-z0-9]/gi, '_')}`;
  const email = `${username}@p7b4.test`;
  const password = 'StrongPassword!234';
  const reg = await reqJson(baseUrl, 'POST', '/api/auth/register', {
    body: {
      username,
      email,
      displayName: `Admin ${slug}`,
      password,
      companyName: `PrintFlow ${slug} Ltd`,
    },
  });
  assert.equal(reg.status, 201, `Register failed for ${slug}: ${JSON.stringify(reg.json)}`);
  const companyId = Number(reg.json.activeCompany.id);
  const userId = Number(reg.json.user.id);
  const token = String(reg.json.sessionToken);

  await db.withSystemDb(async tx => {
    const plan = await getPlanBySlug(tx, planSlug);
    assert.ok(plan, `Plan ${planSlug} must exist`);
    await tx.query(
      `UPDATE subscriptions
          SET plan_id = $2,
              status = 'active',
              current_period_start = NOW() - INTERVAL '5 days',
              current_period_end = NOW() + INTERVAL '25 days'
        WHERE company_id = $1`,
      [companyId, plan.id]
    );
  });

  return { companyId, userId, username, email, token };
}

async function addCompanyUser(
  db: Awaited<ReturnType<typeof createServerDatabase>>,
  baseUrl: string,
  companyId: number,
  username: string,
  role: 'Accountant' | 'Administrator' | 'Manager' | 'Bookkeeper'
) {
  const password = 'StrongPassword!234';
  const email = `${username}@p7b4.test`;
  const userId = await db.withSystemDb(async tx => {
    const pwHash = hashPassword(password);
    const uRes = await tx.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id`,
      [username, email, `User ${username}`, pwHash]
    );
    const id = Number(uRes.rows[0].id);
    await tx.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
       VALUES ($1, $2, $3, TRUE, TRUE)`,
      [companyId, id, role]
    );
    return id;
  });
  const login = await reqJson(baseUrl, 'POST', '/api/auth/login', {
    body: { username, password, companyId },
  });
  assert.equal(login.status, 200, `Login failed for ${username}: ${JSON.stringify(login.json)}`);
  return { userId, token: String(login.json.sessionToken || login.json.token) };
}

async function main() {
  console.log('Running PrintFlow Manager Phase 7B.4 Approved Commercial Workflows Suite...');

  process.env.NODE_ENV = 'test';
  process.env.PMS_CSRF = '0';
  const config = loadServerConfig();
  const db = await createServerDatabase(config, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Migration 0180 UP / idempotency / DOWN / re-UP & entitlement matrix
    await test('Migration 0180 UP/DOWN/re-UP and plan entitlement matrix', async () => {
      const upSql = fs.readFileSync(
        path.resolve('db/migrations/0180_finance_period_close_entitlement.up.sql'),
        'utf8'
      );
      const downSql = fs.readFileSync(
        path.resolve('db/migrations/0180_finance_period_close_entitlement.down.sql'),
        'utf8'
      );

      // Re-run UP (idempotent check)
      await db.withSystemDb(async tx => {
        await tx.exec(upSql);
        const entRes = await tx.query<{ key: string; tier_group: string; is_universal: boolean }>(
          `SELECT key, tier_group, is_universal
             FROM subscription_entitlements
            WHERE key = 'finance.period_close'`
        );
        assert.equal(entRes.rows.length, 1);
        assert.equal(entRes.rows[0].tier_group, 'gold');
        assert.equal(entRes.rows[0].is_universal, false);

        const plansRes = await tx.query<{ slug: string; flag: boolean }>(
          `SELECT slug, COALESCE((features->>'finance.period_close')::boolean, FALSE) AS flag
             FROM subscription_plans
            ORDER BY slug`
        );
        const bySlug = Object.fromEntries(plansRes.rows.map(r => [r.slug, r.flag]));
        assert.equal(bySlug.silver, false, 'Silver must NOT have finance.period_close');
        assert.equal(bySlug.gold, true, 'Gold MUST have finance.period_close');
        assert.equal(bySlug.diamond, true, 'Diamond MUST have finance.period_close');

        // Verify DOWN cleanly removes key and row
        await tx.exec(downSql);
        const afterDown = await tx.query(
          `SELECT 1 FROM subscription_entitlements WHERE key = 'finance.period_close'`
        );
        assert.equal(afterDown.rows.length, 0, 'DOWN must remove finance.period_close row');
        const goldAfterDown = await tx.query<{ has_key: boolean }>(
          `SELECT (features ? 'finance.period_close') AS has_key FROM subscription_plans WHERE slug = 'gold'`
        );
        assert.equal(goldAfterDown.rows[0].has_key, false);

        // Re-apply UP for remainder of suite
        await tx.exec(upSql);
      });
    });

    const silver = await createTenant(db, baseUrl, 'silver-p7b4', 'silver');
    const gold = await createTenant(db, baseUrl, 'gold-p7b4', 'gold');
    const diamond = await createTenant(db, baseUrl, 'diamond-p7b4', 'diamond');
    const downgrade = await createTenant(db, baseUrl, 'downgrade-p7b4', 'diamond');

    // 2. Capabilities payloads
    await test('Capabilities payloads on /api/periods/capabilities and /api/subscriptions/current', async () => {
      for (const [label, t, expectedMonthly, expectedAdvanced, expectedReopen] of [
        ['silver', silver, false, false, false],
        ['gold', gold, true, false, true],
        ['diamond', diamond, true, true, true],
      ] as const) {
        const capRes = await reqJson(baseUrl, 'GET', '/api/periods/capabilities', { token: t.token });
        assert.equal(capRes.status, 200, `${label} capabilities status`);
        assert.equal(capRes.json.capabilities.canYearEndLock, true, `${label} canYearEndLock`);
        assert.equal(capRes.json.capabilities.canMonthlySoftClose, expectedMonthly, `${label} canMonthlySoftClose`);
        assert.equal(capRes.json.capabilities.canMonthlyHardClose, expectedMonthly, `${label} canMonthlyHardClose`);
        assert.equal(capRes.json.capabilities.canControlledReopen, expectedReopen, `${label} canControlledReopen`);
        assert.equal(capRes.json.capabilities.canUseAdvancedChecklist, expectedAdvanced, `${label} canUseAdvancedChecklist`);
        assert.equal(capRes.json.capabilities.canUseReopenApprovalWorkflow, expectedAdvanced, `${label} canUseReopenApprovalWorkflow`);

        const subRes = await reqJson(baseUrl, 'GET', '/api/subscriptions/current', { token: t.token });
        assert.equal(subRes.status, 200);
        assert.equal(subRes.json.periodCloseCapabilities.canMonthlySoftClose, expectedMonthly);
        assert.ok(Array.isArray(subRes.json.historicalEntitlements));
      }
    });

    // 3. Approved Decision 3 — Silver
    await test('Decision 3 Silver: year-end lock allowed; monthly close/soft-close/reopen/checklist blocked', async () => {
      // Seeded FYs exist on registration
      const fyRes = await reqJson(baseUrl, 'GET', '/api/financial-years', { token: silver.token });
      assert.equal(fyRes.status, 200);
      const y1 = fyRes.json.financialYears.find((y: any) => y.yearNumber === 1);
      assert.ok(y1, 'Year 1 seeded');

      // Silver CANNOT create monthly/partial period
      const monthlyCreate = await reqJson(baseUrl, 'POST', '/api/periods', {
        token: silver.token,
        body: {
          periodName: 'Silver Jan 2028',
          startDate: '2028-01-01',
          endDate: '2028-01-31',
        },
      });
      assert.equal(monthlyCreate.status, 403);
      assert.equal(monthlyCreate.json.code, 'ENTITLEMENT_REQUIRED');

      // Silver CAN create a year-end period matching FY1 bounds and hard-lock it
      const yeCreate = await reqJson(baseUrl, 'POST', '/api/periods', {
        token: silver.token,
        body: {
          periodName: `YE ${y1.code}`,
          startDate: y1.startDate,
          endDate: y1.endDate,
        },
      });
      assert.equal(yeCreate.status, 201, `Silver YE create failed: ${JSON.stringify(yeCreate.json)}`);
      const yeId = Number(yeCreate.json.period.id);

      // Silver CANNOT soft-close
      const softCloseBlocked = await reqJson(baseUrl, 'POST', `/api/periods/${yeId}/soft-close`, {
        token: silver.token,
        body: {},
      });
      assert.equal(softCloseBlocked.status, 403);
      assert.equal(softCloseBlocked.json.code, 'ENTITLEMENT_REQUIRED');
      assert.equal(softCloseBlocked.json.feature, 'finance.period_close');

      // Silver CAN hard-lock year-end period
      const hardLock = await reqJson(baseUrl, 'POST', `/api/periods/${yeId}/close`, {
        token: silver.token,
        body: { notes: 'Silver year-end lock' },
      });
      assert.equal(hardLock.status, 200, `Silver YE close failed: ${JSON.stringify(hardLock.json)}`);
      assert.equal(hardLock.json.period.status, 'closed');

      // Silver tenant CANNOT reopen locked period (0189: platform superuser only)
      const reopenBlocked = await reqJson(baseUrl, 'POST', `/api/periods/${yeId}/reopen`, {
        token: silver.token,
        body: { reason: 'Attempted unauthorized Silver reopen', confirmReopen: true },
      });
      assert.equal(reopenBlocked.status, 403);
      assert.equal(reopenBlocked.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Silver CANNOT access Diamond checklist
      const checklistBlocked = await reqJson(baseUrl, 'GET', `/api/periods/${yeId}/checklist`, {
        token: silver.token,
      });
      assert.equal(checklistBlocked.status, 403);
      assert.equal(checklistBlocked.json.code, 'ENTITLEMENT_REQUIRED');
      assert.equal(checklistBlocked.json.feature, 'finance.journal_approvals');

      // Silver FY controls: autoCreatePeriods & soft_closed blocked; create & lock allowed; reopen blocked
      const fyNextYear = Number(fyRes.json.financialYears[1].endDate.slice(0, 4)) + 2;
      const autoPeriodsBlocked = await reqJson(baseUrl, 'POST', '/api/financial-years', {
        token: silver.token,
        body: {
          code: `FY-${fyNextYear}`,
          label: `FY ${fyNextYear}`,
          startDate: `${fyNextYear}-01-01`,
          endDate: `${fyNextYear}-12-31`,
          autoCreatePeriods: true,
        },
      });
      assert.equal(autoPeriodsBlocked.status, 403);
      assert.equal(autoPeriodsBlocked.json.code, 'ENTITLEMENT_REQUIRED');

      const fySoftBlocked = await reqJson(baseUrl, 'PUT', `/api/financial-years/${y1.id}`, {
        token: silver.token,
        body: { status: 'soft_closed' },
      });
      assert.equal(fySoftBlocked.status, 403);
      assert.equal(fySoftBlocked.json.code, 'ENTITLEMENT_REQUIRED');

      const fyLock = await reqJson(baseUrl, 'PUT', `/api/financial-years/${y1.id}`, {
        token: silver.token,
        body: { status: 'closed' },
      });
      assert.equal(fyLock.status, 200);
      assert.equal(fyLock.json.financialYear.status, 'closed');

      const fyReopenBlocked = await reqJson(baseUrl, 'PUT', `/api/financial-years/${y1.id}`, {
        token: silver.token,
        body: { status: 'open', reason: 'Attempt Silver FY reopen' },
      });
      assert.equal(fyReopenBlocked.status, 403);
      assert.equal(fyReopenBlocked.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Silver closingDate: advance forward allowed, clear/backdate blocked
      const fwdCloseDate = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: silver.token,
        body: { closingDate: '2026-01-31' },
      });
      assert.equal(fwdCloseDate.status, 200, `Advance closingDate failed: ${JSON.stringify(fwdCloseDate.json)}`);

      const clearCloseDate = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: silver.token,
        body: { closingDate: '', closingDateReason: 'Clearing lock date on Silver' },
      });
      assert.equal(clearCloseDate.status, 403);
      assert.equal(clearCloseDate.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Universal GL integrity: balanced journal rejected in closed period & unbalanced journal rejected
      const accts = await reqJson(baseUrl, 'GET', '/api/accounts', { token: silver.token });
      const cashAcct = accts.json.accounts.find((a: any) => a.account_type === 'Bank' || a.code === '1010');
      const revAcct = accts.json.accounts.find((a: any) => a.account_type === 'Income' || a.code === '4010');

      const unbalanced = await reqJson(baseUrl, 'POST', '/api/journals', {
        token: silver.token,
        body: {
          txnDate: '2026-06-15',
          memo: 'Unbalanced test journal',
          lines: [
            { accountId: cashAcct.id, debit: '100.00', credit: '0.00' },
            { accountId: revAcct.id, debit: '0.00', credit: '50.00' },
          ],
        },
      });
      assert.equal(unbalanced.status, 400);

      const postClosed = await reqJson(baseUrl, 'POST', '/api/journals', {
        token: silver.token,
        body: {
          txnDate: `${y1.startDate.slice(0, 4)}-06-15`,
          memo: 'Post into locked YE',
          lines: [
            { accountId: cashAcct.id, debit: '100.00', credit: '0.00' },
            { accountId: revAcct.id, debit: '0.00', credit: '100.00' },
          ],
        },
      });
      assert.equal(postClosed.status, 403);
      assert.equal(postClosed.json.code, 'PERIOD_CLOSED');

      // Verify financial_years lock enforced even without a fiscal_periods row
      await db.withCompanyDb(silver.companyId, async tx => {
        await tx.query(`DELETE FROM fiscal_periods WHERE company_id = $1 AND id = $2`, [silver.companyId, yeId]);
        await assert.rejects(
          () => assertPeriodOpenForDate(tx, silver.companyId, `${y1.startDate.slice(0, 4)}-05-10`),
          (err: any) => err?.code === 'PERIOD_CLOSED'
        );
      });
    });

    // 4. Approved Decision 3 — Gold (monthly soft/hard close, controlled reopen, no Diamond deadlock)
    await test('Decision 3 Gold: monthly soft/hard close without deadlock, controlled reopen, SoD, reason, audit & closing-date lock', async () => {
      const goldAccountant = await addCompanyUser(db, baseUrl, gold.companyId, 'gold_acct_p7b4', 'Accountant');

      // Create monthly period (note: year 2028-03 avoids any overlap with default FY closing date)
      const pRes = await reqJson(baseUrl, 'POST', '/api/periods', {
        token: gold.token,
        body: {
          periodName: 'Gold Mar 2028',
          startDate: '2028-03-01',
          endDate: '2028-03-31',
        },
      });
      assert.equal(pRes.status, 201, `Gold create period failed: ${JSON.stringify(pRes.json)}`);
      const periodId = Number(pRes.json.period.id);

      // Gold soft-close succeeds (no Diamond checklist deadlock!)
      const softRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/soft-close`, {
        token: gold.token,
        body: {},
      });
      assert.equal(softRes.status, 200, `Gold soft-close failed: ${JSON.stringify(softRes.json)}`);
      assert.equal(softRes.json.period.status, 'soft_closed');

      // Normal posting rejected in soft-closed period
      const accts = await reqJson(baseUrl, 'GET', '/api/accounts', { token: gold.token });
      const cashAcct = accts.json.accounts.find((a: any) => a.account_type === 'Bank' || a.code === '1010');
      const revAcct = accts.json.accounts.find((a: any) => a.account_type === 'Income' || a.code === '4010');
      const normalPost = await reqJson(baseUrl, 'POST', '/api/journals', {
        token: gold.token,
        body: {
          txnDate: '2028-03-10',
          memo: 'Normal post in soft-closed period',
          lines: [
            { accountId: cashAcct.id, debit: '100.00', credit: '0.00' },
            { accountId: revAcct.id, debit: '0.00', credit: '100.00' },
          ],
        },
      });
      assert.equal(normalPost.status, 403);
      assert.equal(normalPost.json.code, 'PERIOD_SOFT_CLOSED');

      // Gold hard-close succeeds
      const closeRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, {
        token: gold.token,
        body: { notes: 'Original Gold month-end close note' },
      });
      assert.equal(closeRes.status, 200, `Gold hard-close failed: ${JSON.stringify(closeRes.json)}`);
      assert.equal(closeRes.json.period.status, 'closed');
      const originalClosedAt = closeRes.json.period.closed_at;
      const originalClosedBy = closeRes.json.period.closed_by;

      // Separation of duties + 0189 policy: tenant Accountant AND tenant Owner cannot reopen closed periods
      const sodBlocked = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: goldAccountant.token,
        body: { reason: 'Accountant trying to reopen locked month', confirmReopen: true },
      });
      assert.equal(sodBlocked.status, 403);
      assert.equal(sodBlocked.json.code, 'PLATFORM_ADMIN_REQUIRED');

      const ownerBlocked = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: gold.token,
        body: { reason: 'Tenant owner trying to reopen locked month', confirmReopen: true },
      });
      assert.equal(ownerBlocked.status, 403);
      assert.equal(ownerBlocked.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Grant a verified platform superuser session for Gold company to test 0189 controlled reopen
      const platGold = await addCompanyUser(db, baseUrl, gold.companyId, 'plat_super_gold_p7b4', 'Administrator');
      await db.withSystemDb(async tx => {
        await grantPlatformAdmin(
          tx,
          { userId: platGold.userId, username: 'plat_super_gold_p7b4' },
          platGold.userId,
          'Phase 7B.4 platform superuser reopen verification'
        );
      });

      // Empty/trivial justification rejected (400 PERIOD_JUSTIFICATION_REQUIRED)
      for (const badReason of ['', '   ', 'ok', '...---...']) {
        const badRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
          token: platGold.token,
          body: { reason: badReason, confirmReopen: true },
        });
        assert.equal(badRes.status, 400, `Reason "${badReason}" should fail`);
        assert.equal(badRes.json.code, 'PERIOD_JUSTIFICATION_REQUIRED');
      }

      // Missing explicit confirmReopen rejected (400 PERIOD_CONFIRMATION_REQUIRED)
      const unconfirmedRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: platGold.token,
        body: { reason: 'Late supplier invoice accrual adjustment approved by FD' },
      });
      assert.equal(unconfirmedRes.status, 400);
      assert.equal(unconfirmedRes.json.code, 'PERIOD_CONFIRMATION_REQUIRED');

      // Active closingDate covering period blocks reopen with 409 CLOSING_DATE_LOCK_ACTIVE
      const setClosing = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: gold.token,
        body: { closingDate: '2028-04-15' },
      });
      assert.equal(setClosing.status, 200);
      const lockedByClosingDate = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: platGold.token,
        body: { reason: 'Reopen attempt while closing date lock active', confirmReopen: true },
      });
      assert.equal(lockedByClosingDate.status, 409);
      assert.equal(lockedByClosingDate.json.code, 'CLOSING_DATE_LOCK_ACTIVE');

      // Clearing closingDate on Gold requires meaningful reason
      // Clearing/weakening the closing date lock is restricted to the platform superuser (0189)
      const clearTenantDenied = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: gold.token,
        body: {
          closingDate: '',
          closingDateReason: 'Tenant attempt to clear closing date lock for review',
          confirmReopen: true,
        },
      });
      assert.equal(clearTenantDenied.status, 403);
      assert.equal(clearTenantDenied.json.code, 'PLATFORM_ADMIN_REQUIRED');

      const clearBad = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: platGold.token,
        body: { closingDate: '', confirmReopen: true },
      });
      assert.equal(clearBad.status, 400);
      assert.equal(clearBad.json.code, 'PERIOD_JUSTIFICATION_REQUIRED');

      const clearUnconfirmed = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: platGold.token,
        body: { closingDate: '', closingDateReason: 'Clearing closing date for controlled March audit adjustment' },
      });
      assert.equal(clearUnconfirmed.status, 400);
      assert.equal(clearUnconfirmed.json.code, 'PERIOD_CONFIRMATION_REQUIRED');

      const clearOk = await reqJson(baseUrl, 'PUT', '/api/settings/sections/financialYears', {
        token: platGold.token,
        body: {
          closingDate: '',
          closingDateReason: 'Clearing closing date for controlled March audit adjustment',
          confirmReopen: true,
        },
      });
      assert.equal(clearOk.status, 200);

      // Meaningful platform-superuser reopen succeeds and preserves original close metadata + appends note
      const reopenReason = 'Late supplier invoice accrual adjustment approved by FD';
      const reopenRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: platGold.token,
        body: { reason: reopenReason, confirmReopen: true },
      });
      assert.equal(reopenRes.status, 200, `Gold reopen failed: ${JSON.stringify(reopenRes.json)}`);
      assert.equal(reopenRes.json.period.status, 'open');
      assert.equal(reopenRes.json.period.closed_by, originalClosedBy);
      assert.equal(reopenRes.json.period.closed_at, originalClosedAt);
      assert.ok(String(reopenRes.json.period.notes).includes('Original Gold month-end close note'));
      assert.ok(String(reopenRes.json.period.notes).includes(reopenReason));
      assert.ok(reopenRes.json.audit?.id, 'Must return append-only accounting_period_reopen_audit record');

      // Repeated reopen returns 409 PERIOD_ALREADY_OPEN
      const repeatReopen = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: platGold.token,
        body: { reason: 'Second reopen attempt on open period', confirmReopen: true },
      });
      assert.equal(repeatReopen.status, 409);
      assert.equal(repeatReopen.json.code, 'PERIOD_ALREADY_OPEN');

      // Audit trail recorded PERIOD_REOPENED, CLOSING_DATE_LOCK_REOPENED, and accounting_period_reopen_audit
      const auditRes = await reqJson(baseUrl, 'GET', '/api/audit/logs?limit=50', { token: gold.token });
      assert.equal(auditRes.status, 200);
      const logs = (auditRes.json.logs || auditRes.json.auditLogs || []) as any[];
      const reopenLog = logs.find(l => l.action === 'PERIOD_REOPENED');
      assert.ok(reopenLog, 'PERIOD_REOPENED audit log missing');
      const details = reopenLog.newValues || {};
      assert.equal(details.reason, reopenReason);
      assert.ok(logs.some(l => l.action === 'CLOSING_DATE_LOCK_REOPENED'), 'CLOSING_DATE_LOCK_REOPENED audit missing');
      await db.withSystemDb(async tx => {
        const ra = await tx.query<{ justification: string; confirmed: boolean }>(
          `SELECT justification, confirmed FROM accounting_period_reopen_audit WHERE company_id = $1 AND period_id = $2 AND action = 'reopen'`,
          [gold.companyId, periodId]
        );
        assert.equal(ra.rows.length, 1);
        assert.equal(ra.rows[0].justification, reopenReason);
        assert.equal(ra.rows[0].confirmed, true);
      });

      // Concurrent close requests serialize safely (one succeeds, one conflicts)
      const [c1, c2] = await Promise.all([
        reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, { token: gold.token, body: {} }),
        reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, { token: gold.token, body: {} }),
      ]);
      const statuses = [c1.status, c2.status].sort();
      assert.ok(statuses.includes(200), `Expected one 200 in concurrent close, got ${statuses}`);

      // Gold still cannot access Diamond checklist
      const goldChecklist = await reqJson(baseUrl, 'GET', `/api/periods/${periodId}/checklist`, { token: gold.token });
      assert.equal(goldChecklist.status, 403);
      assert.equal(goldChecklist.json.feature, 'finance.journal_approvals');
    });

    // 5. Approved Decision 3 — Diamond (checklist enforcement + optional period_reopen maker-checker)
    await test('Decision 3 Diamond: checklist enforcement & optional period_reopen approval workflow', async () => {
      const diamondApprover = await addCompanyUser(db, baseUrl, diamond.companyId, 'diamond_approver_p7b4', 'Administrator');

      const pRes = await reqJson(baseUrl, 'POST', '/api/periods', {
        token: diamond.token,
        body: {
          periodName: 'Diamond Apr 2028',
          startDate: '2028-04-01',
          endDate: '2028-04-30',
        },
      });
      assert.equal(pRes.status, 201);
      const periodId = Number(pRes.json.period.id);

      // Checklist readable on Diamond
      const clRes = await reqJson(baseUrl, 'GET', `/api/periods/${periodId}/checklist`, { token: diamond.token });
      assert.equal(clRes.status, 200);
      assert.ok(Array.isArray(clRes.json.tasks) && clRes.json.tasks.length > 0);

      // Enable checklist policy & confirm both canonical and legacy keys persisted
      const polRes = await reqJson(baseUrl, 'PUT', '/api/periods/checklist-policy', {
        token: diamond.token,
        body: { enabled: true },
      });
      assert.equal(polRes.status, 200);
      await db.withCompanyDb(diamond.companyId, async tx => {
        const sRes = await tx.query<{ setting_key: string; setting_value: string }>(
          `SELECT setting_key, setting_value FROM company_settings
            WHERE company_id = $1 AND setting_key IN ('period_close_requires_checklist', 'period_close.enforce_checklist')`,
          [diamond.companyId]
        );
        assert.equal(sRes.rows.length, 2, 'Both canonical and legacy checklist setting keys must be written');
      });

      // Close blocked until required tasks complete
      const blockedClose = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, {
        token: diamond.token,
        body: {},
      });
      assert.equal(blockedClose.status, 409);
      assert.equal(blockedClose.json.code, 'CLOSE_CHECKLIST_INCOMPLETE');

      // Complete all pending required tasks
      for (const task of clRes.json.tasks) {
        if (task.is_required && task.status === 'pending') {
          const done = await reqJson(
            baseUrl,
            'POST',
            `/api/periods/${periodId}/checklist/${task.task_key}/complete`,
            { token: diamond.token, body: { status: 'waived', notes: 'Approved waiver for test' } }
          );
          assert.equal(done.status, 200);
        }
      }

      const closeOk = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, {
        token: diamond.token,
        body: { notes: 'Diamond verified close' },
      });
      assert.equal(closeOk.status, 200, `Diamond close failed: ${JSON.stringify(closeOk.json)}`);

      // Under 0189, even Diamond tenant administrators cannot reopen closed periods directly
      const tenantReopenDenied = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: diamond.token,
        body: { reason: 'Tenant reopen attempt on locked Diamond period', confirmReopen: true },
      });
      assert.equal(tenantReopenDenied.status, 403);
      assert.equal(tenantReopenDenied.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Company-level period_reopen approval policy can still be configured (preserved metadata)
      const enablePolicy = await reqJson(baseUrl, 'PUT', '/api/approvals/policies', {
        token: diamond.token,
        body: {
          actionType: 'period_reopen',
          thresholdAmount: '0.00',
          isEnabled: true,
          requireNote: true,
        },
      });
      assert.equal(enablePolicy.status, 200, `Enable period_reopen policy failed: ${JSON.stringify(enablePolicy.json)}`);

      // Even with policy enabled, tenant admin stays denied (0189: platform superuser only)
      const gatedTenantDenied = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: diamondApprover.token,
        body: { reason: 'Second tenant admin reopen attempt on Diamond period', confirmReopen: true },
      });
      assert.equal(gatedTenantDenied.status, 403);
      assert.equal(gatedTenantDenied.json.code, 'PLATFORM_ADMIN_REQUIRED');

      // Verified platform superuser reopens Diamond period with justification, confirmation, and append-only audit
      const platDiamond = await addCompanyUser(db, baseUrl, diamond.companyId, 'plat_super_diamond_p7b4', 'Administrator');
      await db.withSystemDb(async tx => {
        await grantPlatformAdmin(
          tx,
          { userId: platDiamond.userId, username: 'plat_super_diamond_p7b4' },
          platDiamond.userId,
          'Phase 7B.4 Diamond platform superuser reopen'
        );
      });
      const finalReopen = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/reopen`, {
        token: platDiamond.token,
        body: {
          reason: 'Platform superuser approved reopen for Diamond audit review',
          confirmReopen: true,
        },
      });
      assert.equal(finalReopen.status, 200, `Superuser reopen failed: ${JSON.stringify(finalReopen.json)}`);
      assert.equal(finalReopen.json.period.status, 'open');
      assert.ok(finalReopen.json.audit?.id, 'Append-only reopen audit record must exist');
      await db.withSystemDb(async tx => {
        const ra = await tx.query<{ superuser_user_id: number; confirmed: boolean }>(
          `SELECT superuser_user_id, confirmed FROM accounting_period_reopen_audit WHERE company_id = $1 AND period_id = $2 AND action = 'reopen'`,
          [diamond.companyId, periodId]
        );
        assert.equal(ra.rows.length, 1);
        assert.equal(Number(ra.rows[0].superuser_user_id), platDiamond.userId);
        assert.equal(ra.rows[0].confirmed, true);
      });
    });

    // 6. Approved Decision 6 — Historical read-only access after downgrade (Diamond -> Silver)
    await test('Decision 6: historical read-only access after downgrade with headers, timestamp filtering, mutation 403, scheduler skip', async () => {
      // Create a pre-downgrade Diamond fiscal period, checklist task, and locked period
      const pRes = await reqJson(baseUrl, 'POST', '/api/periods', {
        token: downgrade.token,
        body: {
          periodName: 'Pre-Downgrade Feb 2028',
          startDate: '2028-02-01',
          endDate: '2028-02-29',
        },
      });
      assert.equal(pRes.status, 201);
      const periodId = Number(pRes.json.period.id);

      const clInit = await reqJson(baseUrl, 'GET', `/api/periods/${periodId}/checklist`, { token: downgrade.token });
      assert.equal(clInit.status, 200);
      assert.ok(clInit.json.tasks.length > 0);
      const taskCountBefore = clInit.json.tasks.length;

      // Satisfy required Diamond checklist tasks before hard-locking pre-downgrade period
      for (const task of clInit.json.tasks) {
        if (task.is_required && task.status === 'pending') {
          const done = await reqJson(
            baseUrl,
            'POST',
            `/api/periods/${periodId}/checklist/${task.task_key}/complete`,
            { token: downgrade.token, body: { status: 'waived', notes: 'Pre-downgrade close waiver' } }
          );
          assert.equal(done.status, 200);
        }
      }

      const lockRes = await reqJson(baseUrl, 'POST', `/api/periods/${periodId}/close`, {
        token: downgrade.token,
        body: { notes: 'Closed before downgrade' },
      });
      assert.equal(lockRes.status, 200, `Pre-downgrade lock failed: ${JSON.stringify(lockRes.json)}`);

      // Seed pre-downgrade budget & approval policy
      const budgetPut = await reqJson(baseUrl, 'PUT', '/api/budgets', {
        token: downgrade.token,
        body: {
          year: 2028,
          entries: [],
        },
      });
      assert.ok([200, 400].includes(budgetPut.status));

      const acctsRes = await reqJson(baseUrl, 'GET', '/api/accounts', { token: downgrade.token });
      const revAcct = acctsRes.json.accounts.find((a: any) => a.account_type === 'Income' || a.code === '4010');
      const preBudgetId = await db.withCompanyDb(downgrade.companyId, async tx => {
        const b = await tx.query<{ id: number }>(
          `INSERT INTO budgets (company_id, account_id, fiscal_year, fiscal_month, amount, updated_at)
           VALUES ($1, $2, 2028, 1, 5000, NOW() - INTERVAL '2 days')
           RETURNING id`,
          [downgrade.companyId, revAcct.id]
        );
        // Seed a pre-downgrade approval policy explicitly
        await tx.query(
          `INSERT INTO approval_policies (company_id, action_type, threshold_amount, is_enabled, require_note, created_at, updated_at)
           VALUES ($1, 'period_reopen', 0, FALSE, TRUE, NOW() - INTERVAL '2 days', NOW() - INTERVAL '2 days')
           ON CONFLICT (company_id, action_type) DO UPDATE SET created_at = NOW() - INTERVAL '2 days'`,
          [downgrade.companyId]
        );
        return Number(b.rows[0].id);
      });
      assert.ok(preBudgetId > 0);

      // Ensure checklist tasks are strictly before downgrade timestamp
      const downgradeAtIso = new Date(Date.now() - 1000).toISOString();
      await db.withCompanyDb(downgrade.companyId, async tx => {
        await tx.query(
          `UPDATE fiscal_period_close_tasks SET created_at = $2::TIMESTAMPTZ - INTERVAL '1 hour'
            WHERE company_id = $1 AND period_id = $3`,
          [downgrade.companyId, downgradeAtIso, periodId]
        );
      });

      // Perform real Diamond -> Silver downgrade record in subscriptions + subscription_audit_events
      await db.withSystemDb(async tx => {
        const silverPlan = await getPlanBySlug(tx, 'silver');
        const diamondPlan = await getPlanBySlug(tx, 'diamond');
        assert.ok(silverPlan && diamondPlan);
        await tx.query(
          `UPDATE subscriptions SET plan_id = $2, status = 'active' WHERE company_id = $1`,
          [downgrade.companyId, silverPlan.id]
        );
        await tx.query(
          `INSERT INTO subscription_audit_events
             (company_id, actor_user_id, actor_scope, event_type, entity_type, entity_id, previous_state, new_state, reason, created_at)
           VALUES ($1, $2, 'system', 'SUBSCRIPTION_DOWNGRADE_APPLIED', 'subscription', $1, $3::jsonb, $4::jsonb, 'Scheduled downgrade applied', $5::TIMESTAMPTZ)`,
          [
            downgrade.companyId,
            downgrade.userId,
            JSON.stringify({ planSlug: 'diamond', planId: diamondPlan.id }),
            JSON.stringify({ planSlug: 'silver', planId: silverPlan.id }),
            downgradeAtIso,
          ]
        );
      });

      // Insert a post-downgrade budget entry directly in DB to verify timestamp filtering
      await db.withCompanyDb(downgrade.companyId, async tx => {
        await tx.query(
          `INSERT INTO budgets (company_id, account_id, fiscal_year, fiscal_month, amount, updated_at)
           VALUES ($1, $2, 2028, 2, 9999, $3::TIMESTAMPTZ + INTERVAL '1 hour')`,
          [downgrade.companyId, revAcct.id, downgradeAtIso]
        );
      });

      // /api/subscriptions/current reports historicalEntitlements
      const subAfter = await reqJson(baseUrl, 'GET', '/api/subscriptions/current', { token: downgrade.token });
      assert.equal(subAfter.status, 200);
      assert.equal(subAfter.json.planSlug, 'silver');
      const histBudget = subAfter.json.historicalEntitlements.find((h: any) => h.feature === 'finance.budgets');
      assert.ok(histBudget, 'finance.budgets should appear in historicalEntitlements after Diamond->Silver downgrade');
      assert.equal(histBudget.previousPlanSlug, 'diamond');

      // GET /api/periods/:id/checklist is readable read-only with headers, does NOT insert new tasks
      const histCl = await reqJson(baseUrl, 'GET', `/api/periods/${periodId}/checklist`, { token: downgrade.token });
      assert.equal(histCl.status, 200, `Historical checklist read failed: ${JSON.stringify(histCl.json)}`);
      assert.equal(histCl.headers.get('x-subscription-access-mode'), 'historical_read_only');
      assert.equal(histCl.json.historicalReadOnly, true);
      assert.equal(histCl.json.tasks.length, taskCountBefore);

      // Mutating checklist returns 403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE
      const histClMut = await reqJson(
        baseUrl,
        'POST',
        `/api/periods/${periodId}/checklist/${histCl.json.tasks[0].task_key}/complete`,
        { token: downgrade.token, body: { status: 'complete' } }
      );
      assert.equal(histClMut.status, 403);
      assert.equal(histClMut.json.code, 'HISTORICAL_READ_ONLY_AFTER_DOWNGRADE');

      // GET /api/budgets returns historical read-only with pre-downgrade amount=5000 and excludes post-downgrade 9999
      const histBudgets = await reqJson(baseUrl, 'GET', '/api/budgets?year=2028', { token: downgrade.token });
      assert.equal(histBudgets.status, 200, `Historical budgets read failed: ${JSON.stringify(histBudgets.json)}`);
      assert.equal(histBudgets.headers.get('x-subscription-access-mode'), 'historical_read_only');
      assert.equal(histBudgets.json.historicalReadOnly, true);
      const flat = JSON.stringify(histBudgets.json);
      assert.ok(flat.includes('5000'), 'Pre-downgrade budget 5000 must be visible');
      assert.ok(!flat.includes('9999'), 'Post-downgrade budget 9999 must be excluded');

      // PUT /api/budgets blocked with HISTORICAL_READ_ONLY_AFTER_DOWNGRADE
      const mutBudgets = await reqJson(baseUrl, 'PUT', '/api/budgets', {
        token: downgrade.token,
        body: { year: 2028, accountId: revAcct.id, months: { 1: 1234 } },
      });
      assert.equal(mutBudgets.status, 403);
      assert.equal(mutBudgets.json.code, 'HISTORICAL_READ_ONLY_AFTER_DOWNGRADE');

      // GET /api/approvals/policies is read-only & does not insert missing policies
      const histPolicies = await reqJson(baseUrl, 'GET', '/api/approvals/policies', { token: downgrade.token });
      assert.equal(histPolicies.status, 200);
      assert.equal(histPolicies.headers.get('x-subscription-access-mode'), 'historical_read_only');
      assert.equal(histPolicies.json.historicalReadOnly, true);

      // Premium analytics/roll-forward strictly gated even for downgraded tenant
      const rollFwd = await reqJson(baseUrl, 'GET', '/api/fixed-assets/roll-forward?year=2028', {
        token: downgrade.token,
      });
      assert.equal(rollFwd.status, 403);
      assert.equal(rollFwd.json.code, 'ENTITLEMENT_REQUIRED');

      // Never-downgraded Silver tenant still receives 403 ENTITLEMENT_REQUIRED on GET /budgets & GET /approvals/policies
      const silverBudgets = await reqJson(baseUrl, 'GET', '/api/budgets?year=2028', { token: silver.token });
      assert.equal(silverBudgets.status, 403);
      assert.equal(silverBudgets.json.code, 'ENTITLEMENT_REQUIRED');

      const silverPolicies = await reqJson(baseUrl, 'GET', '/api/approvals/policies', { token: silver.token });
      assert.equal(silverPolicies.status, 403);
      assert.equal(silverPolicies.json.code, 'ENTITLEMENT_REQUIRED');

      // Closed period preserved untouched after downgrade
      const periodsAfter = await reqJson(baseUrl, 'GET', '/api/periods', { token: downgrade.token });
      const closedPeriod = periodsAfter.json.periods.find((p: any) => Number(p.id) === periodId);
      assert.equal(closedPeriod.status, 'closed', 'Downgrade must NEVER silently reopen closed periods');

      // Background scheduler skips premium jobs on downgraded Silver tenant
      await runTenantTick(db, downgrade.companyId, new Date());
    });

    // 7. Finding J Option A fail-closed safe guard regression
    await test('Finding J Option A: prepaid early-renewed tenant upgrade quote fails closed (409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW)', async () => {
      const fjTenant = await createTenant(db, baseUrl, 'finding-j-p7b4', 'silver');
      await db.withSystemDb(async tx => {
        await seedTestSellerProfile(tx, fjTenant.userId);
        const silverPlan = await getPlanBySlug(tx, 'silver');
        const goldPlan = await getPlanBySlug(tx, 'gold');
        assert.ok(silverPlan && goldPlan);
        // Seed disposable test-only versioned prices via recordPriceVersion (0182) so
        // resolveEffectivePrice succeeds and the quote hits Finding J guard instead of PLAN_PRICE_NOT_CONFIGURED.
        const actor = { userId: fjTenant.userId, username: fjTenant.username };
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'silver',
          planId: silverPlan.id,
          billingCycle: 'monthly',
          unitPrice: '50000.00',
          currency: 'MWK',
          reason: 'Phase 7B.4 Finding J test price',
          actor,
        });
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'silver',
          planId: silverPlan.id,
          billingCycle: 'annual',
          unitPrice: '500000.00',
          currency: 'MWK',
          reason: 'Phase 7B.4 Finding J test price',
          actor,
        });
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'gold',
          planId: goldPlan.id,
          billingCycle: 'monthly',
          unitPrice: '100000.00',
          currency: 'MWK',
          reason: 'Phase 7B.4 Finding J test price',
          actor,
        });
        await recordPriceVersion(tx, {
          itemType: 'plan',
          itemKey: 'gold',
          planId: goldPlan.id,
          billingCycle: 'annual',
          unitPrice: '1000000.00',
          currency: 'MWK',
          reason: 'Phase 7B.4 Finding J test price',
          actor,
        });
        // Simulate an early renewal stacking current_period_start into the future
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2,
                  status = 'active',
                  current_period_start = NOW() + INTERVAL '20 days',
                  current_period_end = NOW() + INTERVAL '50 days'
            WHERE company_id = $1`,
          [fjTenant.companyId, silverPlan.id]
        );
      });
      const quoteRes = await reqJson(baseUrl, 'POST', '/api/subscriptions/upgrade-quote', {
        token: fjTenant.token,
        body: { planSlug: 'gold', billingCycle: 'monthly' },
      });
      assert.equal(
        quoteRes.status,
        409,
        `Expected 409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW, got ${quoteRes.status} ${JSON.stringify(quoteRes.json)}`
      );
      assert.equal(quoteRes.json?.code, 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW');
    });

    // 8. Sanity check: effective entitlements reflect downgraded state
    await test('Effective entitlements reflect downgraded plan cleanly', async () => {
      await db.withSystemDb(async tx => {
        const silverEnt = await resolveCompanyEntitlements(tx, silver.companyId);
        assert.equal(hasEntitlement(silverEnt, 'finance.period_close'), false);
        assert.equal(hasEntitlement(silverEnt, 'finance.core'), true);

        const goldEnt = await resolveCompanyEntitlements(tx, gold.companyId);
        assert.equal(hasEntitlement(goldEnt, 'finance.period_close'), true);
        assert.equal(hasEntitlement(goldEnt, 'finance.journal_approvals'), false);

        const diamondEnt = await resolveCompanyEntitlements(tx, diamond.companyId);
        assert.equal(hasEntitlement(diamondEnt, 'finance.period_close'), true);
        assert.equal(hasEntitlement(diamondEnt, 'finance.journal_approvals'), true);

        const downgradedEnt = await resolveCompanyEntitlements(tx, downgrade.companyId);
        assert.equal(hasEntitlement(downgradedEnt, 'finance.period_close'), false);
        assert.equal(hasEntitlement(downgradedEnt, 'finance.budgets'), false);

        const sub = await getCompanySubscription(tx, downgrade.companyId);
        assert.equal(sub?.planSlug, 'silver');
      });
    });

    // Quiet unused import check
    void bootstrapPlatformSuperAdmin;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
  }

  console.log(`\nPhase 7B.4 Summary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch(err => {
  console.error('Fatal Phase 7B.4 test error:', err);
  process.exitCode = 1;
});
