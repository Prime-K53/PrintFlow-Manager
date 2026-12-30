import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';

export interface MaterialOption {
  id: string;
  sku?: string;
  name: string;
  onHand?: number | null;
  usageUnit?: string;
  /** Optional formatted unit price/cost string shown on the second line. */
  priceLabel?: string | null;
}

interface SearchableMaterialSelectProps {
  id?: string;
  label: string;
  value: string;
  onChange: (id: string) => void;
  options: MaterialOption[];
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Full-width searchable material selector that never truncates long material
 * names and displays price + stock information cleanly on a second line.
 */
export const SearchableMaterialSelect: React.FC<SearchableMaterialSelectProps> = ({
  id,
  label,
  value,
  onChange,
  options,
  placeholder = 'Select material…',
  required = false,
  disabled = false,
  className = '',
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const selected = useMemo(
    () => options.find(opt => opt.id === value) ?? null,
    [options, value]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter(opt => {
      const hay = `${opt.name} ${opt.sku || ''} ${opt.usageUnit || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [options, query]);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(() => searchInputRef.current?.focus(), 0);
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleSelect = (optId: string) => {
    onChange(optId);
    setOpen(false);
    setQuery('');
  };

  const renderSecondLine = (opt: MaterialOption) => {
    const parts: string[] = [];
    if (opt.priceLabel) parts.push(opt.priceLabel);
    if (opt.onHand != null) {
      parts.push(`${Number(opt.onHand).toLocaleString()} ${opt.usageUnit || 'units'} left`);
    }
    if (opt.sku) parts.push(opt.sku);
    return parts.join(' · ');
  };

  return (
    <div ref={containerRef} className={`relative w-full space-y-1.5 ${className}`}>
      <label
        htmlFor={id}
        className="block text-sm font-medium text-slate-700 dark:text-slate-200"
      >
        {label}
        {required && <span className="ml-0.5 text-rose-600 dark:text-rose-400">*</span>}
      </label>

      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
        onClick={() => setOpen(prev => !prev)}
        className={`flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border bg-white px-3.5 py-2 text-left text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/25 dark:bg-slate-900 ${
          open
            ? 'border-brand-600 ring-2 ring-brand-500/20 dark:border-brand-400'
            : 'border-slate-300 hover:border-slate-400 dark:border-slate-700 dark:hover:border-slate-600'
        } ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
      >
        <div className="min-w-0 flex-1">
          {selected ? (
            <>
              <div className="break-words font-medium leading-snug text-slate-900 dark:text-slate-100">
                {selected.name}
              </div>
              {renderSecondLine(selected) && (
                <div className="mt-0.5 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {selected.priceLabel && (
                    <span className="font-medium text-slate-700 dark:text-slate-300">
                      {selected.priceLabel}
                    </span>
                  )}
                  {selected.priceLabel && (selected.onHand != null || selected.sku) ? ' · ' : ''}
                  {selected.onHand != null
                    ? `${Number(selected.onHand).toLocaleString()} ${selected.usageUnit || 'units'} left`
                    : ''}
                  {selected.onHand != null && selected.sku ? ' · ' : ''}
                  {selected.sku ? <span className="font-mono">{selected.sku}</span> : null}
                </div>
              )}
            </>
          ) : (
            <span className="text-slate-500 dark:text-slate-500">{placeholder}</span>
          )}
        </div>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label={`${label} options`}
          className="absolute left-0 right-0 z-40 mt-1 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl dark:border-slate-700 dark:bg-slate-900"
        >
          <div className="flex items-center gap-2 border-b border-slate-200 bg-slate-50/80 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/60">
            <Search className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search by material name or code…"
              aria-label={`Search ${label}`}
              className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-slate-100"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Clear material search"
                className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="max-h-72 overflow-y-auto py-1">
            {filtered.length === 0 ? (
              <div className="px-3.5 py-4 text-center text-sm text-slate-500 dark:text-slate-400">
                No materials match “{query}”.
              </div>
            ) : (
              filtered.map(opt => {
                const isSelected = opt.id === value;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => handleSelect(opt.id)}
                    className={`flex w-full items-start justify-between gap-3 px-3.5 py-2.5 text-left text-sm transition-colors ${
                      isSelected
                        ? 'bg-brand-50 text-brand-900 dark:bg-brand-500/15 dark:text-brand-100'
                        : 'text-slate-800 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="break-words font-medium leading-snug">{opt.name}</div>
                      <div className="mt-0.5 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                        {opt.priceLabel && (
                          <span className="font-semibold text-slate-700 dark:text-slate-300">
                            {opt.priceLabel}
                          </span>
                        )}
                        {opt.priceLabel && (opt.onHand != null || opt.sku) ? ' · ' : ''}
                        {opt.onHand != null
                          ? `${Number(opt.onHand).toLocaleString()} ${opt.usageUnit || 'units'} left`
                          : ''}
                        {opt.onHand != null && opt.sku ? ' · ' : ''}
                        {opt.sku ? <span className="font-mono">{opt.sku}</span> : null}
                      </div>
                    </div>
                    {isSelected && (
                      <Check className="mt-0.5 h-4 w-4 shrink-0 text-brand-600 dark:text-brand-400" aria-hidden="true" />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
