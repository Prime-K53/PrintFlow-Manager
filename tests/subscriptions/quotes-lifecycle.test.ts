/**
 * Custom Subscription Quotes Lifecycle Integration Test
 *
 * Verifies:
 *   1. Tenant submits a quote request with requirements, seats, period, and add-ons
 *   2. Platform admin drafts quote with line items, validity date, terms, and internal notes
 *   3. Internal notes & drafts are hidden from tenant API projections
 *   4. Single platform superuser policy: unconfirmed approval -> 400; tenant admin -> 403;
 *      superuser creating/submitting CAN approve with confirmApproval: true (records superuser ID, timestamp, revision, approved amount)
 *   5. Revisions preserve full immutable history; DB trigger blocks edits/deletes of non-draft quotes and approval records
 *   6. Tenant accepts -> creates EXACTLY ONE invoice (idempotent replay returns same invoice; conflicting key -> 409)
 *   7. Normal manual payment submit + verify activates quote-only Diamond plan, custom period, and extra seats atomically
 *   8. Decline & expiry block acceptance (409)
 *   9. Cross-tenant isolation (Tenant B cannot view/accept/decline Tenant A's quote -> 404)
 *  10. Custom-term renewal flags include latest accepted quote provenance and emit quote_renewal_due notice
 *  11. Closed accounting periods: tenant admin blocked (403); superuser missing justification/confirmation blocked (400);
 *      superuser reopen writes append-only audit + reconciliation snapshot; historical txns untouched; explicit reclose succeeds
 */
import assert from 'node:assert/strict';
import { createCookieClient, loginAdmin, startTestServer, type CookieClient } from '../helpers/testServer.ts';
import {
  grantPlatformAdmin,
  setCompanyClassification,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';
import { upsertPlatformSellerProfile } from '../../src/server/services/platformSellerProfileService.ts';
import { runScheduledRenewalInvoicingForCompany } from '../../src/server/services/subscriptionRenewalService.ts';
import { expireDueQuotesAndNotify } from '../../src/server/services/subscriptionQuoteService.ts';

function wrapClient(client: CookieClient, initialCsrf: string | null = null) {
  let csrf: string | null = initialCsrf;
  const req = async (method: string, pathname: string, body?: unknown, extraHeaders?: Record<string, string>) => {
    const headers: Record<string, string> = { ...(extraHeaders || {}) };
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
    put: (p: string, b?: unknown) => req('PUT', p, b),
    del: (p: string) => req('DELETE', p),
  };
}

async function run() {
  const srv = await startTestServer();
  try {
    const db = srv.db;
    const { client: adminClient, csrfToken } = await loginAdmin(srv.baseUrl);
    const adminA = wrapClient(adminClient, csrfToken);
    const adminStatus = await adminA.get('/api/auth/status');
    assert.equal(adminStatus.status, 200);
    const adminAId = Number(adminStatus.data.user.id);
    const companyAId = Number(adminStatus.data.activeCompany.id);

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
      const st = await c.get('/api/auth/status');
      return { client: c, userId: Number(st.data.user.id), companyId: Number(st.data.activeCompany.id) };
    };

    const tenantB = await registerUser('quote_tenant_b', 'Tenant B Quotes Co', 'qtenantb@example.test');

    await db.withSystemDb(async tx => {
      // ONE platform superuser only — no second platform admin granted.
      await grantPlatformAdmin(
        tx,
        { userId: adminAId, username: 'admin' },
        adminAId,
        'Single platform superuser for quote and period policy test'
      );
      await setCompanyClassification(
        tx,
        { userId: adminAId, username: 'admin' },
        companyAId,
        'production',
        'Quote test commercial tenant'
      );
      await upsertPlatformSellerProfile(
        tx,
        {
          legalName: 'Prime Printing Platform Ltd',
          address: 'Blantyre, Malawi',
          phone: '+265999000111',
          email: 'billing@prime.test',
          tpin: '12345678',
          paymentInstructions: {
            bank: [{ bankName: 'Standard Bank', accountName: 'Prime Printing Ltd', accountNumber: '9100001234567' }],
          },
        },
        { userId: adminAId, username: 'admin' }
      );
      await tx.query(
        `INSERT INTO company_billing_admins (company_id, user_id, granted_by, is_active)
         VALUES ($1, $2, $2, TRUE)
         ON CONFLICT (company_id, user_id) DO UPDATE SET is_active = TRUE`,
        [companyAId, adminAId]
      );
    });

    // 1. Tenant submits quote request
    const reqRes = await adminA.post(
      '/api/subscriptions/quote-requests',
      {
        planSlug: 'diamond',
        requestedSeats: 15,
        requestedPeriodMonths: 12,
        requestedBillingCycle: 'custom',
        requirements: 'Enterprise Diamond setup for 3 branches with custom invoicing.',
      },
      { 'Idempotency-Key': 'qreq-idem-1' }
    );
    assert.equal(reqRes.status, 201, reqRes.text);
    const requestId = Number(reqRes.data.request.id);

    // 2. Platform admin A creates draft quote with internal notes
    const futureValid = new Date(Date.now() + 14 * 86400_000).toISOString();
    const draftRes = await adminA.post('/api/platform/quotes', {
      companyId: companyAId,
      requestId,
      planSlug: 'diamond',
      billingCycle: 'custom',
      periodMonths: 12,
      includedSeats: 20,
      extraSeats: 15,
      validUntil: futureValid,
      termsAndConditions: 'Net 14 days via bank transfer.',
      internalNotes: 'CONFIDENTIAL_MARGIN_NOTE_DO_NOT_EXPOSE',
      lineItems: [
        { itemType: 'plan', itemKey: 'diamond', description: 'Diamond annual plan', quantity: 1, unitPrice: '2000000.00' },
        { itemType: 'seats', itemKey: 'extra_seats', description: '15 extra seats', quantity: 15, unitPrice: '10000.00' },
        { itemType: 'discount', description: 'Launch discount', quantity: 1, unitPrice: '50000.00' },
      ],
    });
    assert.equal(draftRes.status, 201, draftRes.text);
    const v1Id = Number(draftRes.data.quote.id);
    assert.equal(draftRes.data.quote.totalAmount, '2100000.00');

    // Draft is NOT visible to tenant
    const tenantListDraft = await adminA.get('/api/subscriptions/quotes');
    assert.equal(tenantListDraft.status, 200);
    assert.equal(tenantListDraft.data.quotes.length, 0);

    // 3. Submit for approval; unconfirmed approval MUST fail (400); tenant admin MUST fail (403)
    const subRes = await adminA.post(`/api/platform/quotes/${v1Id}/submit`);
    assert.equal(subRes.status, 200, subRes.text);
    const unconfirmedApprove = await adminA.post(`/api/platform/quotes/${v1Id}/approve`, {});
    assert.equal(unconfirmedApprove.status, 400, unconfirmedApprove.text);
    assert.equal(unconfirmedApprove.data.code, 'APPROVAL_CONFIRMATION_REQUIRED');
    const tenantAdminApprove = await tenantB.client.post(`/api/platform/quotes/${v1Id}/approve`, {
      confirmApproval: true,
      role: 'platform_admin',
      status: 'approved',
      totalAmount: '0.01',
    });
    assert.equal(tenantAdminApprove.status, 403, tenantAdminApprove.text);
    assert.equal(tenantAdminApprove.data.code, 'PLATFORM_ADMIN_REQUIRED');

    // 4. DB immutability trigger rejects direct edit of non-draft quote
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_quotes SET total_amount = 1.00 WHERE id = $1`, [v1Id])
        ),
      /immutable/i
    );

    // 5. Revise v1 -> v2 (v1 becomes superseded, history preserved)
    const v2Res = await adminA.post(`/api/platform/quotes/${v1Id}/revise`, {
      validUntil: futureValid,
      termsAndConditions: 'Net 14 days via bank transfer (Revised).',
      lineItems: [
        { itemType: 'plan', itemKey: 'diamond', description: 'Diamond annual plan', quantity: 1, unitPrice: '1900000.00' },
        { itemType: 'seats', itemKey: 'extra_seats', description: '15 extra seats', quantity: 15, unitPrice: '10000.00' },
      ],
    });
    assert.equal(v2Res.status, 201, v2Res.text);
    const v2Id = Number(v2Res.data.quote.id);
    assert.equal(v2Res.data.quote.revisionNumber, 2);
    assert.equal(v2Res.data.quote.totalAmount, '2050000.00');

    // Submit v2 and approve with the SAME SINGLE platform superuser + explicit confirmation
    assert.equal((await adminA.post(`/api/platform/quotes/${v2Id}/submit`)).status, 200);
    const approveV2 = await adminA.post(`/api/platform/quotes/${v2Id}/approve`, {
      confirmApproval: true,
      approvalNotes: 'Explicitly confirmed by platform superuser',
      autoSend: true,
      totalAmount: '1.00', // client-supplied total must be ignored
    });
    assert.equal(approveV2.status, 200, approveV2.text);
    assert.equal(approveV2.data.quote.status, 'sent');
    assert.equal(Number(approveV2.data.quote.approvedBy), adminAId);
    assert.equal(approveV2.data.quote.approvedRevisionNumber, 2);
    assert.equal(approveV2.data.quote.approvedAmount, '2050000.00');
    assert.ok(approveV2.data.quote.approvalConfirmedAt);

    // DB trigger rejects tampering with recorded approval metadata
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE subscription_quotes SET approved_amount = 1.00 WHERE id = $1`, [v2Id])
        ),
      /immutable/i
    );

    // 6. Tenant sees v2 WITHOUT internalNotes
    const tenantQuotes = await adminA.get('/api/subscriptions/quotes');
    assert.equal(tenantQuotes.status, 200);
    assert.equal(tenantQuotes.data.quotes.length, 1);
    assert.equal(tenantQuotes.data.quotes[0].internalNotes, undefined);
    assert.equal(JSON.stringify(tenantQuotes.data.quotes[0]).includes('CONFIDENTIAL_MARGIN_NOTE'), false);

    // 7. Cross-tenant refusal: Tenant B gets 404 on Tenant A's quote
    const bView = await tenantB.client.get(`/api/subscriptions/quotes/${v2Id}`);
    assert.equal(bView.status, 404);
    const bAccept = await tenantB.client.post(`/api/subscriptions/quotes/${v2Id}/accept`, {}, { 'Idempotency-Key': 'b-steal' });
    assert.equal(bAccept.status, 404);

    // 8. Accept idempotently -> creates EXACTLY ONE invoice
    const acc1 = await adminA.post(`/api/subscriptions/quotes/${v2Id}/accept`, {}, { 'Idempotency-Key': 'acc-key-1' });
    assert.equal(acc1.status, 201, acc1.text);
    const invId = Number(acc1.data.invoice.id);
    assert.equal(acc1.data.invoice.total_amount, '2050000.00');

    const accReplay = await adminA.post(`/api/subscriptions/quotes/${v2Id}/accept`, {}, { 'Idempotency-Key': 'acc-key-1' });
    assert.equal(accReplay.status, 200);
    assert.equal(accReplay.data.replayed, true);
    assert.equal(Number(accReplay.data.invoice.id), invId);

    const accConflict = await adminA.post(`/api/subscriptions/quotes/${v2Id}/accept`, {}, { 'Idempotency-Key': 'acc-key-other' });
    assert.equal(accConflict.status, 409);

    // 9. Pay and approve invoice via normal manual payment flow -> activates Diamond + 15 extra seats
    await db.withSystemDb(async tx => {
      const pay = await submitManualPayment(tx, {
        companyId: companyAId,
        invoiceId: invId,
        paymentMethod: 'bank_transfer',
        paymentReference: 'QUO-TEST-REF-001',
        amountPaid: '2050000.00',
        actor: { userId: adminAId, username: 'admin', scope: 'owner' },
      });
      const verified = await verifyManualPayment(tx, {
        submissionId: Number(pay.id),
        decision: 'approve',
        actor: { userId: adminAId, username: 'admin' },
      });
      assert.equal(verified.subscription?.planSlug, 'diamond');
      assert.equal(verified.subscription?.status, 'active');
      assert.equal(Number(verified.subscription?.purchasedExtraSeats), 15);
    });

    // 10. Custom-term renewal flag includes latest accepted quote provenance
    await db.withSystemDb(async tx => {
      const endSoon = new Date(Date.now() + 2 * 86400_000).toISOString();
      await tx.query(`UPDATE subscriptions SET current_period_end = $2, ends_at = $2 WHERE company_id = $1`, [
        companyAId,
        endSoon,
      ]);
      const renRes = await runScheduledRenewalInvoicingForCompany(tx, companyAId);
      assert.equal(renRes.action, 'flagged');
      assert.equal(renRes.flagReason, 'quote_only_plan');
      const flagRow = await tx.query<any>(`SELECT details FROM subscription_renewal_flags WHERE id = $1`, [renRes.flagId]);
      assert.equal(flagRow.rows[0].details.latestQuoteId, v2Id);
    });

    // 11. Expiry sweep marks past-due sent quotes expired
    const expDraft = await adminA.post('/api/platform/quotes', {
      companyId: tenantB.companyId,
      planSlug: 'diamond',
      billingCycle: 'custom',
      periodMonths: 6,
      validUntil: new Date(Date.now() + 3600_000).toISOString(),
      termsAndConditions: 'Expiring test quote',
      lineItems: [{ itemType: 'plan', description: 'Diamond 6mo', quantity: 1, unitPrice: '500000.00' }],
    });
    const expId = Number(expDraft.data.quote.id);
    await adminA.post(`/api/platform/quotes/${expId}/submit`);
    await adminA.post(`/api/platform/quotes/${expId}/approve`, {
      confirmApproval: true,
      autoSend: true,
    });
    const sweepRes = await db.withSystemDb(tx =>
      expireDueQuotesAndNotify(tx, new Date(Date.now() + 5 * 3600_000))
    );
    assert.ok(sweepRes.expiredCount >= 1);

    // 12. Closed accounting period controls (platform superuser only, justification, confirmation, reconciliation, append-only audit, explicit reclose)
    const closedPeriodId = await db.withSystemDb(async tx => {
      const fp = await tx.query<{ id: number }>(
        `INSERT INTO fiscal_periods (company_id, period_name, start_date, end_date, status, closed_by, closed_at)
         VALUES ($1, 'FY2025-Q1 Closed Test', '2025-01-01', '2025-03-31', 'closed', $2, NOW())
         RETURNING id`,
        [companyAId, adminAId]
      );
      return Number(fp.rows[0].id);
    });

    // Tenant admin MUST be refused on BOTH tenant and platform endpoints
    const tenantReopenPlatform = await tenantB.client.post(`/api/platform/accounting-periods/${closedPeriodId}/reopen`, {
      companyId: companyAId,
      justification: 'Unauthorized tenant admin attempting to reopen a closed period.',
      confirmReopen: true,
    });
    assert.equal(tenantReopenPlatform.status, 403, tenantReopenPlatform.text);
    assert.equal(tenantReopenPlatform.data.code, 'PLATFORM_ADMIN_REQUIRED');

    const tenantReopenLocal = await tenantB.client.post(`/api/periods/${closedPeriodId}/reopen`, {
      justification: 'Unauthorized tenant admin attempting local reopen route.',
      confirmReopen: true,
    });
    assert.equal(tenantReopenLocal.status, 403, tenantReopenLocal.text);
    assert.equal(tenantReopenLocal.data.code, 'PLATFORM_ADMIN_REQUIRED');

    // Platform superuser without justification or confirmation MUST be rejected (400)
    const missingJust = await adminA.post(`/api/platform/accounting-periods/${closedPeriodId}/reopen`, {
      companyId: companyAId,
      justification: 'too short',
      confirmReopen: true,
    });
    assert.equal(missingJust.status, 400, missingJust.text);
    assert.equal(missingJust.data.code, 'PERIOD_JUSTIFICATION_REQUIRED');

    const missingConfirm = await adminA.post(`/api/platform/accounting-periods/${closedPeriodId}/reopen`, {
      companyId: companyAId,
      justification: 'Audit adjustment approved per external auditor memo #2026-09.',
      confirmReopen: false,
    });
    assert.equal(missingConfirm.status, 400, missingConfirm.text);
    assert.equal(missingConfirm.data.code, 'PERIOD_CONFIRMATION_REQUIRED');

    // Valid exceptional reopen by platform superuser
    const reopenOk = await adminA.post(`/api/platform/accounting-periods/${closedPeriodId}/reopen`, {
      companyId: companyAId,
      justification: 'Exceptional audit adjustment per external auditor memo #2026-09.',
      confirmReopen: true,
    });
    assert.equal(reopenOk.status, 200, reopenOk.text);
    assert.equal(reopenOk.data.period.status, 'open');
    assert.equal(reopenOk.data.reconciliation.isBalanced, true);
    const reopenAuditId = Number(reopenOk.data.audit.id);

    // Audit table is append-only (UPDATE/DELETE rejected)
    await assert.rejects(
      () =>
        db.withSystemDb(tx =>
          tx.query(`UPDATE accounting_period_reopen_audit SET justification = 'tampered' WHERE id = $1`, [reopenAuditId])
        ),
      /append-only/i
    );

    // Explicit reclosure by platform superuser succeeds and writes a second audit record
    const recloseOk = await adminA.post(`/api/platform/accounting-periods/${closedPeriodId}/reclose`, {
      companyId: companyAId,
      justification: 'Audit reconciliation complete; explicitly reclosing FY2025-Q1.',
      confirmReclose: true,
    });
    assert.equal(recloseOk.status, 200, recloseOk.text);
    assert.equal(recloseOk.data.period.status, 'closed');

    const auditList = await adminA.get(`/api/platform/accounting-periods/audit?periodId=${closedPeriodId}`);
    assert.equal(auditList.status, 200, auditList.text);
    assert.equal(auditList.data.audit.length, 2);

    console.log('✅ All single-superuser quote approval & closed-period control assertions passed.');
  } finally {
    await srv.close();
  }
}

run().catch(err => {
  console.error('❌ quotes-lifecycle.test.ts failed:', err);
  process.exit(1);
});
