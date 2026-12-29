# PrintFlow Manager — Phase 7B.2: Durable Private Payment Infrastructure Report

**Phase:** 7B.2 — Durable Private Payment Infrastructure  
**Date:** 2026-12-29  
**Execution Mode:** Preserve Existing Work → Audit → Implement → Test → Document  
**Database Migrations Added / Executed:** **NONE** (reused existing `stored_files`, `subscription_payment_submissions`, and `subscription_audit_events` schema)  
**Repository / Commit Status:** `.git` directory is not present in this workspace container — changes remain local and uncommitted; no commit SHA is available.  
**Report Path:** `docs/subscriptions/PHASE_7B_2_PAYMENT_INFRASTRUCTURE_REPORT.md`  
**Verdict:** **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**

> **Durability & Verification Notice:** This phase hardens the private payment-evidence storage layer, upload validation, error classification, readiness evaluation, and non-destructive consistency diagnostics. Real Supabase Storage credentials and private bucket infrastructure are **not** configured in this container, so live remote bucket durability is **not verified** here. Do not treat this report as `PRODUCTION READY`, `PAYMENT INFRASTRUCTURE VERIFIED`, or `COMMERCIAL LAUNCH READY`.

---

## 1. Initial Audit Findings

Before editing any files, `.git` was confirmed absent and both `docs/subscriptions/PHASE_7A_ENGINEERING_HARDENING_REPORT.md` and `docs/subscriptions/PHASE_7B_1_COMMERCIAL_CONFIGURATION_REPORT.md` were preserved intact. Inspection of `src/server/services/fileVault.ts`, `src/server/routes/subscriptionRoutes.ts`, `src/server/services/subscriptionService.ts`, `src/server/config.ts`, and `.env.example` identified the following concrete gaps:

1. **Client MIME type trusted without magic-byte verification:** `POST /api/subscriptions/payments/evidence` checked only `ALLOWED_EVIDENCE_TYPES.has(req.body.contentType)`, allowing spoofed uploads (e.g., arbitrary script or executable bytes labeled `image/png` or `application/pdf`).
2. **Base64 validation gap:** `Buffer.from(contentBase64, 'base64')` silently accepted malformed characters rather than rejecting invalid encoding cleanly.
3. **Original filename leaked into `storage_key`:** Upload keys used `subscription-evidence/${companyId}/${uuid}-${safeName}`, while `fileVault.ts` flattened keys via `path.basename(...)` — dropping the prefix and retaining original filename metadata in the object key.
4. **No timeouts or provider-outage classification:** `loadCompanyFileBuffer` returned `null` identically for missing objects, missing Supabase credentials, invalid credentials (`401`/`403`), network outages, and timeouts, causing evidence routes to misclassify remote outages as `missing_file` (`409 EVIDENCE_INTEGRITY_FAILURE`).
5. **Quota check ran after writing file bytes:** `POST /api/subscriptions/payments/evidence` wrote the object to storage before checking `assertStorageQuota`, causing unnecessary writes on quota rejection.
6. **No granular storage readiness state machine or live private-bucket probe:** `checkStorageHealth` returned only `ok | warning | error | not_configured` and did not distinguish `credentials_missing`, `credentials_invalid`, `provider_unavailable`, `private_access_invalid`, `configured_unverified`, or `verified_operational`.
7. **No read-only orphan/consistency inspection:** There was no non-destructive diagnostic tool to detect missing metadata objects, checksum mismatches, or aged unreferenced local files.
8. **Bug caught during Phase 7B.2 testing & fixed in the same turn:** An initial backtracking base64 regex caused a `RangeError: Maximum call stack size exceeded` on >10 MB uploads; replaced with an O(n) flat character-class check plus pre-decode encoded-size check. A PostgreSQL `SELECT DISTINCT ... ORDER BY` mismatch in `inspectEvidenceStorageConsistency` (`42P10`) was also fixed immediately.

---

## 2. Existing Infrastructure Reused

- **Storage Vault:** Reused `src/server/services/fileVault.ts` (`storeCompanyFile`, `loadCompanyFileBuffer`, `deleteCompanyFile`, `verifyBufferSha256`, `createSignedCompanyFileUrl`, `migrateLocalFilesToSupabase`, `checkStorageHealth`) — no competing storage service added.
- **Database Schema & RLS:** Reused `stored_files` (`0006`, `FORCE ROW LEVEL SECURITY` scoped by `company_id`), `subscription_payment_submissions`, and append-only `subscription_audit_events` (`trg_sub_audit_immutable`).
- **Evidence Routes & Authorization:** Reused `POST /api/subscriptions/payments/evidence`, `GET /api/subscriptions/payments/:submissionId/evidence` (company billing authority scoped to `auth.companyId`), and `GET /api/platform/payments/:submissionId/evidence` (platform-admin RBAC).
- **Commercial Readiness & Admin UI:** Reused `evaluateCommercialReadiness` and `PlatformOverviewSection.tsx` (adding on-click controls inside the existing `Commercial configuration readiness` panel without redesigning layouts or adding automatic fetches that would disturb existing dashboard tests).
- **Phase 7A & Phase 7B.1 work preserved unchanged** (all Phase 7A integrity audit behaviors and Phase 7B.1 commercial configuration features remain intact).

---

## 3. Storage Backend & Actual Durability Characteristics

- **Configured Backend Support:** Existing Supabase Storage private bucket integration (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_STORAGE_BUCKET`, kept strictly distinct from optional `SUPABASE_PUBLIC_CATALOG_BUCKET`) with company-scoped object paths (`company_${companyId}/${opaqueKey}`).
- **Local Fallback:** When Supabase Storage variables are absent, `fileVault.ts` writes atomically (`tmp` + `fsync` + `rename`, mode `0600`/`0700`) into `PMS_ATTACHMENTS_DIR` (`.data/attachments`).
- **Actual Durability in This Container:** **Non-durable (`not_configured` / local ephemeral disk).** Local container disk is **not** durable across restarts or multi-instance deployments, and the readiness evaluator explicitly marks `durable: false` and `productionReady: false` in this mode.
- **Credentials Handling:** All provider credentials are read solely from server-side environment variables (`src/server/config.ts`), never hardcoded, never logged, and never exposed in API responses.

---

## 4. Upload, Retrieval & Integrity Controls Implemented

- **Strict upload validation (`validateEvidenceUploadPayload` in `fileVault.ts`):**
  - Rejects missing/oversized/control-char filenames (`INVALID_EVIDENCE_NAME`).
  - Restricts MIME types to `application/pdf`, `image/png`, `image/jpeg`, `image/webp` (`INVALID_EVIDENCE_TYPE`).
  - Enforces O(n) non-backtracking base64 validation (`INVALID_EVIDENCE_ENCODING`), pre-decode 10 MB cap (`EVIDENCE_FILE_TOO_LARGE` `413`), and non-empty payload check (`EMPTY_EVIDENCE_FILE`).
  - Validates actual **magic-byte file signatures** (`%PDF-`, PNG 8-byte header, JPEG `FF D8 FF`, WebP `RIFF...WEBP`) and requires exact match with declared MIME (`INVALID_EVIDENCE_SIGNATURE` / `EVIDENCE_MIME_MISMATCH`).
- **Opaque object keys & path safety:**
  - New uploads use `buildOpaqueEvidenceStorageKey(contentType)` (`${crypto.randomUUID()}.${ext}`), keeping original filenames completely out of `storage_key` and object paths.
  - Display names are stripped of path separators and control characters via `sanitizeEvidenceDisplayName` and used strictly for sanitized `Content-Disposition: attachment; filename="..."` responses.
  - `resolveLocalFilePath` continues enforcing `path.resolve` + trailing `path.sep` confinement.
- **Pre-write quota & idempotent retry:**
  - `assertStorageQuota` runs **before** storing object bytes (and is re-checked atomically inside the DB insert transaction).
  - Optional `Idempotency-Key` header deduplicates retried uploads by `(company_id, created_by, sha256_hex, content_type, size_bytes)` returning `200` with `idempotentReplay: true` without creating duplicate DB rows or orphan files.
- **Retrieval & constant-time integrity checks:**
  - Both tenant and platform evidence GET routes call `loadCompanyFileResult`, verify byte length AND constant-time `verifyBufferSha256`, preserve `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`, and omit `originalName` from `PAYMENT_EVIDENCE_VIEWED` audit events and stdout logs.
  - Response JSON on upload omits `storage_key` and `storage_kind`.
  - Phase 7A integrity-failure behavior is fully preserved (`409 EVIDENCE_INTEGRITY_FAILURE`, append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` audit event, zero `PAYMENT_EVIDENCE_VIEWED` emitted, zero raw bytes/paths leaked).

---

## 5. Recovery & Failure-Handling Behaviour

- **Typed storage errors & timeouts (`StorageVaultError`, `withStorageTimeout`):**
  - Supabase upload/download/cleanup/probe calls enforce a configurable timeout (default `15_000ms`), returning `504 STORAGE_TIMEOUT` on expiry.
  - Provider errors classify cleanly into `credentials_invalid` (`503 STORAGE_CREDENTIALS_INVALID`), `provider_unavailable` (`503 STORAGE_UNAVAILABLE`), `credentials_missing` (`503 STORAGE_NOT_CONFIGURED`), `timeout` (`504 STORAGE_TIMEOUT`), or `missing` (`409 EVIDENCE_INTEGRITY_FAILURE`).
- **Outage vs missing-file separation:**
  - On `loadCompanyFileResult` returning `status: 'unavailable'`, evidence GET routes record `PAYMENT_EVIDENCE_INTEGRITY_FAILED` with the exact safe `failureCategory` (`provider_unavailable` / `timeout` / `credentials_invalid` / `credentials_missing` / `io_error`) and return `503`/`504` rather than falsely claiming `missing_file`.
- **Metadata write failure rollback:**
  - If quota check or DB insert fails after object write, the uploaded object is deleted in the `catch` block (`deleteCompanyFile`), preventing orphan objects on disk/bucket.
- **Non-destructive consistency inspection (`inspectEvidenceStorageConsistency`):**
  - Read-only / `dryRun: true` diagnostic scanning `stored_files` linked to `subscription_payment_submissions` for missing objects, optional SHA-256 mismatches, provider errors, and aged unreferenced local files (default `minOrphanAgeMs = 24h`, skips `.tmp.` entries).
  - Returns opaque counts and file IDs only (never original filenames or filesystem paths) and **never deletes** any file or database record.

---

## 6. Access-Control Findings

- **Preserved approved access model:**
  - `POST /api/subscriptions/payments/evidence` and `GET /api/subscriptions/payments/:submissionId/evidence` enforce `requireAuth`, `rejectCrossCompanyParams`, `requireBillingAuthority()`, and `company_id = $1` RLS scoping. (Note: tenant evidence retrieval is retained because existing approved billing-authority model and Phase 5A/7A tests explicitly verify it; platform admins retrieve via `GET /api/platform/payments/:submissionId/evidence`.)
  - Cross-company attachment returns `403 EVIDENCE_FILE_UNAUTHORIZED`; cross-company retrieval returns `404 SUBMISSION_NOT_FOUND` without disclosing object keys or existence.
  - `GET /api/platform/storage-readiness` and `POST /api/platform/storage-readiness/probe` sit behind `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)`.
- **Anonymous & non-billing access:** Verified `401` (anonymous) and `403` (tenant user hitting platform storage readiness routes).

---

## 7. Configuration & Operational Readiness

- **`evaluateStorageReadiness(config, opts)`** evaluates 7 explicit states without exposing secrets or inferring live verification from environment variables alone:
  - `not_configured` (no Supabase vars; local disk is ephemeral)
  - `credentials_missing` (partial Supabase vars or invalid `SUPABASE_URL`)
  - `private_access_invalid` (private bucket equals public catalogue bucket, OR live probe sees `public: true`)
  - `credentials_invalid` (provider rejected auth `401`/`403`)
  - `provider_unavailable` (provider error / timeout)
  - `configured_unverified` (all vars present, live probe not yet passed)
  - `verified_operational` (only after live metadata-only `getBucket` probe confirms `public === false`)
- **Platform Admin Endpoints & UI:**
  - `GET /api/platform/storage-readiness` (`?includeConsistency=1&verifyChecksums=1` optional dry-run inspection)
  - `POST /api/platform/storage-readiness/probe` (safe metadata-only bucket privacy probe; records append-only `STORAGE_READINESS_PROBED` audit event)
  - Integrated into `evaluateCommercialReadiness` (`evidence_storage` check) and exposed on-click inside `PlatformOverviewSection.tsx` (`Check storage` and `Verify bucket access` buttons).
- **Non-prod compatibility preserved:** In local dev/PGlite where Supabase vars are unset, `evidence_storage` remains `pending_verification` (non-blocking) so Phase 7B.1's `configuration_ready_pending_verification` test contract continues to hold, while explicit misconfigurations (`private_access_invalid`, `credentials_missing`, `credentials_invalid`, `provider_unavailable`) and production missing directories block readiness strictly.

---

## 8. Files Changed & Migrations

### Modified Production Files
- `src/server/services/fileVault.ts`
- `src/server/routes/subscriptionRoutes.ts`
- `src/server/services/subscriptionService.ts`
- `src/services/platformSubscriptionsApi.ts`
- `src/components/admin/platform/PlatformOverviewSection.tsx`

### Added / Updated Tests
- `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` *(new)*
- `src/components/admin/platform/PlatformSubscriptionsDashboard.test.tsx` *(1 new targeted test appended)*

### Documentation
- `docs/subscriptions/PHASE_7B_2_PAYMENT_INFRASTRUCTURE_REPORT.md` *(new)*
- `docs/subscriptions/SUBSCRIPTION_MASTER_STATUS_AUDIT.md` *(updated additively)*

### Migrations
- **Created / modified / executed:** **NONE**

---

## 9. Exact Tests Executed & Results

### A. Phase 7B.2 Backend Suite (Unit + PGlite + HTTP)
- `tests/subscriptions/phase7b2-payment-infrastructure.test.ts` — **PASS (all sections: `PASS 0`–`PASS 10`, exit `0`)**
  - Covers PDF/PNG/JPEG/WebP magic-byte validation, spoofed MIME, invalid signature, bad base64, empty, >10 MB (zero stack overflow), opaque key & path traversal sanitization; injectable adapter outage/credentials/timeout/missing classification; all 7 storage readiness states; RBAC (`401`/`403`) & cross-company isolation (`404`/`403`); upload hiding `storage_key`/`storage_kind`; idempotent retry; quota rollback orphan cleanup; tamper detection (`409` + audit, zero leak); missing remote credentials (`503`, NOT misclassified as `missing_file`); dry-run consistency inspector detecting mismatch & aged orphan without deleting; and fail-closed audited platform readiness/probe endpoints.

### B. Full Existing Non-PG16 Backend Subscription Sweep — **19/19 PASS (exit `0`)**
- `phase7b1-commercial-configuration.test.ts` — PASS
- `phase7a-engineering-hardening.test.ts` — PASS
- `phase2b3-p0-hardening.test.ts` — PASS
- `phase2b1-payment-integrity.test.ts` — PASS
- `phase5a-backend-gap-closure.test.ts` — PASS
- `batch2b-seller-profile-and-snapshots.test.ts` — PASS
- `stale-invoice-hardening.test.ts` — PASS
- `audit-findings-1-to-4.test.ts` — PASS
- `batch1-fixes.test.ts` — PASS
- `batch2-invoice-pdfs.test.ts` — PASS
- `billing-admin-delegation.test.ts` — PASS
- `phase1-critical-hardening.test.ts` — PASS
- `phase2-platform-admin.test.ts` — PASS
- `phase2b2-1-reconciliation.test.ts` — PASS
- `phase2b2-entitlement-enforcement.test.ts` — PASS
- `phase5c-prepaid-period-protection.test.ts` — PASS
- `phase6-launch-readiness.test.ts` — PASS
- `repro-stale-silver-renewal-after-gold-upgrade.test.ts` — PASS
- `subscription-phase1.test.ts` — PASS

*(Total backend PGlite suites passing: **20/20**.)*

### C. Frontend Vitest Suites — **4/4 Files, 52/52 Tests PASS**
- `TenantBillingPage.test.tsx`, `PlatformSubscriptionsDashboard.test.tsx` (now 26 tests, incl. new Phase 7B.2 storage readiness UI test), `EntitlementsContext.test.tsx`, `BillingAdminsPanel.test.tsx` *(pre-existing React `act(...)` stderr warning in `SubscriptionEnforcementBanner` test unchanged).*

### D. Typecheck & Production Build
- `tsc --noEmit` (`lint_applet`) — **PASS**
- `compile_applet` — **PASS** (`Build succeeded - the applet is compiled`)

### E. Suites NOT Executed / Deferred
- `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` — **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`**
- `tests/subscriptions/phase2b2-migration-0172.pg.test.ts` — **`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`**
- `tests/subscriptions/subscription-e2e.browser.ts` — **NOT EXECUTED** (Chromium unavailable in container)
- **Live Supabase Storage probe against a real private staging bucket** — **NOT EXECUTED** (credentials/bucket unavailable in container)

---

## 10. Verified Locally

- Upload magic-byte enforcement, linear base64 validation, 10 MB limit, opaque UUID object keys, and path traversal confinement.
- Typed outage/timeout/credential-error classification separating provider failures (`503`/`504`) from missing/tampered files (`409`).
- Constant-time SHA-256 + byte-length verification, append-only `PAYMENT_EVIDENCE_INTEGRITY_FAILED` and `STORAGE_READINESS_PROBED` audit events, and zero leakage of keys/paths/raw bytes in responses.
- Quota-exceeded rollback cleanup and idempotent retry deduplication.
- Non-destructive dry-run consistency inspection (`dryRun: true`) identifying checksum mismatches and aged unreferenced local files without deleting anything.
- 7-state readiness state machine and platform-admin UI controls (`Check storage`, `Verify bucket access`).

---

## 11. Still Requires Real Provider Infrastructure or Staging Credentials

- Setting `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and private `SUPABASE_STORAGE_BUCKET` (distinct from any `SUPABASE_PUBLIC_CATALOG_BUCKET`) in controlled staging/production secrets.
- Confirming the real bucket is `public = false` via `POST /api/platform/storage-readiness/probe` and verifying RLS/storage policies block anonymous/cross-tenant access.
- Running an end-to-end staging upload → download → SHA-256 read-back → backup/restore drill against the real durable bucket.
- Verifying any existing local `.data/attachments` files (if any) via `migrateLocalFilesToSupabase({ dryRun: true })` before cutover.

---

## 12. Remaining Commercial Launch Blockers

1. Real approved MWK Silver/Gold prices and Diamond quotation-only sign-off (`Phase 7B.1`).
2. Real platform seller legal identity, address, contact details, TPIN, and bank/mobile-money instructions.
3. Malawi tax treatment confirmation (`pending_business_confirmation`) & Decision 4 localization/MRA review.
4. Live staging verification of durable private Supabase Storage bucket & backup/restore drill.
5. Deferred real PostgreSQL 16 verification (`DEFERRED — POSTGRESQL 16 VERIFICATION PHASE`) and Playwright browser E2E execution.
6. Automated notifications, payment receipt PDF, Decision 3 (`finance.period_close`), Decision 6 (historical read-only post-downgrade), add-ons, and Finding J long-term policy (Option A/B/C/D).

---

## Final Verdict

# **`IMPLEMENTATION COMPLETE — LOCAL VERIFICATION PASSED`**
