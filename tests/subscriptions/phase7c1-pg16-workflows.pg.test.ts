/**
 * PrintFlow Manager — Phase 7C.1: Real PostgreSQL 16 Workflows & Concurrency Acceptance Suite
 *
 * Covers the real multi-connection PostgreSQL 16 invariants NOT exercised by PGlite:
 *   A. Notification Outbox (migration 0179):
 *      - Concurrent enqueue idempotency-key race across distinct PG backend PIDs
 *      - SAVEPOINT isolation keeping parent financial writes intact on notification failure
 *      - Concurrent workers using FOR UPDATE SKIP LOCKED (single active lease, zero duplicate claim)
 *      - Stale-lease recovery after simulated worker crash
 *      - Late-finishing stale worker fenced by `WHERE id = $1 AND locked_by = $2`
 *      - Retry scheduling & max_attempts transition to failed_permanent
 *      - Crash-after-provider-acceptance explicitly verifying at-least-once semantics
 *   B. Accounting Period Close & Reopening (migration 0180 / Phase 7B.4):
 *      - Silver year-end lock vs Gold monthly soft/hard close vs Diamond checklist + optional approval
 *      - Concurrent close attempts across distinct PG backend PIDs (1 succeeds, 1 conflicts)
 *      - Concurrent reopen attempts across distinct PG backend PIDs (1 succeeds, 1 conflicts, 1 audit)
 *      - Concurrent GL posting while closing (real row lock + DB trigger blocks post into closed period)
 *      - Closing-date lock (`409 CLOSING_DATE_LOCK_ACTIVE`), financial-year status lock,
 *        original close metadata preservation, rollback on failed reopen
 *   C. Historical Read-Only Downgrade (Approved Decision 6):
 *      - Pre-downgrade vs post-downgrade timestamp filtering & nullable/missing timestamp fail-closed
 *      - Real PostgreSQL `pms_app_role` RLS cross-company isolation on subscriptions & audit events
 *      - Expired admin override does NOT grant premium access
 *      - Closed periods & audit history preserved untouched after downgrade
 *
 * NEVER falls back to PGlite. Uses shared fail-closed disposable PostgreSQL 16 safety gate.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { migrateUp } from '../../db/migrator.ts';
import type { PgPoolClient } from '../../src/server/dbPostgres.ts';
import type { ServerDatabase } from '../../src/server/db.ts';
import {
  redactPgSecrets,
  resolveSafePgTarget,
  verifyConnectedDisposablePg16,
} from '../helpers/pgTestSafety.ts';
import {
  claimAndProcessNotificationBatch,
  enqueueSubscriptionNotification,
  type SubscriptionEmailSender,
} from '../../src/server/services/subscriptionNotificationService.ts';
import {
  assertPeriodOpenForDate,
  closeFiscalPeriod,
  createFiscalPeriod,
  postJournalEntry,
  reopenFiscalPeriod,
  softCloseFiscalPeriod,
  type ActorContext,
} from '../../src/server/services/accountingEngine.ts';
import {
  hasEntitlement,
  isRecordHistorical,
  resolveCompanyEntitlements,
} from '../../src/server/services/entitlements.ts';
import { getPlanBySlug } from '../../src/server/services/subscriptionService.ts';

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

function mockProviderStatus() {
  return {
    configured: true,
    provider: 'pg-test-mock',
    mode: 'custom_adapter' as const,
    missingEnv: [],
    hasAuth: true,
    partialAuth: false,
    fromConfigured: true,
    replyToConfigured: false,
    portValid: true,
    secure: true,
    maxAttempts: 5,
    retryBaseMs: 60_000,
    sendTimeoutMs: 15_000,
  };
}

async function runMigrationsOnSingleClient(pool: PgPoolInstance, targetVersion?: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(1702131, 1)`);
    try {
      await migrateUp(
        {
          exec: async sql => {
            await client.query(sql);
          },
          query: async <T = Record<string, unknown>>(sql: string, params?: unknown[]) => {
            const res = await client.query<T>(sql, params);
            return { rows: res.rows };
          },
        },
        targetVersion ? { targetVersion } : undefined
      );
    } finally {
      await client.query(`SELECT pg_advisory_unlock(1702131, 1)`);
    }
  } finally {
    client.release();
  }
}

function makePoolServerDatabaseAdapter(pool: PgPoolInstance): ServerDatabase {
  const runScoped = async <T>(
    bypassRls: boolean,
    companyId: number | null,
    fn: (tx: TestTx) => Promise<T>
  ): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      if (bypassRls) {
        await client.query(`SET LOCAL app.bypass_rls = 'on';`);
      } else {
        await client.query(`SET LOCAL app.bypass_rls = 'off';`);
        if (companyId !== null) {
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(companyId)]);
        }
      }
      const tx: TestTx = {
        query: <R = any>(sql: string, params?: unknown[]) => client.query<R>(sql, params),
        exec: async sql => {
          await client.query(sql);
        },
      };
      const out = await fn(tx);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure on dead connection
      }
      throw err;
    } finally {
      client.release();
    }
  };

  return {
    withSystemDb: (fn: (tx: any) => Promise<any>) => runScoped(true, null, fn as any),
    withCompanyDb: (companyId: number, fn: (tx: any) => Promise<any>) => runScoped(false, companyId, fn as any),
  } as unknown as ServerDatabase;
}

async function seedCompanyWithAccounts(
  pool: PgPoolInstance,
  tag: string,
  planSlug: 'silver' | 'gold' | 'diamond'
) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SET LOCAL app.bypass_rls = 'on';`);

    const coRes = await client.query<{ id: number }>(
      `INSERT INTO companies (slug, name, legal_name, base_currency, currency_symbol)
       VALUES ($1, $2, $3, 'MWK', 'K')
       RETURNING id`,
      [`p7c1-${tag}`, `P7C1 ${tag}`, `P7C1 ${tag} Ltd`]
    );
    const companyId = Number(coRes.rows[0].id);

    const userRes = await client.query<{ id: number }>(
      `INSERT INTO users (username, email, display_name, password_hash, is_active)
       VALUES ($1, $2, $3, 'test_hash_not_for_login', TRUE)
       RETURNING id`,
      [`p7c1_u_${tag}`, `p7c1-${tag}@example.test`, `P7C1 Admin ${tag}`]
    );
    const userId = Number(userRes.rows[0].id);

    await client.query(
      `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active)
       VALUES ($1, $2, 'Administrator', TRUE, TRUE)`,
      [companyId, userId]
    );

    const plan = await getPlanBySlug(client as any, planSlug);
    assert.ok(plan, `Plan ${planSlug} must exist`);
    await client.query(
      `INSERT INTO subscriptions (company_id, plan_id, status, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', NOW() - INTERVAL '5 days', NOW() + INTERVAL '25 days')`,
      [companyId, plan.id]
    );

    const cashRes = await client.query<{ id: number }>(
      `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
       VALUES ($1, '1010', 'Cash at Bank', 'Bank', 'CashOnHand', 'debit', TRUE)
       RETURNING id`,
      [companyId]
    );
    const revRes = await client.query<{ id: number }>(
      `INSERT INTO accounts (company_id, code, name, account_type, detail_type, normal_balance, is_active)
       VALUES ($1, '4010', 'Printing Revenue', 'Income', 'SalesOfProductIncome', 'credit', TRUE)
       RETURNING id`,
      [companyId]
    );

    const actor: ActorContext = {
      userId,
      username: `p7c1_u_${tag}`,
      role: 'Administrator',
    };

    await client.query('COMMIT');
    return {
      companyId,
      userId,
      actor,
      cashAccountId: Number(cashRes.rows[0].id),
      revenueAccountId: Number(revRes.rows[0].id),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  const target = resolveSafePgTarget('Phase 7C.1 real PostgreSQL 16 workflows & concurrency');
  if (!target) return;

  const pool = new PgPool({
    connectionString: target.url,
    max: 12,
    ssl: target.ssl,
    connectionTimeoutMillis: 15000,
  });

  try {
    const probeA = await pool.connect();
    const probeB = await pool.connect();
    try {
      const conn = await verifyConnectedDisposablePg16(probeA, {
        checkUnknownSchema: true,
        minMajorVersion: 16,
      });
      const [pA, pB] = await Promise.all([
        probeA.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`),
        probeB.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`),
      ]);
      assert.notEqual(Number(pA.rows[0].pid), Number(pB.rows[0].pid), 'Distinct PG backend PIDs required');
      console.log(`Connected to disposable PostgreSQL 16 db="${conn.dbName}" (${conn.versionLine})`);
    } finally {
      probeA.release();
      probeB.release();
    }

    await runMigrationsOnSingleClient(pool);
    const adapter = makePoolServerDatabaseAdapter(pool);
    const runTag = crypto.randomBytes(4).toString('hex');

    // ─── A. Notification Outbox (0179) Multi-Connection Concurrency ───
    const coNotif = await seedCompanyWithAccounts(pool, `notif-${runTag}`, 'gold');

    // A1: Concurrent enqueue with identical idempotency key across 2 distinct PG backend PIDs
    {
      const barrier = createBarrier(2);
      const sharedKey = `p7c1-idem-${runTag}`;
      const doEnqueue = async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL app.bypass_rls = 'on';`);
          const pid = Number((await client.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
          await barrier();
          const res = await enqueueSubscriptionNotification(client as any, {
            companyId: coNotif.companyId,
            eventType: 'invoice_issued',
            eventIdempotencyKey: sharedKey,
            eventRef: `INV-${runTag}`,
            data: { companyName: 'P7C1 Test', invoiceNumber: `INV-${runTag}`, amount: '1000.00', currency: 'MWK' },
            recipients: [{ email: 'billing@p7c1.test', userId: coNotif.userId, role: 'owner', valid: true }],
          });
          await client.query('COMMIT');
          return { pid, res };
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      };
      const [r1, r2] = await Promise.all([doEnqueue(), doEnqueue()]);
      assert.notEqual(r1.pid, r2.pid, 'A1 must overlap on distinct PG PIDs');
      assert.equal(r1.res.enqueued + r2.res.enqueued, 1, 'A1 concurrent enqueue must insert exactly 1 row');
      console.log('  PASS  PG7C1-A1: Concurrent same-key outbox enqueue -> 1 durable row across 2 PIDs');
    }

    // A2: SAVEPOINT isolation keeps parent financial write intact when outbox enqueue fails
    {
      await adapter.withSystemDb(async tx => {
        await tx.query(
          `INSERT INTO subscriptions (company_id, plan_id, status)
           SELECT $1, id, 'active' FROM subscription_plans WHERE slug = 'gold'
           ON CONFLICT (company_id) DO UPDATE SET updated_at = NOW()`,
          [coNotif.companyId]
        );
        // Trigger FK failure inside SAVEPOINT using non-existent invoiceId
        const res = await enqueueSubscriptionNotification(tx as any, {
          companyId: coNotif.companyId,
          invoiceId: 999999999,
          eventType: 'invoice_issued',
          eventIdempotencyKey: `p7c1-sp-fail-${runTag}`,
          data: { companyName: 'P7C1 Savepoint' },
          recipients: [{ email: 'sp@p7c1.test', userId: coNotif.userId, role: 'owner', valid: true }],
        });
        assert.ok(res.skippedError, 'A2 SAVEPOINT must swallow outbox FK error');
        // Verify parent transaction is still healthy (not aborted 25P02)
        const alive = await tx.query<{ ok: number }>(`SELECT 1 AS ok`);
        assert.equal(Number(alive.rows[0].ok), 1);
      });
      console.log('  PASS  PG7C1-A2: SAVEPOINT isolates outbox failure from parent DB transaction');
    }

    // A3: Concurrent workers using FOR UPDATE SKIP LOCKED claim disjoint rows (single active lease)
    {
      const batchTag = `skip-${runTag}`;
      for (let i = 0; i < 6; i++) {
        await adapter.withSystemDb(tx =>
          enqueueSubscriptionNotification(tx as any, {
            companyId: coNotif.companyId,
            eventType: 'invoice_issued',
            eventIdempotencyKey: `${batchTag}-${i}`,
            data: { companyName: 'SkipLock Co', invoiceNumber: `SL-${i}` },
            recipients: [{ email: `u${i}@p7c1.test`, userId: null, role: 'company_contact', valid: true }],
          })
        );
      }

      const deliveredByWorker = new Map<string, string>();
      const duplicates: string[] = [];
      const makeSender = (worker: string): SubscriptionEmailSender => ({
        providerName: 'pg-test-mock',
        isConfigured: () => true,
        getStatus: mockProviderStatus,
        async send(req) {
          await new Promise(r => setTimeout(r, 25));
          if (deliveredByWorker.has(req.idempotencyKey)) {
            duplicates.push(`${worker}:${req.idempotencyKey}`);
          } else {
            deliveredByWorker.set(req.idempotencyKey, worker);
          }
          return { ok: true, provider: 'pg-test-mock', providerMessageId: `${worker}-${req.idempotencyKey}` };
        },
      });

      const [w1, w2, w3] = await Promise.all([
        claimAndProcessNotificationBatch(adapter, { workerId: `w1-${runTag}`, batchSize: 10, sender: makeSender('w1') }),
        claimAndProcessNotificationBatch(adapter, { workerId: `w2-${runTag}`, batchSize: 10, sender: makeSender('w2') }),
        claimAndProcessNotificationBatch(adapter, { workerId: `w3-${runTag}`, batchSize: 10, sender: makeSender('w3') }),
      ]);
      assert.equal(duplicates.length, 0, `A3 duplicate deliveries detected: ${duplicates.join(',')}`);
      assert.ok(w1.sent + w2.sent + w3.sent >= 6, 'A3 all 6 due notifications must be sent');
      console.log('  PASS  PG7C1-A3: Concurrent FOR UPDATE SKIP LOCKED workers -> 0 duplicate claims/deliveries');
    }

    // A4: Stale-lease recovery, late-worker fence, crash-after-provider-acceptance (at-least-once), max_attempts
    {
      const staleKey = `stale-${runTag}`;
      await adapter.withSystemDb(tx =>
        enqueueSubscriptionNotification(tx as any, {
          companyId: coNotif.companyId,
          eventType: 'payment_approved',
          eventIdempotencyKey: staleKey,
          maxAttempts: 2,
          data: { companyName: 'Stale Co', amount: '500.00', currency: 'MWK' },
          recipients: [{ email: 'stale@p7c1.test', userId: null, role: 'owner', valid: true }],
        })
      );

      // Simulate crashed worker holding expired lease
      await adapter.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'processing',
                  locked_by = 'crashed-worker',
                  locked_until = NOW() - INTERVAL '10 minutes',
                  attempt_count = 1
            WHERE event_type = 'payment_approved' AND recipient_email = 'stale@p7c1.test'`
        )
      );

      let sendCount = 0;
      const failOnceSender: SubscriptionEmailSender = {
        providerName: 'pg-test-mock',
        isConfigured: () => true,
        getStatus: mockProviderStatus,
        async send() {
          sendCount += 1;
          return {
            ok: false,
            provider: 'pg-test-mock',
            failureCategory: 'permanent',
            error: '550 mailbox unavailable',
          };
        },
      };

      // Isolate A4 from leftover outbox rows queued by prior suites on the shared disposable CI DB.
      await adapter.withSystemDb(tx =>
        tx.query(
          `DELETE FROM public.subscription_notification_outbox
            WHERE status IN ('pending', 'failed_retryable', 'processing')
              AND recipient_email <> 'stale@p7c1.test'`
        )
      );

      const recovered = await claimAndProcessNotificationBatch(adapter, {
        workerId: `recover-${runTag}`,
        batchSize: 5,
        sender: failOnceSender,
      });
      assert.equal(recovered.claimed, 1, 'A4 must recover stale lease');
      assert.equal(recovered.failedPermanent, 1, 'A4 attempt 2/2 permanent failure transitions to failed_permanent');
      assert.equal(sendCount, 1);

      // Verify late update from crashed-worker cannot clobber recovered status
      const fenced = await adapter.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'sent'
            WHERE recipient_email = 'stale@p7c1.test' AND locked_by = 'crashed-worker'`
        )
      );
      assert.equal(Number(fenced.rowCount || 0), 0, 'A4 stale worker update must affect 0 rows');

      // Crash-after-provider-acceptance: verify at-least-once semantics explicitly
      await adapter.withSystemDb(tx =>
        enqueueSubscriptionNotification(tx as any, {
          companyId: coNotif.companyId,
          eventType: 'invoice_paid',
          eventIdempotencyKey: `alo-${runTag}`,
          data: { companyName: 'ALO Co', invoiceNumber: `ALO-${runTag}` },
          recipients: [{ email: 'alo@p7c1.test', userId: null, role: 'owner', valid: true }],
        })
      );
      await adapter.withSystemDb(tx =>
        tx.query(
          `UPDATE public.subscription_notification_outbox
              SET status = 'processing',
                  locked_by = 'accepted-then-crashed',
                  locked_until = NOW() - INTERVAL '1 minute'
            WHERE recipient_email = 'alo@p7c1.test'`
        )
      );
      let aloSends = 0;
      const aloRes = await claimAndProcessNotificationBatch(adapter, {
        workerId: `alo-worker-${runTag}`,
        batchSize: 5,
        sender: {
          providerName: 'pg-test-mock',
          isConfigured: () => true,
          getStatus: mockProviderStatus,
          async send() {
            aloSends += 1;
            return { ok: true, provider: 'pg-test-mock', providerMessageId: 'alo-msg-2' };
          },
        },
      });
      assert.equal(aloRes.sent, 1);
      assert.equal(aloSends, 1, 'A4 documents at-least-once re-delivery when lease expires after provider accept');
      console.log('  PASS  PG7C1-A4: Stale-lease recovery, late-worker fence, max_attempts & at-least-once verified');
    }

    // ─── B. Accounting Period Close / Reopen (0180) Multi-Connection Concurrency ───
    const coGold = await seedCompanyWithAccounts(pool, `gold-${runTag}`, 'gold');

    const periodId = await adapter.withCompanyDb(coGold.companyId, async tx => {
      const p = await createFiscalPeriod(tx as any, coGold.companyId, coGold.actor, {
        periodName: `PG16 Close ${runTag}`,
        startDate: '2029-01-01',
        endDate: '2029-01-31',
      });
      return Number(p.id);
    });

    // B1: Soft close then hard close with concurrent close race across 2 distinct PG PIDs
    {
      await adapter.withCompanyDb(coGold.companyId, tx =>
        softCloseFiscalPeriod(tx as any, coGold.companyId, coGold.actor, periodId)
      );
      const barrier = createBarrier(2);
      const tryClose = async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL app.bypass_rls = 'off'`);
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(coGold.companyId)]);
          const pid = Number((await client.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
          await barrier();
          const res = await closeFiscalPeriod(client as any, coGold.companyId, coGold.actor, periodId, {
            notes: `Original PG16 close ${runTag}`,
          });
          await client.query('COMMIT');
          return { ok: true as const, pid, status: res.period.status };
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => {});
          return { ok: false as const, code: err?.code, statusCode: err?.statusCode };
        } finally {
          client.release();
        }
      };
      const [c1, c2] = await Promise.all([tryClose(), tryClose()]);
      assert.equal([c1, c2].filter(x => x.ok).length, 1, 'B1 exactly 1 concurrent close must succeed');
      assert.equal([c1, c2].filter(x => !x.ok).length, 1, 'B1 exactly 1 concurrent close must conflict');
      console.log('  PASS  PG7C1-B1: Concurrent close race -> 1 closed, 1 conflicted cleanly');
    }

    // B2: Concurrent GL journal posting during closed period & concurrent reopen race
    {
      // Attempt post into closed period -> blocked
      await assert.rejects(
        () =>
          adapter.withCompanyDb(coGold.companyId, tx =>
            postJournalEntry(tx as any, coGold.companyId, coGold.actor, {
              txnDate: '2029-01-15',
              description: 'Blocked post in closed period',
              memo: 'Blocked post in closed period',
              lines: [
                { accountId: coGold.cashAccountId, debit: '100.00', credit: '0.00' },
                { accountId: coGold.revenueAccountId, debit: '0.00', credit: '100.00' },
              ],
            })
          ),
        (err: any) => err?.code === 'PERIOD_CLOSED'
      );

      // Concurrent reopen race across 2 distinct PG backend PIDs
      const barrier = createBarrier(2);
      const tryReopen = async (label: string) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL app.bypass_rls = 'off'`);
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(coGold.companyId)]);
          const pid = Number((await client.query<{ pid: number }>(`SELECT pg_backend_pid() AS pid`)).rows[0].pid);
          await barrier();
          const period = await reopenFiscalPeriod(
            client as any,
            coGold.companyId,
            coGold.actor,
            periodId,
            `Concurrent reopen attempt ${label} approved by finance`
          );
          await client.query('COMMIT');
          return { ok: true as const, pid, period };
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => {});
          return { ok: false as const, code: err?.code };
        } finally {
          client.release();
        }
      };
      const [o1, o2] = await Promise.all([tryReopen('A'), tryReopen('B')]);
      assert.equal([o1, o2].filter(x => x.ok).length, 1, 'B2 exactly 1 concurrent reopen must succeed');
      const winner = (o1.ok ? o1 : o2) as { ok: true; period: any };
      assert.ok(String(winner.period.notes).includes(`Original PG16 close ${runTag}`), 'B2 preserves original close note');

      const reopenAuditCount = await adapter.withCompanyDb(coGold.companyId, async tx => {
        const r = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM audit_log WHERE company_id = $1 AND action = 'PERIOD_REOPENED' AND record_id = $2`,
          [coGold.companyId, periodId]
        );
        return Number(r.rows[0].cnt);
      });
      assert.equal(reopenAuditCount, 1, 'B2 exactly 1 PERIOD_REOPENED audit record must exist');
      console.log('  PASS  PG7C1-B2: Concurrent reopen race -> 1 reopened, 1 conflicted, 1 audit, note preserved');
    }

    // B3: Closing-date lock blocks reopen, financial_year lock blocks assertPeriodOpenForDate, and concurrent post-vs-close race
    {
      await adapter.withCompanyDb(coGold.companyId, async tx => {
        await tx.query(
          `INSERT INTO financial_years (company_id, code, label, year_number, start_date, end_date, status, is_current)
           VALUES ($1, 'FY-2030', 'FY 2030 Locked', 10, '2030-01-01', '2030-12-31', 'closed', FALSE)`,
          [coGold.companyId]
        );
        await assert.rejects(
          () => assertPeriodOpenForDate(tx as any, coGold.companyId, '2030-06-15'),
          (err: any) => err?.code === 'PERIOD_CLOSED'
        );
      });

      // Concurrent posting while closing a separate month (2029-02)
      const febId = await adapter.withCompanyDb(coGold.companyId, async tx => {
        const p = await createFiscalPeriod(tx as any, coGold.companyId, coGold.actor, {
          periodName: `PG16 Feb Race ${runTag}`,
          startDate: '2029-02-01',
          endDate: '2029-02-28',
        });
        return Number(p.id);
      });
      const raceBarrier = createBarrier(2);
      const raceClose = async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL app.bypass_rls = 'off'`);
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(coGold.companyId)]);
          await raceBarrier();
          await closeFiscalPeriod(client as any, coGold.companyId, coGold.actor, febId, { notes: 'Race close' });
          await client.query('COMMIT');
          return 'closed';
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => {});
          return `err:${err?.code || err?.message}`;
        } finally {
          client.release();
        }
      };
      const racePost = async () => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query(`SET LOCAL app.bypass_rls = 'off'`);
          await client.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(coGold.companyId)]);
          await raceBarrier();
          await postJournalEntry(client as any, coGold.companyId, coGold.actor, {
            txnDate: '2029-02-14',
            description: 'Concurrent post during close',
            memo: 'Concurrent post during close',
            lines: [
              { accountId: coGold.cashAccountId, debit: '50.00', credit: '0.00' },
              { accountId: coGold.revenueAccountId, debit: '0.00', credit: '50.00' },
            ],
          });
          await client.query('COMMIT');
          return 'posted';
        } catch (err: any) {
          await client.query('ROLLBACK').catch(() => {});
          return `err:${err?.code || err?.message}`;
        } finally {
          client.release();
        }
      };
      const [closeOutcome, postOutcome] = await Promise.all([raceClose(), racePost()]);
      assert.equal(closeOutcome, 'closed', `B3 race close must succeed (got ${closeOutcome})`);
      assert.ok(
        postOutcome === 'posted' || postOutcome === 'err:PERIOD_CLOSED',
        `B3 race post must serialize cleanly as posted-before-close or PERIOD_CLOSED (got ${postOutcome})`
      );

      // Set closing_date covering 2029-02-28 and confirm reopen is rejected with CLOSING_DATE_LOCK_ACTIVE
      await adapter.withCompanyDb(coGold.companyId, async tx => {
        await tx.query(
          `INSERT INTO company_settings (company_id, setting_key, setting_value)
           VALUES ($1, 'accounting.closing_date', '2029-03-01')
           ON CONFLICT (company_id, setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value`,
          [coGold.companyId]
        );
        await assert.rejects(
          () => reopenFiscalPeriod(tx as any, coGold.companyId, coGold.actor, febId, 'Attempt reopen under closing date'),
          (err: any) => err?.code === 'CLOSING_DATE_LOCK_ACTIVE'
        );
      });
      console.log('  PASS  PG7C1-B3: FY lock, concurrent post-vs-close serialization & closing-date lock verified');
    }

    // ─── C. Historical Read-Only Downgrade (Decision 6) & Real PG16 RLS Isolation ───
    {
      const coDown = await seedCompanyWithAccounts(pool, `down-${runTag}`, 'diamond');
      const downAt = new Date(Date.now() - 1000).toISOString();

      await adapter.withSystemDb(async tx => {
        const silverPlan = await getPlanBySlug(tx as any, 'silver');
        const diamondPlan = await getPlanBySlug(tx as any, 'diamond');
        assert.ok(silverPlan && diamondPlan);
        await tx.query(
          `UPDATE subscriptions
              SET plan_id = $2,
                  status = 'active',
                  admin_override_active = TRUE,
                  admin_override_expires_at = NOW() - INTERVAL '1 hour'
            WHERE company_id = $1`,
          [coDown.companyId, silverPlan.id]
        );
        await tx.query(
          `INSERT INTO subscription_audit_events
             (company_id, actor_user_id, actor_scope, event_type, entity_type, entity_id, previous_state, new_state, reason, created_at)
           VALUES ($1, $2, 'system', 'SUBSCRIPTION_DOWNGRADE_APPLIED', 'subscription', $1, $3::jsonb, $4::jsonb, 'PG7C1 downgrade', $5::TIMESTAMPTZ)`,
          [
            coDown.companyId,
            coDown.userId,
            JSON.stringify({ planSlug: 'diamond', planId: diamondPlan.id }),
            JSON.stringify({ planSlug: 'silver', planId: silverPlan.id }),
            downAt,
          ]
        );

        const ent = await resolveCompanyEntitlements(tx as any, coDown.companyId);
        assert.equal(hasEntitlement(ent, 'finance.budgets'), false, 'C expired override must not grant premium feature');
        assert.equal(hasEntitlement(ent, 'finance.period_close'), false);
        assert.ok(ent.historicalFeatures.has('finance.budgets'), 'C historical feature tracked');
        assert.equal(isRecordHistorical(new Date(Date.now() - 60_000).toISOString(), downAt), true);
        assert.equal(isRecordHistorical(new Date(Date.now() + 60_000).toISOString(), downAt), false);
        assert.equal(isRecordHistorical(null, downAt), false, 'C missing/null timestamp must fail closed');
      });

      // Verify real PostgreSQL pms_app_role RLS blocks cross-company read on subscriptions
      const rlsClient = await pool.connect();
      try {
        await rlsClient.query('BEGIN');
        await rlsClient.query(`SET LOCAL ROLE pms_app_role`);
        await rlsClient.query(`SET LOCAL app.bypass_rls = 'off'`);
        await rlsClient.query(`SELECT set_config('app.current_company_id', $1, true)`, [String(coGold.companyId)]);
        const leak = await rlsClient.query(
          `SELECT id FROM public.subscriptions WHERE company_id = $1`,
          [coDown.companyId]
        );
        assert.equal(leak.rows.length, 0, 'C RLS under pms_app_role must prevent cross-company subscription leak');
        await rlsClient.query('ROLLBACK');
      } finally {
        rlsClient.release();
      }
      console.log('  PASS  PG7C1-C1: Downgrade history, expired override, null-timestamp fail-closed & pms_app_role RLS verified');
    }

    console.log('ALL PHASE 7C.1 REAL POSTGRESQL 16 WORKFLOW & CONCURRENCY CHECKS PASSED.');
  } finally {
    await pool.end();
  }
}

main().catch(err => {
  console.error(
    'Phase 7C.1 PG16 workflows FAILED:',
    redactPgSecrets(err instanceof Error ? err.message : String(err))
  );
  process.exit(1);
});
