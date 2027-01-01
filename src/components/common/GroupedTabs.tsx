import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { TabOption, Tabs } from './ui';

interface GroupedTabsProps<T extends string> {
  ariaLabel?: string;
  value: T;
  onChange: (id: T) => void;
  primaryTabs: ReadonlyArray<TabOption<T>>;
  moreTabs: ReadonlyArray<TabOption<T>>;
  moreLabel?: string;
  className?: string;
}

/**
 * Renders primary tabs inline and moves secondary/less-used tabs under a "More"
 * dropdown menu, highlighting the menu trigger when an overflow tab is active.
 */
export function GroupedTabs<T extends string>({
  ariaLabel = 'Section tabs',
  value,
  onChange,
  primaryTabs,
  moreTabs,
  moreLabel = 'More',
  className = '',
}: GroupedTabsProps<T>) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeMore = moreTabs.find(t => t.id === value);

  if (moreTabs.length === 0) {
    return (
      <Tabs<T>
        ariaLabel={ariaLabel}
        value={value}
        onChange={onChange}
        tabs={primaryTabs}
        className={className}
      />
    );
  }

  return (
    <div className={`flex flex-wrap items-center gap-2 border-b border-[var(--border)] ${className}`}>
      <div className="min-w-0 flex-1">
        <Tabs<T>
          ariaLabel={ariaLabel}
          value={value}
          onChange={id => {
            setOpen(false);
            onChange(id);
          }}
          tabs={primaryTabs}
          className="border-b-0"
        />
      </div>
      <div ref={menuRef} className="relative shrink-0 pb-1">
        <button
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
          className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
            activeMore
              ? 'border-brand-300 bg-brand-50 text-brand-700 dark:border-brand-500/40 dark:bg-brand-500/15 dark:text-brand-200'
              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]'
          }`}
        >
          <span>{activeMore ? `${moreLabel}: ${activeMore.label}` : moreLabel}</span>
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
        {open && (
          <div
            role="menu"
            aria-label={`More ${ariaLabel}`}
            className="absolute right-0 z-40 mt-1.5 min-w-[200px] rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg dark:border-white/10 dark:bg-slate-900"
          >
            {moreTabs.map(tab => {
              const isSelected = tab.id === value;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="menuitem"
                  disabled={tab.disabled}
                  onClick={() => {
                    setOpen(false);
                    onChange(tab.id);
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                    isSelected
                      ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-200'
                      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    {tab.icon}
                    <span>{tab.label}</span>
                  </span>
                  {tab.badge !== undefined && (
                    <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300">
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
