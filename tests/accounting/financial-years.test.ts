import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadServerConfig } from '../../src/server/config.ts';
import { createServerDatabase, ServerDatabase } from '../../src/server/db.ts';
import { createApiExpressApp } from '../../src/server/app.ts';

interface TestRecord {
  suite: string;
  name: string;
  passed: boolean;
  durationMs: number;
  details: string;
}

const results: TestRecord[] = [];

async function runTest(suite: string, name: string, fn: () => Promise<string | void>) {
  const start = Date.now();
  try {
    const details = (await fn()) || 'OK';
    const durationMs = Date.now() - start;
    results.push({ suite, name, passed: true, durationMs, details });
    console.log(`  [PASS] (${durationMs}ms) ${suite} :: ${name} — ${details}`);
  } catch (err: any) {
    const durationMs = Date.now() - start;
    const msg = err?.message || String(err);
    results.push({ suite, name, passed: false, durationMs, details: msg });
    console.error(`  [FAIL] (${durationMs}ms) ${suite} :: ${name} — ${msg}`);
  }
}

class CookieHttpClient {
  public cookie = '';
  constructor(private baseUrl: string) {}

  async request(
    method: string,
    pathname: string,
    options: { body?: unknown; headers?: Record<string, string> } = {}
  ): Promise<{ status: number; headers: Headers; text: string; json: any }> {
    const headers: Record<string, string> = {
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(this.cookie ? { Cookie: this.cookie } : {}),
      ...(options.headers || {}),
    };
    const res = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      this.cookie = pair.endsWith('=') ? '' : pair;
    }
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  }
}

async function main() {
  console.log('=== Printing Management System — Financial Years End-to-End CRUD & Scoping Suite ===\n');

  const tmpAttachDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pms-fy-test-'));
  const baseCfg = loadServerConfig();
  const testCfg = {
    ...baseCfg,
    nodeEnv: 'test',
    isProduction: false,
    attachmentsDir: tmpAttachDir,
  };

  const db: ServerDatabase = await createServerDatabase(testCfg, { inMemory: true, seedDemo: true });
  const app = createApiExpressApp(db);

  const server = await new Promise<http.Server>(resolve => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const adminClient = new CookieHttpClient(baseUrl);
  const accountantClient = new CookieHttpClient(baseUrl);
  const prodClient = new CookieHttpClient(baseUrl);
  const newCompanyClient = new CookieHttpClient(baseUrl);

  try {
    assert.equal(
      (await adminClient.request('POST', '/api/auth/login', { body: { identifier: 'admin', password: 'PrintingAdmin#2026' } })).status,
      200
    );
    assert.equal(
      (await accountantClient.request('POST', '/api/auth/login', { body: { identifier: 'accountant', password: 'PrintingAdmin#2026' } })).status,
      200
    );
    assert.equal(
      (await prodClient.request('POST', '/api/auth/login', { body: { identifier: 'production', password: 'PrintingAdmin#2026' } })).status,
      200
    );

    // Migration 0189: exceptional closed-period reopen is restricted to the verified
    // platform superuser. Grant the seeded demo Administrator platform-superuser
    // membership so the reopen policy paths can be exercised below.
    await db.withSystemDb(async tx => {
      const adminRes = await tx.query<{ id: number; email: string }>(
        `SELECT id, email FROM users WHERE username = 'admin' LIMIT 1`
      );
      const admin = adminRes.rows[0];
      assert.ok(admin, 'Seeded demo Administrator must exist');
      await tx.query(
        `INSERT INTO platform_admins (user_id, email, is_active, granted_via, granted_by, notes)
         VALUES ($1, $2, TRUE, 'platform_admin', $1, 'Financial years suite platform superuser')
         ON CONFLICT (user_id) DO UPDATE
           SET is_active = TRUE, revoked_at = NULL, revoked_by = NULL, revoke_reason = NULL`,
        [Number(admin.id), admin.email]
      );
    });

    let year1Id = 0;
    let year2Id = 0;
    let year3Id = 0;

    await runTest('1. Default Seeding', 'Existing & newly registered companies receive Year 1 and Year 2 (current)', async () => {
      const listRes = await adminClient.request('GET', '/api/financial-years');
      assert.equal(listRes.status, 200);
      const years = listRes.json.financialYears as any[];
      assert.ok(years.length >= 2, 'Expected at least 2 seeded financial years');

      const y1 = years.find(y => y.yearNumber === 1);
      const y2 = years.find(y => y.yearNumber === 2);
      assert.ok(y1, 'Expected Year 1 seeded');
      assert.ok(y2, 'Expected Year 2 seeded');
      assert.equal(y2.isCurrent, true, 'Expected Year 2 marked as current');
      assert.equal(y1.isCurrent, false, 'Expected Year 1 not marked as current');
      assert.ok(y1.endDate < y2.startDate, 'Year 1 must precede Year 2 without overlap');

      year1Id = y1.id;
      year2Id = y2.id;

      // Register a brand-new company and confirm it auto-seeds Year 1 + Year 2
      const regRes = await newCompanyClient.request('POST', '/api/auth/register', {
        body: {
          username: 'fy_owner',
          email: 'fy_owner@example.com',
          displayName: 'FY Owner',
          password: 'Password#2026!',
          companyName: 'Sunrise Printers Ltd',
        },
      });
      assert.equal(regRes.status, 201, `Registration failed: ${regRes.text}`);
      const newYearsRes = await newCompanyClient.request('GET', '/api/financial-years');
      assert.equal(newYearsRes.status, 200);
      assert.equal(newYearsRes.json.financialYears.length, 2);
      assert.equal(newYearsRes.json.financialYears.find((y: any) => y.yearNumber === 2)?.isCurrent, true);

      return `Seeded Y1 (${y1.code}) & Y2 (${y2.code}) on demo + new company`;
    });

    await runTest('2. CRUD Lifecycle & Guards', 'Create with auto-periods, overlap 409, RBAC 403, Update, Set Current', async () => {
      // Production role cannot create/update/delete financial years (403)
      const rbacBlock = await prodClient.request('POST', '/api/financial-years', {
        body: {
          code: 'FY-2027',
          label: 'Year 3 — FY 2027',
          yearNumber: 3,
          startDate: '2027-01-01',
          endDate: '2027-12-31',
        },
      });
      assert.equal(rbacBlock.status, 403);

      // Overlapping date range rejected with 409 FY_OVERLAP
      const y2Get = await adminClient.request('GET', `/api/financial-years/${year2Id}`);
      assert.equal(y2Get.status, 200);
      const y2Start = y2Get.json.financialYear.startDate as string;
      const y2End = y2Get.json.financialYear.endDate as string;

      const overlapRes = await adminClient.request('POST', '/api/financial-years', {
        body: {
          code: 'FY-OVERLAP',
          label: 'Overlapping Year',
          startDate: y2Start,
          endDate: y2End,
        },
      });
      assert.equal(overlapRes.status, 409);
      assert.equal(overlapRes.json.code, 'FY_OVERLAP');

      // Invalid date range (endDate < startDate) rejected with 400
      const badRange = await adminClient.request('POST', '/api/financial-years', {
        body: {
          code: 'FY-BAD',
          label: 'Bad Range',
          startDate: '2028-12-31',
          endDate: '2028-01-01',
        },
      });
      assert.equal(badRange.status, 400);

      // Compute non-overlapping Year 3 immediately after Year 2
      const nextYearNum = Number(y2End.slice(0, 4)) + 1;
      const y3Start = `${nextYearNum}-01-01`;
      const y3End = `${nextYearNum}-12-31`;

      const createRes = await accountantClient.request('POST', '/api/financial-years', {
        body: {
          code: `FY-${nextYearNum}`,
          label: `Year 3 — FY ${nextYearNum}`,
          yearNumber: 3,
          startDate: y3Start,
          endDate: y3End,
          notes: 'Created in integration test',
          autoCreatePeriods: true,
        },
      });
      assert.equal(createRes.status, 201, `Create FY3 failed: ${createRes.text}`);
      year3Id = createRes.json.financialYear.id;
      assert.equal(createRes.json.financialYear.code, `FY-${nextYearNum}`);

      // Verify 12 monthly fiscal periods were generated for Year 3
      const periodsRes = await adminClient.request('GET', '/api/periods');
      assert.equal(periodsRes.status, 200);
      const y3Periods = (periodsRes.json.periods as any[]).filter(
        p => p.start_date >= y3Start && p.end_date <= y3End
      );
      assert.equal(y3Periods.length, 12, `Expected 12 auto-created periods for FY-${nextYearNum}`);

      // Update label, status, notes via PUT and PATCH
      const putRes = await adminClient.request('PUT', `/api/financial-years/${year3Id}`, {
        body: {
          label: `Year 3 — FY ${nextYearNum} Revised`,
          status: 'soft_closed',
          notes: 'Soft closed after budget prep',
        },
      });
      assert.equal(putRes.status, 200);
      assert.equal(putRes.json.financialYear.label, `Year 3 — FY ${nextYearNum} Revised`);
      assert.equal(putRes.json.financialYear.status, 'soft_closed');

      const missingReasonRes = await adminClient.request('PATCH', `/api/financial-years/${year3Id}`, {
        body: { status: 'open' },
      });
      assert.equal(missingReasonRes.status, 400);
      assert.equal(missingReasonRes.json.code, 'PERIOD_JUSTIFICATION_REQUIRED');

      const patchRes = await adminClient.request('PATCH', `/api/financial-years/${year3Id}`, {
        body: {
          status: 'open',
          reason: 'Reopen year 3 after budget prep adjustments',
          confirmReopen: true,
        },
      });
      assert.equal(patchRes.status, 200);
      assert.equal(patchRes.json.financialYear.status, 'open');

      // Switch current year: Year 2 -> Year 1 -> Year 2
      const setY1Res = await adminClient.request('POST', `/api/financial-years/${year1Id}/set-current`, { body: {} });
      assert.equal(setY1Res.status, 200);
      assert.equal(setY1Res.json.financialYear.isCurrent, true);

      const checkY2 = await adminClient.request('GET', `/api/financial-years/${year2Id}`);
      assert.equal(checkY2.json.financialYear.isCurrent, false);

      const setY2Res = await adminClient.request('POST', `/api/financial-years/${year2Id}/set-current`, { body: {} });
      assert.equal(setY2Res.status, 200);
      assert.equal(setY2Res.json.financialYear.isCurrent, true);

      return 'RBAC 403, overlap 409, auto-periods (12), PUT/PATCH updates, and set-current verified';
    });

    await runTest('3. Year-Scoped Analytics & Ledgers', 'Year 1 vs Year 2 invoices, bills, journals, stats, and date-filtered endpoints', async () => {
      const y1Get = await adminClient.request('GET', `/api/financial-years/${year1Id}`);
      const y2Get = await adminClient.request('GET', `/api/financial-years/${year2Id}`);
      const y1 = y1Get.json.financialYear;
      const y2 = y2Get.json.financialYear;

      const midY1Date = `${y1.startDate.slice(0, 4)}-06-15`;
      const midY2Date = `${y2.startDate.slice(0, 4)}-06-15`;

      // Capture Year 1 revenue before posting historical entries so date-sensitive seeded
      // data (e.g. the demo invoice dated 2026-11-01 falling in Year 1 after Jan 1 2027)
      // is accounted for without weakening the isolation assertions below.
      const y1BaselineRes = await adminClient.request(
        'GET',
        `/api/analytics/overview?startDate=${y1.startDate}&endDate=${y1.endDate}`
      );
      assert.equal(y1BaselineRes.status, 200);
      const baselineY1Revenue = Number(y1BaselineRes.json.overview.kpis.ytdRevenue);

      // Look up accounts, customer, vendor, and invoiceable item
      const [acctsRes, custsRes, vendsRes, invItemsRes] = await Promise.all([
        adminClient.request('GET', '/api/accounts'),
        adminClient.request('GET', '/api/customers'),
        adminClient.request('GET', '/api/vendors'),
        adminClient.request('GET', '/api/inventory'),
      ]);
      const accounts = acctsRes.json.accounts as any[];
      const cashAcct = accounts.find(a => a.code === '1010') || accounts.find(a => a.account_type === 'Bank');
      const revAcct = accounts.find(a => a.code === '4010') || accounts.find(a => a.account_type === 'Income');
      const expAcct = accounts.find(a => a.account_type === 'Expense');
      assert.ok(cashAcct && revAcct && expAcct, 'Expected Bank, Income, and Expense accounts');

      const cust = custsRes.json.customers[0];
      const vend = vendsRes.json.vendors[0];
      const item = (invItemsRes.json.items as any[]).find(i => i.item_type === 'printing_service') || invItemsRes.json.items[0];
      assert.ok(cust && vend && item, 'Expected seeded customer, vendor, and service item');

      // Post a historical Year 1 Invoice (2,500) & Year 1 Bill (900) & Year 1 Manual Journal (1,200 revenue)
      const invY1 = await adminClient.request('POST', '/api/invoices', {
        body: {
          customerId: cust.id,
          invoiceDate: midY1Date,
          notes: 'Historical Year 1 Print Run',
          // Custom ad-hoc print run (no catalog itemId) so server honors the contract rate of 250.
          lines: [{ description: 'Y1 Textbook Run', quantity: 10, rate: 250, unitCost: 80, taxable: false }],
        },
      });
      assert.equal(invY1.status, 201, `Y1 Invoice failed: ${invY1.text}`);

      const billY1 = await adminClient.request('POST', '/api/bills', {
        body: {
          vendorId: vend.id,
          billNumber: 'BILL-Y1-HIST-001',
          billDate: midY1Date,
          memo: 'Historical Year 1 Paper Supply',
          lines: [{ accountId: expAcct.id, description: 'Y1 Offset Paper', quantity: 1, unitCost: 900 }],
        },
      });
      assert.equal(billY1.status, 201, `Y1 Bill failed: ${billY1.text}`);

      const jeY1 = await adminClient.request('POST', '/api/journals', {
        body: {
          txnDate: midY1Date,
          memo: 'Historical Year 1 Binding Retainer',
          lines: [
            { accountId: cashAcct.id, debit: '1200.00', credit: '0.00', description: 'Cash received Y1' },
            { accountId: revAcct.id, debit: '0.00', credit: '1200.00', description: 'Binding revenue Y1' },
          ],
        },
      });
      assert.equal(jeY1.status, 201, `Y1 Journal failed: ${jeY1.text}`);

      // Post a Year 2 Invoice (4,000) so Year 2 diverges clearly
      const invY2 = await adminClient.request('POST', '/api/invoices', {
        body: {
          customerId: cust.id,
          invoiceDate: midY2Date,
          notes: 'Current Year 2 Print Run',
          lines: [{ description: 'Y2 Brochure Run', quantity: 20, rate: 200, unitCost: 60, taxable: false }],
        },
      });
      assert.equal(invY2.status, 201, `Y2 Invoice failed: ${invY2.text}`);

      // Verify FY summary stats isolate Year 1 vs Year 2
      const listAfter = await adminClient.request('GET', '/api/financial-years');
      assert.equal(listAfter.status, 200);
      const y1Updated = listAfter.json.financialYears.find((y: any) => y.id === year1Id);
      const y2Updated = listAfter.json.financialYears.find((y: any) => y.id === year2Id);

      assert.ok(y1Updated.stats.invoiceCount >= 1, 'Year 1 stats should include Y1 invoice');
      assert.ok(y1Updated.stats.billCount >= 1, 'Year 1 stats should include Y1 bill');
      assert.ok(y1Updated.stats.journalCount >= 3, 'Year 1 stats should include Y1 journals');
      assert.ok(y1Updated.stats.revenueTotal >= 3700, `Expected Y1 revenue >= 3700, got ${y1Updated.stats.revenueTotal}`);

      // Verify date-scoped query parameters on Invoices, Bills, Analytics Overview, and BI Sales Trends
      const [invScopedY1, billScopedY1, overviewY1, overviewY2, trendsY1] = await Promise.all([
        adminClient.request('GET', `/api/invoices?startDate=${y1.startDate}&endDate=${y1.endDate}`),
        adminClient.request('GET', `/api/bills?startDate=${y1.startDate}&endDate=${y1.endDate}`),
        adminClient.request('GET', `/api/analytics/overview?startDate=${y1.startDate}&endDate=${y1.endDate}`),
        adminClient.request('GET', `/api/analytics/overview?startDate=${y2.startDate}&endDate=${y2.endDate}`),
        adminClient.request('GET', `/api/bi/sales-trends?startDate=${y1.startDate}&endDate=${y1.endDate}`),
      ]);

      assert.equal(invScopedY1.status, 200);
      assert.ok(
        (invScopedY1.json.invoices as any[]).every(i => {
          const d = String(i.invoiceDate || i.invoice_date || i.date || '').slice(0, 10);
          return d >= y1.startDate && d <= y1.endDate;
        }),
        'All Year 1 scoped invoices must fall inside Year 1 dates'
      );
      assert.ok(
        (invScopedY1.json.invoices as any[]).some(i => i.id === invY1.json.invoice.id),
        'Year 1 scoped invoices must contain Y1 invoice'
      );
      assert.ok(
        !(invScopedY1.json.invoices as any[]).some(i => i.id === invY2.json.invoice.id),
        'Year 1 scoped invoices must exclude Y2 invoice'
      );

      assert.equal(billScopedY1.status, 200);
      assert.ok(
        (billScopedY1.json.bills as any[]).every(b => {
          const d = String(b.billDate || b.bill_date || b.date || '').slice(0, 10);
          return d >= y1.startDate && d <= y1.endDate;
        })
      );

      assert.equal(overviewY1.status, 200);
      assert.equal(overviewY2.status, 200);
      assert.equal(overviewY1.json.overview.period.startDate, y1.startDate);
      assert.equal(overviewY1.json.overview.period.endDate, y1.endDate);
      assert.equal(overviewY2.json.overview.period.startDate, y2.startDate);
      assert.equal(
        overviewY1.json.overview.kpis.ytdRevenue,
        baselineY1Revenue + 3700,
        `Year 1 overview ytdRevenue should equal baseline ${baselineY1Revenue} + 3700 (2500 invoice + 1200 journal)`
      );
      assert.ok(
        overviewY2.json.overview.kpis.ytdRevenue !== overviewY1.json.overview.kpis.ytdRevenue,
        'Year 2 overview revenue should differ from Year 1 historical overview'
      );

      assert.equal(trendsY1.status, 200);
      assert.ok(Array.isArray(trendsY1.json.trends));

      return `Y1 stats (inv=${y1Updated.stats.invoiceCount}, rev=${y1Updated.stats.revenueTotal}) & Y2 stats (inv=${y2Updated.stats.invoiceCount}, rev=${y2Updated.stats.revenueTotal}) cleanly isolated`;
    });

    await runTest('4. Delete Guards, Promotion, Isolation & Audit', 'Closed delete 409, delete current promotion, tenant 404, and audit log trail', async () => {
      // Cross-tenant isolation: newly registered sunrise printers user cannot read or delete Company A FY
      const crossRead = await newCompanyClient.request('GET', `/api/financial-years/${year3Id}`);
      assert.equal(crossRead.status, 404);

      // Lock Year 3 as 'closed' -> DELETE must reject with 409 FY_CLOSED_DELETE
      const closeRes = await adminClient.request('PUT', `/api/financial-years/${year3Id}`, {
        body: { status: 'closed' },
      });
      assert.equal(closeRes.status, 200);

      const blockedDel = await adminClient.request('DELETE', `/api/financial-years/${year3Id}`);
      assert.equal(blockedDel.status, 409);
      assert.equal(blockedDel.json.code, 'FY_CLOSED_DELETE');

      // Reopening a closed FY requires meaningful justification + explicit confirmation; then promote it to current
      const blockedReopen = await adminClient.request('PUT', `/api/financial-years/${year3Id}`, {
        body: { status: 'open', isCurrent: true },
      });
      assert.equal(blockedReopen.status, 400);
      assert.equal(blockedReopen.json.code, 'PERIOD_JUSTIFICATION_REQUIRED');

      const reopenRes = await adminClient.request('PUT', `/api/financial-years/${year3Id}`, {
        body: {
          status: 'open',
          isCurrent: true,
          reason: 'Reopen year 3 to verify deletion guard',
          confirmReopen: true,
        },
      });
      assert.equal(reopenRes.status, 200);
      assert.equal(reopenRes.json.financialYear.isCurrent, true);

      // Migration 0189 append-only reopen audit retains financial_year_id with ON DELETE RESTRICT,
      // so a reopened FY can no longer be deleted (preserving the immutable audit trail).
      const delAuditedRes = await adminClient.request('DELETE', `/api/financial-years/${year3Id}`);
      assert.equal(delAuditedRes.status, 409, `Audited reopened FY delete should be blocked: ${delAuditedRes.text}`);
      await db.withSystemDb(async tx => {
        const auditRows = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM accounting_period_reopen_audit
            WHERE company_id = $1 AND financial_year_id = $2`,
          [1, year3Id]
        );
        assert.ok(Number(auditRows.rows[0].cnt) >= 1, 'Expected append-only FY reopen audit rows');
      });

      // Create an unaudited open current Year 4 after Year 3, then DELETE it and auto-promote Year 3.
      const y3Res = await adminClient.request('GET', `/api/financial-years/${year3Id}`);
      assert.equal(y3Res.status, 200);
      const y4YearNum = Number(String(y3Res.json.financialYear.endDate).slice(0, 4)) + 1;
      const createY4 = await adminClient.request('POST', '/api/financial-years', {
        body: {
          code: `FY-${y4YearNum}`,
          label: `Year 4 — FY ${y4YearNum}`,
          yearNumber: 4,
          startDate: `${y4YearNum}-01-01`,
          endDate: `${y4YearNum}-12-31`,
          status: 'open',
          isCurrent: true,
        },
      });
      assert.equal(createY4.status, 201, `Create FY4 failed: ${createY4.text}`);
      const year4Id = createY4.json.financialYear.id;

      const delRes = await adminClient.request('DELETE', `/api/financial-years/${year4Id}`);
      assert.equal(delRes.status, 200, `Delete Year 4 failed: ${delRes.text}`);
      assert.equal(delRes.json.deletedId, year4Id);
      assert.equal(delRes.json.promotedCurrentId, year3Id, 'Deleting current Year 4 should auto-promote Year 3');

      const missingAfter = await adminClient.request('GET', `/api/financial-years/${year4Id}`);
      assert.equal(missingAfter.status, 404);

      // Verify audit logs captured full CRUD lifecycle
      const auditRes = await adminClient.request('GET', '/api/audit/logs?limit=50');
      assert.equal(auditRes.status, 200);
      const actions = new Set((auditRes.json.logs || auditRes.json.auditLogs || []).map((l: any) => l.action));
      for (const expected of ['FY_CREATED', 'FY_UPDATED', 'FY_SET_CURRENT', 'FY_DELETED']) {
        assert.ok(actions.has(expected), `Expected audit action ${expected} in audit_logs`);
      }

      return 'Closed guard 409, auto-promotion on delete, cross-tenant 404, and audit logs verified';
    });
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await db.close();
    fs.rmSync(tmpAttachDir, { recursive: true, force: true });
  }

  const passedCount = results.filter(r => r.passed).length;
  const totalCount = results.length;
  console.log(`\nFinancial Years Suite Summary: ${passedCount}/${totalCount} PASSED.`);
  if (passedCount !== totalCount) {
    process.exitCode = 1;
  }
}

main().catch(err => {
  console.error('Fatal financial years test failure:', err);
  process.exitCode = 1;
});
