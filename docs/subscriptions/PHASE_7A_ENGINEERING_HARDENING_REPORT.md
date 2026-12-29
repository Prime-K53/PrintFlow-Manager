# PrintFlow Manager — Phase 7A: Subscription Engineering Hardening Report

**Report Date:** 2026-12-29  
**Execution Mode:** Audit → Reuse → Implement → Test → Document  
**Final Verdict:** **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**  
**PostgreSQL 16 Verification:** **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`**  
**Commercial Production Readiness:** **`NOT PRODUCTION READY`** *(pricing, seller profile, durable storage, notifications, approved commercial decisions, and PG16 gates remain open)*

---

## 1. Executive Summary

Phase 7A resolved all seven outstanding application-layer engineering findings documented in `SUBSCRIPTION_MASTER_STATUS_AUDIT.md` (**Findings C, D, E, F, G, I, and K**), plus **reject-path symmetry for Finding H**, strictly reusing existing subscription architecture, helpers, schema (`0163`, `0170`–`0178`), and append-only audit trail.

No database migrations were added, no new dependencies were installed, no historical phase reports were overwritten, and no approved commercial pricing or plan entitlements were modified.

All **18/18** PGlite backend subscription suites (17 existing + 1 new Phase 7A regression suite), **4/4** frontend Vitest subscription suites (**49/49** tests), `tsc --noEmit`, and the production build passed locally.

---

## 2. Original Findings & Triage (A–K)

| Finding | Summary | Status Entering Phase 7A | Status After Phase 7A |
| --- | --- | --- | --- |
| **A** | PG16 CI workflow triggers & target version drift | Pre-resolved in code (minor label drift to `0177` vs `0178`) | **Unchanged — pre-resolved** *(PG16 label/target update deferred to PG16 verification phase)* |
| **B** | Missing PG16 concurrency scenarios (8–10) | Pre-resolved in code | **Unchanged — pre-resolved** *(execution `DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`)* |
| **C** | Rejected invoice excluded from platform overview outstanding KPI | **Confirmed OPEN** | **RESOLVED** |
| **D** | Platform lifecycle operations evaluated raw DB `cur.status` | **Confirmed OPEN** | **RESOLVED** |
| **E** | Entitlement preview (`usePreview`) checked raw `s.status === 'trial'` | **Confirmed OPEN** | **RESOLVED** |
| **F** | Platform overview counted expired admin overrides as active | **Confirmed OPEN** | **RESOLVED** |
| **G** | Billing admin re-grant retained stale `granted_by` / incomplete audit state | **Confirmed OPEN** | **RESOLVED** |
| **H** | Approve path missing `rowCount === 1` check | Approve path pre-resolved; **reject path lacked symmetry** | **RESOLVED** *(both approve and reject paths verified)* |
| **I** | No append-only audit event on payment evidence integrity failure | **Confirmed OPEN** | **RESOLVED** |
| **J** | Prepaid-period upgrade proration protection | Safe-guarded in Phase 5C (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) | **Unchanged — safe-guarded** *(long-term Option A/B/C/D owner policy still open)* |
| **K** | Raw `s.status` filtering, sorting, and active subscriber counting | **Confirmed OPEN** | **RESOLVED** |

---

## 3. Defects Fixed & Technical Implementation

### Shared Helpers Reused & Added (`src/server/services/subscriptionService.ts`)
Rather than introducing a second status engine or parallel audit mechanism, Phase 7A centralized shared evaluation helpers directly beside `deriveEffectiveSubscriptionStatus`:

- `ACTIVE_SUBSCRIBER_EFFECTIVE_STATUSES`: canonical set `{'trial', 'active', 'grace', 'pending_payment'}`.
- `deriveEffectiveStatusFromRow(row, now)`: derives effective subscription status from a raw SQL row via the existing `deriveEffectiveSubscriptionStatus`.
- `deriveEffectiveStatusSql(alias, nowParam)`: PostgreSQL expression mirror of `deriveEffectiveSubscriptionStatus` (parameterized `now` + `GRACE_PERIOD_DAYS`) used strictly for paginated SQL `WHERE` / `ORDER BY` parity.
- `isAdminOverrideExpired(expiresAt, now)`: canonical boundary check (`expiresAt <= now` is expired; malformed non-empty string fails closed as expired).
- `isAdminOverrideEffective(active, expiresAt, now)`: `Boolean(active) && !isAdminOverrideExpired(expiresAt, now)`.
- `countActiveSubscribersByPlan(tx, now)` & updated `countActiveSubscribersForPlan(tx, planId, now)`: evaluate rows via `deriveEffectiveStatusFromRow`.

### Finding-by-Finding Changes

1. **Finding C & Finding H (reject-path symmetry)** — `verifyManualPayment` & `getPlatformSubscriptionOverview`:
   - In the reject branch of `verifyManualPayment`, guarded against `inv.status === 'void' || inv.status === 'cancelled'` (`409 INVOICE_NOT_PAYABLE`), asserted `updInv.rowCount === 1` (otherwise throwing `409 INVOICE_STATE_CONFLICT` to roll back the payment update atomically), and recorded `invoiceStatus: 'rejected'` in `PAYMENT_REJECTED` audit `newState`.
   - In `getPlatformSubscriptionOverview`, included `'rejected'` invoices in `outstanding_total` (`IN ('open', 'pending_verification', 'rejected')`), added additive `rejectedCount` and `rejectedAmount` fields on `outstandingInvoices`, and aligned `totalCount = openCount + pendingVerificationCount + rejectedCount`.
   - Surfaced the rejected-invoice breakdown cleanly in `PlatformOverviewSection.tsx`.

2. **Finding D — Platform lifecycle operations**:
   - Updated all six lifecycle methods (`platformActivateSubscription`, `platformRenewSubscription`, `platformSuspendSubscription`, `platformReactivateSubscription`, `platformCancelSubscription`, `platformAssignSubscriptionPlan`) to evaluate `deriveEffectiveStatusFromRow(cur, now)` (with optional `now?: Date` on suspend/cancel/assign for deterministic boundary testing).
   - Recorded both derived `status: effective.status` and raw `storedStatus: cur.status` in `previousState` audit records.
   - Gated `trial_preview_plan_id` updates on `effective.status === 'trial'` inside `platformAssignSubscriptionPlan`.

3. **Finding E — Entitlement preview (`src/server/services/entitlements.ts`)**:
   - Changed `usePreview` from raw `s.status === 'trial'` to `derived.status === 'trial'` so unsynced expired trials drop preview-plan entitlements immediately.
   - Reused `isAdminOverrideExpired` from `subscriptionService.ts` for consistent override expiration semantics across entitlement resolution and platform reporting.

4. **Finding F — Expired admin override counting**:
   - Updated `getPlatformSubscriptionOverview` to select `s.admin_override_expires_at`, count `overrideActiveCount` exclusively via `isAdminOverrideEffective(...)`, and expose additive `overrideExpiredCount` in `totals`.
   - Updated `PlatformOverviewSection.tsx` and `PlatformTenantsSection.tsx` to display effective override state instead of raw `admin_override_active`.

5. **Finding G — Billing administrator re-grant audit attribution**:
   - In `setBillingAdmin`, locked the existing `company_billing_admins` row `FOR UPDATE`, updated `ON CONFLICT (company_id, user_id) DO UPDATE` to overwrite `granted_by` and `granted_at` when `EXCLUDED.is_active = TRUE` (while preserving them on revoke), and recorded structured `previousState` (`isActive`, `grantedBy`, `revokedBy` or `null`) and `newState` (`targetUserId`, `isActive`, `grantedBy`, `revokedBy`, `isRegrant`).

6. **Finding I — Payment evidence integrity failure audit event (`src/server/routes/subscriptionRoutes.ts`)**:
   - On both tenant (`GET /api/subscriptions/payments/:submissionId/evidence`) and platform (`GET /api/platform/payments/:submissionId/evidence`) evidence download handlers, emitted append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` (`entityType: 'stored_files'`, `entityId: evidence.fileId`) before returning `409 EVIDENCE_INTEGRITY_FAILURE`.
   - Logged safe metadata only (`submissionId`, `failureCategory: 'missing_file' | 'checksum_mismatch'`, `operation`, `expectedSha256Prefix`, `actualSha256Prefix`) — zero binary bytes, storage paths, original filenames, credentials, or PII.

7. **Finding K — Effective status filtering, sorting, and plan counting**:
   - `getPlatformSubscriptionOverview`: computed `planDistribution[].activeCount` and `trialCount` from the same `deriveEffectiveStatusFromRow` pass (removed raw `FILTER (WHERE s.status = ...)` counts).
   - `GET /api/platform/companies`: evaluated single `now = new Date()`, filtered and sorted using `deriveEffectiveStatusSql` with separate parameter arrays (preventing unused `$n` placeholders between count and data queries), selected `s.admin_override_expires_at`, and enriched rows additively with `effective_status` and `admin_override_is_effective`.
   - `GET /api/platform/plans`: switched active subscriber counts to `countActiveSubscribersByPlan(tx)`.
   - `PlatformTenantsSection.tsx`: rendered `row.effective_status ?? row.subscription_status` (desktop table and mobile cards) and `row.admin_override_is_effective ?? Boolean(row.admin_override_active)`.

---

## 4. Files Modified

- `src/server/services/subscriptionService.ts`
- `src/server/services/entitlements.ts`
- `src/server/routes/subscriptionRoutes.ts`
- `src/services/platformSubscriptionsApi.ts`
- `src/components/admin/platform/PlatformOverviewSection.tsx`
- `src/components/admin/platform/PlatformTenantsSection.tsx`
- `tests/subscriptions/phase7a-engineering-hardening.test.ts` *(new targeted regression suite)*
- `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` *(status reconciliation update)*
- `docs/subscriptions/PHASE_7A_ENGINEERING_HARDENING_REPORT.md` *(this report)*

---

## 5. Database & Migration Changes

**None.** All 7 findings were resolved cleanly at the application layer against the existing schema (`0163`, `0170`–`0178`). No `.sql` migrations were created, altered, or executed against any external database.

---

## 6. Targeted Regression Suite

New file: `tests/subscriptions/phase7a-engineering-hardening.test.ts` (7/7 checks **PASS**):

1. **Finding F:** `isAdminOverrideExpired` / `isAdminOverrideEffective` boundary semantics (future, exact boundary, past, null, malformed string).
2. **Finding C & H:** Rejected invoice KPI inclusion (`rejectedCount`, `rejectedAmount`, `totalCount`) and reject-path atomic rollback on concurrent state conflict (`409 INVOICE_STATE_CONFLICT`) + void/cancelled guard (`409 INVOICE_NOT_PAYABLE`).
3. **Finding D:** All platform lifecycle actions honor derived effective status and audit both `status` and `storedStatus`.
4. **Finding E:** Unsynced expired trials drop preview-plan entitlements (`usePreview` uses `derived.status === 'trial'`).
5. **Finding G:** Billing admin grant → revoke → re-grant updates `granted_by`/`granted_at` and writes accurate `previousState` / `newState` / `isRegrant` audit attribution.
6. **Finding I:** `PAYMENT_EVIDENCE_INTEGRITY_FAILED` emitted on both tenant and platform routes for checksum mismatch and missing file, `PAYMENT_EVIDENCE_VIEWED` skipped, and original filename / storage path / bytes never leaked.
7. **Finding F & K:** Overview override counts (`overrideActiveCount` vs `overrideExpiredCount`), `planDistribution` parity with totals, `countActiveSubscribersForPlan` / `countActiveSubscribersByPlan` parity, full SQL/JS `deriveEffectiveStatusSql` parity across seeded rows, and route-level `GET /api/platform/companies` filtering/sorting and `GET /api/platform/plans` counts.

*(Note: During suite authoring, test #6 was updated to store/delete test PDFs via `storeCompanyFile` and `deleteCompanyFile` from `fileVault.ts` so local vault path resolution matched production behavior.)*

---

## 7. Local Verification Results

All checks below were executed live on the current workspace state:

### Backend PGlite Suites — **18/18 PASS**
- `tests/subscriptions/phase7a-engineering-hardening.test.ts` — **PASS (7/7)**
- `tests/subscriptions/audit-findings-1-to-4.test.ts` — **PASS**
- `tests/subscriptions/batch1-fixes.test.ts` — **PASS**
- `tests/subscriptions/batch2-invoice-pdfs.test.ts` — **PASS**
- `tests/subscriptions/batch2b-seller-profile-and-snapshots.test.ts` — **PASS**
- `tests/subscriptions/billing-admin-delegation.test.ts` — **PASS**
- `tests/subscriptions/phase1-critical-hardening.test.ts` — **PASS**
- `tests/subscriptions/phase2-platform-admin.test.ts` — **PASS**
- `tests/subscriptions/phase2b1-payment-integrity.test.ts` — **PASS**
- `tests/subscriptions/phase2b2-1-reconciliation.test.ts` — **PASS**
- `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` — **PASS**
- `tests/subscriptions/phase2b3-p0-hardening.test.ts` — **PASS**
- `tests/subscriptions/phase5a-backend-gap-closure.test.ts` — **PASS**
- `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` — **PASS**
- `tests/subscriptions/phase6-launch-readiness.test.ts` — **PASS**
- `tests/subscriptions/repro-stale-silver-renewal-after-gold-upgrade.test.ts` — **PASS**
- `tests/subscriptions/stale-invoice-hardening.test.ts` — **PASS**
- `tests/subscriptions/subscription-phase1.test.ts` — **PASS**

### Frontend Vitest Suites — **4/4 Files, 49/49 Tests PASS**
- `src/components/subscription/TenantBillingPage.test.tsx` — **PASS (20/20)** *(pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test unchanged)*
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` — **PASS (23/23)**
- `src/context/EntitlementsContext.test.tsx` — **PASS (3/3)**
- `src/components/subscription/BillingAdminsPanel.test.tsx` — **PASS (3/3)**

### Type-Check & Build — **PASS**
- `lint_applet` (`tsc --noEmit`): **PASS** (exit 0, zero errors)
- `compile_applet` (production build): **PASS** (`Build succeeded - the applet is compiled`)

---

## 8. Deferred Verification Gates

Per Phase 7A constraints, PostgreSQL 16 CI and browser E2E suites were **not** executed:

| Suite | Status | Notes |
| --- | --- | --- |
| `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` (10 scenarios) | **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`** | Requires real multi-session PostgreSQL 16; also bump target version label from `'0176'` to `'0178'` in PG16 phase. |
| `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` (`0172`–`0178`) | **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`** | Requires real disposable PostgreSQL 16; update workflow step labels from `0172–0177` to `0172–0178`. |
| `tests/subscriptions/subscription-e2e.browser.ts` | **`DEFERRED — BROWSER E2E VERIFICATION`** | Requires Playwright Chromium binary. |

---

## 9. Security & Audit Safeguards Verified

- **Append-only integrity alerting:** Tampered or missing payment evidence emits `PAYMENT_EVIDENCE_INTEGRITY_FAILED` without streaming bytes, leaking storage paths/filenames, or logging `PAYMENT_EVIDENCE_VIEWED`.
- **Fail-closed override & status evaluation:** Malformed/past override expiry fails closed as expired; SQL and JS effective-status derivations match across all tested states.
- **Transactional reject-path rollback:** Conflicting or void/cancelled invoice state aborts payment rejection atomically with `409`.
- **Accurate delegation attribution:** Billing admin re-grant overwrites `granted_by` / `granted_at` and records full before/after actor state.

---

## 10. Remaining Limitations & Open Commercial Blockers

Phase 7A intentionally did **not** start Phase 7B or Phase 8. The following pre-existing items remain open before commercial launch:

- Real PostgreSQL 16 verification on current HEAD (`SUB-P0-01`).
- Commercial MWK plan pricing (`0.00` placeholders) and staging/production seller profile population (`SUB-P0-02`).
- Durable Supabase private bucket evidence storage verification & backup drill (`SUB-P0-03`).
- Automated lifecycle/payment notifications, standalone payment receipt PDF, refunds/reversals SOP, add-ons (`printing.exams.basic`), extra seats, Diamond quotes, and `PHASE5A_BUSINESS_DECISIONS.md` items 2–5 / Finding J long-term policy (Option A/B/C/D).
- Approved Decisions 3 (`finance.period_close`), 4 (Malawi tax terminology / MRA review), 5 (reseller permits UI), and 6 (historical read-only post-downgrade access).
- Minor pre-existing React `act(...)` test warning in `TenantBillingPage.test.tsx`.

---

## 11. Final Verdict

# **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**

All in-scope Phase 7A engineering defects (**Findings C, D, E, F, G, I, K**, plus **Finding H reject-path symmetry**) are fixed, regression-tested, type-checked, built, and documented. Proceed to the **PostgreSQL 16 Verification Phase** before initiating **Phase 7B (Commercial Launch Configuration)**.
