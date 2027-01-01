import { requestJson } from './http';
import type { LegalDocumentType } from '../shared/legalDocuments';

export interface LegalAcceptanceRecord {
  id: number;
  user_id: number;
  username?: string;
  display_name?: string;
  document_type: string;
  document_version: string;
  scope: string;
  accepted: boolean;
  accepted_at: string;
  source: string;
  evidence_note?: string | null;
}

export interface OnboardingChecklistItem {
  id: string;
  label: string;
  required: boolean;
  completed: boolean;
  hint: string;
}

export interface OnboardingStateResponse {
  role: string;
  roleGuidanceOnly: boolean;
  isBrandNewTenant: boolean;
  shouldShowWizard: boolean;
  needsOnboarding: boolean;
  currentStep: string;
  skippedSteps: string[];
  checklistDismissed: boolean;
  soloOperator: boolean;
  completedAt: string | null;
  sampleDataActive: boolean;
  sampleRecordCount: number;
  termsAccepted: boolean;
  currentLegalVersions: Record<LegalDocumentType, string>;
  checklist: OnboardingChecklistItem[];
  completedCount: number;
  totalCount: number;
}

export interface AccountClosureRequestRow {
  id: number;
  requested_by_user_id: number;
  status: 'export_window' | 'scheduled' | 'cancelled' | 'completed';
  reason: string | null;
  requested_at: string;
  export_window_ends_at: string | null;
  scheduled_deletion_at: string | null;
  retention_days_policy: number | null;
  legal_hold_note: string | null;
  cancelled_at: string | null;
}

export const privacyApi = {
  getLegalAcceptances: () =>
    requestJson<{
      acceptances: LegalAcceptanceRecord[];
      currentVersions: Record<LegalDocumentType, string>;
    }>('/api/privacy/legal-acceptances'),

  recordLegalAcceptances: (payload: {
    source?: string;
    acceptances: Array<{
      documentType: LegalDocumentType | 'marketing_consent' | 'other';
      documentVersion?: string;
      scope?: string;
      accepted?: boolean;
      evidenceNote?: string;
    }>;
  }) =>
    requestJson<{ acceptances: LegalAcceptanceRecord[] }>('/api/privacy/legal-acceptances', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getAccountClosures: () =>
    requestJson<{
      requests: AccountClosureRequestRow[];
      configuredRetentionDays: number | null;
      configuredExportWindowDays: number | null;
      policyNotice: string;
    }>('/api/privacy/account-closure'),

  requestAccountClosure: (reason: string) =>
    requestJson<{ request: AccountClosureRequestRow }>('/api/privacy/account-closure', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  cancelAccountClosure: (id: number) =>
    requestJson<{ request: AccountClosureRequestRow }>(`/api/privacy/account-closure/${id}/cancel`, {
      method: 'POST',
    }),

  getOnboardingState: () => requestJson<OnboardingStateResponse>('/api/onboarding/state'),

  updateOnboardingState: (payload: {
    currentStep?: string;
    skippedSteps?: string[];
    checklistDismissed?: boolean;
    soloOperator?: boolean;
    needsOnboarding?: boolean;
    markComplete?: boolean;
  }) =>
    requestJson<{ state: Record<string, unknown> }>('/api/onboarding/state', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createStarterItem: (payload: {
    name: string;
    itemType: 'printing_service' | 'printed_product' | 'stationery';
    salesPrice: number;
    isTaxable: boolean;
  }) =>
    requestJson<{ item: Record<string, unknown> }>('/api/onboarding/starter-item', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  loadSampleData: () =>
    requestJson<{ alreadyLoaded: boolean; createdCount: number }>('/api/onboarding/sample-data', {
      method: 'POST',
    }),

  removeSampleData: () =>
    requestJson<{ removedCount: number; deactivatedCount: number }>('/api/onboarding/sample-data', {
      method: 'DELETE',
    }),

  exportTenantDataUrl: () => '/api/privacy/export',
};
