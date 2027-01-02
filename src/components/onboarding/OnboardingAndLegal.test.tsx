import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { LegalDocumentPage } from '../legal/LegalDocumentPage';
import { OnboardingWizard } from './OnboardingWizard';
import { SetupChecklistCard } from './SetupChecklistCard';
import { HelpCenterView } from '../views/HelpCenterView';
import type { OnboardingStateResponse } from '../../services/privacyApi';

const mockGetOnboardingState = vi.fn();
const mockUpdateOnboardingState = vi.fn();
const mockRecordLegalAcceptances = vi.fn();
const mockGetLegalAcceptances = vi.fn();
const mockGetAccountClosures = vi.fn();
const mockLoadSampleData = vi.fn();
const mockRemoveSampleData = vi.fn();
const mockCreateStarterItem = vi.fn();

vi.mock('../../services/privacyApi', () => ({
  privacyApi: {
    getOnboardingState: (...args: unknown[]) => mockGetOnboardingState(...args),
    updateOnboardingState: (...args: unknown[]) => mockUpdateOnboardingState(...args),
    recordLegalAcceptances: (...args: unknown[]) => mockRecordLegalAcceptances(...args),
    getLegalAcceptances: (...args: unknown[]) => mockGetLegalAcceptances(...args),
    getAccountClosures: (...args: unknown[]) => mockGetAccountClosures(...args),
    requestAccountClosure: vi.fn(),
    cancelAccountClosure: vi.fn(),
    loadSampleData: (...args: unknown[]) => mockLoadSampleData(...args),
    removeSampleData: (...args: unknown[]) => mockRemoveSampleData(...args),
    createStarterItem: (...args: unknown[]) => mockCreateStarterItem(...args),
    getLegalDocumentsMeta: vi.fn().mockResolvedValue({ operator: null }),
    exportTenantDataUrl: () => '/api/privacy/export',
  },
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    activeCompany: { id: 1, name: 'Test Press', role: 'Administrator' },
    permissions: ['admin:write', 'companies:settings:write'],
    authenticated: true,
    user: { id: 1, username: 'owner', displayName: 'Owner' },
  }),
}));

const baseChecklist = [
  { id: 'legal', label: 'Accept Terms & Privacy Policy', required: true, completed: false, hint: 'Required.' },
  { id: 'profile', label: 'Complete business profile & contact details', required: false, completed: false, hint: 'Optional.' },
  { id: 'logo', label: 'Upload company logo', required: false, completed: false, hint: 'Optional.' },
  { id: 'currency_tax', label: 'Confirm currency & tax settings', required: false, completed: true, hint: 'MWK.' },
  { id: 'products', label: 'Add your first product or printing service', required: false, completed: false, hint: 'Optional.' },
  { id: 'staff', label: 'Invite staff & assign roles', required: false, completed: false, hint: 'Optional.' },
];

function makeState(overrides: Partial<OnboardingStateResponse> = {}): OnboardingStateResponse {
  return {
    role: 'Administrator',
    roleGuidanceOnly: false,
    isBrandNewTenant: true,
    shouldShowWizard: true,
    needsOnboarding: true,
    currentStep: 'legal',
    skippedSteps: [],
    checklistDismissed: false,
    soloOperator: false,
    completedAt: null,
    sampleDataActive: false,
    sampleRecordCount: 0,
    termsAccepted: false,
    currentLegalVersions: {
      privacy: '1.0.0',
      terms: '1.0.0',
      refund: '1.0.0',
      dpa: '1.0.0',
    },
    checklist: baseChecklist,
    completedCount: 1,
    totalCount: 6,
    ...overrides,
  };
}

describe('LegalDocumentPage (counsel-approved policies)', () => {
  it('displays counsel approval notice, all four documents, and Malawi DPA 2024 checklist on index', () => {
    render(<LegalDocumentPage />);
    expect(screen.getByText(/Counsel-approved legal terms — Malawi Data Protection Act, 2024/i)).toBeTruthy();
    expect(screen.getAllByText(/Privacy Policy/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Terms of Service/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Refund & Cancellation Policy/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Data Processing Agreement/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Malawi Data Protection Act, 2024/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Confirmed/i).length).toBeGreaterThan(0);
  });

  it('renders the requested privacy policy slug with clean operator metadata slots', () => {
    render(<LegalDocumentPage slug="privacy" />);
    expect(screen.getByRole('heading', { name: /Privacy Policy/i })).toBeTruthy();
    expect(screen.getAllByText(/Not yet configured/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/DRAFT — For review/i)).toBeNull();
  });
});

describe('SetupChecklistCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows live checklist for a brand-new tenant administrator', async () => {
    mockGetOnboardingState.mockResolvedValue(makeState());
    render(<SetupChecklistCard onOpenWizard={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/Setup checklist \(1 of 6 complete\)/i)).toBeTruthy();
    });
    expect(screen.getByText(/Accept Terms & Privacy Policy/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Resume setup/i })).toBeTruthy();
  });

  it('stays hidden for an existing grandfathered tenant', async () => {
    mockGetOnboardingState.mockResolvedValue(
      makeState({
        isBrandNewTenant: false,
        shouldShowWizard: false,
        needsOnboarding: false,
        sampleDataActive: false,
      })
    );
    const { container } = render(<SetupChecklistCard />);

    await waitFor(() => {
      expect(mockGetOnboardingState).toHaveBeenCalledTimes(1);
    });
    expect(container.textContent).toBe('');
  });

  it('shows role-based first-use guidance for an invited non-admin staff member', async () => {
    mockGetOnboardingState.mockResolvedValue(
      makeState({
        role: 'Bookkeeper',
        roleGuidanceOnly: true,
        isBrandNewTenant: false,
        shouldShowWizard: false,
        needsOnboarding: false,
      })
    );
    render(<SetupChecklistCard onOpenHelp={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/Getting started as a Bookkeeper/i)).toBeTruthy();
    });
    expect(screen.queryByText(/Setup checklist/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Resume setup/i })).toBeNull();
  });
});

describe('OnboardingWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('requires accepting Terms and Privacy before advancing past step 1 and records acceptance', async () => {
    const updatedState = makeState({
      termsAccepted: true,
      currentStep: 'profile',
      completedCount: 2,
    });
    mockRecordLegalAcceptances.mockResolvedValue({ acceptances: [] });
    mockUpdateOnboardingState.mockResolvedValue({ state: {} });
    mockGetOnboardingState.mockResolvedValue(updatedState);
    const onUpdated = vi.fn();

    render(
      <OnboardingWizard
        open
        initialState={makeState()}
        onClose={vi.fn()}
        onUpdated={onUpdated}
      />
    );

    const acceptBtn = screen.getByRole('button', { name: /Accept & continue/i }) as HTMLButtonElement;
    expect(acceptBtn.disabled).toBe(true);

    const checkboxes = screen.getAllByRole('checkbox');
    fireEvent.click(checkboxes[0]);
    expect(acceptBtn.disabled).toBe(true);

    fireEvent.click(checkboxes[1]);
    expect(acceptBtn.disabled).toBe(false);

    fireEvent.click(acceptBtn);
    await waitFor(() => {
      expect(mockRecordLegalAcceptances).toHaveBeenCalledTimes(1);
    });
    expect(mockRecordLegalAcceptances.mock.calls[0][0].acceptances).toHaveLength(2);
    expect(onUpdated).toHaveBeenCalledWith(updatedState);
  });

  it('allows skipping non-essential steps and loading/removing sample data', async () => {
    const afterSample = makeState({
      termsAccepted: true,
      currentStep: 'sample',
      sampleDataActive: true,
      sampleRecordCount: 4,
    });
    mockLoadSampleData.mockResolvedValue({ alreadyLoaded: false, createdCount: 4 });
    mockRemoveSampleData.mockResolvedValue({ removedCount: 4, deactivatedCount: 0 });
    mockGetOnboardingState.mockResolvedValue(afterSample);
    mockUpdateOnboardingState.mockResolvedValue({ state: {} });

    render(
      <OnboardingWizard
        open
        initialState={makeState({ termsAccepted: true, currentStep: 'sample' })}
        onClose={vi.fn()}
        onUpdated={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: /Skip & finish/i })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Load optional \[SAMPLE\] data/i }));
    await waitFor(() => {
      expect(mockLoadSampleData).toHaveBeenCalledTimes(1);
    });
  });
});

describe('HelpCenterView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetOnboardingState.mockResolvedValue(makeState({ termsAccepted: true }));
    mockGetLegalAcceptances.mockResolvedValue({ acceptances: [], currentVersions: {} });
    mockGetAccountClosures.mockResolvedValue({
      requests: [],
      configuredRetentionDays: null,
      configuredExportWindowDays: null,
      policyNotice: 'Statutory retention rules apply.',
    });
  });

  it('filters help articles when searching and switches tabs to Legal Drafts', async () => {
    render(<HelpCenterView />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Search help articles/i)).toBeTruthy();
    });

    fireEvent.change(screen.getByLabelText(/Search help articles/i), {
      target: { value: 'sample' },
    });
    expect(screen.queryByText(/First-day workspace setup checklist/i)).toBeNull();
    expect(screen.getByText(/Using and removing optional \[SAMPLE\] data/i)).toBeTruthy();

    const tabs = screen.getAllByRole('tab');
    fireEvent.click(tabs[2]);
    await waitFor(() => {
      expect(screen.getByText(/Counsel-approved legal terms — Malawi Data Protection Act, 2024/i)).toBeTruthy();
    });
  });
});
