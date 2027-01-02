/**
 * PrintFlow Manager — Phase 9 Real PostgreSQL 16 Subscription Concurrency Suite
 *
 * Designed to execute in Phase 9 against a DISPOSABLE PostgreSQL 16 database
 * using TRUE multi-connection MVCC row locks (`FOR UPDATE`), advisory locks
 * (`pg_advisory_xact_lock`), unique indexes, and `SAVEPOINT` collision retry.
 *
 * ZERO PGlite dependency or silent fallback:
 *   - Skips explicitly when `TEST_POSTGRES_URL` is unset (exits 1 if
 *     `REQUIRE_TEST_POSTGRES=1`/`true`/`yes`).
 *   - Enforces `resolveSafePgTarget` + `verifyConnectedDisposablePg16` before
 *     any migration or write.
 *
 * Scenarios covered:
 *   1. Double approval of one payment proof
 *   2. Approval racing voiding (zero deadlock, mutually exclusive outcome)
 *   3. Two upgrade requests at once (same idempotency key + distinct keys)
 *   4. Duplicate standard invoice creation (idempotent replay + payload mismatch 409)
 *   5. Concurrent invoice number allocation + real 23505 SAVEPOINT collision recovery
 *
 * Usage (DISPOSABLE PostgreSQL 16 ONLY):
 *   TEST_POSTGRES_URL="postgresql://user:pass@localhost:5432/pms_test_disposable" \
 *   TEST_POSTGRES_DISPOSABLE_CONFIRMED=true \
 *   TEST_POSTGRES_EXPECTED_DB=pms_test_disposable \
 *     npx tsx tests/subscriptions/phase9-subscription-concurrency.pg.test.ts
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { migrateUp } from '../../db/migrator.ts';
import type { PgPoolClient } from '../../src/server/dbPostgres.ts';
import { seedTestSellerProfile } from '../helpers/testSellerProfile.ts';
import {
  redactPgSecrets,
  resolveSafePgTarget,
  verifyConnectedDisposablePg16,
} from '../helpers/pgTestSafety.ts';
import {
  createStandardSubscriptionInvoice,
  createSubscriptionInvoice,
  createUpgradeProrationInvoice,
  getCompanySubscription,
  getPlanBySlug,
  submitManualPayment,
  verifyManualPayment,
  voidPlatformInvoice,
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

function createBarrier(parties: number) {
  let arrived = 0;
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  return async () => {
    arrived += 1;
    if (arrived >= parties) release();
    await gate;
  };
}

function assertNoDeadlock(results: PromiseSettledResult<unknown>[], scenario: string): void {
  for (const r of results) {
    if (r.status === 'rejected') {
      const code = (r.reason as { code?: unknown })?.code;
      assert.notEqual(code, '40P01', `${scenario}: deadlock detected (SQLSTATE 40P01)`);
    }
  }
}

async function run(): Promise<void> {
  const safeTarget = resolveSafePgTarget('Phase 9 subscription concurrency suite');
  if (!safeTarget) return;

  const pool = new PgPool({
    connectionString: safeTarget.url,
    ssl: safeTarget.ssl,
    max: 16,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 15_000,
  });

  const withTx = async <T>(
    fn: (tx: TestTx, pid: number) => Promise<T>,
    opts: { beforeWork?: () => Promise<void> } = {}
  ): Promise<T> => {
    const client = await pool.connect();
    let began = false;
    try {
      const pidRes = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const pid = Number(pidRes.rows[0].pid);
      await client.query('BEGIN');
      began = true;
      if (opts.beforeWork) await opts.beforeWork();
      const tx: TestTx = {
        query: (sql, params) => client.query(sql, params as any),
        exec: sql => client.query(sql).then(() => undefined),
      };
      const out = await fn(tx, pid);
      await client.query('COMMIT');
      began = false;
      return out;
    } catch (err) {
      if (began) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  };

  const runTag = crypto.randomBytes(4).toString('hex');

  try {
    const c1 = await pool.connect();
    let info;
    try {
      info = await verifyConnectedDisposablePg16(c1, { minMajorVersion: 16 });
      console.log(`Connected to disposable PostgreSQL ${info.majorVersion} (${info.dbName})`);
      await migrateUp(
        {
          query: (sql, params) => c1.query(sql, params as any),
          exec: sql => c1.query(sql).then(() => undefined),
        },
        { migrationsDir: 'db/migrations' }
      );
    } finally {
      c1.release();
    }

    const setup = await withTx(async tx => {
      const userRes = await tx.query<{ id: number }>(
        `INSERT INTO users (username, email, display_name, password_hash, is_active)
         VALUES ($1, $2, $3, 'pg_test_hash_unused', TRUE)
         RETURNING id`,
        [`p9_admin_${runTag}`, `p9_admin_${runTag}@example.test`, `P9 Admin ${runTag}`]
      );
      const uid = Number(userRes.rows[0].id);

      await tx.query(
        `INSERT INTO platform_admins (user_id, email, granted_via, is_active)
         VALUES ($1, $2, 'env_bootstrap', TRUE)
         ON CONFLICT (user_id) DO NOTHING`,
        [uid, `p9_admin_${runTag}@example.test`]
      ).catch(() => {});

      await seedTestSellerProfile(tx as any, uid);

      // Ensure commercial prices are configured inside this disposable test DB only.
      const silver = await getPlanBySlug(tx as any, 'silver');
      const gold = await getPlanBySlug(tx as any, 'gold');
      assert.ok(silver && gold, 'Silver and Gold plans must exist after migration');
      await tx.query(
        `UPDATE subscription_plans
            SET monthly_price = CASE slug WHEN 'silver' THEN 50000.00 WHEN 'gold' THEN 120000.00 ELSE monthly_price END,
                annual_price  = CASE slug WHEN 'silver' THEN 500000.00 WHEN 'gold' THEN 1200000.00 ELSE annual_price END
          WHERE slug IN ('silver', 'gold')`
      );

      const mkCompany = async (label: string, status: string, periodActive: boolean) => {
        const compRes = await tx.query<{ id: number }>(
          `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol, account_classification)
           VALUES ($1, $2, $3, 'MWK', 'K', 'production')
           RETURNING id`,
          [`p9-${label}-${runTag}`, `P9 ${label} ${runTag}`, `P9 ${label} Ltd ${runTag}`]
        );
        const companyId = Number(compRes.rows[0].id);
        const now = new Date();
        const periodEnd = new Date(now.getTime() + 20 * 24 * 60 * 60 * 1000);
        await tx.query(
          `INSERT INTO subscriptions (company_id, plan_id, owner_user_id, billing_cycle, status, current_period_start, current_period_end)
           VALUES ($1, $2, $3, 'monthly', $4, $5, $6)`,
          [
            companyId,
            silver.id,
            uid,
            status,
            periodActive ? now.toISOString() : null,
            periodActive ? periodEnd.toISOString() : null,
          ]
        );
        const sub = (await getCompanySubscription(tx as any, companyId))!;
        const fileRes = await tx.query<{ id: number }>(
          `INSERT INTO stored_files (company_id, storage_kind, original_name, content_type, size_bytes, sha256_hex, storage_key, created_by)
           VALUES ($1, 'local', 'proof.pdf', 'application/pdf', 1024, $2, $3, $4)
           RETURNING id`,
          [
            companyId,
            crypto.createHash('sha256').update(`p9-${label}-${runTag}`).digest('hex'),
            `evidence/${companyId}/${crypto.randomUUID()}.pdf`,
            uid,
          ]
        );
        const fileId = Number(fileRes.rows[0].id);
        return { companyId, subscriptionId: sub.id, fileId, silverId: silver.id };
      };

      return {
        uid,
        doubleApprove: await mkCompany('dbl-app', 'pending_payment', false),
        approveVsVoid: await mkCompany('app-void', 'pending_payment', false),
        upgradeRace: await mkCompany('upgrade', 'active', true),
        dupInvoice: await mkCompany('dup-inv', 'active', true),
        invNumAlloc: await mkCompany('inv-num', 'active', true),
      };
    });

    const ownerActor = { userId: setup.uid, username: `p9_admin_${runTag}`, scope: 'owner' as const };
    const adminActor = { userId: setup.uid, username: `p9_admin_${runTag}` };

    const countAudit = async (companyId: number, eventType: string) =>
      withTx(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_audit_events
            WHERE company_id = $1 AND event_type = $2`,
          [companyId, eventType]
        );
        return Number(r.rows[0].cnt);
      });

    // ─── Scenario 1: Double approval of one payment proof ──────────────────────
    {
      const { companyId, subscriptionId, fileId, silverId } = setup.doubleApprove;
      const { submissionId } = await withTx(async tx => {
        const inv = await createSubscriptionInvoice(tx as any, {
          companyId,
          subscriptionId,
          invoiceType: 'new',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: setup.uid,
        });
        const sub = await submitManualPayment(tx as any, {
          companyId,
          invoiceId: Number(inv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: `P9-DBL-${runTag}`,
          amountPaid: '50000.00',
          paidOn: '2026-12-29',
          evidenceStoredFileId: fileId,
          actor: ownerActor,
        });
        return { submissionId: Number(sub.submissionId) };
      });

      const barrier = createBarrier(2);
      const pids: number[] = [];
      const res = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId,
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
              submissionId,
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assertNoDeadlock(res, 'Scenario 1 (double approval)');
      assert.equal(new Set(pids).size, 2, 'Scenario 1 must use 2 distinct backend PIDs');
      
      // Debug: Log all results
      for (let i = 0; i < res.length; i++) {
        if (res[i].status === 'rejected') {
          console.error(`  Scenario 1 call ${i + 1} rejected:`, (res[i] as PromiseRejectedResult).reason);
        }
      }
      
      const fulfilled = res.filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof verifyManualPayment>>> =>
          r.status === 'fulfilled'
      );
      assert.equal(fulfilled.length, 2, 'Both double-approval calls should settle cleanly');
      assert.equal(fulfilled.filter(f => !f.value.idempotentReplay).length, 1, 'Exactly 1 fresh approval');
      assert.equal(fulfilled.filter(f => f.value.idempotentReplay).length, 1, 'Exactly 1 idempotent replay');
      assert.equal(await countAudit(companyId, 'PAYMENT_APPROVED'), 1, 'Exactly 1 PAYMENT_APPROVED audit event');
      console.log('  PASS  1. Double approval of one payment proof (1 fresh, 1 replay, 1 audit)');
    }

    // ─── Scenario 2: Approval racing voiding ───────────────────────────────────
    {
      const { companyId, subscriptionId, fileId, silverId } = setup.approveVsVoid;
      const { invoiceId, submissionId } = await withTx(async tx => {
        const inv = await createSubscriptionInvoice(tx as any, {
          companyId,
          subscriptionId,
          invoiceType: 'new',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: setup.uid,
        });
        const sub = await submitManualPayment(tx as any, {
          companyId,
          invoiceId: Number(inv.id),
          paymentMethod: 'bank_transfer',
          paymentReference: `P9-AVV-${runTag}`,
          amountPaid: '50000.00',
          paidOn: '2026-12-29',
          evidenceStoredFileId: fileId,
          actor: ownerActor,
        });
        return { invoiceId: Number(inv.id), submissionId: Number(sub.submissionId) };
      });

      const barrier = createBarrier(2);
      const pids: number[] = [];
      const [approveRes, voidRes] = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return verifyManualPayment(tx as any, {
              submissionId,
              decision: 'approve',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return voidPlatformInvoice(tx as any, {
              invoiceId,
              reason: 'Concurrent void race check',
              actor: adminActor,
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assertNoDeadlock([approveRes, voidRes], 'Scenario 2 (approval racing voiding)');
      assert.equal(new Set(pids).size, 2, 'Scenario 2 must use 2 distinct backend PIDs');

      const state = await withTx(async tx => {
        const invR = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_invoices WHERE id = $1`,
          [invoiceId]
        );
        const payR = await tx.query<{ status: string }>(
          `SELECT status FROM subscription_payment_submissions WHERE id = $1`,
          [submissionId]
        );
        return { invoiceStatus: invR.rows[0].status, paymentStatus: payR.rows[0].status };
      });

      // Void rejects pending submissions (409 PENDING_PAYMENT_EXISTS), or if approve wins first
      // void rejects with 409 INVOICE_ALREADY_PAID. In ALL cases mutually exclusive, never paid+void.
      assert.notEqual(
        `${state.invoiceStatus}:${state.paymentStatus}`,
        'void:approved',
        'Invoice must never be both void and approved'
      );
      if (approveRes.status === 'fulfilled') {
        assert.equal(state.invoiceStatus, 'paid');
        assert.equal(state.paymentStatus, 'approved');
        assert.equal(voidRes.status, 'rejected');
        assert.equal((voidRes.reason as { code?: string })?.code, 'INVOICE_ALREADY_PAID');
      } else {
        assert.equal(voidRes.status, 'fulfilled');
        assert.equal(state.invoiceStatus, 'void');
        assert.notEqual(state.paymentStatus, 'approved');
      }
      console.log(`  PASS  2. Approval racing voiding (zero deadlock; final=${state.invoiceStatus}/${state.paymentStatus})`);
    }

    // ─── Scenario 3: Two upgrade requests at once ──────────────────────────────
    {
      const { companyId } = setup.upgradeRace;
      const barrierDistinct = createBarrier(2);
      const pidsDistinct: number[] = [];
      const distinctRes = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pidsDistinct.push(pid);
            return createUpgradeProrationInvoice(tx as any, {
              companyId,
              targetPlanSlug: 'gold',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: `p9-upg-a-${runTag}`,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            });
          },
          { beforeWork: barrierDistinct }
        ),
        withTx(
          (tx, pid) => {
            pidsDistinct.push(pid);
            return createUpgradeProrationInvoice(tx as any, {
              companyId,
              targetPlanSlug: 'gold',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: `p9-upg-b-${runTag}`,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            });
          },
          { beforeWork: barrierDistinct }
        ),
      ]);
      assertNoDeadlock(distinctRes, 'Scenario 3 (distinct upgrade requests)');
      assert.equal(new Set(pidsDistinct).size, 2, 'Scenario 3 distinct must use 2 distinct PIDs');
      assert.equal(distinctRes.filter(r => r.status === 'fulfilled').length, 1);
      const rejected = distinctRes.find(r => r.status === 'rejected') as PromiseRejectedResult;
      assert.equal((rejected.reason as { code?: string })?.code, 'UPGRADE_PRORATION_ALREADY_OPEN');

      // Same idempotency key replay concurrently on the winning upgrade request
      const winningKey =
        distinctRes[0].status === 'fulfilled' ? `p9-upg-a-${runTag}` : `p9-upg-b-${runTag}`;
      const barrierSame = createBarrier(2);
      const sameRes = await Promise.all([
        withTx(
          tx =>
            createUpgradeProrationInvoice(tx as any, {
              companyId,
              targetPlanSlug: 'gold',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: winningKey,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            }),
          { beforeWork: barrierSame }
        ),
        withTx(
          tx =>
            createUpgradeProrationInvoice(tx as any, {
              companyId,
              targetPlanSlug: 'gold',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: winningKey,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            }),
          { beforeWork: barrierSame }
        ),
      ]);
      assert.equal(sameRes[0].invoice.id, sameRes[1].invoice.id);
      assert.equal(sameRes.filter(r => r.idempotentReplay).length, 2);

      const openCount = await withTx(async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM subscription_invoices
            WHERE company_id = $1 AND invoice_type = 'upgrade_proration' AND status IN ('open','pending_verification')`,
          [companyId]
        );
        return Number(r.rows[0].cnt);
      });
      assert.equal(openCount, 1, 'Exactly 1 open upgrade-proration invoice must exist');
      console.log('  PASS  3. Two upgrade requests at once (1 open obligation, idempotent replay verified)');
    }

    // ─── Scenario 4: Duplicate standard invoice creation ───────────────────────
    {
      const { companyId } = setup.dupInvoice;
      const sharedKey = `p9-std-dup-${runTag}`;
      const barrier = createBarrier(2);
      const pids: number[] = [];
      const res = await Promise.allSettled([
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return createStandardSubscriptionInvoice(tx as any, {
              companyId,
              invoiceType: 'renewal',
              planSlug: 'silver',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: sharedKey,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            });
          },
          { beforeWork: barrier }
        ),
        withTx(
          (tx, pid) => {
            pids.push(pid);
            return createStandardSubscriptionInvoice(tx as any, {
              companyId,
              invoiceType: 'renewal',
              planSlug: 'silver',
              billingCycle: 'monthly',
              createdBy: setup.uid,
              idempotencyKey: sharedKey,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            });
          },
          { beforeWork: barrier }
        ),
      ]);
      assertNoDeadlock(res, 'Scenario 4 (duplicate standard invoice)');
      assert.equal(new Set(pids).size, 2, 'Scenario 4 must use 2 distinct PIDs');
      const fulfilled = res.filter(
        (r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createStandardSubscriptionInvoice>>> =>
          r.status === 'fulfilled'
      );
      assert.equal(fulfilled.length, 2);
      assert.equal(fulfilled[0].value.invoice.id, fulfilled[1].value.invoice.id);
      assert.equal(fulfilled.filter(f => !f.value.idempotentReplay).length, 1);
      assert.equal(fulfilled.filter(f => f.value.idempotentReplay).length, 1);

      // Reusing the same idempotency key with a different billingCycle must reject with 409.
      await assert.rejects(
        () =>
          withTx(tx =>
            createStandardSubscriptionInvoice(tx as any, {
              companyId,
              invoiceType: 'renewal',
              planSlug: 'silver',
              billingCycle: 'annual',
              createdBy: setup.uid,
              idempotencyKey: sharedKey,
              isPlatformAdmin: true,
              actorScope: 'platform_admin',
            })
          ),
        (err: any) => err?.code === 'IDEMPOTENCY_KEY_REUSED'
      );
      console.log('  PASS  4. Duplicate invoice creation (1 row, 1 replay, mismatch rejected 409)');
    }

    // ─── Scenario 5: Concurrent invoice number allocation & SAVEPOINT retry ────
    {
      const { companyId, subscriptionId, silverId } = setup.invNumAlloc;
      const concurrency = 12;
      const barrier = createBarrier(concurrency);
      const pids: number[] = [];
      const created = await Promise.all(
        Array.from({ length: concurrency }, () =>
          withTx(
            (tx, pid) => {
              pids.push(pid);
              return createSubscriptionInvoice(tx as any, {
                companyId,
                subscriptionId,
                invoiceType: 'renewal',
                planId: silverId,
                billingCycle: 'monthly',
                subtotal: '50000.00',
                createdBy: setup.uid,
              });
            },
            { beforeWork: barrier }
          )
        )
      );
      assert.equal(new Set(pids).size, concurrency, `Scenario 5 must use ${concurrency} distinct PIDs`);
      const numbers = created.map(inv => String(inv.invoice_number));
      assert.equal(new Set(numbers).size, concurrency, 'All concurrent invoice numbers must be unique');
      for (const n of numbers) {
        assert.match(n, /^SUB-\d{8}-[0-9A-F]{6}$/);
      }

      // Forced real-PG 23505 collision must recover via SAVEPOINT without aborting outer tx.
      const existingNum = numbers[0];
      let insertCalls = 0;
      const recovered = await withTx(async tx => {
        const collidingTx: TestTx = {
          exec: sql => tx.exec(sql),
          query: (sql, params) => {
            if (sql.includes('INSERT INTO subscription_invoices') && Array.isArray(params)) {
              insertCalls += 1;
              if (insertCalls === 1) {
                const copy = [...params];
                copy[2] = existingNum;
                return tx.query(sql, copy);
              }
            }
            return tx.query(sql, params);
          },
        };
        return createSubscriptionInvoice(collidingTx as any, {
          companyId,
          subscriptionId,
          invoiceType: 'renewal',
          planId: silverId,
          billingCycle: 'monthly',
          subtotal: '50000.00',
          createdBy: setup.uid,
        });
      });
      assert.equal(insertCalls, 2, 'SAVEPOINT retry must recover on second attempt');
      assert.notEqual(String(recovered.invoice_number), existingNum);
      assert.match(String(recovered.invoice_number), /^SUB-\d{8}-[0-9A-F]{6}$/);
      console.log(`  PASS  5. Invoice number allocation (${concurrency} concurrent unique + real 23505 SAVEPOINT recovery)`);
    }

    console.log('\nALL PHASE 9 REAL POSTGRESQL 16 CONCURRENCY SCENARIOS PASSED.');
  } finally {
    await pool.end().catch(() => {});
  }
}

run().catch(err => {
  console.error('Phase 9 PG16 concurrency suite failed:', redactPgSecrets(String(err?.stack || err)));
  process.exit(1);
});
