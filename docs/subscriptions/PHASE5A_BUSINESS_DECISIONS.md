# PRIME BOOKS — PHASE 5A: BUSINESS DECISIONS REQUIRED

**Date:** 2026-12-26  
**Scope:** Items intentionally stopped in Phase 5A because they require commercial or product policy decisions rather than engineering assumptions. Zero prices, fees, tax rules, or new commercial policies were invented or changed.

---

## 1. Open Decisions Requiring Management / Product Approval

| # | Topic | Why Stopped in Phase 5A | Decision Needed |
| --- | --- | --- | --- |
| 1 | **Commercial MWK plan pricing** | Plans remain `MWK 0.00` placeholders; self-service fails closed (`409 PLAN_PRICE_NOT_CONFIGURED`). | Approve monthly and annual MWK pricing for Silver and Gold, and confirm Diamond quote ranges / annual `10×` exceptions. |
| 2 | **Grace-period renewal billing anchor** | Renewing during `grace` currently restarts from `now` rather than backdating to the expired `current_period_end`. | Confirm whether late renewal during the 7-day grace window should start from `now` (current behavior) or backdate to `current_period_end`. |
| 3 | **Reusing rejected payment references** | Global unique index `uq_sub_pay_normalized_ref` permanently blocks reusing a payment reference even after a `rejected` submission (e.g., typo or wrong invoice). | Confirm whether rejected references should remain permanently blocked (anti-fraud) or become reusable under strict admin/tenant rules. |
| 4 | **Self-service cancellation undo / resume** *(Resolved — Part A approved & implemented)* | `POST /api/subscriptions/resume` restores `cancel_at_period_end = TRUE` before period end at no charge without extending paid time, and sends ended periods to new purchase (`409 PERIOD_ENDED_NEW_PURCHASE_REQUIRED`). | **Approved:** **Business Owner only** (`ownerOnly: true`), **no cooling-off period or cycle cap**, and **platform-admin immediate cancels remain blocked** from self-service resume (`409 ADMIN_CANCELLED_REQUIRES_REVIEW`). |
| 5 | **Custom billing cycles (`'custom'`)** | Tenant routes now reject `'custom'` with `400 INVALID_BILLING_CYCLE`. | Confirm whether custom billing cycles remain strictly platform-managed (recommended) or need self-service renewal handling. |
| 6 | **Price change notice & grandfathering** *(Resolved — Phase 11 / `0182`)* | Previously mutated prices immediately. Now enforced with immutable versioned prices (`subscription_price_versions`), `resolveEffectivePrice`, and tenant grandfathering (`subscription_price_grandfathering`). | **Approved:** **30 days** minimum notice for increases (`price_change_scheduled` email), **stay on old price until next renewal** by default (plus admin fixed-date / indefinite locks), and **immediate price decreases** with optional email (`price_decrease_effective`). |
| 7 | **Additional seat & add-on pricing / SKU launch** | `extra_seats` and `subscription_addons` tables exist without commercial pricing or activation logic. | Approve per-seat pricing, proration rules, and SKU details for `printing.exams.basic` (Gold optional paid add-on) before engineering activation workflows. |
| 8 | **Diamond quotation workflow** | Diamond is blocked from self-service; no quotation table or approval flow exists. | Confirm required quote fields, expiry period, approval roles, and whether quotes convert directly to invoices. |
| 9 | **Prepaid stacked-period upgrade pricing rule (Part B)** *(Resolved — Option 3 approved & implemented)* | Implemented in `resolvePrepaidUpgradeQuote`, `createUpgradeProrationInvoice`, `submitManualPayment`, and `verifyManualPayment` (`upgradeMode: 'prepaid_stacked'`). | **Approved (Option 3):** Price every prepaid future period at today's target rate, deduct actual paid amount per period (`receipt.amount_received`), switch entitlements only after manual payment approval, keep scheduled increases for the next unbilled renewal, fail closed on unpaid rollover (`409 UPGRADE_PERIOD_ROLLED_OVER`) and pending/approved reversals, and keep uncovered cases in manual review (`409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`). |

---

## 2. Previously Approved Commercial Decisions (Reference Only — Not Implemented Here)

Per `docs/subscriptions/phase2b-commercial-decisions-register.md`:
1. `printing.exams.basic`: Silver excluded; Gold optional paid add-on only after SKU/billing/activation exist; Diamond included.
2. Customer advance refunds: Gold excluded; Diamond full refunds/transfers with maker-checker.
3. `finance.period_close`: Silver year-end lock; Gold monthly close/reopen; Diamond advanced approvals/checklists.
4. Malawi tax terminology & MRA compliance review prior to commercial launch.
5. `customers.reseller_permits`: Diamond-only; complete UI/workflow before marketing.
6. Cross-tier downgrade historical access: preserve scoped read-only access to legitimate historical premium records; prohibit premium mutations/analytics.
