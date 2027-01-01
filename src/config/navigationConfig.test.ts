import { describe, expect, it } from 'vitest';
import { VIEW_REQUIRED_PERMISSION } from './viewPermissions';
import {
  ALL_HUB_MODULES,
  BUSINESS_HUBS,
  GLOBAL_WORKSPACE_ITEMS,
  TOP_BAR_ITEMS,
  getAuthorizedGlobalItems,
  getAuthorizedHubs,
  getAuthorizedModulesForHub,
  getHubActionableBadgeCount,
  isHubViewId,
  resolveHubForView,
  resolveModuleBadge,
  searchNavigation,
} from './navigationConfig';

describe('navigationConfig', () => {
  it('defines the 2 global workspace destinations, top-bar assistant, and 12 business hubs', () => {
    expect(GLOBAL_WORKSPACE_ITEMS.map(g => g.label)).toEqual([
      'Dashboard',
      'All Documents',
    ]);

    expect(BUSINESS_HUBS.map(h => h.title)).toEqual([
      'Sales',
      'Customers',
      'Procurement',
      'Inventory',
      'Production',
      'Fulfilment',
      'Finance',
      'Workforce',
      'Marketing',
      'Communications',
      'Analytics',
      'Administration',
    ]);
  });

  it('covers every existing view in VIEW_REQUIRED_PERMISSION without silent omissions', () => {
    const mappedRoutes = new Set<string>([
      ...GLOBAL_WORKSPACE_ITEMS.map(g => g.routeViewId),
      ...TOP_BAR_ITEMS.map(t => t.routeViewId),
      ...ALL_HUB_MODULES.map(m => m.routeViewId),
      ...ALL_HUB_MODULES.flatMap(m => m.routeAliases ?? []),
    ]);

    for (const viewId of Object.keys(VIEW_REQUIRED_PERMISSION)) {
      expect(mappedRoutes.has(viewId)).toBe(true);
    }
  });

  it('has unique module IDs and valid hub references', () => {
    const ids = ALL_HUB_MODULES.map(m => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const mod of ALL_HUB_MODULES) {
      expect(isHubViewId(mod.hubId)).toBe(true);
    }
  });

  it('resolves parent hub for direct hubs, standard modules, aliases, and tab-scoped modules', () => {
    expect(resolveHubForView('hub-customers-sales')?.hub.id).toBe('hub-customers-sales');
    expect(resolveHubForView('invoices')?.hub.id).toBe('hub-customers-sales');
    expect(resolveHubForView('estimates')?.hub.id).toBe('hub-customers-sales');
    expect(resolveHubForView('lots')?.hub.id).toBe('hub-inventory-materials');
    expect(resolveHubForView('marketing-messages')?.hub.id).toBe('hub-operations');
    // Legacy Smart Operations host view resolves into Operations Hub via alias
    expect(resolveHubForView('smart-operations')?.hub.id).toBe('hub-operations');
    expect(resolveHubForView('health')?.hub.id).toBe('hub-administration');

    // Standalone purchasing modules resolve to Purchasing & Suppliers hub
    const poMatch = resolveHubForView('purchase-orders');
    expect(poMatch?.hub.id).toBe('hub-purchasing-suppliers');
    expect(poMatch?.module?.id).toBe('purchase-orders');

    for (const viewId of [
      'auto-replenish',
      'requisitions',
      'goods-receipts',
      'bill-payments',
      'vendor-credits',
    ]) {
      const match = resolveHubForView(viewId);
      expect(match?.hub.id).toBe('hub-purchasing-suppliers');
      expect(match?.module?.id).toBe(viewId);
    }

    // Standalone Expenses module routes directly to the Expenses view
    const directExpMatch = resolveHubForView('expenses');
    expect(directExpMatch?.hub.id).toBe('hub-purchasing-suppliers');
    expect(directExpMatch?.module?.id).toBe('expenses');

    // Tab-scoped legacy bookmark routes to Procurement → Expense Claims
    const expMatch = resolveHubForView('finance-controls', { tab: 'expenses' });
    expect(expMatch?.hub.id).toBe('hub-purchasing-suppliers');
    expect(expMatch?.module?.id).toBe('expense-claims');

    const directClaimMatch = resolveHubForView('expense-claims');
    expect(directClaimMatch?.hub.id).toBe('hub-purchasing-suppliers');
    expect(directClaimMatch?.module?.id).toBe('expense-claims');

    const fcMatch = resolveHubForView('finance-controls', { tab: 'approvals' });
    expect(fcMatch?.hub.id).toBe('hub-finance-accounting');
    expect(fcMatch?.module?.id).toBe('finance-controls');

    // Payments, Customer Advances, Till, Pricing, Contracts, and SIG & Recovery belong to Sales
    for (const viewId of [
      'payments',
      'reminders-log',
      'customer-advances',
      'cashier-shift',
      'segments-pricing',
      'price-cards',
      'promotions',
      'contracts',
      'customer-contracts',
      'sig-recovery',
    ]) {
      const match = resolveHubForView(viewId);
      expect(match?.hub.id).toBe('hub-customers-sales');
      expect(match?.module?.id).toBe(viewId);
    }

    // Suppliers live under Procurement; Tax Codes under Finance; Transcription under Production
    expect(resolveHubForView('vendors')?.hub.id).toBe('hub-purchasing-suppliers');
    expect(resolveHubForView('tax-codes')?.hub.id).toBe('hub-finance-accounting');
    expect(resolveHubForView('transcription-redesign')?.hub.id).toBe('hub-production-printing');

    // Delivery Notes & Delivery & Fleet live together under Fulfilment
    expect(resolveHubForView('delivery-notes')?.hub.id).toBe('hub-fulfilment');
    expect(resolveHubForView('delivery-fleet')?.hub.id).toBe('hub-fulfilment');

    // Customers hub owns Customers, Statements, and Online Portal
    expect(resolveHubForView('hub-customers')?.hub.id).toBe('hub-customers');
    for (const viewId of ['customers', 'customer-statement', 'growth-portal']) {
      const match = resolveHubForView(viewId);
      expect(match?.hub.id).toBe('hub-customers');
      expect(match?.module?.id).toBe(viewId);
    }

    // Marketing & Referrals live under the Marketing hub (id retained as hub-operations)
    const marketingMatch = resolveHubForView('marketing-messages');
    expect(marketingMatch?.hub.id).toBe('hub-operations');
    expect(marketingMatch?.hub.title).toBe('Marketing');
    expect(marketingMatch?.module?.id).toBe('marketing-messages');
    expect(resolveHubForView('referrals')?.hub.id).toBe('hub-operations');

    // Assistant lives in the top bar, not inside Administration
    expect(TOP_BAR_ITEMS.map(item => item.routeViewId)).toContain('ai-agent');
    expect(resolveHubForView('ai-agent')).toBeNull();
  });

  it('filters global items, hubs, modules, and search results by user permissions', () => {
    const limitedPerms = ['invoices:read', 'customers:read'];

    // Globals with null permission remain accessible
    expect(getAuthorizedGlobalItems(limitedPerms).length).toBe(2);

    // Sales hub groups Orders, Billing & Payments, Contracts, Pricing, and Recovery
    expect(getAuthorizedModulesForHub('hub-customers-sales', []).map(m => m.id)).toEqual([
      'quotes',
      'sales-orders',
      'invoices',
      'payments',
      'customer-advances',
      'credit-memos',
      'sales-exchanges',
      'recurring',
      'reminders-log',
      'cashier-shift',
      'contracts',
      'customer-contracts',
      'segments-pricing',
      'price-cards',
      'promotions',
      'sig-recovery',
    ]);

    // Only Sales, Customers, and Administration (subscription-billing has null permission) are authorized
    const hubs = getAuthorizedHubs(limitedPerms);
    expect(hubs.map(h => h.id)).toEqual([
      'hub-customers-sales',
      'hub-customers',
      'hub-administration',
    ]);
    expect(hubs[0].modules.map(m => m.id)).toEqual([
      'quotes',
      'invoices',
      'payments',
      'credit-memos',
      'sales-exchanges',
      'recurring',
      'reminders-log',
    ]);
    expect(hubs[1].modules.map(m => m.id)).toEqual([
      'customers',
      'customer-statement',
      'growth-portal',
    ]);

    expect(getAuthorizedModulesForHub('hub-administration', limitedPerms).map(m => m.id)).toEqual([
      'subscription-billing',
    ]);

    // Unauthorized modules do not show up in search
    expect(searchNavigation('payroll', limitedPerms)).toEqual([]);
    const invoiceMatches = searchNavigation('receivable', limitedPerms);
    expect(invoiceMatches[0]).toMatchObject({
      kind: 'module',
      id: 'invoices',
      parentHubTitle: 'Sales',
    });
  });

  it('resolves primary and fallback badges and consolidates hub alert counts', () => {
    const invoicesMod = ALL_HUB_MODULES.find(m => m.id === 'invoices')!;
    expect(resolveModuleBadge(invoicesMod, { overdueInvoices: 2, openInvoices: 5 })).toMatchObject({
      count: 2,
      suffix: 'overdue',
      isWarning: true,
    });
    expect(resolveModuleBadge(invoicesMod, { overdueInvoices: 0, openInvoices: 5 })).toMatchObject({
      count: 5,
      suffix: 'open',
      isWarning: false,
    });
    expect(resolveModuleBadge(invoicesMod, { overdueInvoices: 0, openInvoices: 0 })).toBeNull();

    const summary = getHubActionableBadgeCount(
      'hub-purchasing-suppliers',
      ['bills:read', 'vendors:read'],
      { openBills: 4 }
    );
    expect(summary).toEqual({ count: 4, tone: 'warning' });
  });
});
