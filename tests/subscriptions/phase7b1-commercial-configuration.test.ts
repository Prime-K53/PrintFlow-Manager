/**
 * Phase 7B.1: Commercial Configuration Regression Suite (PGlite + HTTP + PDF)
 *
 * Covers:
 *   1. Unconfigured (0.00) vs quote-only (diamond) vs configured plans (pricingStatus, isFreePlan=false, supportedBillingCycles)
 *   2. Initial GET /api/platform/commercial-readiness fails closed (commercialActivationReady=false, operationalLaunchReady=false)
 *   3. RBAC: anonymous (401) and non-platform-admin company owner/admin (403) cannot read readiness or mutate plans/seller profile
 *   4. Silver & Gold explicit MWK pricing config, 10x annual rule, optional reason & features diff in immutable PLAN_UPDATED audit
 *   5. Diamond quote-only enforcement (blocks disabling with 0.00 price -> 409; blocks disabling without reason -> 400; allows only with explicit positive prices + reason)
 *   6. Public catalogue (GET /api/subscriptions/plans) and billing invoice creation share authoritative plan price and plan currency
 *   7. Incomplete/missing seller profile blocks invoice issuance (409 SELLER_PROFILE_INCOMPLETE); email/website invalid state flagged by evaluator
 *   8. Seller profile update validates optional reason, records SELLER_PROFILE_UPDATED audit history (returned via GET /api/platform/seller-profile with invoiceConfig), and rejects non-string reason
 *   9. Historical invoice snapshots and PDFs remain immutable after both plan price changes and seller profile changes
 *  10. Commercial activation turns true only after Silver, Gold, Diamond model, and Seller Profile are configured with zero ineligible invoices, while operationalLaunchReady stays false and status is 'configuration_ready_pending_verification'
 */
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  createStandardSubscriptionInvoice,
  getCompanySubscription,
  getPlanBySlug,
  grantPlatformAdmin,
  setSubscriptionPlanActive,
} from '../../src/server/services/subscriptionService.ts';
import {
  emptySellerProfile,
  evaluateSellerProfileCompleteness,
  getInvoiceConfigurationSummary,
  validateSellerProfileReason,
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
    let text = '';
    for (const tok of m[1].matchAll(/<([0-9A-Fa-f]+)>|\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)) {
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
    patch: (p: string, b?: unknown) => req('PATCH', p, b),
    fetchPdf,
  };
}

async function main() {
  console.log('Running Phase 7B.1: Commercial Configuration Regression Suite...');

  // 0. Pure unit checks (no DB)
  const invCfg = getInvoiceConfigurationSummary();
  assert.equal(invCfg.currency, 'MWK');
  assert.equal(invCfg.invoiceNumberFormat, 'SUB-YYYYMMDD-XXXXXX');
  assert.equal(invCfg.taxTreatmentStatus, 'pending_business_confirmation');
  assert.equal(invCfg.snapshotProtection, 'immutable_after_issuance');
  assert.equal(invCfg.dueDaysDefault, 7);

  const invalidComp = evaluateSellerProfileCompleteness({
    ...emptySellerProfile(),
    legalName: 'Test Entity Ltd',
    address: 'Plot 1',
    phone: '+265 1 000 000',
    email: 'invalid-email-value',
    website: 'javascript:alert(1)',
    paymentInstructions: {
      bank: [{ bankName: 'Test Bank', accountName: 'Test Entity Ltd', accountNumber: '123456' }],
      mobileMoney: [],
    },
  });
  assert.equal(invalidComp.isComplete, false);
  assert.deepEqual(invalidComp.missingFields, []);
  assert.deepEqual(invalidComp.invalidFields, ['email', 'website']);
  assert.ok((invalidComp.invalidLabels || []).length === 2);

  assert.equal(validateSellerProfileReason(undefined), null);
  assert.equal(validateSellerProfileReason('   '), null);
  assert.equal(validateSellerProfileReason('  Updated legal address  '), 'Updated legal address');
  assert.throws(
    () => validateSellerProfileReason(12345),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_SELLER_PROFILE'
  );
  assert.throws(
    () => validateSellerProfileReason('x'.repeat(501)),
    (err: any) => err.statusCode === 400 && err.code === 'INVALID_SELLER_PROFILE'
  );
  console.log('  PASS  0. Pure invoice config, invalid email/website detection & reason validation');

  const srv = await startTestServer();
  try {
    const adminSession = await loginAdmin(srv.baseUrl);
    const admin = wrapClient(adminSession.client, adminSession.csrfToken);
    const anon = wrapClient(createCookieClient(srv.baseUrl));

    const adminMe = await admin.get('/api/auth/status');
    const adminUserId = Number(adminMe.data?.user?.id);
    assert.ok(adminUserId > 0);
    await srv.db.withSystemDb(tx =>
      grantPlatformAdmin(tx, { userId: adminUserId, username: 'admin' }, adminUserId, 'Phase 7B.1 test')
    );

    // Register a non-platform-admin company owner
    const tenant = wrapClient(createCookieClient(srv.baseUrl));
    const reg = await tenant.post('/api/auth/register', {
      companyName: 'Config Test Print Co',
      username: 'cfg_owner',
      password: 'CfgOwner#2026',
      displayName: 'Config Owner',
      email: 'owner@cfgtest.example',
    });
    assert.equal(reg.status, 201);
    const login = await tenant.post('/api/auth/login', {
      identifier: 'cfg_owner',
      password: 'CfgOwner#2026',
    });
    assert.equal(login.status, 200);
    const tenantId = Number(login.data?.activeCompany?.id);
    assert.ok(tenantId > 0);

    // 1. Default unconfigured state & fail-closed commercial readiness
    const initialPlansRes = await admin.get('/api/platform/plans');
    assert.equal(initialPlansRes.status, 200);
    const bySlug = new Map<string, any>(initialPlansRes.data.plans.map((p: any) => [p.slug, p]));
    const silverInit = bySlug.get('silver');
    const goldInit = bySlug.get('gold');
    const diamondInit = bySlug.get('diamond');
    assert.ok(silverInit && goldInit && diamondInit);

    assert.equal(silverInit.pricingStatus, 'unconfigured');
    assert.equal(silverInit.isFreePlan, false);
    assert.deepEqual(silverInit.supportedBillingCycles, ['monthly', 'annual']);
    assert.equal(goldInit.pricingStatus, 'unconfigured');
    assert.equal(goldInit.isFreePlan, false);
    assert.equal(diamondInit.isQuoteOnly, true);
    assert.equal(diamondInit.pricingStatus, 'quote_only');
    assert.equal(diamondInit.isFreePlan, false);
    assert.deepEqual(diamondInit.supportedBillingCycles, ['custom']);

    const initialReadinessRes = await admin.get('/api/platform/commercial-readiness');
    assert.equal(initialReadinessRes.status, 200);
    assert.equal(initialReadinessRes.data.commercialActivationReady, false);
    assert.equal(initialReadinessRes.data.operationalLaunchReady, false);
    assert.equal(initialReadinessRes.data.status, 'blocked');
    const initChecks = new Map<string, any>(initialReadinessRes.data.checks.map((c: any) => [c.id, c]));
    assert.equal(initChecks.get('silver_pricing')?.status, 'blocked');
    assert.equal(initChecks.get('gold_pricing')?.status, 'blocked');
    assert.equal(initChecks.get('diamond_model')?.status, 'ready');
    assert.equal(initChecks.get('seller_profile')?.status, 'blocked');
    assert.equal(initChecks.get('tax_compliance_confirmation')?.status, 'pending_verification');
    assert.equal(initChecks.get('pg16_acceptance')?.status, 'pending_verification');

    const overviewInit = await admin.get('/api/platform/subscriptions/overview');
    assert.equal(overviewInit.status, 200);
    assert.equal(overviewInit.data.commercialReadiness.commercialActivationReady, false);
    assert.equal(overviewInit.data.commercialReadiness.operationalLaunchReady, false);
    console.log('  PASS  1. Initial unconfigured plans distinguished from free plans; readiness fails closed');

    // 2. RBAC: anonymous (401) and non-platform-admin company owner (403)
    assert.equal((await anon.get('/api/platform/commercial-readiness')).status, 401);
    assert.equal((await tenant.get('/api/platform/commercial-readiness')).status, 403);
    assert.equal((await tenant.patch(`/api/platform/plans/${silverInit.id}`, {
      monthlyPrice: '10000.00',
      annualPrice: '100000.00',
    })).status, 403);
    assert.equal((await tenant.put('/api/platform/seller-profile', {
      legalName: 'Unauthorized Co',
    })).status, 403);
    assert.equal((await anon.put('/api/platform/seller-profile', {
      legalName: 'Anon Co',
    })).status, 401);
    console.log('  PASS  2. RBAC blocks anon (401) and company owner (403) from commercial config endpoints');

    // 3. Incomplete seller profile blocks invoice issuance even once Silver is priced
    // (Use neutral synthetic test figures — NOT commercial pricing!)
    const priceSilver = await admin.patch(`/api/platform/plans/${silverInit.id}`, {
      monthlyPrice: '12345.00',
      annualPrice: '123450.00',
      reason: 'Synthetic test fixture rate for Phase 7B.1 verification',
    });
    assert.equal(priceSilver.status, 200);
    assert.equal(priceSilver.data.plan.pricingStatus, 'configured');
    assert.equal(priceSilver.data.plan.isFreePlan, false);

    // Check audit record includes pricingStatus, isFreePlan, features, and reason
    const silverAuditRes = await srv.db.withSystemDb(tx =>
      tx.query<any>(
        `SELECT event_type, reason, previous_state, new_state, actor_user_id
           FROM subscription_audit_events
          WHERE event_type = 'PLAN_UPDATED' AND entity_id = $1
          ORDER BY id DESC LIMIT 1`,
        [silverInit.id]
      )
    );
    assert.equal(silverAuditRes.rows.length, 1);
    const silverAudit = silverAuditRes.rows[0];
    assert.equal(Number(silverAudit.actor_user_id), adminUserId);
    assert.equal(silverAudit.reason, 'Synthetic test fixture rate for Phase 7B.1 verification');
    assert.equal(silverAudit.previous_state.pricingStatus, 'unconfigured');
    assert.equal(silverAudit.new_state.pricingStatus, 'configured');
    assert.equal(silverAudit.new_state.isFreePlan, false);
    assert.ok(silverAudit.previous_state.features && typeof silverAudit.previous_state.features === 'object');
    assert.ok(silverAudit.new_state.features && typeof silverAudit.new_state.features === 'object');

    // Invoice creation still fails closed because seller profile is incomplete
    const blockedInv = await tenant.post('/api/subscriptions/invoices', {
      invoiceType: 'new',
      planSlug: 'silver',
      billingCycle: 'monthly',
    });
    assert.equal(blockedInv.status, 409);
    assert.equal(blockedInv.data.code, 'SELLER_PROFILE_INCOMPLETE');
    console.log('  PASS  3. Silver test price updates audit history (incl. features/pricingStatus); incomplete seller blocks invoicing');

    // 4. Diamond quote-only enforcement
    const diamondZeroExit = await admin.patch(`/api/platform/plans/${diamondInit.id}`, {
      isQuoteOnly: false,
      monthlyPrice: '0.00',
      annualPrice: '0.00',
      reason: 'Attempting invalid exit from quote-only',
    });
    assert.equal(diamondZeroExit.status, 409);
    assert.equal(diamondZeroExit.data.code, 'QUOTE_ONLY_REQUIRES_EXPLICIT_PRICE');

    const diamondNoReasonExit = await admin.patch(`/api/platform/plans/${diamondInit.id}`, {
      isQuoteOnly: false,
      monthlyPrice: '99999.00',
      annualPrice: '999990.00',
    });
    assert.equal(diamondNoReasonExit.status, 400);
    assert.equal(diamondNoReasonExit.data.code, 'REASON_REQUIRED');

    // Confirm Diamond is still quote-only after rejected attempts
    const diamondStill = await srv.db.withSystemDb(tx => getPlanBySlug(tx, 'diamond'));
    assert.equal(diamondStill?.isQuoteOnly, true);
    assert.equal(diamondStill?.pricingStatus, 'quote_only');

    // Valid exit requires explicit positive price + reason; then restore quote-only
    const diamondExitOk = await admin.patch(`/api/platform/plans/${diamondInit.id}`, {
      isQuoteOnly: false,
      monthlyPrice: '99999.00',
      annualPrice: '999990.00',
      reason: 'Temporary test verification of explicit quote-only exit',
    });
    assert.equal(diamondExitOk.status, 200);
    assert.equal(diamondExitOk.data.plan.isQuoteOnly, false);
    assert.equal(diamondExitOk.data.plan.pricingStatus, 'configured');

    const diamondRestore = await admin.patch(`/api/platform/plans/${diamondInit.id}`, {
      isQuoteOnly: true,
      monthlyPrice: '0.00',
      annualPrice: '0.00',
      reason: 'Restoring Diamond to quotation-only mode after test',
    });
    assert.equal(diamondRestore.status, 200);
    assert.equal(diamondRestore.data.plan.isQuoteOnly, true);
    assert.equal(diamondRestore.data.plan.pricingStatus, 'quote_only');
    console.log('  PASS  4. Diamond quote-only enforcement blocks 0.00 and reasonless exits');

    // 5. Complete Gold pricing (synthetic test figure) & verify still blocked by missing seller profile
    const priceGold = await admin.patch(`/api/platform/plans/${goldInit.id}`, {
      monthlyPrice: '24690.00',
      annualPrice: '246900.00',
      reason: 'Synthetic test fixture rate for Gold verification',
    });
    assert.equal(priceGold.status, 200);
    assert.equal(priceGold.data.plan.pricingStatus, 'configured');

    const readinessAfterPrices = await admin.get('/api/platform/commercial-readiness');
    assert.equal(readinessAfterPrices.data.commercialActivationReady, false);
    const checksAfterPrices = new Map<string, any>(
      readinessAfterPrices.data.checks.map((c: any) => [c.id, c])
    );
    assert.equal(checksAfterPrices.get('silver_pricing')?.status, 'ready');
    assert.equal(checksAfterPrices.get('gold_pricing')?.status, 'ready');
    assert.equal(checksAfterPrices.get('seller_profile')?.status, 'blocked');

    // 6. Seller profile reason validation, audit history, and invoiceConfig exposure
    const badReasonRes = await admin.put('/api/platform/seller-profile', {
      legalName: 'Bad Reason Co',
      reason: 9999,
    });
    assert.equal(badReasonRes.status, 400);
    assert.equal(badReasonRes.data.code, 'INVALID_SELLER_PROFILE');

    const sellerSave1 = await admin.put('/api/platform/seller-profile', {
      legalName: 'Test Fixture Seller V1 Ltd',
      address: 'Plot 10, Test Industrial Area',
      phone: '+265 1 000 111',
      email: 'billing-v1@testfixture.invalid',
      website: 'https://testfixture.invalid',
      tpin: 'TEST-TPIN-001',
      paymentInstructions: {
        bank: [
          {
            bankName: 'Test Fixture Bank',
            accountName: 'Test Fixture Seller V1 Ltd',
            accountNumber: '000000111222',
            branch: 'Test Main',
          },
        ],
        mobileMoney: [],
      },
      reason: 'Initial synthetic seller profile for Phase 7B.1 test',
    });
    assert.equal(sellerSave1.status, 200);
    assert.equal(sellerSave1.data.completeness.isComplete, true);
    assert.equal(sellerSave1.data.invoiceConfig.currency, 'MWK');
    assert.equal(sellerSave1.data.invoiceConfig.invoiceNumberFormat, 'SUB-YYYYMMDD-XXXXXX');
    assert.equal(sellerSave1.data.invoiceConfig.taxTreatmentStatus, 'pending_business_confirmation');
    assert.ok(Array.isArray(sellerSave1.data.auditEvents) && sellerSave1.data.auditEvents.length >= 1);
    assert.equal(
      sellerSave1.data.auditEvents[0].reason,
      'Initial synthetic seller profile for Phase 7B.1 test'
    );
    assert.equal(Number(sellerSave1.data.auditEvents[0].actor_user_id), adminUserId);
    console.log('  PASS  5-6. Seller profile reason validation, invoiceConfig, and auditEvents verified');

    // 7. Public catalogue matches authoritative invoice amount & currency
    const pubPlansRes = await anon.get('/api/subscriptions/plans');
    assert.equal(pubPlansRes.status, 200);
    const pubSilver = pubPlansRes.data.plans.find((p: any) => p.slug === 'silver');
    assert.ok(pubSilver);
    assert.equal(pubSilver.monthlyPrice, '12345.00');
    assert.equal(pubSilver.currency, 'MWK');
    assert.equal(pubSilver.pricingStatus, 'configured');
    assert.equal(pubSilver.isFreePlan, false);
    assert.deepEqual(pubSilver.supportedBillingCycles, ['monthly', 'annual']);

    const { invoice: issuedInvoice } = await srv.db.withSystemDb(async tx => {
      const sub = await getCompanySubscription(tx, tenantId);
      assert.ok(sub);
      return createStandardSubscriptionInvoice(tx, {
        companyId: tenantId,
        invoiceType: 'new',
        planSlug: 'silver',
        billingCycle: 'monthly',
        createdBy: adminUserId,
        actorScope: 'platform_admin',
      });
    });
    assert.equal(String(issuedInvoice.total_amount), '12345.00');
    assert.equal(issuedInvoice.currency, 'MWK');
    assert.match(String(issuedInvoice.invoice_number), /^SUB-\d{8}-[0-9A-F]{6}$/);
    assert.equal(issuedInvoice.seller_snapshot.legalName, 'Test Fixture Seller V1 Ltd');
    console.log('  PASS  7. Public catalogue and issued invoice share authoritative price, currency & number format');

    // 8. Subsequent price AND seller profile changes do NOT rewrite historical invoice or PDF
    const future35Days = new Date(Date.now() + 35 * 24 * 60 * 60 * 1000).toISOString();
    const priceSilverV2 = await admin.patch(`/api/platform/plans/${silverInit.id}`, {
      monthlyPrice: '54321.00',
      annualPrice: '543210.00',
      effectiveFrom: future35Days,
      reason: 'Price update v2 snapshot isolation check',
    });
    assert.equal(priceSilverV2.status, 200);

    const sellerSave2 = await admin.put('/api/platform/seller-profile', {
      legalName: 'Test Fixture Seller V2 Corp',
      address: 'Plot 20, Updated Area',
      phone: '+265 1 000 222',
      email: 'billing-v2@testfixture.invalid',
      website: 'https://testfixture-v2.invalid',
      tpin: 'TEST-TPIN-002',
      paymentInstructions: {
        bank: [
          {
            bankName: 'Updated Test Bank',
            accountName: 'Test Fixture Seller V2 Corp',
            accountNumber: '999999888777',
          },
        ],
        mobileMoney: [],
      },
      reason: 'Seller update v2 snapshot isolation check',
    });
    assert.equal(sellerSave2.status, 200);

    const reloadedInv = await srv.db.withSystemDb(tx =>
      tx.query<any>(`SELECT total_amount, currency, seller_snapshot FROM subscription_invoices WHERE id = $1`, [
        issuedInvoice.id,
      ])
    );
    assert.equal(String(reloadedInv.rows[0].total_amount), '12345.00');
    assert.equal(reloadedInv.rows[0].currency, 'MWK');
    assert.equal(reloadedInv.rows[0].seller_snapshot.legalName, 'Test Fixture Seller V1 Ltd');

    const pdfRes = await tenant.fetchPdf(
      `${srv.baseUrl}/api/subscriptions/invoices/${issuedInvoice.id}/pdf`
    );
    assert.equal(pdfRes.status, 200);
    const pdfText = extractPdfText(pdfRes.buffer);
    assert.ok(pdfText.includes('Test Fixture Seller V1 Ltd'), 'PDF must keep frozen V1 seller name');
    assert.ok(pdfText.includes('12,345.00'), 'PDF must keep frozen V1 invoice amount');
    assert.ok(!pdfText.includes('V2 Corp'), 'PDF leaked updated V2 seller name');
    assert.ok(!pdfText.includes('54,321.00'), 'PDF leaked updated V2 plan price');
    console.log('  PASS  8. Historical invoice snapshot and PDF remain immutable after plan & seller updates');

    // 9. Commercial activation readiness vs operational launch readiness distinction
    const readinessFinal = await admin.get('/api/platform/commercial-readiness');
    assert.equal(readinessFinal.status, 200);
    assert.equal(readinessFinal.data.commercialActivationReady, true);
    assert.equal(readinessFinal.data.operationalLaunchReady, false);
    assert.equal(readinessFinal.data.status, 'configuration_ready_pending_verification');
    const finalChecks = new Map<string, any>(
      readinessFinal.data.checks.map((c: any) => [c.id, c])
    );
    assert.equal(finalChecks.get('tax_compliance_confirmation')?.status, 'pending_verification');
    assert.equal(finalChecks.get('pg16_acceptance')?.status, 'pending_verification');
    assert.equal(finalChecks.get('evidence_storage')?.status, 'pending_verification');

    // Deactivating Silver causes commercial readiness to fail closed again
    await srv.db.withSystemDb(tx =>
      setSubscriptionPlanActive(tx, {
        planId: silverInit.id,
        isActive: false,
        reason: 'Fail-closed check',
        actor: { userId: adminUserId, username: 'admin' },
      })
    );
    const readinessInactive = await admin.get('/api/platform/commercial-readiness');
    assert.equal(readinessInactive.data.commercialActivationReady, false);
    assert.equal(readinessInactive.data.status, 'blocked');
    console.log('  PASS  9. Commercial readiness distinguishes config-ready from operational launch & fails closed on inactive Silver');

    console.log('ALL PHASE 7B.1 COMMERCIAL CONFIGURATION TESTS PASSED.');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
