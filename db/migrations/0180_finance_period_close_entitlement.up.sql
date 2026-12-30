-- Phase 7B.4: Approved Commercial Decision 3 — Dedicated `finance.period_close`
-- entitlement and optional `period_reopen` approval action type.
--
-- Additive & non-destructive:
--   - Inserts `finance.period_close` into subscription_entitlements (Gold+).
--   - Merges `'finance.period_close': true` into Gold and Diamond plans via ||.
--   - Does NOT expand Silver plan features (Silver retains universal year-end
--     period lock via `finance.core`; monthly soft/hard close & controlled
--     reopen require Gold `finance.period_close`).
--   - Does NOT weaken universal GL integrity constraints or alter posted data.
--   - Widens `approval_requests` and `approval_policies` CHECK constraints to
--     support optional maker-checker `period_reopen` approvals using the
--     existing approval service (disabled by default until explicitly enabled).

INSERT INTO subscription_entitlements (
  key, display_name, category, tier_group, is_universal, dependencies, description
)
VALUES (
  'finance.period_close',
  'Monthly Period Close & Controlled Reopening',
  'finance',
  'gold',
  FALSE,
  '["finance.core"]'::JSONB,
  'Monthly soft close, monthly hard close, and controlled fiscal period reopening. Year-end period lock and universal GL integrity remain available on Silver.'
)
ON CONFLICT (key) DO NOTHING;

UPDATE subscription_plans
   SET features = COALESCE(features, '{}'::JSONB) || jsonb_build_object('finance.period_close', true),
       updated_at = NOW()
 WHERE slug IN ('gold', 'diamond');

ALTER TABLE approval_requests DROP CONSTRAINT IF EXISTS approval_requests_action_type_check;
ALTER TABLE approval_requests
  ADD CONSTRAINT approval_requests_action_type_check CHECK (action_type IN (
    'invoice', 'bill', 'customer_payment', 'bill_payment',
    'journal_entry', 'credit_memo', 'estimate_conversion', 'po_receive',
    'wallet_refund', 'wallet_reversal', 'wallet_adjustment', 'wallet_writeoff',
    'contract_cancel', 'contract_refund', 'contract_forfeit',
    'contract_assessment_change', 'contract_activation', 'contract_amendment',
    'customer', 'credit_limit_change', 'credit_hold_release', 'customer_merge',
    'vendor', 'vendor_payment_hold', 'vendor_bank_change', 'vendor_merge',
    'referral_campaign_activation', 'referral_reward_approval',
    'referral_attribution_change', 'referral_eligibility_exception',
    'referral_refund_reversal', 'referral_fraud_decision',
    'referral_dispute_review', 'referral_writeoff',
    'inventory_writeoff',
    'procurement_replenishment',
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval',
    'sig_receipt_date_correction', 'contract_interest_posting',
    'contract_interest_waiver', 'contract_demand_dispatch',
    'contract_credit_suspension', 'contract_payment_extension',
    'sig_batch_correction',
    'period_reopen'
  ));

ALTER TABLE approval_policies DROP CONSTRAINT IF EXISTS approval_policies_action_type_check;
ALTER TABLE approval_policies
  ADD CONSTRAINT approval_policies_action_type_check CHECK (action_type IN (
    'invoice', 'bill', 'customer_payment', 'bill_payment',
    'journal_entry', 'credit_memo', 'estimate_conversion', 'po_receive',
    'wallet_refund', 'wallet_reversal', 'wallet_adjustment', 'wallet_writeoff',
    'contract_cancel', 'contract_refund', 'contract_forfeit',
    'contract_assessment_change', 'contract_activation', 'contract_amendment',
    'customer', 'credit_limit_change', 'credit_hold_release', 'customer_merge',
    'vendor', 'vendor_payment_hold', 'vendor_bank_change', 'vendor_merge',
    'referral_campaign_activation', 'referral_reward_approval',
    'referral_attribution_change', 'referral_eligibility_exception',
    'referral_refund_reversal', 'referral_fraud_decision',
    'referral_dispute_review', 'referral_writeoff',
    'inventory_writeoff',
    'procurement_replenishment',
    'pricing_exception', 'pricing_bulk_update', 'pricing_rule_approval',
    'sig_receipt_date_correction', 'contract_interest_posting',
    'contract_interest_waiver', 'contract_demand_dispatch',
    'contract_credit_suspension', 'contract_payment_extension',
    'sig_batch_correction',
    'period_reopen'
  ));
