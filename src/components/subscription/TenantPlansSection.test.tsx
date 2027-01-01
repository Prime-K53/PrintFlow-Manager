import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { TenantPlansSection } from './TenantPlansSection';
import type {
  TenantCurrentSubscriptionResponse,
  TenantPublicPlan,
} from '../../services/tenantSubscriptionsApi';

const THREE_TIER_PLANS: TenantPublicPlan[] = [
  {
    id: 1,
    name: 'Silver',
    slug: 'silver',
    displayName: 'Silver — Essential',
    description: 'Core accounting, invoicing, and daily print-shop workflows.',
    currency: 'MWK',
    monthlyPrice: '0.00',
    annualPrice: '0.00',
    maxUsers: 5,
    isQuoteOnly: false,
    isPublic: true,
    isActive: true,
    sortOrder: 1,
    allowances: {
      maxUsers: 5,
      maxWarehouses: 1,
      maxPresses: 1,
      maxOpenPosShifts: 1,
      maxVehicles: 0,
      maxStorageBytes: 512 * 1024 * 1024,
      monthlyPrimeAiTokens: 0,
    },
    features: { core_accounting: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 2,
    name: 'Gold',
    slug: 'gold',
    displayName: 'Gold — Professional',
    description: 'Production scheduling, multi-warehouse inventory, and team controls.',
    currency: 'MWK',
    monthlyPrice: '150000.00',
    annualPrice: '1500000.00',
    maxUsers: 20,
    isQuoteOnly: false,
    isPublic: true,
    isActive: true,
    sortOrder: 2,
    allowances: {
      maxUsers: 20,
      maxWarehouses: 3,
      maxPresses: 4,
      maxOpenPosShifts: 4,
      maxVehicles: 5,
      maxStorageBytes: 5 * 1024 * 1024 * 1024,
      monthlyPrimeAiTokens: 250000,
    },
    features: { core_accounting: true, inventory_management: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 3,
    name: 'Diamond',
    slug: 'diamond',
    displayName: 'Diamond — Enterprise',
    description: 'Full suite with custom SLAs, enterprise controls, and tailored quotas.',
    currency: 'MWK',
    monthlyPrice: '0.00',
    annualPrice: '0.00',
    maxUsers: 0,
    isQuoteOnly: true,
    isPublic: true,
    isActive: true,
    sortOrder: 3,
    allowances: {
      maxUsers: null,
      maxWarehouses: null,
      maxPresses: null,
      maxOpenPosShifts: null,
      maxVehicles: null,
      maxStorageBytes: null,
      monthlyPrimeAiTokens: null,
    },
    features: { core_accounting: true, inventory_management: true, diamond_suite: true },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function makeCurrent(
  overrides: Partial<TenantCurrentSubscriptionResponse> = {}
): TenantCurrentSubscriptionResponse {
  return {
    classification: 'production',
    isTestDemo: false,
    status: 'trial',
    isWritable: true,
    isReadOnly: false,
    planSlug: 'gold',
    planDisplayName: 'Gold — Professional',
    trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    currentPeriodEnd: null,
    graceEndsAt: null,
    allowances: THREE_TIER_PLANS[1].allowances,
    features: ['core_accounting', 'inventory_management'],
    activeAddons: [],
    subscription: {
      id: 1,
      companyId: 10,
      planId: 2,
      planSlug: 'gold',
      planDisplayName: 'Gold — Professional',
      ownerUserId: 1,
      status: 'trial',
      billingCycle: 'monthly',
      trialStartedAt: new Date().toISOString(),
      trialEndsAt: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
      trialPreviewPlanId: 2,
      trialPreviewPlanSlug: 'gold',
      currentPeriodStart: null,
      currentPeriodEnd: null,
      graceEndsAt: null,
      cancelAtPeriodEnd: false,
      cancelledAt: null,
      pendingPlanId: null,
      pendingBillingCycle: null,
      pendingChangeEffectiveAt: null,
      extraSeats: 0,
      customAllowances: {},
      suspendedAt: null,
      suspendedReason: null,
      adminOverrideActive: false,
      adminOverrideReason: null,
      adminOverrideExpiresAt: null,
      lastActivationSource: 'trial',
      startedAt: new Date().toISOString(),
      endsAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    authority: {
      isOwner: true,
      isBillingAdmin: false,
      isPlatformAdmin: false,
      canManageBilling: true,
      canCancelOrDelegate: true,
    },
    usage: {
      activeSeats: 2,
      presses: 1,
      openPosShifts: 0,
      vehicles: 1,
      warehouses: 1,
      storageBytes: 1024,
      primeAiPeriod: '2027-01',
      primeAiUsedTokens: 0,
      primeAiReservedTokens: 0,
      primeAiTotalTokens: 0,
    },
    ...overrides,
  };
}

describe('TenantPlansSection upgraded UI', () => {
  it('renders Silver, Gold, and Diamond cards with tier labels, structured limits, no monospace clutter, and proper pricing states', () => {
    const onRequestCustomQuote = vi.fn();
    const { container } = render(
      <TenantPlansSection
        current={makeCurrent()}
        plans={THREE_TIER_PLANS}
        onMutated={vi.fn()}
        onRequestCustomQuote={onRequestCustomQuote}
      />
    );

    // Zero monospace fonts on pricing cards
    const cards = container.querySelectorAll('article');
    expect(cards).toHaveLength(3);
    for (const card of cards) {
      expect(card.querySelector('.font-mono')).toBeNull();
    }

    // Silver: unconfigured pricing, never shown as free, unavailable tokens shown clearly
    const silverCard = screen.getByRole('article', { name: 'Silver — Essential plan' });
    expect(within(silverCard).getByText('Silver')).toBeInTheDocument();
    expect(within(silverCard).getByText('Essential')).toBeInTheDocument();
    expect(within(silverCard).getByText('Pricing not yet configured')).toBeInTheDocument();
    expect(within(silverCard).queryByText(/^Free$/i)).not.toBeInTheDocument();
    expect(within(silverCard).getByText('Not included')).toBeInTheDocument();
    expect(within(silverCard).getByRole('button', { name: 'Pricing pending' })).toBeDisabled();

    // Gold: recommended emphasis + configured monthly price + annual toggle
    const goldCard = screen.getByRole('article', { name: 'Gold — Professional plan' });
    expect(within(goldCard).getByText('Gold')).toBeInTheDocument();
    expect(within(goldCard).getByText('Professional')).toBeInTheDocument();
    expect(within(goldCard).getByText(/MWK 150,000\.00 \/ month/i)).toBeInTheDocument();
    expect(within(goldCard).getByText('250,000 tokens')).toBeInTheDocument();
    expect(within(goldCard).getByRole('button', { name: 'Subscribe & pay' })).toBeEnabled();

    // All 7 limit rows appear on every card
    for (const card of cards) {
      for (const label of [
        'Active seats',
        'Warehouses',
        'Printing presses',
        'Open POS shifts',
        'Vehicles',
        'Document storage',
        'Monthly AI tokens',
      ]) {
        expect(within(card as HTMLElement).getByText(label)).toBeInTheDocument();
      }
    }

    // Diamond: quote-only, unlimited indicators, custom quote CTA triggers callback
    const diamondCard = screen.getByRole('article', { name: 'Diamond — Enterprise plan' });
    expect(within(diamondCard).getByText('Diamond')).toBeInTheDocument();
    expect(within(diamondCard).getByText('Enterprise')).toBeInTheDocument();
    expect(within(diamondCard).getByText('Custom quote')).toBeInTheDocument();
    expect(within(diamondCard).getAllByText('Unlimited')).toHaveLength(7);
    fireEvent.click(within(diamondCard).getByRole('button', { name: 'Request custom quote' }));
    expect(onRequestCustomQuote).toHaveBeenCalledWith('diamond');

    // Billing cycle toggle updates Gold price
    fireEvent.click(screen.getByRole('button', { name: 'Annual' }));
    expect(within(goldCard).getByText(/MWK 1,500,000\.00 \/ year/i)).toBeInTheDocument();
  });

  it('displays the Test/Demo billing exemption notice exactly once below the cards instead of repeating inside each card', () => {
    render(
      <TenantPlansSection
        current={makeCurrent({ isTestDemo: true, classification: 'test_demo', status: 'active' })}
        plans={THREE_TIER_PLANS}
        onMutated={vi.fn()}
        onRequestCustomQuote={vi.fn()}
      />
    );

    const exemptionNotice = screen.getByRole('note');
    expect(within(exemptionNotice).getByText(/Test \/ Demo billing exemption\./i)).toBeInTheDocument();
    expect(screen.queryAllByText(/Test \/ Demo workspaces are exempt/i)).toHaveLength(0);
    expect(screen.getAllByText(/exempt from commercial billing/i)).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Billing exempt' })).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Request custom quote' })).toBeEnabled();
  });
});
