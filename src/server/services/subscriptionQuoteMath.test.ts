import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  validateSuperuserQuoteApproval,
  canTransitionQuoteStatus,
  computeQuoteTotals,
  deriveEffectiveQuoteStatus,
  evaluateQuoteApprovalPolicy,
  formatQuoteMoneyCents,
  getQuoteExpiryWarningBucket,
  isQuoteEligibleForCustomRenewal,
  parseQuoteMoneyCents,
  validateQuotePeriod,
} from './subscriptionQuoteMath.ts';

describe('subscriptionQuoteMath', () => {
  it('computes exact BigInt totals with plan, seats, addon, and discount lines', () => {
    const result = computeQuoteTotals([
      { itemType: 'plan', itemKey: 'diamond', description: 'Diamond plan (12 months)', quantity: 1, unitPrice: '1200000.50' },
      { itemType: 'seats', itemKey: 'extra_seats', description: '10 extra seats', quantity: 10, unitPrice: '2500.25' },
      { itemType: 'addon', itemKey: 'ocr_pack', description: 'OCR Pack', quantity: 2, unitPrice: '15000.00' },
      { itemType: 'discount', description: 'Annual commitment discount', quantity: 1, unitPrice: '55003.00' },
    ]);
    assert.equal(result.subtotal, '1255003.00');
    assert.equal(result.discountAmount, '55003.00');
    assert.equal(result.totalAmount, '1200000.00');
    assert.equal(result.lineItems[1].lineTotal, '25002.50');
  });

  it('rejects empty line items, negative values, discount > subtotal, and zero net total', () => {
    assert.throws(() => computeQuoteTotals([]), /at least one line item/i);
    assert.throws(() => parseQuoteMoneyCents('-10.00'), /Invalid money/i);
    assert.throws(
      () =>
        computeQuoteTotals(
          [{ itemType: 'plan', description: 'Plan', quantity: 1, unitPrice: '100.00' }],
          '150.00'
        ),
      /exceed subtotal/i
    );
    assert.throws(
      () =>
        computeQuoteTotals(
          [{ itemType: 'plan', description: 'Plan', quantity: 1, unitPrice: '100.00' }],
          '100.00'
        ),
      /greater than zero/i
    );
    assert.equal(formatQuoteMoneyCents(123456n), '1234.56');
  });

  it('enforces single platform superuser approval with explicit confirmation and no monetary thresholds', () => {
    const policy = evaluateQuoteApprovalPolicy();
    assert.equal(policy.mode, 'single_platform_superuser');
    assert.equal(policy.requiresSecondAdmin, false);
    assert.equal(policy.explicitConfirmationRequired, true);
    assert.equal(policy.autoApproveThresholdConfigured, false);
    assert.equal(policy.periodReopeningPolicy, 'platform_superuser_exceptional_only');

    assert.equal(
      validateSuperuserQuoteApproval({ isPlatformAdmin: false, confirmApproval: true }).code,
      'PLATFORM_ADMIN_REQUIRED'
    );
    assert.equal(
      validateSuperuserQuoteApproval({ isPlatformAdmin: true, confirmApproval: false }).code,
      'APPROVAL_CONFIRMATION_REQUIRED'
    );
    assert.equal(
      validateSuperuserQuoteApproval({ isPlatformAdmin: true, confirmApproval: true }).allowed,
      true
    );
  });

  it('derives effective expiry and Africa/Blantyre warning buckets', () => {
    const now = new Date('2026-06-01T10:00:00Z');
    assert.equal(
      deriveEffectiveQuoteStatus({ status: 'sent', validUntil: '2026-06-01T09:59:59Z', now }),
      'expired'
    );
    assert.equal(
      deriveEffectiveQuoteStatus({ status: 'sent', validUntil: '2026-06-02T10:00:00Z', now }),
      'sent'
    );
    assert.equal(
      deriveEffectiveQuoteStatus({ status: 'accepted', validUntil: '2025-01-01T00:00:00Z', now }),
      'accepted'
    );
    assert.equal(getQuoteExpiryWarningBucket('2026-06-02T12:00:00Z', now), '1d');
    assert.equal(getQuoteExpiryWarningBucket('2026-06-04T12:00:00Z', now), '3d');
    assert.equal(getQuoteExpiryWarningBucket('2026-06-10T12:00:00Z', now), null);
  });

  it('validates status transitions, custom periods, and renewal eligibility', () => {
    assert.equal(canTransitionQuoteStatus('draft', 'pending_approval'), true);
    assert.equal(canTransitionQuoteStatus('draft', 'sent'), false);
    assert.equal(canTransitionQuoteStatus('pending_approval', 'approved'), true);
    assert.equal(canTransitionQuoteStatus('sent', 'accepted'), true);
    assert.equal(canTransitionQuoteStatus('accepted', 'cancelled'), false);
    assert.equal(canTransitionQuoteStatus('expired', 'sent'), false);

    assert.equal(
      isQuoteEligibleForCustomRenewal({ planIsQuoteOnly: true, billingCycle: 'annual' }),
      true
    );
    assert.equal(
      isQuoteEligibleForCustomRenewal({ planIsQuoteOnly: false, billingCycle: 'custom' }),
      true
    );
    assert.equal(
      isQuoteEligibleForCustomRenewal({ planIsQuoteOnly: false, billingCycle: 'monthly' }),
      false
    );

    assert.throws(() => validateQuotePeriod({ periodMonths: 0 }), /between 1 and 120/i);
    assert.throws(
      () => validateQuotePeriod({ periodMonths: 12, periodStart: '2026-06-01T00:00:00Z' }),
      /both custom period/i
    );
    assert.throws(
      () =>
        validateQuotePeriod({
          periodMonths: 12,
          periodStart: '2026-06-10T00:00:00Z',
          periodEnd: '2026-06-01T00:00:00Z',
        }),
      /after the start date/i
    );
    const valid = validateQuotePeriod({
      periodMonths: 6,
      periodStart: '2026-06-01T00:00:00Z',
      periodEnd: '2026-12-01T00:00:00Z',
    });
    assert.equal(valid.periodMonths, 6);
    assert.ok(valid.periodStart && valid.periodEnd);
  });
});
