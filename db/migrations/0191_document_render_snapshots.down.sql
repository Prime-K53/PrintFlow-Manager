-- Reversible down migration for 0191_document_render_snapshots
--
-- Drops the immutable render snapshots table and its trigger/function.
-- Leaves existing `master_settings.pdfTemplates` keys intact (additive JSON
-- keys `transactionFontSize`, `statementFontSize`, `transactionLogoWidthMm`,
-- `statementLogoWidthMm` are safely ignored by older code while `bodyFontSize`
-- and `logoWidth` remain valid).

DROP TRIGGER IF EXISTS trg_document_render_snapshots_immutable ON document_render_snapshots;
DROP FUNCTION IF EXISTS enforce_document_render_snapshot_immutable();
DROP TABLE IF EXISTS document_render_snapshots;
