/**
 * Batch 2: Subscription Invoice PDFs (PGlite + HTTP + Binary PDF Assertions)
 *
 * Verifies:
 *   1. Authorization:
 *      - Unauthenticated requests return 401 on both tenant and platform PDF routes
 *      - Non-billing-authority company user receives 403 on tenant PDF route
 *      - Non-platform-admin company owner receives 403 on platform PDF route
 *      - Cross-company download attempt returns 404 (RLS + company_id scoping)
 *      - Invalid invoiceId returns 400; nonexistent invoiceId returns 404
 *   2. Stored invoice figures & content (no tax lines, no live plan pricing):
 *      - Changing plan monthly_price / annual_price after invoice creation does NOT change the PDF
 *      - Seller config omits unconfigured legal name, address, phone, email, website, and tax ID
 *      - Customer details pulled from company row render in the PDF
 *      - Amounts formatted as K; no Tax line appears
 *   3. Status coverage:
 *      - open: OPEN status, Balance Due, Billing Period
 *      - paid: PAID status, Paid Date, Amount Paid, Balance Due K 0.00
 *      - void: VOID status, VOID watermark, VOID — DO NOT PAY banner, void reason in notes
 *      - upgrade_proration with proration_credit: Subtotal, Proration Credit, stored Total Amount
 *   4. Platform admin route downloads invoices across companies for all statuses
 */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  createSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  setBillingAdmin,
  voidPlatformInvoice,
} from '../../src/server/services/subscriptionService.ts';
import {
  buildSubscriptionSellerConfig,
  buildSubscriptionInvoicePdfModel,
} from '../../src/server/services/subscriptionInvoicePdfService.ts';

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
      // Ignore non-deflate streams (e.g. font metadata)
    }
    offset = end + 9;
  }
  const raw = parts.join('\n');
  // Decode @react-pdf/renderer hex-encoded TJ arrays ([<56> -7 <4f> ...] TJ),
  // standalone <hex> Tj strings, and literal (...) Tj strings.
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
  const fetchPdf = async (pathname: string) => {
    const res = await fetch(`${pathname}`, {
      headers: client.cookie ? { Cookie: client.cookie } : {},
    });
    const buffer = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buffer };
  };
  return {
    get: (p: string) => req('GET', p),
    post: (p: string, b?: unknown, h?: Record<string, string>) => req('POST', p, b, h),
    fetchPdf,
  };
}

async function main() {
  console.log('Running Batch 2: Subscription Invoice PDFs Suite...');

  // 0. Pure seller-config check: no unconfigured fields invented
  const sellerCfg = buildSubscriptionSellerConfig('K');
  assert.equal(sellerCfg.companyName, 'PrintFlow Manager');
  assert.equal(sellerCfg.legalName, undefined);
  assert.equal(sellerCfg.address, undefined);
  assert.equal(sellerCfg.phone, undefined);
  assert.equal(sellerCfg.email, undefined);
  assert.equal(sellerCfg.website, undefined);
  assert.equal(sellerCfg.ein, undefined);
  const sampleModel = buildSubscriptionInvoicePdfModel({
    id: 1,
    company_id: 1,
    subscription_id: 1,
    invoice_number: 'SUB-UNIT-1',
    invoice_type: 'renewal',
    billing_cycle: 'monthly',
    currency: 'MWK',
    subtotal: '12345.00',
    proration_credit: '0.00',
    total_amount: '12345.00',
    status: 'open',
    created_at: '2026-12-01T00:00:00.000Z',
    company_name: 'Unit Co',
  });
  assert.equal(sampleModel.data.currency, 'K');
  assert.equal(sampleModel.data.tax, 0);
  assert.equal(sampleModel.data.taxAmount, 0);
  assert.equal(sampleModel.data.amountPaid, 0);
  assert.equal(sampleModel.data.balanceDue, 12345);
  assert.equal(sampleModel.fileName, 'subscription-invoice-SUB-UNIT-1.pdf');
  console.log('  PASS  0. Seller config omits unconfigured details; mapper uses K and zero tax');

  const srv = await startTestServer();
  const db = srv.db;

  try {
    const adminAuth = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminAuth.client, adminAuth.csrfToken);

    const adminId = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(`SELECT id FROM users WHERE username = 'admin' LIMIT 1`);
      const id = Number(r.rows[0].id);
      await grantPlatformAdmin(tx, { userId: id, username: 'admin' }, id, 'Batch 2 test setup');
      await seedTestSellerProfile(tx, id);
      return id;
    });

    // Register Tenant A (Owner)
    const tenantAClient = wrapClient(createCookieClient(srv.baseUrl));
    const regA = await tenantAClient.post('/api/auth/register', {
      username: 'pdf_owner_a',
      email: 'pdf_owner_a@example.test',
      displayName: 'Owner A',
      password: 'StrongPassword!123',
      companyName: 'Alpha Print House Ltd',
    });
    assert.equal(regA.status, 201, regA.text);
    const loginA = await tenantAClient.post('/api/auth/login', {
      identifier: 'pdf_owner_a',
      password: 'StrongPassword!123',
    });
    assert.equal(loginA.status, 200, loginA.text);

    // Register Tenant B (Owner, different company)
    const tenantBClient = wrapClient(createCookieClient(srv.baseUrl));
    const regB = await tenantBClient.post('/api/auth/register', {
      username: 'pdf_owner_b',
      email: 'pdf_owner_b@example.test',
      displayName: 'Owner B',
      password: 'StrongPassword!123',
      companyName: 'Beta Press Ltd',
    });
    assert.equal(regB.status, 201, regB.text);
    const loginB = await tenantBClient.post('/api/auth/login', {
      identifier: 'pdf_owner_b',
      password: 'StrongPassword!123',
    });
    assert.equal(loginB.status, 200, loginB.text);

    // Set up Tenant A customer profile, regular non-billing user, delegated billing admin, and invoices
    const setup = await db.withSystemDb(async tx => {
      const aRes = await tx.query<{ company_id: number; id: number }>(
        `SELECT cm.company_id, u.id
           FROM users u JOIN company_memberships cm ON cm.user_id = u.id
          WHERE u.username = 'pdf_owner_a' LIMIT 1`
      );
      const companyA = Number(aRes.rows[0].company_id);
      const ownerA = Number(aRes.rows[0].id);

      await tx.query(
        `UPDATE companies
            SET legal_name = 'Alpha Print House Limited',
                address = 'Plot 77, Kamuzu Procession Road',
                city_state_zip = 'Lilongwe, Malawi',
                phone = '+265999111222',
                email = 'accounts@alphaprint.example',
                tax_id_ein = 'TPIN-77889900'
          WHERE id = $1`,
        [companyA]
      );

      // Non-billing-authority member in Tenant A
      const pwdCopy = await tx.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE id = $1`,
        [ownerA]
      );
      const viewerRes = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash)
         VALUES ('pdf_viewer_a', 'pdf_viewer_a@example.test', 'Viewer A', $1)
         RETURNING id`,
        [pwdCopy.rows[0].password_hash]
      );
      const viewerId = Number(viewerRes.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active, is_default)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE)`,
        [companyA, viewerId]
      );

      // Delegated billing admin in Tenant A
      const delegRes = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash)
         VALUES ('pdf_billing_a', 'pdf_billing_a@example.test', 'Billing Admin A', $1)
         RETURNING id`,
        [pwdCopy.rows[0].password_hash]
      );
      const billingAdminId = Number(delegRes.rows[0].id);
      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_active, is_default)
         VALUES ($1, $2, 'Read-Only', TRUE, TRUE)`,
        [companyA, billingAdminId]
      );
      await setBillingAdmin(tx, {
        companyId: companyA,
        targetUserId: billingAdminId,
        active: true,
        actor: {
          userId: ownerA,
          username: 'pdf_owner_a',
          scope: 'owner',
        },
      });

      const subA = await getCompanySubscription(tx, companyA);
      assert.ok(subA, 'Expected Tenant A subscription');
      const silverPlan = await getPlanBySlug(tx, 'silver');
      assert.ok(silverPlan, 'Expected silver plan');
      const goldPlan = await getPlanBySlug(tx, 'gold');
      assert.ok(goldPlan, 'Expected gold plan');

      // 1) Open invoice with stored price 45,000.00 (we will mutate plan price after!)
      const openInv = await createSubscriptionInvoice(tx, {
        companyId: companyA,
        subscriptionId: subA.id,
        invoiceType: 'renewal',
        planId: silverPlan.id,
        billingCycle: 'monthly',
        subtotal: '45000.00',
        prorationCredit: '0.00',
        notes: 'Stored renewal invoice note',
        metadata: { pricingSource: 'server', targetPlanSlug: 'silver' },
        createdBy: ownerA,
      });
      await tx.query(
        `UPDATE subscription_invoices
            SET period_start = '2026-12-01T00:00:00.000Z',
                period_end   = '2026-12-31T23:59:59.000Z',
                due_at       = '2026-12-08T00:00:00.000Z'
          WHERE id = $1`,
        [openInv.id]
      );

      // Mutate Silver plan's live price to prove PDF strictly uses stored invoice amounts
      await tx.query(
        `UPDATE subscription_plans SET monthly_price = 999999.00, annual_price = 8888888.00 WHERE id = $1`,
        [silverPlan.id]
      );

      // 2) Paid invoice
      const paidInv = await createSubscriptionInvoice(tx, {
        companyId: companyA,
        subscriptionId: subA.id,
        invoiceType: 'new',
        planId: silverPlan.id,
        billingCycle: 'annual',
        subtotal: '480000.00',
        prorationCredit: '0.00',
        metadata: { pricingSource: 'server', targetPlanSlug: 'silver' },
        createdBy: ownerA,
      });
      await tx.query(
        `UPDATE subscription_invoices
            SET status       = 'paid',
                period_start = '2026-01-01T00:00:00.000Z',
                period_end   = '2026-12-31T23:59:59.000Z',
                paid_at      = '2026-01-02T10:30:00.000Z'
          WHERE id = $1`,
        [paidInv.id]
      );

      // 3) Void invoice (via voidPlatformInvoice so audit + [VOIDED] note match real app)
      const voidTarget = await createSubscriptionInvoice(tx, {
        companyId: companyA,
        subscriptionId: subA.id,
        invoiceType: 'upgrade_proration',
        planId: goldPlan.id,
        billingCycle: 'monthly',
        subtotal: '120000.00',
        prorationCredit: '25000.00',
        notes: 'Initial upgrade quote',
        metadata: { pricingSource: 'server', targetPlanSlug: 'gold' },
        createdBy: ownerA,
      });
      const voided = await voidPlatformInvoice(tx, {
        invoiceId: Number(voidTarget.id),
        reason: 'Superseded by annual quote',
        actor: { userId: adminId, username: 'admin' },
      });

      return {
        companyA,
        openInv: { ...openInv, id: Number(openInv.id) },
        paidInv: { ...paidInv, id: Number(paidInv.id) },
        voidInv: { ...voided.invoice, id: Number(voided.invoice.id) },
      };
    });

    // Login non-billing viewer and delegated billing admin
    const viewerClient = wrapClient(createCookieClient(srv.baseUrl));
    const lv = await viewerClient.post('/api/auth/login', {
      identifier: 'pdf_viewer_a',
      password: 'StrongPassword!123',
    });
    assert.equal(lv.status, 200, lv.text);

    const billingClient = wrapClient(createCookieClient(srv.baseUrl));
    const lb = await billingClient.post('/api/auth/login', {
      identifier: 'pdf_billing_a',
      password: 'StrongPassword!123',
    });
    assert.equal(lb.status, 200, lb.text);

    // ─── Auth & Isolation Tests ──────────────────────────────────────────────
    const anon = wrapClient(createCookieClient(srv.baseUrl));
    const anonTenant = await anon.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.openInv.id}/pdf`);
    assert.equal(anonTenant.status, 401);
    const anonPlatform = await anon.fetchPdf(`${srv.baseUrl}/api/platform/invoices/${setup.openInv.id}/pdf`);
    assert.equal(anonPlatform.status, 401);
    console.log('  PASS  1. Unauthenticated requests rejected with 401');

    const viewerRes = await viewerClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.openInv.id}/pdf`);
    assert.equal(viewerRes.status, 403);
    console.log('  PASS  2. Non-billing-authority user denied (403) on tenant PDF route');

    const nonPlatformRes = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/platform/invoices/${setup.openInv.id}/pdf`);
    assert.equal(nonPlatformRes.status, 403);
    console.log('  PASS  3. Non-platform-admin denied (403) on platform PDF route');

    const crossCompanyRes = await tenantBClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.openInv.id}/pdf`);
    assert.equal(crossCompanyRes.status, 404);
    console.log('  PASS  4. Cross-company tenant denied (404) on Tenant A invoice PDF');

    const badIdRes = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/not-a-number/pdf`);
    assert.equal(badIdRes.status, 400);
    const missingIdRes = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/999999/pdf`);
    assert.equal(missingIdRes.status, 404);
    const missingPlatRes = await admin.fetchPdf(`${srv.baseUrl}/api/platform/invoices/999999/pdf`);
    assert.equal(missingPlatRes.status, 404);
    console.log('  PASS  5. Invalid ID returns 400 and missing invoice returns 404');

    // ─── OPEN invoice PDF (Owner + Delegated Billing Admin) ──────────────────
    const openPdf = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.openInv.id}/pdf`);
    assert.equal(openPdf.status, 200);
    assert.equal(openPdf.headers.get('content-type'), 'application/pdf');
    assert.match(openPdf.headers.get('content-disposition') || '', /^attachment; filename="subscription-invoice-/);
    assert.equal(openPdf.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(openPdf.headers.get('cache-control'), 'no-store');
    assert.equal(openPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');

    const openText = extractPdfText(openPdf.buffer);
    assert.ok(openText.includes(setup.openInv.invoice_number), 'Missing invoice number');
    assert.ok(openText.includes('SUBSCRIPTION INVOICE'), 'Missing title');
    assert.ok(openText.includes('PrintFlow Manager'), 'Missing seller name');
    assert.ok(openText.includes('Alpha Print House Limited'), 'Missing customer legal name');
    assert.ok(openText.includes('Plot 77, Kamuzu Procession Road'), 'Missing customer address');
    assert.ok(openText.includes('accounts@alphaprint.example'), 'Missing customer email');
    assert.ok(openText.includes('TPIN-77889900'), 'Missing customer tax ID');
    assert.ok(openText.includes('2026-12-01 to 2026-12-31'), 'Missing billing period');
    assert.ok(openText.includes('2026-12-08'), 'Missing due date');
    assert.ok(openText.includes('OPEN'), 'Missing OPEN status');
    assert.ok(openText.includes('K 45,000.00'), 'Missing stored K total');
    assert.ok(!openText.includes('999,999'), 'PDF must NOT use mutated live plan price');
    assert.ok(!/\bVAT\b|Tax \(/i.test(openText), 'PDF must NOT include tax lines');
    assert.ok(openText.includes('Stored renewal invoice note'), 'Missing invoice note');

    const delegPdf = await billingClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.openInv.id}/pdf`);
    assert.equal(delegPdf.status, 200);
    assert.equal(delegPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    console.log('  PASS  6. OPEN invoice PDF valid for owner & billing admin, stored figures only, no tax line');

    // ─── PAID invoice PDF ────────────────────────────────────────────────────
    const paidPdf = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.paidInv.id}/pdf`);
    assert.equal(paidPdf.status, 200);
    assert.equal(paidPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    const paidText = extractPdfText(paidPdf.buffer);
    assert.ok(paidText.includes(setup.paidInv.invoice_number), 'Missing paid invoice number');
    assert.ok(paidText.includes('PAID'), 'Missing PAID status');
    assert.ok(paidText.includes('2026-01-02'), 'Missing paid date');
    assert.ok(paidText.includes('Amount Paid'), 'Missing Amount Paid line');
    assert.ok(paidText.includes('K 480,000.00'), 'Missing paid K amount');
    assert.ok(paidText.includes('K 0.00'), 'Missing zero Balance Due on paid invoice');
    assert.ok(paidText.includes('2026-01-01 to 2026-12-31'), 'Missing annual billing period');
    console.log('  PASS  7. PAID invoice PDF includes PAID status, paid date, and K 0.00 balance');

    // ─── VOID invoice PDF (with proration credit & watermark) ────────────────
    const voidPdf = await tenantAClient.fetchPdf(`${srv.baseUrl}/api/subscriptions/invoices/${setup.voidInv.id}/pdf`);
    assert.equal(voidPdf.status, 200);
    assert.equal(voidPdf.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    const voidText = extractPdfText(voidPdf.buffer);
    assert.ok(voidText.includes(setup.voidInv.invoice_number), 'Missing void invoice number');
    assert.ok(voidText.includes('VOID'), 'Missing VOID watermark/status');
    assert.ok(voidText.includes('DO NOT PAY'), 'Missing VOID — DO NOT PAY banner');
    assert.ok(voidText.includes('Superseded by annual quote'), 'Missing void reason');
    assert.ok(voidText.includes('Proration Credit'), 'Missing Proration Credit label');
    assert.ok(voidText.includes('K 120,000.00'), 'Missing stored subtotal');
    assert.match(voidText, /-\s?K 25,000\.00/, 'Missing stored proration credit');
    assert.ok(voidText.includes('K 95,000.00'), 'Missing stored net total');
    console.log('  PASS  8. VOID invoice PDF shows VOID watermark, banner, reason, and proration credit');

    // ─── Platform Admin PDF route (cross-tenant access authorized) ───────────
    const platOpen = await admin.fetchPdf(`${srv.baseUrl}/api/platform/invoices/${setup.openInv.id}/pdf`);
    assert.equal(platOpen.status, 200);
    assert.equal(platOpen.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    assert.ok(extractPdfText(platOpen.buffer).includes(setup.openInv.invoice_number));

    const platVoid = await admin.fetchPdf(`${srv.baseUrl}/api/platform/invoices/${setup.voidInv.id}/pdf`);
    assert.equal(platVoid.status, 200);
    assert.equal(platVoid.buffer.subarray(0, 5).toString('utf8'), '%PDF-');
    assert.ok(extractPdfText(platVoid.buffer).includes('DO NOT PAY'));
    console.log('  PASS  9. Platform admin can download Tenant A invoice PDFs across statuses');

    console.log('ALL BATCH 2 INVOICE PDF TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
