import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react';

// The settings panels are lazy-loaded and the full SettingsView tree is heavy
// to mount in jsdom; the default 1s async timeout flakes on slow machines.
configure({ asyncUtilTimeout: 5000 });
import {
  DEFAULT_MASTER_SETTINGS,
  MasterSettingsBundle,
  SETTINGS_CATEGORIES,
} from '../../shared/settingsSchema';
import { SETTINGS_OWNERSHIP_REGISTRY } from '../../shared/settingsOwnership';

const mockConfirm = vi.fn();
const mockTriggerNotice = vi.fn();
const mockRefreshMasterSettings = vi.fn();
const mockRefreshStatus = vi.fn();
const mockGetAll = vi.fn();
const mockUpdateSection = vi.fn();

vi.mock('../../design-system', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../design-system')>();
  return {
    ...actual,
    appDialog: {
      ...actual.appDialog,
      confirm: (...args: any[]) => mockConfirm(...args),
    },
  };
});

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Prime Printing Press', slug: 'prime', role: 'Administrator' },
    hasPermission: () => true,
    refreshStatus: mockRefreshStatus,
  }),
}));

vi.mock('../../context/AccountingContext', () => ({
  useAccounting: () => ({
    triggerShortcutNotice: mockTriggerNotice,
    refreshMasterSettings: mockRefreshMasterSettings,
    requestedSettingsDestination: null,
    clearRequestedSettingsDestination: vi.fn(),
    openSettingsDestination: vi.fn(),
    setCurrentView: vi.fn(),
    companyProfile: { name: 'Prime Printing Press', currency: 'K', theme: 'classic' },
    accounts: [],
  }),
}));

vi.mock('../../services/settingsApi', () => ({
  settingsApi: {
    getAll: (...args: any[]) => mockGetAll(...args),
    updateSection: (...args: any[]) => mockUpdateSection(...args),
  },
}));

vi.mock('../../services/v2Api', () => ({
  aiApi: {
    config: vi.fn().mockResolvedValue({ config: null }),
    budget: vi.fn().mockResolvedValue({ budget: null }),
  },
  commsApi: {
    templates: vi.fn().mockResolvedValue({ templates: [] }),
  },
}));

vi.mock('../../services/transportReserveApi', () => ({
  transportReserveApi: {
    getSettings: vi.fn().mockResolvedValue({
      settings: {
        companyId: 1,
        reservePercentage: 15,
        effectiveDate: '2026-11-01',
        isShortfallActive: false,
        lastShortfallNotifiedAt: null,
        lastShortfallBalance: null,
        updatedBy: 1,
        updatedByUsername: 'admin',
        updatedAt: '2026-11-01T00:00:00Z',
      },
      history: [
        {
          id: 1,
          previousPercentage: 10,
          newPercentage: 15,
          effectiveDate: '2026-11-01',
          notes: 'Annual rate review',
          changedBy: 1,
          changedByUsername: 'admin',
          createdAt: '2026-11-01T09:00:00Z',
        },
      ],
    }),
    listCategories: vi.fn().mockResolvedValue({
      categories: [
        { id: 1, name: 'Fuel', description: 'Delivery fleet fuel', isDefault: true, isActive: true, sortOrder: 10, usageCount: 4, createdAt: '', updatedAt: '' },
      ],
    }),
    updateSettings: vi.fn(),
    createCategory: vi.fn(),
    updateCategory: vi.fn(),
  },
}));

import { SettingsView } from './SettingsView';

function buildTestSettingsBundle(): MasterSettingsBundle {
  return {
    ...DEFAULT_MASTER_SETTINGS,
    organization: {
      name: 'Prime Printing Press',
      legalName: 'Prime Printing Press Ltd',
      ein: 'TPIN-100200',
      address: 'Area 3, Kamuzu Procession Rd',
      cityStateZip: 'Lilongwe',
      phone: '+265999000111',
      email: 'info@primeprint.mw',
      website: 'https://primeprint.mw',
      ...DEFAULT_MASTER_SETTINGS.organization,
    },
    appearance: {
      theme: 'classic',
      accentColor: '#146b60',
      logoBase64: '',
      signatureBase64: '',
      ...DEFAULT_MASTER_SETTINGS.appearance,
    },
    financialYears: {
      fiscalYearStartMonth: 1,
      closingDate: '',
      enforcePeriodChecklist: true,
      ...DEFAULT_MASTER_SETTINGS.financialYears,
    },
    currencies: {
      baseCurrency: 'MWK',
      currencySymbol: 'K',
      decimalPlaces: 2,
      roundingMode: 'HALF_EVEN',
      accountingMethod: 'accrual',
      ...DEFAULT_MASTER_SETTINGS.currencies,
    },
  };
}

function buildTestPayload() {
  return {
    companyId: 1,
    slug: 'prime',
    role: 'Administrator',
    settings: buildTestSettingsBundle(),
    tables: {
      paymentAccounts: [],
      warehouses: [],
      unitsOfMeasure: [],
      finishingOptions: [],
      profitMarkupRules: [],
      pricingRules: [],
      customerSegments: [],
      priceLists: [],
      transportCostRates: [],
    },
    environmentStatus: {
      geminiConfigured: false,
      twilioConfigured: false,
      smtpConfigured: false,
      simplefinConfigured: false,
      rlsActive: true,
      appVersion: '2026.2.0',
    },
  };
}

describe('Master Settings Centre — taxonomy, ownership registry, and UX', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRefreshMasterSettings.mockResolvedValue(undefined);
    mockRefreshStatus.mockResolvedValue(undefined);
    mockGetAll.mockResolvedValue(buildTestPayload());
    mockUpdateSection.mockImplementation(async (_section, patch) => {
      const base = buildTestSettingsBundle();
      return {
        companyId: 1,
        section: _section,
        settings: { ...base, organization: { ...base.organization, ...patch } },
      };
    });
  });

  it('defines all 10 categories and 36 numbered destinations with complete ownership metadata', () => {
    expect(SETTINGS_CATEGORIES).toHaveLength(10);
    const allDestinations = SETTINGS_CATEGORIES.flatMap(c => c.destinations);
    expect(allDestinations).toHaveLength(36);

    const numbers = allDestinations.map(d => d.number);
    expect(numbers).toEqual(Array.from({ length: 36 }, (_, idx) => idx + 1));

    for (const dest of allDestinations) {
      const meta = SETTINGS_OWNERSHIP_REGISTRY[dest.id];
      expect(meta).toBeDefined();
      expect(meta.destinationId).toBe(dest.id);
      expect(meta.authoritativeOwner.length).toBeGreaterThan(3);
      expect(meta.canonicalReader.length).toBeGreaterThan(3);
      expect(meta.canonicalWriter.length).toBeGreaterThan(3);
      expect(['Company-wide', 'Site / Warehouse', 'User / Session']).toContain(meta.scope);
      expect(['Ordinary', 'Operational', 'Financial-critical', 'Security-sensitive']).toContain(
        meta.sensitivity
      );
      expect(['wired', 'centrally_managed', 'not_wired']).toContain(meta.wiringStatus);
    }
  });

  it('renders short categories, searches destinations, and omits developer database banners', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Company Legal Identity')).toBeInTheDocument();
    });

    // Developer/ownership metadata banners are hidden from business owners
    expect(screen.queryByText('Ownership & Consumers')).not.toBeInTheDocument();
    expect(screen.queryByText(/PostgreSQL table/i)).not.toBeInTheDocument();

    // Short category labels render without numeric prefixes
    expect(screen.getByRole('button', { name: 'Business' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Finance' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'General Operations' })).toBeInTheDocument();

    // Switch to General Operations
    fireEvent.click(screen.getByRole('button', { name: 'General Operations' }));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'General Operations' })).toBeInTheDocument();
    });

    // Search for OCR across all categories
    const searchInput = screen.getByLabelText('Search settings');
    fireEvent.change(searchInput, { target: { value: 'OCR' } });
    expect(screen.getByRole('button', { name: 'OCR & Document Intelligence' })).toBeInTheDocument();
  });

  it('protects unsaved edits with confirmation before switching destinations', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByDisplayValue('Prime Printing Press')).toBeInTheDocument();
    });

    // Sticky Save bar stays hidden until a change is made
    expect(screen.queryByRole('region', { name: 'Unsaved changes bar' })).not.toBeInTheDocument();

    const nameInput = screen.getByDisplayValue('Prime Printing Press');
    fireEvent.change(nameInput, { target: { value: 'Prime Printing Press — Edited' } });

    await waitFor(() => {
      expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument();
    });

    // Reject navigation first
    mockConfirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    await waitFor(() => {
      expect(mockConfirm).toHaveBeenCalledTimes(1);
    });
    // Still on Organization Profile
    expect(screen.getByText('Company Legal Identity')).toBeInTheDocument();

    // Now confirm discard and navigate
    mockConfirm.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));

    await waitFor(() => {
      expect(screen.getByText('Workspace Theme & Interface Preferences')).toBeInTheDocument();
    });
  }, 15000);

  it('lets admins configure whether item pictures show only on POS and saves via sticky save bar', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Company Legal Identity')).toBeInTheDocument();
    });

    const salesDestBtns = screen.getAllByRole('button', { name: 'Sales & POS' });
    fireEvent.click(salesDestBtns[salesDestBtns.length - 1]);
    await waitFor(() => {
      expect(screen.getByText('Item Pictures & POS Visual Catalog')).toBeInTheDocument();
    });

    const scopeSelect = screen.getByLabelText('Where to Show Item Pictures');
    expect(scopeSelect).toHaveValue('pos_and_inventory');
    fireEvent.change(scopeSelect, { target: { value: 'pos_only' } });
    await waitFor(() => {
      expect(scopeSelect).toHaveValue('pos_only');
    });

    const layoutSelect = screen.getByLabelText('POS Catalog Picture Style');
    fireEvent.change(layoutSelect, { target: { value: 'card_banner' } });
    await waitFor(() => {
      expect(layoutSelect).toHaveValue('card_banner');
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Save changes/i })).toBeEnabled();
    });
    fireEvent.click(screen.getByRole('button', { name: /Save changes/i }));

    await waitFor(() => {
      expect(mockUpdateSection).toHaveBeenCalledWith(
        'salesPos',
        expect.objectContaining({
          itemPictureDisplayMode: 'pos_only',
          posPictureLayout: 'card_banner',
          showMissingPicturePlaceholder: false,
          autoOptimizeItemPictures: true,
          showPicturesInPosVariantPicker: true,
        })
      );
    });
  }, 15000);

  it('hosts merged Transport Reserve Settings in Company Settings without unimplemented allocation controls', async () => {
    render(<SettingsView />);

    await waitFor(() => {
      expect(screen.getByText('Company Legal Identity')).toBeInTheDocument();
    });

    // Search makes destinations in collapsed categories immediately accessible
    fireEvent.change(screen.getByLabelText('Search settings'), { target: { value: 'Transport Reserve' } });
    fireEvent.click(screen.getByRole('button', { name: 'Transport Reserve Settings' }));

    await waitFor(() => {
      expect(screen.getByText('Sales Reserve Percentage')).toBeInTheDocument();
    });

    expect(screen.getByText('Reserve Rate Change History')).toBeInTheDocument();
    expect(screen.getByText('Transport Expense Categories')).toBeInTheDocument();
    expect(screen.getByText('Delivery fleet fuel')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Save Reserve Percentage/i })).toBeInTheDocument();
    expect(screen.queryByText('Transport & Cost Allocation Policy')).toBeNull();
    expect(screen.queryByText('Scheduled & Zone Transport Cost Rates')).toBeNull();
  });

  it('reflects Master Settings audit repairs: FIFO default, honest ownership registry, no dev placeholder, and Sales Exchange cross-link', async () => {
    expect(DEFAULT_MASTER_SETTINGS.inventory.valuationMethod).toBe('fifo');
    expect(SETTINGS_OWNERSHIP_REGISTRY.transport_cost_allocation.wiringStatus).toBe('wired');
    expect(SETTINGS_OWNERSHIP_REGISTRY.transport_cost_allocation.authoritativeOwner).toContain(
      'transport_reserve_settings'
    );
    expect(SETTINGS_OWNERSHIP_REGISTRY.pricing_rules.wiringStatus).toBe('wired');
    expect(SETTINGS_OWNERSHIP_REGISTRY.profit_markups.wiringStatus).toBe('wired');
    expect(SETTINGS_OWNERSHIP_REGISTRY.customers_suppliers.wiringStatus).toBe('wired');
    expect(SETTINGS_OWNERSHIP_REGISTRY.inventory.gapNote).toContain('Perpetual FIFO');

    render(<SettingsView />);
    await waitFor(() => {
      expect(screen.getByText('Company Legal Identity')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    await waitFor(() => {
      expect(screen.getByText('Workspace Theme & Interface Preferences')).toBeInTheDocument();
    });
    expect(screen.queryByText('Design System Token Reference')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Transaction Policies' }));
    await waitFor(() => {
      expect(screen.getByText('Defective Product Exchanges (Separate Policy)')).toBeInTheDocument();
    });
    expect(
      screen.getByRole('button', { name: /Open Sales Exchanges & Reasons/i })
    ).toBeInTheDocument();
  }, 15000);
});
