import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileText,
  Gift,
  Landmark,
  Package,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  Settings,
  ShieldCheck,
  ShoppingBag,
  TrendingUp,
  X,
} from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { appDialog } from '../../design-system';
import {
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  SETTINGS_CATEGORIES,
  SettingsCategoryId,
  SettingsDestinationId,
} from '../../shared/settingsSchema';
import { MasterSettingsPayload, settingsApi } from '../../services/settingsApi';
import { getViewCache, setViewCache } from '../../services/viewDataCache';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import { Button, ErrorState, LoadingState, PageHeader, PageShell, Tabs } from '../common/ui';
import { CompaniesSettingsPanel } from '../settings/CompaniesSettingsPanel';

const AiIntelligencePanels = lazyWithRetry(() =>
  import('./settings/AiIntelligencePanels').then(m => ({ default: m.AiIntelligencePanels }))
);
const DocumentsAutomationPanels = lazyWithRetry(() =>
  import('./settings/DocumentsAutomationPanels').then(m => ({ default: m.DocumentsAutomationPanels }))
);
const FinancialPanels = lazyWithRetry(() =>
  import('./settings/FinancialPanels').then(m => ({ default: m.FinancialPanels }))
);
const GovernanceAndSystemPanels = lazyWithRetry(() =>
  import('./settings/GovernanceAndSystemPanels').then(m => ({ default: m.GovernanceAndSystemPanels }))
);
const InventoryAndProductionPanels = lazyWithRetry(() =>
  import('./settings/InventoryAndProductionPanels').then(m => ({ default: m.InventoryAndProductionPanels }))
);
const OrgAndAccountPanels = lazyWithRetry(() =>
  import('./settings/OrgAndAccountPanels').then(m => ({ default: m.OrgAndAccountPanels }))
);
const PricingProfitabilityPanels = lazyWithRetry(() =>
  import('./settings/PricingProfitabilityPanels').then(m => ({ default: m.PricingProfitabilityPanels }))
);
const ReferralProgramPanels = lazyWithRetry(() =>
  import('./settings/ReferralProgramPanels').then(m => ({ default: m.ReferralProgramPanels }))
);
const SalesAndCustomerPanels = lazyWithRetry(() =>
  import('./settings/SalesAndCustomerPanels').then(m => ({ default: m.SalesAndCustomerPanels }))
);
import {
  SettingsDirtyProvider,
  SettingsPanelProps,
  SettingsSaveController,
} from './settings/SettingsSectionShell';

const CATEGORY_ICONS: Record<SettingsCategoryId, React.ElementType> = {
  '01_account_organization': Building2,
  '02_financial_management': Landmark,
  '03_sales_customer': ShoppingBag,
  '04_inventory_production': Package,
  '05_pricing_profitability': TrendingUp,
  '06_documents_automation': FileText,
  '07_referral_program': Gift,
  '08_ai_intelligence': Cpu,
  '09_governance_security': ShieldCheck,
  '10_system_administration': Server,
};

const SHORT_CATEGORY_LABELS: Record<SettingsCategoryId, string> = {
  '01_account_organization': 'Business',
  '02_financial_management': 'Finance',
  '03_sales_customer': 'Sales & POS',
  '04_inventory_production': 'Stock & Print',
  '05_pricing_profitability': 'Pricing',
  '06_documents_automation': 'Documents',
  '07_referral_program': 'Referrals',
  '08_ai_intelligence': 'Automation',
  '09_governance_security': 'Users & Safety',
  '10_system_administration': 'System',
};

export const SettingsView: React.FC = () => {
  const {
    triggerShortcutNotice,
    refreshMasterSettings,
    requestedSettingsDestination,
    clearRequestedSettingsDestination,
  } = useAccounting();
  const { activeCompany, hasPermission, refreshStatus } = useAuth();
  const canEdit = hasPermission('companies:settings:write');

  const initialCache = useMemo(
    () => getViewCache<MasterSettingsPayload>('settings:payload', activeCompany?.id),
    [activeCompany?.id]
  );
  const [payload, setPayload] = useState<MasterSettingsPayload | null>(() => initialCache ?? null);
  const [loading, setLoading] = useState(() => !initialCache);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingSection, setSavingSection] = useState<string | null>(null);

  const [activeDestId, setActiveDestId] = useState<SettingsDestinationId>('organization_profile');
  const [settingsTab, setSettingsTab] = useState<'settings' | 'companies'>('settings');
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedCategories, setExpandedCategories] = useState<Set<SettingsCategoryId>>(
    () => new Set(['01_account_organization', '02_financial_management', '03_sales_customer', '04_inventory_production'])
  );

  const { width: viewportWidth } = useResponsiveHeader();
  const isCompactSettings = viewportWidth < 1024;
  const [mobileShowDetail, setMobileShowDetail] = useState(false);

  // Track unsaved changes and active save controller for the sticky save bar.
  const dirtyKeysRef = useRef<Set<string>>(new Set());
  const saveControllersRef = useRef<Map<string, SettingsSaveController>>(new Map());
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [activeSaveController, setActiveSaveController] = useState<SettingsSaveController | null>(null);

  const syncSaveController = useCallback(() => {
    const dirtyControllers = Array.from(saveControllersRef.current.values()).filter(
      c => c.canEdit && c.dirty
    );
    setActiveSaveController(dirtyControllers[0] ?? null);
  }, []);

  const reportDirtyKey = useCallback((key: string, dirty: boolean) => {
    const set = dirtyKeysRef.current;
    const prevSize = set.size;
    if (dirty) set.add(key);
    else set.delete(key);
    if ((set.size > 0) !== (prevSize > 0)) {
      setHasUnsavedChanges(set.size > 0);
    }
  }, []);

  const registerSaveController = useCallback(
    (key: string, controller: SettingsSaveController | null) => {
      if (controller) saveControllersRef.current.set(key, controller);
      else saveControllersRef.current.delete(key);
      syncSaveController();
    },
    [syncSaveController]
  );

  const dirtyContextValue = useMemo(
    () => ({ reportDirty: reportDirtyKey, registerSaveController }),
    [reportDirtyKey, registerSaveController]
  );

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedChanges]);

  const confirmNavigationIfDirty = useCallback(async (): Promise<boolean> => {
    if (!hasUnsavedChanges) return true;
    return appDialog.confirm({
      title: 'Discard unsaved changes?',
      message: 'You have unsaved changes on this page. Switch without saving?',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      destructive: true,
    });
  }, [hasUnsavedChanges]);

  const selectDestination = useCallback(
    async (destId: SettingsDestinationId) => {
      if (destId === activeDestId) {
        if (isCompactSettings) setMobileShowDetail(true);
        return;
      }
      const ok = await confirmNavigationIfDirty();
      if (!ok) return;
      dirtyKeysRef.current.clear();
      saveControllersRef.current.clear();
      setHasUnsavedChanges(false);
      setActiveSaveController(null);
      setActiveDestId(destId);
      if (isCompactSettings) setMobileShowDetail(true);
      const parentCat = SETTINGS_CATEGORIES.find(cat =>
        cat.destinations.some(d => d.id === destId)
      );
      if (parentCat) {
        setExpandedCategories(prev => new Set(prev).add(parentCat.id));
      }
    },
    [activeDestId, confirmNavigationIfDirty, isCompactSettings]
  );

  const handleBackToList = useCallback(async () => {
    const ok = await confirmNavigationIfDirty();
    if (!ok) return;
    dirtyKeysRef.current.clear();
    saveControllersRef.current.clear();
    setHasUnsavedChanges(false);
    setActiveSaveController(null);
    setMobileShowDetail(false);
  }, [confirmNavigationIfDirty]);

  const loadSettings = useCallback(
    async (opts?: { force?: boolean }) => {
      if (opts?.force || !getViewCache('settings:payload', activeCompany?.id)) {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const data = await settingsApi.getAll();
        setViewCache('settings:payload', data, activeCompany?.id);
        if (opts?.force || dirtyKeysRef.current.size === 0) {
          setPayload(data);
        }
      } catch (err: any) {
        setLoadError(err?.message || 'Unable to load settings');
      } finally {
        setLoading(false);
      }
    },
    [activeCompany?.id]
  );

  useEffect(() => {
    void loadSettings();
  }, [loadSettings, activeCompany?.id]);

  // Honor deep links dispatched via openSettingsDestination(destId)
  useEffect(() => {
    if (!requestedSettingsDestination) return;
    dirtyKeysRef.current.clear();
    saveControllersRef.current.clear();
    setHasUnsavedChanges(false);
    setActiveSaveController(null);
    setSettingsTab('settings');
    setActiveDestId(requestedSettingsDestination);
    const parentCat = SETTINGS_CATEGORIES.find(cat =>
      cat.destinations.some(d => d.id === requestedSettingsDestination)
    );
    if (parentCat) {
      setExpandedCategories(prev => new Set(prev).add(parentCat.id));
    }
    setSearchQuery('');
    setMobileShowDetail(true);
    clearRequestedSettingsDestination();
  }, [requestedSettingsDestination, clearRequestedSettingsDestination]);

  const handleSaveSection = useCallback(
    async <K extends MasterSettingsSectionKey>(
      section: K,
      patch: Partial<MasterSettingsBundle[K]>
    ) => {
      if (!canEdit) return;
      setSavingSection(String(section));
      try {
        const updated = await settingsApi.updateSection(section, patch);
        setPayload(prev => {
          const next = prev ? { ...prev, settings: updated.settings } : prev;
          if (next) setViewCache('settings:payload', next, activeCompany?.id);
          return next;
        });
        await Promise.all([refreshMasterSettings(), refreshStatus()]);
        triggerShortcutNotice('Settings saved', 'success');
      } catch (err: any) {
        triggerShortcutNotice(err?.message || 'Failed to save settings', 'error');
      } finally {
        setSavingSection(null);
      }
    },
    [canEdit, refreshMasterSettings, refreshStatus, triggerShortcutNotice, activeCompany?.id]
  );

  const filteredCategories = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SETTINGS_CATEGORIES;
    return SETTINGS_CATEGORIES
      .map(cat => {
        const shortName = SHORT_CATEGORY_LABELS[cat.id];
        return {
          ...cat,
          destinations: cat.destinations.filter(
            d =>
              d.title.toLowerCase().includes(q) ||
              d.summary.toLowerCase().includes(q) ||
              shortName.toLowerCase().includes(q) ||
              cat.title.toLowerCase().includes(q) ||
              d.keywords.some(k => k.toLowerCase().includes(q))
          ),
        };
      })
      .filter(cat => cat.destinations.length > 0);
  }, [searchQuery]);

  const activeCategory = useMemo(
    () =>
      SETTINGS_CATEGORIES.find(cat => cat.destinations.some(d => d.id === activeDestId)) ||
      SETTINGS_CATEGORIES[0],
    [activeDestId]
  );

  const activeDestination = useMemo(
    () =>
      activeCategory.destinations.find(d => d.id === activeDestId) ||
      activeCategory.destinations[0],
    [activeCategory, activeDestId]
  );

  const toggleCategory = (catId: SettingsCategoryId) => {
    setExpandedCategories(prev => {
      const next = new Set(prev);
      if (next.has(catId)) next.delete(catId);
      else next.add(catId);
      return next;
    });
  };

  const renderPanel = (p: MasterSettingsPayload) => {
    const panelProps: SettingsPanelProps = {
      destinationId: activeDestination.id,
      payload: p,
      canEdit,
      savingSection,
      onSaveSection: handleSaveSection,
      onRefresh: loadSettings,
    };

    switch (activeCategory.id) {
      case '01_account_organization':
        return <OrgAndAccountPanels {...panelProps} />;
      case '02_financial_management':
        return <FinancialPanels {...panelProps} />;
      case '03_sales_customer':
        return <SalesAndCustomerPanels {...panelProps} />;
      case '04_inventory_production':
        return <InventoryAndProductionPanels {...panelProps} />;
      case '05_pricing_profitability':
        return <PricingProfitabilityPanels {...panelProps} />;
      case '06_documents_automation':
        return <DocumentsAutomationPanels {...panelProps} />;
      case '07_referral_program':
        return <ReferralProgramPanels {...panelProps} />;
      case '08_ai_intelligence':
        return <AiIntelligencePanels {...panelProps} />;
      case '09_governance_security':
      case '10_system_administration':
        return <GovernanceAndSystemPanels {...panelProps} />;
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Settings"
        subtitle="Manage your business profile, pricing, finance, documents, and team."
        icon={<Settings className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            loading={loading}
            onClick={() => void loadSettings({ force: true })}
            icon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Reload
          </Button>
        }
      />

      <Tabs<'settings' | 'companies'>
        ariaLabel="Settings sections"
        value={settingsTab}
        onChange={setSettingsTab}
        tabs={[
          { id: 'settings', label: 'Settings' },
          { id: 'companies', label: 'Companies' },
        ]}
      />

      {settingsTab === 'companies' ? (
        <CompaniesSettingsPanel />
      ) : loading && !payload ? (
        <LoadingState label="Loading settings..." />
      ) : loadError && !payload ? (
        <ErrorState title="Failed to load settings" message={loadError} onRetry={() => void loadSettings({ force: true })} />
      ) : payload ? (
        <SettingsDirtyProvider value={dirtyContextValue}>
          {isCompactSettings ? (
            <div className={hasUnsavedChanges ? 'pb-20' : ''}>
              {!mobileShowDetail ? (
                <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
                  <div className="relative">
                    <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                    <input
                      type="text"
                      value={searchQuery}
                      onChange={e => setSearchQuery(e.target.value)}
                      placeholder="Search settings…"
                      aria-label="Search settings"
                      className="app-input min-h-10 pl-9 pr-8 text-sm"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="Clear search"
                        className="absolute top-3 right-2.5 text-slate-500 hover:text-slate-600 dark:hover:text-slate-200"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>

                  <nav aria-label="Settings menu" className="space-y-3">
                    {filteredCategories.map(cat => {
                      const CatIcon = CATEGORY_ICONS[cat.id];
                      const shortTitle = SHORT_CATEGORY_LABELS[cat.id];
                      return (
                        <div key={cat.id} className="space-y-1">
                          <div className="flex items-center gap-2 px-2 pt-1 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                            <CatIcon className="h-3.5 w-3.5 opacity-75" aria-hidden="true" />
                            <span>{shortTitle}</span>
                          </div>
                          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200/80 dark:divide-white/[0.06] dark:border-white/[0.08]">
                            {cat.destinations.map(dest => (
                              <button
                                key={dest.id}
                                type="button"
                                onClick={() => void selectDestination(dest.id)}
                                className="flex w-full min-h-11 items-center justify-between gap-2 px-3 py-2.5 text-left text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 active:bg-slate-100 dark:text-slate-100 dark:hover:bg-white/[0.04]"
                              >
                                <span className="truncate">{dest.title}</span>
                                <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" aria-hidden="true" />
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                    {filteredCategories.length === 0 && (
                      <p className="px-2 py-6 text-center text-sm text-slate-500 dark:text-slate-400">
                        No settings match “{searchQuery}”.
                      </p>
                    )}
                  </nav>
                </div>
              ) : (
                <main className="min-w-0 space-y-4">
                  <button
                    type="button"
                    onClick={() => void handleBackToList()}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg px-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    <span>Settings</span>
                  </button>

                  <div className="rounded-xl border border-slate-200 bg-white px-4 py-3.5 dark:border-white/10 dark:bg-slate-900">
                    <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                      {SHORT_CATEGORY_LABELS[activeCategory.id]}
                    </div>
                    <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                      {activeDestination.title}
                    </h2>
                    <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                      {activeDestination.summary}
                    </p>
                  </div>

                  <Suspense fallback={<LoadingState label="Loading settings panel..." />}>
                    {renderPanel(payload)}
                  </Suspense>
                </main>
              )}
            </div>
          ) : (
            <div className={`grid grid-cols-[260px_minmax(0,1fr)] gap-5 ${hasUnsavedChanges ? 'pb-20' : ''}`}>
              {/* Single searchable settings menu with short category names */}
              <aside className="sticky top-4 max-h-[calc(100vh-8rem)] space-y-3 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
                <div className="relative">
                  <Search className="pointer-events-none absolute top-3 left-3 h-4 w-4 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    placeholder="Search settings…"
                    aria-label="Search settings"
                    className="app-input min-h-10 pl-9 pr-8 text-sm"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear search"
                      className="absolute top-3 right-2.5 text-slate-500 hover:text-slate-600 dark:hover:text-slate-200"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <nav aria-label="Settings menu" className="space-y-1">
                  {filteredCategories.map(cat => {
                    const CatIcon = CATEGORY_ICONS[cat.id];
                    const shortTitle = SHORT_CATEGORY_LABELS[cat.id];
                    const isExpanded =
                      searchQuery.trim().length > 0 ||
                      expandedCategories.has(cat.id);
                    const hasActiveChild = cat.destinations.some(d => d.id === activeDestId);

                    return (
                      <div key={cat.id}>
                        <button
                          type="button"
                          onClick={() => toggleCategory(cat.id)}
                          aria-expanded={isExpanded}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-sm font-medium transition-colors ${
                            hasActiveChild
                              ? 'text-brand-700 dark:text-brand-300'
                              : 'text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/[0.04]'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <CatIcon className="h-4 w-4 shrink-0 opacity-75" />
                            <span className="truncate">{shortTitle}</span>
                          </span>
                          {isExpanded ? (
                            <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                          ) : (
                            <ChevronRight className="h-4 w-4 shrink-0 opacity-50" />
                          )}
                        </button>

                        {isExpanded && (
                          <div className="mt-0.5 space-y-0.5 pl-6 pb-1">
                            {cat.destinations.map(dest => {
                              const active = dest.id === activeDestId;
                              return (
                                <button
                                  key={dest.id}
                                  type="button"
                                  onClick={() => void selectDestination(dest.id)}
                                  aria-current={active ? 'page' : undefined}
                                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors ${
                                    active
                                      ? 'bg-brand-600 font-medium text-white dark:bg-brand-500'
                                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/[0.05]'
                                  }`}
                                >
                                  <span className="truncate">{dest.title}</span>
                                  {active && hasUnsavedChanges && (
                                    <span
                                      title="Unsaved changes"
                                      aria-label="Unsaved changes"
                                      className="h-2 w-2 shrink-0 rounded-full bg-amber-300"
                                    />
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {filteredCategories.length === 0 && (
                    <p className="px-2 py-4 text-center text-sm text-slate-500 dark:text-slate-400">
                      No settings match “{searchQuery}”.
                    </p>
                  )}
                </nav>
              </aside>

              {/* Right Detail Workspace */}
              <main className="min-w-0 space-y-4">
                <div className="rounded-xl border border-slate-200 bg-white px-5 py-4 dark:border-white/10 dark:bg-slate-900">
                  <div className="text-xs font-medium text-slate-500 dark:text-slate-400">
                    {SHORT_CATEGORY_LABELS[activeCategory.id]}
                  </div>
                  <h2 className="mt-0.5 text-lg font-semibold tracking-tight text-slate-900 dark:text-white">
                    {activeDestination.title}
                  </h2>
                  <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
                    {activeDestination.summary}
                  </p>
                </div>

                <Suspense fallback={<LoadingState label="Loading settings panel..." />}>
                  {renderPanel(payload)}
                </Suspense>
              </main>
            </div>
          )}

          {/* Sticky Save Bar shown whenever there are unsaved changes */}
          {hasUnsavedChanges && canEdit && (
            <div
              role="region"
              aria-label="Unsaved changes bar"
              className="fixed bottom-4 left-4 right-4 z-40 mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-[#0d3b33] px-5 py-3 text-white shadow-2xl dark:border-amber-500/40"
            >
              <span className="text-sm font-medium">
                You have unsaved changes.
              </span>
              <div className="flex items-center gap-2">
                {activeSaveController && (
                  <button
                    type="button"
                    disabled={activeSaveController.saving}
                    onClick={() => activeSaveController.onReset()}
                    className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-white/25 px-3 text-sm font-medium text-white transition-colors hover:bg-white/10 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Discard
                  </button>
                )}
                <button
                  type="button"
                  disabled={!activeSaveController || activeSaveController.saving}
                  onClick={() => activeSaveController?.onSave()}
                  className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-amber-400 px-4 text-sm font-semibold text-slate-950 transition-colors hover:bg-amber-300 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {activeSaveController?.saving ? 'Saving…' : 'Save changes'}
                </button>
              </div>
            </div>
          )}
        </SettingsDirtyProvider>
      ) : null}
    </PageShell>
  );
};