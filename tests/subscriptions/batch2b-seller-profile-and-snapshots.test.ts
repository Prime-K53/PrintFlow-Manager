/**
 * Batch 2b: Platform Seller Profile & Immutable Invoice Snapshots
 * (PGlite + HTTP + Binary PDF Assertions)
 */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  voidPlatformInvoice,
} from '../../src/server/services/subscriptionService.ts';
import {
  assertSellerProfileCompleteForInvoicing,
  evaluateSellerProfileCompleteness,
  emptySellerProfile,
  normalizePaymentInstructions,
} from '../../src/server/services/platformSellerProfileService.ts';

function extractPdfText(buf: Buffer): string {
  const parts: string[] = [];
  let offset = 0;
  while (true) {
    const start = buf.indexOf('stream', offset);
    if (start === -1) break;
    let dataStart = start + 6;
    if (buf[dataStart] === 0x0d && buf[dataStart + 1] === 0x0a) dataStart += 2;
    else if (buf[dataStart] === 0x0a) dataStart += 1;
    const end = buf.indexOf('endstream', dataStart);
    if (end === -1) break;
    try {
      const inflated = inflateSync(buf.subarray(dataStart, end));
      parts.push(inflated.toString('latin1'));
    } catch {
      // Ignore non-deflate streams
    }
    offset = end + 9;
  }
  const raw = parts.join('\n');
  const decoded: string[] = [];
  for (const m of raw.matchAll(/\[([\s\S]*?)\]\s*TJ/g)) {
    const inner = m[1];
    let text = '';
    for (const tok of inner.matchAll(/<([0-9A-Fa-f]+)>|\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
      if (tok[1]) text += Buffer.from(tok[1], 'hex').toString('latin1');
      else if (tok[2]) text += tok[2].replace(/\\([()\\])/g, '$1');
    }
    if (text) decoded.push(text);
  }
  for (const m of raw.matchAll(/<([0-9A-Fa-f]{2,})>\s*Tj/g)) {
    decoded.push(Buffer.from(m[1], 'hex').toString('latin1'));
  }
  for (const m of raw.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*Tj/g)) {
    decoded.push(m[1].replace(/\\([()\\])/g, '$1'));
  }
  return decoded.join(' ').replace(/\s+/g, ' ');
}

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
    return { status: r.status, text: r.text, data: r.json, headers: r.headers };
  };
  const fetchPdf = async (url: string) => {
    const res = await fetch(url, {
      headers: client.cookie ? { Cookie: client.cookie } : {},
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buffer };
  };
  return {
    get: (p: string) => req('GET', p),
    put: (p: string, b?: unknown) => req('PUT', p, b),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    fetchPdf,
  };
}

async function main() {
  console.log('Running Batch 2b: Seller Profile & Invoice Snapshots Suite...');

  // 0. Pure unit checks
  const emptyComp = evaluateSellerProfileCompleteness(emptySellerProfile());
  assert.equal(emptyComp.isComplete, false);
  assert.deepEqual(emptyComp.missingFields, [
    'legalName',
    'address',
    'phone',
    'email',
    'paymentInstructions',
  ]);
  assert.throws(
    () => assertSellerProfileCompleteForInvoicing(emptySellerProfile()),
    (err: any) => err.statusCode === 409 && err.code === 'SELLER_PROFILE_INCOMPLETE'
  );
  assert.throws(
    () =>
      normalizePaymentInstructions({
        bank: [{ bankName: 'Only Name', accountName: '', accountNumber: '' }],
      }),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_INSTRUCTIONS'
  );
  assert.throws(
    () =>
      normalizePaymentInstructions({
        mobileMoney: [{ provider: 'Airtel Money', number: '' }],
      }),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_PAYMENT_INSTRUCTIONS'
  );
  console.log('  PASS  0. Pure seller profile completeness & payment-instruction validation checks');

  const srv = await startTestServer();
  try {
    const adminSession = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminSession.client, adminSession.csrfToken);
    const anon = wrapClient(createCookieClient(srv.baseUrl));

    const adminMe = await admin.get('/api/auth/status');
    const adminUserId = Number(adminMe.data?.user?.id);
    assert.ok(adminUserId > 0);
    await srv.db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Batch 2b test')
    );

    // Register Tenant A (non-platform admin)
    const tenantA = wrapClient(createCookieClient(srv.baseUrl));
    const regA = await tenantA.post('/api/auth/register', {
      companyName: 'Snapshot Print Co',
      username: 'snap_owner',
      password: 'SnapOwner#2026',
      displayName: 'Snap Owner',
      email: 'owner@snapprint.example',
    });
    assert.equal(regA.status, 201);
    const loginA = await tenantA.post('/api/auth/login', {
      identifier: 'snap_owner',
      password: 'SnapOwner#2026',
    });
    assert.equal(loginA.status, 200);
    const tenantAId = Number(loginA.data?.activeCompany?.id);

    await srv.db.withSystemDb(async tx => {
      await tx.query(
        `UPDATE companies
            SET legal_name = 'Snapshot Print Co Limited',
                address = '10 Original Road',
                city_state_zip = 'Blantyre',
                phone = '+265 888 100 200',
                email = 'ap@snapprint.example',
                tax_id_ein = 'TPIN-CUST-ORIG'
          WHERE id = $1`,
        [tenantAId]
      );
      await tx.query(
        `UPDATE subscription_plans
            SET monthly_price = 45000.00,
                annual_price = 480000.00
          WHERE slug = 'silver'`
      );
      await tx.query(
        `UPDATE subscriptions
            SET status = 'active',
                plan_id = (SELECT id FROM subscription_plans WHERE slug = 'silver'),
                billing_cycle = 'monthly',
                current_period_start = NOW() - INTERVAL '10 days',
                current_period_end = NOW() + INTERVAL '20 days'
          WHERE company_id = $1`,
        [tenantAId]
      );
    });

    // 1. Auth checks on seller-profile endpoints
    assert.equal((await anon.get('/api/platform/seller-profile')).status, 401);
    assert.equal((await anon.put('/api/platform/seller-profile', {})).status, 401);
    assert.equal((await tenantA.get('/api/platform/seller-profile')).status, 403);
    assert.equal((await tenantA.put('/api/platform/seller-profile', {})).status, 403);
    console.log('  PASS  1. Seller profile endpoints enforce 401 (anon) and 403 (non-platform-admin)');

    // 2. Empty initial state (no seeded/invented values)
    const initial = await admin.get('/api/platform/seller-profile');
    assert.equal(initial.status, 200);
    assert.equal(initial.data.profile.legalName, null);
    assert.equal(initial.data.profile.address, null);
    assert.equal(initial.data.profile.phone, null);
    assert.equal(initial.data.profile.email, null);
    assert.equal(initial.data.profile.website, null);
    assert.equal(initial.data.profile.tpin, null);
    assert.deepEqual(initial.data.profile.paymentInstructions, { bank: [], mobileMoney: [] });
    assert.equal(initial.data.completeness.isComplete, false);
    assert.equal(initial.data.legacyInvoicesWithoutSnapshotCount, 0);
    console.log('  PASS  2. Migration 0177 leaves platform_seller_profiles empty with zero seeded values');

    // 2b. Hardening: non-object bodies (including arrays) and non-string field values -> 400
    for (const badBody of [[], 'not-an-object', 123, null, true]) {
      const r = await admin.put('/api/platform/seller-profile', badBody);
      assert.equal(r.status, 400, `Non-object body ${JSON.stringify(badBody)} must be rejected with 400`);
    }
    for (const badFields of [
      { legalName: 123 },
      { address: ['1 Street'] },
      { phone: { number: '0999' } },
      { email: true },
      { website: 42 },
      { tpin: null },
    ]) {
      const r = await admin.put('/api/platform/seller-profile', badFields);
      assert.equal(r.status, 400, `Non-string field body ${JSON.stringify(badFields)} must be rejected with 400`);
      assert.equal(r.data.code, 'INVALID_SELLER_PROFILE');
    }
    const afterInvalid = await admin.get('/api/platform/seller-profile');
    assert.equal(afterInvalid.status, 200);
    assert.equal(afterInvalid.data.profile.legalName, null);
    assert.equal(afterInvalid.data.profile.updatedBy, null);
    console.log('  PASS  2b. Seller profile rejects non-object bodies (incl. []) and non-string field values with 400');

    // 3. New invoice creation blocked until required seller fields are set
    const blockedHttp = await tenantA.post('/api/subscriptions/invoices', {
      invoiceType: 'renewal',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(blockedHttp.status, 409);
    assert.equal(blockedHttp.data.code, 'SELLER_PROFILE_INCOMPLETE');
    assert.match(blockedHttp.data.error, /Legal name/i);
    assert.match(blockedHttp.data.error, /Payment instructions/i);

    await assert.rejects(
      async () =>
        srv.db.withSystemDb(async tx => {
          const sub = await getCompanySubscription(tx, tenantAId);
          const silver = await getPlanBySlug(tx, 'silver');
          await createSubscriptionInvoice(tx, {
            companyId: tenantAId,
            subscriptionId: sub!.id,
            invoiceType: 'new',
            planId: silver!.id,
            billingCycle: 'monthly',
            subtotal: '45000.00',
            createdBy: adminUserId,
            actorScope: 'platform_admin',
          });
        }),
      (err: any) => err.statusCode === 409 && err.code === 'SELLER_PROFILE_INCOMPLETE'
    );
    console.log('  PASS  3. Invoice creation blocked (409 SELLER_PROFILE_INCOMPLETE) via HTTP & service');

    // 4. Input validation (bad email, unsafe website scheme, missing payment instructions)
    const badEmail = await admin.put('/api/platform/seller-profile', {
      legalName: 'Valid Legal Name',
      address: '1 Street',
      phone: '0999',
      email: 'not-an-email',
      paymentInstructions: { bank: [], mobileMoney: [] },
    });
    assert.equal(badEmail.status, 400);
    assert.equal(badEmail.data.code, 'INVALID_SELLER_EMAIL');

    const badSite = await admin.put('/api/platform/seller-profile', {
      legalName: 'Valid Legal Name',
      address: '1 Street',
      phone: '0999',
      email: 'ok@example.test',
      website: 'javascript:alert(1)',
      paymentInstructions: { bank: [], mobileMoney: [] },
    });
    assert.equal(badSite.status, 400);
    assert.equal(badSite.data.code, 'INVALID_SELLER_WEBSITE');

    // Partial save (missing payment instructions) succeeds as draft but keeps invoicing blocked
    const partialSave = await admin.put('/api/platform/seller-profile', {
      legalName: 'Original Seller Holdings Ltd',
      address: 'Plot 12, Area 3, Lilongwe',
      phone: '+265 1 700 100',
      email: 'billing@originalseller.test',
      paymentInstructions: { bank: [], mobileMoney: [] },
    });
    assert.equal(partialSave.status, 200);
    assert.equal(partialSave.data.completeness.isComplete, false);
    assert.deepEqual(partialSave.data.completeness.missingFields, ['paymentInstructions']);
    const stillBlocked = await tenantA.post('/api/subscriptions/invoices', {
      invoiceType: 'renewal',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(stillBlocked.status, 409);
    assert.equal(stillBlocked.data.code, 'SELLER_PROFILE_INCOMPLETE');
    console.log('  PASS  4. Validation rejects bad email/URL; missing payment instructions still blocks invoicing');

    // 5. Complete seller profile save & audit event
    const saved = await admin.put('/api/platform/seller-profile', {
      legalName: 'Original Seller Holdings Ltd',
      address: 'Plot 12, Area 3, Lilongwe',
      phone: '+265 1 700 100',
      email: 'billing@originalseller.test',
      website: 'https://originalseller.test',
      tpin: 'TPIN-SELLER-ORIG',
      paymentInstructions: {
        bank: [
          {
            bankName: 'First Capital Bank',
            accountName: 'Original Seller Holdings Ltd',
            accountNumber: '000123456789',
            branch: 'Lilongwe Main',
          },
        ],
        mobileMoney: [
          {
            provider: 'Airtel Money',
            accountName: 'Original Seller',
            number: '0999111222',
          },
        ],
      },
    });
    assert.equal(saved.status, 200);
    assert.equal(saved.data.completeness.isComplete, true);
    const auditCheck = await srv.db.withSystemDb(tx =>
      tx.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events WHERE event_type = 'SELLER_PROFILE_UPDATED'`
      )
    );
    assert.ok(Number(auditCheck.rows[0].cnt) >= 2);
    // Filter on content, not ordering: only the complete save matches.
    const completeAudit = await srv.db.withSystemDb(tx =>
      tx.query(
        `SELECT 1 FROM subscription_audit_events
          WHERE event_type = 'SELLER_PROFILE_UPDATED'
            AND new_state->>'legalName' = 'Original Seller Holdings Ltd'
            AND new_state->>'isComplete' = 'true'`
      )
    );
    assert.equal(completeAudit.rows.length, 1);
    console.log('  PASS  5. Complete seller profile saved and audited (SELLER_PROFILE_UPDATED)');

    // 6. Create invoice with frozen snapshot, then mutate ALL live records
    const { snapInv, voidInv, legacyInv } = await srv.db.withSystemDb(async tx => {
      const sub = await getCompanySubscription(tx, tenantAId);
      const silver = await getPlanBySlug(tx, 'silver');
      const created = await createSubscriptionInvoice(tx, {
        companyId: tenantAId,
        subscriptionId: sub!.id,
        invoiceType: 'renewal',
        planId: silver!.id,
        billingCycle: 'monthly',
        subtotal: '45000.00',
        notes: 'Snapshot immutability test',
        createdBy: adminUserId,
        actorScope: 'platform_admin',
      });
      await tx.query(
        `UPDATE subscription_invoices
            SET period_start = '2026-12-01T00:00:00Z',
                period_end = '2026-12-31T23:59:59Z'
          WHERE id = $1`,
        [created.id]
      );

      const toVoid = await createSubscriptionInvoice(tx, {
        companyId: tenantAId,
        subscriptionId: sub!.id,
        invoiceType: 'renewal',
        planId: silver!.id,
        billingCycle: 'monthly',
        subtotal: '45000.00',
        createdBy: adminUserId,
        actorScope: 'platform_admin',
      });
      await voidPlatformInvoice(tx, {
        invoiceId: toVoid.id,
        reason: 'Void test suppresses payment instructions',
        actor: { userId: adminUserId, username: 'admin' },
      });

      // Legacy invoice inserted WITHOUT snapshot columns
      const legRes = await tx.query<any>(
        `INSERT INTO subscription_invoices (
           company_id, subscription_id, invoice_number, invoice_type, plan_id,
           billing_cycle, currency, subtotal, proration_credit, total_amount,
           status, due_at, notes
         ) VALUES (
           $1, $2, 'SUB-LEGACY-0001', 'renewal', $3,
           'monthly', 'MWK', 30000.00, 0.00, 30000.00,
           'open', NOW() + INTERVAL '7 days', 'Legacy pre-Batch-2b invoice'
         )
         RETURNING *`,
        [tenantAId, sub!.id, silver!.id]
      );

      return { snapInv: created, voidInv: toVoid, legacyInv: legRes.rows[0] };
    });

    assert.equal(Number(snapInv.snapshot_version), 1);
    assert.equal(snapInv.seller_snapshot.legalName, 'Original Seller Holdings Ltd');
    assert.equal(snapInv.customer_snapshot.legalName, 'Snapshot Print Co Limited');
    assert.match(String(snapInv.line_description_snapshot), /Subscription renewal/i);

    // Mutate live seller profile, live customer record, and live plan display name + price
    await admin.put('/api/platform/seller-profile', {
      legalName: 'MUTATED SELLER NAME CORP',
      address: '999 Mutated Avenue',
      phone: '+265 999 999 999',
      email: 'mutated@seller.test',
      website: 'https://mutated-seller.test',
      tpin: 'TPIN-MUTATED-999',
      paymentInstructions: {
        bank: [
          {
            bankName: 'MUTATED BANK',
            accountName: 'MUTATED SELLER NAME CORP',
            accountNumber: '999999999999',
          },
        ],
        mobileMoney: [],
      },
    });
    await srv.db.withSystemDb(async tx => {
      await tx.query(
        `UPDATE companies
            SET legal_name = 'MUTATED CUSTOMER LTD',
                address = '888 Changed Street',
                email = 'changed@cust.test',
                tax_id_ein = 'TPIN-CUST-MUTATED'
          WHERE id = $1`,
        [tenantAId]
      );
      await tx.query(
        `UPDATE subscription_plans
            SET display_name = 'MUTATED PLAN NAME',
                monthly_price = 999999.00
          WHERE slug = 'silver'`
      );
    });

    // Verify PDF of snapshotted invoice uses FROZEN values only
    const snapPdf = await tenantA.fetchPdf(
      `${srv.baseUrl}/api/subscriptions/invoices/${snapInv.id}/pdf`
    );
    assert.equal(snapPdf.status, 200);
    const snapText = extractPdfText(snapPdf.buffer);
    // Positive control for the absence checks in steps 7 and 8.
    assert.ok(snapText.includes('PAYMENT INSTRUCTIONS'), 'Heading not found');
    assert.ok(snapText.includes('Original Seller Holdings Ltd'), 'Missing frozen seller legal name');
    assert.ok(snapText.includes('Plot 12, Area 3, Lilongwe'), 'Missing frozen seller address');
    assert.ok(snapText.includes('+265 1 700 100'), 'Missing frozen seller phone');
    assert.ok(snapText.includes('billing@originalseller.test'), 'Missing frozen seller email');
    assert.ok(snapText.includes('originalseller.test'), 'Missing frozen seller website');
    assert.ok(snapText.includes('TPIN-SELLER-ORIG'), 'Missing frozen seller TPIN');
    assert.ok(snapText.includes('First Capital Bank'), 'Missing frozen bank name');
    assert.ok(snapText.includes('000123456789'), 'Missing frozen bank account number');
    assert.ok(snapText.includes('Airtel Money'), 'Missing frozen mobile money provider');
    assert.ok(snapText.includes('0999111222'), 'Missing frozen mobile money number');
    assert.ok(snapText.includes('Snapshot Print Co Limited'), 'Missing frozen customer legal name');
    assert.ok(snapText.includes('10 Original Road'), 'Missing frozen customer address');
    assert.ok(snapText.includes('ap@snapprint.example'), 'Missing frozen customer email');
    assert.ok(snapText.includes('TPIN-CUST-ORIG'), 'Missing frozen customer TPIN');
    assert.ok(snapText.includes('K 45,000.00'), 'Missing stored invoice total');
    assert.ok(!snapText.includes('MUTATED'), 'PDF leaked mutated live seller/customer/plan data!');
    assert.ok(!snapText.includes('999,999'), 'PDF leaked mutated live plan price!');
    console.log('  PASS  6. Snapshotted PDF stays immutable after mutating live seller, customer & plan');

    // 7. Void invoice suppresses active Payment Instructions block
    const voidPdf = await tenantA.fetchPdf(
      `${srv.baseUrl}/api/subscriptions/invoices/${voidInv.id}/pdf`
    );
    assert.equal(voidPdf.status, 200);
    const voidText = extractPdfText(voidPdf.buffer);
    assert.ok(voidText.includes('DO NOT PAY'), 'Void invoice missing DO NOT PAY banner');
    assert.ok(!voidText.includes('000123456789'), 'Void PDF shows bank account');
    assert.ok(!voidText.includes('0999111222'), 'Void PDF shows mobile money');
    assert.ok(!voidText.includes('PAYMENT INSTRUCTIONS'), 'Void invoice must suppress active Payment Instructions');
    console.log('  PASS  7. Void invoice suppresses active Payment Instructions while showing VOID banner');

    // 8. Legacy invoice count & PDF never pulls live seller profile or live payment instructions
    const afterSummary = await admin.get('/api/platform/seller-profile');
    assert.equal(afterSummary.data.legacyInvoicesWithoutSnapshotCount, 1);

    const legacyPdf = await tenantA.fetchPdf(
      `${srv.baseUrl}/api/subscriptions/invoices/${legacyInv.id}/pdf`
    );
    assert.equal(legacyPdf.status, 200);
    const legacyText = extractPdfText(legacyPdf.buffer);
    assert.ok(legacyText.includes('SUB-LEGACY-0001'));
    assert.ok(!legacyText.includes('MUTATED SELLER NAME CORP'), 'Legacy PDF must NOT pull live seller profile');
    assert.ok(!legacyText.includes('MUTATED BANK'), 'Legacy PDF must NOT pull live bank details');
    assert.ok(!legacyText.includes('PAYMENT INSTRUCTIONS'), 'Legacy PDF must NOT show live payment instructions');
    console.log('  PASS  8. Legacy invoice count accurate (1) and legacy PDF omits live seller details');

    // 9. Migration 0178: trigger blocks snapshot column mutation once set; status/void still work
    for (const mutation of [
      `UPDATE subscription_invoices SET seller_snapshot = '{"legalName":"HACK"}'::jsonb WHERE id = $1`,
      `UPDATE subscription_invoices SET customer_snapshot = '{"legalName":"HACK"}'::jsonb WHERE id = $1`,
      `UPDATE subscription_invoices SET payment_instructions_snapshot = '{}'::jsonb WHERE id = $1`,
      `UPDATE subscription_invoices SET line_description_snapshot = 'HACK' WHERE id = $1`,
      `UPDATE subscription_invoices SET snapshot_version = 2 WHERE id = $1`,
      `UPDATE subscription_invoices SET snapshotted_at = NOW() WHERE id = $1`,
      `UPDATE subscription_invoices SET snapshot_version = NULL, seller_snapshot = NULL WHERE id = $1`,
    ]) {
      await assert.rejects(
        async () => srv.db.withSystemDb(tx => tx.query<any>(mutation, [snapInv.id])),
        (err: any) => /immutable/i.test(String(err?.message || err))
      );
    }

    await srv.db.withSystemDb(tx =>
      tx.query<any>(`UPDATE subscription_invoices SET status = 'pending_verification' WHERE id = $1`, [snapInv.id])
    );
    const afterStatus = await srv.db.withSystemDb(tx =>
      tx.query<any>(`SELECT status, snapshot_version, seller_snapshot FROM subscription_invoices WHERE id = $1`, [snapInv.id])
    );
    assert.equal(afterStatus.rows[0].status, 'pending_verification');
    assert.equal(Number(afterStatus.rows[0].snapshot_version), 1);
    assert.equal(afterStatus.rows[0].seller_snapshot.legalName, 'Original Seller Holdings Ltd');
    await srv.db.withSystemDb(tx =>
      tx.query<any>(`UPDATE subscription_invoices SET status = 'open' WHERE id = $1`, [snapInv.id])
    );

    await srv.db.withSystemDb(async tx => {
      const sub = await getCompanySubscription(tx, tenantAId);
      const silver = await getPlanBySlug(tx, 'silver');
      const inv = await createSubscriptionInvoice(tx, {
        companyId: tenantAId,
        subscriptionId: sub!.id,
        invoiceType: 'renewal',
        planId: silver!.id,
        billingCycle: 'monthly',
        subtotal: '45000.00',
        createdBy: adminUserId,
        actorScope: 'platform_admin',
      });
      await voidPlatformInvoice(tx, {
        invoiceId: inv.id,
        reason: 'Hardening test void',
        actor: { userId: adminUserId, username: 'admin' },
      });
      const row = await tx.query<any>(
        `SELECT status, snapshot_version, line_description_snapshot FROM subscription_invoices WHERE id = $1`,
        [inv.id]
      );
      assert.equal(row.rows[0].status, 'void');
      assert.equal(Number(row.rows[0].snapshot_version), 1);
      assert.match(String(row.rows[0].line_description_snapshot), /Subscription renewal/i);
    });

    // Legacy rows with all snapshot columns NULL may be snapshotted once, then are frozen
    await srv.db.withSystemDb(tx =>
      tx.query<any>(
        `UPDATE subscription_invoices
            SET seller_snapshot = '{"legalName":"Backfilled"}'::jsonb,
                snapshot_version = 1,
                snapshotted_at = NOW()
          WHERE id = $1`,
        [legacyInv.id]
      )
    );
    await assert.rejects(
      async () =>
        srv.db.withSystemDb(tx =>
          tx.query(
            `UPDATE subscription_invoices SET seller_snapshot = '{"legalName":"Changed"}'::jsonb WHERE id = $1`,
            [legacyInv.id]
          )
        ),
      (err: any) => /immutable/i.test(String(err?.message || err))
    );
    console.log('  PASS  9. Migration 0178 trigger blocks snapshot mutation; status change, voiding & one-time legacy snapshot work');

    console.log('ALL BATCH 2B SELLER PROFILE & SNAPSHOT TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
