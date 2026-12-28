# Prime Books — Phase 5B: Independent Verification Report

**Date:** 2026-12-26  
**Phase:** 5B (Read-Only Independent Verification)  
**Scope:** Subscription module (`src/server/services/subscriptionService.ts`, `src/server/services/entitlements.ts`, `src/server/routes/subscriptionRoutes.ts`, migrations `0163` and `0170`–`0176`, test suites, and CI workflows).  
**Modifications Made to Application Code / Migrations / Tests:** **NONE** (strictly read-only verification).

---

## 1. Critical Defect Verification Matrix

Each previously reported critical defect category was re-verified directly against current source code, database migrations, and an isolated in-memory PGlite end-to-end lifecycle probe (not from prior completion summaries).

| # | Critical Defect Area | Current Status | Direct Code / Migration / Probe Evidence |
| --- | --- | --- | --- |
| 1 | Unpaid elevation through scheduled downgrades | **VERIFIED FIXED** | `evaluatePlanTransitionEligibility` blocks higher `sortOrder`, higher monthly/annual price, extra entitlements, quote-only, inactive, and same-plan targets. Both `resolveCompanyEntitlements` (`src/server/services/entitlements.ts:277-304`) and `syncSubscriptionLifecycleStatus` re-validate eligibility at apply time. Probe step 9 confirmed Gold stays active before `pending_change_effective_at` and switches to Silver (denying `inventory.advanced`) after. |
| 2 | Quote-only and inactive-plan bypasses | **VERIFIED FIXED** | Enforced across `new`, `renewal`, `upgrade_proration`, `downgrade`, and `scheduled_downgrade_apply` (`src/server/services/subscriptionService.ts:1564-1572`, `1648-1656`). Platform routes (`activate`, `renew`, `reactivate`, `assign-plan`) require explicit `allowQuoteOnly: true` plus mandatory reason (`>= 3` chars). Probe step 18 confirmed Diamond self-service upgrade rejected. |
| 3 | Revoked billing administrator authority | **VERIFIED FIXED** | `isBillingAdmin` (`src/server/services/subscriptionService.ts:2422-2442`) checks `company_billing_admins.is_active = TRUE`, `revoked_at IS NULL`, active/unrevoked/unexpired `company_memberships`, and `users.is_active = TRUE` on every request via `requireBillingAuthority` (`src/server/services/entitlements.ts:727-754`). Probe step 15 confirmed `GET /api/subscriptions/invoices` shifted immediately from `200` to `403` upon revocation. (Minor re-grant metadata gap noted in Finding G.) |
| 4 | Tenant isolation | **VERIFIED FIXED** | Cross-company reads return `404` for own-tenant invoice detail and payment evidence (`probe step 12`). Platform routes sit behind `router.use('/platform', requireAuth, csrfProtection, requirePlatformAdmin)` (`src/server/routes/subscriptionRoutes.ts:977`), returning `403` to non-platform tenants (`probe step 12`). Migration `0174` enforces `app_rls_allowed(company_id)` `WITH CHECK` on `subscriptions`. |
| 5 | Duplicate payment verification and activation | **VERIFIED FIXED (Single-Node) / BLOCKED (PG16)** | Global lock order (`#0 advisory -> #1 invoice -> #2 submission -> #3 subscription`), partial unique indexes `uq_sub_pay_one_pending_per_invoice`, `uq_sub_pay_one_approved_per_invoice`, `uq_sub_pay_company_idempotency` (`0170`), `idempotency_request_hash` (`0171`), `uq_sub_pay_normalized_ref` (`0163`), and `uq_sub_invoice_upgrade_idempotency` (`0173`). Probe steps 4 & 6 confirmed rejected-ref reuse blocked (`409 DUPLICATE_PAYMENT_REFERENCE`) and duplicate approval returns `idempotentReplay: true` without double-extending `current_period_end`. Real multi-connection PG16 verification remains **BLOCKED** (see `PHASE5B_POSTGRESQL_CONCURRENCY_REPORT.md`). |
| 6 | Suspended and expired subscription restrictions | **PARTIALLY VERIFIED (See Findings D, E, K)** | Tenant invoice creation (`subscriptionService.ts:1549`, `1638`), manual payment submission, trial switching, downgrade scheduling, and cancellation reject suspended subscriptions. Payment approval rejects suspended subscriptions (`subscriptionService.ts:2330-2339`). Expiration transitions cleanly from `grace` (writable) to `read_only` (`probe step 11`). However, raw DB `status` checks remain in several platform lifecycle methods (Finding D), platform list/count queries (Finding K), and `usePreview` for expired trials (Finding E). |
| 7 | Administrative override authorization | **VERIFIED FIXED (See Finding F)** | Platform override routes require `requirePlatformAdmin` + `csrfProtection` + mandatory reason + `withPlatformAdminIdempotency` (`src/server/routes/subscriptionRoutes.ts:1483-1532`). Dedicated override columns (`0175`) preserve `last_activation_source = 'platform_override'`, never fabricating payments. Probe step 13 confirmed timed expiry neutralization at read time (`maxUsers: 15 -> 10`). Stale `overrideActiveCount` metric noted in Finding F. |
| 8 | Audit trail integrity | **VERIFIED FIXED (See Finding I)** | `subscription_audit_events` enforces append-only immutability via `trg_sub_audit_immutable` (`0163`), `FORCE ROW LEVEL SECURITY`, and `app_rls_allowed(company_id)`. Probe step 17 confirmed `DELETE` on `subscription_audit_events` is blocked by DB trigger. `PAYMENT_EVIDENCE_VIEWED` is logged only after SHA-256 verification succeeds (`subscriptionRoutes.ts:1710-1724`). No separate tamper-failure event is emitted (Finding I). |

---

## 2. Isolated End-to-End Lifecycle Verification Probe

An isolated temporary script executed against an in-memory PGlite instance (via `startTestServer()`, disposable test-only prices seeded solely inside the ephemeral memory DB, script removed immediately after execution; zero changes to `.data/pms-pg` or repo files).

| Step | Lifecycle Scenario | Result | Observed Evidence |
| --- | --- | --- | --- |
| 1 | Trial start | **PASS** | `status=trial, plan=gold, writable=true` |
| 2 | Pending payment guard | **PASS** | `submission=1` left `statusRemains=trial` (never activated early) |
| 3 | Payment rejection + overview sum | **FINDING C** | Rejection succeeded; `outstandingInvoices` returned `{"currency":"MWK","openCount":0,"pendingVerificationCount":0,"totalCount":0,"outstandingAmount":"0.00"}`, excluding the rejected MWK 50,000 invoice |
| 4 | Rejected reference reuse blocked | **PASS** | Lowercased reference blocked by global unique index (`409 DUPLICATE_PAYMENT_REFERENCE`) |
| 5 | Resubmit & approve → Silver active | **PASS** | `plan=silver`, Gold entitlement `inventory.advanced=false` |
| 6 | Duplicate approval idempotency | **PASS** | `idempotentReplay=true`, `currentPeriodEnd` unchanged |
| 7 | Renewal | **PASS** | `currentPeriodEnd` extended from `2027-01-26` to `2027-02-26` |
| 8 | Upgrade proration after early renewal | **FINDING J (HIGH)** | `proration_credit=50000.00, subtotal=100000.00, total=50000.00`; `currentPeriodEnd` **shortened** from `2027-02-26` to `2027-01-26` — prepaid renewal month erased! |
| 9 | Scheduled downgrade Gold → Silver | **PASS** | Retains `gold` 1s before `pending_change_effective_at`; switches to `silver` (denies `inventory.advanced`) 1s after |
| 10 | Cancellation at period end | **PASS** | Writable while period active; `status=cancelled, isReadOnly=true` after period end |
| 11 | Expiration (grace → read-only) | **PASS** | `midGrace=grace/writable`, `postGrace=read_only/readOnly` |
| 11b | Expired trial preview plan | **FINDING E** | `derived.status=read_only`, yet `planSlug=gold` (checks raw `s.status === 'trial'`) |
| 12 | Tenant isolation & platform RBAC | **PASS** | Cross-tenant invoice=`404`, evidence=`404`, non-admin `/api/platform/subscriptions/overview`=`403` |
| 13 | Administrative override & expiry | **PASS** | `activeMaxUsers=15`, `expiredMaxUsers=10`, cleared cleanly |
| 14 | Stale status on platform cancel | **FINDING D** | `platformCancelSubscription` accepted immediate cancel on a row whose effective status was already `'cancelled'` (raw DB `status='active'`) |
| 15 | Revoked billing admin authority | **PASS** | `GET /api/subscriptions/invoices` returned `200` while active, `403` immediately after revocation |
| 16 | Lifecycle sync persistence | **PASS** | `syncSubscriptionLifecycleStatus` persisted `status='cancelled'` |
| 17 | Audit append-only trigger | **PASS** | `DELETE FROM subscription_audit_events` rejected by DB trigger |
| 18 | Quote-only / cancelled upgrade guard | **PASS** | Self-service Diamond upgrade rejected |

*Note on Finding F:* Direct probe assertion printed `undefined` due to a template key typo in the temporary script, so Finding F is evidenced strictly by direct code inspection at `src/server/services/subscriptionService.ts:2725,2741,2815` (not claimed as probe-verified).

---

## 3. Newly Discovered Findings (Reported Only — NOT Fixed)

No silent edits were applied during Phase 5B. All findings below require explicit approval before remediation.

| ID | Severity | Location | Finding & Evidence | Proposed Correction |
| --- | --- | --- | --- | --- |
| **J** | **HIGH** | `src/server/services/subscriptionService.ts:1211-1220`, `1659-1667` | **Upgrade proration after early renewal erases prepaid renewal time.** Early renewal advances `current_period_start` to the *future* (`2027-01-26`) and `current_period_end` to `2027-02-26`. Calling `createUpgradeProrationInvoice` credits only a single month (`50,000.00`), then `activateOrRenewSubscription` resets `periodStart = now` (`2026-12-26`) and `periodEnd = 2027-01-26`, forfeiting the prepaid renewal month. Empirically reproduced in Probe Step 8. | Either disallow `upgrade_proration` when `current_period_start > now` (requiring explicit handling/admin review), or calculate multi-period prepaid credit across all remaining paid cycles before resetting `periodStart = now`. Confirm exact commercial policy first. |
| **A** | **Medium** | `.github/workflows/phase2b1-pg-concurrency.yml:9-13,69,109`; `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts:351` | **CI trigger & target migration gap.** Workflow triggers only on migrations `0163`, `0170`–`0173` (omits `0174`, `0175`, `0176` and `entitlements.ts`), has stale labels (`0172/0173` at line 69; `6-scenario` at line 109), and the PG16 concurrency test stops at `migrateUp(executor, { targetVersion: '0173' })` (`line 351`). | Update workflow triggers to include `0174`–`0176` and `entitlements.ts`, fix stale labels, and migrate to latest (`0176`). |
| **B** | **Medium** | `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | **Missing PG16 multi-session scenarios** for `0176` (`createStandardSubscriptionInvoice` concurrent idempotency) and concurrent `submitManualPayment` vs `platformSuspendSubscription`. | Add Scenarios 8 and 9 to `phase2b1-payment-concurrency.pg.test.ts` after upgrading its target migration to `0176`. |
| **C** | **Low–Medium** | `src/server/services/subscriptionService.ts:2693-2698` | **`getPlatformSubscriptionOverview` excludes `'rejected'` invoices** from `outstandingInvoices` (`status IN ('open', 'pending_verification')`), diverging from the tenant UI updated in Phase 5A. Confirmed in Probe Step 3. | Confirm whether rejected invoices belong in `outstandingInvoices` or a dedicated `rejectedCount` / `rejectedAmount` metric so tenant and platform views stay consistent. |
| **D** | **Low–Medium** | `src/server/services/subscriptionService.ts:3384-3397,3457-3477,3547-3552,3610-3616,3738-3740,3812-3825,3982-3991` | **Platform lifecycle methods evaluate raw DB `cur.status`** instead of `deriveEffectiveSubscriptionStatus`. Confirmed in Probe Step 14 (`platformCancelSubscription` accepted immediate cancel on an effectively cancelled subscription). Additionally, `platformReactivateSubscription` (`line 3610`) rejects effectively `read_only` rows whose DB column has not yet been synced. | Derive effective status via `deriveEffectiveSubscriptionStatus` across platform lifecycle actions, matching Phase 5A tenant hardening. |
| **E** | **Low–Medium** | `src/server/services/entitlements.ts:272-276,306` | **`usePreview` checks raw `s.status === 'trial'`.** When a trial passes `trial_ends_at` (before sync persists `grace`/`read_only`), `derived.status` is `'read_only'`, yet `planSlug` still resolves to the preview plan (`gold`). Confirmed in Probe Step 11b. | Verify business rule: if expired trials must revert to base plan entitlements on read-only/grace views, change line `306` to `derived.status === 'trial'` (and check lines `272-276` for `applyPendingDowngrade`). |
| **F** | **Low** | `src/server/services/subscriptionService.ts:2725,2741,2815` | **Expired overrides inflate `totals.overrideActiveCount`.** Read-time entitlement resolution correctly ignores expired `custom_allowances` and `extra_seats` (`entitlements.ts:344-354`), but `getPlatformSubscriptionOverview` counts `row.admin_override_active` without checking `admin_override_expires_at`. | Filter `overrideActiveCount` by `admin_override_expires_at IS NULL OR admin_override_expires_at > now` (or expose separate expired-override cleanup count). |
| **G** | **Low** | `src/server/services/subscriptionService.ts:2482-2485` | **`setBillingAdmin` re-grant does not update `granted_by`.** On conflict update, `is_active`, `revoked_at`, and `revoked_by` are updated, leaving the original `granted_by` intact. | Update `granted_by = CASE WHEN EXCLUDED.is_active = TRUE THEN EXCLUDED.granted_by ELSE company_billing_admins.granted_by END` (audit trail already records the new actor). |
| **H** | **Low** | `src/server/services/subscriptionService.ts:2229-2234` | **`verifyManualPayment` reject path omits `rowCount === 1` check** when updating `subscription_invoices` to `'rejected'`, unlike the approve path (`line 2363`). | Assert `updInv.rowCount === 1` and throw `409 INVOICE_STATE_CONFLICT` on mismatch for defense-in-depth parity. |
| **I** | **Low** | `src/server/routes/subscriptionRoutes.ts:1710-1712` | **No tamper-alert audit event on evidence SHA-256 failure.** Tampered downloads correctly return `409 EVIDENCE_INTEGRITY_FAILURE` without emitting `PAYMENT_EVIDENCE_VIEWED`, but write no `PAYMENT_EVIDENCE_INTEGRITY_FAILED` event for security monitoring. | Emit a dedicated append-only audit event on SHA-256 mismatch on both tenant and platform evidence routes. |
| **K** | **Low** | `src/server/routes/subscriptionRoutes.ts:1024,1788`; `src/server/services/subscriptionService.ts:2680-2681` | **Platform status filter & subscriber counts use raw `s.status`.** Unsynced expired trials or past-due periods appear under stale status buckets in `GET /api/platform/companies?status=...`, `GET /api/platform/plans`, and `planDistribution`. | Align SQL queries or post-filtering with `deriveEffectiveSubscriptionStatus` (or ensure scheduler sync cadence & staleness disclosure in UI). |

---

## 4. Missing Phase 4 Documentation Investigation

- **Workspace check:** Neither `/docs/subscriptions/` nor `/docs/` contains the six Phase 4 reports (including `PHASE4_API_INTEGRATION_REPORT.md`, `PHASE4_PERMISSION_AND_ISOLATION_REVIEW.md`, or `PHASE4_REMAINING_RISKS.md`).
- **Repository history check:** `.git` is not present in this workspace (`ls: cannot access '.git': No such file or directory`), so historical commits cannot be queried locally to recover deleted or unimported Phase 4 reports.
- **Handling:** Historical Phase 4 claims are **not fabricated**. All findings in this Phase 5B report are reconstructed independently from current source files, migrations, tests, and live probe execution, clearly separated from unrecoverable historical Phase 4 text.
