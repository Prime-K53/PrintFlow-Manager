import React, { useCallback, useEffect, useState } from 'react';
import { BookOpen, CheckCircle2, Circle, Compass, Trash2, X } from 'lucide-react';
import { Button } from '../common/ui';
import { privacyApi, OnboardingStateResponse } from '../../services/privacyApi';
import { useAuth } from '../../context/AuthContext';

const ROLE_FIRST_USE_TIPS: Record<string, { title: string; bullets: string[] }> = {
  Bookkeeper: {
    title: 'Getting started as a Bookkeeper',
    bullets: [
      'Create quotes and convert accepted quotes into invoices under Sales.',
      'Record customer receipts promptly and match them against open invoices.',
      'Avoid entering unnecessary personal details — keep notes business-focused.',
    ],
  },
  Accountant: {
    title: 'Getting started as an Accountant',
    bullets: [
      'Review Chart of Accounts, bank reconciliations, and tax reports under Accounting.',
      'Verify VAT / tax rates match current Malawi Revenue Authority requirements.',
      'Check the audit log periodically for unusual edits or reversals.',
    ],
  },
  ProductionManager: {
    title: 'Getting started as a Production Manager',
    bullets: [
      'Track print jobs, work orders, and schedules under Production.',
      'Verify paper and toner quantities on stock issues to keep FIFO costing accurate.',
      'Do not upload unnecessary student/child personal data on school exam jobs.',
    ],
  },
  'Read-Only': {
    title: 'Getting started (Read-Only Access)',
    bullets: [
      'You can inspect reports, invoices, and records permitted for your role.',
      'Contact your company Administrator if you need permission to create or edit records.',
    ],
  },
};

export interface SetupChecklistCardProps {
  onOpenWizard?: () => void;
  onOpenHelp?: () => void;
  onNavigate?: (view: string) => void;
  refreshKey?: string | number;
  stateOverride?: OnboardingStateResponse | null;
}

export const SetupChecklistCard: React.FC<SetupChecklistCardProps> = ({
  onOpenWizard,
  onOpenHelp,
  onNavigate,
  refreshKey,
  stateOverride,
}) => {
  const { activeCompany } = useAuth();
  const [state, setState] = useState<OnboardingStateResponse | null>(stateOverride ?? null);
  const [busy, setBusy] = useState(false);

  const loadState = useCallback(async () => {
    try {
      const res = await privacyApi.getOnboardingState();
      setState(res);
    } catch {
      // non-blocking on dashboard
    }
  }, []);

  useEffect(() => {
    if (stateOverride !== undefined && stateOverride !== null) {
      setState(stateOverride);
    }
  }, [stateOverride]);

  useEffect(() => {
    let active = true;
    privacyApi
      .getOnboardingState()
      .then(res => {
        if (active) setState(res);
      })
      .catch(() => {
        // non-blocking on dashboard
      });
    return () => {
      active = false;
    };
  }, [activeCompany?.id, refreshKey]);

  if (!state) return null;

  // Role-based guidance for invited non-admin staff
  if (state.roleGuidanceOnly) {
    if (state.checklistDismissed) return null;
    const guide = ROLE_FIRST_USE_TIPS[state.role] || {
      title: `Getting started (${state.role})`,
      bullets: [
        'Use the navigation sidebar or Help Center to find guides for your daily tasks.',
        'Ask your Administrator if you need access to an additional module.',
      ],
    };
    return (
      <section
        aria-label="First-use role guidance"
        className="rounded-2xl border border-brand-200/80 bg-brand-50/50 p-4 dark:border-brand-500/25 dark:bg-brand-500/10"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Compass className="mt-0.5 h-5 w-5 shrink-0 text-brand-700 dark:text-brand-300" aria-hidden="true" />
            <div>
              <h2 className="text-sm font-semibold text-slate-900 dark:text-white">{guide.title}</h2>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-700 dark:text-slate-300">
                {guide.bullets.map(b => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          </div>
          {onOpenHelp && (
            <Button variant="secondary" size="sm" onClick={onOpenHelp} className="shrink-0">
              <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
              Help
            </Button>
          )}
        </div>
      </section>
    );
  }

  // Only show setup checklist when brand-new tenant has incomplete items or sample data is active
  const allDone = state.completedCount === state.totalCount;
  if ((!state.isBrandNewTenant && !state.sampleDataActive) || state.checklistDismissed || (allDone && !state.sampleDataActive)) {
    return null;
  }

  const pct = Math.round((state.completedCount / Math.max(1, state.totalCount)) * 100);

  const handleDismiss = async () => {
    setBusy(true);
    try {
      await privacyApi.updateOnboardingState({ checklistDismissed: true });
      setState(prev => (prev ? { ...prev, checklistDismissed: true } : prev));
    } finally {
      setBusy(false);
    }
  };

  const handleRemoveSample = async () => {
    setBusy(true);
    try {
      await privacyApi.removeSampleData();
      const next = await privacyApi.getOnboardingState();
      setState(next);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Workspace setup checklist"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-white/10 dark:bg-slate-900"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
            Setup checklist ({state.completedCount} of {state.totalCount} complete)
          </h2>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Progress is tracked directly from your live workspace settings.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {state.sampleDataActive && (
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void handleRemoveSample()}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              Remove [SAMPLE] data
            </Button>
          )}
          {onOpenWizard && (
            <Button variant="primary" size="sm" onClick={onOpenWizard}>
              Resume setup
            </Button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDismiss()}
            aria-label="Dismiss setup checklist"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500/40 dark:hover:bg-white/10 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Setup checklist completion"
        className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10"
      >
        <div className="h-full bg-brand-600 transition-all duration-300" style={{ width: `${pct}%` }} />
      </div>

      <ul className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {state.checklist.map(item => (
          <li
            key={item.id}
            className="flex items-start gap-2 rounded-lg border border-slate-100 bg-slate-50/60 p-2.5 text-xs dark:border-white/5 dark:bg-white/[0.03]"
          >
            {item.completed ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            ) : (
              <Circle className="mt-0.5 h-4 w-4 shrink-0 text-slate-300 dark:text-slate-600" aria-hidden="true" />
            )}
            <div className="min-w-0">
              <div className={`font-medium ${item.completed ? 'text-slate-500 line-through dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>
                {item.label}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                {item.hint}
              </div>
              {!item.completed && item.id === 'legal' && onOpenWizard && (
                <button
                  type="button"
                  onClick={onOpenWizard}
                  className="mt-1 text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Review &amp; accept
                </button>
              )}
              {!item.completed && onNavigate && (item.id === 'profile' || item.id === 'logo' || item.id === 'currency_tax') && (
                <button
                  type="button"
                  onClick={() => onNavigate('settings')}
                  className="mt-1 text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Open Settings
                </button>
              )}
              {!item.completed && onNavigate && item.id === 'products' && (
                <button
                  type="button"
                  onClick={() => onNavigate('inventory')}
                  className="mt-1 text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Open Inventory
                </button>
              )}
              {!item.completed && onNavigate && item.id === 'staff' && (
                <button
                  type="button"
                  onClick={() => onNavigate('access_control')}
                  className="mt-1 text-[11px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
                >
                  Open Access Control
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
};
