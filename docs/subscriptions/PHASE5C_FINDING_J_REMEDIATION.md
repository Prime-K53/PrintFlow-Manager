# Prime Books — Phase 5C: Finding J Remediation Report

**Date:** 2026-12-26  
**Scope:** Remediate Finding J (prepaid period loss during mid-period upgrade after early renewal) **only**. Findings A–I and K were **not** modified.  
**Release Status:** **`NO-GO`** *(PostgreSQL 16 multi-session verification remains `BLOCKED`, commercial pricing is unset, and multi-period upgrade pricing policy requires owner decision.)*

---

## 1. Before-Fix Reproduction (Finding J Confirmed)

Executed on unmodified code via an isolated in-memory PGlite server with disposable test-only plan prices (`Silver = MWK 50,000.00/mo`, `Gold = MWK 100,000.00/mo`, `Diamond = MWK 250,000.00/mo` — never applied to production):

| Step | Action | Invoice / Payment Ref | Dates (`periodStart` → `periodEnd`) | Amount / Credit | Plan & Entitlement (`inventory.advanced`) |
| --- | --- | --- | --- | --- | --- |
| 1 | New Silver subscription | `SUB-20261226-CAFFD1` / `P5C-REPRO-NEW-001` | `2026-12-26T17:43:10.314Z` → `2027-01-26T17:43:10.314Z` | `MWK 50,000.00` | `silver` (`false`) |
| 2 | Early renewal (Silver) | `SUB-20261226-FA97A8` / `P5C-REPRO-REN-002` | `2027-01-26T17:43:10.314Z` → `2027-02-26T17:43:10.314Z` | `MWK 50,000.00` | `silver` (`false`) — paid through `2027-02-26` |
| 3 | Upgrade quote (Gold) | `POST /api/subscriptions/upgrade-quote` (`200`) | Used future start `2027-01-26` → `2027-02-26` (`31` total / `31` clamped remaining days) | `targetCharge: 100000.00`, `unusedCredit: 50000.00`, `amountDue: 50000.00` | — |
| 4 | Upgrade invoice & payment (Gold) | `SUB-20261226-B09584` / `P5C-REPRO-UPG-003` | `2026-12-26T17:43:10.412Z` → **`2027-01-26T17:43:10.412Z`** *(expected no loss of `2027-02-26`)* | `subtotal: 100000.00`, `prorationCredit: 50000.00`, `total: 50000.00` | `gold` (`true`), **`31 days lost`** |

- **Total Paid:** `MWK 150,000.00` (`50k + 50k + 50k`).
- **Prepaid Value Erased:** `31 days` (`2027-01-26` → `2027-02-26`, worth `MWK 50,000.00`).
- **Root Cause:** Early renewal stacks `current_period_start` to the *future* (`old current_period_end`), leaving only a single window on `subscriptions` with no prepaid-cycle ledger. `calculateUpgradeProration()` clamped `remainingDays` to `totalDays` (crediting only 1 cycle), and `activateOrRenewSubscription()` unconditionally reset `periodStart = now` and `periodEnd = addCalendarMonths(now, monthsToAdd)` — silently overwriting the later paid-through date.

---

## 2. Billing Rule Analysis & Unresolved Owner Decision

Existing documentation (`docs/subscriptions/phase2-commercial-readiness-audit.md:238` and `tests/subscriptions/phase2b3-p0-hardening.test.ts:333-348`) establishes the upgrade rule **only** for a single running period (`current_period_start <= now < current_period_end`):
- Credit the unused fraction of the current period (`HALF_UP` exact integer-cent math).
- Charge 1 full cycle of the target plan.
- Anchor the upgraded cycle at `now` so credited days are never double-stacked.

**What is NOT established by existing rules or schema:** How to price or anchor an upgrade when **one or more prepaid renewal periods** are stacked beyond the current period.
- Simply keeping `current_period_end` while charging only `100k - 50k = 50k` would grant 2 months of Gold (`MWK 200k` value) for `MWK 150k` (an unapproved discount).
- Simply inventing a multi-period differential formula would violate the requirement not to invent commercial pricing policy.
- Keeping `current_period_start` unchanged on renewal without adding a prepaid-period ledger still under-credits because `calculateUpgradeProration` divides a single-month price across a multi-month span.

### Owner Commercial Decision Required Before Enabling Self-Service Prepaid-Period Upgrades

| Option | Behavior | Schema Impact |
| --- | --- | --- |
| **A (Active Safe Guard — Implemented)** | Fail closed (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) on self-service upgrade quote/invoice/activation while prepaid renewal time exists; direct to Platform Super Admin review. | None (no migration) |
| **B** | Upgrade immediately and charge the plan-price differential across *all* remaining days through `current_period_end` (preserving `current_period_end`). | Prepaid-period ledger / invoice reconstruction |
| **C** | Credit *all* prepaid unused value across stacked paid periods and reset to a new cycle from `now` (or extend Gold cycles if credit exceeds target price). | Prepaid-period ledger |
| **D** | Apply a non-prorated immediate tier switch for the current running period only, while leaving prepaid renewals as future-dated cycles. | Separate cycle queue table |

---

## 3. Smallest Safe Correction Applied

Because multi-period pricing is undecided, Phase 5C implements **fail-closed protection (Option A)** plus **stale/concurrent overwrite protection** across quote, invoice, and activation — preserving 100% of prepaid time with zero invented pricing and zero database migrations:

1. **Shared helper `hasPrepaidFuturePeriod(sub, now)`** (`src/server/services/subscriptionService.ts`): detects when `current_period_start > now` and `current_period_end > current_period_start`.
2. **Consistent quote guard** (`src/server/routes/subscriptionRoutes.ts`): `POST /api/subscriptions/upgrade-quote` rejects prepaid-renewal subscriptions with `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`, matching invoice creation and activation.
3. **Consistent invoice guard + period snapshot** (`src/server/services/subscriptionService.ts`, `createUpgradeProrationInvoice`): uses a single `now` timestamp for status derivation, prepaid check, and proration math; rejects prepaid-renewal upgrades with `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`; records `quotedAt`, `basePeriodStart`, and `basePeriodEnd` in existing `subscription_invoices.metadata` JSONB.
4. **Atomic activation & stale/concurrent overwrite guards** (`src/server/services/subscriptionService.ts`, `activateOrRenewSubscription` & `verifyManualPayment`):
   - Rejects `upgrade_proration` activation when `hasPrepaidFuturePeriod(...)` is true (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`).
   - Rejects `upgrade_proration` activation whenever `cur.current_period_end > periodEnd` (`409 UPGRADE_WOULD_SHORTEN_PAID_PERIOD`, protecting both stacked renewals and annual→monthly edge cases).
   - Passes `inv.metadata.basePeriodEnd` as `expectedPeriodEnd` from `verifyManualPayment`; rejects activation if `cur.current_period_end > expectedPeriodEnd` (`409 SUBSCRIPTION_PERIOD_CHANGED`).
   - All three rejections occur inside the `verifyManualPayment` transaction holding the `FOR UPDATE` subscription lock, atomically rolling back payment approval and invoice settlement so paid-through dates, invoice state, and Silver entitlements remain untouched.

---

## 4. Before-and-After Calculation Comparison

| Scenario | Before Phase 5C | After Phase 5C |
| --- | --- | --- |
| Single early renewal (`MWK 100k` paid through `2027-02-26`) → upgrade quote/invoice/pay | Quoted `50k` due, activated Gold through **`2027-01-26`** (**31 days / MWK 50k lost**) | Consistently blocked at quote, invoice & activation (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`); **`2027-02-26` preserved**, remains `silver` |
| Two early renewals (`MWK 150k` paid through `2027-03-26`) → upgrade | Would shorten to `2027-01-26` (**62 days / MWK 100k lost**) | Blocked (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`); **`2027-03-26` preserved** |
| Upgrade invoice issued *before* an intervening early renewal | Approving stale upgrade would overwrite `2027-02-26` back to `2027-01-26` | Rolled back atomically (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`); invoice & submission stay `pending_verification`; **`2027-02-26` preserved** |
| Normal mid-period upgrade (no early renewal) | Credits unused fraction of current cycle, anchors at `now` | Unchanged, plus `basePeriodStart`/`basePeriodEnd` recorded in `metadata` |
| Upgrade during `grace` period | `unusedCredit = 0.00`, full target charge, starts at `now` | Unchanged |
| Scheduled downgrade / cancellation with prepaid renewal | Preserves full `current_period_end` | Unchanged (verified by regression test) |

---

## 5. Exact Changed Files

- `src/server/services/subscriptionService.ts`
- `src/server/routes/subscriptionRoutes.ts`
- `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` *(new regression suite)*

Zero historical migrations modified. Zero frontend files modified. Zero unrelated findings (A–I, K) modified.
