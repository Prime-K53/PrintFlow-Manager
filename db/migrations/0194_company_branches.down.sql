-- Reverse Migration 0194: Company Branches, Branch Access Control & Inter-Branch Transfers

DROP TABLE IF EXISTS inter_branch_transfers;

DO $$
DECLARE
  tbl TEXT;
  fk_name TEXT;
  idx_name TEXT;
  tables TEXT[] := ARRAY[
    'journal_transactions',
    'journal_lines',
    'invoices',
    'quotes',
    'estimates',
    'payments',
    'bills',
    'purchase_orders',
    'sales_orders',
    'delivery_notes',
    'printing_jobs'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      fk_name := 'fk_' || tbl || '_company_branch';
      idx_name := 'ix_' || tbl || '_company_branch';
      EXECUTE format('DROP INDEX IF EXISTS %I', idx_name);
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT IF EXISTS %I', tbl, fk_name);
      EXECUTE format('ALTER TABLE %I DROP COLUMN IF EXISTS company_branch_id', tbl);
    END IF;
  END LOOP;
END $$;

DROP TABLE IF EXISTS user_company_branch_access;

ALTER TABLE company_memberships
  DROP COLUMN IF EXISTS restrict_company_branches;

DROP TABLE IF EXISTS company_branches;
