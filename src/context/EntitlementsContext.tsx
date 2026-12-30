import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  tenantSubscriptionsApi,
  type TenantCurrentSubscriptionResponse,
  type TenantHistoricalEntitlement,
  type TenantPeriodCloseCapabilities,
} from '../services/tenantSubscriptionsApi';

const DEFAULT_PERIOD_CLOSE_CAPABILITIES: TenantPeriodCloseCapabilities = {
  canYearEndLock: true,
  canMonthlyPeriodCreate: true,
  canMonthlySoftClose: true,
  canMonthlyHardClose: true,
  canControlledReopen: true,
  canUseAdvancedChecklist: true,
  canConfigureChecklistPolicy: true,
  canUseReopenApprovalWorkflow: true,
};

const EMPTY_PERIOD_CLOSE_CAPABILITIES: TenantPeriodCloseCapabilities = {
  canYearEndLock: false,
  canMonthlyPeriodCreate: false,
  canMonthlySoftClose: false,
  canMonthlyHardClose: false,
  canControlledReopen: false,
  canUseAdvancedChecklist: false,
  canConfigureChecklistPolicy: false,
  canUseReopenApprovalWorkflow: false,
};

export interface EntitlementsContextValue {
  /** True when wrapped in <EntitlementsProvider>; false in standalone unit tests. */
  managed: boolean;
  /** True once the initial entitlement fetch for the active company has settled (or when unmanaged). */
  loaded: boolean;
  /** Active company id associated with the current entitlement snapshot. */
  companyId: number | null;
  /** Full response from GET /api/subscriptions/current (null while loading, on error, or unmanaged). */
  subscription: TenantCurrentSubscriptionResponse | null;
  /** Non-null if fetching entitlements failed (fails closed). */
  error: string | null;
  /** Resolved accounting period-close workflow capabilities from the backend. */
  periodCloseCapabilities: TenantPeriodCloseCapabilities;
  /** Historical entitlements retained in scoped read-only mode after downgrade. */
  historicalEntitlements: TenantHistoricalEntitlement[];
  /** True if the active plan/subscription includes the given entitlement key. */
  hasEntitlement: (key: string) => boolean;
  /** True if the active plan/subscription includes at least one of the given entitlement keys. */
  hasAnyEntitlement: (keys: readonly string[]) => boolean;
  /** Returns historical downgrade metadata when a feature is read-only after downgrade. */
  getHistoricalEntitlement: (key: string) => TenantHistoricalEntitlement | null;
  /** True when the given feature is not active but retained read-only after downgrade. */
  isHistoricalReadOnly: (key: string) => boolean;
  /** Forces a fresh fetch of GET /api/subscriptions/current. */
  refreshEntitlements: () => Promise<void>;
}

const DEFAULT_UNMANAGED_CONTEXT: EntitlementsContextValue = {
  managed: false,
  loaded: true,
  companyId: null,
  subscription: null,
  error: null,
  periodCloseCapabilities: DEFAULT_PERIOD_CLOSE_CAPABILITIES,
  historicalEntitlements: [],
  hasEntitlement: () => true,
  hasAnyEntitlement: () => true,
  getHistoricalEntitlement: () => null,
  isHistoricalReadOnly: () => false,
  refreshEntitlements: async () => {},
};

const EntitlementsContext = createContext<EntitlementsContextValue>(DEFAULT_UNMANAGED_CONTEXT);

interface EntitlementsProviderProps {
  companyId: number | null;
  children: ReactNode;
  /** Optional pre-fetched snapshot (useful for deterministic tests). */
  initialSubscription?: TenantCurrentSubscriptionResponse | null;
}

export const EntitlementsProvider: React.FC<EntitlementsProviderProps> = ({
  companyId,
  children,
  initialSubscription,
}) => {
  const hasInitial = initialSubscription !== undefined;
  const [loaded, setLoaded] = useState<boolean>(hasInitial || !companyId);
  const [loadedCompanyId, setLoadedCompanyId] = useState<number | null>(
    hasInitial ? companyId : null
  );
  const [subscription, setSubscription] = useState<TenantCurrentSubscriptionResponse | null>(
    hasInitial ? initialSubscription : null
  );
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async (targetCompanyId: number | null) => {
    const seq = ++seqRef.current;
    if (!targetCompanyId) {
      setSubscription(null);
      setLoadedCompanyId(null);
      setError(null);
      setLoaded(true);
      return;
    }
    setLoaded(false);
    setError(null);
    try {
      const res = await tenantSubscriptionsApi.getCurrentSubscription();
      if (seqRef.current !== seq) return;
      setSubscription(res);
      setLoadedCompanyId(targetCompanyId);
      setError(null);
    } catch (err) {
      if (seqRef.current !== seq) return;
      setSubscription(null);
      setLoadedCompanyId(targetCompanyId);
      setError(err instanceof Error ? err.message : 'Unable to load subscription entitlements.');
    } finally {
      if (seqRef.current === seq) {
        setLoaded(true);
      }
    }
  }, []);

  useEffect(() => {
    if (hasInitial && loadedCompanyId === companyId) return;
    void load(companyId);
  }, [companyId, hasInitial, load, loadedCompanyId]);

  const featureSet = useMemo(() => {
    if (!subscription || !Array.isArray(subscription.features)) {
      return new Set<string>();
    }
    return new Set(subscription.features);
  }, [subscription]);

  const isTestDemo = Boolean(subscription?.isTestDemo);
  const isCurrentCompanyLoaded = loaded && (companyId === null || loadedCompanyId === companyId);

  const hasEntitlement = useCallback(
    (key: string) => {
      if (!isCurrentCompanyLoaded || !subscription) return false;
      if (isTestDemo) return true;
      return featureSet.has(key);
    },
    [featureSet, isCurrentCompanyLoaded, isTestDemo, subscription]
  );

  const hasAnyEntitlement = useCallback(
    (keys: readonly string[]) => {
      if (!isCurrentCompanyLoaded || !subscription) return false;
      if (isTestDemo) return true;
      return keys.some(key => featureSet.has(key));
    },
    [featureSet, isCurrentCompanyLoaded, isTestDemo, subscription]
  );

  const historicalEntitlements = useMemo<TenantHistoricalEntitlement[]>(() => {
    if (!isCurrentCompanyLoaded || !subscription || !Array.isArray(subscription.historicalEntitlements)) {
      return [];
    }
    return subscription.historicalEntitlements;
  }, [isCurrentCompanyLoaded, subscription]);

  const historicalMap = useMemo(() => {
    const map = new Map<string, TenantHistoricalEntitlement>();
    for (const item of historicalEntitlements) {
      map.set(item.feature, item);
    }
    return map;
  }, [historicalEntitlements]);

  const periodCloseCapabilities = useMemo<TenantPeriodCloseCapabilities>(() => {
    if (!isCurrentCompanyLoaded || !subscription) {
      return EMPTY_PERIOD_CLOSE_CAPABILITIES;
    }
    if (subscription.periodCloseCapabilities) {
      return subscription.periodCloseCapabilities;
    }
    if (isTestDemo) {
      return DEFAULT_PERIOD_CLOSE_CAPABILITIES;
    }
    const isWritable = Boolean(subscription.isWritable);
    const hasCore = featureSet.has('finance.core');
    const hasPeriodClose = featureSet.has('finance.period_close');
    const hasApprovals = featureSet.has('finance.journal_approvals');
    return {
      canYearEndLock: isWritable && hasCore,
      canMonthlyPeriodCreate: isWritable && hasPeriodClose,
      canMonthlySoftClose: isWritable && hasPeriodClose,
      canMonthlyHardClose: isWritable && hasPeriodClose,
      canControlledReopen: isWritable && hasPeriodClose,
      canUseAdvancedChecklist: hasApprovals,
      canConfigureChecklistPolicy: isWritable && hasApprovals,
      canUseReopenApprovalWorkflow: isWritable && hasApprovals,
    };
  }, [featureSet, isCurrentCompanyLoaded, isTestDemo, subscription]);

  const getHistoricalEntitlement = useCallback(
    (key: string) => {
      if (!isCurrentCompanyLoaded || !subscription || isTestDemo) return null;
      if (featureSet.has(key)) return null;
      return historicalMap.get(key) ?? null;
    },
    [featureSet, historicalMap, isCurrentCompanyLoaded, isTestDemo, subscription]
  );

  const isHistoricalReadOnly = useCallback(
    (key: string) => Boolean(getHistoricalEntitlement(key)),
    [getHistoricalEntitlement]
  );

  const refreshEntitlements = useCallback(async () => {
    await load(companyId);
  }, [companyId, load]);

  const value = useMemo<EntitlementsContextValue>(
    () => ({
      managed: true,
      loaded: isCurrentCompanyLoaded,
      companyId,
      subscription: isCurrentCompanyLoaded ? subscription : null,
      error: isCurrentCompanyLoaded ? error : null,
      periodCloseCapabilities,
      historicalEntitlements,
      hasEntitlement,
      hasAnyEntitlement,
      getHistoricalEntitlement,
      isHistoricalReadOnly,
      refreshEntitlements,
    }),
    [
      companyId,
      error,
      getHistoricalEntitlement,
      hasAnyEntitlement,
      hasEntitlement,
      historicalEntitlements,
      isCurrentCompanyLoaded,
      isHistoricalReadOnly,
      periodCloseCapabilities,
      refreshEntitlements,
      subscription,
    ]
  );

  return <EntitlementsContext.Provider value={value}>{children}</EntitlementsContext.Provider>;
};

export const useEntitlements = (): EntitlementsContextValue => useContext(EntitlementsContext);
