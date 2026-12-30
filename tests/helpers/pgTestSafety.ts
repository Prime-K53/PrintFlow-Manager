/**
 * Shared disposable PostgreSQL 16 safety gate for real-PostgreSQL acceptance suites.
 *
 * Enforces strict fail-closed verification BEFORE any migration or write:
 *   1. Refuses to run when TEST_POSTGRES_URL is unset:
 *      - throws (exit 1) when REQUIRE_TEST_POSTGRES=1/true/yes (CI mode)
 *      - returns null so callers print SKIPPED otherwise
 *   2. Requires TEST_POSTGRES_DISPOSABLE_CONFIRMED=true.
 *   3. Rejects matching host/port/db or Supabase project ref against DATABASE_URL / SUPABASE_DB_URL.
 *   4. Rejects Supabase project refs matching SUPABASE_URL or PRODUCTION_SUPABASE_PROJECT_REF.
 *   5. Rejects *.supabase.co / *.pooler.supabase.com unless ALLOW_DISPOSABLE_SUPABASE_TEST=true,
 *      and ALWAYS rejects a database named `postgres` on Supabase-hosted targets.
 *   6. Verifies PostgreSQL server major version >= 16 (`server_version_num >= 160000`).
 *   7. Verifies current_database() matches TEST_POSTGRES_EXPECTED_DB (when set) or a clear
 *      disposable name pattern (never prod/production/live/main, and never bare `postgres`
 *      unless explicitly matched via TEST_POSTGRES_EXPECTED_DB on a non-Supabase host).
 *   8. Optionally verifies unknown non-empty schemas are rejected when schema_migrations is absent.
 *   9. Never logs credentials, usernames, or full connection URLs.
 */

export interface PgQueryableLike {
  query<R = any>(sql: string, params?: unknown[]): Promise<{ rows: R[]; rowCount?: number | null }>;
}

export interface SafePgTarget {
  url: string;
  parsed: URL;
  ssl: false | { rejectUnauthorized: boolean };
}

export interface VerifiedPgConnection {
  dbName: string;
  versionLine: string;
  serverVersionNum: number;
  majorVersion: number;
}

export function redactPgSecrets(text: string): string {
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

export function safeSslForPgUrl(parsed: URL): false | { rejectUnauthorized: boolean } {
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

export function resolveSafePgTarget(suiteLabel: string): SafePgTarget | null {
  const url = (process.env.TEST_POSTGRES_URL || '').trim();
  const requirePg = ['1', 'true', 'yes'].includes(
    (process.env.REQUIRE_TEST_POSTGRES || '').trim().toLowerCase()
  );

  if (!url) {
    const msg = `TEST_POSTGRES_URL is not set. ${suiteLabel} was NOT executed against real PostgreSQL 16.`;
    if (requirePg) {
      throw new Error(`REQUIRED CHECK FAILED: ${msg}`);
    }
    console.log(`SKIPPED: ${msg}`);
    return null;
  }

  const parsed = enforcePreConnectSafetyGate(url);
  return { url, parsed, ssl: safeSslForPgUrl(parsed) };
}

export function enforcePreConnectSafetyGate(rawTestUrl: string): URL {
  const testParsed = parseTargetIdentity(rawTestUrl, 'TEST_POSTGRES_URL');
  const testEndpoint = normalizeEndpoint(testParsed);
  const testDbName = decodeURIComponent(testParsed.pathname || '').replace(/^\/+/, '').toLowerCase();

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

  if (isSupabaseHost) {
    if (testDbName === 'postgres' || !testDbName) {
      throw new Error(
        'SAFETY STOP: A normal Supabase `postgres` database must NEVER be treated as disposable.'
      );
    }
    if (process.env.ALLOW_DISPOSABLE_SUPABASE_TEST !== 'true') {
      throw new Error(
        'SAFETY STOP: Supabase-hosted target rejected by default. Use an ephemeral local/CI PostgreSQL 16 instance, or set ALLOW_DISPOSABLE_SUPABASE_TEST=true only for a verified disposable non-production Supabase project.'
      );
    }
  }

  if (/(^|[_-])(prod|production|live|main)([_-]|$)/i.test(testDbName)) {
    throw new Error(`SAFETY STOP: Target database name "${testDbName}" looks like production.`);
  }
  const expectedDb = (process.env.TEST_POSTGRES_EXPECTED_DB || '').trim();
  if (testDbName === 'postgres' && !expectedDb) {
    throw new Error(
      'SAFETY STOP: Target database is bare "postgres". Use a dedicated disposable test database (e.g., pms_test_disposable) or set TEST_POSTGRES_EXPECTED_DB explicitly.'
    );
  }

  return testParsed;
}

export async function verifyConnectedDisposablePg16(
  client: PgQueryableLike,
  opts: { checkUnknownSchema?: boolean; minMajorVersion?: number } = {}
): Promise<VerifiedPgConnection> {
  const minMajor = opts.minMajorVersion ?? 16;
  const infoRes = await client.query<{
    db: string;
    ver: string;
    ver_num: string;
  }>(
    `SELECT current_database() AS db,
            version() AS ver,
            current_setting('server_version_num') AS ver_num`
  );
  const dbName = String(infoRes.rows[0]?.db || '');
  const versionLine = String(infoRes.rows[0]?.ver || '').split('\n')[0];
  const serverVersionNum = Number.parseInt(String(infoRes.rows[0]?.ver_num || '0'), 10);
  const majorVersion = Math.floor(serverVersionNum / 10000);

  if (!Number.isFinite(serverVersionNum) || majorVersion < minMajor) {
    throw new Error(
      `SAFETY STOP: Expected PostgreSQL >= ${minMajor} (server_version_num >= ${minMajor * 10000}), got "${versionLine}" (${serverVersionNum}).`
    );
  }

  const expectedDb = (process.env.TEST_POSTGRES_EXPECTED_DB || '').trim();
  if (/(^|[_-])(prod|production|live|main)([_-]|$)/i.test(dbName)) {
    throw new Error(`SAFETY STOP: Connected database "${dbName}" looks like production.`);
  }
  if (expectedDb) {
    if (dbName !== expectedDb) {
      throw new Error(
        `SAFETY STOP: Connected database "${dbName}" !== TEST_POSTGRES_EXPECTED_DB "${expectedDb}".`
      );
    }
  } else {
    if (dbName.toLowerCase() === 'postgres') {
      throw new Error(
        'SAFETY STOP: Connected database is bare "postgres". Use a dedicated disposable test database (e.g., pms_test_disposable) or set TEST_POSTGRES_EXPECTED_DB explicitly.'
      );
    }
    if (!/(^|[_-])(test|ci|disposable|ephemeral|sandbox|local)([_-]|$)/i.test(dbName)) {
      throw new Error(
        `SAFETY STOP: Connected database "${dbName}" does not match a disposable name pattern (*test*, *ci*, *disposable*, *ephemeral*, *sandbox*, *local*) and TEST_POSTGRES_EXPECTED_DB is unset.`
      );
    }
  }

  if (opts.checkUnknownSchema !== false) {
    const tblRes = await client.query<{ cnt: string; has_mig: boolean }>(
      `SELECT COUNT(*)::text AS cnt,
              EXISTS (
                SELECT 1 FROM information_schema.tables
                 WHERE table_schema = 'public' AND table_name = 'schema_migrations'
              ) AS has_mig
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'`
    );
    const tableCount = Number.parseInt(String(tblRes.rows[0]?.cnt || '0'), 10);
    const hasMig = Boolean(tblRes.rows[0]?.has_mig);
    if (tableCount > 0 && !hasMig) {
      throw new Error(
        `SAFETY STOP: Connected database "${dbName}" contains ${tableCount} existing table(s) without schema_migrations. Refusing to modify an unknown non-empty database.`
      );
    }
  }

  return { dbName, versionLine, serverVersionNum, majorVersion };
}
