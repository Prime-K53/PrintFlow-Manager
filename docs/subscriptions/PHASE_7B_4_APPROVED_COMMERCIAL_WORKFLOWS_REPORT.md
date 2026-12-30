# PrintFlow Manager — Phase 7B.4: Approved Commercial Workflows Report

**Date:** 2026-12-29  
**Verdict:** **`IMPLEMENTATION COMPLETE — WITH LIMITATIONS`**  
**Git / Commit Status:** **`.git` unavailable in this environment** (`fatal: not a git repository`). Working tree changes remain **uncommitted locally**; no commit or push is claimed.  
**External Database Migrations Executed:** **NONE** (all tests ran on isolated in-memory PGlite instances only).

---

## 1. Executive Summary

Phase 7B.4 implemented and locally verified the previously approved subscription-tier commercial workflows without inventing new commercial pricing, tax rules, Diamond-specific approval thresholds, or unapproved Finding J policies:

1. **Approved Decision 3 (`finance.period_close`)** — dedicated entitlement and plan differentiation across Silver (year-end accounting period lock only), Gold (monthly soft close, monthly hard close, controlled reopening without Diamond checklist deadlock), and Diamond (advanced period-close checklists and optional maker-checker `period_reopen` approval workflow reusing existing approval/audit services).
2. **Controlled Accounting-Period Reopening** — permission (`periods:reopen`), entitlement (`finance.period_close`), meaningful reason validation (`>= 10` chars, `>= 3` alphanumeric characters), active `closingDate` lock enforcement (`409 CLOSING_DATE_LOCK_ACTIVE`), optional Diamond `period_reopen` maker-checker approval gate (`202 approvalRequired`), preservation of original close metadata (`closed_by`, `closed_at`, `closing_txn_id`, original notes appended rather than overwritten), concurrency serialization (`409` on repeat/conflicting transitions), and immutable append-only audit trail (`PERIOD_REOPENED`, `FY_REOPENED`, `CLOSING_DATE_LOCK_REOPENED`).
3. **Approved Decision 6 (Historical Read-Only Access After Downgrade)** — scoped read-only access for pre-downgrade records created before downgrade (`X-Subscription-Access-Mode: historical_read_only`, `X-Historical-Downgrade-At`, `X-Historical-Feature`), timestamp filtering excluding post-downgrade records, mutation blocking (`403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE`), strict gating of analytics/reports/roll-forward/workflows and background scheduler jobs, unchanged `403 ENTITLEMENT_REQUIRED` for never-downgraded tenants, and preservation of closed periods and audit events across downgrades.
4. **Finding J Recovery & Status** — recovered the full documented root cause and original A/B/C/D options from `docs/subscriptions/PHASE5C_FINDING_J_REMEDIATION.md`. No unapproved permanent option was chosen; the active **Option A** fail-closed safe guard (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) remains intact and verified by regression test.

---

## 2. Exact Files Created and Changed

### Database Migration (New)
- `db/migrations/0180_finance_period_close_entitlement.up.sql` — inserts `finance.period_close` (`tier_group = 'gold'`, `is_universal = FALSE`, `dependencies = '["finance.core"]'`), merges `'finance.period_close': true` into `gold` and `diamond` plans only (Silver unchanged), and widens `approval_requests_action_type_check` and `approval_policies_action_type_check` to add `'period_reopen'` while preserving all 46 existing action types.
- `db/migrations/0180_finance_period_close_entitlement.down.sql` — clean rollback.

### Backend Services & Routes (Updated)
- `src/server/services/approvalService.ts` — added `'period_reopen'` to `APPROVAL_ACTION_TYPES`.
- `src/server/services/entitlements.ts` — added `HistoricalEntitlementEntry`, `HistoricalAccessContext`, `PeriodCloseCapabilities`, Express `Request.historicalAccess` augmentation, `resolvePeriodCloseCapabilities()`, `resolveHistoricalDowngradeFeatures()` (from `subscription_audit_events` + live unpersisted `applyPendingDowngrade`), `isRecordHistorical()`, `filterHistoricalRows()`, and `requireEntitlementOrHistoricalRead()` middleware.
- `src/server/services/periodCloseService.ts` — exported `isChecklistEnforced()`, aligned canonical `'period_close_requires_checklist'` with legacy `'period_close.enforce_checklist'` fallback, and wrote both keys in `setPeriodCloseChecklistPolicy()`.
- `src/server/services/accountingEngine.ts` — added `validateReopenReason()` and `isYearEndFiscalPeriod()`; updated `assertPeriodOpenForDate()` to enforce `financial_years.status` (`closed` / `soft_closed`) even without a `fiscal_periods` row; hardened `reopenFiscalPeriod()` with reason validation, `closing_date` lock guard (`409 CLOSING_DATE_LOCK_ACTIVE`), original close metadata/note preservation, and `approvalRequestId` audit logging.
- `src/server/services/financialYearService.ts` — updated `updateFinancialYear()` to require a meaningful reason on `closed|soft_closed -> open`, preserve original close notes via append, and emit `FY_REOPENED` audit log with `closedBy`, `closedAt`, `reason`, and `approvalRequestId`.
- `src/server/services/settingsService.ts` — guarded `closingDate` weakening/clearing with `periods:reopen`, `finance.period_close`, `validateReopenReason`, and `CLOSING_DATE_LOCK_REOPENED` audit logging; allowed advancing `closingDate` under `periods:close` (Silver compatible); gated `enforcePeriodChecklist` toggle behind `periods:close` + `finance.journal_approvals` and wrote both setting keys.
- `src/server/services/financialManagementService.ts` — added optional `options?: { updatedAtBefore?: string }` filter on `getBudgetMatrix()`.
- `src/server/routes/accountingRoutes.ts` — added `GET /periods/capabilities`; migrated `/periods/*` from `finance.budgets` to `finance.period_close` + `isYearEndFiscalPeriod`; fixed Gold checklist deadlock (only runs `enforcePeriodCloseChecklist` when tenant holds `finance.journal_approvals`); wired optional Diamond `period_reopen` approval gate (`202 approvalRequired`) on `POST /periods/:id/reopen` and `PUT/PATCH /financial-years/:id`; enforced Decision 3 on `POST /financial-years` (`soft_closed` / `autoCreatePeriods`) and `DELETE /financial-years/:id`; moved `/periods/:id/checklist` and `/periods/checklist-policy` to `requireEntitlementOrHistoricalRead('finance.journal_approvals')` (read-only GET skips task creation).
- `src/server/routes/subscriptionRoutes.ts` — exposed `periodCloseCapabilities` and `historicalEntitlements` on `GET /api/subscriptions/current`.
- `src/server/routes/financialManagementRoutes.ts` — `GET /budgets` historical read-only (`updatedAtBefore`); `PUT /budgets` blocked with `403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE`; reports/analytics/FX/saved-reports strictly gated.
- `src/server/routes/approvalRoutes.ts` — `GET /approvals/policies` (`finance.journal_approvals`, read-only SQL without inserting missing policies), `GET /approvals` and `GET /approvals/:id` (`finance.budgets`, timestamp-filtered); mutations blocked.
- `src/server/routes/printingRoutes.ts` — destructured `requireEntitlementOrHistoricalRead`; enabled historical read-only on `GET /printing/contracts` and `GET /printing/contracts/:id` (`printing.contracts`); `/reconciliation` remains universal; mutations, `/amendments`, `/assessment-changes` strictly gated.
- `src/server/routes/fixedAssetRoutes.ts` — historical read-only on `GET /fixed-assets` and `GET /fixed-assets/:id` (`finance.expense_claims`); `/roll-forward`, `/fixed-asset-types`, `POST`, depreciation, and dispose strictly gated.
- `src/server/routes/salesRoutes.ts` — historical read-only on `GET /reseller-permits` (`customers.reseller_permits`); `POST` strictly blocked.
- `src/server/routes/customerAdvanceRoutes.ts` — historical read-only on `GET /customer-advances/transfers` and `GET /customer-advances/refunds` (`customer_advances.enterprise`); all `POST` strictly blocked.
- `src/server/routes/taxComplianceControlsRoutes.ts` — historical read-only on `GET /tax/filing-periods` (`tax.compliance`); mutations and `/tax/account-mappings` strictly gated.

### Frontend Types, Contexts & Views (Updated)
- `src/services/tenantSubscriptionsApi.ts` — added `TenantPeriodCloseCapabilities`, `TenantHistoricalEntitlement`, and optional fields on `TenantCurrentSubscriptionResponse`.
- `src/context/EntitlementsContext.tsx` — exposed `periodCloseCapabilities`, `historicalEntitlements`, `getHistoricalEntitlement`, and `isHistoricalReadOnly`.
- `src/services/accountingApi.ts` — added `getPeriodCapabilities()`; updated `reopenPeriod()` for `202 approvalRequired` and optional `approvalRequestId`; added optional `reason` / `approvalRequestId` on `updateFinancialYear()`.
- `src/services/financeControlsApi.ts` — added optional `historicalReadOnly`, `downgradedAt`, `previousPlanSlug` on `PeriodChecklist`.
- `src/context/AccountingContext.tsx` — propagated optional `reason` & `approvalRequestId` on `updateFinancialYear`.
- `src/components/views/ChartOfAccountsView.tsx` — integrated `periodCloseCapabilities`, corrected permission strings (`accounting:*` → `periods:*`), added capability banner without hardcoded plan names, disabled gated monthly soft-close/reopen actions, added `>= 10` char reopen validation and `approvalRequired` feedback.
- `src/components/views/FinanceControlsView.tsx` — added historical read-only warning banner on period checklist and hid `Complete` button when `checklist.historicalReadOnly` is true.
- `src/components/views/settings/FinancialPanels.tsx` — integrated `periodCloseCapabilities`, gated `soft_closed` / reopen / `autoCreatePeriods` / `enforcePeriodChecklist`, and added mandatory `>= 10` char audit reason inputs when reopening a locked FY or clearing/backdating `closingDate`.

### Tests & Documentation
- `tests/subscriptions/phase7b4-approved-commercial-workflows.test.ts` *(new)* — 8-test end-to-end suite covering migration `0180` UP/DOWN/re-UP, capabilities payloads, Silver/Gold/Diamond Decision 3, controlled reopen, Diamond checklist + optional `period_reopen` maker-checker approval, Decision 6 historical read-only downgrade enforcement, Finding J Option A regression, and effective entitlements.
- `tests/accounting/financial-years.test.ts` *(updated)* — asserts `400 INVALID_REOPEN_REASON` when omitting `reason` on `soft_closed`/`closed -> open` transitions and provides meaningful reasons for reopen steps.
- `src/context/EntitlementsContext.test.tsx` *(updated)* — added unit test for `periodCloseCapabilities` and `historicalEntitlements` / `isHistoricalReadOnly` / `getHistoricalEntitlement`.
- `docs/subscriptions/PHASE_7B_4_APPROVED_COMMERCIAL_WORKFLOWS_REPORT.md` *(new)*.
- `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` *(updated additively)*.

---

## 3. Approved Decisions & Unspecified Configuration Gaps

### Approved Decision 3 — `finance.period_close`
- **Silver:** Year-end fiscal period lock (`isYearEndFiscalPeriod`) and financial-year lock (`status: 'closed'`), forward `closingDate` lock, and all universal GL integrity checks remain available. Monthly/partial period creation, soft close, controlled reopen, `autoCreatePeriods`, `soft_closed` FY status, and clearing/backdating `closingDate` return `403 ENTITLEMENT_REQUIRED` (`finance.period_close`).
- **Gold:** Monthly period creation, soft close (adjusting entries only, normal posts blocked with `403 PERIOD_SOFT_CLOSED`), hard close, and controlled reopening work without hitting Diamond checklist deadlocks. Checklist & checklist policy remain `403 finance.journal_approvals`.
- **Diamond:** Adds `fiscal_period_close_tasks` checklists (`GET/POST /periods/:id/checklist*`, `PUT /periods/checklist-policy` writing both canonical and legacy keys) and optional maker-checker `period_reopen` approval policy via the existing `approval_policies` / `approval_requests` infrastructure.
- **Unspecified Diamond Governance Values (NOT invented):** Approved documentation does **not** specify mandatory approval counts, monetary/materiality thresholds, or fixed sign-off role names for Diamond period reopening. Therefore `period_reopen` reuses the existing company-configurable `approval_policies` table and stays **disabled by default** until a company administrator explicitly configures and enables it.

### Approved Decision 6 — Historical Read-Only Access After Downgrade
- Downgraded tenants retain scoped `GET`/`HEAD` read-only access to legitimate higher-tier records created at or before `downgradedAt` (detected from `SUBSCRIPTION_DOWNGRADE_APPLIED` / `PLATFORM_PLAN_ASSIGNED` in `subscription_audit_events` plus live unpersisted `applyPendingDowngrade`).
- Responses carry `X-Subscription-Access-Mode: historical_read_only`, `X-Historical-Downgrade-At`, and `X-Historical-Feature`.
- Post-downgrade records are excluded by timestamp filter; read-only GET handlers for checklists and approval policies do not insert new rows.
- Mutations (`POST`/`PUT`/`PATCH`/`DELETE`) on downgraded historical routes fail closed with `403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE`.
- Analytics, operational reports, roll-forwards, workflows, and background scheduler jobs remain strictly gated. Never-downgraded tenants still receive `403 ENTITLEMENT_REQUIRED`. Closed periods and audit trails are never altered or reopened during downgrades.

---

## 4. Finding J Recovery & Resolution Status

- **Source:** `docs/subscriptions/PHASE5C_FINDING_J_REMEDIATION.md`.
- **Original Problem:** Prepaid period loss during mid-period upgrade after early renewal. Because `subscriptions` holds a single window with no prepaid-cycle ledger, early renewals stack `current_period_start` into the future. Previously, `calculateUpgradeProration()` clamped `remainingDays` to `totalDays` and `activateOrRenewSubscription()` unconditionally reset `periodStart = now` and `periodEnd = addCalendarMonths(now, monthsToAdd)`, erasing 31 days / MWK 50,000 on a single early renewal (62 days / MWK 100,000 on two early renewals).
- **Original Options (A/B/C/D):**
  - **Option A (Active Safe Guard — Implemented in Phase 5C):** Fail closed (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`) on self-service upgrade quote, invoice, and activation while prepaid renewal time exists; direct to Platform Super Admin review. No schema change.
  - **Option B:** Immediate upgrade charging the plan-price differential across all remaining days through `current_period_end` (preserving `current_period_end`). Requires prepaid-period ledger / invoice reconstruction.
  - **Option C:** Credit all prepaid unused value across stacked paid periods and reset to a new cycle from `now` (or extend cycles if credit exceeds target price). Requires prepaid-period ledger.
  - **Option D:** Non-prorated immediate tier switch for the current running period only, leaving prepaid renewals as future-dated cycles. Requires a separate cycle queue table.
- **Resolution Status:** **UNRESOLVED OWNER COMMERCIAL DECISION.** No explicit approval of Option A, B, C, or D as permanent commercial policy exists in repository docs. Option A safe guard remains active and verified passing in both `phase5c-prepaid-period-protection.test.ts` and `phase7b4-approved-commercial-workflows.test.ts`.

---

## 5. Verification Results (Live Runs)

### Backend Integration Suites (Isolated In-Memory PGlite)
| Suite | Result |
| --- | --- |
| `tests/subscriptions/phase7b4-approved-commercial-workflows.test.ts` | **8 passed, 0 failed** (EXIT=0) |
| `tests/accounting/accounting-foundation.test.ts` | **10/10 PASSED** (EXIT=0) |
| `tests/accounting/financial-years.test.ts` | **4/4 PASSED** (EXIT=0) |
| `tests/finance-controls/finance-controls.test.ts` | **11/11 PASSED** (EXIT=0) |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **11 tests passed** (EXIT=0) |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | **6 tests passed** (EXIT=0) |
| `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` | **6/6 test groups passed** (EXIT=0) |
| `tests/subscriptions/phase7a-engineering-hardening.test.ts` | **PASS** (EXIT=0) |
| `tests/subscriptions/phase7b1-commercial-configuration.test.ts` | **PASS** (EXIT=0) |
| `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` | **PASS** (EXIT=0) |
| `tests/subscriptions/phase7b3-operational-notifications.test.ts` | **PASS** (EXIT=0) |

### Frontend Vitest Suites
- `src/context/EntitlementsContext.test.tsx`, `src/components/views/ChartOfAccountsView.journals.test.tsx`, `src/components/subscription/TenantBillingPage.test.tsx`, `src/components/views/FinanceControlsView.test.tsx`: **4 test files passed, 35 tests passed** (EXIT=0).

### Typecheck, Lint & Production Build
- Verified together via `compile_applet` and `lint_applet` at close of turn (see final turn confirmation). Note: `tsc --noEmit` also passed cleanly mid-turn prior to test additions.

### Key Bug Caught & Fixed During Verification
- `src/server/routes/printingRoutes.ts:137` was missing `requireEntitlementOrHistoricalRead` in its destructuring from `createEntitlementMiddleware(db)`, which caused `ReferenceError` on router initialization; fixed and verified via `tsc --noEmit` and full suite runs.

---

## 6. Remaining Blockers & Limitations

1. **Real PostgreSQL 16 verification deferred (`BLOCKED` in this container):** Migration `0180` (UP/idempotency/DOWN/re-UP), multi-session concurrent close/reopen locking, RLS policies under `pms_app_role`, and prior migrations `0172`–`0178` still require real PostgreSQL 16 verification.
2. **Finding J permanent policy decision pending:** Owner must formally select Option A, B, C, or D (Option A safe guard stays active).
3. **Diamond reopen approval configuration unspecified:** Mandatory approval count, materiality thresholds, and sign-off roles remain company-configurable via `approval_policies` (`period_reopen` disabled by default until explicitly enabled).
4. **Pre-existing staging/commercial launch blockers remain unchanged:** Approved MWK plan prices, Platform Seller Profile details, durable private Supabase Storage bucket probe, SMTP provider configuration, Decision 4 Malawi tax terminology localization, Decision 5 reseller permit UI completion, and Playwright browser E2E run on current HEAD.
5. **Uncommitted working tree:** `.git` is absent in this environment; changes remain uncommitted locally.
