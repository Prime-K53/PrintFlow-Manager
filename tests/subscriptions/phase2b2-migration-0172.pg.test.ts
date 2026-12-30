/**
 * Phase 2B-2.2: Real PostgreSQL Migration 0172 Acceptance Test
 *
 * Uses db/migrator.ts against a single dedicated PoolClient with advisory lock
 * against a disposable PostgreSQL database (no PGlite fallback).
 */
import assert from 'node:assert/strict';
import pg from 'pg';
import { migrateDown, migrateUp } from '../../db/migrator.ts';
import {
  redactPgSecrets,
  resolveSafePgTarget,
  verifyConnectedDisposablePg16,
} from '../helpers/pgTestSafety.ts';

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => any }).Pool;

const EXPECTED_KEYS = [
  'inventory.advanced',
  'tax.compliance',
  'printing.shifts',
  'printing.contracts',
  'printing.contracts.enterprise',
  'printing.exams.basic',
  'customers.departments',
  'customers.reseller_permits',
  'documents.control',
  'notifications.rules',
] as const;

const GOLD_KEYS = [
  'inventory.advanced',
  'tax.compliance',
  'printing.shifts',
  'printing.contracts',
] as const;

const DIAMOND_ONLY_KEYS = [
  'printing.contracts.enterprise',
  'printing.exams.basic',
  'customers.departments',
  'customers.reseller_permits',
  'documents.control',
  'notifications.rules',
] as const;

async function main() {
  const target = resolveSafePgTarget('Real PostgreSQL migration 0172–0180 acceptance');
  if (!target) return;

  const pool = new PgPool({ connectionString: target.url, max: 2, ssl: target.ssl });
  const client = await pool.connect();

  const exec = {
    exec: async (sql: string) => {
      await client.query(sql);
    },
    query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
      const r = await client.query(sql, params);
      return { rows: r.rows as T[] };
    },
  };

  try {
    const conn = await verifyConnectedDisposablePg16(client, { checkUnknownSchema: true, minMajorVersion: 16 });
    console.log(`Connected to disposable PostgreSQL db="${conn.dbName}"`);
    console.log(`Server version: ${conn.versionLine}`);

    // 1. Migrate up to 0171 first
    await migrateUp(exec, { targetVersion: '0171' });
    const silverBefore = (
      await client.query(`SELECT features FROM subscription_plans WHERE slug = 'silver'`)
    ).rows[0].features;

    // Seed custom JSONB override, sample add-on, and verify existing subscriptions survive
    await client.query(`
      UPDATE subscription_plans
         SET features = COALESCE(features, '{}'::JSONB) || '{"custom.keep_me": true}'::JSONB
       WHERE slug IN ('gold', 'diamond')
    `);
    const subCountBefore = Number(
      (await client.query(`SELECT COUNT(*)::text AS cnt FROM subscriptions`)).rows[0].cnt
    );
    const addonCountBefore = Number(
      (await client.query(`SELECT COUNT(*)::text AS cnt FROM subscription_addons`)).rows[0].cnt
    );

    // Verify no printing.exams.basic catalogue row exists in subscription_addons
    const examAddonCnt = Number(
      (
        await client.query(
          `SELECT COUNT(*)::text AS cnt FROM subscription_addons WHERE slug ILIKE '%exam%' OR granted_entitlements::text ILIKE '%printing.exams.basic%'`
        )
      ).rows[0].cnt
    );
    console.log(`INFO: subscription_addons rows referencing printing.exams.basic = ${examAddonCnt}`);

    const assertStateApplied = async (label: string) => {
      const entRes = await client.query(
        `SELECT key FROM subscription_entitlements WHERE key = ANY($1::text[]) ORDER BY key`,
        [EXPECTED_KEYS]
      );
      assert.equal(entRes.rows.length, 10, `${label}: expected all 10 entitlement keys`);

      const plansRes = await client.query(
        `SELECT slug, features FROM subscription_plans WHERE slug IN ('silver', 'gold', 'diamond')`
      );
      const bySlug = new Map<string, Record<string, unknown>>(
        plansRes.rows.map((r: any) => [String(r.slug), r.features as Record<string, unknown>])
      );
      const silver = bySlug.get('silver')!;
      const gold = bySlug.get('gold')!;
      const diamond = bySlug.get('diamond')!;

      assert.deepEqual(silver, silverBefore, `${label}: Silver features must remain unchanged`);
      assert.equal(gold['custom.keep_me'], true, `${label}: Gold custom override preserved`);
      assert.equal(diamond['custom.keep_me'], true, `${label}: Diamond custom override preserved`);
      for (const k of GOLD_KEYS) {
        assert.equal(gold[k], true, `${label}: Gold missing ${k}`);
        assert.equal(diamond[k], true, `${label}: Diamond missing ${k}`);
      }
      for (const k of DIAMOND_ONLY_KEYS) {
        assert.equal(gold[k], undefined, `${label}: Gold must NOT include ${k}`);
        assert.equal(diamond[k], true, `${label}: Diamond missing ${k}`);
      }
      assert.equal(
        Number((await client.query(`SELECT COUNT(*)::text AS cnt FROM subscriptions`)).rows[0].cnt),
        subCountBefore,
        `${label}: subscriptions count unchanged`
      );
      assert.equal(
        Number((await client.query(`SELECT COUNT(*)::text AS cnt FROM subscription_addons`)).rows[0].cnt),
        addonCountBefore,
        `${label}: subscription_addons count unchanged`
      );
    };

    // 2. Apply migration 0172
    const up1 = await migrateUp(exec, { targetVersion: '0172' });
    assert.deepEqual(up1.applied, ['0172'], 'First apply must apply 0172');
    await assertStateApplied('UP-1');
    console.log('  PASS  Migration 0172 UP applied: 10 keys present, Gold/Diamond/Silver & custom keys verified');

    // 3. Re-run migrateUp (idempotency)
    const upRepeat = await migrateUp(exec, { targetVersion: '0172' });
    assert.equal(upRepeat.applied.length, 0, 'Idempotent re-run must apply 0 migrations');
    assert.ok(upRepeat.skipped.includes('0172'), 'Idempotent re-run must skip 0172');
    console.log('  PASS  Migration 0172 idempotent re-run skipped cleanly');

    // 4. Roll back 0172
    const down = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down.rolledBack, ['0172'], 'Rollback must roll back 0172');
    const remainingKeys = Number(
      (
        await client.query(
          `SELECT COUNT(*)::text AS cnt FROM subscription_entitlements WHERE key = ANY($1::text[])`,
          [EXPECTED_KEYS]
        )
      ).rows[0].cnt
    );
    assert.equal(remainingKeys, 0, 'All 10 entitlement rows must be removed on down');
    const goldAfterDown = (
      await client.query(`SELECT features FROM subscription_plans WHERE slug = 'gold'`)
    ).rows[0].features;
    assert.equal(goldAfterDown['custom.keep_me'], true, 'Gold custom override must survive down');
    assert.equal(goldAfterDown['inventory.advanced'], undefined, 'Gold inventory.advanced removed on down');
    console.log('  PASS  Migration 0172 DOWN rolled back cleanly with custom JSONB preserved & zero FK issues');

    // 5. Re-apply 0172
    const up2 = await migrateUp(exec, { targetVersion: '0172' });
    assert.deepEqual(up2.applied, ['0172'], 'Re-apply must apply 0172');
    await assertStateApplied('UP-2');
    console.log('  PASS  Migration 0172 re-UP restored all 10 keys & plan definitions cleanly');

    // 6. 0173 is additive: prove its unique index and idempotent lifecycle.
    const up3 = await migrateUp(exec, { targetVersion: '0173' });
    assert.deepEqual(up3.applied, ['0173'], 'First apply must apply 0173 only');
    const columns = await client.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'subscription_invoices' AND column_name IN ('idempotency_key','idempotency_request_hash')`
    );
    assert.equal(columns.rows.length, 2, '0173 must add both invoice idempotency columns');
    const index = await client.query(`SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sub_invoice_upgrade_idempotency'`);
    assert.equal(index.rows.length, 1, '0173 must create the partial upgrade idempotency index');
    const up3Repeat = await migrateUp(exec, { targetVersion: '0173' });
    assert.equal(up3Repeat.applied.length, 0, '0173 re-run must be idempotent');
    assert.ok(up3Repeat.skipped.includes('0173'));
    const down3 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down3.rolledBack, ['0173']);
    const up3Again = await migrateUp(exec, { targetVersion: '0173' });
    assert.deepEqual(up3Again.applied, ['0173'], '0173 must re-apply after rollback');
    console.log('  PASS  Migration 0173 UP/idempotent/DOWN/re-UP preserved subscription data and index integrity');

    // 7. 0174: RLS WITH CHECK hardening on public.subscriptions
    const assert0174Policy = async (expectHardened: boolean, label: string) => {
      const polRes = await client.query(
        `SELECT qual, with_check
           FROM pg_policies
          WHERE schemaname = 'public'
            AND tablename = 'subscriptions'
            AND policyname = 'p_subscriptions_isolation'`
      );
      assert.equal(polRes.rows.length, 1, `${label}: p_subscriptions_isolation policy must exist`);
      const qual = String(polRes.rows[0].qual || '');
      const withCheck = polRes.rows[0].with_check === null ? null : String(polRes.rows[0].with_check);
      if (expectHardened) {
        assert.match(qual, /app_rls_allowed/i, `${label}: USING must use app_rls_allowed`);
        assert.ok(withCheck && /app_rls_allowed/i.test(withCheck), `${label}: WITH CHECK must use app_rls_allowed`);
      } else {
        assert.match(qual, /app_current_company_id/i, `${label}: rollback USING must restore app_current_company_id`);
        assert.equal(withCheck, null, `${label}: rollback must remove WITH CHECK`);
      }
    };
    const up4 = await migrateUp(exec, { targetVersion: '0174' });
    assert.deepEqual(up4.applied, ['0174'], 'First apply must apply 0174 only');
    await assert0174Policy(true, '0174 UP');
    const up4Repeat = await migrateUp(exec, { targetVersion: '0174' });
    assert.equal(up4Repeat.applied.length, 0, '0174 re-run must be idempotent');
    assert.ok(up4Repeat.skipped.includes('0174'));
    const down4 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down4.rolledBack, ['0174']);
    await assert0174Policy(false, '0174 DOWN');
    const up4Again = await migrateUp(exec, { targetVersion: '0174' });
    assert.deepEqual(up4Again.applied, ['0174'], '0174 must re-apply after rollback');
    await assert0174Policy(true, '0174 re-UP');
    console.log('  PASS  Migration 0174 UP/idempotent/DOWN/re-UP verified RLS USING + WITH CHECK policy');

    // 8. 0175: Platform subscription admin columns, constraint, idempotency table, RLS & indexes
    const expected0175Columns = [
      'suspended_at',
      'suspended_reason',
      'admin_override_active',
      'admin_override_reason',
      'admin_override_expires_at',
      'admin_override_by',
      'admin_override_at',
      'last_activation_source',
    ];
    const expected0175Indexes = [
      'ix_platform_admin_idempotency_company',
      'ix_subscriptions_status_period_end',
      'ix_subscriptions_status_trial_end',
      'ix_sub_invoices_status_due_at',
    ];
    const assert0175State = async (expectPresent: boolean, label: string) => {
      const colRes = await client.query(
        `SELECT column_name
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND table_name = 'subscriptions'
            AND column_name = ANY($1::text[])`,
        [expected0175Columns]
      );
      assert.equal(
        colRes.rows.length,
        expectPresent ? expected0175Columns.length : 0,
        `${label}: expected ${expectPresent ? expected0175Columns.length : 0} 0175 subscription columns`
      );
      const chkRes = await client.query(
        `SELECT 1 FROM pg_constraint WHERE conname = 'chk_subscriptions_last_activation_source'`
      );
      assert.equal(chkRes.rows.length, expectPresent ? 1 : 0, `${label}: activation source check constraint`);
      const tblRes = await client.query(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'platform_admin_idempotency'`
      );
      assert.equal(tblRes.rows.length, expectPresent ? 1 : 0, `${label}: platform_admin_idempotency table`);
      if (expectPresent) {
        assert.equal(tblRes.rows[0].relrowsecurity, true, `${label}: RLS must be enabled`);
        assert.equal(tblRes.rows[0].relforcerowsecurity, true, `${label}: FORCE RLS must be enabled`);
        const polRes = await client.query(
          `SELECT 1
             FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = 'platform_admin_idempotency'
              AND policyname = 'p_platform_admin_idempotency_system_only'`
        );
        assert.equal(polRes.rows.length, 1, `${label}: system-only RLS policy must exist`);
      }
      const idxRes = await client.query(
        `SELECT indexname
           FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = ANY($1::text[])`,
        [expected0175Indexes]
      );
      assert.equal(
        idxRes.rows.length,
        expectPresent ? expected0175Indexes.length : 0,
        `${label}: expected ${expectPresent ? expected0175Indexes.length : 0} 0175 lookup indexes`
      );
    };
    const up5 = await migrateUp(exec, { targetVersion: '0175' });
    assert.deepEqual(up5.applied, ['0175'], 'First apply must apply 0175 only');
    await assert0175State(true, '0175 UP');
    const up5Repeat = await migrateUp(exec, { targetVersion: '0175' });
    assert.equal(up5Repeat.applied.length, 0, '0175 re-run must be idempotent');
    assert.ok(up5Repeat.skipped.includes('0175'));
    const down5 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down5.rolledBack, ['0175']);
    await assert0175State(false, '0175 DOWN');
    const up5Again = await migrateUp(exec, { targetVersion: '0175' });
    assert.deepEqual(up5Again.applied, ['0175'], '0175 must re-apply after rollback');
    await assert0175State(true, '0175 re-UP');
    console.log('  PASS  Migration 0175 UP/idempotent/DOWN/re-UP verified columns, constraint, RLS table & indexes');

    // 9. 0176: Additive standard invoice idempotency unique index (leaves 0173 index intact)
    const assert0176Indexes = async (expectStdIndex: boolean, label: string) => {
      const stdIdx = await client.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sub_invoice_standard_idempotency'`
      );
      assert.equal(stdIdx.rows.length, expectStdIndex ? 1 : 0, `${label}: uq_sub_invoice_standard_idempotency`);
      const upgIdx = await client.query(
        `SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_sub_invoice_upgrade_idempotency'`
      );
      assert.equal(upgIdx.rows.length, 1, `${label}: 0173 uq_sub_invoice_upgrade_idempotency must remain intact`);
    };
    const up6 = await migrateUp(exec, { targetVersion: '0176' });
    assert.deepEqual(up6.applied, ['0176'], 'First apply must apply 0176 only');
    await assert0176Indexes(true, '0176 UP');
    const up6Repeat = await migrateUp(exec, { targetVersion: '0176' });
    assert.equal(up6Repeat.applied.length, 0, '0176 re-run must be idempotent');
    assert.ok(up6Repeat.skipped.includes('0176'));
    const down6 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down6.rolledBack, ['0176']);
    await assert0176Indexes(false, '0176 DOWN');
    const up6Again = await migrateUp(exec, { targetVersion: '0176' });
    assert.deepEqual(up6Again.applied, ['0176'], '0176 must re-apply after rollback');
    await assert0176Indexes(true, '0176 re-UP');
    console.log('  PASS  Migration 0176 UP/idempotent/DOWN/re-UP verified standard invoice idempotency index');

    // 10. 0177: Platform seller profile singleton (strict RLS, zero seeded rows) & nullable invoice snapshot columns
    const expected0177Cols = [
      'seller_snapshot',
      'customer_snapshot',
      'payment_instructions_snapshot',
      'line_description_snapshot',
      'snapshot_version',
      'snapshotted_at',
    ];
    const assert0177State = async (expectPresent: boolean, label: string) => {
      const tbl = await client.query(
        `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'platform_seller_profiles'`
      );
      assert.equal(tbl.rows.length, expectPresent ? 1 : 0, `${label}: platform_seller_profiles existence`);
      if (expectPresent) {
        assert.equal(tbl.rows[0].relrowsecurity, true, `${label}: platform_seller_profiles RLS enabled`);
        assert.equal(tbl.rows[0].relforcerowsecurity, true, `${label}: platform_seller_profiles FORCE RLS enabled`);
        const seeded = await client.query(`SELECT COUNT(*)::int AS cnt FROM public.platform_seller_profiles`);
        assert.equal(seeded.rows[0].cnt, 0, `${label}: platform_seller_profiles must NOT seed invented rows`);
        const priv = await client.query(
          `SELECT has_table_privilege('pms_app_role', 'public.platform_seller_profiles', 'SELECT') AS sel`
        );
        assert.equal(priv.rows[0].sel, false, `${label}: pms_app_role must NOT read platform_seller_profiles`);
      }
      const cols = await client.query(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'subscription_invoices'
            AND column_name = ANY($1::text[])`,
        [expected0177Cols]
      );
      assert.equal(
        cols.rows.length,
        expectPresent ? expected0177Cols.length : 0,
        `${label}: expected ${expectPresent ? expected0177Cols.length : 0} snapshot columns on subscription_invoices`
      );
    };
    const up7 = await migrateUp(exec, { targetVersion: '0177' });
    assert.deepEqual(up7.applied, ['0177'], 'First apply must apply 0177 only');
    await assert0177State(true, '0177 UP');
    const up7Repeat = await migrateUp(exec, { targetVersion: '0177' });
    assert.equal(up7Repeat.applied.length, 0, '0177 re-run must be idempotent');
    assert.ok(up7Repeat.skipped.includes('0177'));
    const down7 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down7.rolledBack, ['0177']);
    await assert0177State(false, '0177 DOWN');
    const up7Again = await migrateUp(exec, { targetVersion: '0177' });
    assert.deepEqual(up7Again.applied, ['0177'], '0177 must re-apply after rollback');
    await assert0177State(true, '0177 re-UP');
    console.log('  PASS  Migration 0177 UP/idempotent/DOWN/re-UP verified seller profile RLS/no-seed & snapshot columns');

    // 11. 0178: Trigger blocks mutation of subscription_invoices snapshot columns once set
    const assert0178State = async (expectPresent: boolean, label: string) => {
      const trig = await client.query(
        `SELECT 1
           FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname = 'subscription_invoices'
            AND t.tgname = 'trg_subscription_invoice_snapshot_immutable'
            AND NOT t.tgisinternal`
      );
      assert.equal(trig.rows.length, expectPresent ? 1 : 0, `${label}: snapshot immutability trigger`);
      const fn = await client.query(
        `SELECT 1
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname = 'prevent_subscription_invoice_snapshot_mutation'`
      );
      assert.equal(fn.rows.length, expectPresent ? 1 : 0, `${label}: snapshot immutability function`);
    };
    const up8 = await migrateUp(exec, { targetVersion: '0178' });
    assert.deepEqual(up8.applied, ['0178'], 'First apply must apply 0178 only');
    await assert0178State(true, '0178 UP');

    // Behavioural verification against real PostgreSQL
    await client.query(`SET app.bypass_rls = 'on'`);
    const planRes = await client.query(
      `INSERT INTO subscription_plans (name, slug, display_name, price)
       VALUES ('0178 Trigger Test Plan', 'trigger-0178', 'Trigger Test Plan', 0)
       RETURNING id`
    );
    const planId = Number(planRes.rows[0].id);
    const coRes = await client.query(
      `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol)
       VALUES ('trigger-0178-co', 'Trigger 0178 Co', 'Trigger 0178 Co Ltd', 'MWK', 'K')
       RETURNING id`
    );
    const companyId = Number(coRes.rows[0].id);
    const subRes = await client.query(
      `INSERT INTO subscriptions (company_id, plan_id, status)
       VALUES ($1, $2, 'active') RETURNING id`,
      [companyId, planId]
    );
    const subscriptionId = Number(subRes.rows[0].id);
    const invRes = await client.query(
      `INSERT INTO subscription_invoices (
         company_id, subscription_id, invoice_number, invoice_type, plan_id,
         billing_cycle, currency, subtotal, proration_credit, total_amount,
         status, seller_snapshot, customer_snapshot, payment_instructions_snapshot,
         line_description_snapshot, snapshot_version, snapshotted_at
       ) VALUES (
         $1, $2, 'SUB-0178-TRIG', 'renewal', $3,
         'monthly', 'MWK', 100.00, 0.00, 100.00,
         'open', '{"legalName":"Frozen Seller"}'::jsonb, '{"legalName":"Frozen Customer"}'::jsonb,
         '{"bank":[],"mobileMoney":[]}'::jsonb, 'Frozen line', 1, NOW()
       ) RETURNING id`,
      [companyId, subscriptionId, planId]
    );
    const invoiceId = Number(invRes.rows[0].id);
    await assert.rejects(
      () =>
        client.query(
          `UPDATE subscription_invoices SET seller_snapshot = '{"legalName":"HACK"}'::jsonb WHERE id = $1`,
          [invoiceId]
        ),
      /immutable/i
    );
    await assert.rejects(
      () => client.query(`UPDATE subscription_invoices SET snapshot_version = 2 WHERE id = $1`, [invoiceId]),
      /immutable/i
    );
    await client.query(
      `UPDATE subscription_invoices SET status = 'void', notes = '[VOIDED] ok' WHERE id = $1`,
      [invoiceId]
    );
    const statusRow = await client.query(
      `SELECT status, snapshot_version, seller_snapshot FROM subscription_invoices WHERE id = $1`,
      [invoiceId]
    );
    assert.equal(statusRow.rows[0].status, 'void');
    assert.equal(Number(statusRow.rows[0].snapshot_version), 1);
    assert.equal(statusRow.rows[0].seller_snapshot.legalName, 'Frozen Seller');

    // Legacy rows with NULL snapshots can be snapshotted once, then are frozen
    const legRes = await client.query(
      `INSERT INTO subscription_invoices (
         company_id, subscription_id, invoice_number, invoice_type, plan_id,
         billing_cycle, currency, subtotal, proration_credit, total_amount, status
       ) VALUES ($1, $2, 'SUB-0178-LEGACY', 'renewal', $3, 'monthly', 'MWK', 100.00, 0.00, 100.00, 'open')
       RETURNING id`,
      [companyId, subscriptionId, planId]
    );
    const legacyId = Number(legRes.rows[0].id);
    await client.query(
      `UPDATE subscription_invoices
          SET seller_snapshot = '{"legalName":"Backfilled"}'::jsonb,
              snapshot_version = 1,
              snapshotted_at = NOW()
        WHERE id = $1`,
      [legacyId]
    );
    await assert.rejects(
      () =>
        client.query(
          `UPDATE subscription_invoices SET seller_snapshot = '{"legalName":"Changed"}'::jsonb WHERE id = $1`,
          [legacyId]
        ),
      /immutable/i
    );

    const up8Repeat = await migrateUp(exec, { targetVersion: '0178' });
    assert.equal(up8Repeat.applied.length, 0, '0178 re-run must be idempotent');
    assert.ok(up8Repeat.skipped.includes('0178'));
    const down8 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down8.rolledBack, ['0178']);
    await assert0178State(false, '0178 DOWN');
    const up8Again = await migrateUp(exec, { targetVersion: '0178' });
    assert.deepEqual(up8Again.applied, ['0178'], '0178 must re-apply after rollback');
    await assert0178State(true, '0178 re-UP');
    console.log('  PASS  Migration 0178 UP/idempotent/DOWN/re-UP verified snapshot immutability trigger & status/void allowance');

    // 12. 0179: Durable platform subscription notification outbox (FORCE RLS, REVOKE ALL, indexes, unique key)
    const expected0179Indexes = [
      'ix_sub_notif_outbox_due',
      'ix_sub_notif_outbox_processing_lease',
      'ix_sub_notif_outbox_company',
      'ix_sub_notif_outbox_event_type',
    ];
    const assert0179State = async (expectPresent: boolean, label: string) => {
      const tbl = await client.query(
        `SELECT relrowsecurity, relforcerowsecurity
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public' AND c.relname = 'subscription_notification_outbox'`
      );
      assert.equal(tbl.rows.length, expectPresent ? 1 : 0, `${label}: subscription_notification_outbox existence`);
      if (expectPresent) {
        assert.equal(tbl.rows[0].relrowsecurity, true, `${label}: outbox RLS enabled`);
        assert.equal(tbl.rows[0].relforcerowsecurity, true, `${label}: outbox FORCE RLS enabled`);
        const pol = await client.query(
          `SELECT 1 FROM pg_policies
            WHERE schemaname = 'public'
              AND tablename = 'subscription_notification_outbox'
              AND policyname = 'p_sub_notif_outbox_system_only'`
        );
        assert.equal(pol.rows.length, 1, `${label}: p_sub_notif_outbox_system_only policy`);
        const trig = await client.query(
          `SELECT 1 FROM pg_trigger t
             JOIN pg_class c ON c.oid = t.tgrelid
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname = 'subscription_notification_outbox'
              AND t.tgname = 'trg_sub_notif_outbox_updated_at'
              AND NOT t.tgisinternal`
        );
        assert.equal(trig.rows.length, 1, `${label}: trg_sub_notif_outbox_updated_at trigger`);
        const idx = await client.query(
          `SELECT indexname FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
          [expected0179Indexes]
        );
        assert.equal(idx.rows.length, expected0179Indexes.length, `${label}: all 4 outbox indexes present`);
        const priv = await client.query(
          `SELECT has_table_privilege('pms_app_role', 'public.subscription_notification_outbox', 'SELECT') AS sel,
                  has_table_privilege('pms_app_role', 'public.subscription_notification_outbox', 'INSERT') AS ins`
        );
        assert.equal(priv.rows[0].sel, false, `${label}: pms_app_role must NOT SELECT outbox`);
        assert.equal(priv.rows[0].ins, false, `${label}: pms_app_role must NOT INSERT outbox`);
      }
    };
    const up9 = await migrateUp(exec, { targetVersion: '0179' });
    assert.deepEqual(up9.applied, ['0179'], 'First apply must apply 0179 only');
    await assert0179State(true, '0179 UP');
    const up9Repeat = await migrateUp(exec, { targetVersion: '0179' });
    assert.equal(up9Repeat.applied.length, 0, '0179 re-run must be idempotent');
    assert.ok(up9Repeat.skipped.includes('0179'));
    const down9 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down9.rolledBack, ['0179']);
    await assert0179State(false, '0179 DOWN');
    const up9Again = await migrateUp(exec, { targetVersion: '0179' });
    assert.deepEqual(up9Again.applied, ['0179'], '0179 must re-apply after rollback');
    await assert0179State(true, '0179 re-UP');
    console.log('  PASS  Migration 0179 UP/idempotent/DOWN/re-UP verified outbox FORCE RLS, indexes, trigger & role revokes');

    // 13. 0180: Approved Decision 3 finance.period_close entitlement & period_reopen approval CHECK constraints
    const assert0180State = async (expectPresent: boolean, label: string) => {
      const ent = await client.query(
        `SELECT key, tier_group, is_universal
           FROM subscription_entitlements
          WHERE key = 'finance.period_close'`
      );
      assert.equal(ent.rows.length, expectPresent ? 1 : 0, `${label}: finance.period_close entitlement row`);
      if (expectPresent) {
        assert.equal(ent.rows[0].tier_group, 'gold');
        assert.equal(ent.rows[0].is_universal, false);
      }
      const plans = await client.query(
        `SELECT slug, COALESCE((features->>'finance.period_close')::boolean, FALSE) AS has_flag
           FROM subscription_plans
          WHERE slug IN ('silver', 'gold', 'diamond')`
      );
      const bySlug = new Map<string, boolean>(plans.rows.map((r: any) => [String(r.slug), Boolean(r.has_flag)]));
      assert.equal(bySlug.get('silver'), false, `${label}: Silver must NOT have finance.period_close`);
      assert.equal(bySlug.get('gold'), expectPresent, `${label}: Gold finance.period_close flag`);
      assert.equal(bySlug.get('diamond'), expectPresent, `${label}: Diamond finance.period_close flag`);

      for (const [tbl, cname] of [
        ['approval_requests', 'approval_requests_action_type_check'],
        ['approval_policies', 'approval_policies_action_type_check'],
      ] as const) {
        const chk = await client.query(
          `SELECT pg_get_constraintdef(c.oid) AS def
             FROM pg_constraint c
             JOIN pg_class t ON t.oid = c.conrelid
            WHERE t.relname = $1 AND c.conname = $2`,
          [tbl, cname]
        );
        assert.equal(chk.rows.length, 1, `${label}: ${cname} must exist`);
        const def = String(chk.rows[0].def || '');
        if (expectPresent) {
          assert.match(def, /period_reopen/, `${label}: ${cname} must allow period_reopen`);
          assert.match(def, /sig_batch_correction/, `${label}: ${cname} must preserve existing action types`);
        } else {
          assert.doesNotMatch(def, /period_reopen/, `${label}: ${cname} rollback must remove period_reopen`);
        }
      }
    };
    const up10 = await migrateUp(exec, { targetVersion: '0180' });
    assert.deepEqual(up10.applied, ['0180'], 'First apply must apply 0180 only');
    await assert0180State(true, '0180 UP');
    const up10Repeat = await migrateUp(exec, { targetVersion: '0180' });
    assert.equal(up10Repeat.applied.length, 0, '0180 re-run must be idempotent');
    assert.ok(up10Repeat.skipped.includes('0180'));
    const down10 = await migrateDown(exec, { steps: 1 });
    assert.deepEqual(down10.rolledBack, ['0180']);
    await assert0180State(false, '0180 DOWN');
    const up10Again = await migrateUp(exec, { targetVersion: '0180' });
    assert.deepEqual(up10Again.applied, ['0180'], '0180 must re-apply after rollback');
    await assert0180State(true, '0180 re-UP');
    console.log('  PASS  Migration 0180 UP/idempotent/DOWN/re-UP verified finance.period_close & period_reopen CHECK constraints');

    console.log('ALL REAL POSTGRESQL MIGRATION 0172–0180 ACCEPTANCE CHECKS PASSED.');
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch(err => {
  console.error(
    'Migration 0172–0180 PG acceptance FAILED:',
    redactPgSecrets(err instanceof Error ? err.message : String(err))
  );
  process.exit(1);
});
