-- Down migration for 0180_finance_period_close_entitlement.
-- Removes the `finance.period_close` entitlement key from plans & catalogue
-- and restores the 0145 approval action_type CHECK constraints (removing any
-- unused `period_reopen` policy rows first; refuses to delete pending/decided
-- `period_reopen` approval requests if historical records exist).

DELETE FROM approval_policies WHERE action_type = 'period_reopen';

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
    'sig_batch_correction'
  ));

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
    'sig_batch_correction'
  ));

UPDATE subscription_plans
   SET features = COALESCE(features, '{}'::JSONB) - 'finance.period_close',
       updated_at = NOW()
 WHERE slug IN ('gold', 'diamond');

DELETE FROM subscription_entitlements WHERE key = 'finance.period_close';
