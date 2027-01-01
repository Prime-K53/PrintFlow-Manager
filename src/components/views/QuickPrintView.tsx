import React, { useState, useMemo, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { QuickPrintJob, QuickPrintJobType } from '../../types/accounting';
import { documentsApi } from '../../services/documentsApi';
import {
  mapApiPreviewToModel,
  mapLocalInvoiceToPreviewModel,
  mapQuickPrintToPreviewModel,
} from '../../types/documents';
import { formatCurrency, getCurrencySymbol } from '../../utils/currency';
import { AdvancedActionsMenu } from '../actions/AdvancedActionsMenu';
import { resolveActions } from '../../actions/evaluateActions';
import type { ActionEligibilityContext, AdvancedActionDefinition } from '../../actions/types';
import {
  Printer,
  Copy,
  FileText,
  Calculator,
  TrendingUp,
  Layers,
  CheckCircle2,
  Keyboard,
  Eye,
  Settings,
  AlertTriangle,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { Button, MetricTile, MobileRecordCard, PageHeader, PageShell, Tabs } from '../common/ui';
import { CustomerBranchSelect, useCustomerBranches, withBranchNote } from '../common/CustomerBranchSelect';
import { SearchableMaterialSelect, type MaterialOption } from '../common/SearchableMaterialSelect';
import { computeQuickPrintEstimate } from '../../utils/quickPrintCalc';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';

const JOB_TYPE_LABELS: Record<QuickPrintJobType, string> = {
  quick_photocopy: 'Quick Photocopy',
  type_and_printing: 'Type and Printing',
  general_print: 'General Press Print',
};

export const QuickPrintView: React.FC = () => {
  const {
    companyProfile,
    customers,
    inventoryItems,
    quickPrintJobs,
    addQuickPrintJob,
    getRawUsageUnitCost,
    setCurrentView,
    openDocumentPreview,
    generateAndSyncWorkflowInvoice,
    linkQuickPrintInvoice,
    getInvoiceById,
    triggerShortcutNotice,
    showTransactionSuccess,
    openSettingsDestination,
  } = useAccounting();
  const { activeCompany, hasPermission, authenticated, permissions } = useAuth();
  const { width } = useResponsiveHeader();
  const isMobileLayout = width < 768;
  const canInvoice = hasPermission('invoices:write');
  const canReadCosts = hasPermission('estimates:read_costs');
  const currency = companyProfile.currency || 'K';
  const currencySymbol = getCurrencySymbol(currency);

  const rawMaterials = useMemo(
    () => inventoryItems.filter(i => i.type === 'raw_material'),
    [inventoryItems]
  );

  const materialOptions: MaterialOption[] = useMemo(
    () =>
      rawMaterials.map(rm => {
        const unitCost = getRawUsageUnitCost(rm.id);
        return {
          id: rm.id,
          sku: rm.sku,
          name: rm.name,
          onHand: rm.onHand,
          usageUnit: rm.usageUnit || 'units',
          priceLabel: canReadCosts
            ? `${formatCurrency(unitCost, currency)} / ${rm.usageUnit || 'unit'}`
            : null,
        };
      }),
    [rawMaterials, getRawUsageUnitCost, canReadCosts, currency]
  );

  const defaultPaper =
    rawMaterials.find(r => (r.usageUnit || '').toLowerCase().includes('sheet')) || rawMaterials[0];
  const defaultToner =
    rawMaterials.find(r => (r.usageUnit || '').toLowerCase().includes('impression') && r.id !== defaultPaper?.id) ||
    rawMaterials.find(r => r.id !== defaultPaper?.id) ||
    rawMaterials[0];

  const [jobType, setJobType] = useState<QuickPrintJobType>('quick_photocopy');
  const [title, setTitle] = useState('A4 Document Photocopy Run');
  const [customerId, setCustomerId] = useState<string>('');
  const {
    branches: customerBranches,
    branchId: selectedBranchId,
    setBranchId: setSelectedBranchId,
    selectedBranch,
    loading: branchesLoading,
  } = useCustomerBranches(customerId);
  const [walkInName, setWalkInName] = useState('Walk-In Counter Customer');
  const [createInvoice, setCreateInvoice] = useState(false);
  const [pages, setPages] = useState<number>(10);
  const [copies, setCopies] = useState<number>(25);
  const [printSide, setPrintSide] = useState<'Single-Sided' | 'Duplex'>('Duplex');
  const [rawPaperItemId, setRawPaperItemId] = useState(defaultPaper?.id || '');
  const [rawTonerItemId, setRawTonerItemId] = useState(defaultToner?.id || '');
  // Desk rates are company policy, maintained in Settings only. The desk never
  // edits them, so every operator quotes the same price.
  const defaultExtraPerPage = Number(companyProfile.extraTypingFinishingPerPage ?? 0);
  const defaultPricePerSheet = Number(companyProfile.manualSellingPricePerSheet ?? 0);
  const [date, setDate] = useState(new Date().toISOString().split('T')[0]);
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKeyRef = useRef<string | null>(null);
  const [filterType, setFilterType] = useState<'all' | QuickPrintJobType>('all');
  const [counterMode, setCounterMode] = useState(true);
  const [allowLossOverride, setAllowLossOverride] = useState(false);

  const selectedPaperMat = rawMaterials.find(r => r.id === rawPaperItemId);
  const selectedTonerMat = rawMaterials.find(r => r.id === rawTonerItemId);
  const paperUnitCost = getRawUsageUnitCost(rawPaperItemId);
  const tonerUnitCost = getRawUsageUnitCost(rawTonerItemId);

  // Live paper + toner calculation through the authoritative shared engine.
  // The same function prices the invoice and POS quick-print modals, so one job
  // can never be quoted differently depending on which screen opened it.
  const liveCalc = useMemo(
    () =>
      computeQuickPrintEstimate({
        paperItem: selectedPaperMat,
        tonerItem: selectedTonerMat,
        paperUsageUnitCost: paperUnitCost,
        tonerUsageUnitCost: tonerUnitCost,
        jobType,
        pages,
        copies: jobType === 'type_and_printing' ? 1 : copies,
        printSide,
        extraCostPerPage: defaultExtraPerPage,
        sellingPricePerSheet: defaultPricePerSheet,
      }),
    [
      selectedPaperMat,
      selectedTonerMat,
      paperUnitCost,
      tonerUnitCost,
      jobType,
      pages,
      copies,
      printSide,
      defaultExtraPerPage,
      defaultPricePerSheet,
    ]
  );


  const {
    safePages,
    safeExtraPerPage,
    safePricePerSheet,
    sheetsUsed,
    impressionsUsed,
    paperCost,
    tonerCost,
    extraCostTotal,
    finishingCost,
    typingRevenue,
    photocopyRevenue,
    totalCost,
    sellingPriceTotal,
    realProfit,
    profitMarginPct,
  } = liveCalc;
  const avgSidesPerSheet = sheetsUsed > 0 ? impressionsUsed / sheetsUsed : printSide === 'Duplex' ? 2 : 1;
  const tonerCostPerSheet = sheetsUsed > 0 ? tonerCost / sheetsUsed : 0;
  const paperCostPerSheet = sheetsUsed > 0 ? paperCost / sheetsUsed : paperUnitCost;

  const handleTypePreset = (nextType: QuickPrintJobType) => {
    setJobType(nextType);
    if (nextType === 'quick_photocopy') {
      setTitle('A4 Document Photocopy Run');
    } else if (nextType === 'type_and_printing') {
      setTitle('Document Typing, Formatting & Printout');
      setCopies(1);
    }
  };

  const isRateUnset = safePricePerSheet <= 0;
  const isSellingBelowCost = !isRateUnset && realProfit < 0;
  const isPostBlocked =
    !canInvoice ||
    isRateUnset ||
    !rawPaperItemId ||
    !rawTonerItemId ||
    (isSellingBelowCost && !allowLossOverride);

  const handleSubmitJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !rawPaperItemId || !rawTonerItemId) return;
    if (isRateUnset) {
      triggerShortcutNotice(
        'Set a selling price per sheet in Settings before taking payment or posting a print job.',
        'error'
      );
      return;
    }
    if (isSellingBelowCost && !allowLossOverride) {
      triggerShortcutNotice(
        'This job is priced below material cost. Adjust pricing in Settings or confirm override.',
        'error'
      );
      return;
    }

    const selectedCust = customers.find(c => c.id === customerId);
    const resolvedName = selectedCust ? selectedCust.companyName : walkInName.trim() || 'Walk-In Customer';
    const wantsInvoice = Boolean(createInvoice && customerId);

    // A stable key per logical submission. On an uncertain network outcome the
    // key is preserved so a retry replays the original committed sale instead of
    // posting a second one; it is cleared only after confirmed success.
    if (!idempotencyKeyRef.current) {
      idempotencyKeyRef.current = `qp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    }

    const effectiveCopies = jobType === 'type_and_printing' ? 1 : Math.max(1, copies);
    setSubmitting(true);
    try {
      const created = await addQuickPrintJob(
        {
          customerId: customerId || undefined,
          customerName: selectedBranch ? `${resolvedName} — ${selectedBranch.branchName}` : resolvedName,
          jobType,
          title: title.trim(),
          pages: safePages,
          copies: effectiveCopies,
          printSide,
          rawPaperItemId,
          rawTonerItemId,
          extraCostPerPage: safeExtraPerPage,
          typingFee: jobType === 'type_and_printing' ? extraCostTotal : 0,
          extraCost: jobType === 'type_and_printing' ? 0 : extraCostTotal,
          sellingPricePerSheet: safePricePerSheet,
          sellingPriceTotal,
          date,
          notes: withBranchNote(notes, selectedBranch),
        },
        { createInvoice: wantsInvoice, idempotencyKey: idempotencyKeyRef.current }
      );

      idempotencyKeyRef.current = null;
      const amtLabel = formatCurrency(sellingPriceTotal, currency);
      triggerShortcutNotice(
        `Posted ${created.jobNumber} to WIP · Gross profit: ${formatCurrency(created.profit, currency)}`
      );
      showTransactionSuccess?.({
        title: wantsInvoice ? 'Print Job Posted & Invoiced' : 'Print Job Posted Successfully',
        subtitle: wantsInvoice
          ? 'Materials issued to WIP and linked invoice generated.'
          : 'Materials issued to production WIP and ready for billing.',
        documentType: 'Quick Print Job',
        documentNumber: created.jobNumber,
        amountLabel: amtLabel,
        statusLabel: wantsInvoice ? 'Invoiced' : 'Posted',
        details: [
          { label: 'Customer', value: resolvedName, emphasis: true },
          ...(selectedBranch ? [{ label: 'Branch', value: selectedBranch.branchName }] : []),
          { label: 'Job Title', value: title.trim() },
          {
            label: jobType === 'type_and_printing' ? 'Pages' : 'Pages × Copies',
            value: jobType === 'type_and_printing'
              ? `${safePages} page${safePages === 1 ? '' : 's'} (${printSide})`
              : `${safePages} × ${effectiveCopies} (${printSide})`,
            mono: true,
          },
          { label: 'Date', value: date, mono: true },
          ...(canReadCosts ? [{ label: 'Est. Profit', value: formatCurrency(created.profit, currency), mono: true }] : []),
        ],
        onPreview: () => openQuickPrintReceiptPreview(created),
        previewLabel: 'Preview Receipt',
      });
      setNotes('');
      setAllowLossOverride(false);
    } catch (err: any) {
      // Keep the idempotency key so a retry of the same logical operation is safe.
      triggerShortcutNotice(err?.message || 'Could not post the print job', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const openQuickPrintReceiptPreview = (job: QuickPrintJob) => {
    const customer = customers.find(c => c.id === job.customerId);
    openDocumentPreview(
      mapQuickPrintToPreviewModel({
        job,
        customer,
        companyProfile,
        companyNameOverride: activeCompany?.name,
        includeCosts: canReadCosts,
        onInvoiceGenerated: ({ apiInvoice, localInvoice }) => {
          linkQuickPrintInvoice(job.id, {
            invoiceId: localInvoice?.id,
            backendInvoiceId: apiInvoice.id,
            invoiceNumber: apiInvoice.invoiceNumber,
          });
        },
      })
    );
  };

  const openLinkedJobInvoice = async (job: QuickPrintJob) => {
    if (job.backendInvoiceId) {
      try {
        const raw = await documentsApi.getDocumentPreview('invoice', job.backendInvoiceId);
        openDocumentPreview(mapApiPreviewToModel(raw, currency));
        return;
      } catch {
        // fallback to local invoice
      }
    }
    if (job.invoiceId) {
      const localInv = getInvoiceById(job.invoiceId);
      if (localInv) {
        const customer = customers.find(c => c.id === localInv.customerId);
        openDocumentPreview(
          mapLocalInvoiceToPreviewModel({
            invoice: localInv,
            customer,
            companyProfile,
            companyNameOverride: activeCompany?.name,
          })
        );
        return;
      }
    }
    setCurrentView('invoices');
  };

  const handleGenerateJobInvoice = async (job: QuickPrintJob) => {
    if (!canInvoice) return;
    const customer = customers.find(c => c.id === job.customerId);
    const model = mapQuickPrintToPreviewModel({
      job,
      customer,
      companyProfile,
      companyNameOverride: activeCompany?.name,
      includeCosts: canReadCosts,
    });
    if (!model.generateInvoiceInput) return;
    try {
      const { apiInvoice, localInvoice } = await generateAndSyncWorkflowInvoice(
        model.generateInvoiceInput,
        { localCustomerId: job.customerId }
      );
      linkQuickPrintInvoice(job.id, {
        invoiceId: localInvoice.id,
        backendInvoiceId: apiInvoice.id,
        invoiceNumber: apiInvoice.invoiceNumber,
      });
      triggerShortcutNotice(`Generated invoice ${apiInvoice.invoiceNumber} for ${job.jobNumber}`);
      try {
        const raw = await documentsApi.getDocumentPreview('invoice', apiInvoice.id);
        openDocumentPreview(mapApiPreviewToModel(raw, currency));
      } catch {
        openDocumentPreview(
          mapLocalInvoiceToPreviewModel({
            invoice: localInvoice,
            customer,
            companyProfile,
            companyNameOverride: activeCompany?.name,
          })
        );
      }
    } catch (err: any) {
      triggerShortcutNotice(err?.message || 'Failed to generate invoice for quick print job', 'error');
    }
  };

  const duplicateToCalculator = (job: QuickPrintJob) => {
    setJobType(job.jobType);
    setTitle(`${job.title} (Repeat)`);
    setCustomerId(job.customerId || '');
    setWalkInName(job.customerName);
    setPages(job.pages);
    setCopies(job.copies);
    setPrintSide(job.printSide);
    setRawPaperItemId(job.rawPaperItemId);
    setRawTonerItemId(job.rawTonerItemId);
    triggerShortcutNotice(`Loaded specs from ${job.jobNumber} into desk calculator`);
  };

  const buildJobActionContext = (job: QuickPrintJob, pendingId?: string | null): ActionEligibilityContext<QuickPrintJob> => ({
    authenticated,
    permissions,
    role: activeCompany?.role || null,
    companyId: activeCompany?.id ?? null,
    moduleKey: 'quick_print',
    entityType: 'quick_print_job',
    record: job,
    recordStatus: job.invoiceId || job.backendInvoiceId ? 'invoiced' : 'completed',
    pendingActionIds: pendingId ? [pendingId] : [],
  });

  const buildJobActionDefinitions = (job: QuickPrintJob): AdvancedActionDefinition<QuickPrintJob>[] => {
    const defs: AdvancedActionDefinition<QuickPrintJob>[] = [
      {
        id: 'job.preview-receipt',
        label: 'Preview Job Receipt',
        icon: <Eye className="w-3.5 h-3.5 text-slate-700" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'printing:read',
        execute: async () => { openQuickPrintReceiptPreview(job); },
      },
    ];
    if (!job.invoiceId && !job.backendInvoiceId && canInvoice) {
      defs.push({
        id: 'job.generate-invoice',
        label: 'Generate & Preview Invoice',
        icon: <FileText className="w-3.5 h-3.5 text-emerald-700" />,
        group: 'process',
        groupLabel: 'Actions',
        requiredPermission: 'invoices:write',
        execute: async () => { await handleGenerateJobInvoice(job); },
      });
    }
    if (job.invoiceId || job.backendInvoiceId) {
      defs.push({
        id: 'job.view-linked-invoice',
        label: `Preview Linked Invoice${job.linkedInvoiceNumber ? ` (${job.linkedInvoiceNumber})` : ''}`,
        icon: <FileText className="w-3.5 h-3.5 text-emerald-700" />,
        group: 'view',
        groupLabel: 'Document',
        requiredPermission: 'invoices:read',
        execute: async () => { await openLinkedJobInvoice(job); },
      });
    }
    defs.push({
      id: 'job.duplicate',
      label: 'Load Specs into Calculator',
      icon: <Calculator className="w-3.5 h-3.5 text-blue-600" />,
      group: 'process',
      groupLabel: 'Actions',
      requiredPermission: 'printing:read',
      execute: async () => { duplicateToCalculator(job); },
    });
    defs.push({
      id: 'job.copy-number',
      label: 'Copy Job Number',
      icon: <Copy className="w-3.5 h-3.5" />,
      group: 'admin',
      groupLabel: 'Other',
      requiredPermission: 'printing:read',
      execute: async () => {
        await navigator.clipboard?.writeText(job.jobNumber);
        triggerShortcutNotice(`Copied ${job.jobNumber}`);
      },
    });
    return defs;
  };

  const renderJobActions = (job: QuickPrintJob) => {
    const defs = buildJobActionDefinitions(job);
    const ctx = buildJobActionContext(job, null);
    const resolved = resolveActions(defs, ctx);
    if (resolved.length === 0) return null;
    return (
      <div className="inline-flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => openQuickPrintReceiptPreview(job)}
          className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition-colors hover:border-brand-500 hover:text-brand-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:border-brand-400"
        >
          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Receipt</span>
        </button>
        <AdvancedActionsMenu<QuickPrintJob>
          label={`Actions for ${job.jobNumber}`}
          actions={resolved}
          executionContext={ctx}
          idempotencyRecordKey={job.id}
          notify={(msg, tone) => triggerShortcutNotice(msg, tone)}
          onExecuteAction={async (action) => {
            const def = action.definition;
            if (typeof def.execute === 'function') {
              await def.execute(ctx, { notify: (m, t) => triggerShortcutNotice(m, t) });
            }
          }}
        />
      </div>
    );
  };

  const filteredJobs = quickPrintJobs.filter(j =>
    filterType === 'all' ? true : j.jobType === filterType
  );

  // KPI metrics
  const totalRevenue = quickPrintJobs.reduce((s, j) => s + j.sellingPriceTotal, 0);
  const totalMaterialAndExtra = quickPrintJobs.reduce((s, j) => s + j.totalCost, 0);
  const totalRealProfit = quickPrintJobs.reduce((s, j) => s + j.profit, 0);
  const totalSheetsConsumed = quickPrintJobs.reduce((s, j) => s + j.sheetsUsed, 0);

  return (
    <PageShell>
      <PageHeader
        title="Quick Print"
        subtitle="Walk-in counter jobs and instant print pricing."
        icon={<Printer className="h-5 w-5" />}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setCounterMode(true)}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  counterMode
                    ? 'bg-white text-brand-700 shadow-xs dark:bg-slate-900 dark:text-brand-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <Zap className="h-3.5 w-3.5" />
                Counter mode
              </button>
              <button
                type="button"
                onClick={() => setCounterMode(false)}
                className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                  !counterMode
                    ? 'bg-white text-brand-700 shadow-xs dark:bg-slate-900 dark:text-brand-300'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Full desk
              </button>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => openSettingsDestination('production_manufacturing')}
              icon={<Settings className="h-3.5 w-3.5" />}
            >
              Pricing settings
            </Button>
          </div>
        }
      />

      {/* Guard rail banner when sheet rate is unset or job posts at a loss */}
      {isRateUnset && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div>
              <p className="font-semibold">
                Set a price before posting — selling price is {formatCurrency(0, currency)}.
              </p>
              <p className="mt-0.5 text-xs text-rose-800/80 dark:text-rose-300/80">
                Set a selling price per sheet in Settings so this job does not post at a loss.
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('production_manufacturing')}
            icon={<Settings className="h-3.5 w-3.5" />}
          >
            Set a price
          </Button>
        </div>
      )}

      {!isRateUnset && isSellingBelowCost && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/40 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
            <div>
              <p className="font-semibold">
                {canReadCosts
                  ? `Priced below cost — estimated loss of ${formatCurrency(Math.abs(realProfit), currency)}.`
                  : 'This rate is below cost. Ask a manager to check pricing settings.'}
              </p>
              <p className="mt-0.5 text-amber-800/80 dark:text-amber-300/80">
                Confirm below only if this print job is intentionally discounted.
              </p>
            </div>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openSettingsDestination('production_manufacturing')}
            icon={<Settings className="h-3.5 w-3.5" />}
          >
            Review rate
          </Button>
        </div>
      )}

      {/* Job Costing Calculator & Posting Panel */}
      <form
        onSubmit={handleSubmitJob}
        className="surface grid grid-cols-1 gap-5 p-4 min-[600px]:p-5 min-[900px]:grid-cols-12"
      >
        {/* Left: Production Specs */}
        <div className="space-y-4 text-sm min-[900px]:col-span-7">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3 dark:border-white/10">
            <div className="flex items-center gap-2 section-title">
              <Keyboard className="h-4 w-4 text-brand-600 dark:text-brand-400" />
              <span>{counterMode ? 'Walk-in counter order' : 'New print job'}</span>
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
              {(['quick_photocopy', 'type_and_printing'] as QuickPrintJobType[]).map(
                t => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => handleTypePreset(t)}
                    className={`rounded-md font-semibold transition-colors ${
                      counterMode ? 'px-3.5 py-2 text-xs' : 'px-2.5 py-1 text-xs'
                    } ${
                      jobType === t
                        ? 'bg-brand-600 text-white'
                        : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                    }`}
                  >
                    {JOB_TYPE_LABELS[t]}
                  </button>
                )
              )}
            </div>
          </div>

          {counterMode ? (
            <>
              <div className={`grid grid-cols-1 gap-4 ${jobType === 'type_and_printing' ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    {jobType === 'type_and_printing' ? 'Pages' : 'Pages per copy'}
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={pages}
                    onChange={e => {
                      setPages(Math.max(1, parseInt(e.target.value) || 1));
                      setAllowLossOverride(false);
                    }}
                    className="w-full min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-right text-2xl font-bold tabular-nums text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                    required
                  />
                </div>

                {jobType !== 'type_and_printing' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300">Copies</label>
                    <input
                      type="number"
                      min="1"
                      value={copies}
                      onChange={e => {
                        setCopies(Math.max(1, parseInt(e.target.value) || 1));
                        setAllowLossOverride(false);
                      }}
                      className="w-full min-h-11 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-right text-2xl font-bold tabular-nums text-slate-900 outline-none focus:border-brand-600 focus:ring-2 focus:ring-brand-500/20 dark:border-slate-700 dark:bg-slate-900 dark:text-white"
                      required
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Sides</label>
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-100 p-1 dark:border-slate-700 dark:bg-slate-800">
                    {(['Duplex', 'Single-Sided'] as const).map(side => (
                      <button
                        key={side}
                        type="button"
                        onClick={() => {
                          setPrintSide(side);
                          setAllowLossOverride(false);
                        }}
                        className={`rounded-md py-2.5 text-xs font-semibold transition-colors ${
                          printSide === side
                            ? 'bg-brand-600 text-white shadow-xs'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'
                        }`}
                      >
                        {side === 'Duplex' ? 'Both sides' : 'One side'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Job description</label>
                  <input
                    type="text"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="e.g. A4 Document Photocopy Run"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Customer</label>
                  <select
                    value={customerId}
                    onChange={e => {
                      setCustomerId(e.target.value);
                      if (!e.target.value) setCreateInvoice(false);
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 outline-none focus:border-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  >
                    <option value="">Walk-in cash customer</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {customerId && (
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={createInvoice}
                      onChange={e => setCreateInvoice(e.target.checked)}
                      className="rounded border-slate-300 text-brand-600"
                    />
                    <span>Charge to customer account (create invoice)</span>
                  </label>
                </div>
              )}

              {customerId && (customerBranches.length > 0 || branchesLoading) && (
                <CustomerBranchSelect
                  id="quick-print-customer-branch"
                  label="Customer Branch / Sub-branch"
                  branches={customerBranches}
                  value={selectedBranchId}
                  onChange={setSelectedBranchId}
                  loading={branchesLoading}
                  compact
                />
              )}

              <p className="text-xs text-slate-500 dark:text-slate-400">
                {sheetsUsed.toLocaleString()} sheets · {impressionsUsed.toLocaleString()} impressions
                {safePricePerSheet > 0 && (
                  <>
                    {' '}· Rate{' '}
                    <span className="font-medium tabular-nums text-slate-700 dark:text-slate-200">
                      {formatCurrency(safePricePerSheet, currency)}/sheet
                    </span>
                  </>
                )}
              </p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                <div className="space-y-1 min-[600px]:col-span-2">
                  <label className="font-medium text-slate-700 dark:text-slate-300">Job title / description</label>
                  <input
                    type="text"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder="e.g. Typed Contract & 40 Copies"
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-2 text-xs text-slate-900 dark:text-slate-100 outline-none"
                    required
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300">Job date</label>
                  <input
                    type="date"
                    value={date}
                    onChange={e => setDate(e.target.value)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-2 text-xs text-slate-900 dark:text-slate-100 outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
                <div className="space-y-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300">Account customer</label>
                  <select
                    value={customerId}
                    onChange={e => {
                      setCustomerId(e.target.value);
                      if (!e.target.value) setCreateInvoice(false);
                    }}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-2 text-xs text-slate-900 dark:text-slate-100 outline-none"
                  >
                    <option value="">Walk-in cash customer</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.companyName}
                      </option>
                    ))}
                  </select>
                </div>

                {!customerId ? (
                  <div className="space-y-1">
                    <label className="font-medium text-slate-700 dark:text-slate-300">Walk-in name</label>
                    <input
                      type="text"
                      value={walkInName}
                      onChange={e => setWalkInName(e.target.value)}
                      className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-2 text-xs outline-none"
                    />
                  </div>
                ) : (
                  <div className="flex items-end pb-1.5">
                    <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-700 dark:text-slate-300">
                      <input
                        type="checkbox"
                        checked={createInvoice}
                        onChange={e => setCreateInvoice(e.target.checked)}
                        className="rounded border-slate-300 text-brand-600"
                      />
                      <span>Create customer invoice</span>
                    </label>
                  </div>
                )}

                <div className="space-y-1">
                  <label className="font-medium text-slate-700 dark:text-slate-300">Print side</label>
                  <select
                    value={printSide}
                    onChange={e => setPrintSide(e.target.value as any)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-md px-3 py-2 text-xs text-slate-900 dark:text-slate-100 outline-none"
                  >
                    <option value="Duplex">Duplex (Front &amp; Back — 2pp/sheet)</option>
                    <option value="Single-Sided">Single-Sided (1pp/sheet)</option>
                  </select>
                </div>
              </div>

              {customerId && (customerBranches.length > 0 || branchesLoading) && (
                <CustomerBranchSelect
                  id="quick-print-customer-branch"
                  label="Customer Branch / Sub-branch"
                  branches={customerBranches}
                  value={selectedBranchId}
                  onChange={setSelectedBranchId}
                  loading={branchesLoading}
                  compact
                />
              )}

              <div className={jobType === 'type_and_printing' ? 'grid grid-cols-1 gap-3' : 'grid grid-cols-1 gap-3 min-[360px]:grid-cols-2'}>
                <div className="space-y-1.5">
                  <label className="text-sm font-medium text-slate-700 dark:text-slate-300">
                    {jobType === 'type_and_printing' ? 'Number of pages' : 'Pages in document'}
                  </label>
                  <input
                    type="number"
                    min="1"
                    value={pages}
                    onChange={e => setPages(Math.max(1, parseInt(e.target.value) || 1))}
                    className="w-full min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-sm tabular-nums text-slate-900 outline-none focus:border-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                    required
                  />
                </div>

                {jobType !== 'type_and_printing' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium text-slate-700 dark:text-slate-300">Copies</label>
                    <input
                      type="number"
                      min="1"
                      value={copies}
                      onChange={e => setCopies(Math.max(1, parseInt(e.target.value) || 1))}
                      className="w-full min-h-10 rounded-lg border border-slate-300 bg-white px-3 py-2 text-right text-sm tabular-nums text-slate-900 outline-none focus:border-brand-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                      required
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3">
                <SearchableMaterialSelect
                  id="quick-print-paper-material"
                  label="Paper material"
                  value={rawPaperItemId}
                  onChange={setRawPaperItemId}
                  options={materialOptions}
                  placeholder="Search paper material…"
                  required
                />

                <SearchableMaterialSelect
                  id="quick-print-toner-material"
                  label="Toner material"
                  value={rawTonerItemId}
                  onChange={setRawTonerItemId}
                  options={materialOptions}
                  placeholder="Search toner material…"
                  required
                />
              </div>
            </>
          )}
        </div>

        {/* Right: Simple price & profit summary with collapsed calculations */}
        <div className="flex flex-col justify-between space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-800 dark:bg-slate-850 min-[900px]:col-span-5">
          <div className="space-y-3 text-sm">
            {/* Simple Price Card */}
            <div className="rounded-xl border border-brand-200 bg-[#0d3b33] p-4 text-white dark:border-brand-800/60">
              <div className="text-xs font-medium text-emerald-100/80">
                Total price
              </div>
              <div className="mt-1 text-3xl font-bold tracking-tight tabular-nums">
                {formatCurrency(sellingPriceTotal, currency)}
              </div>
              <div className="mt-2 flex items-center justify-between gap-2 text-xs tabular-nums text-emerald-100/75">
                <span>{sheetsUsed.toLocaleString()} sheets</span>
                {isRateUnset ? (
                  <span className="text-emerald-100/70">Price not set</span>
                ) : (
                  <span>{formatCurrency(safePricePerSheet, currency)} / sheet</span>
                )}
              </div>
            </div>

            {canReadCosts && (
              <div
                className={`flex items-center justify-between rounded-xl border p-4 ${
                  isRateUnset
                    ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                    : realProfit >= 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300'
                }`}
              >
                <div>
                  <div className="text-xs font-medium">
                    {realProfit >= 0 && !isRateUnset ? 'Estimated profit' : 'Estimated loss'}
                  </div>
                  <div className="text-xl font-bold tabular-nums">
                    {isRateUnset || realProfit < 0
                      ? `Loss: ${formatCurrency(Math.abs(realProfit), currency)}`
                      : formatCurrency(realProfit, currency)}
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-xs font-medium">Margin</div>
                  <div className="text-sm font-semibold tabular-nums">
                    {isRateUnset ? '—' : `${profitMarginPct.toFixed(1)}%`}
                  </div>
                </div>
              </div>
            )}

            {/* Collapsed calculations & formulas */}
            <details className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs dark:border-slate-700 dark:bg-slate-900/60">
              <summary className="cursor-pointer select-none font-medium text-slate-700 hover:text-brand-700 dark:text-slate-200">
                View calculations &amp; rates
              </summary>
              <div className="mt-3 space-y-2 border-t border-slate-200 pt-2.5 tabular-nums dark:border-slate-700">
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Sheet usage ({printSide === 'Duplex' ? 'Both sides' : 'One side'})
                  </span>
                  <span className="font-medium text-slate-800 dark:text-slate-200">
                    {sheetsUsed.toLocaleString()} shts · {impressionsUsed.toLocaleString()} imp
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-slate-500 dark:text-slate-400">
                    Selling rate ({avgSidesPerSheet % 1 === 0 ? avgSidesPerSheet.toFixed(0) : avgSidesPerSheet.toFixed(2)} sides/sht)
                  </span>
                  <span className="font-medium text-slate-800 dark:text-slate-200">
                    {formatCurrency(safePricePerSheet, currency)} / sheet
                  </span>
                </div>
                {typingRevenue > 0 && (
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 dark:text-slate-400">Typing ({safePages} pp)</span>
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {formatCurrency(typingRevenue, currency)}
                    </span>
                  </div>
                )}
                {canReadCosts && (
                  <>
                    <div className="my-1 border-t border-slate-100 dark:border-slate-800" />
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">
                        Paper ({currencySymbol}{paperCostPerSheet.toFixed(3)}/sht)
                      </span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {formatCurrency(paperCost, currency)}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-slate-500 dark:text-slate-400">
                        Toner ({currencySymbol}{tonerCostPerSheet.toFixed(3)}/sht)
                      </span>
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {formatCurrency(tonerCost, currency)}
                      </span>
                    </div>
                    {finishingCost > 0 && (
                      <div className="flex justify-between gap-2">
                        <span className="text-slate-500 dark:text-slate-400">
                          Finishing ({safePages} pp)
                        </span>
                        <span className="font-medium text-slate-800 dark:text-slate-200">
                          {formatCurrency(finishingCost, currency)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2 border-t border-slate-200 pt-2 font-semibold text-slate-900 dark:border-slate-700 dark:text-slate-100">
                      <span>Total cost</span>
                      <span>{formatCurrency(totalCost, currency)}</span>
                    </div>
                  </>
                )}
              </div>
            </details>

            {isSellingBelowCost && (
              <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-amber-300 bg-amber-50/90 p-3 text-xs font-medium text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <input
                  type="checkbox"
                  checked={allowLossOverride}
                  onChange={e => setAllowLossOverride(e.target.checked)}
                  className="mt-0.5 rounded border-amber-400 text-amber-700"
                />
                <span>
                  I confirm posting this job below cost{canReadCosts ? ` (${formatCurrency(realProfit, currency)})` : ''}.
                </span>
              </label>
            )}
          </div>

          <div className="space-y-2">
            <Button
              type="submit"
              variant="primary"
              size="lg"
              disabled={isPostBlocked}
              loading={submitting}
              loadingLabel="Processing…"
              icon={<CheckCircle2 className="h-4 w-4" />}
              className="w-full min-h-11 justify-center py-3 text-sm font-semibold"
            >
              {isRateUnset
                ? 'Set a price to post'
                : createInvoice && customerId
                  ? 'Create invoice'
                  : 'Take payment'}
            </Button>
            {isPostBlocked && !isRateUnset && (
              <p className="text-center text-xs font-medium text-rose-600 dark:text-rose-400">
                {!canInvoice
                  ? 'You need invoicing permission to post a print job.'
                  : !rawPaperItemId || !rawTonerItemId
                    ? 'Select both paper and toner materials.'
                    : 'Confirm the below-cost warning above to post.'}
              </p>
            )}
          </div>
        </div>
        {/* Mobile sticky total & submit bar pinned above the bottom nav (#13) */}
        <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom,0px))] z-30 flex items-center justify-between gap-3 border-t border-slate-200 bg-white px-4 py-2.5 shadow-[0_-4px_12px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-900 min-[900px]:hidden">
          <div className="min-w-0">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Total price</div>
            <div className="truncate text-lg font-bold leading-tight tabular-nums text-slate-900 dark:text-white">
              {formatCurrency(sellingPriceTotal, currency)}
            </div>
          </div>
          <Button
            type="submit"
            variant="primary"
            size="md"
            disabled={isPostBlocked}
            loading={submitting}
            loadingLabel="Posting…"
            icon={<CheckCircle2 className="h-4 w-4" />}
            className="shrink-0"
          >
            {isRateUnset
              ? 'Set price'
              : createInvoice && customerId
                ? 'Create invoice'
                : 'Take payment'}
          </Button>
        </div>
      </form>

      {/* Slim Totals Strip — placed after the job form so operators start typing immediately */}
      <div className="surface grid grid-cols-2 gap-x-4 gap-y-2 px-3.5 py-2.5 text-xs tabular-nums min-[600px]:flex min-[600px]:flex-wrap min-[600px]:items-center min-[600px]:gap-x-6">
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-[var(--text-3)]">Revenue</span>
          <span className="font-semibold text-[var(--text)] truncate">
            {formatCurrency(totalRevenue, currency)}
          </span>
          <span className="text-[var(--text-3)]">({quickPrintJobs.length})</span>
        </div>
        {canReadCosts && (
          <>
            <span className="hidden h-3.5 w-px bg-[var(--border)] min-[600px]:inline" aria-hidden="true" />
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[var(--text-3)]">Cost</span>
              <span className="font-semibold text-[var(--text)] truncate">
                {formatCurrency(totalMaterialAndExtra, currency)}
              </span>
            </div>
            <span className="hidden h-3.5 w-px bg-[var(--border)] min-[600px]:inline" aria-hidden="true" />
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="text-[var(--text-3)]">Profit</span>
              <span className="font-semibold text-emerald-700 dark:text-emerald-400 truncate">
                {formatCurrency(totalRealProfit, currency)}
              </span>
              <span className="text-[var(--text-3)]">
                ({totalRevenue > 0 ? ((totalRealProfit / totalRevenue) * 100).toFixed(1) : '0.0'}%)
              </span>
            </div>
          </>
        )}
        <span className="hidden h-3.5 w-px bg-[var(--border)] min-[600px]:inline" aria-hidden="true" />
        <div className="flex items-baseline gap-2 min-w-0">
          <span className="text-[var(--text-3)]">Sheets</span>
          <span className="font-semibold text-[var(--text)]">
            {totalSheetsConsumed.toLocaleString()}
          </span>
          <span className="text-[var(--text-3)]">
            (~{(totalSheetsConsumed / 500).toFixed(1)} reams)
          </span>
        </div>
      </div>

      {/* Job History Table */}
      <div className="register-shell">
        <div className="register-toolbar">
          <Tabs
            tabs={[
              { id: 'all', label: 'All Jobs', badge: quickPrintJobs.length },
              { id: 'quick_photocopy', label: 'Quick Photocopy' },
              { id: 'type_and_printing', label: 'Type & Printing' },
            ]}
            value={filterType}
            onChange={setFilterType}
            ariaLabel="Quick print job type filter"
          />
        </div>
        {isMobileLayout ? (
          <div className="record-card-list p-3">
            {filteredJobs.length === 0 ? (
              <div className="py-8 text-center text-body text-slate-500">No quick print jobs recorded yet.</div>
            ) : (
              filteredJobs.map(job => {
                const margin =
                  job.sellingPriceTotal > 0 ? (job.profit / job.sellingPriceTotal) * 100 : 0;
                return (
                  <MobileRecordCard
                    key={job.id}
                    title={job.title}
                    subtitle={`${job.jobNumber} · ${job.date} · ${job.customerName}`}
                    badge={
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300">
                        {JOB_TYPE_LABELS[job.jobType]}
                      </span>
                    }
                    amount={formatCurrency(job.sellingPriceTotal, currency)}
                    amountLabel={canReadCosts ? `Profit ${formatCurrency(job.profit, currency)} (${margin.toFixed(1)}%)` : undefined}
                    fields={[
                      { label: 'Sheets / Imp', value: `${job.sheetsUsed.toLocaleString()} shts · ${job.impressionsUsed.toLocaleString()} imp`, mono: true },
                      ...(canReadCosts ? [{ label: 'Mat. Cost', value: formatCurrency(job.totalCost, currency), mono: true }] : []),
                      { label: 'Specs', value: `${job.pages}pp × ${job.copies} (${job.printSide})` },
                    ]}
                    actions={renderJobActions(job)}
                  />
                );
              })
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job # / Date</th>
                  <th>Service &amp; description</th>
                  <th>Customer</th>
                  <th className="hidden numeric-cell min-[900px]:table-cell">Sheets / Imp</th>
                  {canReadCosts && (
                    <th className="hidden numeric-cell min-[900px]:table-cell">Cost</th>
                  )}
                  <th className="numeric-cell">Price</th>
                  {canReadCosts && (
                    <th className="hidden numeric-cell min-[900px]:table-cell">Profit</th>
                  )}
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredJobs.map(job => {
                  const margin =
                    job.sellingPriceTotal > 0 ? (job.profit / job.sellingPriceTotal) * 100 : 0;
                  return (
                    <tr key={job.id}>
                      <td className="whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900 dark:text-white">{job.jobNumber}</div>
                        <div className="text-xs tabular-nums text-slate-500">{job.date}</div>
                      </td>
                      <td className="font-sans">
                        <div className="font-semibold text-slate-900 dark:text-white">{job.title}</div>
                        <div className="text-xs text-slate-500">
                          {JOB_TYPE_LABELS[job.jobType]} · {job.pages}pp × {job.copies} copies ({job.printSide})
                        </div>
                      </td>
                      <td className="font-sans text-slate-700 dark:text-slate-300">
                        <div>{job.customerName}</div>
                        <div className="text-xs text-slate-500">
                          {job.invoiceId || job.backendInvoiceId
                            ? `Invoiced${job.linkedInvoiceNumber ? ` · ${job.linkedInvoiceNumber}` : ''}`
                            : 'Cash counter'}
                        </div>
                      </td>
                      <td className="hidden text-right tabular-nums text-slate-600 dark:text-slate-400 min-[900px]:table-cell">
                        <div>{job.sheetsUsed.toLocaleString()} shts</div>
                        <div className="text-xs text-slate-500">
                          {job.impressionsUsed.toLocaleString()} imp
                        </div>
                      </td>
                      {canReadCosts && (
                        <td className="hidden text-right tabular-nums text-amber-700 dark:text-amber-400 min-[900px]:table-cell">
                          <div className="font-semibold">{formatCurrency(job.totalCost, currency)}</div>
                          <div className="text-xs text-slate-500">
                            P:{formatCurrency(job.paperCost, currency)} · T:{formatCurrency(job.tonerCost, currency)}
                            {(job.typingFee || 0) + (job.extraCost || 0) > 0
                              ? ` · Fin:${formatCurrency((job.typingFee || 0) + (job.extraCost || 0), currency)}`
                              : ''}
                          </div>
                        </td>
                      )}
                      <td className="text-right font-bold tabular-nums text-slate-900 dark:text-white">
                        <div>{formatCurrency(job.sellingPriceTotal, currency)}</div>
                        <div className="text-xs font-normal text-slate-500">
                          {currencySymbol}
                          {(
                            job.sellingPricePerSheet ??
                            (job.sheetsUsed > 0 ? job.sellingPriceTotal / job.sheetsUsed : 0)
                          ).toFixed(2)}
                          /sht
                        </div>
                      </td>
                      {canReadCosts && (
                        <td className="hidden text-right font-bold tabular-nums min-[900px]:table-cell">
                          <div
                            className={
                              job.profit >= 0
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }
                          >
                            {formatCurrency(job.profit, currency)}
                          </div>
                          <div className="text-xs text-slate-500">{margin.toFixed(1)}%</div>
                        </td>
                      )}
                      <td className="text-right font-sans">
                        {renderJobActions(job)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </PageShell>
  );
};
