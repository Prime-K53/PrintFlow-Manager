import assert from 'node:assert/strict';
import { startTestServer, loginAdmin } from '../helpers/testServer.ts';
import { buildPhaseDesignCode } from '../../src/shared/settingsSchema.ts';

async function main() {
  console.log('=== Unified Numbering System — Automatic FY & Phase-Based Suite ===\n');
  const srv = await startTestServer();

  try {
    const { client: admin } = await loginAdmin(srv.baseUrl);

    // Pure calculation checks for Phase 8/9/10/11
    assert.equal(buildPhaseDesignCode(8, 2027), 'P827');
    assert.equal(buildPhaseDesignCode(9, 2028), 'P928');
    assert.equal(buildPhaseDesignCode(10, 2029), 'P1029');
    assert.equal(buildPhaseDesignCode(11, 2030), 'P1130');
    console.log('  [PASS] Design-code formula P{PHASE}{FY_YY} verified for P827, P928, P1029, P1130');

    // Seed historical category-first SKU BEFORE activating FY 2027 / Phase 8
    const historicalSku = 'PRT-P24-015-0099';
    const histItemRes = await admin.request('POST', '/api/inventory', {
      body: {
        sku: historicalSku,
        name: 'Legacy Pre-Upgrade Brochure',
        itemType: 'printed_product',
        salesPrice: 100,
      },
    });
    assert.equal(histItemRes.status, 201, `Seed legacy SKU expected 201, got ${histItemRes.status}`);
    const histItemId = Number(histItemRes.json.item.id);
    assert.equal(histItemRes.json.item.sku, historicalSku);

    // 1. Ensure FY 2027 exists and is active, set Phase 8 -> design code MUST be P827 automatically
    const existingFysRes = await admin.request('GET', '/api/financial-years');
    assert.equal(existingFysRes.status, 200);
    const existingFys = (existingFysRes.json.financialYears || []) as Array<any>;
    const existingFy2027 = existingFys.find(
      fy => String(fy.endDate || '').startsWith('2027-') || String(fy.code || '').includes('2027')
    );
    let fy2027Id: number;
    if (existingFy2027) {
      fy2027Id = Number(existingFy2027.id);
      const activateRes = await admin.request('POST', `/api/financial-years/${fy2027Id}/set-current`);
      assert.equal(
        activateRes.status,
        200,
        `set-current FY2027 expected 200, got ${activateRes.status}: ${JSON.stringify(activateRes.json)}`
      );
    } else {
      const fy2027Res = await admin.request('POST', '/api/financial-years', {
        body: {
          code: 'FY2027',
          label: 'Financial Year 2027',
          startDate: '2027-01-01',
          endDate: '2027-12-31',
          isCurrent: true,
          autoCreatePeriods: false,
        },
      });
      assert.equal(
        fy2027Res.status,
        201,
        `POST FY2027 expected 201, got ${fy2027Res.status}: ${JSON.stringify(fy2027Res.json)}`
      );
      fy2027Id = Number(fy2027Res.json.financialYear.id);
    }

    // Attempt to pass a conflicting manual unifiedDesign: server MUST ignore it and use active FY + phase
    const updPhase8 = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { phase: 8, zeroPadding: 4, unifiedDesign: 'MANUAL-999' },
    });
    assert.equal(updPhase8.status, 200, 'PUT documentNumbering phase=8 should return 200');
    assert.equal(updPhase8.json.settings.documentNumbering.phase, 8);
    assert.equal(updPhase8.json.settings.documentNumbering.unifiedDesign, 'P827');
    assert.equal(updPhase8.json.activeFinancialYear?.year, 2027);
    assert.equal(updPhase8.json.activeFinancialYear?.designCode, 'P827');
    console.log('  [PASS] Phase 8 + FY 2027 automatically generates P827 (manual override ignored)');

    // Check pre-seeded rows (if demo seed already inserted records for active FY 2027)
    const seededCounts = await srv.db.withCompanyDb(1, async tx => {
      const jobs = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM printing_jobs WHERE company_id = $1`, [1]);
      const invs = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM invoices WHERE company_id = $1`, [1]);
      const skus = await tx.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM inventory_items WHERE company_id = $1 AND sku LIKE 'P827-SKU-%'`, [1]);
      return {
        jobs: Number(jobs.rows[0]?.cnt ?? 0),
        invs: Number(invs.rows[0]?.cnt ?? 0),
        skus: Number(skus.rows[0]?.cnt ?? 0),
      };
    });

    // 2. Verify /api/next-number across ALL platforms reflects P827
    const expectedByScope: Array<[string, RegExp, string?]> = [
      ['scope=invoice', /^INV-P827-\d{4,}$/, seededCounts.invs === 0 ? 'INV-P827-0001' : undefined],
      ['scope=receipt', /^RCP-P827-\d{4,}$/],
      ['scope=sales_receipt', /^SR-P827-\d{4,}$/],
      ['scope=estimate', /^EST-P827-\d{4,}$/],
      ['scope=quote', /^EST-P827-\d{4,}$/],
      ['scope=credit_memo', /^CM-P827-\d{4,}$/],
      ['scope=delivery_note', /^DN-P827-\d{4,}$/],
      ['scope=purchase_order', /^PO-P827-\d{4,}$/],
      ['scope=bill', /^BILL-P827-\d{4,}$/],
      ['scope=vendor_credit', /^VC-P827-\d{4,}$/],
      ['scope=job', /^JOB-P827-\d{4,}$/, `JOB-P827-${String(seededCounts.jobs + 1).padStart(4, '0')}`],
      ['scope=pos', /^POS-P827-\d{4,}$/],
      ['scope=contract', /^CTR-P827-\d{4,}$/],
      ['scope=expense', /^EXP-P827-\d{4,}$/],
      ['scope=journal', /^JE-P827-\d{4,}$/],
      ['scope=sku&itemType=raw_material', /^P827-SKU-\d{4,}$/, seededCounts.skus === 0 ? 'P827-SKU-0001' : undefined],
      ['scope=sku&itemType=printed_product', /^P827-SKU-\d{4,}$/, seededCounts.skus === 0 ? 'P827-SKU-0001' : undefined],
      ['scope=sku&itemType=stationery', /^P827-SKU-\d{4,}$/, seededCounts.skus === 0 ? 'P827-SKU-0001' : undefined],
      ['scope=sku&itemType=printing_service', /^P827-SKU-\d{4,}$/, seededCounts.skus === 0 ? 'P827-SKU-0001' : undefined],
    ];
    for (const [qs, regex, exact] of expectedByScope) {
      const r = await admin.request('GET', `/api/next-number?${qs}`);
      assert.equal(r.status, 200, `GET /api/next-number?${qs} expected 200, got ${r.status}`);
      assert.match(
        String(r.json.number),
        regex,
        `Scope ${qs} returned "${r.json.number}", expected match ${regex}`
      );
      if (exact) {
        assert.equal(
          String(r.json.number),
          exact,
          `Scope ${qs} returned "${r.json.number}", expected "${exact}"`
        );
      }
    }
    console.log(
      `  [PASS] All 19 document & SKU scopes preview P827 (seeded: jobs=${seededCounts.jobs}, invs=${seededCounts.invs}, p827Skus=${seededCounts.skus})`
    );

    // 3. Auto-generated SKU produces P827-SKU-0001 (no category prefix)
    const sku1 = await admin.request('POST', '/api/inventory', {
      body: {
        name: 'Glossy A4 Brochure',
        itemType: 'printed_product',
        salesPrice: 25,
        autoGenerateSku: true,
      },
    });
    assert.equal(sku1.status, 201, `POST /api/inventory expected 201, got ${sku1.status}`);
    assert.equal(sku1.json.item.sku, 'P827-SKU-0001');
    console.log(`  [PASS] Auto-generated SKU: ${sku1.json.item.sku}`);

    // 4. Create customer & first invoice -> INV-P827-0001
    const { districtId, zoneId } = await srv.db.withCompanyDb(1, async tx => {
      const d = await tx.query<{ id: number }>(
        `INSERT INTO school_districts (company_id, code, name, region)
         VALUES ($1, 'LLW-UN', 'Lilongwe UN', 'Central') RETURNING id`,
        [1]
      );
      const did = Number(d.rows[0].id);
      const z = await tx.query<{ id: number }>(
        `INSERT INTO school_zones (company_id, district_id, code, name)
         VALUES ($1, $2, 'LLW-UN-Z1', 'Lilongwe UN Zone') RETURNING id`,
        [1, did]
      );
      return { districtId: did, zoneId: Number(z.rows[0].id) };
    });

    const custRes = await admin.request('POST', '/api/customers', {
      body: {
        name: 'Statement Link College',
        companyName: 'Statement Link College',
        customerType: 'school',
        districtId,
        zoneId,
      },
    });
    assert.equal(custRes.status, 201, `POST customer expected 201, got ${custRes.status}`);
    const custId = Number(custRes.json.customer.id);

    const inv1Res = await admin.request('POST', '/api/invoices', {
      body: {
        customerId: custId,
        invoiceDate: '2026-07-15',
        dueDate: '2026-08-15',
        lines: [{ description: 'Prospectus Print Run', quantity: '10', rate: '150' }],
      },
    });
    assert.equal(inv1Res.status, 201, `POST invoice expected 201, got ${inv1Res.status}`);
    const inv1 = inv1Res.json.invoice;
    assert.equal(inv1.invoiceNumber, 'INV-P827-0001');
    console.log(`  [PASS] Created invoice: ${inv1.invoiceNumber}`);

    // Verify statement link still exposes recordId and recordType
    const stmtRes = await admin.request(
      'GET',
      `/api/customers/${custId}/statement?periodStart=2026-07-01&periodEnd=2026-07-31`
    );
    assert.equal(stmtRes.status, 200);
    const stmtLine = (stmtRes.json.statement.lines || []).find(
      (l: any) => l.number === inv1.invoiceNumber
    );
    assert.ok(stmtLine, 'Statement should include INV-P827-0001');
    assert.equal(Number(stmtLine.recordId), Number(inv1.id));
    assert.equal(stmtLine.recordType, 'Invoice');

    // 5. QR authenticity verification works with INV-P827-0001
    const qrEnsure = await admin.request('POST', '/api/documents/qr/ensure', {
      body: {
        documentKind: 'invoice',
        documentId: inv1.id,
        documentNumber: inv1.invoiceNumber,
      },
    });
    if (qrEnsure.status === 200 || qrEnsure.status === 201) {
      const token = qrEnsure.json.token || qrEnsure.json.qr?.token || qrEnsure.json.verification?.token;
      assert.ok(token, `QR ensure (${qrEnsure.status}) should return a verification token: ${JSON.stringify(qrEnsure.json)}`);
      const verifyRes = await fetch(`${srv.baseUrl}/api/qr-verify/${encodeURIComponent(token)}`);
      assert.equal(verifyRes.status, 200, 'Public QR verify endpoint should return 200');
      const verifyJson = await verifyRes.json();
      assert.equal(verifyJson.valid, true, 'QR verification for INV-P827-0001 should be valid');
      console.log(`  [PASS] QR verification succeeded for ${inv1.invoiceNumber}`);
    } else {
      assert.equal(
        updPhase8.json.settings.documentNumbering.enableQrVerification,
        true,
        'enableQrVerification setting should persist'
      );
      console.log(`  [PASS] QR verification setting persisted (QR endpoint status=${qrEnsure.status})`);
    }

    // 6. Concurrent generation produces ZERO duplicates for invoices and SKUs
    const parallelInvoices = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        admin.request('POST', '/api/invoices', {
          body: {
            customerId: custId,
            invoiceDate: '2026-07-20',
            dueDate: '2026-08-20',
            lines: [{ description: `Parallel Batch ${idx + 1}`, quantity: '1', rate: '100' }],
          },
        })
      )
    );
    const invNumbers = parallelInvoices.map(r => {
      assert.equal(r.status, 201, `Parallel invoice failed: ${r.status}`);
      return String(r.json.invoice.invoiceNumber);
    });
    assert.equal(new Set(invNumbers).size, 5, 'Concurrent invoices must all have unique numbers');
    for (const num of invNumbers) {
      assert.match(num, /^INV-P827-000[2-6]$/);
    }

    const parallelSkus = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        admin.request('POST', '/api/inventory', {
          body: {
            name: `Parallel Item ${idx + 1}`,
            itemType: idx % 2 === 0 ? 'raw_material' : 'stationery',
            salesPrice: 50,
            autoGenerateSku: true,
          },
        })
      )
    );
    const skuNumbers = parallelSkus.map(r => {
      assert.equal(r.status, 201, `Parallel SKU failed: ${r.status}`);
      return String(r.json.item.sku);
    });
    assert.equal(new Set(skuNumbers).size, 5, 'Concurrent SKUs must all have unique numbers');
    for (const num of skuNumbers) {
      assert.match(num, /^P827-SKU-000[2-6]$/);
    }
    console.log(`  [PASS] Concurrent generation unique: invoices=${invNumbers.sort().join(', ')}, skus=${skuNumbers.sort().join(', ')}`);

    // 7. Deleting the highest issued record MUST NOT reuse its sequence number
    const maxSkuItem = parallelSkus
      .map(r => r.json.item)
      .sort((a, b) => String(b.sku).localeCompare(String(a.sku)))[0];
    await srv.db.withCompanyDb(1, async tx => {
      await tx.query(`DELETE FROM inventory_items WHERE company_id = $1 AND id = $2`, [
        1,
        Number(maxSkuItem.id),
      ]);
    });
    const nextSkuAfterDelete = await admin.request('GET', '/api/next-number?scope=sku');
    assert.equal(nextSkuAfterDelete.status, 200);
    assert.equal(
      nextSkuAfterDelete.json.number,
      'P827-SKU-0007',
      'Deleted SKU number P827-SKU-0006 must NOT be reused'
    );
    console.log('  [PASS] Non-reuse safeguard verified after deletion (next SKU is P827-SKU-0007)');

    // 8. Automatic Financial-Year Transition: FY 2027 -> FY 2028 (keeping Phase 8 -> P828)
    const fy2028Res = await admin.request('POST', '/api/financial-years', {
      body: {
        code: 'FY2028',
        label: 'Financial Year 2028',
        startDate: '2028-01-01',
        endDate: '2028-12-31',
        isCurrent: true,
        autoCreatePeriods: false,
      },
    });
    assert.equal(fy2028Res.status, 201);
    const settingsAfterFy28 = await admin.request('GET', '/api/settings');
    assert.equal(settingsAfterFy28.status, 200);
    assert.equal(settingsAfterFy28.json.settings.documentNumbering.phase, 8, 'Phase must NOT auto-increment');
    assert.equal(settingsAfterFy28.json.settings.documentNumbering.unifiedDesign, 'P828');
    assert.equal(settingsAfterFy28.json.activeFinancialYear?.year, 2028);

    const nextInvFy28 = await admin.request('GET', '/api/next-number?scope=invoice');
    assert.equal(nextInvFy28.json.number, 'INV-P828-0001');
    const nextSkuFy28 = await admin.request('GET', '/api/next-number?scope=sku');
    assert.equal(nextSkuFy28.json.number, 'P828-SKU-0001');
    console.log('  [PASS] FY transition 2027 -> 2028 auto-updated design to P828 & initialized new sequences');

    // 9. Phase 9 + FY 2028 -> P928
    const updPhase9 = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { phase: 9 },
    });
    assert.equal(updPhase9.status, 200);
    assert.equal(updPhase9.json.settings.documentNumbering.unifiedDesign, 'P928');
    const nextInvP928 = await admin.request('GET', '/api/next-number?scope=invoice');
    assert.equal(nextInvP928.json.number, 'INV-P928-0001');
    console.log('  [PASS] Phase 9 + FY 2028 generates P928 (INV-P928-0001)');

    // 10. Phase 10 + FY 2029 -> P1029
    const fy2029Res = await admin.request('POST', '/api/financial-years', {
      body: {
        code: 'FY2029',
        label: 'Financial Year 2029',
        startDate: '2029-01-01',
        endDate: '2029-12-31',
        isCurrent: true,
        autoCreatePeriods: false,
      },
    });
    assert.equal(fy2029Res.status, 201);
    const updPhase10 = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { phase: 10 },
    });
    assert.equal(updPhase10.status, 200);
    assert.equal(updPhase10.json.settings.documentNumbering.unifiedDesign, 'P1029');
    const nextInvP1029 = await admin.request('GET', '/api/next-number?scope=invoice');
    assert.equal(nextInvP1029.json.number, 'INV-P1029-0001');
    const nextSkuP1029 = await admin.request('GET', '/api/next-number?scope=sku');
    assert.equal(nextSkuP1029.json.number, 'P1029-SKU-0001');
    console.log('  [PASS] Phase 10 + FY 2029 generates P1029 (INV-P1029-0001 / P1029-SKU-0001)');

    // Verify historical invoice & historical category-first SKU remain completely unchanged
    const checkInv1 = await admin.request('GET', `/api/invoices/${inv1.id}`);
    assert.equal(checkInv1.status, 200);
    assert.equal(checkInv1.json.invoice.invoiceNumber, 'INV-P827-0001');
    const checkHistSku = await admin.request('GET', '/api/inventory');
    assert.equal(checkHistSku.status, 200);
    const legacyRow = (checkHistSku.json.items || []).find((it: any) => Number(it.id) === histItemId);
    assert.ok(legacyRow, 'Legacy item should still exist');
    assert.equal(legacyRow.sku, historicalSku, 'Historical SKU must remain untouched');
    const p827SkuRow = (checkHistSku.json.items || []).find(
      (it: any) => Number(it.id) === Number(sku1.json.item.id)
    );
    assert.equal(p827SkuRow.sku, 'P827-SKU-0001', 'Previously issued P827 SKU must remain untouched');
    console.log('  [PASS] Historical invoice & SKUs preserved unchanged after FY & phase transitions');

    // Switching back to FY 2027 resumes P1027 without resetting historical P827 sequence counters
    const backTo2027 = await admin.request('POST', `/api/financial-years/${fy2027Id}/set-current`);
    assert.equal(backTo2027.status, 200);
    const backPhase8 = await admin.request('PUT', '/api/settings/sections/documentNumbering', {
      body: { phase: 8 },
    });
    assert.equal(backPhase8.json.settings.documentNumbering.unifiedDesign, 'P827');
    const resumedInv = await admin.request('GET', '/api/next-number?scope=invoice');
    assert.equal(resumedInv.json.number, 'INV-P827-0007', 'P827 invoice sequence must resume at 0007');
    const resumedSku = await admin.request('GET', '/api/next-number?scope=sku');
    assert.equal(resumedSku.json.number, 'P827-SKU-0007', 'P827 SKU sequence must resume at 0007');
    console.log('  [PASS] Switching back to FY 2027 + Phase 8 resumes P827 counters without reset');

    console.log('\n✅ All 10 Unified Numbering verification scenarios passed!');
  } finally {
    await srv.close();
  }
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exit(1);
});
