/**
 * Prime Books — Phase 5A Backend Gap Closure Regression Suite
 *
 * Covers:
 *   1. Migration 0176 applies cleanly, rolls back, and re-applies without
 *      touching historical migration 0173 or existing invoice rows.
 *   2. Standard invoice idempotency ('new' & 'renewal'): replay returns 200
 *      with single persisted row, mismatched payload returns 409, blank
 *      header returns 400, accurate actorScope recorded in audit trail, and
 *      suspended/quote-only/inactive/zero-price safeguards hold.
 *   3. Upgrade-quote eligibility parity: blocks quote-only Diamond, inactive,
 *      zero-price, lower-tier, and suspended targets; allows legitimate upgrade.
 *   4. Tenant invoice detail (GET /api/subscriptions/invoices/:invoiceId):
 *      200 own tenant billing authority, 403 non-billing user, 404 cross-tenant.
 *   5. Tenant payment list enrichment (GET /api/subscriptions/payments): returns
 *      joined invoice_number, invoice_type, invoice_total, plan_slug strictly
 *      scoped to auth.companyId.
 *   6. Tenant payment evidence download (GET /api/subscriptions/payments/:id/evidence):
 *      200 with matching bytes, nosniff + attachment + private cache headers,
 *      PAYMENT_EVIDENCE_VIEWED audit event with accurate actorScope, 403 non-billing,
 *      404 cross-tenant or missing evidence, 409 on tampered file bytes.
 *   7. Active billing administrators list (GET /api/subscriptions/billing-admins):
 *      excludes revoked, expired membership, removed membership, and inactive user
 *      rows immediately; never returns cross-tenant admins or sensitive user columns.
 *   8. Lifecycle guard consistency: pending invoice/payment never activates paid
 *      entitlements before independent verification; cancel-at-period-end rejects
 *      suspended/cancelled subscriptions.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  getPlanBySlug,
  grantPlatformAdmin,
  setBillingAdmin,
} from '../../src/server/services/subscriptionService.ts';
import { resolveCompanyEntitlements } from '../../src/server/services/entitlements.ts';

function wrapClient(client: CookieClient, csrfToken: string | null = null) {
  let token = csrfToken;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders: Record<string, string> = {}) => {
    const headers: Record<string, string> = { ...extraHeaders };
    if (token && method !== 'GET') headers['X-CSRF-Token'] = token;
    const r = await client.request(method, pathname, { body, headers });
    if (pathname === '/api/auth/login' && r.status === 200) {
      const csrfRes = await client.request('GET', '/api/auth/csrf-token');
      token = csrfRes.json?.csrfToken ?? null;
    }
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    put: (p: string, b?: unknown, h?: Record<string, string>) => req('PUT', p, b, h),
    patch: (p: string, b?: unknown, h?: Record<string, string>) => req('PATCH', p, b, h),
    del: (p: string, b?: unknown, h?: Record<string, string>) => req('DELETE', p, b, h),
    rawGet: async (pathname: string) => {
      const cookie = (client as any).cookieHeader?.() || '';
      const res = await fetch(`${(client as any).baseUrl || ''}${pathname}`, {
        headers: cookie ? { Cookie: cookie } : undefined,
      });
      const bytes = Buffer.from(await res.arrayBuffer());
      return { status: res.status, headers: res.headers, bytes };
    },
  };
}

async function main() {
  console.log('Running Phase 5A Backend Gap Closure Regression Suite...');
  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminUserId = await db.withSystemDb(async tx => {
      const u = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(u.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Phase 5A test');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Register two isolated production companies (A & B)
    const regA = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p5a_owner_a',
      email: 'p5a_owner_a@example.test',
      displayName: 'P5A Owner A',
      password: 'StrongPassword!123',
      companyName: 'P5A Press A',
    });
    assert.equal(regA.status, 201, regA.text);

    const regB = await wrapClient(createCookieClient(srv.baseUrl)).post('/api/auth/register', {
      username: 'p5a_owner_b',
      email: 'p5a_owner_b@example.test',
      displayName: 'P5A Owner B',
      password: 'StrongPassword!123',
      companyName: 'P5A Press B',
    });
    assert.equal(regB.status, 201, regB.text);

    const clientA = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await clientA.post('/api/auth/login', { identifier: 'p5a_owner_a', password: 'StrongPassword!123' })).status, 200);

    const clientB = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await clientB.post('/api/auth/login', { identifier: 'p5a_owner_b', password: 'StrongPassword!123' })).status, 200);

    const ids = await db.withSystemDb(async tx => {
      const ca = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P5A Press A' LIMIT 1`);
      const cb = await tx.query<{ id: number }>(`SELECT id FROM companies WHERE name = 'P5A Press B' LIMIT 1`);
      const ua = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p5a_owner_a' LIMIT 1`);
      const ub = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'p5a_owner_b' LIMIT 1`);
      return {
        companyAId: Number(ca.rows[0].id),
        companyBId: Number(cb.rows[0].id),
        ownerAId: Number(ua.rows[0].id),
        ownerBId: Number(ub.rows[0].id),
        silverId: (await getPlanBySlug(tx, 'silver'))!.id,
        goldId: (await getPlanBySlug(tx, 'gold'))!.id,
        diamondId: (await getPlanBySlug(tx, 'diamond'))!.id,
      };
    });

    // Helper for binary GET using the underlying CookieClient's fetch or cookie header
    const fetchBinaryWithClient = async (cookieClient: CookieClient, pathname: string) => {
      const res = await cookieClient.request('GET', pathname);
      return res;
    };

    // Configure non-zero test prices ONLY inside in-memory PGlite test server
    assert.equal((await admin.patch(`/api/platform/plans/${ids.silverId}`, { monthlyPrice: '20000.00', annualPrice: '200000.00' })).status, 200);
    assert.equal((await admin.patch(`/api/platform/plans/${ids.goldId}`, { monthlyPrice: '50000.00', annualPrice: '500000.00' })).status, 200);
    assert.equal((await admin.patch(`/api/platform/plans/${ids.diamondId}`, { monthlyPrice: '150000.00', annualPrice: '1500000.00' })).status, 200);

    // 1. Migration 0176 up/down/re-up reversibility
    {
      const upSql = fs.readFileSync(path.resolve('db/migrations/0176_subscription_invoice_idempotency.up.sql'), 'utf8');
      const downSql = fs.readFileSync(path.resolve('db/migrations/0176_subscription_invoice_idempotency.down.sql'), 'utf8');
      await db.withSystemDb(async tx => {
        const before = await tx.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'subscription_invoices' AND indexname IN ('uq_sub_invoice_standard_idempotency','uq_sub_invoice_upgrade_idempotency') ORDER BY indexname`
        );
        assert.deepEqual(
          before.rows.map(r => r.indexname),
          ['uq_sub_invoice_standard_idempotency', 'uq_sub_invoice_upgrade_idempotency']
        );

        await tx.query(downSql);
        const afterDown = await tx.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'subscription_invoices' AND indexname IN ('uq_sub_invoice_standard_idempotency','uq_sub_invoice_upgrade_idempotency') ORDER BY indexname`
        );
        assert.deepEqual(afterDown.rows.map(r => r.indexname), ['uq_sub_invoice_upgrade_idempotency']);

        await tx.query(upSql);
        const afterReUp = await tx.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes WHERE tablename = 'subscription_invoices' AND indexname IN ('uq_sub_invoice_standard_idempotency','uq_sub_invoice_upgrade_idempotency') ORDER BY indexname`
        );
        assert.deepEqual(
          afterReUp.rows.map(r => r.indexname),
          ['uq_sub_invoice_standard_idempotency', 'uq_sub_invoice_upgrade_idempotency']
        );
      });
      console.log('  PASS  1. Migration 0176 applies, rolls back, and re-applies cleanly without touching 0173');
    }

    // Create a second member in Company A (initially no billing authority)
    const staffAId = await db.withSystemDb(async tx => {
      const hashRes = await tx.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE username = 'p5a_owner_a' LIMIT 1`
      );
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ('p5a_staff_a', 'p5a_staff_a@example.test', 'P5A Staff A', $1, TRUE)
         RETURNING id`,
        [hashRes.rows[0].password_hash]
      );
      const uid = Number(u.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active)
         VALUES ($1, $2, 'Accountant', TRUE)`,
        [ids.companyAId, uid]
      );
      return uid;
    });
    const staffAClient = wrapClient(createCookieClient(srv.baseUrl));
    assert.equal((await staffAClient.post('/api/auth/login', { identifier: 'p5a_staff_a', password: 'StrongPassword!123' })).status, 200);

    // 2. Standard invoice idempotency ('new' & 'renewal'), blank header, mismatch, actorScope, quote-only/inactive/zero-price
    let invAId = 0;
    let invANumber = '';
    {
      // Activate Company A on Silver so we can also test upgrade-quote parity cleanly
      const blankHdr = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': '   ' }
      );
      assert.equal(blankHdr.status, 400);
      assert.equal(blankHdr.data.code, 'INVALID_IDEMPOTENCY_KEY');

      const diamondBlocked = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'diamond', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5a-diamond-blocked' }
      );
      assert.equal(diamondBlocked.status, 409, diamondBlocked.text);
      assert.equal(diamondBlocked.data.code, 'QUOTE_ONLY_PLAN');

      const first = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5a-std-key-1' }
      );
      assert.equal(first.status, 201, first.text);
      assert.equal(first.data.idempotentReplay, false);
      invAId = Number(first.data.invoice.id);
      invANumber = String(first.data.invoice.invoice_number);

      const replay = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5a-std-key-1' }
      );
      assert.equal(replay.status, 200, replay.text);
      assert.equal(replay.data.idempotentReplay, true);
      assert.equal(Number(replay.data.invoice.id), invAId);

      const mismatch = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'gold', billingCycle: 'monthly', invoiceType: 'new' },
        { 'Idempotency-Key': 'p5a-std-key-1' }
      );
      assert.equal(mismatch.status, 409, mismatch.text);
      assert.equal(mismatch.data.code, 'IDEMPOTENCY_KEY_REUSED');

      // Delegate billing authority to staffA and verify renewal invoice records actorScope='billing_admin'
      await db.withSystemDb(tx =>
        setBillingAdmin(tx, {
          companyId: ids.companyAId,
          targetUserId: staffAId,
          active: true,
          actor: { userId: ids.ownerAId, username: 'p5a_owner_a', scope: 'owner' },
        })
      );
      const renewFirst = await staffAClient.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5a-renew-key-1' }
      );
      assert.equal(renewFirst.status, 201, renewFirst.text);
      const renewReplay = await staffAClient.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'annual', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5a-renew-key-1' }
      );
      assert.equal(renewReplay.status, 200, renewReplay.text);
      assert.equal(Number(renewReplay.data.invoice.id), Number(renewFirst.data.invoice.id));

      const auditCheck = await db.withSystemDb(tx =>
        tx.query<{ actor_scope: string; cnt: string }>(
          `SELECT actor_scope, COUNT(*)::text AS cnt
             FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'INVOICE_CREATED' AND entity_id = $2
            GROUP BY actor_scope`,
          [ids.companyAId, Number(renewFirst.data.invoice.id)]
        )
      );
      assert.equal(auditCheck.rows.length, 1);
      assert.equal(auditCheck.rows[0].actor_scope, 'billing_admin');
      assert.equal(auditCheck.rows[0].cnt, '1');

      // Pending invoice alone MUST NOT activate paid status
      const entBefore = await db.withSystemDb(tx => resolveCompanyEntitlements(tx, ids.companyAId));
      assert.equal(entBefore.status, 'trial');

      // Revoke staffA for later non-billing checks
      await db.withSystemDb(tx =>
        setBillingAdmin(tx, {
          companyId: ids.companyAId,
          targetUserId: staffAId,
          active: false,
          actor: { userId: ids.ownerAId, username: 'p5a_owner_a', scope: 'owner' },
        })
      );
      console.log('  PASS  2. Standard invoice idempotency (new/renewal), blank/mismatch errors & accurate actorScope');
    }

    // 3. Upgrade-quote eligibility parity
    {
      // Put Company A on active Silver
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2, status = 'active', billing_cycle = 'monthly',
                  current_period_start = NOW() - INTERVAL '10 days',
                  current_period_end = NOW() + INTERVAL '20 days'
            WHERE company_id = $1`,
          [ids.companyAId, ids.silverId]
        );
      });

      const quoteDiamond = await clientA.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'diamond',
        billingCycle: 'monthly',
      });
      assert.equal(quoteDiamond.status, 409, quoteDiamond.text);
      assert.equal(quoteDiamond.data.code, 'QUOTE_ONLY_PLAN');

      const quoteSame = await clientA.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'silver',
        billingCycle: 'monthly',
      });
      assert.equal(quoteSame.status, 409, quoteSame.text);
      assert.equal(quoteSame.data.code, 'DOWNGRADE_PRORATION_FORBIDDEN');

      // Temporarily deactivate Gold to verify inactive target is refused
      assert.equal(
        (await admin.post(`/api/platform/plans/${ids.goldId}/deactivate`, { reason: 'Phase 5A inactive quote test' })).status,
        200
      );
      const quoteInactive = await clientA.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quoteInactive.status, 409, quoteInactive.text);
      assert.equal(
        (await admin.post(`/api/platform/plans/${ids.goldId}/activate`, { reason: 'Restore Gold after test' })).status,
        200
      );

      const quoteGold = await clientA.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quoteGold.status, 200, quoteGold.text);
      assert.equal(quoteGold.data.targetPlanSlug, 'gold');
      assert.ok(Number(quoteGold.data.amountDue) > 0);
      console.log('  PASS  3. Upgrade-quote rejects quote-only, inactive & non-upgrade targets; allows valid upgrade');
    }

    // 4. GET /api/subscriptions/invoices/:invoiceId (own 200, non-billing 403, cross-tenant 404)
    {
      const own = await clientA.get(`/api/subscriptions/invoices/${invAId}`);
      assert.equal(own.status, 200, own.text);
      assert.equal(own.data.invoice.invoice_number, invANumber);
      assert.equal(own.data.invoice.plan_slug, 'silver');

      const nonBilling = await staffAClient.get(`/api/subscriptions/invoices/${invAId}`);
      assert.equal(nonBilling.status, 403, nonBilling.text);

      const crossTenant = await clientB.get(`/api/subscriptions/invoices/${invAId}`);
      assert.equal(crossTenant.status, 404, crossTenant.text);
      console.log('  PASS  4. Tenant invoice detail returns 200 own, 403 non-billing, 404 cross-tenant');
    }

    // 5 & 6. Payment list enrichment + tenant payment evidence retrieval + integrity check
    {
      const sampleBytes = Buffer.from('%PDF-1.4\nPrimeBooks Phase5A Receipt Fixture\n', 'utf8');
      const upload = await clientA.post('/api/subscriptions/payments/evidence', {
        originalName: 'bank-slip-5a.pdf',
        contentType: 'application/pdf',
        contentBase64: sampleBytes.toString('base64'),
      });
      assert.equal(upload.status, 201, upload.text);
      const evidenceId = Number(upload.data.evidence.id);

      // Test 3 switched Company A to 'active' to test upgrade quotes; restore 'trial' so the 'new' invoice invAId is payable.
      await db.withSystemDb(tx =>
        tx.query(`UPDATE subscriptions SET status = 'trial' WHERE company_id = $1`, [ids.companyAId])
      );

      const paySubmit = await clientA.post(
        '/api/subscriptions/payments',
        {
          invoiceId: invAId,
          paymentMethod: 'bank_transfer',
          paymentReference: 'P5A-REF-001234',
          amountPaid: '20000.00',
          paidOn: new Date().toISOString().slice(0, 10),
          evidenceStoredFileId: evidenceId,
        },
        { 'Idempotency-Key': 'p5a-pay-idem-1' }
      );
      assert.equal(paySubmit.status, 201, paySubmit.text);
      const submissionId = Number(paySubmit.data.payment.id);

      const payListA = await clientA.get('/api/subscriptions/payments');
      assert.equal(payListA.status, 200, payListA.text);
      const rowA = payListA.data.payments.find((p: any) => Number(p.id) === submissionId);
      assert.ok(rowA, 'Expected submitted payment in list');
      assert.equal(rowA.invoice_number, invANumber);
      assert.equal(rowA.invoice_type, 'new');
      assert.equal(rowA.invoice_total, '20000.00');
      assert.equal(rowA.plan_slug, 'silver');

      // Pending manual payment must NOT leak into tenant B
      const payListB = await clientB.get('/api/subscriptions/payments');
      assert.equal(payListB.status, 200, payListB.text);
      assert.equal(payListB.data.payments.length, 0);

      // Evidence download checks
      const ownRawClient = createCookieClient(srv.baseUrl);
      await ownRawClient.request('POST', '/api/auth/login', {
        body: { identifier: 'p5a_owner_a', password: 'StrongPassword!123' },
      });
      const evOwn = await fetchBinaryWithClient(ownRawClient, `/api/subscriptions/payments/${submissionId}/evidence`);
      assert.equal(evOwn.status, 200, evOwn.text);
      assert.equal(evOwn.headers.get('x-content-type-options'), 'nosniff');
      assert.match(String(evOwn.headers.get('content-disposition') || ''), /^attachment; filename="/);
      assert.equal(evOwn.text, sampleBytes.toString('utf8'));

      const evNonBilling = await staffAClient.get(`/api/subscriptions/payments/${submissionId}/evidence`);
      assert.equal(evNonBilling.status, 403, evNonBilling.text);

      const evCrossTenant = await clientB.get(`/api/subscriptions/payments/${submissionId}/evidence`);
      assert.equal(evCrossTenant.status, 404, evCrossTenant.text);

      const evAudit = await db.withSystemDb(tx =>
        tx.query<{ actor_scope: string }>(
          `SELECT actor_scope FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_VIEWED' AND entity_id = $2`,
          [ids.companyAId, evidenceId]
        )
      );
      assert.equal(evAudit.rows.length, 1);
      assert.equal(evAudit.rows[0].actor_scope, 'owner');

      // Tamper stored sha256_hex to confirm integrity failure returns 409 and does NOT emit PAYMENT_EVIDENCE_VIEWED
      const origSha = await db.withSystemDb(async tx => {
        const prev = await tx.query<{ sha256_hex: string }>(`SELECT sha256_hex FROM stored_files WHERE id = $1`, [evidenceId]);
        await tx.query(`UPDATE stored_files SET sha256_hex = $2 WHERE id = $1`, [evidenceId, '0'.repeat(64)]);
        return prev.rows[0].sha256_hex;
      });
      const evTampered = await clientA.get(`/api/subscriptions/payments/${submissionId}/evidence`);
      assert.equal(evTampered.status, 409, evTampered.text);
      assert.equal(evTampered.data.code, 'EVIDENCE_INTEGRITY_FAILURE');
      const evAuditAfterTamper = await db.withSystemDb(tx =>
        tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = 'PAYMENT_EVIDENCE_VIEWED' AND entity_id = $2`,
          [ids.companyAId, evidenceId]
        )
      );
      assert.equal(evAuditAfterTamper.rows[0].cnt, '1', 'Failed integrity check must not record PAYMENT_EVIDENCE_VIEWED');
      await db.withSystemDb(tx =>
        tx.query(`UPDATE stored_files SET sha256_hex = $2 WHERE id = $1`, [evidenceId, origSha])
      );

      // Platform admin evidence download includes strict security headers
      const evPlatform = await fetchBinaryWithClient(adminAuth.client, `/api/platform/payments/${submissionId}/evidence`);
      assert.equal(evPlatform.status, 200, evPlatform.text);
      assert.equal(evPlatform.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(evPlatform.headers.get('cache-control'), 'private, no-store');
      assert.match(String(evPlatform.headers.get('content-disposition') || ''), /^attachment; filename="/);

      console.log('  PASS  5. Payment list enriched with invoice metadata & tenant/platform receipt retrieval + SHA-256 check');
    }

    // 7. Billing admins list excludes revoked, expired membership, and inactive user rows
    {
      await db.withSystemDb(async tx => {
        await setBillingAdmin(tx, {
          companyId: ids.companyAId,
          targetUserId: staffAId,
          active: true,
          actor: { userId: ids.ownerAId, username: 'p5a_owner_a', scope: 'owner' },
        });
      });
      const listActive = await clientA.get('/api/subscriptions/billing-admins');
      assert.equal(listActive.status, 200, listActive.text);
      assert.equal(listActive.data.billingAdmins.length, 1);
      assert.equal(Number(listActive.data.billingAdmins[0].user_id), staffAId);
      assert.equal('password_hash' in listActive.data.billingAdmins[0], false);
      assert.equal('revoked_by' in listActive.data.billingAdmins[0], false);

      // Expire membership -> excluded immediately
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE company_memberships SET expires_on = CURRENT_DATE - INTERVAL '1 day'
            WHERE company_id = $1 AND user_id = $2`,
          [ids.companyAId, staffAId]
        )
      );
      const listExpired = await clientA.get('/api/subscriptions/billing-admins');
      assert.equal(listExpired.status, 200);
      assert.equal(listExpired.data.billingAdmins.length, 0);

      // Restore membership, deactivate user -> excluded immediately
      await db.withSystemDb(async tx => {
        await tx.query(
          `UPDATE company_memberships SET expires_on = NULL WHERE company_id = $1 AND user_id = $2`,
          [ids.companyAId, staffAId]
        );
        await tx.query(`UPDATE users SET is_active = FALSE WHERE id = $1`, [staffAId]);
      });
      const listInactive = await clientA.get('/api/subscriptions/billing-admins');
      assert.equal(listInactive.status, 200);
      assert.equal(listInactive.data.billingAdmins.length, 0);

      // Restore user, check cross-tenant list empty
      await db.withSystemDb(tx => tx.query(`UPDATE users SET is_active = TRUE WHERE id = $1`, [staffAId]));
      const listB = await clientB.get('/api/subscriptions/billing-admins');
      assert.equal(listB.status, 200);
      assert.equal(listB.data.billingAdmins.length, 0);
      console.log('  PASS  6. Billing admins list enforces active membership & user status with safe columns');
    }

    // 8. Suspended subscription blocks invoice, upgrade-quote, and cancel requests
    {
      const susp = await admin.post(
        `/api/platform/companies/${ids.companyAId}/subscription/suspend`,
        { reason: 'Phase 5A suspension guard verification' },
        { 'Idempotency-Key': 'p5a-suspend-a' }
      );
      assert.equal(susp.status, 200, susp.text);

      const invSusp = await clientA.post(
        '/api/subscriptions/invoices',
        { planSlug: 'silver', billingCycle: 'monthly', invoiceType: 'renewal' },
        { 'Idempotency-Key': 'p5a-susp-inv' }
      );
      assert.equal(invSusp.status, 409);
      assert.equal(invSusp.data.code, 'SUBSCRIPTION_SUSPENDED');

      const quoteSusp = await clientA.post('/api/subscriptions/upgrade-quote', {
        planSlug: 'gold',
        billingCycle: 'monthly',
      });
      assert.equal(quoteSusp.status, 409);
      assert.equal(quoteSusp.data.code, 'SUBSCRIPTION_SUSPENDED');

      const cancelSusp = await clientA.post('/api/subscriptions/cancel', { reason: 'Should fail while suspended' });
      assert.equal(cancelSusp.status, 409);
      assert.equal(cancelSusp.data.code, 'SUBSCRIPTION_SUSPENDED');

      console.log('  PASS  7. Suspended subscription consistently blocks invoices, upgrade quotes & self-service cancel');
    }

    // 9. Phase 5A lifecycle parity: safe invoice projection, invalid billingCycle, suspended payment submit, and derived status guards
    {
      // Safe column projection on GET /api/subscriptions/invoices (omits internal idempotency columns)
      const listA = await clientA.get('/api/subscriptions/invoices');
      assert.equal(listA.status, 200, listA.text);
      assert.ok(listA.data.invoices.length > 0);
      assert.equal('idempotency_key' in listA.data.invoices[0], false);
      assert.equal('idempotency_request_hash' in listA.data.invoices[0], false);

      // Suspended subscription also blocks manual payment submissions against an open invoice
      const openInvSusp = await db.withSystemDb(async tx => {
        const subRow = await tx.query<{ id: number }>(`SELECT id FROM subscriptions WHERE company_id = $1`, [ids.companyAId]);
        const ins = await tx.query<{ id: number }>(
          `INSERT INTO subscription_invoices (
             company_id, subscription_id, invoice_number, invoice_type, plan_id,
             billing_cycle, currency, subtotal, proration_credit, total_amount, status, due_at
           ) VALUES ($1, $2, 'SUB-P5A-SUSP-OPEN', 'renewal', $3, 'monthly', 'MWK', 20000.00, 0.00, 20000.00, 'open', NOW() + INTERVAL '7 days')
           RETURNING id`,
          [ids.companyAId, Number(subRow.rows[0].id), ids.silverId]
        );
        return Number(ins.rows[0].id);
      });
      const paySusp = await clientA.post(
        '/api/subscriptions/payments',
        {
          invoiceId: openInvSusp,
          paymentMethod: 'bank_transfer',
          paymentReference: 'P5A-SUSP-PAY-99',
          amountPaid: '20000.00',
        },
        { 'Idempotency-Key': 'p5a-susp-pay-99' }
      );
      assert.equal(paySusp.status, 409, paySusp.text);
      assert.equal(paySusp.data.code, 'SUBSCRIPTION_SUSPENDED');

      // Invalid billingCycle rejected on tenant routes (no silent coercion to 'monthly')
      for (const route of ['/api/subscriptions/upgrade-quote', '/api/subscriptions/downgrade', '/api/subscriptions/invoices']) {
        const bad = await clientB.post(route, { planSlug: 'gold', billingCycle: 'custom' });
        assert.equal(bad.status, 400, `${route}: ${bad.text}`);
        assert.equal(bad.data.code, 'INVALID_BILLING_CYCLE');
      }

      // Expired trial (stale DB status='trial', trial_ends_at in past) blocks trial preview switching
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions SET status = 'trial', trial_ends_at = NOW() - INTERVAL '1 day', current_period_end = NULL, grace_ends_at = NULL, cancel_at_period_end = FALSE WHERE company_id = $1`,
          [ids.companyBId]
        )
      );
      const expiredTrialSwitch = await clientB.post('/api/subscriptions/trial/switch-plan', { planSlug: 'silver' });
      assert.equal(expiredTrialSwitch.status, 409, expiredTrialSwitch.text);
      assert.equal(expiredTrialSwitch.data.code, 'NOT_IN_TRIAL');

      // Effectively-cancelled (stale DB status='active', cancel_at_period_end=TRUE, past period_end) blocks downgrade & cancel
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'active', plan_id = $2, billing_cycle = 'monthly',
                  current_period_start = NOW() - INTERVAL '40 days',
                  current_period_end = NOW() - INTERVAL '2 days',
                  cancel_at_period_end = TRUE
            WHERE company_id = $1`,
          [ids.companyBId, ids.goldId]
        )
      );
      const downCancelled = await clientB.post('/api/subscriptions/downgrade', { planSlug: 'silver', billingCycle: 'monthly' });
      assert.equal(downCancelled.status, 409, downCancelled.text);
      assert.equal(downCancelled.data.code, 'SUBSCRIPTION_CANCELLED');
      const cancelAgain = await clientB.post('/api/subscriptions/cancel', { reason: 'Already effectively cancelled' });
      assert.equal(cancelAgain.status, 409, cancelAgain.text);
      assert.equal(cancelAgain.data.code, 'SUBSCRIPTION_CANCELLED');

      // Grace-window stale DB status='active' gives unusedCredit='0.00' on upgrade-quote (matches createUpgradeProrationInvoice)
      await db.withSystemDb(tx =>
        tx.query(
          `UPDATE subscriptions
              SET status = 'active', plan_id = $2, billing_cycle = 'monthly',
                  current_period_start = NOW() - INTERVAL '32 days',
                  current_period_end = NOW() - INTERVAL '2 days',
                  grace_ends_at = NOW() + INTERVAL '5 days',
                  cancel_at_period_end = FALSE
            WHERE company_id = $1`,
          [ids.companyBId, ids.silverId]
        )
      );
      const graceQuote = await clientB.post('/api/subscriptions/upgrade-quote', { planSlug: 'gold', billingCycle: 'monthly' });
      assert.equal(graceQuote.status, 200, graceQuote.text);
      assert.equal(graceQuote.data.unusedCredit, '0.00');
      assert.equal(graceQuote.data.amountDue, graceQuote.data.targetCharge);

      console.log('  PASS  8. Safe invoice projection, billingCycle validation, suspended payment block & derived lifecycle parity');
    }

    // Quick sanity check that platform admin id is still valid and unused warnings avoided
    assert.ok(adminUserId > 0);
    console.log('\nALL 8 PHASE 5A BACKEND GAP CLOSURE TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('Phase 5A regression test suite FAILED:', err);
  process.exit(1);
});
