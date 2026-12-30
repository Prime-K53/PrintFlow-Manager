# Payment Receipts, Reversals, Manual Refunds & Tenant Credits

This document describes the Phase 10 settlement model introduced by migration `db/migrations/0181_payment_receipts_reversals_refunds_credits.up.sql` and implemented across:

- `src/server/services/subscriptionReceiptCore.ts` — immutable receipt issuance (`RCP-YYYYMMDD-XXXXXX`) & subscription snapshots
- `src/server/services/subscriptionReceiptPdfService.ts` — numbered receipt PDF rendering (`PrimeDocument`, `type: 'RECEIPT'`)
- `src/server/services/subscriptionSettlementService.ts` — maker-checker reversals, manual refunds, overpayment credits, credit application, and explicit underpayment receipts
- `src/server/routes/subscriptionRoutes.ts` — tenant (`/api/subscriptions/*`) and platform (`/api/platform/*`) endpoints
- `src/components/subscription/TenantBillingWorkspaceSection.tsx` — tenant billing history, `"Payment proof"` rename, real `"Receipt"` PDF downloads, credits, reversals, and refunds
- `src/components/admin/platform/PlatformPaymentsSection.tsx` & `PlatformSettlementModals.tsx` — platform admin console workflows

---

## 1. Approved Policy Decisions

| Decision | Approved Rule | Enforcement |
| --- | --- | --- |
| Who may approve reversals and refunds | **Platform admins only** | `requirePlatformAdmin` middleware on all `/api/platform/*` settlement routes (`403` for non-admins) |
| Maker-checker separation | **Strict two-person rule** — requester cannot approve or reject their own reversal or refund | Service guard (`403 SELF_APPROVAL_FORBIDDEN`) **and** PostgreSQL `CHECK (approved_by IS NULL OR approved_by <> requested_by)` |
| Partial refunds | **Allowed up to net paid** (exact `BigInt` minor-unit cents subtracting approved reversals and paid/reserved refunds) | `400/409 REFUND_EXCEEDS_NET_PAID` |
| Access after payment reversal | **Immediate revert to prior state or `read_only` grace** | Exact revert when no later payment occurred; `read_only` grace (`after_later_upgrade_read_only`) when a later payment/upgrade exists |

---

## 2. Data Model (Migration `0181`)

All four tables enable and **`FORCE ROW LEVEL SECURITY`** with `app_rls_allowed(company_id)` and `REVOKE ALL` from `anon` and `authenticated`.

### 2.1 `subscription_invoices.status` Expansion

Expanded `subscription_invoices_status_check` (preserving `'cancelled'` from migration `0170`):

```
'open' | 'pending_verification' | 'partially_paid' | 'paid' | 'void' | 'cancelled' | 'rejected' | 'reversed'
```

### 2.2 `subscription_payment_receipts` (Immutable)

Protected by `trg_sub_receipt_immutable` (`BEFORE UPDATE OR DELETE` → `prevent_subscription_ledger_mutation()`).

| Column | Type / Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT` identity PK | |
| `company_id`, `subscription_id`, `invoice_id` | Composite FKs to `subscriptions` and `subscription_invoices` | Tenant integrity |
| `payment_submission_id` | `BIGINT NULL` FK → `subscription_payment_submissions` | Unique partial index `uq_sub_receipt_one_per_payment` (`WHERE payment_submission_id IS NOT NULL`) |
| `receipt_number` | `VARCHAR(48) UNIQUE NOT NULL` | Format `RCP-YYYYMMDD-XXXXXX` |
| `receipt_type` | `'payment' \| 'credit_application' \| 'partial_payment'` | Distinguishes full settlement, credit application, and shortfall receipt |
| `amount_received` | `NUMERIC(14,2) CHECK (> 0)` | Exact minor-unit amount |
| `currency` | `VARCHAR(3) DEFAULT 'MWK'` | |
| `payment_method`, `payment_reference` | `VARCHAR(40)`, `VARCHAR(120)` | Snapshot at issuance |
| `issued_by`, `issued_at` | `BIGINT`, `TIMESTAMPTZ` | Platform admin who approved/recorded |
| `invoice_number_snapshot`, `description_snapshot` | `VARCHAR(48)`, `TEXT` | Immutable display snapshots |
| `seller_snapshot`, `customer_snapshot` | `JSONB` | Immutable tax/contact snapshots |
| `pre_approval_sub_snapshot`, `post_approval_sub_snapshot` | `JSONB` | Exact subscription state before/after approval (used by exact reversal) |

### 2.3 `subscription_payment_reversals` (Maker-Checker)

Original approved payments are never mutated or deleted; each reversal is a new record.

| Column | Type / Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT` identity PK | |
| `company_id`, `subscription_id`, `invoice_id` | Composite FKs | Tenant integrity |
| `payment_submission_id` | `BIGINT NOT NULL` FK | `uq_sub_reversal_active_per_payment` allows at most one `pending_approval`/`approved` reversal per payment |
| `receipt_id` | `BIGINT NULL` FK | Linked receipt if issued |
| `reversal_reason_code` | `'entered_in_error' \| 'bounced' \| 'fraudulent' \| 'duplicate' \| 'other'` | Categorized cause |
| `reason` | `TEXT CHECK (LENGTH(TRIM(reason)) >= 3)` | Mandatory explanation |
| `reversed_amount` | `NUMERIC(14,2) CHECK (> 0)` | Equals net paid at request time |
| `status` | `'pending_approval' \| 'approved' \| 'rejected'` | |
| `requested_by`, `requested_at` | `BIGINT NOT NULL`, `TIMESTAMPTZ` | Maker |
| `approved_by`, `approved_at`, `decision_notes` | `BIGINT NULL`, `TIMESTAMPTZ`, `TEXT` | Checker (`chk_sub_reversal_maker_checker`, `chk_sub_reversal_decision_complete`) |
| `reversal_mode` | `VARCHAR(40)` | `'exact_revert'` or `'after_later_upgrade_read_only'` |
| `pre_reversal_sub_snapshot`, `post_reversal_sub_snapshot` | `JSONB` | Audit snapshots |
| `idempotency_key`, `idempotency_request_hash` | Unique partial index `uq_sub_reversal_idempotency` | Duplicate-click & conflict protection |

### 2.4 `subscription_tenant_credits` (Append-Only Ledger)

Protected by `trg_sub_tenant_credits_immutable` (`BEFORE UPDATE OR DELETE`). Balance is always derived as `SUM(amount_delta)` in exact `BigInt` minor units.

| Column | Type / Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT` identity PK | |
| `company_id` | `BIGINT NOT NULL` FK → `companies` | RLS tenant key |
| `entry_type` | `'overpayment_credit' \| 'underpayment_receipt' \| 'credit_applied' \| 'credit_refunded' \| 'credit_reversed'` | |
| `amount_delta` | `NUMERIC(14,2) CHECK (<> 0)` | Positive adds credit; negative consumes/refunds credit |
| `source_invoice_id`, `source_payment_submission_id`, `applied_invoice_id`, `refund_id` | Reference columns | Full provenance chain |
| `payment_method`, `payment_reference`, `notes` | Metadata | Optional payout/transfer references |
| `created_by`, `created_at` | Actor & UTC timestamp | |
| `idempotency_key`, `idempotency_request_hash` | Unique partial index `uq_sub_credit_idempotency` | Replay & `409` conflict guard |

### 2.5 `subscription_refunds` (Maker-Checker + Manual Payout)

| Column | Type / Constraints | Notes |
| --- | --- | --- |
| `id` | `BIGINT` identity PK | |
| `company_id`, `subscription_id`, `invoice_id`, `payment_submission_id`, `source_credit_id` | Foreign keys | Links payment or tenant credit source |
| `refund_source` | `'payment' \| 'tenant_credit'` | |
| `amount` | `NUMERIC(14,2) CHECK (> 0)` | Validated against net paid (payment) or available balance (credit) |
| `reason` | `TEXT CHECK (LENGTH(TRIM(reason)) >= 3)` | |
| `status` | `'requested' \| 'approved' \| 'rejected' \| 'paid'` | |
| `requested_by`, `requested_at` | Maker | |
| `approved_by`, `approved_at`, `decision_notes` | Checker | `chk_sub_refund_maker_checker`, `chk_sub_refund_decision_complete` |
| `payout_method` | `'bank_transfer' \| 'mobile_money'` | Required when `status = 'paid'` |
| `payout_reference`, `payout_notes`, `paid_by`, `paid_at` | Required payout proof | Enforced by `chk_sub_refund_payout_complete` |
| `idempotency_key`, `idempotency_request_hash` | Unique partial index `uq_sub_refund_idempotency` | |

---

## 3. State Diagrams

### 3.1 Subscription Invoice

```text
                       submit exact payment
  [open] ──────────────────────────────────► [pending_verification]
    │  │                                          │           │
    │  │ underpayment receipt                     │ approve   │ reject
    │  ▼                                          ▼           ▼
    │ [partially_paid] ── remaining settled ──► [paid]     [rejected]
    │  │                                          │
    │  │ void (if no pending payment)             │ approved reversal
    ▼  ▼                                          ▼
   [void]                                     [reversed]

  (cancelled remains a valid status preserved from migration 0170)
```

### 3.2 Numbered Payment Receipt

```text
  approve payment / record overpayment   ─┐
  record underpayment receipt            ─┼──► [ISSUED (immutable)] ──► GET PDF (no-store, nosniff)
  apply tenant credit to invoice         ─┘
```

### 3.3 Payment Reversal (Maker-Checker)

```text
  (Blocked with 409 PENDING_REFUND_EXISTS if any requested/approved unpaid refund exists on the payment)

  Admin A requests reversal
             │
             ▼
    [pending_approval]
       │          │
       │          │ Admin B (≠ Admin A) rejects
       │          ▼
       │      [rejected]  (terminal)
       │
       │ Admin B (≠ Admin A) approves
       ▼
    [approved]  (terminal; original payment stays 'approved')
       ├── No later payment  ──► reversal_mode = 'exact_revert' (restore pre_approval_sub_snapshot)
       └── Later upgrade/pay ──► reversal_mode = 'after_later_upgrade_read_only' (move to read_only grace)
```

### 3.4 Manual Refund (Maker-Checker + Payout)

```text
  Admin A requests refund (≤ net_paid or ≤ credit_balance)
             │
             ▼
        [requested]  (reserves amount against available_to_refund)
       │           │
       │           │ Admin B (≠ Admin A) rejects
       │           ▼
       │       [rejected]  (terminal; releases reserved amount)
       │
       │ Admin B (≠ Admin A) approves
       ▼
        [approved]  (still reserved; blocks payment reversal)
             │
             │ Admin records bank_transfer / mobile_money + reference
             ▼
          [paid]  (terminal; immutable payout record; if tenant_credit, appends negative credit_refunded row)
```

### 3.5 Tenant Credit Balance

```text
  overpayment excess   (+) ──┐
  underpayment receipt (+) ──┼──► SUM(amount_delta) = available tenant credit balance
  credit applied       (-) ──┤
  credit refunded      (-) ──┤
  credit reversed      (-) ──┘
```

---

## 4. Net-Paid Calculation & Global Lock Order

- **Net paid (for a payment submission):**
  `net_paid = approved_amount - approved_reversals - paid_refunds`
  `available_to_refund = net_paid - reserved_refunds (requested + approved)`
- **Lock ordering (deadlock prevention):**
  - `#0` Request idempotency advisory lock (`pg_advisory_xact_lock`)
  - `#1` `subscription_invoices FOR UPDATE`
  - `#2` `subscription_payment_submissions FOR UPDATE`
  - `#3` `subscription_refunds FOR UPDATE` / `subscription_payment_reversals FOR UPDATE`
  - `#4` `subscriptions FOR UPDATE`
  - Credit mutations acquire a company-scoped `pg_advisory_xact_lock` on `tenant_credit:<companyId>` before reading/checking the ledger balance.

---

## 5. Receipt PDF Security Headers

All four receipt PDF download routes return:
- `Content-Type: application/pdf`
- `Cache-Control: no-store`
- `X-Content-Type-Options: nosniff`

Tenant routes (`/api/subscriptions/receipts/:receiptId/pdf` and `/api/subscriptions/payments/:submissionId/receipt/pdf`) enforce tenant scoping and return `404` for cross-tenant requests.
