import React, { useEffect, useState } from 'react';
import { Gauge, Sparkles, Target, TrendingUp, Users } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import { BiDashboard } from '../bi/BiDashboard';
import { KpiScorecardView, SalesTrendsView } from '../bi/SalesTrendsView';
import { CustomerIntelligenceDashboard } from './CustomerIntelligenceDashboard';
import { ForecastTab } from './ai/PrimeIntelligenceTabs';
import { PageHeader, PageShell, Tabs } from '../common/ui';
import {
  OPEN_VIEW_TAB_EVENT,
  consumePendingViewTabTarget,
  type ViewTabTarget,
} from '../../services/recordNavigation';
import { parseWorkspaceLocation } from '../../routing/workspaceRoutes';

export type InsightsTab = 'bi' | 'trends' | 'customers' | 'scorecard' | 'forecast';

const VALID_TABS: InsightsTab[] = ['bi', 'trends', 'customers', 'scorecard', 'forecast'];

interface InsightsViewProps {
  initialTab?: InsightsTab;
}

/**
 * Consolidated Insights workspace combining Forecasting & BI, Sales Trends,
 * Customer Insights, KPI Scorecard, and AI Forecast under one screen.
 */
export const InsightsView: React.FC<InsightsViewProps> = ({ initialTab = 'bi' }) => {
  const { triggerShortcutNotice } = useAccounting();
  const { hasPermission } = useAuth();
  const canReadBi = hasPermission('bi:read');
  const canReadAi = hasPermission('ai:read') || hasPermission('bi:read');

  const [activeTab, setActiveTab] = useState<InsightsTab>(() => {
    const pending = consumePendingViewTabTarget('insights');
    const urlQuery = typeof window !== 'undefined' ? parseWorkspaceLocation(window.location)?.query : undefined;
    const reqTab = pending?.tab ?? urlQuery?.tab;
    if (reqTab && VALID_TABS.includes(reqTab as InsightsTab)) {
      return reqTab as InsightsTab;
    }
    return initialTab;
  });

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    const onTab = (e: Event) => {
      const detail = (e as CustomEvent<ViewTabTarget>).detail;
      if (!detail || detail.view !== 'insights') return;
      if (detail.tab && VALID_TABS.includes(detail.tab as InsightsTab)) {
        setActiveTab(detail.tab as InsightsTab);
      }
    };
    window.addEventListener(OPEN_VIEW_TAB_EVENT, onTab);
    return () => window.removeEventListener(OPEN_VIEW_TAB_EVENT, onTab);
  }, []);

  const tabs = [
    ...(canReadBi
      ? [
          { id: 'bi' as InsightsTab, label: 'Forecasting & BI', icon: <Gauge className="h-3.5 w-3.5" /> },
          { id: 'trends' as InsightsTab, label: 'Sales Trends', icon: <TrendingUp className="h-3.5 w-3.5" /> },
          { id: 'customers' as InsightsTab, label: 'Customer Insights', icon: <Users className="h-3.5 w-3.5" /> },
          { id: 'scorecard' as InsightsTab, label: 'Scorecard', icon: <Target className="h-3.5 w-3.5" /> },
        ]
      : []),
    ...(canReadAi
      ? [{ id: 'forecast' as InsightsTab, label: 'AI Forecast', icon: <Sparkles className="h-3.5 w-3.5" /> }]
      : []),
  ];

  const effectiveTab = tabs.some(t => t.id === activeTab) ? activeTab : tabs[0]?.id ?? 'bi';

  return (
    <PageShell>
      <PageHeader
        title="Insights"
        subtitle="Business intelligence, sales trends, customer analytics, KPI scorecard, and statistical AI forecasts."
        icon={<Gauge className="h-5 w-5" />}
      />

      {tabs.length > 0 ? (
        <>
          <div className="mb-4">
            <Tabs<InsightsTab>
              ariaLabel="Insights sections"
              value={effectiveTab}
              onChange={setActiveTab}
              tabs={tabs}
            />
          </div>

          {effectiveTab === 'bi' && <BiDashboard embedded />}
          {effectiveTab === 'trends' && <SalesTrendsView embedded />}
          {effectiveTab === 'customers' && <CustomerIntelligenceDashboard embedded />}
          {effectiveTab === 'scorecard' && <KpiScorecardView embedded />}
          {effectiveTab === 'forecast' && <ForecastTab onNotice={triggerShortcutNotice} />}
        </>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-6 text-xs text-slate-600 dark:border-white/10 dark:bg-slate-900 dark:text-slate-300">
          You need analytics permission (`bi:read`) to view Insights.
        </div>
      )}
    </PageShell>
  );
};

export default InsightsView;
