# Prime Books — Phase 5B: Go / No-Go Assessment

**Date:** 2026-12-26  
**Verdict:** **`NO-GO`** *(Do NOT deploy subscription billing to production)*

---

## 1. Decision Summary

The subscription module demonstrates **strong core security and authorization controls**: unpaid downgrade elevation is blocked, quote-only/inactive plans are enforced, revoked billing admins lose access immediately, tenant isolation and platform RBAC hold cleanly, overrides are strictly separated from paid activations, and `subscription_audit_events` is append-only at the database layer.

However, production release **cannot be approved** today due to hard release blockers and one newly discovered **HIGH-severity billing lifecycle defect**.

---

## 2. Release Blockers (Must Clear Before `GO`)

| # | Blocker | Severity | Status |
| --- | --- | --- | --- |
| 1 | **Real PostgreSQL 16 multi-session concurrency verification** (`phase2b1-payment-concurrency.pg.test.ts` targeting `0176` and `phase2b2-migration-0172.pg.test.ts`) | **Blocker** | **`BLOCKED`** — No PG16/Docker in this environment. Historical run `51797428911` covered only 6 scenarios up to `0171` before `0173`–`0176` and Phase 5A. |
| 2 | **Finding J — Upgrade proration after early renewal erases prepaid renewal month** (`subscriptionService.ts:1211-1220,1659-1667`) | **HIGH** | Confirmed empirically in Phase 5B probe (`2027-02-26` shortened to `2027-01-26` while only 1 month credited). Requires commercial policy decision + fix + regression test. |
| 3 | **Commercial pricing not configured** (Silver/Gold MWK prices unset; Diamond quote-only confirmation; `printing.exams.basic` add-on vs base decision) | **Blocker** | Pending commercial sign-off. |
| 4 | **CI workflow & migration test gaps (Findings A & B)** — `phase2b1-pg-concurrency.yml` omits `0174`–`0176` & `entitlements.ts`; PG concurrency suite stops at `0173` and omits `0176` & suspend-race tests | **Medium** | Reported; not yet fixed. |
| 5 | **Persistent evidence storage & tenant lifecycle notifications** — local disk is non-durable for multi-instance prod; automated email/alert notifications for trial expiry, grace, read-only, and payment decisions are pending | **Operational Blocker** | Required prior to commercial launch. |
| 6 | **Missing Phase 4 reports & `54/54` backend assertion gap** | **Governance** | Reports absent locally; `.git` unavailable. Archive upstream or formally accept this Phase 5B independent baseline as superseding record. |

---

## 3. Non-Blocking Defects Queued for Triage (Findings C–I, K)

- **Finding C (Low–Medium):** Platform `outstandingInvoices` excludes `'rejected'` invoices (tenant UI includes them).
- **Finding D (Low–Medium):** Platform lifecycle methods check raw DB `cur.status` instead of `deriveEffectiveSubscriptionStatus` (notably `platformCancelSubscription` and `platformReactivateSubscription`).
- **Finding E (Low–Medium):** `resolveCompanyEntitlements` `usePreview` checks raw `s.status === 'trial'`, retaining preview plan name/features during unsynced `grace`/`read_only`.
- **Finding F (Low):** `totals.overrideActiveCount` counts expired overrides where `admin_override_active = TRUE`.
- **Finding G (Low):** `setBillingAdmin` re-grant preserves original `granted_by`.
- **Finding H (Low):** `verifyManualPayment` reject path omits `rowCount === 1` check on invoice update.
- **Finding I (Low):** No `PAYMENT_EVIDENCE_INTEGRITY_FAILED` audit event on SHA-256 mismatch.
- **Finding K (Low):** Platform status filter and subscriber counts use raw `s.status`.

---

## 4. Recommended Next Gate (Requires Explicit Owner Approval)

Phase 5B stops here. No code fixes, pricing updates, gateway work, or deployments were performed.

Upon explicit approval, the next phase should be a tightly scoped **Phase 5C — Defect Remediation & PG16 Gate Closure**:
1. Decide commercial rule & fix **Finding J** (upgrade proration after early renewal) + add regression test.
2. Triage & fix approved subset of **Findings C–I, K**.
3. Update `.github/workflows/phase2b1-pg-concurrency.yml` and `phase2b1-payment-concurrency.pg.test.ts` (**Findings A & B**) to migrate to `0176` and test `0176` + suspend race on **real PostgreSQL 16**.
4. Re-run `lint`, `build`, all backend PGlite suites, both frontend Vitest suites, and real PG16 CI workflows before requesting a final `GO` review.
