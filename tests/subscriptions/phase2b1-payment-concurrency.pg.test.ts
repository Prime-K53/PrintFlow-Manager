/**
 * PrintFlow Manager — Phase 2B-1.3 Disposable Real PostgreSQL Concurrency Test
 *
 * PGlite is single-connection WASM PostgreSQL and serializes transactions in-process.
 * This suite exercises TRUE multi-connection PostgreSQL MVCC row locks (`FOR UPDATE`),
 * transaction-scoped advisory locks (`pg_advisory_xact_lock`), and unique-index race
 * conditions across independent pooled connections with explicit overlap barriers.
 *
 * Portability:
 *   - Runs independently outside Google AI Studio (Node.js >= 20 + `pg` + `tsx`).
 *   - ZERO PGlite dependency or silent fallback.
 *
 * Safety Gate (enforced BEFORE any migration or write):
 *   1. Refuses to run when TEST_POSTGRES_URL is unset:
 *      - throws (exit 1) when REQUIRE_TEST_POSTGRES=1/true (CI mode)
 *      - prints explicit SKIPPED notice otherwise
 *   2. Requires TEST_POSTGRES_DISPOSABLE_CONFIRMED=true.
 *   3. Blocks matching host/port/db against DATABASE_URL and SUPABASE_DB_URL.
 *   4. Extracts and blocks Supabase project refs matching SUPABASE_URL or
 *      PRODUCTION_SUPABASE_PROJECT_REF (comma-separated).
 *   5. Blocks any *.supabase.co / *.pooler.supabase.com target unless
 *      ALLOW_DISPOSABLE_SUPABASE_TEST=true AND ref is confirmed non-production.
 *   6. Requires current_database() to match TEST_POSTGRES_EXPECTED_DB (when set)
 *      or a clear disposable name pattern (never prod/production/live).
 *   7. Refuses non-empty unknown schemas (when schema_migrations is absent).
 *   8. Verifies distinct PostgreSQL backend PIDs on startup AND inside every scenario.
 *   9. Never prints credentials, usernames, or full connection URLs.
 *
 * Data Isolation & Cleanup:
 *   - Every run tags all created companies, users, invoices, references, and
 *     idempotency keys with a random `runTag`.
 *   - Because `subscription_audit_events` enforces an append-only trigger
 *     (`trg_sub_audit_immutable`) and FKs use `ON DELETE RESTRICT`, full cleanup
 *     must be performed by dropping/recreating the disposable test database
 *     (or destroying the ephemeral CI container) — never disabling audit triggers.
 *   - Migrations run on a single dedicated PoolClient adapter (with advisory lock),
 *     because db/migrator.ts issues BEGIN/COMMIT/exec() and db/migrations/* grant
 *     privileges on SCHEMA public.
 *
 * Usage (against a DISPOSABLE PostgreSQL database ONLY):
 *   TEST_POSTGRES_URL="postgresql://user:pass@localhost:5432/pms_test_disposable" \
 *   TEST_POSTGRES_DISPOSABLE_CONFIRMED=true \
 *   TEST_POSTGRES_EXPECTED_DB=pms_test_disposable \
 *     npx tsx tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { migrateUp } from '../../db/migrator.ts';
import type { PgPoolClient } from '../../src/server/dbPostgres.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  addCalendarMonths,
  createStandardSubscriptionInvoice,
  createSubscriptionInvoice,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  platformSuspendSubscription,
  submitManualPayment,
  verifyManualPayment,
} from '../../src/server/services/subscriptionService.ts';

interface PgPoolInstance {
  connect(): Promise<PgPoolClient>;
  query<R = any>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
  end(): Promise<void>;
}

const PgPool = (pg as unknown as { Pool: new (config: Record<string, unknown>) => PgPoolInstance }).Pool;

interface TestTx {
  query<R = any>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
  exec(sql: string): Promise<void>;
}

function redactSecrets(text: string): string {
  return String(text || '')
    .replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_POSTGRES_URL]')
    .replace(/https?:\/\/\S+/gi, m => {
      try {
        const u = new URL(m);
        return `${u.protocol}//[REDACTED_HOST]`;
      } catch {
        return '[REDACTED_URL]';
      }
    });
}

function createBarrier(parties: number) {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties) {
      release();
    }
    await gate;
  };
}

function safeSslForUrl(parsed: URL): false | { rejectUnauthorized: boolean } {
  const host = parsed.hostname.toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return false;
  return { rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true' };
}

function parseTargetIdentity(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`SAFETY STOP: ${label} is not a valid URL.`);
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(`SAFETY STOP: ${label} must use postgres:// or postgresql:// scheme.`);
  }
  return parsed;
}

function normalizeEndpoint(u: URL): string {
  const port = u.port || '5432';
  const db = decodeURIComponent(u.pathname || '').replace(/^\/+/, '').toLowerCase();
  return `${u.hostname.toLowerCase()}:${port}/${db}`;
}

function extractSupabaseRefFromDbUrl(u: URL): string | null {
  const host = u.hostname.toLowerCase();
  const direct = host.match(/^db\.([a-z0-9]{15,30})\.supabase\.co$/);
  if (direct) return direct[1];
  const user = decodeURIComponent(u.username || '').toLowerCase();
  if (host.includes('pooler.supabase.com')) {
    const parts = user.split('.');
    if (parts.length >= 2 && /^[a-z0-9]{15,30}$/.test(parts[parts.length - 1])) {
      return parts[parts.length - 1];
    }
  }
  return null;
}

function extractSupabaseRefFromApiUrl(rawUrl: string): string | null {
  if (!rawUrl.trim()) return null;
  try {
    const host = new URL(rawUrl.trim()).hostname.toLowerCase();
    const m = host.match(/^([a-z0-9]{15,30})\.supabase\.co$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function enforcePreConnectSafetyGate(rawTestUrl: string): URL {
  const testParsed = parseTargetIdentity(rawTestUrl, 'TEST_POSTGRES_URL');
  const testEndpoint = normalizeEndpoint(testParsed);

  if (process.env.TEST_POSTGRES_DISPOSABLE_CONFIRMED !== 'true') {
    throw new Error(
      'SAFETY STOP: TEST_POSTGRES_DISPOSABLE_CONFIRMED=true is required to confirm the target database is disposable and contains no live customer data.'
    );
  }

  for (const prodKey of ['DATABASE_URL', 'SUPABASE_DB_URL'] as const) {
    const rawProd = (process.env[prodKey] || '').trim();
    if (!rawProd) continue;
    const prodParsed = parseTargetIdentity(rawProd, prodKey);
    if (rawTestUrl === rawProd || testEndpoint === normalizeEndpoint(prodParsed)) {
      throw new Error(
        `SAFETY STOP: TEST_POSTGRES_URL targets the same endpoint/database as ${prodKey}. Refusing to run against production.`
      );
    }
    const prodRef = extractSupabaseRefFromDbUrl(prodParsed);
    const testRef = extractSupabaseRefFromDbUrl(testParsed);
    if (prodRef && testRef && prodRef === testRef) {
      throw new Error(
        `SAFETY STOP: TEST_POSTGRES_URL targets the same Supabase project reference as ${prodKey}.`
      );
    }
  }

  const testHost = testParsed.hostname.toLowerCase();
  const isSupabaseHost =
    testHost.endsWith('.supabase.co') || testHost.endsWith('.pooler.supabase.com');
  const testSupaRef = extractSupabaseRefFromDbUrl(testParsed);

  const blockedRefs = new Set<string>();
  const appSupaRef = extractSupabaseRefFromApiUrl(process.env.SUPABASE_URL || '');
  if (appSupaRef) blockedRefs.add(appSupaRef);
  for (const item of (process.env.PRODUCTION_SUPABASE_PROJECT_REF || '').split(',')) {
    const ref = item.trim().toLowerCase();
    if (ref) blockedRefs.add(ref);
  }

  if (testSupaRef && blockedRefs.has(testSupaRef)) {
    throw new Error(
      'SAFETY STOP: TEST_POSTGRES_URL matches a blocked production Supabase project reference (SUPABASE_URL / PRODUCTION_SUPABASE_PROJECT_REF).'
    );
  }

  if (isSupabaseHost && process.env.ALLOW_DISPOSABLE_SUPABASE_TEST !== 'true') {
    throw new Error(
      'SAFETY STOP: Supabase-hosted target rejected by default. Use an ephemeral local/CI PostgreSQL instance, or set ALLOW_DISPOSABLE_SUPABASE_TEST=true only for a verified disposable non-production Supabase project.'
    );
  }

  return testParsed;
}

async function runMigrationsOnSingleClient(pool: PgPoolInstance, targetVersion: string): Promise<void> {
  const migClient = await pool.connect();
  try {
    // Serialize concurrent migration runners against the same disposable DB.
    await migClient.query(`SELECT pg_advisory_lock(1702130, 1)`);
    try {
      const executor = {
        exec: async (sql: string) => {
          await migClient.query(sql);
        },
        query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
          const res = await migClient.query<T>(sql, params);
          return { rows: res.rows };
        },
      };
      await migrateUp(executor, { targetVersion });
    } finally {
      await migClient.query(`SELECT pg_advisory_unlock(1702130, 1)`);
    }
  } finally {
    migClient.release();
  }
}

async function main() {
  const url = (process.env.TEST_POSTGRES_URL || '').trim();
  const requirePg = ['1', 'true', 'yes'].includes(
    (process.env.REQUIRE_TEST_POSTGRES || '').trim().toLowerCase()
  );

  if (!url) {
    const msg =
      'TEST_POSTGRES_URL is not set. Real multi-connection PostgreSQL concurrency was NOT executed in this environment.';
    if (requirePg) {
      throw new Error(`REQUIRED CHECK FAILED: ${msg}`);
    }
    console.log(`SKIPPED: ${msg}`);
    return;
  }

  const parsedUrl = enforcePreConnectSafetyGate(url);

  const pool = new PgPool({
    connectionString: url,
    max: 10,
    ssl: safeSslForUrl(parsedUrl),
    connectionTimeoutMillis: 15000,
  });

  const withTx = async <T>(
    fn: (tx: TestTx, pid: number) => Promise<T>,
    opts: { beforeWork?: () => Promise<void> } = {}
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL app.bypass_rls = 'on';`);
      const pidRes = await client.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`);
      const pid = Number(pidRes.rows[0].pid);
      if (opts.beforeWork) {
        await opts.beforeWork();
      }
      const tx: TestTx = {
        query: <R = any>(sql: string, params?: unknown[]) => client.query<R>(sql, params),
        exec: async (sql: string) => {
          await client.query(sql);
        },
      };
      const result = await fn(tx, pid);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Connection already terminated or unusable.
      }
      throw err;
    } finally {
      client.release();
    }
  };

  try {
    // Post-connect safety gate: verify disposable DB identity & two distinct backend PIDs.
    const probeA = await pool.connect();
    const probeB = await pool.connect();
    try {
      const [rA, rB] = await Promise.all([
        probeA.query<{ pid: number; db: string }>(
          `SELECT pg_backend_pid() AS pid, current_database() AS db`
        ),
        probeB.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`),
      ]);
      const dbName = String(rA.rows[0].db || '');
      const pidA = Number(rA.rows[0].pid);
      const pidB = Number(rB.rows[0].pid);
      assert.notEqual(pidA, pidB, 'Expected two independent PostgreSQL backend PIDs');

      if (/^(prod|production|live|main)$/i.test(dbName)) {
        throw new Error(
          `SAFETY STOP: Connected database "${dbName}" looks like a production database name.`
        );
      }

      const expectedDb = (process.env.TEST_POSTGRES_EXPECTED_DB || '').trim();
      if (expectedDb) {
        if (dbName !== expectedDb) {
          throw new Error(
            `SAFETY STOP: Connected database "${dbName}" does not match TEST_POSTGRES_EXPECTED_DB ("${expectedDb}").`
          );
        }
      } else if (!/(^|[_-])(test|ci|disposable|ephemeral|sandbox|local)([_-]|$)/i.test(dbName)) {
        throw new Error(
          `SAFETY STOP: Database "${dbName}" does not match a disposable naming pattern. Set TEST_POSTGRES_EXPECTED_DB="${dbName}" to explicitly confirm this disposable target.`
        );
      }

      const migCheck = await probeA.query<{ exists: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = 'schema_migrations'
         ) AS exists`
      );
      if (!migCheck.rows[0]?.exists) {
        const tblCount = await probeA.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM information_schema.tables WHERE table_schema = 'public'`
        );
        if (Number(tblCount.rows[0].cnt) > 0) {
          throw new Error(
            'SAFETY STOP: Target public schema is non-empty and has no schema_migrations table. Refusing to run migrations on an unrecognized database.'
          );
        }
      }

      console.log(
        `Connected to verified disposable PostgreSQL db="${dbName}" with independent PIDs (${pidA}, ${pidB}).`
      );
    } finally {
      probeA.release();
      probeB.release();
    }

    await runMigrationsOnSingleClient(pool, '0176');

    const runTag = crypto.randomBytes(4).toString('hex');
    const setup = await withTx(async tx => {
      const u = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ($1, $2, 'PG Conc Tester', 'hash', TRUE)
         RETURNING id`,
        [`pg_conc_${runTag}`, `pg_conc_${runTag}@example.test`]
      );
      const uid = Number(u.rows[0].id);

      const mkCompany = async (label: string) => {
        const c = await tx.query<{ id: number }>(
          `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol, account_classification)
           VALUES ($1, $2, $2, 'MWK', 'K', 'production')
           RETURNING id`,
          [`pg-conc-${label}-${runTag}`, `PG Conc ${label} ${runTag}`]
        );
        return Number(c.rows[0].id);
      };

      const silver = (await getPlanBySlug(tx as any, 'silver'))!;
      assert.ok(silver, 'Silver plan must exist after migrations');
      // The production catalogue intentionally has no invented prices.  Seed
      // disposable test-only values so the upgrade ordering path is meaningful.
      await tx.query(`UPDATE subscription_plans SET monthly_price = CASE slug WHEN 'gold' THEN 100.00 WHEN 'diamond' THEN 200.00 ELSE monthly_price END, annual_price = CASE slug WHEN 'gold' THEN 1000.00 WHEN 'diamond' THEN 2000.00 ELSE annual_price END WHERE slug IN ('gold','diamond')`);

      const mkCompanyWithSubAndInv = async (label: string, invoiceCount = 1) => {
        const cid = await mkCompany(label);
        await tx.query(
          `INSERT INTO subscriptions (company_id, plan_id, owner_user_id, status)
           VALUES ($1, $2, $3, 'trial')`,
          [cid, silver.id, uid]
        );
        const sub = (await getCompanySubscription(tx as any, cid))!;
        const fileRes = await tx.query<{ id: number }>(
          `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
           VALUES ($1, 'local', 'receipt.pdf', 'application/pdf', 2048, $2, $3, $4)
           RETURNING id`,
          [
            cid,
            crypto.createHash('sha256').update(`r-${label}-${runTag}`).digest('hex'),
            `evidence/${cid}/${crypto.randomUUID()}.pdf`,
            uid,
          ]
        );
        const fileId = Number(fileRes.rows[0].id);
        const invoices: number[] = [];
        await seedTestSellerProfile(tx as any, uid);
        for (let i = 0; i < invoiceCount; i++) {
          const inv = await createSubscriptionInvoice(tx as any, {
            companyId: cid,
            subscriptionId: sub.id,
            invoiceType: 'new',
            planId: silver.id,
            billingCycle: 'monthly',
            subtotal: '50000.00',
            createdBy: uid,
          });
          invoices.push(Number(inv.id));
        }
        return { companyId: cid, subscriptionId: sub.id, fileId, invoices };
      };

      const s1 = await mkCompanyWithSubAndInv('s1');
      const s2 = await mkCompanyWithSubAndInv('s2');
      const s3 = await mkCompanyWithSubAndInv('s3');
      const s4 = await mkCompanyWithSubAndInv('s4');
      const s5a = await mkCompanyWithSubAndInv('s5a');
      const s5b = await mkCompanyWithSubAndInv('s5b');
      const s6 = await mkCompanyWithSubAndInv('s6');

      return { uid, s1, s2, s3, s4, s5a, s5b, s6 };
    });

    const actor = { userId: setup.uid, username: `pg_conc_${runTag}`, scope: 'owner' as const };
    const adminActor = { userId: setup.uid, username: `pg_conc_${runTag}` };
    const checkAuditCount = async (companyId: number, eventType: string) =>
      withTx(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = $2`,
          [companyId, eventType]
        );
        return Number(r.rows[0].cnt);
      });

    // ─── Scenario 1: Two different valid refs submitted simultaneously for SAME invoice ───
    {
      const barrier = createBarrier(2);
      const pids: number[] = [];
      const res = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s1.companyId,
              invoiceId: setup.s1.invoices[0],
              paymentMethod: 'bank_transfer',
              paymentReference: `S1-REF-A-${runTag}`,
              amountPaid: '50000.00',
              paidOn: '2026-12-20',
              evidenceStoredFileId: setup.s1.fileId,
              notes: 'Transfer A',
              actor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s1.companyId,
              invoiceId: setup.s1.invoices[0],
              paymentMethod: 'bank_transfer',
              paymentReference: `S1-REF-B-${runTag}`,
              amountPaid: '50000.00',
              paidOn: '2026-12-20',
              evidenceStoredFileId: setup.s1.fileId,
              notes: 'Transfer B',
              actor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 1 must overlap on distinct PG backend PIDs');
      assert.equal(res.filter(r => r.status === 'fulfilled').length, 1);
      const rej = res.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rej.reason.statusCode, 409);
      assert.equal(rej.reason.code, 'PAYMENT_ALREADY_PENDING');
      assert.equal(await checkAuditCount(setup.s1.companyId, 'PAYMENT_SUBMITTED'), 1);

      const dbSubCount = await withTx(async tx =>
        Number(
          (
            await tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions WHERE invoice_id = $1`,
              [setup.s1.invoices[0]]
            )
          ).rows[0].cnt
        )
      );
      assert.equal(dbSubCount, 1);
      console.log('  PASS  PG Scenario 1: Two different valid refs on same invoice -> 1 accepted, 1 409 PAYMENT_ALREADY_PENDING');
    }

    // ─── Scenario 2: Simultaneous requests with SAME Idempotency-Key & IDENTICAL payload ───
    {
      const barrier = createBarrier(2);
      const idemKey = `pg-idem-same-${runTag}`;
      const pids: number[] = [];
      const payload = {
        companyId: setup.s2.companyId,
        invoiceId: setup.s2.invoices[0],
        paymentMethod: 'bank_transfer',
        paymentReference: `S2-SAME-${runTag}`,
        amountPaid: '50000.00',
        paidOn: '2026-12-21',
        evidenceStoredFileId: setup.s2.fileId,
        notes: 'Line 1\r\nLine 2  ',
        idempotencyKey: idemKey,
        actor,
      };
      const res = await Promise.all([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, payload);
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, { ...payload, notes: 'Line 1\nLine 2' });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 2 must overlap on distinct PG backend PIDs');
      assert.equal(res.filter(r => !r.idempotentReplay).length, 1, 'Exactly one fresh creation expected');
      assert.equal(res.filter(r => r.idempotentReplay).length, 1, 'Exactly one idempotentReplay=true expected (zero false 409)');
      assert.equal(Number(res[0].id), Number(res[1].id), 'Both responses must return the same submission id');
      assert.equal(await checkAuditCount(setup.s2.companyId, 'PAYMENT_SUBMITTED'), 1);
      console.log('  PASS  PG Scenario 2: Same Idempotency-Key + identical payload -> 1 created, 1 idempotentReplay=true');
    }

    // ─── Scenario 3: Simultaneous requests with SAME Idempotency-Key & DIFFERENT payloads ───
    {
      const barrier = createBarrier(2);
      const idemKey = `pg-idem-diff-${runTag}`;
      const pids: number[] = [];
      const res = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s3.companyId,
              invoiceId: setup.s3.invoices[0],
              paymentMethod: 'bank_transfer',
              paymentReference: `S3-DIFF-${runTag}`,
              amountPaid: '50000.00',
              paidOn: '2026-12-21',
              evidenceStoredFileId: setup.s3.fileId,
              notes: 'Original note',
              idempotencyKey: idemKey,
              actor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s3.companyId,
              invoiceId: setup.s3.invoices[0],
              paymentMethod: 'mobile_money',
              paymentReference: `S3-DIFF-${runTag}`,
              amountPaid: '50000.00',
              paidOn: '2026-12-21',
              evidenceStoredFileId: setup.s3.fileId,
              notes: 'Tampered method/note',
              idempotencyKey: idemKey,
              actor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 3 must overlap on distinct PG backend PIDs');
      assert.equal(res.filter(r => r.status === 'fulfilled').length, 1);
      const rej = res.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rej.reason.statusCode, 409);
      assert.equal(rej.reason.code, 'IDEMPOTENCY_KEY_CONFLICT');
      assert.equal(await checkAuditCount(setup.s3.companyId, 'PAYMENT_SUBMITTED'), 1);
      console.log('  PASS  PG Scenario 3: Same Idempotency-Key + different payload -> 1 accepted, 1 409 IDEMPOTENCY_KEY_CONFLICT');
    }

    // ─── Scenario 4: Two different submissions racing approval on SAME invoice ───
    {
      const sub1 = await withTx(tx =>
        submitManualPayment(tx as any, {
          companyId: setup.s4.companyId,
          invoiceId: setup.s4.invoices[0],
          paymentMethod: 'bank_transfer',
          paymentReference: `S4-APP-1-${runTag}`,
          amountPaid: '50000.00',
          evidenceStoredFileId: setup.s4.fileId,
          actor,
        })
      );
      await assert.rejects(
        () =>
          withTx(tx =>
            tx.query(
              `INSERT INTO subscription_payment_submissions (
                 company_id, subscription_id, invoice_id, payment_method, payment_reference,
                 normalized_reference, amount_paid, currency, status, submitted_by
               ) VALUES ($1, $2, $3, 'bank_transfer', $4, $5, 50000.00, 'MWK', 'pending_verification', $6)`,
              [
                setup.s4.companyId,
                setup.s4.subscriptionId,
                setup.s4.invoices[0],
                `S4-APP-2-${runTag}`,
                `S4APP2${runTag.toUpperCase()}`,
                setup.uid,
              ]
            )
          ),
        (err: any) => err?.code === '23505'
      );

      const sub2Id = await withTx(async tx => {
        const r = await tx.query<{ id: number }>(
          `INSERT INTO subscription_payment_submissions (
             company_id, subscription_id, invoice_id, payment_method, payment_reference,
             normalized_reference, amount_paid, currency, status, submitted_by,
             verified_by, verified_at, rejection_reason
           ) VALUES ($1, $2, $3, 'bank_transfer', $4, $5, 50000.00, 'MWK', 'rejected', $6, $6, NOW(), 'superseded')
           RETURNING id`,
          [
            setup.s4.companyId,
            setup.s4.subscriptionId,
            setup.s4.invoices[0],
            `S4-APP-2-${runTag}`,
            `S4APP2${runTag.toUpperCase()}`,
            setup.uid,
          ]
        );
        return Number(r.rows[0].id);
      });

      const barrier = createBarrier(2);
      const pids: number[] = [];
      const race = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId: Number(sub1.id),
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId: sub2Id,
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 4 must overlap on distinct PG backend PIDs');
      assert.equal(race.filter(r => r.status === 'fulfilled').length, 1);
      const rej = race.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal(rej.reason.statusCode, 409);

      // Verify DB partial unique index blocks a second 'approved' row even directly.
      await assert.rejects(
        () =>
          withTx(tx =>
            tx.query(
              `UPDATE subscription_payment_submissions SET status = 'approved' WHERE id = $1`,
              [sub2Id]
            )
          ),
        (err: any) => err?.code === '23505'
      );

      const state = await withTx(async tx => {
        const inv = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_invoices WHERE id = $1`,
          [setup.s4.invoices[0]]
        );
        const approvedCnt = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_payment_submissions WHERE invoice_id = $1 AND status = 'approved'`,
          [setup.s4.invoices[0]]
        );
        const sub = await getCompanySubscription(tx as any, setup.s4.companyId);
        return { invStatus: inv.rows[0].status, approvedCnt: Number(approvedCnt.rows[0].cnt), sub };
      });
      assert.equal(state.invStatus, 'paid');
      assert.equal(state.approvedCnt, 1);
      assert.equal(state.sub!.status, 'active');
      const expectedEnd = addCalendarMonths(new Date(state.sub!.currentPeriodStart!), 1);
      assert.equal(
        new Date(state.sub!.currentPeriodEnd!).toISOString(),
        expectedEnd.toISOString(),
        `Expected 1 calendar-month period ending ${expectedEnd.toISOString()}, got ${state.sub!.currentPeriodEnd}`
      );
      assert.equal(await checkAuditCount(setup.s4.companyId, 'PAYMENT_APPROVED'), 1);
      assert.equal(await checkAuditCount(setup.s4.companyId, 'SUBSCRIPTION_ACTIVATED'), 1);
      console.log('  PASS  PG Scenario 4: Two submissions racing approval -> 1 settlement, 30-day extension, 1 audit event');
    }

    // ─── Scenario 5: Simultaneous duplicate payment references across two companies ───
    {
      const barrier = createBarrier(2);
      const pids: number[] = [];
      const dupRace = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s5a.companyId,
              invoiceId: setup.s5a.invoices[0],
              paymentMethod: 'bank_transfer',
              paymentReference: `PG-RACE-REF-${runTag}`,
              amountPaid: '50000.00',
              actor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: setup.s5b.companyId,
              invoiceId: setup.s5b.invoices[0],
              paymentMethod: 'bank_transfer',
              paymentReference: `pg race ref ${runTag}`,
              amountPaid: '50000.00',
              actor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 5 must overlap on distinct PG backend PIDs');
      assert.equal(dupRace.filter(r => r.status === 'fulfilled').length, 1);
      const dupRej = dupRace.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal(dupRej.reason.statusCode, 409);
      assert.equal(dupRej.reason.code, 'DUPLICATE_PAYMENT_REFERENCE');
      const totalSubAudits =
        (await checkAuditCount(setup.s5a.companyId, 'PAYMENT_SUBMITTED')) +
        (await checkAuditCount(setup.s5b.companyId, 'PAYMENT_SUBMITTED'));
      assert.equal(totalSubAudits, 1);
      console.log('  PASS  PG Scenario 5: Simultaneous duplicate payment references -> 1 accepted, 1 409 DUPLICATE_PAYMENT_REFERENCE');
    }

    // ─── Scenario 6: Concurrent approval retries on the same submission ───
    {
      const submitted = await withTx(tx =>
        submitManualPayment(tx as any, {
          companyId: setup.s6.companyId,
          invoiceId: setup.s6.invoices[0],
          paymentMethod: 'bank_transfer',
          paymentReference: `S6-RETRY-${runTag}`,
          amountPaid: '50000.00',
          evidenceStoredFileId: setup.s6.fileId,
          actor,
        })
      );
      const barrier = createBarrier(3);
      const pids: number[] = [];
      const appRace = await Promise.all([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId: Number(submitted.id),
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId: Number(submitted.id),
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId: Number(submitted.id),
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 3, 'Scenario 6 must overlap across 3 independent PG backend PIDs');
      assert.equal(appRace.filter(r => !r.idempotentReplay).length, 1);
      assert.equal(appRace.filter(r => r.idempotentReplay).length, 2);

      const finalSub = await withTx(tx => getCompanySubscription(tx as any, setup.s6.companyId));
      const expectedFinalEnd = addCalendarMonths(new Date(finalSub!.currentPeriodStart!), 1);
      assert.equal(
        new Date(finalSub!.currentPeriodEnd!).toISOString(),
        expectedFinalEnd.toISOString(),
        `Expected single 1 calendar-month extension ending ${expectedFinalEnd.toISOString()}, got ${finalSub!.currentPeriodEnd}`
      );
      assert.equal(await checkAuditCount(setup.s6.companyId, 'PAYMENT_APPROVED'), 1);
      assert.equal(await checkAuditCount(setup.s6.companyId, 'SUBSCRIPTION_ACTIVATED'), 1);
      console.log('  PASS  PG Scenario 6: 3-way concurrent approval retry -> 1 fresh, 2 idempotentReplay, 1 extension, 1 audit event');
    }

    // Seed disposable test-only Silver prices before Scenario 7 (downgrade guard)
    // and keep them in place for Scenarios 8 & 10.
    await withTx(async tx => {
      await tx.query(
        `UPDATE subscription_plans
            SET monthly_price = 50.00,
                annual_price = 500.00
          WHERE slug = 'silver'`
      );
    });

    // ─── Scenario 7: upgrade-proration request idempotency and obligation lock ───
    {
      const barrier = createBarrier(2);
      const key = `pg-upgrade-${runTag}`;
      const pids: number[] = [];
      const same = await Promise.all([
        withTx((tx, pid) => { pids.push(pid); return createUpgradeProrationInvoice(tx as any, { companyId: setup.s4.companyId, targetPlanSlug: 'gold', billingCycle: 'monthly', createdBy: setup.uid, idempotencyKey: key }); }, { beforeWork: barrier }),
        withTx((tx, pid) => { pids.push(pid); return createUpgradeProrationInvoice(tx as any, { companyId: setup.s4.companyId, targetPlanSlug: 'gold', billingCycle: 'monthly', createdBy: setup.uid, idempotencyKey: key }); }, { beforeWork: barrier }),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 7 must overlap across distinct backend PIDs');
      assert.equal(same.filter(x => !x.idempotentReplay).length, 1);
      assert.equal(same.filter(x => x.idempotentReplay).length, 1);
      await assert.rejects(
        () => withTx(tx => createUpgradeProrationInvoice(tx as any, { companyId: setup.s4.companyId, targetPlanSlug: 'diamond', billingCycle: 'monthly', createdBy: setup.uid, idempotencyKey: key })),
        (err: any) => err?.code === 'IDEMPOTENCY_KEY_REUSED'
      );
      await assert.rejects(
        () => withTx(tx => createUpgradeProrationInvoice(tx as any, { companyId: setup.s4.companyId, targetPlanSlug: 'diamond', billingCycle: 'monthly', createdBy: setup.uid, idempotencyKey: `${key}-another` })),
        (err: any) => err?.code === 'UPGRADE_PRORATION_ALREADY_OPEN'
      );
      await assert.rejects(
        () => withTx(tx => createUpgradeProrationInvoice(tx as any, { companyId: setup.s3.companyId, targetPlanSlug: 'silver', billingCycle: 'monthly', createdBy: setup.uid, idempotencyKey: `${key}-downgrade` })),
        (err: any) => err?.code === 'DOWNGRADE_PRORATION_FORBIDDEN'
      );
      console.log('  PASS  PG Scenario 7: concurrent upgrade requests -> one obligation, replay, and downgrade rejection');
    }

    // Helper to create an isolated company + trial silver subscription (+ optional evidence file & open invoice).
    const setupFreshCompany = async (label: string, withOpenNewInvoice: boolean) =>
      withTx(async tx => {
        const silver = (await getPlanBySlug(tx as any, 'silver'))!;
        const c = await tx.query<{ id: number }>(
          `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol, account_classification)
           VALUES ($1, $2, $2, 'MWK', 'K', 'production')
           RETURNING id`,
          [`pg-conc-${label}-${runTag}`, `PG Conc ${label} ${runTag}`]
        );
        const cid = Number(c.rows[0].id);
        await tx.query(
          `INSERT INTO subscriptions (company_id, plan_id, owner_user_id, status)
           VALUES ($1, $2, $3, 'trial')`,
          [cid, silver.id, setup.uid]
        );
        const sub = (await getCompanySubscription(tx as any, cid))!;
        const fileRes = await tx.query<{ id: number }>(
          `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
           VALUES ($1, 'local', 'receipt.pdf', 'application/pdf', 2048, $2, $3, $4)
           RETURNING id`,
          [
            cid,
            crypto.createHash('sha256').update(`r-${label}-${runTag}`).digest('hex'),
            `evidence/${cid}/${crypto.randomUUID()}.pdf`,
            setup.uid,
          ]
        );
        const fileId = Number(fileRes.rows[0].id);
        let invoiceId: number | null = null;
        if (withOpenNewInvoice) {
          const inv = await createSubscriptionInvoice(tx as any, {
            companyId: cid,
            subscriptionId: sub.id,
            invoiceType: 'new',
            planId: silver.id,
            billingCycle: 'monthly',
            subtotal: '50.00',
            createdBy: setup.uid,
          });
          invoiceId = Number(inv.id);
        }
        return { companyId: cid, subscriptionId: sub.id, silverId: silver.id, fileId, invoiceId };
      });

    // ─── Scenario 8: Migration 0176 standard invoice idempotency race ('new' / 'renewal') ───
    {
      const s8 = await setupFreshCompany('s8', false);
      const barrier = createBarrier(2);
      const stdKey = `pg-std-inv-${runTag}`;
      const pids: number[] = [];
      const same = await Promise.all([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return createStandardSubscriptionInvoice(tx as any, {
              companyId: s8.companyId,
              invoiceType: 'new',
              planSlug: 'silver',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: stdKey,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return createStandardSubscriptionInvoice(tx as any, {
              companyId: s8.companyId,
              invoiceType: 'new',
              planSlug: 'silver',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: stdKey,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 8 must overlap on distinct PG backend PIDs');
      assert.equal(same.filter(r => !r.idempotentReplay).length, 1, 'Expected exactly 1 fresh standard invoice');
      assert.equal(same.filter(r => r.idempotentReplay).length, 1, 'Expected exactly 1 idempotentReplay=true');
      assert.equal(Number(same[0].invoice.id), Number(same[1].invoice.id), 'Both calls must return same invoice id');

      await assert.rejects(
        () =>
          withTx(tx =>
            createStandardSubscriptionInvoice(tx as any, {
              companyId: s8.companyId,
              invoiceType: 'new',
              planSlug: 'silver',
              billingCycle: 'annual',
              createdBy: setup.uid,
              idempotencyKey: stdKey,
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'IDEMPOTENCY_KEY_REUSED'
      );
      await assert.rejects(
        () =>
          withTx(tx =>
            createStandardSubscriptionInvoice(tx as any, {
              companyId: s8.companyId,
              invoiceType: 'renewal',
              planSlug: 'silver',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: stdKey,
            })
          ),
        (err: any) => err?.statusCode === 409 && err?.code === 'IDEMPOTENCY_KEY_REUSED'
      );
      // Prove partial unique index uq_sub_invoice_standard_idempotency enforces uniqueness across 'new' & 'renewal' at DB level.
      await assert.rejects(
        () =>
          withTx(tx =>
            tx.query(
              `INSERT INTO subscription_invoices (
                 company_id, subscription_id, invoice_number, invoice_type, plan_id,
                 billing_cycle, subtotal, proration_credit, total_amount, currency, status,
                 idempotency_key, idempotency_request_hash, created_by
               ) VALUES ($1, $2, $3, 'renewal', $4, 'monthly', 50.00, 0.00, 50.00, 'MWK', 'open', $5, $6, $7)`,
              [
                s8.companyId,
                s8.subscriptionId,
                `SUB-PG8-DUP-${runTag}`,
                s8.silverId,
                stdKey,
                '0'.repeat(64),
                setup.uid,
              ]
            )
          ),
        (err: any) => err?.code === '23505'
      );
      const stdCnt = await withTx(async tx =>
        Number(
          (
            await tx.query<{ cnt: string }>(
              `SELECT COUNT(*)::text AS cnt FROM subscription_invoices WHERE company_id = $1 AND idempotency_key = $2`,
              [s8.companyId, stdKey]
            )
          ).rows[0].cnt
        )
      );
      assert.equal(stdCnt, 1, 'Scenario 8 must persist exactly 1 invoice for the shared idempotency key');
      console.log('  PASS  PG Scenario 8: 0176 standard invoice idempotency -> 1 invoice, replay, reuse rejection, 23505 DB index');
    }

    // ─── Scenario 9: submitManualPayment racing platformSuspendSubscription ───
    {
      const s9 = await setupFreshCompany('s9', true);
      const barrier = createBarrier(2);
      const pids: number[] = [];
      const [submitRes, suspendRes] = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return submitManualPayment(tx as any, {
              companyId: s9.companyId,
              invoiceId: s9.invoiceId!,
              paymentMethod: 'bank_transfer',
              paymentReference: `S9-SUSP-${runTag}`,
              amountPaid: '50.00',
              evidenceStoredFileId: s9.fileId,
              actor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return platformSuspendSubscription(tx as any, {
              companyId: s9.companyId,
              reason: 'PG16 suspension race verification',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assert.equal(new Set(pids).size, 2, 'Scenario 9 must overlap on distinct PG backend PIDs');
      assert.equal(suspendRes.status, 'fulfilled', 'platformSuspendSubscription must succeed');
      assert.equal(await checkAuditCount(s9.companyId, 'PLATFORM_SUBSCRIPTION_SUSPENDED'), 1);

      const post = await withTx(async tx => {
        const sub = await getCompanySubscription(tx as any, s9.companyId);
        const inv = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_invoices WHERE id = $1`,
          [s9.invoiceId]
        );
        const pays = await tx.query<{ id: number; status: string }>(
          `SELECT id, status FROM subscription_payment_submissions WHERE invoice_id = $1`,
          [s9.invoiceId]
        );
        return { sub, invStatus: inv.rows[0].status, pays: pays.rows };
      });
      assert.equal(post.sub!.status, 'suspended', 'Final subscription status must be suspended');

      if (submitRes.status === 'rejected') {
        // Suspend acquired lock first -> submit rejected cleanly.
        assert.equal((submitRes.reason as any)?.statusCode, 409);
        assert.equal((submitRes.reason as any)?.code, 'SUBSCRIPTION_SUSPENDED');
        assert.equal(post.pays.length, 0);
        assert.equal(post.invStatus, 'open');
        assert.equal(await checkAuditCount(s9.companyId, 'PAYMENT_SUBMITTED'), 0);
      } else {
        // Submit acquired lock first -> stays pending; approval cannot bypass suspension.
        assert.equal(post.pays.length, 1);
        assert.equal(post.pays[0].status, 'pending_verification');
        assert.equal(post.invStatus, 'pending_verification');
        assert.equal(await checkAuditCount(s9.companyId, 'PAYMENT_SUBMITTED'), 1);
        await assert.rejects(
          () =>
            withTx(tx =>
              verifyManualPayment(tx as any, {
                submissionId: Number(post.pays[0].id),
                decision: 'approve',
                actor: adminActor,
              })
            ),
          (err: any) => err?.statusCode === 409 && err?.code === 'SUBSCRIPTION_SUSPENDED'
        );
      }
      console.log('  PASS  PG Scenario 9: submitManualPayment vs platformSuspendSubscription -> zero deadlock, suspension enforced');
    }

    // ─── Scenario 10: Stale upgrade_proration approval waiting on early renewal approval ───
    // Note: Deterministically holds the renewal tx uncommitted until the stale upgrade tx
    // blocks on the subscriptions FOR UPDATE row lock (confirmed via pg_stat_activity),
    // then commits renewal and verifies Phase 5C rolls back the stale upgrade cleanly
    // without losing prepaid renewal time. Reverse order (upgrade commits gold before a
    // stale silver renewal invoice commits) is documented separately because
    // activateOrRenewSubscription currently sets plan_id from the renewal invoice.
    {
      const s10 = await setupFreshCompany('s10', false);
      // 1. Activate Silver monthly.
      const { invoice: newInv } = await withTx(tx =>
        createStandardSubscriptionInvoice(tx as any, {
          companyId: s10.companyId,
          invoiceType: 'new',
          planSlug: 'silver',
          billingCycle: 'monthly',
          createdBy: setup.uid,
          idempotencyKey: `s10-new-${runTag}`,
        })
      );
      const newPay = await withTx(tx =>
        submitManualPayment(tx as any, {
          companyId: s10.companyId,
          invoiceId: Number(newInv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: `S10-NEW-${runTag}`,
          amountPaid: String(newInv.total_amount),
          evidenceStoredFileId: s10.fileId,
          actor,
        })
      );
      await withTx(tx =>
        verifyManualPayment(tx as any, {
          submissionId: Number(newPay.id),
          decision: 'approve',
          actor: adminActor,
        })
      );
      const activeSub = (await withTx(tx => getCompanySubscription(tx as any, s10.companyId)))!;
      const t1Iso = new Date(activeSub.currentPeriodEnd!).toISOString();

      // 2. Issue mid-period upgrade_proration invoice (records basePeriodEnd = T1) and submit payment.
      const { invoice: upgInv } = await withTx(tx =>
        createUpgradeProrationInvoice(tx as any, {
          companyId: s10.companyId,
          targetPlanSlug: 'gold',
          billingCycle: 'monthly',
          createdBy: setup.uid,
          idempotencyKey: `s10-upg-${runTag}`,
        })
      );
      assert.equal(
        new Date(upgInv.metadata.basePeriodEnd).toISOString(),
        t1Iso,
        'Scenario 10 upgrade invoice must record basePeriodEnd = T1'
      );
      const upgPay = await withTx(tx =>
        submitManualPayment(tx as any, {
          companyId: s10.companyId,
          invoiceId: Number(upgInv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: `S10-UPG-${runTag}`,
          amountPaid: String(upgInv.total_amount),
          evidenceStoredFileId: s10.fileId,
          actor,
        })
      );

      // 3. Issue early renewal invoice (Silver monthly) and submit payment.
      const { invoice: renInv } = await withTx(tx =>
        createStandardSubscriptionInvoice(tx as any, {
          companyId: s10.companyId,
          invoiceType: 'renewal',
          planSlug: 'silver',
          billingCycle: 'monthly',
          createdBy: setup.uid,
          idempotencyKey: `s10-ren-${runTag}`,
        })
      );
      const renPay = await withTx(tx =>
        submitManualPayment(tx as any, {
          companyId: s10.companyId,
          invoiceId: Number(renInv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: `S10-REN-${runTag}`,
          amountPaid: String(renInv.total_amount),
          evidenceStoredFileId: s10.fileId,
          actor,
        })
      );

      // 4. Multi-session lock contention across two distinct backend PIDs.
      let signalRenewalLocked!: () => void;
      const renewalLocked = new Promise<void>(resolve => {
        signalRenewalLocked = resolve;
      });
      let signalUpgradeStarted!: (pid: number) => void;
      const upgradeStarted = new Promise<number>(resolve => {
        signalUpgradeStarted = resolve;
      });

      const renewalTask = (async () => {
        const clientB = await pool.connect();
        let committed = false;
        try {
          await clientB.query('BEGIN');
          await clientB.query(`SET LOCAL app.bypass_rls = 'on';`);
          const pidB = Number((await clientB.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
          const txB: TestTx = {
            query: <R = any>(sql: string, params?: unknown[]) => clientB.query<R>(sql, params),
            exec: async (sql: string) => {
              await clientB.query(sql);
            },
          };
          const out = await verifyManualPayment(txB as any, {
            submissionId: Number(renPay.id),
            decision: 'approve',
            actor: adminActor,
          });
          // Signal that renewal holds the uncommitted subscriptions row lock.
          signalRenewalLocked();
          const pidA = await upgradeStarted;
          // Wait until PostgreSQL reports Tx A blocked on a row lock (max 3s).
          let sawLockWait = false;
          const deadline = Date.now() + 3000;
          while (Date.now() < deadline) {
            const w = await pool.query<{ wait_event_type: string | null }>(
              `SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1`,
              [pidA]
            );
            if (w.rows[0]?.wait_event_type === 'Lock') {
              sawLockWait = true;
              break;
            }
            await new Promise(r => setTimeout(r, 25));
          }
          await clientB.query('COMMIT');
          committed = true;
          return { pidB, sawLockWait, out };
        } finally {
          if (!committed) {
            try {
              await clientB.query('ROLLBACK');
            } catch {
              // ignore rollback error on dead socket
            }
          }
          clientB.release();
        }
      })();

      const upgradeTask = (async () => {
        await renewalLocked;
        let pidA = -1;
        try {
          await withTx(async (txA, pid) => {
            pidA = pid;
            signalUpgradeStarted(pid);
            return verifyManualPayment(txA as any, {
              submissionId: Number(upgPay.id),
              decision: 'approve',
              actor: adminActor,
            });
          });
          return { pidA, error: null as any };
        } catch (error) {
          return { pidA, error };
        }
      })();

      const [renResult, upgResult] = await Promise.all([renewalTask, upgradeTask]);
      assert.notEqual(renResult.pidB, upgResult.pidA, 'Scenario 10 must run on two distinct PG backend PIDs');
      assert.equal(renResult.sawLockWait, true, 'Scenario 10 must observe stale upgrade blocked on PG Lock');
      assert.ok(upgResult.error, 'Stale upgrade approval must fail after early renewal commits');
      assert.equal(upgResult.error.statusCode, 409);
      assert.equal(upgResult.error.code, 'PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW');

      const final = await withTx(async tx => {
        const sub = (await getCompanySubscription(tx as any, s10.companyId))!;
        const renInvRow = (await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [renInv.id])).rows[0];
        const renPayRow = (await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [renPay.id])).rows[0];
        const upgInvRow = (await tx.query<{ status: string }>(`SELECT status FROM subscription_invoices WHERE id = $1`, [upgInv.id])).rows[0];
        const upgPayRow = (await tx.query<{ status: string }>(`SELECT status FROM subscription_payment_submissions WHERE id = $1`, [upgPay.id])).rows[0];
        return { sub, renInvRow, renPayRow, upgInvRow, upgPayRow };
      });
      const expectedT2 = addCalendarMonths(new Date(t1Iso), 1).toISOString();
      assert.equal(final.renInvRow.status, 'paid');
      assert.equal(final.renPayRow.status, 'approved');
      assert.equal(final.upgInvRow.status, 'pending_verification', 'Rolled-back upgrade invoice must stay pending_verification');
      assert.equal(final.upgPayRow.status, 'pending_verification', 'Rolled-back upgrade payment must stay pending_verification');
      assert.equal(final.sub.planSlug, 'silver');
      assert.equal(new Date(final.sub.currentPeriodStart!).toISOString(), t1Iso);
      assert.equal(new Date(final.sub.currentPeriodEnd!).toISOString(), expectedT2);
      assert.equal(await checkAuditCount(s10.companyId, 'PAYMENT_APPROVED'), 2, 'Only new + renewal approvals should be audited');
      console.log('  PASS  PG Scenario 10: stale upgrade waiting on early renewal -> 409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW rollback, prepaid period preserved');
    }

    console.log('ALL 10 REAL POSTGRESQL MULTI-CONNECTION CONCURRENCY SCENARIOS PASSED.');
    console.log(`NOTE: Isolated test records tagged with runTag="${runTag}". Drop/recreate disposable DB for full cleanup (audit trigger intentionally blocks DELETE).`);
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  const detail = err instanceof Error ? redactSecrets(err.message) : redactSecrets(String(err));
  console.error('PostgreSQL concurrency test FAILED:', detail);
  process.exit(1);
});
