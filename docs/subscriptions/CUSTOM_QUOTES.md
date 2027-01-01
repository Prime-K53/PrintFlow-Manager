# Custom Subscription Quotes & Approval Policy

Replaces the bare `"Contact sales for a custom quotation."` message on quote-only plans with a full, auditable quote-to-invoice workflow compliant with `docs/SUBSCRIPTION_RULES.md`.

## Architecture — Single Platform Superuser

PrintFlow Manager is a multi-tenant SaaS platform operated by **one platform superuser** (it is **not** Prime ERP).
- Do **not** require a second platform administrator for quotes, payment reversals, or manual refunds.
- Tenant administrators never receive platform-level approval privileges.
- No monetary auto-approval thresholds or monetary auto-reopening thresholds are configured.

## Schema (`db/migrations/0188_subscription_quotes.{up,down}.sql` + `0189_single_superuser_approval_policy.{up,down}.sql`)

- **`public.subscription_quote_requests`** (`FORCE RLS`, `app_rls_allowed(company_id)`): Tenant-submitted requests specifying plan, preferred billing cycle, seat count, term length, requested add-ons, and requirements.
- **`public.subscription_quotes`** (`FORCE RLS`, `app_rls_allowed(company_id)`): Versioned proposals linked by `quote_group_id` and `supersedes_quote_id`, with `renewal_of_quote_id` for custom-term renewals.
  - **Single-superuser explicit approval (`0189`)**: The two-admin maker-checker constraints from `0188` are replaced so the single platform superuser can create, review, explicitly confirm, approve, and send quotes.
  - **Approval audit columns (`0189`)**: Records `approved_by`, `approved_at`, `approval_confirmed_at`, `approved_revision_number` (`= revision_number`), and `approved_amount` (`= total_amount`), all frozen by the immutability trigger once set.
  - **Approval-before-send**: `status IN ('approved','sent','accepted')` requires `approved_by IS NOT NULL`.
  - **Single invoice conversion**: unique partial indexes on `converted_invoice_id` and `quote_group_id WHERE status = 'accepted'`.
  - **Immutability trigger**: forbids deletes and blocks changes to commercial terms, line items, period, seats, discount, validity date, terms, and approval records once a quote leaves `'draft'`.
- **`public.subscription_quote_line_items`** (`FORCE RLS`, `app_rls_allowed(company_id)`): Exact `NUMERIC(14,2)` MWK line items (`plan`, `seats`, `addon`, `custom`, `discount`), immutable after `'draft'`.
- **`public.accounting_period_reopen_audit`** (`FORCE RLS`, append-only trigger): Records every exceptional closed-period reopen and explicit reclosure by the platform superuser, including mandatory written justification (`>= 20` chars), explicit confirmation (`TRUE`), before/after state snapshots, and GL reconciliation snapshot.

## Lifecycle & Exact Math

`draft` → `pending_approval` → `approved` (explicit confirmation required) → `sent` → `accepted` (converts to **exactly one** `subscription_invoices` row via `createSubscriptionInvoice`) | `declined` | `expired` | `superseded` | `cancelled`.

- All totals are computed server-side in `BigInt` minor units (`src/server/services/subscriptionQuoteMath.ts`).
- `internal_notes`, `approval_notes`, and `rejection_reason` are stripped from all tenant API projections.
- Accepting a quote reuses the standard invoice/payment/receipt flow and activates the quote-only plan, custom period, billed `purchased_extra_seats`, and bundled add-ons atomically.
- Revisions always create a new immutable row (`revision_number + 1`) and mark the prior revision `'superseded'`.
- Custom-term renewals attach the latest accepted quote's provenance to `subscription_renewal_flags` and enqueue `quote_renewal_due` notifications without guessing pricing.

## Closed Accounting Periods

- Closed periods remain **locked by default**. Prefer posting correcting entries in the current open period where accounting policy permits.
- Exceptional reopening (of fiscal periods, financial years, or closing-date locks) is restricted strictly to the **platform superuser** (`platform_admins` table verified server-side). Tenant administrators receive `403 PLATFORM_ADMIN_REQUIRED`.
- Every reopen and explicit reclose requires a selected period, written justification (`>= 20` chars), explicit confirmation flag, before/after state snapshots, and a GL reconciliation snapshot (posted debits = credits check).
- Historical financial transactions are never silently edited or deleted; closing entries are reversed via compensating journal entry on reopen.
- Reclosure requires balanced posted debits and credits and records an append-only audit entry.

## Notifications

Category `'quote'` with idempotent outbox + in-app entries:
- `quote_request_submitted`
- `quote_sent`
- `quote_revised`
- `quote_accepted`
- `quote_declined`
- `quote_expiring_soon` (`3d` and `1d` in `Africa/Blantyre`)
- `quote_expired`
- `quote_renewal_due`
