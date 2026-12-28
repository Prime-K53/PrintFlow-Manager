/**
 * Batch 1 Fixes Regression Suite (PGlite):
 *   - Item 3: GET /api/subscriptions/current does NOT coerce 'missing' to 'active';
 *     planTransitions are strictly blocked with SUBSCRIPTION_NOT_FOUND.
 *     test_demo behavior remains unchanged (isTestDemo: true, status: 'test_demo', isWritable: true).
 *   - Item 4: POST /api/platform/invoices/:invoiceId/void supports Idempotency-Key
 *     via platform_admin_idempotency (first call, replay, payload conflict 409,
 *     natural replay without header).
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  buildTenantPlanTransitions,
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  listPlans,
} from '../../src/server/services/subscriptionService.ts';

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
  console.log('Running Batch 1 Fixes Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(r.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Batch 1 test setup');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // ─── Test 1: test_demo company behavior remains unchanged ────────────────
    const demoCurrent = await admin.get('/api/subscriptions/current');
    assert.equal(demoCurrent.status, 200, demoCurrent.text);
    assert.equal(demoCurrent.data.isTestDemo, true);
    assert.equal(demoCurrent.data.status, 'test_demo');
    assert.equal(demoCurrent.data.isWritable, true);
    assert.equal(demoCurrent.data.isReadOnly, false);
    console.log('  PASS  1. test_demo GET /subscriptions/current behavior unchanged');

    // ─── Test 2: Production company with missing subscription row ────────────
    const missingClient = wrapClient(createCookieClient(srv.baseUrl));
    const regMissing = await missingClient.post('/api/auth/register', {
      username: 'batch1_missing',
      email: 'batch1_missing@example.test',
      displayName: 'Missing Sub Owner',
      password: 'StrongPassword!123',
      companyName: 'Missing Sub Press',
    });
    assert.equal(regMissing.status, 201, regMissing.text);
    const loginMissing = await missingClient.post('/api/auth/login', {
      identifier: 'batch1_missing',
      password: 'StrongPassword!123',
    });
    assert.equal(loginMissing.status, 200, loginMissing.text);

    const missingMeta = await db.withSystemDb(async tx => {
      const r = await tx.query<{ company_id: number; id: number }>(
        `SELECT cm.company_id, u.id
           FROM users u
           JOIN company_memberships cm ON cm.user_id = u.id
          WHERE u.username = 'batch1_missing' LIMIT 1`
      );
      const companyId = Number(r.rows[0].company_id);
      await tx.query(`DELETE FROM subscriptions WHERE company_id = $1`, [companyId]);
      return { companyId, userId: Number(r.rows[0].id) };
    });

    const missingRes = await missingClient.get('/api/subscriptions/current');
    assert.equal(missingRes.status, 200, missingRes.text);
    assert.equal(missingRes.data.status, 'missing');
    assert.equal(missingRes.data.isWritable, false);
    assert.equal(missingRes.data.isReadOnly, true);
    assert.equal(missingRes.data.subscription, null);
    assert.ok(Array.isArray(missingRes.data.planTransitions) && missingRes.data.planTransitions.length > 0);
    for (const opt of missingRes.data.planTransitions) {
      assert.equal(opt.allowed, false, `Expected transition ${opt.planSlug}/${opt.billingCycle} blocked for missing`);
      assert.equal(opt.action, 'none');
      assert.equal(opt.code, 'SUBSCRIPTION_NOT_FOUND');
    }
    console.log('  PASS  2. GET /subscriptions/current keeps missing status and blocks transitions');

    // Direct unit check on buildTenantPlanTransitions when effectiveStatus === 'missing' even if hasSubscription is true
    const publicPlans = await db.withSystemDb(tx => listPlans(tx, { publicOnly: true }));
    const unitTransitions = buildTenantPlanTransitions({
      effectiveStatus: 'missing',
      isTestDemo: false,
      hasSubscription: true,
      currentPlan: null,
      currentBillingCycle: 'monthly',
      plans: publicPlans,
    });
    assert.ok(unitTransitions.length > 0);
    for (const opt of unitTransitions) {
      assert.equal(opt.allowed, false);
      assert.equal(opt.code, 'SUBSCRIPTION_NOT_FOUND');
    }
    console.log('  PASS  3. buildTenantPlanTransitions blocks effectiveStatus="missing" even if hasSubscription=true');

    // ─── Test 4: POST /platform/invoices/:invoiceId/void Idempotency-Key ─────
    const tenantClient = wrapClient(createCookieClient(srv.baseUrl));
    const regTenant = await tenantClient.post('/api/auth/register', {
      username: 'batch1_void_tenant',
      email: 'batch1_void@example.test',
      displayName: 'Void Test Owner',
      password: 'StrongPassword!123',
      companyName: 'Void Test Press',
    });
    assert.equal(regTenant.status, 201, regTenant.text);

    const inv = await db.withSystemDb(async tx => {
      const r = await tx.query<{ company_id: number; id: number }>(
        `SELECT cm.company_id, u.id
           FROM users u
           JOIN company_memberships cm ON cm.user_id = u.id
          WHERE u.username = 'batch1_void_tenant' LIMIT 1`
      );
      const companyId = Number(r.rows[0].company_id);
      const userId = Number(r.rows[0].id);
      const sub = await getCompanySubscription(tx, companyId);
      const silver = await getPlanBySlug(tx, 'silver');
      return createSubscriptionInvoice(tx, {
        companyId,
        subscriptionId: sub!.id,
        invoiceType: 'new',
        planId: silver!.id,
        billingCycle: 'monthly',
        subtotal: '50000.00',
        createdBy: userId,
      });
    });

    const idemKey = `batch1-void-key-${Date.now()}`;
    const firstVoid = await admin.post(
      `/api/platform/invoices/${inv.id}/void`,
      { reason: 'Duplicate stale invoice cleanup' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(firstVoid.status, 200, firstVoid.text);
    assert.equal(firstVoid.data.invoice.status, 'void');
    assert.equal(firstVoid.data.idempotentReplay, false);

    // Same key + same payload => idempotentReplay: true
    const replayVoid = await admin.post(
      `/api/platform/invoices/${inv.id}/void`,
      { reason: 'Duplicate stale invoice cleanup' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(replayVoid.status, 200, replayVoid.text);
    assert.equal(replayVoid.data.invoice.status, 'void');
    assert.equal(replayVoid.data.idempotentReplay, true);

    // Same key + different payload => 409 IDEMPOTENCY_KEY_CONFLICT
    const conflictVoid = await admin.post(
      `/api/platform/invoices/${inv.id}/void`,
      { reason: 'Completely different reason' },
      { 'Idempotency-Key': idemKey }
    );
    assert.equal(conflictVoid.status, 409, conflictVoid.text);
    assert.equal(conflictVoid.data.code, 'IDEMPOTENCY_KEY_CONFLICT');

    // No header on already-voided invoice => natural state replay
    const noKeyReplay = await admin.post(`/api/platform/invoices/${inv.id}/void`, {
      reason: 'Already voided check',
    });
    assert.equal(noKeyReplay.status, 200, noKeyReplay.text);
    assert.equal(noKeyReplay.data.idempotentReplay, true);

    // Verify exactly 1 audit event and 1 platform_admin_idempotency row
    const counts = await db.withSystemDb(async tx => {
      const a = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events WHERE event_type = 'INVOICE_VOIDED' AND entity_id = $1`,
        [Number(inv.id)]
      );
      const i = await tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM platform_admin_idempotency WHERE operation = 'invoice_void' AND idempotency_key = $1`,
        [idemKey]
      );
      return { audit: Number(a.rows[0].cnt), idem: Number(i.rows[0].cnt), adminId, missingCompany: missingMeta.companyId };
    });
    assert.equal(counts.audit, 1);
    assert.equal(counts.idem, 1);
    console.log('  PASS  4. POST /platform/invoices/:invoiceId/void enforces Idempotency-Key and conflict detection');

    console.log('ALL 4 BATCH 1 BACKEND REGRESSION CHECKS PASSED.');
  } finally {
    await srv.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('Batch 1 regression suite FAILED:', err);
    process.exit(1);
  });
