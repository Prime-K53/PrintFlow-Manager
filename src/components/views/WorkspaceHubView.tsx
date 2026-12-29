import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowUpRight, ChevronRight, Home, Lock } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { useAuth } from '../../context/AuthContext';
import {
  BUSINESS_HUB_BY_ID,
  getAuthorizedModulesForHub,
  resolveModuleBadge,
  type HubModuleDefinition,
  type ResolvedModuleBadge,
} from '../../config/navigationConfig';
import { useNavigationBadges } from '../../hooks/useNavigationBadges';
import { preloadViewModule } from '../../routing/lazyViews';
import { Button, EmptyState, PageHeader, PageShell } from '../common/ui';

export interface WorkspaceHubViewProps {
  hubId: string;
}

interface SummaryPart {
  label: string;
  tone: 'neutral' | 'warning' | 'success';
}

interface ModuleGroup {
  name: string;
  modules: HubModuleDefinition[];
}

export const WorkspaceHubView: React.FC<WorkspaceHubViewProps> = ({ hubId }) => {
  const { setCurrentView } = useAccounting();
  const { permissions } = useAuth();
  const badges = useNavigationBadges(hubId);
  const headingWrapRef = useRef<HTMLDivElement>(null);

  const hub = BUSINESS_HUB_BY_ID.get(hubId);
  const authorizedModules = useMemo(
    () => getAuthorizedModulesForHub(hubId, permissions),
    [hubId, permissions]
  );

  // Move focus cleanly to the hub heading when switching between hubs.
  useEffect(() => {
    headingWrapRef.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [hubId]);

  const moduleBadges = useMemo(() => {
    const map = new Map<string, ResolvedModuleBadge>();
    for (const mod of authorizedModules) {
      const resolved = resolveModuleBadge(mod, badges);
      if (resolved) {
        map.set(mod.id, resolved);
      }
    }
    return map;
  }, [authorizedModules, badges]);

  // Group modules by task order while preserving first-seen sequence.
  const moduleGroups = useMemo<ModuleGroup[]>(() => {
    const hasExplicitGroups = authorizedModules.some(mod => Boolean(mod.group));
    if (!hasExplicitGroups) {
      return [{ name: '', modules: authorizedModules }];
    }
    const groups: ModuleGroup[] = [];
    const byName = new Map<string, ModuleGroup>();
    for (const mod of authorizedModules) {
      const name = mod.group || 'More';
      let bucket = byName.get(name);
      if (!bucket) {
        bucket = { name, modules: [] };
        byName.set(name, bucket);
        groups.push(bucket);
      }
      bucket.modules.push(mod);
    }
    return groups;
  }, [authorizedModules]);

  // Restrained hub-level summary built strictly from real authorized counts (> 0).
  const summaryParts = useMemo<SummaryPart[]>(() => {
    const parts: SummaryPart[] = [];
    for (const mod of authorizedModules) {
      const badge = moduleBadges.get(mod.id);
      if (!badge || badge.count <= 0) continue;
      const suffixText = badge.suffix ? `${badge.count} ${badge.suffix}` : `${badge.count}`;
      parts.push({
        label: `${mod.label}: ${suffixText}`,
        tone: badge.isWarning ? 'warning' : badge.tone === 'success' ? 'success' : 'neutral',
      });
    }
    return parts;
  }, [authorizedModules, moduleBadges]);

  if (!hub) {
    return null;
  }

  const breadcrumb = (
    <nav aria-label="Breadcrumb" className="hub-breadcrumb">
      <button
        type="button"
        onClick={() => setCurrentView('dashboard')}
        className="hub-breadcrumb-link"
      >
        <Home className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Home</span>
      </button>
      <ChevronRight className="h-3.5 w-3.5 opacity-55" aria-hidden="true" />
      <span aria-current="page" className="hub-breadcrumb-current">
        {hub.title}
      </span>
    </nav>
  );

  if (authorizedModules.length === 0) {
    return (
      <PageShell className="text-left">
        <div ref={headingWrapRef}>
          {breadcrumb}
          <PageHeader title={hub.title} subtitle={hub.description} />
        </div>
        <div className="surface">
          <EmptyState
            icon={<Lock className="h-5 w-5" aria-hidden="true" />}
            title={`Access restricted for ${hub.title}`}
            description="Your current role does not have permission to open any modules in this hub. Contact an administrator if you need access."
            action={
              <Button variant="primary" size="sm" onClick={() => setCurrentView('dashboard')}>
                Back to Dashboard
              </Button>
            }
          />
        </div>
      </PageShell>
    );
  }

  const openModule = (mod: HubModuleDefinition, overrideQuery?: HubModuleDefinition['queryParams']) => {
    setCurrentView(mod.routeViewId, overrideQuery ?? mod.queryParams);
  };

  let runningIndex = 0;

  return (
    <PageShell className="text-left">
      <div ref={headingWrapRef} data-hub-id={hub.id}>
        {breadcrumb}
        <PageHeader title={hub.title} subtitle={hub.description} />
        {summaryParts.length > 0 && (
          <div className="hub-summary" aria-label="Hub activity summary">
            {summaryParts.map((part, idx) => (
              <React.Fragment key={part.label}>
                {idx > 0 && <span className="hub-summary-sep" aria-hidden="true">·</span>}
                <span
                  className={`hub-summary-item ${
                    part.tone === 'warning'
                      ? 'is-warning'
                      : part.tone === 'success'
                        ? 'is-success'
                        : ''
                  }`.trim()}
                >
                  {part.label}
                </span>
              </React.Fragment>
            ))}
          </div>
        )}
      </div>

      <section className="hub-launcher-stage" aria-label={`${hub.title} modules`}>
        {moduleGroups.map(group => (
          <div key={group.name || 'all'}>
            {group.name && moduleGroups.length > 1 && (
              <h2 className="hub-group-heading">{group.name}</h2>
            )}
            <div className="hub-tile-grid">
              {group.modules.map(mod => {
                const index = runningIndex++;
                const ModIcon = mod.icon;
                const badge = moduleBadges.get(mod.id);
                const badgeLabel = badge
                  ? badge.suffix
                    ? `${badge.count} ${badge.suffix}`
                    : badge.count > 99
                      ? '99+'
                      : String(badge.count)
                  : null;

                const tileAriaLabel = badge
                  ? `${mod.label} — ${mod.description} (${badge.count} ${badge.ariaSuffix})`
                  : `${mod.label} — ${mod.description}`;

                const badgeToneClass = badge
                  ? badge.isWarning
                    ? 'is-warning'
                    : badge.tone === 'success'
                      ? 'is-success'
                      : 'is-neutral'
                  : '';

                return (
                  <div
                    key={mod.id}
                    className="hub-tile-wrap"
                    style={{ animationDelay: `${Math.min(index, 8) * 25}ms` }}
                  >
                    <button
                      type="button"
                      data-hub-tile={mod.id}
                      aria-label={tileAriaLabel}
                      onMouseEnter={() => preloadViewModule(mod.routeViewId)}
                      onFocus={() => preloadViewModule(mod.routeViewId)}
                      onClick={() => openModule(mod)}
                      className="hub-tile"
                    >
                      <span className="hub-tile-icon-box" aria-hidden="true">
                        <ModIcon className="h-[18px] w-[18px]" strokeWidth={1.75} />
                      </span>
                      <span className="hub-tile-body">
                        <span className="hub-tile-title">{mod.label}</span>
                        <span className="hub-tile-desc">{mod.description}</span>
                      </span>
                    </button>

                    {badge && badgeLabel ? (
                      badge.routeQuery ? (
                        <button
                          type="button"
                          onClick={() => openModule(mod, badge.routeQuery)}
                          aria-label={`View ${badge.count} ${badge.ariaSuffix} in ${mod.label}`}
                          title={`Open ${mod.label} (${badgeLabel})`}
                          className={`hub-tile-badge hub-tile-badge-action ${badgeToneClass}`}
                        >
                          <span>{badgeLabel}</span>
                          <ArrowUpRight className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
                        </button>
                      ) : (
                        <span
                          aria-hidden="true"
                          className={`hub-tile-badge ${badgeToneClass}`}
                        >
                          {badgeLabel}
                        </span>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </section>
    </PageShell>
  );
};

export default WorkspaceHubView;
