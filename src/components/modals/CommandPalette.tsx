import React, { useState, useEffect, useRef } from 'react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { searchNavigation } from '../../config/navigationConfig';
import { formatCurrency } from '../../utils/currency';
import { quoteApi, type ApiQuote } from '../../services/quoteApi';
import { requestJson } from '../../services/http';
import { openCustomerRecord, openInvoiceRecord, openQuoteRecord } from '../../services/recordNavigation';
import {
  Search,
  FileText,
  Receipt,
  Users,
  Building2,
  Package,
  BookOpen,
  Sparkles,
  CreditCard,
  Scale,
  X,
  ArrowRight,
  Printer,
  FileSpreadsheet,
  Calculator,
  FolderOpen,
  ShoppingCart,
  MessageSquareQuote,
  Wrench,
} from 'lucide-react';

export const CommandPalette: React.FC = () => {
  const { permissions = [] } = useAuth();
  const {
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    setCurrentView,
    setIsNewInvoiceOpen,
    setIsEnterBillOpen,
    setIsWriteCheckOpen,
    setIsReceivePaymentOpen,
    setIsOcrScannerOpen,
    setIsPosModalOpen,
    invoices,
    customers,
    vendors,
    inventoryItems,
    accounts,
    quickPrintJobs,
    companyProfile,
  } = useAccounting();
  const currency = companyProfile.currency || 'K';

  const [query, setQuery] = useState('');
  const [quotesList, setQuotesList] = useState<ApiQuote[]>([]);
  const [workOrdersList, setWorkOrdersList] = useState<any[]>([]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isCommandPaletteOpen) return;
    setQuery('');
    setTimeout(() => inputRef.current?.focus(), 50);
    let cancelled = false;
    quoteApi
      .list()
      .then(list => {
        if (!cancelled) setQuotesList(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (!cancelled) setQuotesList([]);
      });
    requestJson<{ workOrders: any[] }>('/api/work-orders')
      .then(res => {
        if (!cancelled) setWorkOrdersList(Array.isArray(res?.workOrders) ? res.workOrders : []);
      })
      .catch(() => {
        if (!cancelled) setWorkOrdersList([]);
      });
    return () => {
      cancelled = true;
    };
  }, [isCommandPaletteOpen]);

  if (!isCommandPaletteOpen) return null;

  const lower = query.toLowerCase().trim();

  // Filter actions
  const actions = [
    {
      id: 'act-pos',
      title: 'Open Full POS Terminal',
      subtitle: 'Point-of-Sale checkout with live inventory, promo codes, referrals & multi-tender',
      icon: ShoppingCart,
      handler: () => {
        setIsPosModalOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-quote',
      title: 'Create New Quote',
      subtitle: 'Prepare an estimate and convert to a job',
      icon: MessageSquareQuote,
      handler: () => {
        setCurrentView('quotes');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-invoice',
      title: 'Create New Invoice',
      subtitle: 'Shortcut: Alt+N',
      icon: FileText,
      handler: () => {
        setIsNewInvoiceOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-bill',
      title: 'Enter Vendor Bill',
      subtitle: 'Shortcut: Alt+B',
      icon: Receipt,
      handler: () => {
        setIsEnterBillOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-check',
      title: 'Write Check',
      subtitle: 'Manual disbursement check',
      icon: CreditCard,
      handler: () => {
        setIsWriteCheckOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-payment',
      title: 'Receive Customer Payment',
      subtitle: 'Apply payments against open invoices',
      icon: FileText,
      handler: () => {
        setIsReceivePaymentOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-ocr',
      title: 'AI Receipt OCR Scanner',
      subtitle: 'Scan receipt image and auto-extract expenses',
      icon: Sparkles,
      handler: () => {
        setIsOcrScannerOpen(true);
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-quick-print',
      title: 'Open Quick Photocopy & Type/Print Desk',
      subtitle: 'Raw-material paper & toner costing with manual selling price & real profit',
      icon: Calculator,
      handler: () => {
        setCurrentView('quick-print');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-examinations',
      title: 'Open Examination Printing Module',
      subtitle: 'Schedule class/subject papers & create consolidated school invoices',
      icon: Printer,
      handler: () => {
        setCurrentView('examinations');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-contracts',
      title: 'Open Printing Contracts',
      subtitle: 'Prepaid lump-sum retainers & 2–5 assessment deductions',
      icon: FileSpreadsheet,
      handler: () => {
        setCurrentView('contracts');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-documents',
      title: 'Open All Documents Center',
      subtitle: 'Unified invoices, quotes, contracts, exams & uploaded files vault',
      icon: FolderOpen,
      handler: () => {
        setCurrentView('documents');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-payroll',
      title: 'Open Payroll Center',
      subtitle: 'Run payroll, view pay stubs & tax summaries',
      icon: Users,
      handler: () => {
        setCurrentView('payroll');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-reconcile',
      title: 'Reconcile Bank Statement',
      subtitle: `Match cleared transactions to ${formatCurrency(0, currency)} difference`,
      icon: Scale,
      handler: () => {
        setCurrentView('reconciliation');
        setIsCommandPaletteOpen(false);
      },
    },
    {
      id: 'act-reports',
      title: 'Financial Reports Center',
      subtitle: 'P&L, Balance Sheet, Cash Flow, Trial Balance',
      icon: BookOpen,
      handler: () => {
        setCurrentView('reports');
        setIsCommandPaletteOpen(false);
      },
    },
  ].filter(
    a => !lower || a.title.toLowerCase().includes(lower) || a.subtitle.toLowerCase().includes(lower)
  );

  // Filter records
  const matchingInvoices = invoices.filter(
    i =>
      !lower ||
      i.invoiceNumber.toLowerCase().includes(lower) ||
      customers.find(c => c.id === i.customerId)?.companyName.toLowerCase().includes(lower)
  ).slice(0, 4);

  const matchingQuotes = quotesList
    .filter(
      q =>
        !lower ||
        String(q.quote_number || '').toLowerCase().includes(lower) ||
        String(q.customer_name || '').toLowerCase().includes(lower) ||
        String(q.status || '').toLowerCase().includes(lower)
    )
    .slice(0, 4);

  const combinedJobs = [
    ...workOrdersList.map(wo => ({
      key: `wo-${wo.id}`,
      number: String(wo.woNumber || wo.wo_number || `WO-${wo.id}`),
      title: String(wo.title || wo.itemName || wo.product_name || 'Work order'),
      subtitle: String(wo.customerName || wo.customer_name || wo.status || ''),
      status: String(wo.status || ''),
      kind: 'work_order' as const,
    })),
    ...(quickPrintJobs || []).map(job => ({
      key: `qp-${job.id}`,
      number: job.jobNumber,
      title: job.title,
      subtitle: job.customerName,
      status: job.invoiceId || job.backendInvoiceId ? 'Invoiced' : 'Counter',
      kind: 'quick_print' as const,
    })),
  ];

  const matchingJobs = combinedJobs
    .filter(
      job =>
        !lower ||
        job.number.toLowerCase().includes(lower) ||
        job.title.toLowerCase().includes(lower) ||
        job.subtitle.toLowerCase().includes(lower)
    )
    .slice(0, 5);

  const matchingCustomers = customers.filter(
    c =>
      !lower ||
      c.name.toLowerCase().includes(lower) ||
      c.companyName.toLowerCase().includes(lower)
  ).slice(0, 4);

  const matchingVendors = vendors.filter(
    v =>
      !lower ||
      v.name.toLowerCase().includes(lower) ||
      v.companyName.toLowerCase().includes(lower)
  ).slice(0, 4);

  const matchingItems = inventoryItems.filter(
    i =>
      !lower ||
      i.name.toLowerCase().includes(lower) ||
      i.sku.toLowerCase().includes(lower)
  ).slice(0, 4);

  const matchingAccounts = accounts.filter(
    a =>
      !lower ||
      a.name.toLowerCase().includes(lower) ||
      a.code.includes(lower)
  ).slice(0, 4);

  const matchingNavItems = lower ? searchNavigation(lower, permissions).slice(0, 8) : [];

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--color-backdrop)] p-4 pt-16 backdrop-blur-md sm:pt-24"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div className="modal-themed flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden">
        <div className="modal-head">
          <div className="flex min-w-0 items-start gap-3">
            <span className="head-icon grid place-items-center">
              <Search className="h-5 w-5" strokeWidth={1.8} />
            </span>
            <div className="min-w-0">
              <h2>Search</h2>
              <p className="mt-0.5 text-caption leading-relaxed">
                Find invoices, quotes, jobs, customers, and pages
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setIsCommandPaletteOpen(false)}
            aria-label="Close"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-[9px] transition-colors"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Search Input */}
        <div className="flex items-center gap-3 border-b border-slate-200/70 bg-slate-50/80 px-4 py-2.5 dark:border-white/[0.06] dark:bg-white/[0.03]">
          <Search className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search invoices, quotes, jobs, customers, or pages…"
            className="w-full border-0 bg-transparent text-body text-slate-900 placeholder:text-slate-400 focus:shadow-none focus:outline-none dark:text-slate-100"
            onKeyDown={e => {
              if (e.key === 'Escape') setIsCommandPaletteOpen(false);
            }}
          />
        </div>

        {/* Results List */}
        <div className="overflow-y-auto p-2 space-y-4 text-body">
          {actions.length === 0 &&
            matchingNavItems.length === 0 &&
            matchingInvoices.length === 0 &&
            matchingQuotes.length === 0 &&
            matchingJobs.length === 0 &&
            matchingCustomers.length === 0 &&
            matchingVendors.length === 0 &&
            matchingItems.length === 0 &&
            matchingAccounts.length === 0 && (
              <div className="px-4 py-10 text-center">
                <div className="text-body font-semibold text-slate-700 dark:text-slate-200">
                  No matches for “{query}”
                </div>
                <p className="mt-1 text-caption text-slate-500 dark:text-slate-400">
                  Try an invoice number, quote, job, customer, or page name.
                </p>
              </div>
            )}

          {/* Hubs & Modules */}
          {matchingNavItems.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Hubs &amp; Modules
              </div>
              <div className="space-y-1">
                {matchingNavItems.map(item => {
                  const NavIcon = item.icon;
                  return (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      onClick={() => {
                        setCurrentView(item.routeViewId, item.queryParams);
                        setIsCommandPaletteOpen(false);
                      }}
                      className="group flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                    >
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 transition-colors group-hover:bg-brand-600 group-hover:text-white dark:bg-white/[0.06] dark:text-slate-300">
                          <NavIcon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="truncate font-semibold text-slate-800 dark:text-slate-200">
                            {item.label}
                          </div>
                          <div className="truncate text-xs text-slate-500">
                            {item.kind === 'module'
                              ? `${item.parentHubTitle} · ${item.description}`
                              : item.kind === 'hub'
                                ? `Business Hub · ${item.description}`
                                : `Global Workspace · ${item.description}`}
                          </div>
                        </div>
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:text-brand-600 dark:text-slate-600 dark:group-hover:text-brand-400" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quick Actions */}
          {actions.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Quick Actions
              </div>
              <div className="space-y-1">
                {actions.map(act => {
                  const Icon = act.icon;
                  return (
                    <button
                      key={act.id}
                      onClick={act.handler}
                      className="group flex w-full items-center justify-between rounded-lg px-3 py-2 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                    >
                      <div className="flex items-center gap-3">
                        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-500 transition-colors group-hover:bg-brand-600 group-hover:text-white dark:bg-white/[0.06] dark:text-slate-300">
                          <Icon className="w-4 h-4" />
                        </div>
                        <div>
                          <div className="font-semibold text-slate-800 dark:text-slate-200">
                            {act.title}
                          </div>
                          <div className="text-xs text-slate-500">{act.subtitle}</div>
                        </div>
                      </div>
                      <ArrowRight className="h-4 w-4 text-slate-300 transition-all group-hover:translate-x-0.5 group-hover:text-brand-600 dark:text-slate-600 dark:group-hover:text-brand-400" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Invoices */}
          {matchingInvoices.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Invoices
              </div>
              <div className="space-y-1">
                {matchingInvoices.map(inv => {
                  const cust = customers.find(c => c.id === inv.customerId);
                  return (
                    <button
                      key={inv.id}
                      onClick={() => {
                        openInvoiceRecord({ invoiceNumber: inv.invoiceNumber, mode: 'workspace' });
                        setIsCommandPaletteOpen(false);
                      }}
                      className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                    >
                      <div className="flex items-center gap-2">
                        <FileText className="w-3.5 h-3.5 text-teal-600" />
                        <span className="font-semibold font-mono">{inv.invoiceNumber}</span>
                        <span className="text-slate-600 dark:text-slate-400">· {cust?.companyName}</span>
                      </div>
                      <div className="font-mono tabular-nums text-slate-700 dark:text-slate-300 font-semibold">
                        {formatCurrency(inv.total, currency)}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Quotes */}
          {matchingQuotes.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Quotes
              </div>
              <div className="space-y-1">
                {matchingQuotes.map(q => (
                  <button
                    key={q.id}
                    onClick={() => {
                      openQuoteRecord({ recordId: Number(q.id), recordNumber: q.quote_number });
                      setIsCommandPaletteOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <MessageSquareQuote className="w-3.5 h-3.5 shrink-0 text-amber-700" />
                      <span className="font-semibold font-mono">{q.quote_number}</span>
                      <span className="truncate text-slate-600 dark:text-slate-400">· {q.customer_name || 'Customer'}</span>
                    </div>
                    <div className="shrink-0 font-mono text-xs font-medium capitalize text-slate-500 dark:text-slate-400">
                      {String(q.status || '').replace(/_/g, ' ')}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Jobs */}
          {matchingJobs.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Jobs
              </div>
              <div className="space-y-1">
                {matchingJobs.map(job => (
                  <button
                    key={job.key}
                    onClick={() => {
                      setCurrentView(job.kind === 'quick_print' ? 'quick-print' : 'work-orders');
                      setIsCommandPaletteOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Wrench className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                      <span className="font-semibold font-mono">{job.number}</span>
                      <span className="truncate text-slate-700 dark:text-slate-300">· {job.title}</span>
                    </div>
                    <div className="shrink-0 text-xs font-medium text-slate-500 dark:text-slate-400">
                      {job.status || job.subtitle}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Customers */}
          {matchingCustomers.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Customers
              </div>
              <div className="space-y-1">
                {matchingCustomers.map(cust => (
                  <button
                    key={cust.id}
                    onClick={() => {
                      const numId = Number(cust.id);
                      if (Number.isFinite(numId) && numId > 0) {
                        openCustomerRecord(numId);
                      } else {
                        setCurrentView('customers');
                      }
                      setIsCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <Users className="w-3.5 h-3.5 text-emerald-500" />
                      <span className="font-semibold">{cust.companyName}</span>
                      <span className="text-slate-500">({cust.name})</span>
                    </div>
                    <div className="font-mono tabular-nums text-brand-600 dark:text-brand-400 font-semibold">
                      Bal: {formatCurrency(cust.balance, currency)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Vendors */}
          {matchingVendors.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Vendors
              </div>
              <div className="space-y-1">
                {matchingVendors.map(v => (
                  <button
                    key={v.id}
                    onClick={() => {
                      setCurrentView('vendors');
                      setIsCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <Building2 className="w-3.5 h-3.5 text-amber-500" />
                      <span className="font-semibold">{v.companyName}</span>
                    </div>
                    <div className="font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold">
                      Due: {formatCurrency(v.balance, currency)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Inventory Items */}
          {matchingItems.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Inventory Items
              </div>
              <div className="space-y-1">
                {matchingItems.map(item => (
                  <button
                    key={item.id}
                    onClick={() => {
                      setCurrentView('inventory');
                      setIsCommandPaletteOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 text-left transition-colors hover:bg-brand-50/70 dark:hover:bg-white/[0.06]"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Package className="h-3.5 w-3.5 shrink-0 text-brand-500" aria-hidden="true" />
                      <span className="font-mono font-semibold text-slate-500 dark:text-slate-400">{item.sku}</span>
                      <span className="truncate font-medium">{item.name}</span>
                    </div>
                    <div className="shrink-0 font-mono font-semibold tabular-nums">
                      {formatCurrency(item.salesPrice, currency)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Chart of Accounts */}
          {matchingAccounts.length > 0 && (
            <div>
              <div className="section-eyebrow px-3 py-1">
                Chart of Accounts
              </div>
              <div className="space-y-1">
                {matchingAccounts.map(acc => (
                  <button
                    key={acc.id}
                    onClick={() => {
                      setCurrentView('accounts');
                      setIsCommandPaletteOpen(false);
                    }}
                    className="w-full flex items-center justify-between px-3 py-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-left"
                  >
                    <div className="flex items-center gap-2">
                      <BookOpen className="w-3.5 h-3.5 text-indigo-500" />
                      <span className="font-mono font-semibold text-slate-500">{acc.code}</span>
                      <span className="font-medium">{acc.name}</span>
                    </div>
                    <div className="font-mono tabular-nums font-semibold">
                      {formatCurrency(acc.balance, currency)}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer shortcuts helper */}
        <div className="modal-foot flex items-center justify-between gap-3 px-4 py-2.5 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <span>Navigation</span>
            <kbd className="menu-kbd">Esc to close</kbd>
          </div>
          <span>Global index</span>
        </div>
      </div>
    </div>
  );
};
