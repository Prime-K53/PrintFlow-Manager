# PrintFlow Manager — Phase 7C.2: Remaining Subscription Implementation & Commercial Readiness Report

**Date:** 2026-12-29  
**Phase:** 7C.2 — Remaining Subscription Implementation & Commercial Readiness  
**Verdict:** **`IMPLEMENTATION COMPLETE — WITH LIMITATIONS`**  
**Database Migrations Created / Executed:** **NONE** *(reused existing migrations `0163`, `0170`–`0180`; zero external DB writes)*  
**Real PostgreSQL 16 Acceptance:** **DEFERRED — NOT EXECUTED** *(Phase 7C.1 suites and safety gates preserved intact for final acceptance after subscription implementation is complete)*  
**Live External Services (SMTP / Supabase Storage / Playwright Chromium):** **NOT VERIFIED** *(unavailable in this container)*  
**Git / Commit Status:** **Uncommitted locally** *(no `.git` directory in this environment)*

> **Honest Readiness Statement:** This report does **not** claim production readiness, commercial launch readiness, verified external SMTP/storage delivery, Git commits/pushes, or PostgreSQL 16 acceptance. No Silver/Gold prices, seller legal details, bank/mobile-money accounts, statutory Malawi tax rates, Finding J options B/C/D, or Diamond maker-checker approval thresholds were invented.

---

## 1. Initial Audit Findings & Sources

Direct source inspection across `src/`, `db/migrations/`, `tests/`, and `docs/subscriptions/` (Phase 7A–7C.1 reports, `phase2b-commercial-decisions-register.md`, `PHASE5A_BUSINESS_DECISIONS.md`, and `PHASE5C_FINDING_J_REMEDIATION.md`) revealed:

1. **Decision 4 — US tax terminology still visible in UI & missing explicit status metadata:**
   - `src/components/views/TaxFormsView.tsx` still displayed `Vendor 1099 Summary`, `Vendor 1099-Style Disbursement Summary`, and `1099-Eligible` with no `pending_business_confirmation` / MRA disclaimer.
   - `src/components/modals/NewVendorModal.tsx` still displayed `Tax & 1099`, `Eligible for 1099 reporting`, `Track this vendor for year-end 1099 tax forms.`, and `1099 eligible`.
   - `src/components/views/HomeWorkflowView.tsx:704` still displayed `meta="941 · 940 · W-2 · 1099"`.
   - `src/server/routes/complianceRoutes.ts` exposed only `/reports/vendor-1099-summary` without a neutral alias or `taxComplianceStatus: 'pending_business_confirmation'`.
2. **Decision 5 — Reseller permits (`customers.reseller_permits`) incomplete UI gating, validation & lifecycle:**
   - `src/server/services/salesService.ts` (`listResellerPermits`) did **not** select `rp.created_at`, meaning Decision 6's `filterHistoricalRows(..., ['created_at', 'issued_at'])` could not accurately filter by record creation timestamp.
   - `createResellerPermit` lacked explicit input validation (empty `permitNumber`, `expiresAt < issuedAt`, cross-company customer check, and `409` duplicate mapping).
   - No permit revoke/reactivate endpoint existed to deactivate a certificate and re-synchronize `customers.is_tax_exempt`.
   - `src/components/views/CustomersView.tsx` called `commercialApi.listResellerPermits()` unconditionally (causing silent 403 calls on Silver/Gold), showed **Add Permit** even to non-Diamond and downgraded tenants, lacked a historical read-only banner, and omitted `Status` (`Active`/`Expired`/`Revoked`) and `Issued` columns.
3. **Operational Readiness (`evaluateCommercialReadiness`) gap:**
   - `evaluateCommercialReadiness()` in `src/server/services/subscriptionService.ts` did not include Phase 7B.3 SMTP notification readiness (`getSmtpProviderStatus()`), still cited `0172–0178` in `pg16_acceptance`, and did not explicitly surface `pending_business_confirmation` on `tax_compliance_confirmation`.
4. **Finding J Option A tenant guidance gap (`TenantPlansSection.tsx`):**
   - When `POST /api/subscriptions/upgrade-quote` returned `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`, the modal rendered a generic error alert without explaining that prepaid renewal periods are protected and Platform Administration review is required.
5. **Approved Decisions verified intact (not reimplemented):**
   - **Decision 1 (`printing.exams.basic`):** Excluded from Silver & Gold base (`subscription_addons` count = `0`); Diamond included.
   - **Decision 2 (`customer_advances.enterprise`):** Gold excluded from refunds/transfers; Diamond-only with permissions/approval/audit.
   - **Decision 3 (`finance.period_close`):** Silver year-end lock; Gold monthly soft/hard close & reopen; Diamond checklists & optional `period_reopen` approval (disabled by default until explicitly configured by a company admin).
   - **Decision 6:** Scoped historical read-only post-downgrade middleware (`requireEntitlementOrHistoricalRead`) intact and now verified on reseller permits with `created_at` projection.

---

## 2. Requirements Implemented in Phase 7C.2

1. **Decision 4 — Neutral Vendor Disbursement Terminology & `pending_business_confirmation` Visibility:**
   - Added backward-compatible neutral API alias `GET /api/reports/vendor-disbursement-summary` sharing the exact same handler, `requireEntitlement('tax.compliance')`, and `requirePermission('tax:read')` as `GET /api/reports/vendor-1099-summary` (preserved for existing callers and tests).
   - Added `taxComplianceStatus: 'pending_business_confirmation'` additively to `getVendor1099Summary` response without altering any tax math or inventing statutory rates/forms.
   - Localized UI labels across `TaxFormsView.tsx`, `NewVendorModal.tsx`, and `HomeWorkflowView.tsx` (`VAT · PAYE · Withholding`, `Vendor Disbursement Summary`, `Annual Vendor Disbursement Summary`, `Tax-Reportable`, `Tax & Reporting`, `Include in annual vendor tax summary`, `Reportable`).
   - Added an explicit `InlineAlert tone="warning"` inside `TaxFormsView.tsx` disclosing `pending_business_confirmation` and that statutory MRA form formats, thresholds, and filing rules are not yet confirmed.
   - Updated `src/services/complianceApi.ts` to call `/api/reports/vendor-disbursement-summary` while preserving the exported method signature.
2. **Decision 5 — Complete Reseller Permit Validation, Lifecycle, Audit & UI Gating (Diamond-Only + Historical Read-Only):**
   - `salesService.ts`:
     - Projected `rp.created_at::text AS created_at` (and `createdAt`) in `listResellerPermits` for accurate Decision 6 timestamp filtering.
     - Hardened `createResellerPermit`: validates positive integer `customerId` owned by `companyId` (`404 CUSTOMER_NOT_FOUND`), non-empty `permitNumber` ≤ 100 chars, valid `jurisdiction` ≤ 80 chars, ISO `YYYY-MM-DD` date checks, `expiresAt >= issuedAt` (`400 INVALID_PERMIT_DATES`), and maps PostgreSQL unique conflict `23505` to `409 DUPLICATE_RESELLER_PERMIT`.
     - Added `setResellerPermitActive()` (`FOR UPDATE` row lock, `RESELLER_PERMIT_REVOKED` / `RESELLER_PERMIT_REACTIVATED` immutable `audit_log` entries, and automatic sync of `customers.is_tax_exempt` based on remaining active, unexpired permits).
   - `salesRoutes.ts`: exposed `PATCH /reseller-permits/:permitId/status` inheriting `requireEntitlementOrHistoricalRead('customers.reseller_permits')` and `requirePermission('customers:write')`.
   - `commercialApi.ts`: added `issuedAt` to `createResellerPermit` and added `setResellerPermitActive(permitId, isActive, notes?)`.
   - `CustomersView.tsx`: integrated `useEntitlements()` safely (preserving standalone unit tests via `DEFAULT_UNMANAGED_CONTEXT`), skipped `listResellerPermits()` on non-entitled non-historical plans, added Diamond-only info alert and Decision 6 historical read-only warning banner, displayed `Status` (`Active`/`Expired`/`Revoked`), `Issued`, and `Expires` columns, added `Revoke` / `Reactivate` controls when entitled and authorized, and added `Issue Date` + `Notes` fields with client-side date validation to the Add Permit modal.
3. **Operational Readiness Integration (`notifications_smtp`, Tax Status, PG16 `0172–0180`):**
   - `subscriptionService.ts` (`evaluateCommercialReadiness`):
     - Added `notifications_smtp` using `getSmtpProviderStatus()` (zero secrets exposed): `blocked` (`blocking: true`) on explicit misconfiguration (`partialAuth || !portValid`); `pending_verification` (`blocking: false`) when unconfigured (`skipped_unconfigured` safe mode) or when env vars are set without live external delivery verification.
     - Updated `tax_compliance_confirmation` detail to explicitly state `pending_business_confirmation` and Decision 4 MRA review.
     - Updated `pg16_acceptance` detail from `0172–0178` to `0172–0180` (Phase 7C.1).
   - `platformSubscriptionsApi.ts`, `PlatformOverviewSection.tsx`, and `PlatformSubscriptionsDashboard.tsx`: added `'notifications'` category and `onJumpToNotifications` (`Open notifications`) action link.
4. **Finding J Option A Tenant Guidance (`TenantPlansSection.tsx`):**
   - Styled `PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` quote errors as a warning alert clearly explaining that stacked prepaid renewal periods are protected and directing the tenant to Platform Administration review (zero pricing invented, Option A preserved).

---

## 3. Files & Migrations Changed

### Modified Production Files
- `src/server/services/complianceService.ts`
- `src/server/routes/complianceRoutes.ts`
- `src/services/complianceApi.ts`
- `src/components/views/TaxFormsView.tsx`
- `src/components/modals/NewVendorModal.tsx`
- `src/components/views/HomeWorkflowView.tsx`
- `src/server/services/salesService.ts`
- `src/server/routes/salesRoutes.ts`
- `src/services/commercialApi.ts`
- `src/components/views/CustomersView.tsx`
- `src/server/services/subscriptionService.ts`
- `src/services/platformSubscriptionsApi.ts`
- `src/components/admin/platform/PlatformOverviewSection.tsx`
- `src/components/admin/platform/PlatformSubscriptionsDashboard.tsx`
- `src/components/subscription/TenantPlansSection.tsx`

### Added Tests & Documentation
- `tests/subscriptions/phase7c2-commercial-readiness.test.ts` *(new — 5 comprehensive PGlite/HTTP checks)*
- `docs/subscriptions/PHASE_7C_2_IMPLEMENTATION_REPORT.md` *(new)*
- `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` *(updated additively)*

### Migrations
- **Created / modified / executed:** **NONE**

---

## 4. Security & Commercial Controls Preserved

- **No invented commercial values:** Zero MWK plan prices, seller legal details, bank/mobile-money accounts, TPIN values, VAT/withholding rates, or Diamond approval thresholds were added.
- **No secret leakage:** `notifications_smtp` readiness exposes only status flags and missing env var names (verified in test that `SMTP_PASS` never appears in JSON output).
- **RBAC, RLS & tenant isolation preserved:** Cross-company customer ID (`404`) and cross-company permit status toggle (`404`) verified; Gold blocked (`403 ENTITLEMENT_REQUIRED`); downgraded Diamond → Gold retains scoped read-only `GET` with `X-Subscription-Access-Mode: historical_read_only` while blocking `POST` and `PATCH /status` with `403 HISTORICAL_READ_ONLY_AFTER_DOWNGRADE`.
- **Audit trail intact:** `RESELLER_PERMIT_ADDED`, `RESELLER_PERMIT_REVOKED`, and `RESELLER_PERMIT_REACTIVATED` write hash-chained entries to `audit_log`.
- **Phase 7C.1 PG16 test suites and `tests/helpers/pgTestSafety.ts` preserved completely intact.**

---

## 5. Exact Tests Executed & Results (Local Only)

### Backend PGlite / HTTP Suites (11/11 PASS, exit `0`)
| Suite | Result |
| --- | --- |
| `tests/subscriptions/phase7c2-commercial-readiness.test.ts` | **PASS (5/5 checks)** |
| `tests/subscriptions/phase7b1-commercial-configuration.test.ts` | **PASS (0–9)** |
| `tests/subscriptions/phase7b4-approved-commercial-workflows.test.ts` | **PASS (8/8)** |
| `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` | **PASS (0–10)** |
| `tests/subscriptions/phase7b3-operational-notifications.test.ts` | **PASS (0–7)** |
| `tests/subscriptions/phase7a-engineering-hardening.test.ts` | **PASS** |
| `tests/subscriptions/phase2b2-entitlement-enforcement.test.ts` | **PASS (11 tests)** |
| `tests/subscriptions/phase2b2-1-reconciliation.test.ts` | **PASS (6 tests)** |
| `tests/subscriptions/phase5c-prepaid-period-protection.test.ts` | **PASS (6/6)** |
| `tests/accounting/withholding.test.ts` | **PASS (3/3)** |
| `tests/commercial/commercial-financial.test.ts` | **PASS (8/8)** |

### Frontend Vitest Suites (6/6 Files, 56/56 Tests PASS, exit `0`)
- `src/components/views/CustomersView.compact.test.tsx` (2/2)
- `src/components/views/CustomersView.rename.test.tsx` (3/3)
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` (26/26)
- `src/components/admin/platform/PlatformNotificationsSection.test.tsx` (1/1)
- `src/components/subscription/TenantBillingPage.test.tsx` (20/20) *(pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test unchanged)*
- `src/context/EntitlementsContext.test.tsx` (4/4)

### TypeScript & Production Build
- `lint_applet` (`tsc --noEmit`): **PASS (0 errors)**
- `compile_applet` (Vite + esbuild): **PASS** (`Build succeeded - the applet is compiled`)

### Explicitly NOT Executed / Deferred
- **Real PostgreSQL 16 acceptance** (`phase2b2-migration-0172.pg.test.ts`, `phase2b1-payment-concurrency.pg.test.ts`, `phase7c1-pg16-workflows.pg.test.ts`): **DEFERRED — NOT EXECUTED** (no PG16 runtime in container; final PG16 acceptance runs after subscription implementation is complete).
- **Live SMTP email delivery:** **NOT VERIFIED** (no SMTP credentials).
- **Live private Supabase Storage bucket probe & restore drill:** **NOT VERIFIED** (no Supabase credentials/bucket).
- **Playwright Chromium browser E2E (`subscription-e2e.browser.ts`):** **NOT EXECUTED** (Chromium unavailable).

---

## 6. Business Decisions Still Requiring Owner Confirmation

1. **Approved MWK plan pricing** (`PHASE5A_BUSINESS_DECISIONS.md` #1) — Silver & Gold monthly/annual rates, Diamond quote confirmation.
2. **Seller legal identity, TPIN, bank & mobile-money details** (`platform_seller_profiles`).
3. **Malawi tax treatment & MRA compliance review** (Decision 4, `pending_business_confirmation`).
4. **Finding J multi-period prepaid upgrade pricing policy** (`PHASE5C_FINDING_J_REMEDIATION.md` Options A/B/C/D; Option A safe guard remains active).
5. **Diamond `period_reopen` approval policy** (mandatory approval counts, thresholds, or sign-off roles if defaults are desired).
6. **Phase 5A open policy items #2–#8:** grace-period renewal anchor, rejected payment ref reuse, self-service cancellation undo, custom billing cycles, 60-day price-change notice/grandfathering, extra-seat & `printing.exams.basic` add-on SKU pricing, and Diamond quotation workflow.
7. **Legacy jurisdiction default:** `salesService.ts` retains `'ZRA'` default on `createResellerPermit` when omitted because existing commercial/migration tests assert `'ZRA'`; confirm before changing jurisdiction default to `'MRA'`.

---

## 7. Remaining Work & Recommended Next Phase

1. **External Staging Infrastructure Phase:** Provision staging PostgreSQL 16 (disposable test DB), private Supabase Storage bucket, and SMTP credentials, then run:
   - All 3 Phase 7C.1 `.pg.test.ts` suites with `REQUIRE_TEST_POSTGRES=1` and `TEST_POSTGRES_DISPOSABLE_CONFIRMED=true`.
   - `POST /api/platform/storage-readiness/probe` + upload/download/checksum/restore drill.
   - Real SMTP test email send & delivery check.
   - Playwright browser E2E (`subscription-e2e.browser.ts`).
2. **Owner Commercial Configuration Phase:** Enter approved MWK prices, seller legal/bank details, MRA tax confirmation, and sign off open policy items above.
3. **Post-Launch Expansion (Phase 8):** Add-on SKU/billing (`printing.exams.basic`), self-service extra seats, Diamond quotation workflow, standalone payment receipt PDF, 60-day price-change scheduling, controlled subscription refunds/reversals, and automated payment gateway integration.
4. **Minor Repo Hygiene:** Commit a root lockfile (`pnpm-lock.yaml` or `package-lock.json`) or update `.github/workflows/ci.yml` line 25 (`pnpm install --frozen-lockfile`), and note `.git` is absent locally so changes remain uncommitted.

---

## Final Verdict

# **`IMPLEMENTATION COMPLETE — WITH LIMITATIONS`**
