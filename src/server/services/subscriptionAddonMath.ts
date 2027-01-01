/**
 * Pure math & eligibility helpers for subscription add-ons.
 * Zero DB/network dependencies so unit tests run directly with `node:test`.
 * All monetary arithmetic uses exact BigInt minor units (cents) with HALF_UP rounding.
 */

export type AddonType = 'seats' | 'storage' | 'ai_allowance' | 'ocr_allowance' | 'module';
export type AddonBillingPeriod = 'monthly' | 'annual' | 'one_time' | 'both';
export type AddonBillingCycle = 'monthly' | 'annual' | 'one_time';
export type AddonPlanChangeStatus = 'included_review_required' | 'ineligible_review_required';

export const ADDON_TYPES: readonly AddonType[] = [
  'seats',
  'storage',
  'ai_allowance',
  'ocr_allowance',
  'module',
] as const;

export const ADDON_BILLING_PERIODS: readonly AddonBillingPeriod[] = [
  'monthly',
  'annual',
  'one_time',
  'both',
] as const;

export const ADDON_SLUG_REGEX = /^[a-z0-9][a-z0-9._-]{1,62}[a-z0-9]$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function parseExactMoneyCents(value: string | number | bigint | null | undefined): bigint {
  if (value === null || value === undefined || value === '') return 0n;
  if (typeof value === 'bigint') return value;
  const raw = String(value).trim();
  const match = raw.match(/^(-)?(\d+)(?:\.(\d{1,2}))?$/);
  if (!match) {
    throw new Error(`Invalid monetary amount: ${raw}`);
  }
  const sign = match[1] ? -1n : 1n;
  const whole = BigInt(match[2]);
  const fracStr = (match[3] ?? '').padEnd(2, '0');
  return sign * (whole * 100n + BigInt(fracStr));
}

export function formatExactMoneyCents(cents: bigint): string {
  const neg = cents < 0n;
  const abs = neg ? -cents : cents;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new Error('Division by zero in proration rounding');
  const neg = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const q = absNum / absDen;
  const r = absNum % absDen;
  const rounded = r * 2n >= absDen ? q + 1n : q;
  return neg ? -rounded : rounded;
}

export function isValidAddonSlug(slug: string): boolean {
  const normalized = String(slug || '').trim().toLowerCase();
  return ADDON_SLUG_REGEX.test(normalized);
}

export function allowedCyclesForBillingPeriod(billingPeriod: AddonBillingPeriod): AddonBillingCycle[] {
  switch (billingPeriod) {
    case 'monthly':
      return ['monthly'];
    case 'annual':
      return ['annual'];
    case 'one_time':
      return ['one_time'];
    case 'both':
    default:
      return ['monthly', 'annual'];
  }
}

export interface AddonProrationInput {
  unitPrice: string | number;
  quantity: number;
  billingCycle: AddonBillingCycle;
  periodStart: Date;
  periodEnd: Date;
  now?: Date;
}

export interface AddonProrationResult {
  totalDays: number;
  remainingDays: number;
  unitPrice: string;
  quantity: number;
  fullPeriodAmount: string;
  proratedAmount: string;
  isProrated: boolean;
}

/**
 * Exact BigInt HALF_UP proration matching `calculateUpgradeProration`:
 * - One-time add-ons are never prorated (full unitPrice * quantity).
 * - Recurring add-ons charge `remainingDays / totalDays` of the period amount,
 *   clamped to [0, totalDays].
 */
export function calculateAddonProration(input: AddonProrationInput): AddonProrationResult {
  const qty = Math.max(1, Math.floor(Number(input.quantity || 1)));
  const unitCents = parseExactMoneyCents(input.unitPrice);
  if (unitCents < 0n) {
    throw new Error('Add-on unit price cannot be negative');
  }
  const fullCents = unitCents * BigInt(qty);

  if (input.billingCycle === 'one_time') {
    return {
      totalDays: 0,
      remainingDays: 0,
      unitPrice: formatExactMoneyCents(unitCents),
      quantity: qty,
      fullPeriodAmount: formatExactMoneyCents(fullCents),
      proratedAmount: formatExactMoneyCents(fullCents),
      isProrated: false,
    };
  }

  const now = input.now ?? new Date();
  const totalDays = Math.max(
    1,
    Math.round((input.periodEnd.getTime() - input.periodStart.getTime()) / MS_PER_DAY)
  );
  const rawRemaining = Math.ceil((input.periodEnd.getTime() - now.getTime()) / MS_PER_DAY);
  const remainingDays = Math.max(0, Math.min(totalDays, rawRemaining));
  const proratedCents = divRoundHalfUp(fullCents * BigInt(remainingDays), BigInt(totalDays));

  return {
    totalDays,
    remainingDays,
    unitPrice: formatExactMoneyCents(unitCents),
    quantity: qty,
    fullPeriodAmount: formatExactMoneyCents(fullCents),
    proratedAmount: formatExactMoneyCents(proratedCents),
    isProrated: remainingDays < totalDays,
  };
}

export interface AddonEligibilityInput {
  addon: {
    slug: string;
    isActive: boolean;
    retiredAt?: string | null;
    compatibleTiers: string[];
    requiredEntitlements: string[];
    grantedEntitlements: string[];
    allowMultiple: boolean;
    billingPeriod: AddonBillingPeriod;
  };
  planSlug: string;
  planFeatures: Record<string, boolean> | Set<string>;
  subscriptionStatus: string;
  activeAddonSlugs: Set<string>;
  billingCycle?: AddonBillingCycle;
}

export interface AddonEligibilityResult {
  allowed: boolean;
  code?: string;
  reason?: string;
  includedInPlan: boolean;
  missingPrerequisites: string[];
  alreadyActive: boolean;
}

function hasFeature(features: Record<string, boolean> | Set<string>, key: string): boolean {
  if (features instanceof Set) return features.has(key);
  return features[key] === true;
}

export function isAddonIncludedInPlan(
  grantedEntitlements: string[],
  planFeatures: Record<string, boolean> | Set<string>
): boolean {
  if (!Array.isArray(grantedEntitlements) || grantedEntitlements.length === 0) return false;
  return grantedEntitlements.every(key => hasFeature(planFeatures, key));
}

export function evaluateAddonEligibilityForSubscription(
  input: AddonEligibilityInput
): AddonEligibilityResult {
  const planSlug = String(input.planSlug || '').trim().toLowerCase();
  const compatible = input.addon.compatibleTiers.map(t => String(t).trim().toLowerCase());
  const missingPrerequisites = input.addon.requiredEntitlements.filter(
    key => !hasFeature(input.planFeatures, key)
  );
  const includedInPlan = isAddonIncludedInPlan(input.addon.grantedEntitlements, input.planFeatures);
  const alreadyActive = input.activeAddonSlugs.has(input.addon.slug.toLowerCase());

  if (!input.addon.isActive || input.addon.retiredAt) {
    return {
      allowed: false,
      code: 'ADDON_RETIRED',
      reason: 'This add-on has been retired and is no longer available for new purchases.',
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  if (input.billingCycle) {
    const allowedCycles = allowedCyclesForBillingPeriod(input.addon.billingPeriod);
    if (!allowedCycles.includes(input.billingCycle)) {
      return {
        allowed: false,
        code: 'INVALID_ADDON_BILLING_CYCLE',
        reason: `This add-on only supports ${allowedCycles.join(' or ')} billing.`,
        includedInPlan,
        missingPrerequisites,
        alreadyActive,
      };
    }
  }

  if (input.subscriptionStatus !== 'active') {
    return {
      allowed: false,
      code: 'SUBSCRIPTION_NOT_ACTIVE',
      reason: 'An active paid subscription is required before purchasing add-ons.',
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  if (includedInPlan) {
    return {
      allowed: false,
      code: 'ADDON_ALREADY_INCLUDED_IN_PLAN',
      reason: 'This add-on’s features are already included in your current plan.',
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  if (compatible.length > 0 && !compatible.includes(planSlug)) {
    return {
      allowed: false,
      code: 'ADDON_INELIGIBLE_FOR_PLAN',
      reason: `This add-on is not eligible on the ${planSlug} plan (eligible: ${compatible.join(', ')}).`,
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  if (missingPrerequisites.length > 0) {
    return {
      allowed: false,
      code: 'ADDON_MISSING_PREREQUISITES',
      reason: `Requires plan feature(s): ${missingPrerequisites.join(', ')}.`,
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  if (alreadyActive && !input.addon.allowMultiple) {
    return {
      allowed: false,
      code: 'ADDON_ALREADY_ACTIVE',
      reason: 'This add-on is already active on your subscription.',
      includedInPlan,
      missingPrerequisites,
      alreadyActive,
    };
  }

  return {
    allowed: true,
    includedInPlan,
    missingPrerequisites,
    alreadyActive,
  };
}

/**
 * Classifies an active tenant add-on after a plan change (upgrade or downgrade).
 * Never guesses auto-refund, auto-credit, or forced mid-period termination:
 * returns explicit review flags awaiting approved commercial policy (Decision #5).
 */
export function classifyAddonForPlanChange(input: {
  compatibleTiers: string[];
  requiredEntitlements: string[];
  grantedEntitlements: string[];
  newPlanSlug: string;
  newPlanFeatures: Record<string, boolean> | Set<string>;
}): { status: AddonPlanChangeStatus | null; note: string | null } {
  const planSlug = String(input.newPlanSlug || '').trim().toLowerCase();
  const compatible = input.compatibleTiers.map(t => String(t).trim().toLowerCase());

  if (isAddonIncludedInPlan(input.grantedEntitlements, input.newPlanFeatures)) {
    return {
      status: 'included_review_required',
      note: `All granted features are now included in the ${planSlug} plan. Commercial policy review required (credit, keep until period end, or cancel at renewal).`,
    };
  }

  const tierIneligible = compatible.length > 0 && !compatible.includes(planSlug);
  const missingReq = input.requiredEntitlements.filter(
    key => !hasFeature(input.newPlanFeatures, key)
  );
  if (tierIneligible || missingReq.length > 0) {
    const reasons: string[] = [];
    if (tierIneligible) {
      reasons.push(`not eligible on ${planSlug} (eligible: ${compatible.join(', ')})`);
    }
    if (missingReq.length > 0) {
      reasons.push(`missing prerequisites: ${missingReq.join(', ')}`);
    }
    return {
      status: 'ineligible_review_required',
      note: `Add-on is ${reasons.join('; ')}. Commercial policy review required before renewal.`,
    };
  }

  return { status: null, note: null };
}

export type RenewalAddonDisposition =
  | 'include'
  | 'skip_cancelled'
  | 'skip_retired'
  | 'skip_one_time'
  | 'flag_included_in_plan'
  | 'flag_ineligible_on_plan';

export function classifyAddonForRenewal(input: {
  isRecurring: boolean;
  billingCycle: string | null;
  cancelAtPeriodEnd: boolean;
  isActiveCatalogueItem: boolean;
  retiredAt?: string | null;
  compatibleTiers: string[];
  requiredEntitlements: string[];
  grantedEntitlements: string[];
  targetPlanSlug: string;
  targetPlanFeatures: Record<string, boolean> | Set<string>;
}): RenewalAddonDisposition {
  if (!input.isRecurring || input.billingCycle === 'one_time') return 'skip_one_time';
  if (input.cancelAtPeriodEnd) return 'skip_cancelled';
  if (!input.isActiveCatalogueItem || input.retiredAt) return 'skip_retired';

  const planChange = classifyAddonForPlanChange({
    compatibleTiers: input.compatibleTiers,
    requiredEntitlements: input.requiredEntitlements,
    grantedEntitlements: input.grantedEntitlements,
    newPlanSlug: input.targetPlanSlug,
    newPlanFeatures: input.targetPlanFeatures,
  });
  if (planChange.status === 'included_review_required') return 'flag_included_in_plan';
  if (planChange.status === 'ineligible_review_required') return 'flag_ineligible_on_plan';
  return 'include';
}
