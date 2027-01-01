-- Migration 0186: Atomic Unified Document Numbering Sequences & Phase Configuration
--
-- Strictly additive & non-destructive:
--   1. Creates tenant-isolated document_number_sequences table keyed by
--      (company_id, scope_key, design_code) so sequences are strictly
--      independent per document identity and financial-year design, survive
--      restarts, and NEVER reuse numbers even after deletions/cancellations.
--   2. Adds atomic next_unified_sequence() PostgreSQL function that uses
--      row-level upsert locking and GREATEST(last_value + 1, p_min_next) so
--      concurrent document creation cannot collide and pre-existing historical
--      records are respected.
--   3. Initializes documents.numbering_phase = '8' only when unset for existing
--      companies. Never renames or modifies any historical document or SKU.

CREATE TABLE IF NOT EXISTS document_number_sequences (
  company_id   BIGINT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  scope_key    VARCHAR(48) NOT NULL,
  design_code  VARCHAR(32) NOT NULL,
  last_value   BIGINT NOT NULL DEFAULT 0 CHECK (last_value >= 0),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (company_id, scope_key, design_code)
);

ALTER TABLE document_number_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_number_sequences FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_document_number_sequences_isolation ON document_number_sequences;
CREATE POLICY p_document_number_sequences_isolation ON document_number_sequences
  USING (app_rls_allowed(company_id))
  WITH CHECK (app_rls_allowed(company_id));

CREATE OR REPLACE FUNCTION next_unified_sequence(
  p_company_id  BIGINT,
  p_scope_key   TEXT,
  p_design_code TEXT,
  p_min_next    BIGINT DEFAULT 1
) RETURNS BIGINT
LANGUAGE plpgsql AS $$
DECLARE
  v_next      BIGINT;
  v_floor     BIGINT;
  v_scope     TEXT;
  v_design    TEXT;
  v_current   BIGINT;
  v_bypass    TEXT;
BEGIN
  v_bypass := current_setting('app.bypass_rls', true);
  v_current := NULLIF(current_setting('app.current_company_id', true), '')::BIGINT;
  IF COALESCE(v_bypass, '') <> 'on' AND (v_current IS NULL OR p_company_id IS DISTINCT FROM v_current) THEN
    RAISE EXCEPTION 'UNIFIED_NUMBER_COMPANY_MISMATCH' USING ERRCODE = 'P0001';
  END IF;

  v_scope := UPPER(TRIM(COALESCE(p_scope_key, '')));
  v_design := UPPER(TRIM(COALESCE(p_design_code, '')));
  IF v_scope = '' THEN
    RAISE EXCEPTION 'UNIFIED_NUMBER_INVALID_SCOPE' USING ERRCODE = 'P0001';
  END IF;
  IF v_design = '' THEN
    RAISE EXCEPTION 'UNIFIED_NUMBER_INVALID_DESIGN' USING ERRCODE = 'P0001';
  END IF;

  v_floor := GREATEST(COALESCE(p_min_next, 1), 1);

  INSERT INTO document_number_sequences (company_id, scope_key, design_code, last_value, updated_at)
  VALUES (p_company_id, v_scope, v_design, v_floor, NOW())
  ON CONFLICT (company_id, scope_key, design_code)
  DO UPDATE SET
    last_value = GREATEST(document_number_sequences.last_value + 1, v_floor),
    updated_at = NOW()
  RETURNING last_value INTO v_next;

  RETURN v_next;
END;
$$;

-- Seed default phase = 8 only for companies that do not yet have documents.numbering_phase.
DO $$
DECLARE
  rec RECORD;
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  FOR rec IN SELECT id FROM companies LOOP
    INSERT INTO company_settings (company_id, setting_key, setting_value)
    VALUES (rec.id, 'documents.numbering_phase', '8')
    ON CONFLICT (company_id, setting_key) DO NOTHING;
  END LOOP;
END $$;
