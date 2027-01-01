-- Reversible down migration for 0192_privacy_legal_onboarding
DROP TABLE IF EXISTS sample_data_records;
DROP TABLE IF EXISTS onboarding_state;
DROP TABLE IF EXISTS account_closure_requests;
DROP TABLE IF EXISTS legal_acceptances;
