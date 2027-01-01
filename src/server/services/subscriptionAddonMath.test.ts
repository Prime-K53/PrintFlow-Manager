import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  allowedCyclesForBillingPeriod,
  calculateAddonProration,
  classifyAddonForPlanChange,
  classifyAddonForRenewal,
  divRoundHalfUp,
  evaluateAddonEligibilityForSubscription,
  formatExactMoneyCents,
  isAddonIncludedInPlan,
  isValidAddonSlug,
  parseExactMoneyCents,
} from './subscriptionAddonMath.ts';

describe('subscriptionAddonMath', () => {
  it('parses and formats exact BigInt money cents without floating point drift', () => {
    assert.equal(parseExactMoneyCents('0.00'), 0n);
    assert.equal(parseExactMoneyCents('12500.5'), 1250050n);
    assert.equal(parseExactMoneyCents('999999.99'), 99999999n);
    assert.equal(formatExactMoneyCents(1250050n), '12500.50');
    assert.equal(formatExactMoneyCents(-505n), '-5.05');
    assert.throws(() => parseExactMoneyCents('12.345'));
  });

  it('rounds division HALF_UP accurately', () => {
    assert.equal(divRoundHalfUp(1n, 2n), 1n);
    assert.equal(divRoundHalfUp(5n, 2n), 3n);
    assert.equal(divRoundHalfUp(4n, 3n), 1n);
    assert.equal(divRoundHalfUp(5n, 3n), 2n);
    assert.equal(divRoundHalfUp(-1n, 2n), -1n);
    assert.throws(() => divRoundHalfUp(1n, 0n));
  });

  it('validates add-on slugs and allowed billing cycles', () => {
    assert.equal(isValidAddonSlug('printing.exams.basic'), true);
    assert.equal(isValidAddonSlug('extra_seats-5'), true);
    assert.equal(isValidAddonSlug('ab'), false);
    assert.equal(isValidAddonSlug('-bad-slug'), false);
    assert.deepEqual(allowedCyclesForBillingPeriod('monthly'), ['monthly']);
    assert.deepEqual(allowedCyclesForBillingPeriod('annual'), ['annual']);
    assert.deepEqual(allowedCyclesForBillingPeriod('one_time'), ['one_time']);
    assert.deepEqual(allowedCyclesForBillingPeriod('both'), ['monthly', 'annual']);
  });

  it('prorates recurring add-ons with HALF_UP and never prorates one-time add-ons', () => {
    const start = new Date('2026-06-01T00:00:00.000Z');
    const end = new Date('2026-07-01T00:00:00.000Z'); // 30 days
    const mid = new Date('2026-06-16T00:00:00.000Z'); // 15 days left

    const half = calculateAddonProration({
      unitPrice: '10000.00',
      quantity: 1,
      billingCycle: 'monthly',
      periodStart: start,
      periodEnd: end,
      now: mid,
    });
    assert.equal(half.totalDays, 30);
    assert.equal(half.remainingDays, 15);
    assert.equal(half.proratedAmount, '5000.00');
    assert.equal(half.isProrated, true);

    const odd = calculateAddonProration({
      unitPrice: '100.01',
      quantity: 1,
      billingCycle: 'monthly',
      periodStart: start,
      periodEnd: end,
      now: mid,
    });
    // 10001 * 15 / 30 = 5000.5 -> HALF_UP = 5001 cents = 50.01
    assert.equal(odd.proratedAmount, '50.01');

    const oneTime = calculateAddonProration({
      unitPrice: '25000.00',
      quantity: 2,
      billingCycle: 'one_time',
      periodStart: start,
      periodEnd: end,
      now: mid,
    });
    assert.equal(oneTime.isProrated, false);
    assert.equal(oneTime.proratedAmount, '50000.00');
    assert.equal(oneTime.fullPeriodAmount, '50000.00');
  });

  it('evaluates eligibility rules across tier, status, inclusion, prerequisite, retired, and duplicate', () => {
    const baseAddon = {
      slug: 'printing.exams.basic',
      isActive: true,
      retiredAt: null,
      compatibleTiers: ['gold'],
      requiredEntitlements: ['printing.core'],
      grantedEntitlements: ['printing.exams.basic'],
      allowMultiple: false,
      billingPeriod: 'both' as const,
    };

    assert.equal(
      evaluateAddonEligibilityForSubscription({
        addon: baseAddon,
        planSlug: 'gold',
        planFeatures: { 'printing.core': true },
        subscriptionStatus: 'active',
        activeAddonSlugs: new Set(),
        billingCycle: 'monthly',
      }).allowed,
      true
    );

    // Already included on Diamond
    assert.equal(
      isAddonIncludedInPlan(['printing.exams.basic'], { 'printing.exams.basic': true }),
      true
    );
    const diamond = evaluateAddonEligibilityForSubscription({
      addon: baseAddon,
      planSlug: 'diamond',
      planFeatures: { 'printing.core': true, 'printing.exams.basic': true },
      subscriptionStatus: 'active',
      activeAddonSlugs: new Set(),
    });
    assert.equal(diamond.allowed, false);
    assert.equal(diamond.code, 'ADDON_ALREADY_INCLUDED_IN_PLAN');

    // Ineligible on Silver
    const silver = evaluateAddonEligibilityForSubscription({
      addon: baseAddon,
      planSlug: 'silver',
      planFeatures: { 'printing.core': false },
      subscriptionStatus: 'active',
      activeAddonSlugs: new Set(),
    });
    assert.equal(silver.allowed, false);
    assert.equal(silver.code, 'ADDON_INELIGIBLE_FOR_PLAN');

    // Retired blocks new purchases
    const retired = evaluateAddonEligibilityForSubscription({
      addon: { ...baseAddon, isActive: false, retiredAt: '2026-06-01T00:00:00.000Z' },
      planSlug: 'gold',
      planFeatures: { 'printing.core': true },
      subscriptionStatus: 'active',
      activeAddonSlugs: new Set(),
    });
    assert.equal(retired.allowed, false);
    assert.equal(retired.code, 'ADDON_RETIRED');

    // Non-active subscription blocked
    const trial = evaluateAddonEligibilityForSubscription({
      addon: baseAddon,
      planSlug: 'gold',
      planFeatures: { 'printing.core': true },
      subscriptionStatus: 'trial',
      activeAddonSlugs: new Set(),
    });
    assert.equal(trial.allowed, false);
    assert.equal(trial.code, 'SUBSCRIPTION_NOT_ACTIVE');

    // Duplicate non-stackable blocked
    const dup = evaluateAddonEligibilityForSubscription({
      addon: baseAddon,
      planSlug: 'gold',
      planFeatures: { 'printing.core': true },
      subscriptionStatus: 'active',
      activeAddonSlugs: new Set(['printing.exams.basic']),
    });
    assert.equal(dup.allowed, false);
    assert.equal(dup.code, 'ADDON_ALREADY_ACTIVE');
  });

  it('flags plan-change and renewal dispositions without guessing refunds or terminations', () => {
    const up = classifyAddonForPlanChange({
      compatibleTiers: ['gold'],
      requiredEntitlements: ['printing.core'],
      grantedEntitlements: ['printing.exams.basic'],
      newPlanSlug: 'diamond',
      newPlanFeatures: { 'printing.core': true, 'printing.exams.basic': true },
    });
    assert.equal(up.status, 'included_review_required');

    const down = classifyAddonForPlanChange({
      compatibleTiers: ['gold'],
      requiredEntitlements: ['printing.core'],
      grantedEntitlements: ['printing.exams.basic'],
      newPlanSlug: 'silver',
      newPlanFeatures: {},
    });
    assert.equal(down.status, 'ineligible_review_required');

    assert.equal(
      classifyAddonForRenewal({
        isRecurring: true,
        billingCycle: 'monthly',
        cancelAtPeriodEnd: true,
        isActiveCatalogueItem: true,
        compatibleTiers: ['gold'],
        requiredEntitlements: ['printing.core'],
        grantedEntitlements: ['printing.exams.basic'],
        targetPlanSlug: 'gold',
        targetPlanFeatures: { 'printing.core': true },
      }),
      'skip_cancelled'
    );

    assert.equal(
      classifyAddonForRenewal({
        isRecurring: false,
        billingCycle: 'one_time',
        cancelAtPeriodEnd: false,
        isActiveCatalogueItem: true,
        compatibleTiers: ['gold'],
        requiredEntitlements: [],
        grantedEntitlements: ['printing.exams.basic'],
        targetPlanSlug: 'gold',
        targetPlanFeatures: {},
      }),
      'skip_one_time'
    );

    assert.equal(
      classifyAddonForRenewal({
        isRecurring: true,
        billingCycle: 'monthly',
        cancelAtPeriodEnd: false,
        isActiveCatalogueItem: true,
        compatibleTiers: ['gold'],
        requiredEntitlements: ['printing.core'],
        grantedEntitlements: ['printing.exams.basic'],
        targetPlanSlug: 'diamond',
        targetPlanFeatures: { 'printing.core': true, 'printing.exams.basic': true },
      }),
      'flag_included_in_plan'
    );

    assert.equal(
      classifyAddonForRenewal({
        isRecurring: true,
        billingCycle: 'monthly',
        cancelAtPeriodEnd: false,
        isActiveCatalogueItem: true,
        compatibleTiers: ['gold'],
        requiredEntitlements: ['printing.core'],
        grantedEntitlements: ['printing.exams.basic'],
        targetPlanSlug: 'silver',
        targetPlanFeatures: {},
      }),
      'flag_ineligible_on_plan'
    );
  });
});
