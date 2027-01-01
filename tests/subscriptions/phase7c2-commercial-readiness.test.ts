/**
 * Phase 7C.2 — Remaining Subscription Implementation & Commercial Readiness Regression Suite
 * (Isolated in-memory PGlite + HTTP — NOT a substitute for real PostgreSQL 16 verification.)
 *
 * Covers:
 *   1. Decision 4: /api/reports/vendor-disbursement-summary neutral alias + backward-compatible
 *      /api/reports/vendor-1099-summary + taxComplianceStatus: 'pending_business_confirmation'
 *   2. Decision 5: Reseller permits validation, duplicate 409, created_at projection,
 *      revoke/reactivate status toggle syncing customers.is_tax_exempt, audit logs,
 *      cross-company isolation, and Diamond-only gating
 *   3. Decision 6: Post-downgrade Diamond -> Gold historical read-only access on reseller permits
 *      (GET filters by created_at; POST and PATCH /status return 403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE)
 *   4. Operational readiness: notifications_smtp check (unconfigured, partialAuth blocked,
 *      configured stays pending_verification), tax pending_business_confirmation, pg16 0172-0180
 *   5. Preserved Decisions 1, 2, 3 and fail-closed commercial readiness invariants
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { grantPlatformAdmin } from '../../src/server/services/subscriptionService.ts';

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
    if ((pathname === '/api/auth/login' || pathname === '/api/auth/register') && r.status >= 200 && r.status < 300) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      csrf = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
  };
}

type WrappedClient = ReturnType<typeof wrapClient>;

async function assignPlan(
  admin: WrappedClient,
  companyId: number,
  planSlug: 'silver' | 'gold' | 'diamond',
  reason: string,
  nonce: string
) {
  const res = await admin.post(
    `/api/platform/companies/${companyId}/subscription/assign-plan`,
    {
      planSlug,
      billingCycle: 'monthly',
      reason,
      allowQuoteOnly: planSlug === 'diamond',
    },
    { 'Idempotency-Key': `p7c2-assign-${companyId}-${planSlug}-${nonce}` }
  );
  assert.equal(res.status, 200, `assignPlan ${planSlug} failed: ${res.status} ${JSON.stringify(res.data)}`);
}

async function run() {
  const savedEnv = {
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_PORT: process.env.SMTP_PORT,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS,
    SMTP_FROM: process.env.SMTP_FROM,
  };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_PORT;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;
  delete process.env.SMTP_FROM;

  const srv = await startTestServer();
  const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
  let passed = 0;

  try {
    console.log('=== Phase 7C.2 Commercial Readiness & Remaining Implementation (PGlite) ===');

    const adminSession = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminSession.client, adminSession.csrfToken);
    const adminMe = await admin.get('/api/auth/status');
    const adminUserId = Number(adminMe.data?.user?.id);
    assert.ok(adminUserId > 0);
    await srv.db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Phase 7C.2 test')
    );

    const tenantA = wrapClient(createCookieClient(srv.baseUrl));
    const userA = `p7c2_a_${suffix}`;
    const regA = await tenantA.post('/api/auth/register', {
      companyName: `Phase7C2 Tenant A ${suffix}`,
      displayName: 'Owner A',
      username: userA,
      email: `${userA}@example.test`,
      password: 'StrongPassword!7C2',
    });
    assert.equal(regA.status, 201, `regA failed: ${regA.status} ${JSON.stringify(regA.data)}`);
    const loginA = await tenantA.post('/api/auth/login', {
      identifier: userA,
      password: 'StrongPassword!7C2',
    });
    assert.equal(loginA.status, 200);
    const companyA = Number(loginA.data?.activeCompany?.id);
    assert.ok(companyA > 0);

    const tenantB = wrapClient(createCookieClient(srv.baseUrl));
    const userB = `p7c2_b_${suffix}`;
    const regB = await tenantB.post('/api/auth/register', {
      companyName: `Phase7C2 Tenant B ${suffix}`,
      displayName: 'Owner B',
      username: userB,
      email: `${userB}@example.test`,
      password: 'StrongPassword!7C2',
    });
    assert.equal(regB.status, 201, `regB failed: ${regB.status} ${JSON.stringify(regB.data)}`);
    const loginB = await tenantB.post('/api/auth/login', {
      identifier: userB,
      password: 'StrongPassword!7C2',
    });
    assert.equal(loginB.status, 200);
    const companyB = Number(loginB.data?.activeCompany?.id);
    assert.ok(companyB > 0);

    // 1. Decision 4 — neutral vendor disbursement endpoint + backward compatibility + pending status
    await assignPlan(admin, companyA, 'silver', 'Test Silver plan for Decision 4', `${suffix}-1`);
    const silverDisb = await tenantA.get('/api/reports/vendor-disbursement-summary?year=2026');
    assert.equal(silverDisb.status, 403);
    assert.equal(silverDisb.data?.code, 'ENTITLEMENT_REQUIRED');

    await assignPlan(admin, companyA, 'gold', 'Test Gold plan for Decision 4', `${suffix}-2`);
    const goldNew = await tenantA.get('/api/reports/vendor-disbursement-summary?year=2026');
    assert.equal(goldNew.status, 200, `Expected 200, got ${goldNew.status}: ${JSON.stringify(goldNew.data)}`);
    assert.equal(goldNew.data.taxComplianceStatus, 'pending_business_confirmation');

    const goldLegacy = await tenantA.get('/api/reports/vendor-1099-summary?year=2026');
    assert.equal(goldLegacy.status, 200);
    assert.equal(goldLegacy.data.taxComplianceStatus, 'pending_business_confirmation');
    assert.deepEqual(goldLegacy.data, goldNew.data);
    passed += 1;
    console.log('  PASS 1. Decision 4 neutral alias, backward-compatible route & pending_business_confirmation');

    // 2. Decision 5 — Gold blocked from reseller permits (GET, POST, PATCH status)
    const goldPermitGet = await tenantA.get('/api/reseller-permits');
    assert.equal(goldPermitGet.status, 403);
    assert.equal(goldPermitGet.data?.code, 'ENTITLEMENT_REQUIRED');
    const goldPermitPost = await tenantA.post('/api/reseller-permits', { customerId: 1, permitNumber: 'X' });
    assert.equal(goldPermitPost.status, 403);
    const goldPermitPatch = await tenantA.patch('/api/reseller-permits/1/status', { isActive: false });
    assert.equal(goldPermitPatch.status, 403);

    // Upgrade A & B to Diamond for reseller permit lifecycle & cross-company isolation
    await assignPlan(admin, companyA, 'diamond', 'Test Diamond plan for Decision 5', `${suffix}-3`);
    await assignPlan(admin, companyB, 'diamond', 'Test Diamond plan for tenant B isolation', `${suffix}-4`);

    const custRes = await tenantA.post('/api/customers', {
      companyName: 'Exemption Customer A',
      name: 'Contact A',
      email: `cust_a_${suffix}@example.test`,
    });
    assert.equal(custRes.status, 201, `Create customer failed: ${custRes.status} ${JSON.stringify(custRes.data)}`);
    const custIdA = Number(custRes.data.customer.id);

    // Validation failures
    assert.equal((await tenantA.post('/api/reseller-permits', { customerId: custIdA, permitNumber: '   ' })).status, 400);
    assert.equal(
      (await tenantA.post('/api/reseller-permits', {
        customerId: custIdA,
        permitNumber: 'BAD-DATES',
        issuedAt: '2026-06-01',
        expiresAt: '2026-05-01',
      })).status,
      400
    );
    // Cross-company customer ID rejected with 404
    const crossCust = await tenantB.post('/api/reseller-permits', {
      customerId: custIdA,
      permitNumber: 'CROSS-CO-1',
    });
    assert.equal(crossCust.status, 404);

    // Valid creation + created_at projection + duplicate 409
    const createOk = await tenantA.post('/api/reseller-permits', {
      customerId: custIdA,
      jurisdiction: 'MW-EX',
      permitNumber: `RP-${suffix}`,
      issuedAt: '2026-01-10',
      expiresAt: '2028-12-31',
      notes: 'Synthetic test certificate',
    });
    assert.equal(createOk.status, 201, `Create permit failed: ${createOk.status} ${JSON.stringify(createOk.data)}`);
    const permitId = Number(createOk.data.permit.id);
    assert.ok(createOk.data.permit.created_at, 'Expected created_at timestamp for Decision 6 filtering');
    assert.equal(createOk.data.permit.isActive, true);

    const dup = await tenantA.post('/api/reseller-permits', {
      customerId: custIdA,
      jurisdiction: 'MW-EX',
      permitNumber: `RP-${suffix}`,
    });
    assert.equal(dup.status, 409);
    assert.equal(dup.data?.code, 'DUPLICATE_RESELLER_PERMIT');

    // Cross-company status toggle blocked
    const crossToggle = await tenantB.patch(`/api/reseller-permits/${permitId}/status`, { isActive: false });
    assert.equal(crossToggle.status, 404);

    // Bad status payload rejected
    const badStatus = await tenantA.patch(`/api/reseller-permits/${permitId}/status`, { isActive: 'no' });
    assert.equal(badStatus.status, 400);

    // Revoke syncs customer.is_tax_exempt -> false & writes audit log
    const revoked = await tenantA.patch(`/api/reseller-permits/${permitId}/status`, {
      isActive: false,
      notes: 'Certificate withdrawn',
    });
    assert.equal(revoked.status, 200);
    assert.equal(revoked.data.permit.isActive, false);
    const custAfterRevoke = await srv.db.withCompanyDb(companyA, tx =>
      tx.query<{ is_tax_exempt: boolean }>(`SELECT is_tax_exempt FROM customers WHERE id = $1`, [custIdA])
    );
    assert.equal(custAfterRevoke.rows[0]?.is_tax_exempt, false);

    // Reactivate syncs customer.is_tax_exempt -> true & writes audit log
    const reactivated = await tenantA.patch(`/api/reseller-permits/${permitId}/status`, {
      isActive: true,
      notes: 'Renewed certificate verified',
    });
    assert.equal(reactivated.status, 200);
    assert.equal(reactivated.data.permit.isActive, true);
    const custAfterReactivate = await srv.db.withCompanyDb(companyA, tx =>
      tx.query<{ is_tax_exempt: boolean }>(`SELECT is_tax_exempt FROM customers WHERE id = $1`, [custIdA])
    );
    assert.equal(custAfterReactivate.rows[0]?.is_tax_exempt, true);

    const permitAudits = await srv.db.withCompanyDb(companyA, tx =>
      tx.query<{ action: string }>(
        `SELECT action FROM audit_log WHERE table_name = 'reseller_permits' AND record_id = $1 ORDER BY id ASC`,
        [permitId]
      )
    );
    assert.deepEqual(
      permitAudits.rows.map(r => r.action),
      ['RESELLER_PERMIT_ADDED', 'RESELLER_PERMIT_REVOKED', 'RESELLER_PERMIT_REACTIVATED']
    );
    passed += 1;
    console.log('  PASS 2. Decision 5 reseller permit validation, lifecycle sync, audit trail & tenant isolation');

    // 3. Decision 6 — Downgrade A from Diamond -> Gold preserves read-only historical permit & blocks mutations
    await assignPlan(admin, companyA, 'gold', 'Test downgrade Diamond -> Gold for Decision 6', `${suffix}-5`);
    const histGet = await tenantA.get('/api/reseller-permits');
    assert.equal(histGet.status, 200);
    assert.equal(histGet.headers.get('x-subscription-access-mode'), 'historical_read_only');
    assert.equal(histGet.data.historicalReadOnly, true);
    assert.equal(histGet.data.permits.length, 1);
    assert.equal(Number(histGet.data.permits[0].id), permitId);

    const histPost = await tenantA.post('/api/reseller-permits', {
      customerId: custIdA,
      permitNumber: `BLOCKED-${suffix}`,
    });
    assert.equal(histPost.status, 403);
    assert.equal(histPost.data?.code, 'HISTORICAL_READ_ONLY_AFTER_DOWNGRADE');

    const histPatch = await tenantA.patch(`/api/reseller-permits/${permitId}/status`, { isActive: false });
    assert.equal(histPatch.status, 403);
    assert.equal(histPatch.data?.code, 'HISTORICAL_READ_ONLY_AFTER_DOWNGRADE');
    passed += 1;
    console.log('  PASS 3. Decision 6 post-downgrade historical read-only on reseller permits');

    // 4. Operational readiness — SMTP states, tax confirmation, PG16 0172-0180 scope
    const readyUnset = await admin.get('/api/platform/commercial-readiness');
    assert.equal(readyUnset.status, 200);
    assert.equal(readyUnset.data.commercialActivationReady, false);
    assert.equal(readyUnset.data.operationalLaunchReady, false);
    const mapUnset = new Map<string, any>(readyUnset.data.checks.map((c: any) => [c.id, c]));
    assert.equal(mapUnset.get('notifications_smtp')?.status, 'pending_verification');
    assert.equal(mapUnset.get('notifications_smtp')?.blocking, false);
    assert.equal(mapUnset.get('notifications_smtp')?.actionTab, 'platform-notifications');
    assert.match(String(mapUnset.get('tax_compliance_confirmation')?.detail), /pending_business_confirmation/);
    assert.match(String(mapUnset.get('pg16_acceptance')?.detail), /0172–0180/);

    // Partial SMTP auth fails closed as blocked
    process.env.SMTP_HOST = 'smtp.example.test';
    process.env.SMTP_PORT = '587';
    process.env.SMTP_USER = 'mailer@example.test';
    delete process.env.SMTP_PASS;
    const readyPartial = await admin.get('/api/platform/commercial-readiness');
    const mapPartial = new Map<string, any>(readyPartial.data.checks.map((c: any) => [c.id, c]));
    assert.equal(mapPartial.get('notifications_smtp')?.status, 'blocked');
    assert.equal(mapPartial.get('notifications_smtp')?.blocking, true);

    // Configured SMTP still stays pending_verification (never falsely claims live send verified)
    process.env.SMTP_PASS = 'not-a-real-secret';
    process.env.SMTP_FROM = 'billing@example.test';
    const readyCfg = await admin.get('/api/platform/commercial-readiness');
    const mapCfg = new Map<string, any>(readyCfg.data.checks.map((c: any) => [c.id, c]));
    assert.equal(mapCfg.get('notifications_smtp')?.status, 'pending_verification');
    assert.equal(mapCfg.get('notifications_smtp')?.blocking, false);
    assert.ok(!JSON.stringify(readyCfg.data).includes('not-a-real-secret'), 'Must never leak SMTP_PASS');
    passed += 1;
    console.log('  PASS 4. Operational readiness SMTP states, tax status & zero secret leakage');

    // 5. Preserved Approved Decisions invariants (Decisions 1, 2, 3)
    // Post-0184: add-on SKU/billing schema is implemented and seeds ONLY the unpriced,
    // fail-closed `printing.exams.basic` SKU (0.00 MWK until commercial pricing is approved).
    const addonsRes = await srv.db.withSystemDb(tx =>
      tx.query<{ slug: string; monthly_price: string; annual_price: string; is_active: boolean }>(
        `SELECT slug, monthly_price::text, annual_price::text, is_active
           FROM subscription_addons
          ORDER BY slug ASC`
      )
    );
    assert.deepEqual(
      addonsRes.rows.map(r => r.slug),
      ['printing.exams.basic'],
      'Decision 1: only the approved unpriced printing.exams.basic SKU may be seeded'
    );
    assert.equal(addonsRes.rows[0].monthly_price, '0.00', 'Decision 1: printing.exams.basic monthly price must remain unpriced (fail-closed)');
    assert.equal(addonsRes.rows[0].annual_price, '0.00', 'Decision 1: printing.exams.basic annual price must remain unpriced (fail-closed)');

    const plansRes = await srv.db.withSystemDb(tx =>
      tx.query<{ slug: string; features: Record<string, boolean> }>(`SELECT slug, features FROM subscription_plans`)
    );
    const planMap = new Map(plansRes.rows.map(r => [r.slug, r.features || {}]));
    assert.notEqual(Boolean(planMap.get('gold')?.['printing.exams.basic']), true, 'Decision 1: Gold excludes exams.basic');
    assert.notEqual(Boolean(planMap.get('gold')?.['customer_advances.enterprise']), true, 'Decision 2: Gold excludes advance refunds');
    assert.notEqual(Boolean(planMap.get('silver')?.['finance.period_close']), true, 'Decision 3: Silver excludes monthly period close');
    assert.equal(Boolean(planMap.get('gold')?.['finance.period_close']), true, 'Decision 3: Gold includes period close');
    assert.equal(Boolean(planMap.get('diamond')?.['finance.period_close']), true, 'Decision 3: Diamond includes period close');
    passed += 1;
    console.log('  PASS 5. Preserved Decisions 1, 2, and 3 entitlement invariants');

    console.log(`\n=== ALL ${passed}/5 Phase 7C.2 checks PASSED (PGlite only — PG16 remains deferred) ===`);
  } finally {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await srv.close();
  }
}

run().catch(err => {
  console.error('Phase 7C.2 test FAILED:', err);
  process.exit(1);
});
