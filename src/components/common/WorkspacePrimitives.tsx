import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Calendar, Search, X } from 'lucide-react';

/* ---------------------------------------------------------------------------
   SummaryGrid — Uniform 3- or 4-column row of compact stat cards.
   --------------------------------------------------------------------------- */

export const SummaryGrid: React.FC<{
  children: React.ReactNode;
  columns?: 3 | 4;
  className?: string;
}> = ({ children, columns = 4, className = '' }) => (
  <div
    className={`grid grid-cols-2 gap-2 min-[600px]:gap-4 ${
      columns === 3 ? 'min-[900px]:grid-cols-3' : 'min-[900px]:grid-cols-4'
    } ${className}`.trim()}
  >
    {children}
  </div>
);

/* ---------------------------------------------------------------------------
   SegmentedControl — Boxed filter switcher for table/view status filters.
   Distinct from underline `Tabs` (which are reserved for page sections).
   --------------------------------------------------------------------------- */

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  tone?: 'default' | 'danger';
  disabled?: boolean;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel = 'Filter options',
  className = '',
}: {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollHint = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
  }, []);

  useEffect(() => {
    updateScrollHint();
    const el = scrollRef.current;
    if (!el) return;
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateScrollHint);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', updateScrollHint);
    return () => window.removeEventListener('resize', updateScrollHint);
  }, [options.length, updateScrollHint]);

  return (
    <div className={`relative inline-flex max-w-full min-w-0 ${className}`.trim()}>
      <div
        ref={scrollRef}
        role="group"
        aria-label={ariaLabel}
        onScroll={updateScrollHint}
        className="inline-flex max-w-full flex-nowrap items-center gap-0.5 overflow-x-auto rounded-lg bg-slate-100 p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden dark:bg-white/[0.06]"
      >
        {options.map(option => {
          const active = option.value === value;
          const activeClasses =
            option.tone === 'danger'
              ? 'bg-rose-600 text-white shadow-xs'
              : 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-white dark:ring-white/10';
          const countActiveClasses =
            option.tone === 'danger'
              ? 'bg-white/20 text-white'
              : 'bg-brand-50 text-brand-700 dark:bg-brand-500/20 dark:text-brand-300';

          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              disabled={option.disabled}
              onClick={() => onChange(option.value)}
              className={`inline-flex min-h-[28px] shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2.5 py-1 text-xs font-semibold transition-colors disabled:pointer-events-none disabled:opacity-50 ${
                active
                  ? activeClasses
                  : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
              }`}
            >
              <span>{option.label}</span>
              {option.count !== undefined && (
                <span
                  className={`rounded px-1 py-px font-mono text-xs tabular-nums ${
                    active ? countActiveClasses : 'text-slate-500 dark:text-slate-500'
                  }`}
                >
                  {option.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {canScrollRight && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-lg bg-gradient-to-l from-slate-200/95 via-slate-100/75 to-transparent dark:from-slate-900/95 dark:via-slate-900/70"
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------
   PeriodPicker — Single financial-year period selector pinned right in toolbars.
   --------------------------------------------------------------------------- */

export interface FinancialYearOption {
  id: number | string;
  code: string;
  startDate?: string;
  endDate?: string;
}

export const PeriodPicker: React.FC<{
  activeFinancialYear?: FinancialYearOption | null;
  financialYears?: ReadonlyArray<FinancialYearOption>;
  onSelectPeriod?: (id: number | 'all') => void;
  className?: string;
}> = ({ activeFinancialYear, financialYears, onSelectPeriod, className = '' }) => {
  const hasMultipleYears = Array.isArray(financialYears) && financialYears.length > 0;

  if (!activeFinancialYear && !hasMultipleYears) {
    return null;
  }

  if (hasMultipleYears && onSelectPeriod) {
    const selectedValue = activeFinancialYear ? String(activeFinancialYear.id) : 'all';
    return (
      <label
        className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-600 dark:text-slate-300 ${className}`.trim()}
      >
        <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-500" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">Financial year period</span>
        <select
          aria-label="Financial year period"
          value={selectedValue}
          onChange={e => {
            const raw = e.target.value;
            onSelectPeriod(raw === 'all' ? 'all' : Number(raw));
          }}
          className="h-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 pr-7 text-xs font-medium text-[var(--text)] focus:border-[var(--brand)] focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring)]"
        >
          {financialYears.map(fy => (
            <option key={fy.id} value={String(fy.id)}>
              {fy.code}
            </option>
          ))}
          <option value="all">All years</option>
        </select>
      </label>
    );
  }

  if (!activeFinancialYear) return null;

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap text-xs text-slate-500 dark:text-slate-400 ${className}`.trim()}
    >
      <Calendar className="h-3.5 w-3.5 shrink-0 text-slate-500" strokeWidth={1.75} aria-hidden="true" />
      <span>
        Period:{' '}
        <strong className="font-mono font-semibold text-slate-700 dark:text-slate-200">
          {activeFinancialYear.code}
        </strong>
      </span>
      {onSelectPeriod && (
        <button
          type="button"
          onClick={() => onSelectPeriod('all')}
          className="font-semibold text-brand-600 hover:underline dark:text-brand-400"
        >
          Show all years
        </button>
      )}
    </span>
  );
};

/* ---------------------------------------------------------------------------
   FilterToolbar — Canonical toolbar layout:
   Search on the left, filters beside it, period picker on the right.
   --------------------------------------------------------------------------- */

export const FilterToolbar: React.FC<{
  searchValue?: string;
  onSearchChange?: (next: string) => void;
  searchPlaceholder?: string;
  searchAriaLabel?: string;
  filters?: React.ReactNode;
  period?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}> = ({
  searchValue,
  onSearchChange,
  searchPlaceholder = 'Search...',
  searchAriaLabel,
  filters,
  period,
  actions,
  className = '',
}) => (
  <div className={`register-toolbar register-toolbar-nowrap justify-between gap-3 ${className}`.trim()}>
    {onSearchChange !== undefined && (
      <div className="relative w-64 min-w-44 shrink-0">
        <Search
          className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500"
          strokeWidth={1.75}
          aria-hidden="true"
        />
        <input
          type="text"
          value={searchValue ?? ''}
          onChange={e => onSearchChange(e.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchAriaLabel ?? searchPlaceholder}
          className="app-input pl-9"
        />
      </div>
    )}
    {filters && (
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 text-xs">
        {filters}
      </div>
    )}
    {(actions || period) && (
      <div className="ml-auto flex shrink-0 items-center gap-2">
        {actions}
        {period}
      </div>
    )}
  </div>
);

/* ---------------------------------------------------------------------------
   SidePanel — Slide-over drawer for simple record creation and editing forms.
   --------------------------------------------------------------------------- */

export const SidePanel: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  footer?: React.ReactNode;
  widthClassName?: string;
  children: React.ReactNode;
}> = ({
  open,
  onClose,
  title,
  subtitle,
  footer,
  widthClassName = 'max-w-lg',
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="Close panel"
        onClick={onClose}
        className="absolute inset-0 bg-[var(--color-backdrop)] backdrop-blur-[1px]"
      />
      <aside
        className={`relative z-10 flex h-full w-full ${widthClassName} flex-col border-l border-[var(--border)] bg-[var(--surface)] shadow-pop`}
      >
        <header className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-[var(--color-fg-heading)]">{title}</h2>
            {subtitle && (
              <p className="mt-0.5 text-xs text-[var(--text-3)]">{subtitle}</p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text-3)] transition-colors hover:bg-[var(--surface-inset)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && (
          <footer className="flex items-center justify-end gap-2 border-t border-[var(--border)] bg-[var(--surface-subtle)] px-5 py-3">
            {footer}
          </footer>
        )}
      </aside>
    </div>,
    document.body
  );
};

/* ---------------------------------------------------------------------------
   DetailPageLayout — Canonical detail view structure:
   Back link -> Header (title, status, actions) -> Top summary -> Body content.
   --------------------------------------------------------------------------- */

export const DetailPageLayout: React.FC<{
  backLabel: string;
  onBack: () => void;
  title: string;
  subtitle?: string;
  status?: React.ReactNode;
  actions?: React.ReactNode;
  summary?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}> = ({
  backLabel,
  onBack,
  title,
  subtitle,
  status,
  actions,
  summary,
  children,
  className = '',
}) => (
  <div className={`space-y-4 ${className}`.trim()}>
    <div>
      <button
        type="button"
        onClick={onBack}
        className="inline-flex items-center gap-2 rounded-md px-1.5 py-1 -ml-1.5 text-xs font-medium text-[var(--text-3)] transition-colors hover:bg-[var(--surface-inset)] hover:text-[var(--text)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{backLabel}</span>
      </button>
    </div>
    <div className="page-head">
      <div className="page-head-main min-w-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="page-title truncate">{title}</h1>
            {status}
          </div>
          {subtitle && <p className="page-subtitle mt-0.5 truncate">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="page-actions shrink-0">{actions}</div>}
    </div>
    {summary && <div>{summary}</div>}
    <div>{children}</div>
  </div>
);
