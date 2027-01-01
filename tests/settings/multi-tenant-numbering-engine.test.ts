import assert from 'node:assert/strict';
import {
  startTestServer,
  loginAdmin,
  createCookieClient,
} from '../helpers/testServer.ts';
import {
  formatDocumentNumberWithConfig,
  formatSkuNumberWithConfig,
  resolveNumberingPeriodContext,
  NUMBERING_TEMPLATES,
  NUMBERING_TRANSITION_FREQUENCIES,
} from '../../src/shared/settingsSchema.ts';
import {
  resolveUnifiedNumberingConfig,
  generateNextDocNumber,
  generateSkuCode,
} from '../../src/server/services/commercialHelpers.ts';

async function main() {
  console.log('=== Multi-Tenant Configurable Numbering Engine Suite ===\n');
  const srv = await startTestServer();

  try {
    // ------------------------------------------------------------------
    // 1. Pure engine sanity checks: all 6 templates & all 4 frequencies
    // ------------------------------------------------------------------
    assert.equal(NUMBERING_TEMPLATES.length, 6, 'Must define exactly 6 templates (A–F)');
    assert.equal(
      NUMBERING_TRANSITION_FREQUENCIES.length,
      4,
      'Must define exactly 4 transition frequencies'
    );

    const templateMatrix: Array<{
      template: Parameters<typeof formatDocumentNumberWithConfig>[0]['template'];
      expectedDoc: string;
      expectedSku: string;
      padding: number;
      phase?: number;
      companyPrefix?: string;
    }> = [
      {
        template: 'phase_year',
        phase: 8,
        padding: 4,
        expectedDoc: 'INV-P827-0001',
        expectedSku: 'P827-SKU-0001',
      },
      {
        template: 'full_year_month',
        padding: 4,
        expectedDoc: 'INV-2027-01-0001',
        expectedSku: 'SKU-2027-01-0001',
      },
      {
        template: 'full_year',
        padding: 4,
        expectedDoc: 'INV-2027-0001',
        expectedSku: 'SKU-2027-0001',
      },
      {
        template: 'sequential',
        padding: 6,
        expectedDoc: 'INV-000001',
        expectedSku: 'SKU-000001',
      },
      {
        template: 'short_year_month',
        padding: 4,
        expectedDoc: 'INV-2701-0001',
        expectedSku: 'SKU-2701-0001',
      },
      {
        template: 'company_prefix_year',
        companyPrefix: 'PP',
        padding: 4,
        expectedDoc: 'PP-INV-27-0001',
        expectedSku: 'PP-SKU-27-0001',
      },
    ];

    for (const tc of templateMatrix) {
      const doc = formatDocumentNumberWithConfig({
        template: tc.template,
        identityPrefix: 'INV',
        designCode: tc.template === 'phase_year' ? 'P827' : undefined,
        phase: tc.phase ?? 8,
        companyPrefix: tc.companyPrefix ?? 'PP',
        year: 2027,
        month: 1,
        sequence: 1,
        zeroPadding: tc.padding,
      });
      const sku = formatSkuNumberWithConfig({
        template: tc.template,
        designCode: tc.template === 'phase_year' ? 'P827' : undefined,
        phase: tc.phase ?? 8,
        companyPrefix: tc.companyPrefix ?? 'PP',
        year: 2027,
        month: 1,
        sequence: 1,
        zeroPadding: tc.padding,
      });
      assert.equal(doc, tc.expectedDoc, `Template ${tc.template} doc mismatch`);
      assert.equal(sku, tc.expectedSku, `Template ${tc.template} SKU mismatch`);
    }
    console.log('  [PASS] All 6 templates produce exact doc & SKU formats');

    // ------------------------------------------------------------------
    // 2. Timezone-aware automatic transition logic (monthly, calendar_yearly, never)
    // ------------------------------------------------------------------
    const jan31LateUtc = new Date('2027-01-31T23:30:00Z'); // Still Jan 31 in UTC, already Feb 1 in Africa/Blantyre (UTC+2)
    const janUtc = resolveNumberingPeriodContext({
      template: 'full_year_month',
      transitionFrequency: 'monthly',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 4,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: jan31LateUtc,
      activeFinancialYear: null,
    });
    const febBlantyre = resolveNumberingPeriodContext({
      template: 'full_year_month',
      transitionFrequency: 'monthly',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 4,
      invoicePrefix: 'INV',
      timezone: 'Africa/Blantyre',
      referenceDate: jan31LateUtc,
      activeFinancialYear: null,
    });
    assert.equal(janUtc.periodKey, '2027-01');
    assert.equal(febBlantyre.periodKey, '2027-02');
    assert.equal(janUtc.nextPeriodPreview?.periodKey, '2027-02');
    assert.equal(febBlantyre.nextPeriodPreview?.periodKey, '2027-03');

    const dec31 = resolveNumberingPeriodContext({
      template: 'full_year',
      transitionFrequency: 'calendar_yearly',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 4,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: new Date('2027-12-31T12:00:00Z'),
      activeFinancialYear: null,
    });
    const jan1 = resolveNumberingPeriodContext({
      template: 'full_year',
      transitionFrequency: 'calendar_yearly',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 4,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: new Date('2028-01-01T12:00:00Z'),
      activeFinancialYear: null,
    });
    assert.equal(dec31.periodKey, '2027');
    assert.equal(jan1.periodKey, '2028');
    assert.equal(dec31.nextPeriodPreview?.periodKey, '2028');

    const neverA = resolveNumberingPeriodContext({
      template: 'sequential',
      transitionFrequency: 'never',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 6,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: new Date('2027-01-15T12:00:00Z'),
      activeFinancialYear: null,
    });
    const neverB = resolveNumberingPeriodContext({
      template: 'sequential',
      transitionFrequency: 'never',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 6,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: new Date('2029-11-20T12:00:00Z'),
      activeFinancialYear: null,
    });
    assert.equal(neverA.periodKey, 'SEQ');
    assert.equal(neverB.periodKey, 'SEQ');
    assert.equal(neverA.nextPeriodPreview, null);

    // Non-January FY (April 2027 – March 2028) uses FY ending year 2028 even in May 2027
    const nonJanFy = resolveNumberingPeriodContext({
      template: 'phase_year',
      transitionFrequency: 'financial_year',
      phase: 8,
      companyPrefix: 'PP',
      zeroPadding: 4,
      invoicePrefix: 'INV',
      timezone: 'UTC',
      referenceDate: new Date('2027-05-15T12:00:00Z'),
      activeFinancialYear: {
        id: 1,
        code: 'FY2728',
        label: 'FY 2027/28',
        year: 2028,
        shortYear: '28',
        startDate: '2027-04-01',
        endDate: '2028-03-31',
        status: 'open',
        designCode: 'P828',
      },
    });
    assert.equal(nonJanFy.periodKey, 'P828');
    assert.equal(nonJanFy.year, 2028);
    assert.equal(nonJanFy.source, 'financial_year');
    console.log('  [PASS] Monthly, calendar_yearly, financial_year (non-Jan), and never transition rules verified');

    // ------------------------------------------------------------------
    // 3. Tenant A (demo company #1) & Tenant B (newly registered company)
    // ------------------------------------------------------------------
    const { client: tenantA } = await loginAdmin(srv.baseUrl);
    const tenantB = createCookieClient(srv.baseUrl);
    const regB = await tenantB.request('POST', '/api/auth/register', {
      body: {
        username: 'b_admin',
        email: 'b_admin@bluepress.example',
        displayName: 'Blue Press Admin',
        password: 'Password#2026!',
        companyName: 'Blue Press Limited',
      },
    });
    assert.equal(regB.status, 201, `Register Tenant B failed: ${regB.text}`);
    const tenantBId = Number(regB.json?.activeCompany?.id);
    assert.ok(
      Number.isFinite(tenantBId) && tenantBId > 1,
      `Expected Tenant B activeCompany.id > 1, got ${tenantBId}`
    );

    // Validation checks on Tenant A
    const dupPrefixRes = await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { invoicePrefix: 'INV', receiptPrefix: 'INV' },
    });
    assert.equal(dupPrefixRes.status, 400);
    assert.equal(dupPrefixRes.json?.code, 'DUPLICATE_DOCUMENT_PREFIX');

    const badTemplateRes = await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { template: 'arbitrary_{HACK}' },
    });
    assert.equal(badTemplateRes.status, 400);
    assert.equal(badTemplateRes.json?.code, 'INVALID_NUMBERING_TEMPLATE');

    const badFreqRes = await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { transitionFrequency: 'weekly' },
    });
    assert.equal(badFreqRes.status, 400);
    assert.equal(badFreqRes.json?.code, 'INVALID_TRANSITION_FREQUENCY');

    const missingCompanyPrefixRes = await tenantA.request(
      'PUT',
      '/api/settings/sections/documentNumbering',
      {
        body: { template: 'company_prefix_year', companyPrefix: '' },
      }
    );
    assert.equal(missingCompanyPrefixRes.status, 400);
    assert.equal(missingCompanyPrefixRes.json?.code, 'INVALID_COMPANY_PREFIX');
    console.log('  [PASS] Validation rejects duplicate prefixes, invalid templates/frequencies, and empty company prefix');

    // Configure Tenant A: Design A (phase_year, financial_year, phase 8, padding 4)
    const cfgA = await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: {
        template: 'phase_year',
        transitionFrequency: 'financial_year',
        phase: 8,
        zeroPadding: 4,
      },
    });
    assert.equal(cfgA.status, 200, cfgA.text);
    assert.equal(cfgA.json.settings.documentNumbering.template, 'phase_year');
    assert.equal(cfgA.json.numberingPeriod?.template, 'phase_year');

    // Configure Tenant B: Design F (company_prefix_year, never, prefix "BP", padding 6)
    const cfgB = await tenantB.request('PUT', '/api/settings/sections/documentNumbering', {
      body: {
        template: 'company_prefix_year',
        transitionFrequency: 'never',
        companyPrefix: 'BP',
        phase: 3,
        zeroPadding: 6,
      },
    });
    assert.equal(cfgB.status, 200, cfgB.text);
    assert.equal(cfgB.json.settings.documentNumbering.template, 'company_prefix_year');
    assert.equal(cfgB.json.settings.documentNumbering.companyPrefix, 'BP');
    assert.equal(cfgB.json.settings.documentNumbering.zeroPadding, 6);

    // Confirm Tenant A config was NOT affected by Tenant B
    const checkCfgA = await tenantA.request('GET', '/api/settings');
    assert.equal(checkCfgA.status, 200);
    assert.equal(checkCfgA.json.settings.documentNumbering.template, 'phase_year');
    assert.equal(checkCfgA.json.settings.documentNumbering.phase, 8);
    assert.equal(checkCfgA.json.settings.documentNumbering.zeroPadding, 4);

    // Cross-company parameter guard rejects Tenant A accessing Tenant B
    const crossRead = await tenantA.request('GET', `/api/settings?companyId=${tenantBId}`);
    assert.ok(
      crossRead.status === 403 || crossRead.status === 400,
      `Expected cross-company access rejection, got ${crossRead.status}`
    );

    // RLS check: inside Tenant A's DB context, Tenant B's config row is invisible
    const rlsVisibleRows = await srv.db.withCompanyDb(1, async tx => {
      const r = await tx.query<{ company_id: number }>(
        `SELECT company_id FROM tenant_numbering_configs WHERE company_id = $1`,
        [tenantBId]
      );
      return r.rows.length;
    });
    assert.equal(rlsVisibleRows, 0, 'RLS must hide Tenant B numbering config from Tenant A');
    console.log('  [PASS] Multi-tenant isolation verified (API + RLS + independent configs)');

    // ------------------------------------------------------------------
    // 4. Live previews across all platforms on BOTH tenants
    // ------------------------------------------------------------------
    const scopes = [
      'invoice',
      'receipt',
      'sales_receipt',
      'estimate',
      'credit_memo',
      'delivery_note',
      'purchase_order',
      'bill',
      'job',
      'pos',
      'contract',
      'expense',
      'journal',
      'sku',
    ];

    for (const s of scopes) {
      const rA = await tenantA.request('GET', `/api/next-number?scope=${s}`);
      assert.equal(rA.status, 200, `Tenant A scope=${s} failed`);
      if (s === 'sku') {
        assert.match(rA.json.number, /^P827-SKU-\d{4}$/, `A sku=${rA.json.number}`);
      } else {
        assert.match(rA.json.number, /^[A-Z]+-P827-\d{4}$/, `A ${s}=${rA.json.number}`);
      }

      const rB = await tenantB.request('GET', `/api/next-number?scope=${s}`);
      assert.equal(rB.status, 200, `Tenant B scope=${s} failed`);
      if (s === 'sku') {
        assert.match(rB.json.number, /^BP-SKU-\d{2}-\d{6}$/, `B sku=${rB.json.number}`);
      } else {
        assert.match(rB.json.number, /^BP-[A-Z]+-\d{2}-\d{6}$/, `B ${s}=${rB.json.number}`);
      }
    }
    console.log('  [PASS] All 14 scopes preview accurately & independently on Tenant A and Tenant B');

    // ------------------------------------------------------------------
    // 5. Switch Tenant A through all 6 templates via API & verify live previews
    // ------------------------------------------------------------------
    const apiTemplateChecks: Array<{
      body: Record<string, unknown>;
      invRegex: RegExp;
      skuRegex: RegExp;
    }> = [
      {
        body: { template: 'full_year_month', transitionFrequency: 'monthly', zeroPadding: 4 },
        invRegex: /^INV-\d{4}-\d{2}-\d{4}$/,
        skuRegex: /^SKU-\d{4}-\d{2}-\d{4}$/,
      },
      {
        body: { template: 'full_year', transitionFrequency: 'calendar_yearly', zeroPadding: 4 },
        invRegex: /^INV-\d{4}-\d{4}$/,
        skuRegex: /^SKU-\d{4}-\d{4}$/,
      },
      {
        body: { template: 'sequential', transitionFrequency: 'never', zeroPadding: 6 },
        invRegex: /^INV-\d{6}$/,
        skuRegex: /^SKU-\d{6}$/,
      },
      {
        body: { template: 'short_year_month', transitionFrequency: 'monthly', zeroPadding: 4 },
        invRegex: /^INV-\d{4}-\d{4}$/,
        skuRegex: /^SKU-\d{4}-\d{4}$/,
      },
      {
        body: {
          template: 'company_prefix_year',
          transitionFrequency: 'calendar_yearly',
          companyPrefix: 'PP',
          zeroPadding: 4,
        },
        invRegex: /^PP-INV-\d{2}-\d{4}$/,
        skuRegex: /^PP-SKU-\d{2}-\d{4}$/,
      },
      {
        body: { template: 'phase_year', transitionFrequency: 'financial_year', phase: 8, zeroPadding: 4 },
        invRegex: /^INV-P827-\d{4}$/,
        skuRegex: /^P827-SKU-\d{4}$/,
      },
    ];

    for (const check of apiTemplateChecks) {
      const upd = await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
        body: check.body,
      });
      assert.equal(upd.status, 200, `Update failed for ${JSON.stringify(check.body)}: ${upd.text}`);
      const nextInv = await tenantA.request('GET', '/api/next-number?scope=invoice');
      const nextSku = await tenantA.request('GET', '/api/next-number?scope=sku');
      assert.match(nextInv.json.number, check.invRegex, `inv mismatch for ${check.body.template}: ${nextInv.json.number}`);
      assert.match(nextSku.json.number, check.skuRegex, `sku mismatch for ${check.body.template}: ${nextSku.json.number}`);
    }
    console.log('  [PASS] Live API switching across all 6 templates verified');

    // ------------------------------------------------------------------
    // 6. Monthly & calendar-year sequence generation + transition event persistence
    // ------------------------------------------------------------------
    await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { template: 'full_year_month', transitionFrequency: 'monthly', zeroPadding: 4 },
    });

    const m1 = await srv.db.withCompanyDb(1, async tx => {
      const n1 = await generateNextDocNumber(tx, 1, 'invoices', 'invoice_number', 'INV', {
        referenceDate: new Date('2027-01-15T12:00:00Z'),
      });
      const n2 = await generateNextDocNumber(tx, 1, 'invoices', 'invoice_number', 'INV', {
        referenceDate: new Date('2027-01-20T12:00:00Z'),
      });
      const n3 = await generateNextDocNumber(tx, 1, 'invoices', 'invoice_number', 'INV', {
        referenceDate: new Date('2027-02-01T12:00:00Z'),
      });
      return [n1, n2, n3];
    });
    assert.deepEqual(m1, ['INV-2027-01-0001', 'INV-2027-01-0002', 'INV-2027-02-0001']);

    // Verify transition event was logged automatically without visiting Settings
    const transitionEvents = await srv.db.withCompanyDb(1, async tx => {
      const r = await tx.query<{ previous_period_key: string | null; new_period_key: string }>(
        `SELECT previous_period_key, new_period_key
           FROM tenant_numbering_transition_events
          WHERE company_id = $1
          ORDER BY id ASC`,
        [1]
      );
      return r.rows;
    });
    assert.ok(
      transitionEvents.some(e => e.new_period_key === '2027-02'),
      `Expected automatic transition event to 2027-02, got ${JSON.stringify(transitionEvents)}`
    );
    console.log('  [PASS] Automatic monthly rollover INV-2027-01-0002 -> INV-2027-02-0001 logged');

    // Never-reset monotonic sequence check on Tenant B
    const bSeq = await srv.db.withCompanyDb(tenantBId, async tx => {
      const b1 = await generateNextDocNumber(tx, tenantBId, 'invoices', 'invoice_number', 'INV', {
        referenceDate: new Date('2027-01-10T12:00:00Z'),
      });
      const b2 = await generateNextDocNumber(tx, tenantBId, 'invoices', 'invoice_number', 'INV', {
        referenceDate: new Date('2028-06-15T12:00:00Z'),
      });
      const bSku = await generateSkuCode(tx, tenantBId, 'printed_product', {
        referenceDate: new Date('2027-01-10T12:00:00Z'),
      });
      return { b1, b2, bSku };
    });
    assert.equal(bSeq.b1, 'BP-INV-27-000001');
    assert.equal(bSeq.b2, 'BP-INV-27-000002', 'Never-reset frequency must keep monotonic counter without changing period');
    assert.equal(bSeq.bSku, 'BP-SKU-27-000001');
    console.log('  [PASS] Never-reset sequence stayed monotonic across year change on Tenant B');

    // ------------------------------------------------------------------
    // 7. Concurrent creation & permanent SKU uniqueness across template switches
    // ------------------------------------------------------------------
    const skuSwitchA = await tenantA.request('POST', '/api/inventory', {
      body: {
        name: 'Monthly Brochure',
        itemType: 'printed_product',
        salesPrice: 40,
        autoGenerateSku: true,
      },
    });
    assert.equal(skuSwitchA.status, 201);
    const issuedMonthlySku = String(skuSwitchA.json.item.sku);
    assert.match(issuedMonthlySku, /^SKU-\d{4}-\d{2}-0001$/);

    // Switch back to phase_year and verify previously issued SKU is untouched
    await tenantA.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { template: 'phase_year', transitionFrequency: 'financial_year', phase: 8, zeroPadding: 4 },
    });
    const parallelSkusB = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        tenantB.request('POST', '/api/inventory', {
          body: {
            name: `Blue Press Item ${idx + 1}`,
            itemType: 'raw_material',
            salesPrice: 15,
            autoGenerateSku: true,
          },
        })
      )
    );
    const bSkuList = parallelSkusB.map(r => {
      assert.equal(r.status, 201, `Tenant B SKU ${r.status}: ${r.text}`);
      return String(r.json.item.sku);
    });
    assert.equal(new Set(bSkuList).size, 5, 'Concurrent SKUs on Tenant B must be unique');
    for (const sku of bSkuList) {
      assert.match(sku, /^BP-SKU-\d{2}-00000[2-6]$/);
    }

    // Confirm Tenant A historical SKU still intact and untouched
    const checkInvA = await tenantA.request('GET', '/api/inventory');
    assert.equal(checkInvA.status, 200);
    assert.ok(
      (checkInvA.json.items || []).some((it: any) => it.sku === issuedMonthlySku),
      'Historical SKU from prior template must remain unchanged'
    );

    // Re-read config via fresh DB transaction (restart recovery check)
    const recoveredA = await srv.db.withCompanyDb(1, async tx =>
      resolveUnifiedNumberingConfig(tx, 1)
    );
    const recoveredB = await srv.db.withCompanyDb(tenantBId, async tx =>
      resolveUnifiedNumberingConfig(tx, tenantBId)
    );
    assert.equal(recoveredA.template, 'phase_year');
    assert.equal(recoveredA.phase, 8);
    assert.equal(recoveredB.template, 'company_prefix_year');
    assert.equal(recoveredB.companyPrefix, 'BP');
    assert.equal(recoveredB.zeroPadding, 6);
    console.log('  [PASS] Concurrent SKUs unique, historical SKU preserved, and restart recovery verified');

    console.log('\n✅ All Multi-Tenant Configurable Numbering Engine scenarios passed!');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
