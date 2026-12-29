import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlatformNotificationsSection } from './PlatformNotificationsSection';
import { platformSubscriptionsApi } from '../../../services/platformSubscriptionsApi';

vi.mock('../../../services/platformSubscriptionsApi', () => ({
  platformSubscriptionsApi: {
    listNotifications: vi.fn(),
    getNotificationDetail: vi.fn(),
    retryNotification: vi.fn(),
    processNotificationsNow: vi.fn(),
  },
}));

const mockedApi = vi.mocked(platformSubscriptionsApi);

const baseRow = {
  id: 42,
  companyId: 7,
  companyName: 'Prime Print Ltd',
  subscriptionId: 12,
  invoiceId: 99,
  paymentSubmissionId: 55,
  eventType: 'payment_rejected',
  category: 'payment' as const,
  eventRef: 'SUB-20261201-ABCD',
  recipientEmail: 'owner@primeprint.mw',
  recipientUserId: 3,
  recipientRole: 'owner',
  isEssential: true,
  idempotencyKey: 'payment_rejected:abc123',
  subject: 'PrintFlow Manager — Payment submission rejected',
  bodyText: 'Reason: Bank reference mismatch',
  replyTo: 'billing@printflow.mw',
  payloadJson: { rejectionReason: 'Bank reference mismatch' },
  status: 'failed_permanent' as const,
  attemptCount: 5,
  maxAttempts: 5,
  lastAttemptAt: '2026-12-20T10:00:00.000Z',
  nextAttemptAt: null,
  lockedUntil: null,
  lockedBy: null,
  sentAt: null,
  provider: 'smtp',
  providerMessageId: null,
  failureCategory: 'permanent',
  lastError: 'SMTP server rejected recipient address',
  isPermanentFailure: true,
  attemptHistory: [
    {
      attempt: 5,
      at: '2026-12-20T10:00:00.000Z',
      outcome: 'failed_permanent' as const,
      provider: 'smtp',
      failureCategory: 'permanent' as const,
      error: 'SMTP server rejected recipient address',
    },
  ],
  createdAt: '2026-12-20T09:50:00.000Z',
  updatedAt: '2026-12-20T10:00:00.000Z',
};

describe('PlatformNotificationsSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.listNotifications.mockResolvedValue({
      notifications: [baseRow],
      summary: {
        total: 1,
        pending: 0,
        processing: 0,
        sent: 0,
        failedRetryable: 0,
        failedPermanent: 1,
        skippedUnconfigured: 0,
        suppressed: 0,
      },
      provider: {
        configured: false,
        provider: 'smtp',
        mode: 'unconfigured',
        missingEnv: ['SMTP_HOST'],
        hasAuth: false,
        partialAuth: false,
        fromConfigured: false,
        replyToConfigured: false,
        portValid: true,
        secure: false,
        maxAttempts: 5,
        retryBaseMs: 60000,
        sendTimeoutMs: 15000,
      },
      pagination: { page: 1, limit: 25, offset: 0, total: 1 },
    });
    mockedApi.getNotificationDetail.mockResolvedValue({ notification: baseRow });
    mockedApi.retryNotification.mockResolvedValue({
      notification: { ...baseRow, status: 'pending', isPermanentFailure: false },
    });
  });

  it('renders unconfigured warning, summary counts, row metadata, inspect modal, and manual retry', async () => {
    const user = userEvent.setup();
    const onStatusMessage = vi.fn();
    render(<PlatformNotificationsSection refreshTick={0} onStatusMessage={onStatusMessage} />);

    expect(await screen.findByText(/Email provider is not configured/i)).toBeInTheDocument();
    expect(screen.getByText(/SMTP_HOST/i)).toBeInTheDocument();
    expect(screen.getByText('payment_rejected')).toBeInTheDocument();
    expect(screen.getByText('owner@primeprint.mw')).toBeInTheDocument();
    expect(screen.getByText('SUB-20261201-ABCD')).toBeInTheDocument();
    expect(screen.getByText(/permanent \(perm\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Inspect notification 42/i }));
    expect(await screen.findByText(/Notification #42 — payment_rejected/i)).toBeInTheDocument();
    expect(screen.getByText(/Reason: Bank reference mismatch/i)).toBeInTheDocument();
    expect(screen.getByText(/Attempt history \(1\)/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Retry notification$/i }));
    await waitFor(() => {
      expect(mockedApi.retryNotification).toHaveBeenCalledWith(42);
      expect(onStatusMessage).toHaveBeenCalledWith(expect.stringContaining('#42'));
    });
  });
});
