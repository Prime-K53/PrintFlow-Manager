import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import {
  SUBSCRIPTION_NOTICE_EVENT,
  type SubscriptionNoticeDetail,
} from '../../services/http';
import { tenantSubscriptionsApi, type TenantCurrentSubscriptionResponse } from '../../services/tenantSubscriptionsApi';
import { useEntitlements } from '../../context/EntitlementsContext';
import { formatShortDate, getRemainingDays } from './tenantSubscriptionHelpers';

interface SubscriptionEnforcementBannerProps {
  companyId: number | null;
  currentView: string;
  onOpenBilling: () => void;
}

interface BannerState {
  tone: 'error' | 'warning' | 'info';
  title: string;
  message: string;
  dismissible: boolean;
}

/**
 * Displays non-blocking subscription enforcement messages across the workspace
 * and links directly to `subscription-billing` (which is always accessible to
 * expired tenants and non-admin Billing Administrators — no redirect loop).
 */
export const SubscriptionEnforcementBanner: React.FC<SubscriptionEnforcementBannerProps> = ({
  companyId,
  currentView,
  onOpenBilling,
}) => {
  const [statusBanner, setStatusBanner] = useState<BannerState | null>(null);
  const [eventNotice, setEventNotice] = useState<BannerState | null>(null);

  const {
    managed: entitlementsManaged,
    loaded: entitlementsLoaded,
    subscription: sharedSubscription,
  } = useEntitlements();

  // Derive banner state from a subscription summary.
  const applySubscriptionBanner = (res: TenantCurrentSubscriptionResponse | null) => {
    if (!res || res.isTestDemo) {
      setStatusBanner(null);
      return;
    }
    if (res.status === 'suspended') {
      setStatusBanner({
        tone: 'error',
        title: 'Subscription suspended (read-only mode)',
        message: res.subscription?.suspendedReason
          ? `${res.subscription.suspendedReason} Contact support to resolve.`
          : 'Operational writes are paused. Viewing and exports remain available.',
        dismissible: false,
      });
    } else if (res.status === 'read_only') {
      setStatusBanner({
        tone: 'error',
        title: 'Subscription expired (read-only mode)',
        message:
          'Viewing, reports, exports, and renewal billing remain available. Renew to restore write access.',
        dismissible: false,
      });
    } else if (res.status === 'cancelled') {
      setStatusBanner({
        tone: 'warning',
        title: 'Subscription cancelled (read-only mode)',
        message: 'Existing records remain readable. Subscribe again to restore write access.',
        dismissible: false,
      });
    } else if (res.status === 'missing') {
      setStatusBanner({
        tone: 'warning',
        title: 'No active subscription',
        message: 'Write operations are disabled until a subscription or trial is active.',
        dismissible: false,
      });
    } else if (res.status === 'pending_payment') {
      setStatusBanner({
        tone: 'info',
        title: 'Pending payment verification',
        message: 'Paid access activates after independent payment verification.',
        dismissible: false,
      });
    } else if (res.status === 'grace') {
      setStatusBanner({
        tone: 'warning',
        title: 'Subscription grace period active',
        message: `Renew before ${formatShortDate(res.graceEndsAt)} to avoid read-only mode.`,
        dismissible: false,
      });
    } else if (res.status === 'trial') {
      const days = getRemainingDays(res.trialEndsAt);
      if (days !== null && days <= 3) {
        setStatusBanner({
          tone: 'warning',
          title:
            days === 0
              ? 'Free trial ends today'
              : `Free trial ends in ${days} day${days === 1 ? '' : 's'}`,
          message: `Choose a plan before ${formatShortDate(res.trialEndsAt)} to maintain write access.`,
          dismissible: true,
        });
      } else {
        setStatusBanner(null);
      }
    } else {
      setStatusBanner(null);
    }
  };

  // Reuse shared EntitlementsContext when mounted in AuthenticatedShell; fall back
  // to a direct check when rendered standalone (e.g. unit tests).
  useEffect(() => {
    if (!companyId) {
      setStatusBanner(null);
      return;
    }
    if (entitlementsManaged) {
      if (entitlementsLoaded) {
        applySubscriptionBanner(sharedSubscription);
      }
      return;
    }
    let cancelled = false;
    tenantSubscriptionsApi
      .getCurrentSubscription()
      .then(res => {
        if (!cancelled) applySubscriptionBanner(res);
      })
      .catch(() => {
        /* non-fatal banner check; dedicated billing page surfaces full errors */
      });

    return () => {
      cancelled = true;
    };
  }, [companyId, entitlementsManaged, entitlementsLoaded, sharedSubscription]);

  // Listen for live 403 subscription / entitlement / limit notices from the server.
  useEffect(() => {
    const onNotice = (ev: Event) => {
      const detail = (ev as CustomEvent<SubscriptionNoticeDetail>).detail;
      if (!detail?.code) return;
      if (detail.code === 'ENTITLEMENT_REQUIRED') {
        setEventNotice({
          tone: 'warning',
          title: 'Feature not included in your current plan',
          message: detail.message,
          dismissible: true,
        });
      } else if (detail.code === 'SUBSCRIPTION_READ_ONLY') {
        setEventNotice({
          tone: 'error',
          title: 'Write access paused (read-only mode)',
          message: detail.message,
          dismissible: true,
        });
      } else {
        setEventNotice({
          tone: 'warning',
          title: 'Plan resource limit reached',
          message: detail.message,
          dismissible: true,
        });
      }
    };
    window.addEventListener(SUBSCRIPTION_NOTICE_EVENT, onNotice);
    return () => window.removeEventListener(SUBSCRIPTION_NOTICE_EVENT, onNotice);
  }, []);

  if (currentView === 'subscription-billing') return null;
  const active = eventNotice ?? statusBanner;
  if (!active) return null;

  const toneClass =
    active.tone === 'error'
      ? 'border-rose-300 bg-rose-50 text-rose-950 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-100'
      : active.tone === 'warning'
        ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100'
        : 'border-brand-200 bg-brand-50 text-brand-950 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-100';

  return (
    <div
      role={active.tone === 'error' ? 'alert' : 'status'}
      className={`no-print mx-3 mt-3 flex flex-wrap items-center justify-between gap-2.5 rounded-xl border px-3.5 py-2 text-xs sm:mx-4 ${toneClass}`}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 leading-snug">
          <strong>{active.title}.</strong> {active.message}
        </span>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setEventNotice(null);
            onOpenBilling();
          }}
          className="whitespace-nowrap rounded-md border border-current/25 bg-white/70 px-2.5 py-1 text-2xs font-semibold hover:bg-white dark:bg-white/10 dark:hover:bg-white/20"
        >
          Subscription &amp; Billing
        </button>
        {active.dismissible && (
          <button
            type="button"
            aria-label="Dismiss subscription notice"
            onClick={() => (eventNotice ? setEventNotice(null) : setStatusBanner(null))}
            className="inline-flex h-6 w-6 items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
};
