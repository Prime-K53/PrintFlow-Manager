# Tax Questions for Your Accountant (Before First Real Subscription Payment)

No tax behavior, tax rates, or jurisdiction defaults were changed in code. Please review these three questions with your accountant before issuing commercial subscription invoices.

## 1. VAT treatment and required invoice / receipt fields
- Should PrintFlow Manager software subscriptions sold in Malawi charge **VAT** (and at what rate — standard, zero-rated, or exempt)?
- Should displayed plan prices be **VAT-exclusive** (tax added on top) or **VAT-inclusive** (tax backed out of the total)?
- Does any **withholding tax (WHT)** rule apply when Malawian businesses pay for SaaS subscriptions?
- Which exact fields must appear on a compliant Malawi **tax invoice** and **payment receipt** (for example: seller legal name, TPIN, VAT registration number, customer TPIN, invoice sequence, tax breakdown, payment date/method)?

## 2. MRA Electronic Invoicing System (EIS) applicability
- Does the Malawi Revenue Authority (**MRA**) **Electronic Invoicing System (EIS)** apply to B2B software subscription sales (including registration threshold and rollout phase)?
- If yes, do invoices need fiscalization identifiers, verification QR codes, or a specific sequential numbering format instead of `SUB-YYYYMMDD-XXXXXX`?

## 3. Reseller permit & legacy `'ZRA'` defaults
- Several tax and reseller-permit records still default to **`'ZRA'`** (Zambia Revenue Authority) rather than **`'MRA'`** (Malawi Revenue Authority). Should we change the reseller permit jurisdiction default (and related tax defaults/labels) to **`'MRA'`**, or keep jurisdiction configurable without a hardcoded default?
- Should the seeded output VAT mapping label `'ZRA VAT Output Tax (Standard 16%)'` be updated to Malawi's correct VAT authority, label, and rate?

---

## Where these live in the code today (unchanged)

| Area | File & line | Current behavior |
| --- | --- | --- |
| Subscription tax treatment status | `src/server/services/platformSellerProfileService.ts:118-120` | `taxTreatmentStatus: 'pending_business_confirmation'`; assumes no VAT/WHT rate automatically. |
| Subscription invoice PDF | `src/server/services/subscriptionInvoicePdfService.ts:198, 217` | Maps `sellerSnapshot.tpin` → `ein`; emits **no tax lines**. |
| Commercial readiness check | `src/server/services/subscriptionService.ts:4181-4191` | `tax_compliance_confirmation` stays `pending_verification` pending accountant/MRA sign-off. |
| Reseller permit creation default | `src/server/services/salesService.ts:1115` | `const jurisdiction = String(input.jurisdiction \|\| 'ZRA').trim();` |
| Tax table column defaults | `db/migrations/0071_tax_compliance_controls.up.sql:6, 28` | `jurisdiction VARCHAR(40) NOT NULL DEFAULT 'ZRA'` on `tax_filing_periods` and `tax_account_mappings`. |
| Reseller permits schema | `db/migrations/0003_contacts_sales_and_receivables.up.sql:47-63` | `jurisdiction VARCHAR(80) NOT NULL` (no DB-level default). |
| Default tax mapping seed | `src/server/db.ts:729` | Seeds label `'ZRA VAT Output Tax (Standard 16%)'`. |
| Tax forms UI defaults & copy | `src/components/views/TaxFormsView.tsx:493, 668, 851` | `defaultValue: 'ZRA'` and `'before the annual ZRA filing'`; line 851 notes MRA formats/thresholds are unconfirmed. |
| Reseller permits plan gating | `db/migrations/0172_subscription_entitlement_reconciliation.up.sql:80-86, 131` | Entitlement `customers.reseller_permits` is currently Diamond-only. |
