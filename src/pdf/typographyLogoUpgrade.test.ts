// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { describe, it, expect } from 'vitest';
import { renderToBuffer } from '@react-pdf/renderer';
import { PrimeDocument } from './PrimeDocument';
import { StatementTemplate } from './StatementTemplate';
import { StatementSummaryTemplate } from './StatementSummaryTemplate';
import { generateCustomerAgreementPdfBuffer } from '../server/services/customerAgreementPdfService';
import {
  DEFAULT_LOGO_WIDTH_MM,
  mmToPdfPt,
  scaledRoleSize,
} from './typeScale';
import { resolvePrimeTemplateSettingsForDocument } from './templateConfig';
import { createServerDatabase } from '../server/db';
import { loadServerConfig } from '../server/config';
import { readMasterSettingsBundle, updateSettingsSection } from '../server/services/settingsService';
import { hasPermission } from '../server/permissions';
import {
  captureDocumentRenderSnapshot,
  getCompanyPdfDesignSettings,
  resolveDocumentRenderDesign,
} from '../server/services/documentRenderSnapshotService';

// Minimal valid 1x1 PNG & 2x1 PNG (wide aspect ratio test) & tiny JPEG for @react-pdf/renderer
const WIDE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAABgCAIAAADjKTx/AAAB/ElEQVR4nO3TsUkYABRFUTdIk53SpE2fVjKFI1tY2GWBICLK+5ccOAM8/uc+fPv5BEQ9zBcAHyZgCBMwhAkYwgQMYf8I+Puf3/+t55dXOEvAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAAiZMwAImTMACJkzAXxXwfDlnCThw6/lyzhJw4Nbz5Zwl4MCt58s5S8CBW8+Xc5aAA7eeL+csAQduPV/OWQIO3Hq+nLMEHLj1fDlnCThw6/lyzhJw4Nbz5Zwl4MCt58s5S8CBW8+Xc5aAk7eGTydgARMmYAETJmABEyZgARMmYAETJmABEyZgARMmYAETJuCvCvjHr0eG5mkJ+AQBR83TEvAJAo6apyXgEwQcNU9LwCcIOGqeloBPEHDUPC0BnyDgqHlaAj5BwFHztAR8goCj5mkJ+IT5h+ANAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBhAhYwYQIWMGECFjBh7woYqBAwhAkYwgQMYQKGMAFD2F/2VL9RNSPU9gAAAABJRU5ErkJggg==';
const INSPECT_DIR = '/tmp/pdf-typography-inspect';

const LONG_COMPANY = 'Prime Integrated Commercial & Educational Printing Press Malawi Limited (Subsidiary Holdings)';
const LONG_CUSTOMER = 'St. Patrick’s International Boarding Secondary School & Technical Examinations Centre — Science & Humanities Campus';
const LONG_DESC =
  'Full-colour A4 duplex offset-printed National Mock Examination Booklet (128gsm gloss cover, 80gsm bond inner pages, saddle-stitched with sequential barcode numbering and tamper-evident shrink wrap packaging)';

async function renderPrimeBuffer(type: any, data: any, config: any): Promise<Buffer> {
  const el = React.createElement(PrimeDocument, { type, data, configOverride: config });
  const buf = await renderToBuffer(el as any);
  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
}

describe('Multi-tenant PDF typography, logo sizing, snapshots & validation', () => {
  it('enforces migration 0191 preservation, new-company defaults, isolation, strict validation & immutable snapshots', async () => {
    const db = await createServerDatabase(loadServerConfig(), { inMemory: true, seedDemo: false });
    try {
      let compAId = 0;
      let compBId = 0;
      let compNewId = 0;
      await db.withSystemDb(async tx => {
        const a = await tx.query<{ id: number }>(
          `INSERT INTO companies (name, legal_name, slug, base_currency, currency_symbol) VALUES ('Tenant Alpha Print', 'Tenant Alpha Print Ltd', 'tenant-alpha-print', 'MWK', 'K') RETURNING id`
        );
        const b = await tx.query<{ id: number }>(
          `INSERT INTO companies (name, legal_name, slug, base_currency, currency_symbol) VALUES ('Tenant Beta Press', 'Tenant Beta Press Ltd', 'tenant-beta-press', 'MWK', 'K') RETURNING id`
        );
        compAId = Number(a.rows[0].id);
        compBId = Number(b.rows[0].id);

        // Simulate pre-upgrade Tenant Alpha settings (legacy 12pt -> rendered 10pt, 140pt -> 50mm)
        await tx.query(
          `INSERT INTO company_settings (company_id, setting_key, setting_value)
           VALUES ($1, 'master_settings.pdfTemplates', $2)
           ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
          [
            compAId,
            JSON.stringify({
              engine: 'Classic',
              accentColor: '#146b60',
              fontFamily: 'Helvetica',
              companyNameFontSize: 18,
              bodyFontSize: 12,
              logoWidth: 140,
            }),
          ]
        );
        // Simulate pre-upgrade Tenant Beta settings (11pt, 100pt -> 35mm)
        await tx.query(
          `INSERT INTO company_settings (company_id, setting_key, setting_value)
           VALUES ($1, 'master_settings.pdfTemplates', $2)
           ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
          [
            compBId,
            JSON.stringify({
              engine: 'Modern',
              accentColor: '#1e3a8a',
              fontFamily: 'Times-Roman',
              companyNameFontSize: 14,
              bodyFontSize: 11,
              logoWidth: 100,
            }),
          ]
        );

        // Re-run migration 0191 backfill SQL idempotently to verify preservation logic
        const migSql = fs.readFileSync(path.resolve(process.cwd(), 'db/migrations/0191_document_render_snapshots.up.sql'), 'utf8');
        await tx.exec(migSql);

        // Create a brand-new company AFTER migration 0191
        const n = await tx.query<{ id: number }>(
          `INSERT INTO companies (name, legal_name, slug, base_currency, currency_symbol) VALUES ('New Tenant Gamma', 'New Tenant Gamma Ltd', 'new-tenant-gamma', 'MWK', 'K') RETURNING id`
        );
        compNewId = Number(n.rows[0].id);
      });

      // Verify existing tenants preserved their pre-upgrade font size & logo width
      await db.withCompanyDb(compAId, async tx => {
        const cfgA = await getCompanyPdfDesignSettings(tx, compAId);
        expect(cfgA.transactionFontSize).toBe(10);
        expect(cfgA.statementFontSize).toBe(10);
        expect(cfgA.transactionLogoWidthMm).toBe(50);
        expect(cfgA.statementLogoWidthMm).toBe(50);
      });

      await db.withCompanyDb(compBId, async tx => {
        const cfgB = await getCompanyPdfDesignSettings(tx, compBId);
        expect(cfgB.transactionFontSize).toBe(11);
        expect(cfgB.statementFontSize).toBe(11);
        expect(cfgB.transactionLogoWidthMm).toBe(35);
        expect(cfgB.statementLogoWidthMm).toBe(35);
      });

      // Verify new company gets exact new defaults: 10pt & 30mm
      await db.withCompanyDb(compNewId, async tx => {
        const cfgNew = await getCompanyPdfDesignSettings(tx, compNewId);
        expect(cfgNew.transactionFontSize).toBe(10);
        expect(cfgNew.statementFontSize).toBe(10);
        expect(cfgNew.transactionLogoWidthMm).toBe(DEFAULT_LOGO_WIDTH_MM);
        expect(cfgNew.statementLogoWidthMm).toBe(DEFAULT_LOGO_WIDTH_MM);
      });

      const adminActor: any = {
        userId: null,
        username: 'admin@alpha.test',
        companyId: compAId,
        email: 'admin@alpha.test',
        role: 'Administrator' as const,
      };

      // RBAC permission enforced on PUT /api/settings/sections/:section
      expect(hasPermission('Administrator', 'companies:settings:write')).toBe(true);
      expect(hasPermission('Bookkeeper', 'companies:settings:write')).toBe(false);
      expect(hasPermission('Read-Only', 'companies:settings:write')).toBe(false);

      // Strict server-side validation rejects invalid inputs with 400 (no silent clamping)
      await db.withCompanyDb(compAId, async tx => {
        for (const bad of [8.5, 14.5, 10.3, 'abc', '']) {
          await expect(
            updateSettingsSection(tx, compAId, adminActor, 'pdfTemplates', {
              transactionFontSize: bad,
            })
          ).rejects.toMatchObject({ statusCode: 400 });
        }
        for (const badMm of [10, 65, 22, 'wide']) {
          await expect(
            updateSettingsSection(tx, compAId, adminActor, 'pdfTemplates', {
              statementLogoWidthMm: badMm,
            })
          ).rejects.toMatchObject({ statusCode: 400 });
        }
      });

      // Capture snapshot for Invoice #101 under Alpha's original settings (10pt / 50mm)
      await db.withCompanyDb(compAId, async tx => {
        const snap = await captureDocumentRenderSnapshot(tx, compAId, {
          documentKind: 'invoice',
          documentId: 101,
          documentNumber: 'INV-101',
          source: 'test_issue',
        });
        expect(snap.contentFontSize).toBe(10);
        expect(snap.logoWidthMm).toBe(50);

        // Update Alpha's transaction & statement settings independently
        await updateSettingsSection(tx, compAId, adminActor, 'pdfTemplates', {
          transactionFontSize: 12.5,
          transactionLogoWidthMm: 45,
          statementFontSize: 13.5,
          statementLogoWidthMm: 60,
        });

        const after = await readMasterSettingsBundle(tx, compAId);
        expect(after.settings.pdfTemplates.transactionFontSize).toBe(12.5);
        expect(after.settings.pdfTemplates.transactionLogoWidthMm).toBe(45);
        expect(after.settings.pdfTemplates.statementFontSize).toBe(13.5);
        expect(after.settings.pdfTemplates.statementLogoWidthMm).toBe(60);

        // Issued Invoice #101 keeps its ORIGINAL 10pt / 50mm snapshot!
        const reprintSnap = await resolveDocumentRenderDesign(tx, compAId, {
          documentKind: 'invoice',
          documentId: 101,
        });
        expect(reprintSnap.fromSnapshot).toBe(true);
        expect(reprintSnap.contentFontSize).toBe(10);
        expect(reprintSnap.logoWidthMm).toBe(50);

        // New draft Invoice #102 uses the NEW 12.5pt / 45mm live settings!
        const newDraft = await resolveDocumentRenderDesign(tx, compAId, {
          documentKind: 'invoice',
          documentId: 102,
        });
        expect(newDraft.fromSnapshot).toBe(false);
        expect(newDraft.contentFontSize).toBe(12.5);
        expect(newDraft.logoWidthMm).toBe(45);
      });

      // Verify snapshot table enforces DB-level immutability (in its own tx since trigger aborts tx)
      await expect(
        db.withCompanyDb(compAId, async tx => {
          await tx.query(
            `UPDATE document_render_snapshots SET content_font_size = 14 WHERE company_id = $1 AND document_id = 101`,
            [compAId]
          );
        })
      ).rejects.toThrow(/immutable/i);

      // Verify Tenant Beta remained completely isolated!
      await db.withCompanyDb(compBId, async tx => {
        const cfgB = await getCompanyPdfDesignSettings(tx, compBId);
        expect(cfgB.transactionFontSize).toBe(11);
        expect(cfgB.statementFontSize).toBe(11);
        expect(cfgB.transactionLogoWidthMm).toBe(35);
        expect(cfgB.statementLogoWidthMm).toBe(35);
        // Cross-tenant snapshot lookup returns null
        const crossSnap = await resolveDocumentRenderDesign(tx, compBId, {
          documentKind: 'invoice',
          documentId: 101,
        });
        expect(crossSnap.fromSnapshot).toBe(false);
        expect(crossSnap.contentFontSize).toBe(11);
      });
    } finally {
      await db.close();
    }
  }, 30_000);

  it('resolves snapshot override over live settings in templateConfig', () => {
    const cfg = {
      invoiceTemplates: {
        transactionFontSize: 14,
        transactionLogoWidthMm: 60,
        fontFamily: 'Courier',
      },
    };
    const resolved = resolvePrimeTemplateSettingsForDocument(cfg, 'INVOICE', {
      documentGroup: 'transaction',
      contentFontSize: 12.5,
      logoWidthMm: 30,
      fontFamily: 'Helvetica',
      accentColor: '#146b60',
    });
    expect(resolved.fromSnapshot).toBe(true);
    expect(resolved.bodyFontSize).toBe(12.5);
    expect(resolved.logoWidthMm).toBe(30);
    expect(resolved.logoWidth).toBe(mmToPdfPt(30));
    expect(resolved.fontFamily).toBe('Helvetica');
    expect(scaledRoleSize('documentTitle', 12.5)).toBe(20);
  });

  it('renders complex multi-page PDFs across 9pt, 10pt, 12.5pt, and 14pt with 15mm, 30mm, and 60mm logos', async () => {
    fs.mkdirSync(INSPECT_DIR, { recursive: true });
    const manyItems = Array.from({ length: 28 }, (_, i) => ({
      description: `${i + 1}. ${LONG_DESC.slice(0, i % 3 === 0 ? 180 : 65)}`,
      desc: `${i + 1}. ${LONG_DESC.slice(0, i % 3 === 0 ? 180 : 65)}`,
      quantity: 125 + i * 10,
      qty: 125 + i * 10,
      rate: 4500.5,
      price: 4500.5,
      amount: (125 + i * 10) * 4500.5,
      total: (125 + i * 10) * 4500.5,
    }));
    const grandTotal = manyItems.reduce((acc, it) => acc + it.total, 0);

    const baseInvoiceData = {
      invoiceNumber: 'INV-2026-00987',
      date: '2026-06-15',
      dueDate: '2026-07-15',
      terms: 'Net 30',
      status: 'sent',
      customerName: LONG_CUSTOMER,
      customerAddress: 'Plot 428/9, Independence Avenue, Capital City, Lilongwe, Malawi',
      customerPhone: '+265 999 000 111',
      currency: 'MWK',
      subtotal: grandTotal,
      taxRate: 0.165,
      taxAmount: grandTotal * 0.165,
      total: grandTotal * 1.165,
      totalAmount: grandTotal * 1.165,
      amountPaid: 5000000,
      balanceDue: grandTotal * 1.165 - 5000000,
      lines: manyItems,
      items: manyItems,
      notes: 'Thank you for printing with us. All bank transfers must quote the invoice number.',
    };

    // Matrix across sizes & logo widths for Invoices (also save sample PDFs for visual inspection)
    const matrix: Array<{ font: number; logoMm: number; engine: string; saveAs?: string }> = [
      { font: 9, logoMm: 15, engine: 'Classic', saveAs: 'invoice_9pt_15mm.pdf' },
      { font: 10, logoMm: 30, engine: 'Classic', saveAs: 'invoice_10pt_30mm.pdf' },
      { font: 12.5, logoMm: 45, engine: 'Classic', saveAs: 'invoice_12_5pt_45mm.pdf' },
      { font: 14, logoMm: 60, engine: 'Classic', saveAs: 'invoice_14pt_60mm.pdf' },
      { font: 12.5, logoMm: 60, engine: 'Modern' },
      { font: 12.5, logoMm: 60, engine: 'Professional' },
      { font: 12.5, logoMm: 60, engine: 'Clean' },
    ];

    for (const c of matrix) {
      const cfg = {
        companyName: LONG_COMPANY,
        address: 'Area 3, Kamuzu Procession Road, Lilongwe',
        phone: '+265 999 123 456',
        email: 'billing@primeprinting.mw',
        logoBase64: WIDE_PNG_DATA_URL,
        currencySymbol: 'K',
        invoiceTemplates: {
          engine: c.engine,
          fontFamily: 'Helvetica',
          accentColor: '#146b60',
          transactionFontSize: c.font,
          transactionLogoWidthMm: c.logoMm,
          statementFontSize: 13,
          statementLogoWidthMm: 50,
          showCompanyLogo: true,
        },
      };
      const buf = await renderPrimeBuffer('INVOICE', baseInvoiceData, cfg);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
      expect(buf.length).toBeGreaterThan(2000);
      if (c.saveAs) {
        fs.writeFileSync(path.join(INSPECT_DIR, c.saveAs), buf);
      }
    }

    // Other transaction documents
    const txCfg = {
      companyName: LONG_COMPANY,
      logoBase64: WIDE_PNG_DATA_URL,
      currencySymbol: 'K',
      invoiceTemplates: {
        engine: 'Classic',
        transactionFontSize: 12.5,
        transactionLogoWidthMm: 45,
        showCompanyLogo: true,
      },
    };
    for (const [docType, extra] of [
      ['QUOTATION', { quoteNumber: 'EST-001' }],
      ['PO', { poNumber: 'PO-001', supplierName: 'Paper Suppliers Ltd' }],
      ['DELIVERY_NOTE', { deliveryNumber: 'DN-001' }],
      ['RECEIPT', { receiptNumber: 'RCP-001', amountReceived: 250000, paymentMethod: 'Bank Transfer' }],
    ] as const) {
      const buf = await renderPrimeBuffer(docType, { ...baseInvoiceData, ...extra }, txCfg);
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    }

    // Statements & Summary (using 14pt / 60mm)
    const stmtCfg = {
      companyName: LONG_COMPANY,
      logoBase64: WIDE_PNG_DATA_URL,
      currencySymbol: 'K',
      invoiceTemplates: {
        engine: 'Classic',
        statementFontSize: 14,
        statementLogoWidthMm: 60,
        transactionFontSize: 9,
        transactionLogoWidthMm: 15,
        showCompanyLogo: true,
      },
    };
    const stmtBuf = await renderToBuffer(
      React.createElement(StatementTemplate, {
        configOverride: stmtCfg,
        data: {
          statementNumber: 'STMT-2026-0055',
          currency: 'K',
          startDate: '2026-01-01',
          endDate: '2026-06-30',
          openingBalance: 1250000,
          closingBalance: 48250000,
          customer: {
            businessName: LONG_CUSTOMER,
            address: 'Area 14, Lilongwe',
            cityStateZip: 'Lilongwe, Malawi',
            phone: '+265 999 888 777',
          },
          entries: manyItems.slice(0, 18).map((it, idx) => ({
            date: `2026-05-${String((idx % 28) + 1).padStart(2, '0')}`,
            id: `INV-${100 + idx}`,
            memo: it.description,
            debit: it.total,
            credit: idx % 3 === 0 ? 1500000 : 0,
            runningBalance: 1250000 + it.total * (idx + 1),
          })),
        },
      }) as any
    );
    expect(Buffer.from(stmtBuf).subarray(0, 5).toString('ascii')).toBe('%PDF-');
    fs.writeFileSync(path.join(INSPECT_DIR, 'statement_14pt_60mm.pdf'), Buffer.from(stmtBuf));

    const summaryBuf = await renderToBuffer(
      React.createElement(StatementSummaryTemplate, {
        configOverride: stmtCfg,
        data: {
          customerName: LONG_CUSTOMER,
          statementNumber: 'STMT-SUM-0055',
          startDate: '2026-01-01',
          endDate: '2026-06-30',
          totalDebit: grandTotal,
          totalCredit: 5000000,
          closingBalance: grandTotal - 5000000,
          transactions: manyItems.slice(0, 16).map((it, idx) => ({
            date: `2026-05-${String((idx % 28) + 1).padStart(2, '0')}`,
            reference: `INV-${200 + idx}`,
            description: it.description,
            debit: it.total,
            credit: 0,
            balance: it.total,
          })),
        } as any,
      }) as any
    );
    expect(Buffer.from(summaryBuf).subarray(0, 5).toString('ascii')).toBe('%PDF-');
    fs.writeFileSync(path.join(INSPECT_DIR, 'statement_summary_14pt_60mm.pdf'), Buffer.from(summaryBuf));

    // Customer Agreement PDF at 12.5pt / 60mm
    const agrBuf = await generateCustomerAgreementPdfBuffer({
      contractReference: 'AGR-2026-0091',
      status: 'executed',
      versionLabel: 'v2.0',
      title: 'PRINTING SERVICES & DEFERRED PAYMENT AGREEMENT',
      subtitle: 'Standard Academic Supply Contract',
      headerTagline: 'Quality Printing Delivered On Time Across Malawi',
      footerContactLine: null,
      supplierName: LONG_COMPANY,
      supplierLogoDataUrl: WIDE_PNG_DATA_URL,
      supplierAddress: 'Area 3, Lilongwe, Malawi',
      supplierContact: '+265 999 123 456 | contracts@primeprinting.mw',
      customerName: LONG_CUSTOMER,
      branchName: 'Main Examinations Campus',
      customerAddress: 'P.O. Box 1234, Lilongwe, Malawi',
      customerContact: '+265 888 777 666 | bursar@stpatricks.mw',
      preamble: 'This Agreement sets out the terms for examination and commercial printing services.',
      sections: [
        {
          number: 1,
          heading: '1. Scope of Supply & Printing Specifications',
          bodyParagraphs: [
            'The Supplier shall print, bind, package, and deliver examination booklets and institutional stationery in accordance with each approved Purchase Order.',
          ],
          bullets: [
            'Standard turnaround time is 5 business days from artwork confirmation.',
            'Confidential examination materials are sealed in tamper-evident packages.',
          ],
        },
        {
          number: 2,
          heading: '2. Payment Terms & Settlement Schedule',
          bodyParagraphs: [
            'Invoices are payable within 30 calendar days of delivery against an official signed Delivery Note.',
          ],
        },
      ],
      effectiveDate: '2026-01-01',
      expiryDate: '2026-12-31',
      contentSha256: 'abc123def456',
      latePaymentFeePct: 25,
      legalReviewFlagged: false,
      isLocked: true,
      isIntegrityVerified: true,
      executedAtUtc: '2026-01-05T10:00:00Z',
      executedAtLocal: '05 Jan 2026, 12:00 CAT',
      publicVerifyRef: 'VR-AGR-2026-0091',
      publicVerifyUrl: null,
      requireSupplierCountersign: true,
      requireWitness: false,
      signatories: [],
      fontFamily: 'Helvetica',
      bodyFontSize: 12.5,
      logoWidthMm: 60,
    });
    expect(agrBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    fs.writeFileSync(path.join(INSPECT_DIR, 'agreement_12_5pt_60mm.pdf'), agrBuf);
  }, 60_000);
});
