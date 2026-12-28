# Prime Books — Phase 5C: Release Blockers

**Date:** 2026-12-26  
**Overall Verdict:** **`NO-GO`** *(Do NOT deploy subscription billing to production)*

---

## 1. Active Hard Release Blockers

| # | Blocker | Status | Required Action to Clear |
| --- | --- | --- | --- |
| 1 | **Real PostgreSQL 16 multi-session concurrency verification** (`phase2b1-payment-concurrency.pg.test.ts` and `phase2b2-migration-0172.pg.test.ts`) | **`BLOCKED`** | Run both suites against an ephemeral/isolated `postgres:16` database (GitHub Actions or local Docker) with `REQUIRE_TEST_POSTGRES=1` **after** updating target migration to `'0176'` (Findings A & B). PGlite is not a substitute. |
| 2 | **Multi-period upgrade pricing policy (Finding J long-term decision)** | **Safe Guard Active / Policy Open** | Prepaid period loss is now **prevented** (fail-closed `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW` + stale overwrite rollback). Owner must still choose Policy Option A, B, C, or D (see `PHASE5C_FINDING_J_REMEDIATION.md`) before enabling self-service upgrades for prepaid tenants. |
| 3 | **Commercial MWK pricing not configured** | **Open** | Approve and configure official monthly/annual MWK prices for Silver and Gold; confirm Diamond stays quote-only; decide `printing.exams.basic` SKU/add-on launch. |
| 4 | **CI workflow & PG16 test coverage gaps (Findings A & B)** | **Open** | Update `.github/workflows/phase2b1-pg-concurrency.yml` triggers/labels and expand `phase2b1-payment-concurrency.pg.test.ts` to migrate to `0176` and test `0176`, suspend race, and stale-upgrade vs renewal race. |
| 5 | **Production evidence storage & tenant notifications** | **Open** | Replace ephemeral local disk with durable object storage for payment evidence; implement/test automated notifications (trial ending, grace period, read-only transition, payment approved/rejected). |
| 6 | **Missing Phase 4 documentation archival** | **Open (Governance)** | Retrieve upstream Phase 4 reports (containing the unverified `54/54` assertion reference) or formally adopt the Phase 5B/5C baseline as superseding governance documentation. |

---

## 2. Non-Blocking Backlog (Triaged in `PHASE5C_REMAINING_FINDINGS.md`)

- **Low–Medium:** Findings **C**, **D**, **E**
- **Low:** Findings **F**, **G**, **H**, **I**, **K**

---

## 3. Conditions for Next Review (`GO` Gate)

A `GO` assessment cannot be issued until:
1. Findings **A & B** are closed and real **PostgreSQL 16** multi-session CI runs pass against migration **`0176`** (including the Phase 5C stale-upgrade vs renewal race).
2. Owner records explicit commercial decisions on **Finding J** (Option A/B/C/D), MWK plan pricing, and `PHASE5A_BUSINESS_DECISIONS.md` items.
3. Durable evidence storage, manual payment reconciliation SOP, monitoring alerts, and backup/rollback drills are verified on staging.
