import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, ArrowRight, Calendar, Check, Eye, Layers, Lock, Plus, RefreshCw } from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import {
  buildPhaseDesignCode,
  DEFAULT_BUSINESS_PHASE,
  extractFinancialYearDigits,
  findDuplicateIdentityPrefixes,
  formatDocumentNumberWithConfig,
  formatSkuNumberWithConfig,
  getNumberingTemplateDefinition,
  normalizeBusinessPhase,
  normalizeCompanyAbbreviation,
  normalizeNumberingTemplate,
  normalizeTransitionFrequency,
  NUMBERING_TEMPLATES,
  NUMBERING_TRANSITION_FREQUENCIES,
  resolveNumberingPeriodContext,
} from '../../../shared/settingsSchema';
import { syncMasterSettingsToBrowserCaches } from '../../../services/settingsApi';
import { commsApi, CommunicationTemplate } from '../../../services/v2Api';
import { IntegrationManager } from '../../admin/IntegrationManager';
import { Button, StatusBadge } from '../../common/ui';
import {
  BODY_FONT_SIZE_MAX,
  BODY_FONT_SIZE_MIN,
  BODY_FONT_SIZE_STEP,
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_LOGO_WIDTH_MM,
  LOGO_WIDTH_MM_MAX,
  LOGO_WIDTH_MM_MIN,
  LOGO_WIDTH_MM_STEP,
  mmToPdfPt,
  validateBodyFontSize,
} from '../../../pdf/typeScale';
import { normalizeDocumentSecurityFooterSettings } from '../../../shared/documentSecurityFooterConfig';
import { DocumentDesignPreviewCard } from './DocumentDesignPreviewCard';
import { DocumentSecurityFooterSettingsCard } from './DocumentSecurityFooterSettingsCard';
import {
  FieldRow,
  SectionCard,
  SectionSaveBar,
  SettingsPanelProps,
  ToggleRow,
} from './SettingsSectionShell';

export const DocumentsAutomationPanels: React.FC<SettingsPanelProps> = ({
  destinationId,
  payload,
  canEdit,
  savingSection,
  onSaveSection,
}) => {
  const {
    openPrimePreview,
    setCurrentView,
    openSettingsDestination,
    financialYears,
    triggerShortcutNotice,
  } = useAccounting();
  const s = payload.settings;

  const [pdfForm, setPdfForm] = useState(s.pdfTemplates);
  const [txFontText, setTxFontText] = useState(() =>
    String(s.pdfTemplates.transactionFontSize ?? s.pdfTemplates.bodyFontSize ?? DEFAULT_BODY_FONT_SIZE)
  );
  const [stmtFontText, setStmtFontText] = useState(() =>
    String(s.pdfTemplates.statementFontSize ?? s.pdfTemplates.bodyFontSize ?? DEFAULT_BODY_FONT_SIZE)
  );
  const [docForm, setDocForm] = useState(s.documentNumbering);
  const [notifForm, setNotifForm] = useState(s.notifications);
  const [intForm, setIntForm] = useState(s.integrations);

  const [templates, setTemplates] = useState<CommunicationTemplate[]>([]);
  const [tplName, setTplName] = useState('');
  const [tplChannel, setTplChannel] = useState<'sms' | 'whatsapp' | 'email'>('sms');
  const [tplBody, setTplBody] = useState('');
  const [savingTpl, setSavingTpl] = useState(false);

  const loadTemplates = useCallback(async () => {
    try {
      const res = await commsApi.templates();
      setTemplates(res.templates || []);
    } catch {
      // ignore if user lacks communications:read
    }
  }, []);

  useEffect(() => {
    setPdfForm(s.pdfTemplates);
    setTxFontText(
      String(s.pdfTemplates.transactionFontSize ?? s.pdfTemplates.bodyFontSize ?? DEFAULT_BODY_FONT_SIZE)
    );
    setStmtFontText(
      String(s.pdfTemplates.statementFontSize ?? s.pdfTemplates.bodyFontSize ?? DEFAULT_BODY_FONT_SIZE)
    );
    setDocForm(s.documentNumbering);
    setNotifForm(s.notifications);
    setIntForm(s.integrations);
  }, [s.pdfTemplates, s.documentNumbering, s.notifications, s.integrations]);

  useEffect(() => {
    if (destinationId === 'notifications') {
      void loadTemplates();
    }
  }, [destinationId, loadTemplates]);

  if (destinationId === 'pdf_templates') {
    const txFontCheck = validateBodyFontSize(txFontText, 'Transaction documents font size');
    const stmtFontCheck = validateBodyFontSize(stmtFontText, 'Statements and contracts font size');
    const hasFontValidationError = !txFontCheck.ok || !stmtFontCheck.ok;
    const effectivePdfForm = {
      ...pdfForm,
      transactionFontSize: txFontCheck.ok ? txFontCheck.value : pdfForm.transactionFontSize,
      statementFontSize: stmtFontCheck.ok ? stmtFontCheck.value : pdfForm.statementFontSize,
      bodyFontSize: txFontCheck.ok ? txFontCheck.value : pdfForm.bodyFontSize,
      logoWidth: Math.round(mmToPdfPt(pdfForm.transactionLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM)),
      securityFooter: normalizeDocumentSecurityFooterSettings(
        pdfForm.securityFooter,
        pdfForm.accentColor
      ),
    };
    const baselinePdfTemplates = {
      ...s.pdfTemplates,
      securityFooter: normalizeDocumentSecurityFooterSettings(
        s.pdfTemplates.securityFooter,
        s.pdfTemplates.accentColor
      ),
    };
    const dirty =
      JSON.stringify(effectivePdfForm) !== JSON.stringify(baselinePdfTemplates) ||
      hasFontValidationError;
    const logoWidthOptions: number[] = [];
    for (let mm = LOGO_WIDTH_MM_MIN; mm <= LOGO_WIDTH_MM_MAX; mm += LOGO_WIDTH_MM_STEP) {
      logoWidthOptions.push(mm);
    }
    const resetTransactionDefaults = () => {
      setTxFontText(String(DEFAULT_BODY_FONT_SIZE));
      setPdfForm(prev => ({
        ...prev,
        transactionFontSize: DEFAULT_BODY_FONT_SIZE,
        bodyFontSize: DEFAULT_BODY_FONT_SIZE,
        transactionLogoWidthMm: DEFAULT_LOGO_WIDTH_MM,
        logoWidth: Math.round(mmToPdfPt(DEFAULT_LOGO_WIDTH_MM)),
      }));
    };
    const resetStatementDefaults = () => {
      setStmtFontText(String(DEFAULT_BODY_FONT_SIZE));
      setPdfForm(prev => ({
        ...prev,
        statementFontSize: DEFAULT_BODY_FONT_SIZE,
        statementLogoWidthMm: DEFAULT_LOGO_WIDTH_MM,
      }));
    };
    const launchSamplePdf = () => {
      syncMasterSettingsToBrowserCaches({ ...s, pdfTemplates: effectivePdfForm });
      openPrimePreview(
        'INVOICE',
        {
          invoiceNumber: formatDocumentNumberWithConfig({
            template: docForm.template || 'phase_year',
            identityPrefix: docForm.invoicePrefix || 'INV',
            designCode: docForm.unifiedDesign,
            phase: docForm.phase,
            companyPrefix: docForm.companyPrefix,
            year: payload.numberingPeriod?.year ?? payload.activeFinancialYear?.year ?? null,
            month: payload.numberingPeriod?.month ?? null,
            sequence: 42,
            zeroPadding: docForm.zeroPadding,
          }),
          date: new Date().toISOString().slice(0, 10),
          dueDate: new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10),
          terms: s.paymentDetails.defaultPaymentTerms || 'Net 30',
          status: 'sent',
          customerName: 'Lilongwe Model Secondary School',
          customerAddress: 'Area 14, Lilongwe',
          subtotal: 250000,
          taxRate: Number(s.discountsTax.salesTaxRate || 0) / 100,
          taxAmount: 250000 * (Number(s.discountsTax.salesTaxRate || 0) / 100),
          total: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          totalAmount: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          amountPaid: 0,
          balanceDue: 250000 * (1 + Number(s.discountsTax.salesTaxRate || 0) / 100),
          currency: s.currencies.baseCurrency,
          lines: [
            {
              description: 'Term 2 Examination Printing (A4 Duplex, Stapled)',
              quantity: 500,
              rate: 500,
              amount: 250000,
            },
          ],
          items: [
            {
              desc: 'Term 2 Examination Printing (A4 Duplex, Stapled)',
              qty: 500,
              price: 500,
              total: 250000,
            },
          ],
          notes: pdfForm.defaultFooterText || s.paymentDetails.defaultPaymentInstructions,
          paymentInstructions:
            s.paymentDetails.defaultPaymentInstructions ||
            'Bank Transfer · Reference the invoice number on payment.',
          isConverted: true,
          sourceNumber: 'QT-2026-0018',
          sourceQuoteNumber: 'QT-2026-0018',
          convertedFrom: 'QT-2026-0018',
          conversionDetails: {
            date: new Date(Date.now() - 2 * 86400_000).toISOString().slice(0, 10),
            acceptedBy: 'Bursar, Lilongwe Model Secondary School',
          },
          outstandingBalance: 125000,
          customerOutstandingBalance: 125000,
          totalCustomerOutstanding: 125000,
          walletBalance: 35000,
          customerWalletBalance: 35000,
        },
        'Template Preview Invoice'
      );
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="PDF Layout, Typography & Branding"
          subtitle="Unified PDF rendering preferences synced directly into PrimeDocument and QR security payloads."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={launchSamplePdf}
              icon={<Eye className="h-3.5 w-3.5" />}
            >
              Preview Live PDF
            </Button>
          }
        >
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Template Engine Style">
              <select
                className="app-input w-full"
                value={pdfForm.engine}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, engine: e.target.value as any })}
              >
                {['Classic', 'Modern', 'Professional', 'Clean', 'Standard', 'Advanced', 'Custom'].map(eng => (
                  <option key={eng} value={eng}>{eng}</option>
                ))}
              </select>
            </FieldRow>
            <FieldRow label="PDF Font Family">
              <select
                className="app-input w-full"
                value={pdfForm.fontFamily}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, fontFamily: e.target.value as any })}
              >
                <option value="Helvetica">Helvetica</option>
                <option value="Times-Roman">Times New Roman</option>
                <option value="Courier">Courier</option>
                <option value="Comic Sans MS">Comic Sans MS</option>
              </select>
            </FieldRow>
            <FieldRow label="PDF Accent Color">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  disabled={!canEdit}
                  value={pdfForm.accentColor || '#146b60'}
                  onChange={e => setPdfForm({ ...pdfForm, accentColor: e.target.value })}
                  className="h-9 w-12 cursor-pointer rounded border border-slate-200 bg-transparent p-0.5 dark:border-white/10"
                />
                <input
                  type="text"
                  disabled={!canEdit}
                  className="app-input flex-1 font-mono"
                  value={pdfForm.accentColor}
                  onChange={e => setPdfForm({ ...pdfForm, accentColor: e.target.value })}
                />
              </div>
            </FieldRow>
            <FieldRow label="Header Title Size (pt)">
              <input
                type="number"
                min={12}
                max={20}
                className="app-input w-full font-mono tabular-nums"
                value={pdfForm.companyNameFontSize}
                disabled={!canEdit}
                onChange={e =>
                  setPdfForm({
                    ...pdfForm,
                    companyNameFontSize: Math.min(20, Math.max(12, Number(e.target.value) || 14)),
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Default Document Footer Text" className="sm:col-span-3">
              <textarea
                rows={2}
                className="app-input w-full"
                placeholder="Thank you for printing with us. Payment terms strictly apply."
                value={pdfForm.defaultFooterText}
                disabled={!canEdit}
                onChange={e => setPdfForm({ ...pdfForm, defaultFooterText: e.target.value })}
              />
            </FieldRow>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <ToggleRow
              label="Show Company Logo on PDFs"
              checked={pdfForm.showCompanyLogo}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showCompanyLogo: v })}
            />
            <ToggleRow
              label="Show Authorised Signature Block"
              checked={pdfForm.showSignature}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showSignature: v })}
            />
            <ToggleRow
              label="Show Payment Terms & Instructions"
              checked={pdfForm.showPaymentTerms}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showPaymentTerms: v })}
            />
            <ToggleRow
              label="Show Due Date Box"
              checked={pdfForm.showDueDate}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showDueDate: v })}
            />
            <ToggleRow
              label="Show Outstanding & Customer Wallet Balances"
              checked={pdfForm.showOutstandingAndWalletBalances}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showOutstandingAndWalletBalances: v })}
            />
            <ToggleRow
              label="Show Quote-to-Invoice Conversion History"
              checked={pdfForm.showConversionHistory}
              disabled={!canEdit}
              onChange={v => setPdfForm({ ...pdfForm, showConversionHistory: v })}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Transaction documents"
          subtitle="Applies to sales invoices, quotations, sales orders, purchase orders, supplier bills, credit memos, delivery notes, customer receipts, goods receipts, purchase requisitions, and work orders. Thermal POS receipts stay on their compact scale."
          actions={
            <Button
              variant="secondary"
              size="sm"
              disabled={!canEdit}
              onClick={resetTransactionDefaults}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Reset to default
            </Button>
          }
        >
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-4">
              <FieldRow
                label={`Content font size (${BODY_FONT_SIZE_MIN}–${BODY_FONT_SIZE_MAX}pt, ${BODY_FONT_SIZE_STEP}pt step)`}
                hint="Headings, labels, tables, totals, and footers scale proportionally from a fixed 10pt design base."
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Transaction documents content font size"
                    className={`app-input w-28 font-mono tabular-nums ${
                      !txFontCheck.ok ? 'border-rose-500 focus:border-rose-500 focus:ring-rose-500/20' : ''
                    }`}
                    value={txFontText}
                    disabled={!canEdit}
                    onChange={e => {
                      const raw = e.target.value;
                      setTxFontText(raw);
                      const check = validateBodyFontSize(raw, 'Transaction documents font size');
                      if (check.ok) {
                        setPdfForm(prev => ({
                          ...prev,
                          transactionFontSize: check.value,
                          bodyFontSize: check.value,
                        }));
                      }
                    }}
                  />
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">pt</span>
                </div>
                {!txFontCheck.ok && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    {txFontCheck.error}
                  </p>
                )}
              </FieldRow>

              <FieldRow
                label={`Company logo width (${LOGO_WIDTH_MM_MIN}–${LOGO_WIDTH_MM_MAX}mm, ${LOGO_WIDTH_MM_STEP}mm step)`}
                hint="Original aspect ratio is preserved automatically without stretching or cropping."
              >
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Transaction document logo width slider"
                    min={LOGO_WIDTH_MM_MIN}
                    max={LOGO_WIDTH_MM_MAX}
                    step={LOGO_WIDTH_MM_STEP}
                    disabled={!canEdit}
                    className="flex-1 accent-teal-700"
                    value={pdfForm.transactionLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
                    onChange={e => {
                      const mm = Number(e.target.value);
                      setPdfForm(prev => ({
                        ...prev,
                        transactionLogoWidthMm: mm,
                        logoWidth: Math.round(mmToPdfPt(mm)),
                      }));
                    }}
                  />
                  <select
                    aria-label="Transaction document logo width"
                    className="app-input w-24 font-mono tabular-nums"
                    disabled={!canEdit}
                    value={pdfForm.transactionLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
                    onChange={e => {
                      const mm = Number(e.target.value);
                      setPdfForm(prev => ({
                        ...prev,
                        transactionLogoWidthMm: mm,
                        logoWidth: Math.round(mmToPdfPt(mm)),
                      }));
                    }}
                  >
                    {logoWidthOptions.map(mm => (
                      <option key={mm} value={mm}>{mm}mm</option>
                    ))}
                  </select>
                </div>
              </FieldRow>
            </div>

            <DocumentDesignPreviewCard
              group="transaction"
              companyName={s.organization.name}
              address={s.organization.address}
              phone={s.organization.phone}
              email={s.organization.email}
              logoBase64={s.appearance.logoBase64}
              showCompanyLogo={pdfForm.showCompanyLogo}
              fontFamily={pdfForm.fontFamily}
              accentColor={pdfForm.accentColor}
              fontSizeInput={txFontCheck.ok ? txFontCheck.value : DEFAULT_BODY_FONT_SIZE}
              isFontSizeValid={txFontCheck.ok}
              logoWidthMm={pdfForm.transactionLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
              currencySymbol={s.currencies.currencySymbol}
            />
          </div>
        </SectionCard>

        <SectionCard
          title="Statements and contracts"
          subtitle="Applies independently to customer account statements, statement summaries, printing contracts, customer agreements, and contract schedules."
          actions={
            <Button
              variant="secondary"
              size="sm"
              disabled={!canEdit}
              onClick={resetStatementDefaults}
              icon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Reset to default
            </Button>
          }
        >
          <div className="grid gap-5 lg:grid-cols-2">
            <div className="space-y-4">
              <FieldRow
                label={`Content font size (${BODY_FONT_SIZE_MIN}–${BODY_FONT_SIZE_MAX}pt, ${BODY_FONT_SIZE_STEP}pt step)`}
                hint="Changing this value never affects transaction documents."
              >
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    inputMode="decimal"
                    aria-label="Statements and contracts content font size"
                    className={`app-input w-28 font-mono tabular-nums ${
                      !stmtFontCheck.ok ? 'border-rose-500 focus:border-rose-500 focus:ring-rose-500/20' : ''
                    }`}
                    value={stmtFontText}
                    disabled={!canEdit}
                    onChange={e => {
                      const raw = e.target.value;
                      setStmtFontText(raw);
                      const check = validateBodyFontSize(raw, 'Statements and contracts font size');
                      if (check.ok) {
                        setPdfForm(prev => ({
                          ...prev,
                          statementFontSize: check.value,
                        }));
                      }
                    }}
                  />
                  <span className="text-xs font-medium text-slate-500 dark:text-slate-400">pt</span>
                </div>
                {!stmtFontCheck.ok && (
                  <p className="mt-1 flex items-center gap-1 text-xs text-rose-600 dark:text-rose-400">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    {stmtFontCheck.error}
                  </p>
                )}
              </FieldRow>

              <FieldRow
                label={`Company logo width (${LOGO_WIDTH_MM_MIN}–${LOGO_WIDTH_MM_MAX}mm, ${LOGO_WIDTH_MM_STEP}mm step)`}
                hint="Changing this value never affects transaction document logo sizing."
              >
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label="Statement and contract logo width slider"
                    min={LOGO_WIDTH_MM_MIN}
                    max={LOGO_WIDTH_MM_MAX}
                    step={LOGO_WIDTH_MM_STEP}
                    disabled={!canEdit}
                    className="flex-1 accent-teal-700"
                    value={pdfForm.statementLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
                    onChange={e => {
                      const mm = Number(e.target.value);
                      setPdfForm(prev => ({
                        ...prev,
                        statementLogoWidthMm: mm,
                      }));
                    }}
                  />
                  <select
                    aria-label="Statement and contract logo width"
                    className="app-input w-24 font-mono tabular-nums"
                    disabled={!canEdit}
                    value={pdfForm.statementLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
                    onChange={e => {
                      const mm = Number(e.target.value);
                      setPdfForm(prev => ({
                        ...prev,
                        statementLogoWidthMm: mm,
                      }));
                    }}
                  >
                    {logoWidthOptions.map(mm => (
                      <option key={mm} value={mm}>{mm}mm</option>
                    ))}
                  </select>
                </div>
              </FieldRow>
            </div>

            <DocumentDesignPreviewCard
              group="statement_contract"
              companyName={s.organization.name}
              address={s.organization.address}
              phone={s.organization.phone}
              email={s.organization.email}
              logoBase64={s.appearance.logoBase64}
              showCompanyLogo={pdfForm.showCompanyLogo}
              fontFamily={pdfForm.fontFamily}
              accentColor={pdfForm.accentColor}
              fontSizeInput={stmtFontCheck.ok ? stmtFontCheck.value : DEFAULT_BODY_FONT_SIZE}
              isFontSizeValid={stmtFontCheck.ok}
              logoWidthMm={pdfForm.statementLogoWidthMm ?? DEFAULT_LOGO_WIDTH_MM}
              currencySymbol={s.currencies.currencySymbol}
            />
          </div>
        </SectionCard>

        <DocumentSecurityFooterSettingsCard
          value={pdfForm.securityFooter}
          companyName={s.organization.name}
          canEdit={canEdit}
          onChange={next => setPdfForm(prev => ({ ...prev, securityFooter: next }))}
        />

        <SectionCard
          title="Enabled Document Types"
          subtitle="Enable or suppress official PDF templates by commercial document type."
        >
          <div className="grid gap-2 sm:grid-cols-3">
            {(
              [
                ['quotation', 'Quotations / Estimates'],
                ['invoice', 'Commercial & Exam Invoices'],
                ['receipt', 'Receipts & Sales Receipts'],
                ['deliveryNote', 'Delivery Notes'],
                ['creditNote', 'Credit Notes / Memos'],
                ['purchaseOrder', 'Purchase Orders'],
              ] as const
            ).map(([k, label]) => (
              <ToggleRow
                key={k}
                label={label}
                checked={Boolean(pdfForm.enabledDocuments[k])}
                disabled={!canEdit}
                onChange={v =>
                  setPdfForm({
                    ...pdfForm,
                    enabledDocuments: { ...pdfForm.enabledDocuments, [k]: v },
                  })
                }
              />
            ))}
          </div>
        </SectionCard>

        {hasFontValidationError && (
          <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300">
            Fix the highlighted font size error(s) before saving. Valid sizes are 9pt to 14pt in 0.5pt increments.
          </div>
        )}

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty && !hasFontValidationError}
          saving={savingSection === 'pdfTemplates'}
          onReset={() => {
            setPdfForm(s.pdfTemplates);
            setTxFontText(String(s.pdfTemplates.transactionFontSize ?? DEFAULT_BODY_FONT_SIZE));
            setStmtFontText(String(s.pdfTemplates.statementFontSize ?? DEFAULT_BODY_FONT_SIZE));
          }}
          onSave={() => {
            if (hasFontValidationError) return;
            void onSaveSection('pdfTemplates', effectivePdfForm);
          }}
        />
      </div>
    );
  }

  if (destinationId === 'documents_numbering') {
    const dirty = JSON.stringify(docForm) !== JSON.stringify(s.documentNumbering);
    const selectedTemplateId = normalizeNumberingTemplate(docForm.template);
    const selectedTemplate = getNumberingTemplateDefinition(selectedTemplateId);
    const selectedFreq = normalizeTransitionFrequency(docForm.transitionFrequency);
    const currentPhase = normalizeBusinessPhase(docForm.phase ?? DEFAULT_BUSINESS_PHASE);
    const companyPrefix = normalizeCompanyAbbreviation(
      docForm.companyPrefix,
      s.organization.name || ''
    );
    const zeroPadding = Math.min(8, Math.max(3, Number(docForm.zeroPadding) || 4));

    const currentFyRecord = financialYears.find(fy => fy.isCurrent) || null;
    const serverFy = payload.activeFinancialYear || null;
    const fySummary = serverFy
      ? serverFy
      : currentFyRecord
      ? (() => {
          const digits = extractFinancialYearDigits({
            code: currentFyRecord.code,
            label: currentFyRecord.label,
            startDate: currentFyRecord.startDate,
            endDate: currentFyRecord.endDate,
          });
          return {
            id: currentFyRecord.id,
            code: currentFyRecord.code,
            label: currentFyRecord.label,
            year: digits.year,
            shortYear: digits.shortYear,
            startDate: currentFyRecord.startDate,
            endDate: currentFyRecord.endDate,
            status: currentFyRecord.status,
            designCode: digits.year ? buildPhaseDesignCode(currentPhase, digits.year) : '',
          };
        })()
      : null;

    const livePeriod = resolveNumberingPeriodContext({
      template: selectedTemplateId,
      transitionFrequency: selectedFreq,
      phase: currentPhase,
      companyPrefix,
      zeroPadding,
      invoicePrefix: docForm.invoicePrefix || 'INV',
      timezone: s.organization.timezone || 'Africa/Blantyre',
      activeFinancialYear: fySummary,
    });

    const duplicatePrefixes = findDuplicateIdentityPrefixes(docForm);
    const missingCompanyPrefix =
      selectedTemplate.usesCompanyPrefix &&
      String(docForm.companyPrefix || '').trim().replace(/[^A-Za-z0-9]/g, '').length === 0;
    const hasValidationError = duplicatePrefixes.length > 0 || missingCompanyPrefix;

    const previewDoc = (identity: string) =>
      formatDocumentNumberWithConfig({
        template: selectedTemplateId,
        identityPrefix: identity,
        designCode: livePeriod.designCode,
        phase: currentPhase,
        companyPrefix,
        year: livePeriod.year,
        month: livePeriod.month,
        sequence: 1,
        zeroPadding,
      });

    const previewSku = formatSkuNumberWithConfig({
      template: selectedTemplateId,
      designCode: livePeriod.designCode,
      phase: currentPhase,
      companyPrefix,
      year: livePeriod.year,
      month: livePeriod.month,
      sequence: 1,
      zeroPadding,
    });

    const prefixFields: Array<[keyof typeof docForm, string]> = [
      ['invoicePrefix', 'Invoice Identity'],
      ['receiptPrefix', 'Receipt Identity'],
      ['salesReceiptPrefix', 'Sales Receipt Identity'],
      ['quotePrefix', 'Quotation Identity'],
      ['creditNotePrefix', 'Credit Note Identity'],
      ['deliveryNotePrefix', 'Delivery Note Identity'],
      ['purchaseOrderPrefix', 'Purchase Order Identity'],
      ['billPrefix', 'Vendor Bill Identity'],
      ['jobPrefix', 'Production Job Identity'],
      ['posPrefix', 'POS Order Identity'],
    ];

    const platformSamples: Array<{
      platform: string;
      preview: string;
      scopeHint: string;
    }> = [
      { platform: 'Invoices', preview: previewDoc(docForm.invoicePrefix || 'INV'), scopeHint: 'AR Ledger' },
      { platform: 'Receipts', preview: previewDoc(docForm.receiptPrefix || 'RCP'), scopeHint: 'Customer Payments' },
      { platform: 'Sales Receipts', preview: previewDoc(docForm.salesReceiptPrefix || 'SR'), scopeHint: 'Cash Sales' },
      { platform: 'Quotations / Estimates', preview: previewDoc(docForm.quotePrefix || 'EST'), scopeHint: 'Quotes & Estimates' },
      { platform: 'Credit Memos', preview: previewDoc(docForm.creditNotePrefix || 'CM'), scopeHint: 'Credit Notes' },
      { platform: 'Delivery Notes', preview: previewDoc(docForm.deliveryNotePrefix || 'DN'), scopeHint: 'Dispatch' },
      { platform: 'Purchase Orders', preview: previewDoc(docForm.purchaseOrderPrefix || 'PO'), scopeHint: 'Procurement' },
      { platform: 'Vendor Bills', preview: previewDoc(docForm.billPrefix || 'BILL'), scopeHint: 'AP Ledger' },
      { platform: 'Printing Jobs', preview: previewDoc(docForm.jobPrefix || 'JOB'), scopeHint: 'Press & Exam Floor' },
      { platform: 'POS Orders', preview: previewDoc(docForm.posPrefix || 'POS'), scopeHint: 'Retail Counter' },
      { platform: 'Contracts', preview: previewDoc('CTR'), scopeHint: 'School Retainers' },
      { platform: 'Journal Entries', preview: previewDoc('JE'), scopeHint: 'General Ledger' },
      { platform: 'Inventory SKUs', preview: previewSku, scopeHint: selectedTemplate.skuPattern },
    ];

    const freqMeta =
      NUMBERING_TRANSITION_FREQUENCIES.find(f => f.id === selectedFreq) ||
      NUMBERING_TRANSITION_FREQUENCIES[2];

    const handleSelectTemplate = (templateId: typeof selectedTemplateId) => {
      const def = getNumberingTemplateDefinition(templateId);
      setDocForm({
        ...docForm,
        template: templateId,
        transitionFrequency: def.recommendedFrequency,
        zeroPadding:
          templateId === 'sequential' && docForm.zeroPadding === 4
            ? 6
            : docForm.zeroPadding,
      });
    };

    return (
      <div className="space-y-5">
        <SectionCard
          title="Numbering Design Template"
          subtitle="Choose how new document and SKU numbers are formatted for this company. Changing the template never alters historical records."
          actions={
            <StatusBadge tone="info">
              Design {selectedTemplate.code}: {selectedTemplate.name}
            </StatusBadge>
          }
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {NUMBERING_TEMPLATES.map(tpl => {
              const isSelected = tpl.id === selectedTemplateId;
              const cardDoc = formatDocumentNumberWithConfig({
                template: tpl.id,
                identityPrefix: docForm.invoicePrefix || 'INV',
                designCode: fySummary?.year ? buildPhaseDesignCode(currentPhase, fySummary.year) : 'P827',
                phase: currentPhase,
                companyPrefix,
                year: livePeriod.year ?? fySummary?.year ?? 2027,
                month: livePeriod.month ?? 1,
                sequence: 1,
                zeroPadding: tpl.id === 'sequential' ? Math.max(zeroPadding, 6) : zeroPadding,
              });
              const cardSku = formatSkuNumberWithConfig({
                template: tpl.id,
                designCode: fySummary?.year ? buildPhaseDesignCode(currentPhase, fySummary.year) : 'P827',
                phase: currentPhase,
                companyPrefix,
                year: livePeriod.year ?? fySummary?.year ?? 2027,
                month: livePeriod.month ?? 1,
                sequence: 1,
                zeroPadding: tpl.id === 'sequential' ? Math.max(zeroPadding, 6) : zeroPadding,
              });

              return (
                <button
                  key={tpl.id}
                  type="button"
                  disabled={!canEdit}
                  onClick={() => handleSelectTemplate(tpl.id)}
                  className={`group flex flex-col justify-between rounded-lg border p-3.5 text-left transition ${
                    isSelected
                      ? 'border-brand-500 bg-brand-50/70 ring-1 ring-brand-500/30 dark:border-brand-400 dark:bg-brand-500/10'
                      : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/60 dark:hover:border-white/20'
                  } ${!canEdit ? 'cursor-default opacity-80' : 'cursor-pointer'}`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-2">
                        <span
                          className={`inline-flex h-5 w-5 items-center justify-center rounded font-mono text-xs font-bold ${
                            isSelected
                              ? 'bg-brand-600 text-white dark:bg-brand-500'
                              : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'
                          }`}
                        >
                          {tpl.code}
                        </span>
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {tpl.name}
                        </span>
                      </span>
                      {isSelected && (
                        <Check className="h-4 w-4 shrink-0 text-brand-600 dark:text-brand-400" />
                      )}
                    </div>
                    <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                      {tpl.description}
                    </p>
                  </div>
                  <div className="mt-3 space-y-1 rounded-md border border-slate-200/80 bg-slate-50/80 px-2.5 py-2 dark:border-white/[0.06] dark:bg-slate-950/50">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500 dark:text-slate-400">Invoice</span>
                      <code className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                        {cardDoc}
                      </code>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500 dark:text-slate-400">SKU</span>
                      <code className="font-mono font-semibold text-brand-700 dark:text-brand-300">
                        {cardSku}
                      </code>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </SectionCard>

        <SectionCard
          title="Period Transition, Parameters & Live Preview"
          subtitle="Configure how often sequences roll over automatically. The ERP always detects the active period in your company timezone without manual updates."
        >
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-5 space-y-4">
              <FieldRow
                label="Automatic Transition Frequency"
                hint={`Recommended for ${selectedTemplate.name}: ${
                  NUMBERING_TRANSITION_FREQUENCIES.find(
                    f => f.id === selectedTemplate.recommendedFrequency
                  )?.label || 'Financial Year'
                }.`}
              >
                <div className="space-y-1.5">
                  <select
                    aria-label="Automatic Transition Frequency"
                    className="app-input w-full text-sm font-medium"
                    value={selectedFreq}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        transitionFrequency: normalizeTransitionFrequency(e.target.value),
                      })
                    }
                  >
                    {NUMBERING_TRANSITION_FREQUENCIES.map(freq => (
                      <option key={freq.id} value={freq.id}>
                        {freq.label}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {freqMeta.description}
                  </p>
                </div>
              </FieldRow>

              {selectedTemplate.usesPhase && (
                <FieldRow
                  label="Active Business Phase"
                  hint="Manually configured. Never increments automatically when the financial year changes."
                >
                  <div className="flex items-center gap-2">
                    <span className="inline-flex h-9 items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 font-mono text-sm font-semibold text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300">
                      P
                    </span>
                    <input
                      type="number"
                      min={1}
                      max={999}
                      step={1}
                      aria-label="Active Business Phase"
                      className="app-input w-full font-mono text-sm font-semibold tabular-nums"
                      value={currentPhase}
                      disabled={!canEdit}
                      onChange={e =>
                        setDocForm({
                          ...docForm,
                          phase: normalizeBusinessPhase(e.target.value, currentPhase),
                        })
                      }
                    />
                  </div>
                </FieldRow>
              )}

              {selectedTemplate.usesCompanyPrefix && (
                <FieldRow
                  label="Company Prefix (Abbreviation)"
                  hint="1 to 10 uppercase letters or numbers shown before the document identity (e.g. PP for Prime Printing)."
                >
                  <input
                    type="text"
                    maxLength={10}
                    aria-label="Company Prefix"
                    placeholder="e.g. PP"
                    className="app-input w-full font-mono text-sm font-semibold uppercase"
                    value={docForm.companyPrefix || ''}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        companyPrefix: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10),
                      })
                    }
                  />
                </FieldRow>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <FieldRow label="Sequence Zero Padding">
                  <select
                    aria-label="Sequence Zero Padding"
                    className="app-input w-full font-mono text-sm tabular-nums"
                    value={zeroPadding}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        zeroPadding: Math.min(8, Math.max(3, Number(e.target.value) || 4)),
                      })
                    }
                  >
                    {[3, 4, 5, 6, 7, 8].map(digits => (
                      <option key={digits} value={digits}>
                        {digits} digits ({'1'.padStart(digits, '0')})
                      </option>
                    ))}
                  </select>
                </FieldRow>
                <FieldRow label="Default Quote Validity (Days)">
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className="app-input w-full font-mono tabular-nums"
                    value={docForm.quoteValidityDays}
                    disabled={!canEdit}
                    onChange={e =>
                      setDocForm({
                        ...docForm,
                        quoteValidityDays: Math.min(365, Math.max(1, Number(e.target.value) || 30)),
                      })
                    }
                  />
                </FieldRow>
              </div>

              <FieldRow
                label="Active Period (Read-Only)"
                hint="Automatically detected from your ERP financial year or company timezone."
              >
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm dark:border-white/10 dark:bg-white/[0.04]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-100">
                      <Calendar className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                      {livePeriod.periodLabel}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                      <Lock className="h-3 w-3" /> Auto
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                    <span>Timezone: {livePeriod.timezone}</span>
                    {livePeriod.startDate && livePeriod.endDate && (
                      <span>
                        {livePeriod.startDate} to {livePeriod.endDate}
                      </span>
                    )}
                  </div>
                  {(selectedFreq === 'financial_year' || selectedTemplate.usesPhase) && (
                    <div className="mt-1.5">
                      <button
                        type="button"
                        onClick={() => openSettingsDestination('financial_years')}
                        className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300"
                      >
                        Manage financial years
                      </button>
                    </div>
                  )}
                </div>
              </FieldRow>

              {livePeriod.nextPeriodPreview && (
                <div className="rounded-md border border-dashed border-slate-300 bg-white px-3 py-2.5 text-xs dark:border-white/15 dark:bg-slate-900/50">
                  <div className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-200">
                    <RefreshCw className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                    <span>Next Automatic Period: {livePeriod.nextPeriodPreview.periodLabel}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3 text-slate-600 dark:text-slate-300">
                    <span className="inline-flex items-center gap-1">
                      <ArrowRight className="h-3 w-3 text-slate-400" />
                      Invoice: <code className="font-mono font-semibold">{livePeriod.nextPeriodPreview.sampleInvoice}</code>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <ArrowRight className="h-3 w-3 text-slate-400" />
                      SKU: <code className="font-mono font-semibold">{livePeriod.nextPeriodPreview.sampleSku}</code>
                    </span>
                  </div>
                </div>
              )}

              <ToggleRow
                label="Enable QR Authenticity Verification"
                checked={docForm.enableQrVerification}
                disabled={!canEdit}
                onChange={v => setDocForm({ ...docForm, enableQrVerification: v })}
              />
            </div>

            <div className="lg:col-span-7 rounded-lg border border-slate-200 bg-slate-50/70 p-4 dark:border-white/[0.08] dark:bg-white/[0.02]">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
                  <Layers className="h-3.5 w-3.5 text-brand-600 dark:text-brand-400" />
                  <span>Live Cross-Platform Numbering Preview</span>
                </div>
                <StatusBadge tone={livePeriod.periodKey.includes('AWAITING_FY') ? 'warning' : 'info'}>
                  {livePeriod.designCode
                    ? `Active: ${livePeriod.designCode} · ${freqMeta.label}`
                    : `${selectedTemplate.name} · ${freqMeta.label}`}
                </StatusBadge>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                {platformSamples.map(item => (
                  <div
                    key={item.platform}
                    className="flex items-center justify-between gap-2 rounded-md border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs dark:border-white/[0.08] dark:bg-slate-900/80"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-slate-800 dark:text-slate-200">
                        {item.platform}
                      </div>
                      <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                        {item.scopeHint}
                      </div>
                    </div>
                    <code className="shrink-0 font-mono text-xs font-semibold text-brand-700 dark:text-brand-300">
                      {item.preview}
                    </code>
                  </div>
                ))}
              </div>
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Existing documents and SKUs are permanently preserved when you switch templates or when a new
                period starts. Deleted or cancelled sequence numbers are never reused.
              </p>
            </div>
          </div>

          {hasValidationError && (
            <div className="mt-4 flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="space-y-0.5">
                {missingCompanyPrefix && (
                  <div>Company Prefix is required for Design F (Company Prefix + Year).</div>
                )}
                {duplicatePrefixes.map(dup => (
                  <div key={dup.prefix}>
                    Duplicate identity prefix <code className="font-mono font-semibold">{dup.prefix}</code> is shared by: {dup.platforms.join(', ')}. Each document type must use a unique prefix.
                  </div>
                ))}
              </div>
            </div>
          )}
        </SectionCard>

        <SectionCard
          title="Document Type Identity Prefixes"
          subtitle="Unique identity codes used across every platform (for example INV for Invoices, RCP for Receipts)."
        >
          <div className="grid gap-3 sm:grid-cols-5">
            {prefixFields.map(([k, label]) => (
              <FieldRow key={k} label={label}>
                <input
                  type="text"
                  maxLength={12}
                  className="app-input w-full font-mono uppercase"
                  value={String(docForm[k])}
                  disabled={!canEdit}
                  onChange={e =>
                    setDocForm({
                      ...docForm,
                      [k]: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''),
                    })
                  }
                />
              </FieldRow>
            ))}
          </div>
        </SectionCard>

        <SectionCard
          title="Document Terminology Labels"
          subtitle="Customize customer-facing headings without altering accounting semantics."
        >
          <div className="grid gap-4 sm:grid-cols-4">
            <FieldRow label="Quotation Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.quoteLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      quoteLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Invoice Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.invoiceLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      invoiceLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Receipt Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.receiptLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      receiptLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
            <FieldRow label="Delivery Note Label">
              <input
                type="text"
                className="app-input w-full"
                value={docForm.documentTerminology.deliveryNoteLabel}
                disabled={!canEdit}
                onChange={e =>
                  setDocForm({
                    ...docForm,
                    documentTerminology: {
                      ...docForm.documentTerminology,
                      deliveryNoteLabel: e.target.value,
                    },
                  })
                }
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'documentNumbering'}
          onReset={() => setDocForm(s.documentNumbering)}
          onSave={() => void onSaveSection('documentNumbering', docForm)}
        />
      </div>
    );
  }

  if (destinationId === 'notifications') {
    const dirty = JSON.stringify(notifForm) !== JSON.stringify(s.notifications);
    return (
      <div className="space-y-5">
        <SectionCard
          title="Notification Channels & Sender Identity"
          subtitle="Configures outbound email, SMS, and WhatsApp channels plus automated quiet hours."
        >
          <div className="grid gap-2 sm:grid-cols-3">
            <ToggleRow
              label="Email Notifications"
              checked={notifForm.enableEmailNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableEmailNotifications: v })}
            />
            <ToggleRow
              label="SMS Notifications"
              checked={notifForm.enableSmsNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableSmsNotifications: v })}
            />
            <ToggleRow
              label="WhatsApp Business Messaging"
              checked={notifForm.enableWhatsAppNotifications}
              disabled={!canEdit}
              onChange={v => setNotifForm({ ...notifForm, enableWhatsAppNotifications: v })}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-3">
            <FieldRow label="Sender Display Name">
              <input
                type="text"
                className="app-input w-full"
                value={notifForm.senderName}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, senderName: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Sender Email">
              <input
                type="email"
                className="app-input w-full"
                value={notifForm.senderEmail}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, senderEmail: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="WhatsApp Business Number">
              <input
                type="text"
                className="app-input w-full font-mono"
                value={notifForm.whatsappBusinessNumber}
                disabled={!canEdit}
                onChange={e =>
                  setNotifForm({ ...notifForm, whatsappBusinessNumber: e.target.value })
                }
              />
            </FieldRow>
            <FieldRow label="Quiet Hours Start">
              <input
                type="time"
                className="app-input w-full font-mono"
                value={notifForm.quietHoursStart}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, quietHoursStart: e.target.value })}
              />
            </FieldRow>
            <FieldRow label="Quiet Hours End">
              <input
                type="time"
                className="app-input w-full font-mono"
                value={notifForm.quietHoursEnd}
                disabled={!canEdit}
                onChange={e => setNotifForm({ ...notifForm, quietHoursEnd: e.target.value })}
              />
            </FieldRow>
          </div>
        </SectionCard>

        <SectionCard
          title="Automated Event Triggers"
          subtitle="Choose which ERP business events automatically queue customer or internal notifications."
        >
          <div className="grid gap-2 sm:grid-cols-2">
            {(
              [
                ['invoice_issued', 'Invoice Issued to Customer'],
                ['payment_received', 'Payment / Receipt Confirmed'],
                ['invoice_overdue', 'Overdue Invoice Reminder'],
                ['quote_sent', 'Quotation Dispatched'],
                ['job_ready', 'Print Job Ready for Pickup / Delivery'],
                ['approval_required', 'Financial Approval Required'],
                ['low_stock_alert', 'Inventory Below Reorder Point'],
                ['daily_digest', 'Daily Executive Financial Digest'],
              ] as const
            ).map(([k, label]) => (
              <ToggleRow
                key={k}
                label={label}
                checked={Boolean(notifForm.eventTriggers[k])}
                disabled={!canEdit}
                onChange={v =>
                  setNotifForm({
                    ...notifForm,
                    eventTriggers: { ...notifForm.eventTriggers, [k]: v },
                  })
                }
              />
            ))}
          </div>
        </SectionCard>

        <SectionSaveBar
          canEdit={canEdit}
          dirty={dirty}
          saving={savingSection === 'notifications'}
          onReset={() => setNotifForm(s.notifications)}
          onSave={() => void onSaveSection('notifications', notifForm)}
        />

        <SectionCard
          title="Message Templates (communication_templates)"
          subtitle="Reusable SMS, WhatsApp, and Email templates shared with the Communications Inbox."
          actions={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => setCurrentView('communications-inbox')}
            >
              Open Communications Inbox
            </Button>
          }
        >
          {canEdit && (
            <form
              onSubmit={async e => {
                e.preventDefault();
                if (!tplName.trim() || !tplBody.trim()) {
                  triggerShortcutNotice('Template name and body are required', 'error');
                  return;
                }
                setSavingTpl(true);
                try {
                  await commsApi.createTemplate({
                    name: tplName.trim(),
                    channel: tplChannel,
                    body: tplBody.trim(),
                  });
                  setTplName('');
                  setTplBody('');
                  triggerShortcutNotice('Notification template saved');
                  await loadTemplates();
                } catch (err: any) {
                  triggerShortcutNotice(err?.message || 'Failed to save template', 'error');
                } finally {
                  setSavingTpl(false);
                }
              }}
              className="grid gap-3 rounded-md border border-slate-200/80 bg-slate-50/60 p-3 sm:grid-cols-4 dark:border-white/10 dark:bg-white/[0.02]"
            >
              <FieldRow label="Template Name" required>
                <input
                  type="text"
                  className="app-input w-full"
                  placeholder="e.g. Payment Confirmation"
                  value={tplName}
                  onChange={e => setTplName(e.target.value)}
                />
              </FieldRow>
              <FieldRow label="Channel">
                <select
                  className="app-input w-full"
                  value={tplChannel}
                  onChange={e => setTplChannel(e.target.value as any)}
                >
                  <option value="sms">SMS</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </select>
              </FieldRow>
              <FieldRow label="Body" required className="sm:col-span-2">
                <div className="flex gap-2">
                  <input
                    type="text"
                    className="app-input w-full"
                    placeholder="Hello {{customer}}, your invoice {{number}} is ready."
                    value={tplBody}
                    onChange={e => setTplBody(e.target.value)}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={savingTpl}
                    icon={<Plus className="h-3.5 w-3.5" />}
                  >
                    Add
                  </Button>
                </div>
              </FieldRow>
            </form>
          )}

          {templates.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No message templates configured yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Channel</th>
                    <th>Body</th>
                  </tr>
                </thead>
                <tbody>
                  {templates.map(t => (
                    <tr key={t.id}>
                      <td className="font-semibold text-xs">{t.name}</td>
                      <td>
                        <StatusBadge tone="neutral">{t.channel}</StatusBadge>
                      </td>
                      <td className="max-w-md truncate text-xs text-slate-600 dark:text-slate-300">
                        {t.body}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      </div>
    );
  }

  // Destination 22: integrations
  const intDirty = JSON.stringify(intForm) !== JSON.stringify(s.integrations);
  return (
    <div className="space-y-5">
      <SectionCard
        title="External Service Routing & Environment Connectors"
        subtitle="Secrets remain strictly server-side in environment variables; only non-secret routing parameters are stored here."
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge tone={payload.environmentStatus.twilioConfigured ? 'success' : 'neutral'}>
              Twilio {payload.environmentStatus.twilioConfigured ? 'Ready' : 'Env Unset'}
            </StatusBadge>
            <StatusBadge tone={payload.environmentStatus.simplefinConfigured ? 'success' : 'neutral'}>
              Bank Feed {payload.environmentStatus.simplefinConfigured ? 'Ready' : 'Manual'}
            </StatusBadge>
          </div>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <FieldRow label="SMS Provider">
            <select
              className="app-input w-full"
              value={intForm.smsProvider}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smsProvider: e.target.value as any })}
            >
              <option value="twilio">Twilio</option>
              <option value="disabled">Disabled</option>
            </select>
          </FieldRow>
          <FieldRow label="Bank Feed Provider">
            <select
              className="app-input w-full"
              value={intForm.bankFeedProvider}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, bankFeedProvider: e.target.value as any })}
            >
              <option value="manual">Manual CSV / OFX Import</option>
              <option value="simplefin">SimpleFIN Bridge</option>
              <option value="ofx">OFX Direct Connect</option>
            </select>
          </FieldRow>
          <FieldRow label="SMTP Host">
            <input
              type="text"
              placeholder="smtp.mailprovider.com"
              className="app-input w-full font-mono"
              value={intForm.smtpHost}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpHost: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="SMTP Port">
            <input
              type="number"
              className="app-input w-full font-mono tabular-nums"
              value={intForm.smtpPort}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpPort: Number(e.target.value) || 587 })}
            />
          </FieldRow>
          <FieldRow label="SMTP From Address">
            <input
              type="email"
              className="app-input w-full"
              value={intForm.smtpFrom}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, smtpFrom: e.target.value })}
            />
          </FieldRow>
          <FieldRow label="Outbound Webhook URL">
            <input
              type="url"
              placeholder="https://hooks.example.com/erp"
              className="app-input w-full font-mono"
              value={intForm.webhookUrl}
              disabled={!canEdit}
              onChange={e => setIntForm({ ...intForm, webhookUrl: e.target.value })}
            />
          </FieldRow>
        </div>
        <ToggleRow
          label="Enable REST Integration Registry & Secret Rotation"
          checked={intForm.apiAccessEnabled}
          disabled={!canEdit}
          onChange={v => setIntForm({ ...intForm, apiAccessEnabled: v })}
        />
      </SectionCard>

      <SectionSaveBar
        canEdit={canEdit}
        dirty={intDirty}
        saving={savingSection === 'integrations'}
        onReset={() => setIntForm(s.integrations)}
        onSave={() => void onSaveSection('integrations', intForm)}
      />

      <IntegrationManager />
    </div>
  );
};
