-- Rollback Migration 0187: Multi-Tenant Configurable Unified Numbering Engine

DROP TABLE IF EXISTS tenant_numbering_transition_events;
DROP TABLE IF EXISTS tenant_numbering_configs;

ALTER TABLE document_number_sequences
  DROP COLUMN IF EXISTS period_key,
  DROP COLUMN IF EXISTS template_id;
