-- Down migration 0186: Revert atomic unified numbering sequences

DROP FUNCTION IF EXISTS next_unified_sequence(BIGINT, TEXT, TEXT, BIGINT);
DROP TABLE IF EXISTS document_number_sequences;
