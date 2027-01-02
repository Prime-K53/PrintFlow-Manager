-- Revert Migration 0193

DROP POLICY IF EXISTS p_privacy_export_requests_isolation ON privacy_export_requests;
DROP TABLE IF EXISTS privacy_export_requests;
DROP TABLE IF EXISTS email_verification_tokens;

ALTER TABLE users
  DROP COLUMN IF EXISTS email_verified_at,
  DROP COLUMN IF EXISTS email_verified;
