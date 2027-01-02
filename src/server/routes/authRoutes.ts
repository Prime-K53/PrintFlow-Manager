import { Router, Request, Response } from 'express';
import { ServerDatabase, createCompanyInTx } from '../db.ts';
import { createAuthMiddleware, clearSessionCookie, setSessionCookie, getClientIp } from '../middleware/auth.ts';
import { csrfProtection, generateCsrfToken } from '../middleware/csrf.ts';
import { getRolePermissions, CompanyRole } from '../permissions.ts';
import {
  authenticateWithSupabasePassword,
  deleteSupabaseAuthUser,
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  signSessionCookieValue,
  syncUserToSupabaseAdmin,
  verifyPassword,
  verifySupabaseJwt,
} from '../supabaseAuth.ts';
import { recordLoginAttempt, writeAuditLog } from '../audit.ts';
import { getTwoFactorStatus, verifyTwoFactorLogin } from '../services/twoFactorService.ts';
import { SqlExecutor } from '../../../db/migrator.ts';
import { logger } from '../logger.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import {
  assertTrialEligibility,
  createTrialSubscriptionForNewCompany,
  isPlatformAdmin,
} from '../services/subscriptionService.ts';
import {
  defaultSmtpEmailSender,
  escapeHtml,
  getSmtpProviderStatus,
} from '../services/subscriptionNotificationService.ts';

export interface AuthRouterDeps {
  getSmtpStatus?: () => { configured: boolean };
  emailSender?: {
    send(payload: {
      outboxId: number;
      replyTo: string | null;
      to: string;
      subject: string;
      eventType: string;
      idempotencyKey: string;
      text: string;
      html: string;
    }): Promise<{ ok: boolean; error?: string; failureCategory?: string }>;
  };
  syncSupabaseUser?: (
    config: ServerDatabase['config'],
    params: { email: string; password: string; displayName: string; existingSupabaseUid?: string | null }
  ) => Promise<{ supabaseUid: string | null; synced: boolean; created?: boolean; error?: string }>;
  deleteSupabaseUser?: (
    config: ServerDatabase['config'],
    supabaseUid: string
  ) => Promise<{ deleted: boolean; error?: string }>;
}

function buildVerificationEmailHtml(displayName: string, companyName: string | null, verifyUrl: string, rawToken: string): string {
  const safeHref = /^https?:\/\//i.test(verifyUrl) ? escapeHtml(verifyUrl) : null;
  const intro = companyName
    ? `Thank you for registering <strong>${escapeHtml(companyName)}</strong> on PrintFlow Manager.`
    : 'Here is a fresh link to verify your email address on PrintFlow Manager.';
  return `<div style="font-family:sans-serif;max-width:520px;line-height:1.5;color:#0f172a">
    <h2 style="margin:0 0 12px">Verify your email address</h2>
    <p>Hello ${escapeHtml(displayName)},</p>
    <p>${intro} Please verify your email within <strong>24 hours</strong> before signing in.</p>
    ${safeHref
      ? `<p style="margin:20px 0"><a href="${safeHref}" style="display:inline-block;background:#146b60;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:6px;font-weight:600">Verify Email Address</a></p>
         <p style="font-size:12px;color:#475569">If the button does not work, copy and open this link:<br/><span style="font-family:monospace;word-break:break-all">${safeHref}</span></p>`
      : ''}
    <p style="font-size:12px;color:#475569">Manual verification token:<br/><span style="font-family:monospace;background:#f1f5f9;padding:6px 8px;border-radius:4px;word-break:break-all;display:inline-block;margin-top:4px">${escapeHtml(rawToken)}</span></p>
  </div>`;
}

/** Bounded in-memory failed-login tracker for per-(identifier, IP) lockout and distributed spray detection. */
const LOCKOUT_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_MAX_IP_ATTEMPTS = 5;
const DISTRIBUTED_ALERT_THRESHOLD = 10;
const MAX_PASSWORD_LENGTH = 128;
const LOCKOUT_MAX_MAP_ENTRIES = 10_000;
const failedLoginsByIp = new Map<string, { count: number; first: number }>();
const failedLoginsByAccount = new Map<string, { count: number; first: number }>();
const recoveryRequestsByEmail = new Map<string, { count: number; first: number }>();

function pruneLockoutMap(map: Map<string, { count: number; first: number }>, now: number): void {
  if (map.size < LOCKOUT_MAX_MAP_ENTRIES) return;
  for (const [k, v] of map) {
    if (now - v.first >= LOCKOUT_WINDOW_MS) map.delete(k);
  }
  if (map.size >= LOCKOUT_MAX_MAP_ENTRIES) {
    const firstKey = map.keys().next().value;
    if (firstKey !== undefined) map.delete(firstKey);
  }
}

function recordTrackerFailure(map: Map<string, { count: number; first: number }>, key: string, now: number): number {
  pruneLockoutMap(map, now);
  const existing = map.get(key);
  if (existing && now - existing.first < LOCKOUT_WINDOW_MS) {
    existing.count += 1;
    return existing.count;
  }
  map.set(key, { count: 1, first: now });
  return 1;
}

function isTrackerLocked(
  map: Map<string, { count: number; first: number }>,
  key: string,
  maxAttempts: number,
  now: number
): boolean {
  const existing = map.get(key);
  if (!existing) return false;
  if (now - existing.first >= LOCKOUT_WINDOW_MS) {
    map.delete(key);
    return false;
  }
  return existing.count >= maxAttempts;
}

/**
 * Shared cross-instance failed-login lockout check backed by the existing
 * `login_attempts` table (no Redis required). Counts failures strictly after
 * the most recent successful login within the lockout window so legitimate
 * logins reset the counter cleanly across all server instances.
 */
async function isDbLoginLocked(
  tx: SqlExecutor,
  identifier: string,
  ipAddress: string
): Promise<boolean> {
  const uRes = await tx.query<{ username: string }>(
    `SELECT username FROM users
      WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
      LIMIT 1`,
    [identifier]
  );
  const candidates = Array.from(
    new Set([identifier.toLowerCase(), uRes.rows[0]?.username?.toLowerCase()].filter(Boolean) as string[])
  );

  const res = await tx.query<{ acct_fails: string; ip_fails: string }>(
    `WITH last_ok AS (
       SELECT COALESCE(MAX(created_at), TIMESTAMPTZ '1970-01-01 00:00:00+00') AS ts
         FROM login_attempts
        WHERE LOWER(username) = ANY($1::text[])
          AND success = TRUE
          AND created_at >= NOW() - INTERVAL '15 minutes'
     )
     SELECT
       COUNT(*)::text AS acct_fails,
       COUNT(*) FILTER (WHERE ip_address = $2)::text AS ip_fails
     FROM login_attempts, last_ok
     WHERE LOWER(username) = ANY($1::text[])
       AND success = FALSE
       AND created_at >= NOW() - INTERVAL '15 minutes'
       AND created_at > last_ok.ts`,
    [candidates, ipAddress]
  );
  const row = res.rows[0];
  const ipFails = Number(row?.ip_fails ?? 0);
  return ipFails >= LOCKOUT_MAX_IP_ATTEMPTS;
}

async function auditUserSecurityEvent(
  tx: SqlExecutor,
  identifier: string,
  action: string,
  details: Record<string, unknown>
): Promise<void> {
  try {
    const res = await tx.query<{ user_id: number; username: string; company_id: number }>(
      `SELECT u.id AS user_id, u.username, m.company_id
         FROM users u
         JOIN company_memberships m ON m.user_id = u.id
        WHERE (LOWER(u.username) = LOWER($1) OR LOWER(u.email) = LOWER($1))
        ORDER BY m.is_default DESC, m.id ASC
        LIMIT 1`,
      [identifier]
    );
    if (res.rows.length > 0) {
      const row = res.rows[0];
      await writeAuditLog(tx, {
        companyId: Number(row.company_id),
        actorUserId: Number(row.user_id),
        actorUsername: row.username,
        action,
        tableName: 'auth_sessions',
        recordId: Number(row.user_id),
        newValues: details,
      });
    }
  } catch {
    // Non-fatal: never block login error response on audit lookup.
  }
}

async function issueServerSession(
  tx: SqlExecutor,
  db: ServerDatabase,
  req: Request,
  res: Response,
  params: {
    userId: number;
    companyId: number;
    membershipId: number;
    userSessionVersion: number;
    membershipVersion: number;
    supabaseSub?: string | null;
  }
) {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = sha256Hex(rawToken);
  const ttlSec = db.config.sessionTtlSeconds;

  const sessionRes = await tx.query<{ id: number }>(
    `INSERT INTO auth_sessions (
       session_token_hash, user_id, active_company_id, membership_id,
       user_session_version, membership_version, supabase_sub,
       ip_address, user_agent, expires_at
     ) VALUES (
       $1, $2, $3, $4,
       $5, $6, $7::uuid,
       $8, $9, NOW() + ($10::text || ' seconds')::interval
     ) RETURNING id`,
    [
      tokenHash,
      params.userId,
      params.companyId,
      params.membershipId,
      params.userSessionVersion,
      params.membershipVersion,
      params.supabaseSub ?? null,
      getClientIp(req),
      String(req.headers['user-agent'] || '').slice(0, 500),
      String(ttlSec),
    ]
  );

  const signedCookie = signSessionCookieValue(rawToken, db.config.authSessionSecret);
  setSessionCookie(req, res, db.config.cookieName, signedCookie, ttlSec, db.config.isProduction);
  return { sessionId: Number(sessionRes.rows[0].id), sessionToken: signedCookie };
}

async function listUserAuthorizedCompanies(tx: SqlExecutor, userId: number) {
  const today = new Date().toISOString().slice(0, 10);
  const res = await tx.query<{
    company_id: number;
    slug: string;
    name: string;
    legal_name: string;
    currency_symbol: string;
    base_currency: string;
    role: CompanyRole;
    is_default: boolean;
  }>(
    `SELECT
       c.id AS company_id,
       c.slug,
       c.name,
       c.legal_name,
       c.currency_symbol,
       c.base_currency,
       m.role,
       m.is_default
     FROM company_memberships m
     JOIN companies c ON c.id = m.company_id
     WHERE m.user_id = $1
       AND c.is_active = TRUE
       AND m.is_active = TRUE
       AND m.revoked_at IS NULL
       AND (m.expires_on IS NULL OR m.expires_on >= $2::date)
     ORDER BY m.is_default DESC, c.name ASC`,
    [userId, today]
  );
  return res.rows.map(r => ({
    id: Number(r.company_id),
    slug: r.slug,
    name: r.name,
    legalName: r.legal_name,
    currencySymbol: r.currency_symbol,
    baseCurrency: r.base_currency,
    role: r.role,
    isDefault: Boolean(r.is_default),
  }));
}

export function createAuthRouter(db: ServerDatabase, deps?: AuthRouterDeps): Router {
  const getSmtpStatus = deps?.getSmtpStatus ?? getSmtpProviderStatus;
  const emailSender = deps?.emailSender ?? defaultSmtpEmailSender;
  const syncSupabaseUser = deps?.syncSupabaseUser ?? syncUserToSupabaseAdmin;
  const deleteSupabaseUser = deps?.deleteSupabaseUser ?? deleteSupabaseAuthUser;
  const router = Router();
  const { requireAuth } = createAuthMiddleware(db);

  // GET /api/auth/status
  router.get('/status', async (req: Request, res: Response, next) => {
    const cookies = req.headers.cookie;
    const bearer = req.headers.authorization;
    if (!cookies?.includes(`${db.config.cookieName}=`) && !bearer) {
      return res.json({ authenticated: false });
    }
    return requireAuth(req, res, async () => {
      const auth = req.auth!;
      const { companies, platformAdmin } = await db.withSystemDb(async tx => ({
        companies: await listUserAuthorizedCompanies(tx, auth.userId),
        platformAdmin: await isPlatformAdmin(tx, auth.userId),
      }));
      return res.json({
        authenticated: true,
        authMode: auth.authMode,
        user: {
          id: auth.userId,
          username: auth.username,
          email: auth.email,
          displayName: auth.displayName,
          mustChangePassword: auth.mustChangePassword,
          isPlatformAdmin: platformAdmin,
        },
        activeCompany: {
          id: auth.companyId,
          slug: auth.companySlug,
          name: auth.companyName,
          role: auth.role,
        },
        permissions: getRolePermissions(auth.role),
        companies,
      });
    });
  });

  // GET /api/auth/sessions — list caller's active non-revoked sessions
  router.get('/sessions', requireAuth, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const rows = await db.withSystemDb(tx =>
      tx.query<{
        id: number;
        ip_address: string | null;
        user_agent: string | null;
        issued_at: string;
        last_seen_at: string;
        expires_at: string;
      }>(
        `SELECT id, ip_address, user_agent, issued_at::text, last_seen_at::text, expires_at::text
           FROM auth_sessions
          WHERE user_id = $1
            AND revoked_at IS NULL
            AND expires_at > NOW()
          ORDER BY last_seen_at DESC, id DESC`,
        [auth.userId]
      )
    );
    return res.json({
      sessions: rows.rows.map(r => ({
        id: Number(r.id),
        isCurrent: auth.sessionId !== null && Number(r.id) === auth.sessionId,
        ipAddress: r.ip_address || null,
        userAgent: r.user_agent || null,
        issuedAt: r.issued_at,
        lastSeenAt: r.last_seen_at,
        expiresAt: r.expires_at,
      })),
    });
  });

  // DELETE /api/auth/sessions/:sessionId — revoke one of the caller's own active sessions
  router.delete('/sessions/:sessionId', requireAuth, csrfProtection, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const sessionId = Number(req.params.sessionId);
    if (!Number.isInteger(sessionId) || sessionId <= 0) {
      return res.status(400).json({ error: 'Invalid sessionId' });
    }
    const revoked = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(
        `UPDATE auth_sessions
            SET revoked_at = NOW(), revoke_reason = 'user_revoked'
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
          RETURNING id`,
        [sessionId, auth.userId]
      );
      if (r.rows.length > 0) {
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'SESSION_REVOKED',
          tableName: 'auth_sessions',
          recordId: sessionId,
          newValues: { selfRevoked: sessionId === auth.sessionId },
        });
      }
      return r.rows.length > 0;
    });
    if (!revoked) {
      return res.status(404).json({ error: 'Active session not found' });
    }
    if (sessionId === auth.sessionId) {
      clearSessionCookie(res, db.config.cookieName, req);
    }
    return res.json({ ok: true, revokedCurrent: sessionId === auth.sessionId });
  });

  // POST /api/auth/sessions/revoke-others — sign out all other devices for the caller
  router.post('/sessions/revoke-others', requireAuth, csrfProtection, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const count = await db.withSystemDb(async tx => {
      const r = await tx.query<{ id: number }>(
        `UPDATE auth_sessions
            SET revoked_at = NOW(), revoke_reason = 'user_revoked_others'
          WHERE user_id = $1
            AND revoked_at IS NULL
            AND ($2::bigint IS NULL OR id <> $2::bigint)
          RETURNING id`,
        [auth.userId, auth.sessionId]
      );
      if (r.rows.length > 0) {
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'OTHER_SESSIONS_REVOKED',
          tableName: 'auth_sessions',
          recordId: auth.userId,
          newValues: { revokedCount: r.rows.length },
        });
      }
      return r.rows.length;
    });
    return res.json({ ok: true, revokedCount: count });
  });

  // POST /api/auth/register — self-service user + new isolated company onboarding
  router.post('/register', async (req: Request, res: Response) => {
    try {
      const username = String(req.body?.username || '').trim();
      const email = String(req.body?.email || '').trim().toLowerCase();
      const displayName = String(req.body?.displayName || username).trim();
      const password = String(req.body?.password || '');
      const companyName = String(req.body?.companyName || '').trim();

      if (!username || username.length < 3) {
        return res.status(400).json({ error: 'Username must be at least 3 characters' });
      }
      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid email address is required' });
      }
      if (password.length < 8) {
        return res.status(400).json({ error: 'Password must be at least 8 characters' });
      }
      if (password.length > MAX_PASSWORD_LENGTH) {
        return res.status(400).json({ error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` });
      }
      if (!companyName || companyName.length < 2) {
        return res.status(400).json({ error: 'Company name is required' });
      }

      // Fail closed in production if outgoing SMTP verification delivery is unavailable
      // so customers are never stranded with unverifiable accounts.
      const smtpConfigured = getSmtpStatus().configured;
      if (db.config.isProduction && !smtpConfigured) {
        return res.status(503).json({
          error:
            'Registration is temporarily unavailable because email verification delivery is not configured yet. Please contact support at info.prime265@gmail.com or +265992528222.',
          code: 'SMTP_VERIFICATION_UNAVAILABLE',
        });
      }

      // Check local uniqueness AND trial eligibility BEFORE creating an external Supabase Auth user
      // to prevent orphan accounts on duplicate email or duplicate business rejection.
      const preCheck = await db.withSystemDb(async tx => {
        const dup = await tx.query<{ id: number }>(
          `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2) LIMIT 1`,
          [username, email]
        );
        if (dup.rows.length > 0) {
          return { conflict: true as const, error: 'Username or email is already registered' };
        }
        await assertTrialEligibility(tx, { companyName, ownerEmail: email });
        return { conflict: false as const };
      });
      if (preCheck.conflict) {
        return res.status(409).json({ error: preCheck.error });
      }

      const passwordHash = hashPassword(password);
      const sbSync = await syncSupabaseUser(db.config, {
        email,
        password,
        displayName,
      });

      let created:
        | { conflict: true }
        | {
            conflict: false;
            userId: number;
            companyId: number;
            companySlug: string;
            companyName: string;
            verificationTokenId: number;
            rawVerifyToken: string;
          };

      try {
        created = await db.withSystemDb(async tx => {
          const dup = await tx.query<{ id: number }>(
            `SELECT id FROM users WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($2) LIMIT 1`,
            [username, email]
          );
          if (dup.rows.length > 0) {
            return { conflict: true as const };
          }

          const uRes = await tx.query<{ id: number; session_version: number }>(
            `INSERT INTO users (username, email, display_name, password_hash, supabase_uid, is_active, email_verified, email_verified_at)
             VALUES ($1, $2, $3, $4, $5::uuid, TRUE, FALSE, NULL)
             RETURNING id, session_version`,
            [username, email, displayName, passwordHash, sbSync.supabaseUid]
          );
          const userId = Number(uRes.rows[0].id);

          const comp = await createCompanyInTx(tx, {
            name: companyName,
            legalName: String(req.body?.legalName || companyName),
            ownerUserId: userId,
            ownerUsername: username,
            makeDefault: true,
          });

          await createTrialSubscriptionForNewCompany(tx, {
            companyId: comp.companyId,
            companyName,
            ownerUserId: userId,
            ownerUsername: username,
            ownerEmail: email,
          });

          await tx.query(
            `INSERT INTO onboarding_state (company_id, needs_onboarding, current_step, skipped_steps, started_at)
             VALUES ($1, TRUE, 'legal', '[]'::jsonb, NOW())
             ON CONFLICT (company_id) DO NOTHING`,
            [comp.companyId]
          );

          const rawVerifyToken = generateOpaqueToken(24);
          const verifyTokenHash = sha256Hex(rawVerifyToken);
          const vIns = await tx.query<{ id: number }>(
            `INSERT INTO email_verification_tokens (user_id, email, token_hash, delivery_channel, expires_at)
             VALUES ($1, $2, $3, 'pending_smtp', NOW() + INTERVAL '24 hours')
             RETURNING id`,
            [userId, email, verifyTokenHash]
          );

          await writeAuditLog(tx, {
            companyId: comp.companyId,
            actorUserId: userId,
            actorUsername: username,
            action: 'USER_REGISTERED',
            tableName: 'users',
            recordId: userId,
            newValues: { username, email, companyId: comp.companyId, supabaseSynced: sbSync.synced, emailVerified: false },
          });

          return {
            conflict: false as const,
            userId,
            companyId: comp.companyId,
            companySlug: comp.slug,
            companyName,
            verificationTokenId: Number(vIns.rows[0].id),
            rawVerifyToken,
          };
        });
      } catch (dbErr) {
        // Roll back newly created external Supabase Auth user so failed registrations never leave orphans.
        if (sbSync.created && sbSync.supabaseUid) {
          const cleanup = await deleteSupabaseUser(db.config, sbSync.supabaseUid).catch(err => ({
            deleted: false,
            error: err?.message || String(err),
          }));
          if (!cleanup.deleted) {
            logger.warn('supabase_orphan_cleanup_failed', {
              supabaseUid: sbSync.supabaseUid,
              error: cleanup.error,
            });
          }
        }
        throw dbErr;
      }

      if (created.conflict) {
        if (sbSync.created && sbSync.supabaseUid) {
          await deleteSupabaseUser(db.config, sbSync.supabaseUid).catch(() => undefined);
        }
        return res.status(409).json({ error: 'Username or email is already registered' });
      }

      let emailSent = false;
      if (smtpConfigured) {
        const originHint = typeof req.headers.origin === 'string' ? req.headers.origin : '';
        const baseOrigin = (process.env.APP_URL || originHint || '').replace(/\/+$/, '');
        const verifyUrl = baseOrigin
          ? `${baseOrigin}/?verify_email=${encodeURIComponent(created.rawVerifyToken)}`
          : created.rawVerifyToken;
        const sendRes = await emailSender.send({
          outboxId: created.verificationTokenId,
          replyTo: null,
          to: email,
          subject: 'Verify your email — PrintFlow Manager',
          eventType: 'email_verification',
          idempotencyKey: `email-verify-${created.verificationTokenId}`,
          text: [
            `Hello ${displayName},`,
            '',
            `Thank you for registering ${companyName} on PrintFlow Manager.`,
            'Please verify your email address within 24 hours to activate your sign-in:',
            '',
            verifyUrl,
            '',
            `If you prefer to enter the token manually: ${created.rawVerifyToken}`,
          ].join('\n'),
          html: buildVerificationEmailHtml(displayName, companyName, verifyUrl, created.rawVerifyToken),
        });
        if (sendRes.ok) {
          emailSent = true;
          await db.withSystemDb(tx =>
            tx.query(
              `UPDATE email_verification_tokens SET delivery_channel = 'smtp_email' WHERE id = $1`,
              [created.verificationTokenId]
            )
          );
        } else {
          logger.warn('email_verification_send_failed', { error: sendRes.error, category: sendRes.failureCategory });
        }
      }

      return res.status(201).json({
        authenticated: false,
        verificationRequired: true,
        email,
        emailSent,
        message: emailSent
          ? 'Account created. Please click the verification link sent to your email before signing in.'
          : db.config.isProduction
            ? 'Account created, but we could not send the verification email right now. Please try "Resend verification email" or contact support at info.prime265@gmail.com.'
            : 'Account created. Email verification is required before signing in. Outgoing email is not configured yet—use the preview verification token below.',
        ...(!emailSent && db.config.isProduction ? { code: 'VERIFICATION_EMAIL_FAILED' } : {}),
        activeCompany: {
          id: created.companyId,
          slug: created.companySlug,
          name: created.companyName,
        },
        ...(!db.config.isProduction ? { devVerificationToken: created.rawVerifyToken } : {}),
      });
    } catch (err: any) {
      if (err instanceof AccountingError) {
        return res.status(err.statusCode).json({ error: err.message, code: err.code });
      }
      logger.error('auth_register_failed', { error: err?.message || String(err) });
      return res.status(500).json({ error: 'Registration failed' });
    }
  });

  // POST /api/auth/login — credentials verified server-side, creates revocable session
  router.post('/login', async (req: Request, res: Response) => {
    const identifier = String(req.body?.identifier || req.body?.username || req.body?.email || '').trim();
    const password = String(req.body?.password || '');
    const requestedCompanyId = req.body?.companyId ? Number(req.body.companyId) : null;
    const ip = getClientIp(req);
    const ua = String(req.headers['user-agent'] || '');

    if (!identifier || !password) {
      return res.status(400).json({ error: 'Username/email and password are required' });
    }

    // Per-(identifier, IP) lockout (in-memory fast path + DB-shared across instances).
    // Avoids trivial global account lockout DoS by an attacker from a different IP;
    // distributed spray patterns trigger a security audit alert instead.
    const accountKey = identifier.toLowerCase();
    const lockKey = `${accountKey}|${ip}`;
    const now = Date.now();
    const memLocked = isTrackerLocked(failedLoginsByIp, lockKey, LOCKOUT_MAX_IP_ATTEMPTS, now);
    const dbLocked = memLocked
      ? true
      : await db.withSystemDb(tx => isDbLoginLocked(tx, identifier, ip));
    if (dbLocked) {
      await db.withSystemDb(tx =>
        auditUserSecurityEvent(tx, identifier, 'FAILED_LOGIN_LOCKED', {
          ipAddress: ip,
          reason: memLocked ? 'lockout_active_local' : 'lockout_active_shared_db',
        })
      );
      return res.status(429).json({ error: 'Too many failed login attempts. Try again in 15 minutes.' });
    }

    type UserRow = {
      id: number;
      username: string;
      email: string;
      display_name: string;
      password_hash: string;
      supabase_uid: string | null;
      is_active: boolean;
      expires_on: string | null;
      session_version: number;
      must_change_password: boolean;
      email_verified: boolean;
    };

    const result = await db.withSystemDb(async tx => {
      const today = new Date().toISOString().slice(0, 10);
      const userRes = await tx.query<UserRow>(
        `SELECT id, username, email, display_name, password_hash, supabase_uid::text,
                is_active, expires_on::text, session_version, must_change_password,
                COALESCE(email_verified, TRUE) AS email_verified
           FROM users
          WHERE LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)
          LIMIT 1`,
        [identifier]
      );

      let u: UserRow | undefined = userRes.rows[0];
      let supabaseSub: string | null = u?.supabase_uid ?? null;
      let validPassword = false;

      if (!u) {
        // No local profile. The account may still be a valid Supabase Auth user
        // (e.g. created directly in the Supabase dashboard, or provisioned by a
        // different tool). Verify the credentials against Supabase and, on
        // success, provision the local profile + an isolated company so the user
        // can sign in. This mirrors self-service registration and is why a user
        // that "exists in Supabase" no longer fails with "Invalid username/email
        // or password".
        const sbLogin = await authenticateWithSupabasePassword(db.config, identifier, password);
        if (!sbLogin) {
          await recordLoginAttempt(tx, { username: identifier, ipAddress: ip, userAgent: ua, success: false });
          return { ok: false as const, status: 401, error: 'Invalid username/email or password' };
        }

        const email = identifier.includes('@')
          ? identifier.trim().toLowerCase()
          : `${identifier.trim().toLowerCase()}@users.noreply.local`;
        const username = email.split('@')[0] || 'user';
        const displayName = username;
        const passwordHash = hashPassword(password);

        const prov = await tx.query<{ id: number; session_version: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, supabase_uid, is_active)
           VALUES ($1, $2, $3, $4, $5::uuid, TRUE)
           RETURNING id, session_version`,
          [username, email, displayName, passwordHash, sbLogin.supabaseUid]
        );
        const newUserId = Number(prov.rows[0].id);
        const companyName = `${displayName}'s Company`;
        const comp = await createCompanyInTx(tx, {
          name: companyName,
          legalName: companyName,
          ownerUserId: newUserId,
          ownerUsername: username,
          makeDefault: true,
        });
        await createTrialSubscriptionForNewCompany(tx, {
          companyId: comp.companyId,
          companyName,
          ownerUserId: newUserId,
          ownerUsername: username,
          ownerEmail: email,
        });

        u = {
          id: newUserId,
          username,
          email,
          display_name: displayName,
          password_hash: passwordHash,
          supabase_uid: sbLogin.supabaseUid,
          is_active: true,
          expires_on: null,
          session_version: Number(prov.rows[0].session_version),
          must_change_password: false,
          email_verified: true,
        };
        supabaseSub = sbLogin.supabaseUid;
        validPassword = true;

        await writeAuditLog(tx, {
          companyId: comp.companyId,
          actorUserId: newUserId,
          actorUsername: username,
          action: 'SUPABASE_USER_PROVISIONED',
          tableName: 'users',
          recordId: newUserId,
          newValues: { email, supabaseUid: sbLogin.supabaseUid, companyId: comp.companyId },
        });
      } else {
        if (!u.is_active || (u.expires_on && u.expires_on.slice(0, 10) < today)) {
          await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: false });
          return { ok: false as const, status: 403, error: 'Account is deactivated or expired' };
        }

        validPassword = verifyPassword(password, u.password_hash);

        if (!validPassword) {
          // Fallback check against Supabase Auth if user password was updated directly in Supabase
          const sbLogin = await authenticateWithSupabasePassword(db.config, u.email, password);
          if (sbLogin) {
            validPassword = true;
            supabaseSub = sbLogin.supabaseUid;
            await tx.query(
              `UPDATE users SET password_hash = $1, supabase_uid = COALESCE(supabase_uid, $2::uuid) WHERE id = $3`,
              [hashPassword(password), sbLogin.supabaseUid, u.id]
            );
          }
        }

        if (!validPassword) {
          await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: false });
          return { ok: false as const, status: 401, error: 'Invalid username/email or password' };
        }

        if (u.email_verified === false) {
          return {
            ok: false as const,
            status: 403,
            code: 'EMAIL_VERIFICATION_REQUIRED',
            verificationRequired: true,
            email: u.email,
            error: 'Please verify your email address before signing in.',
          };
        }
      }

      // Enforce two-factor authentication when the account has it enabled.
      // A valid TOTP code or single-use backup code is required before a
      // session is issued. The client is told to prompt for a code via the
      // `twoFactorRequired` flag on the 401 response.
      const twoFactorCode = String(req.body?.twoFactorCode ?? req.body?.code ?? '').trim();
      const tfStatus = await getTwoFactorStatus(tx, Number(u.id));
      if (tfStatus.enabled) {
        if (!twoFactorCode) {
          await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: false });
          return {
            ok: false as const,
            status: 401,
            error: 'Two-factor authentication code required',
            twoFactorRequired: true,
          };
        }
        const tfOk = await verifyTwoFactorLogin(tx, Number(u.id), twoFactorCode);
        if (!tfOk) {
          await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: false });
          return {
            ok: false as const,
            status: 401,
            error: 'Invalid two-factor authentication code',
            twoFactorRequired: true,
          };
        }
      }

      const memRes = await tx.query<{
        membership_id: number;
        company_id: number;
        company_slug: string;
        company_name: string;
        role: CompanyRole;
        membership_version: number;
      }>(
        `SELECT
           m.id AS membership_id,
           c.id AS company_id,
           c.slug AS company_slug,
           c.name AS company_name,
           m.role,
           m.membership_version
         FROM company_memberships m
         JOIN companies c ON c.id = m.company_id
         WHERE m.user_id = $1
           AND c.is_active = TRUE
           AND m.is_active = TRUE
           AND m.revoked_at IS NULL
           AND (m.expires_on IS NULL OR m.expires_on >= $2::date)
           ${requestedCompanyId ? 'AND c.id = $3' : ''}
         ORDER BY m.is_default DESC, c.id ASC
         LIMIT 1`,
        requestedCompanyId ? [u.id, today, requestedCompanyId] : [u.id, today]
      );

      if (memRes.rows.length === 0) {
        await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: false });
        return {
          ok: false as const,
          status: 403,
          error: requestedCompanyId
            ? 'You do not have active membership in the requested company'
            : 'No active company membership assigned to this account',
        };
      }

      const m = memRes.rows[0];
      await tx.query(`UPDATE users SET last_login_at = NOW() WHERE id = $1`, [u.id]);
      await recordLoginAttempt(tx, { username: u.username, ipAddress: ip, userAgent: ua, success: true });

      // A new session row is issued per login (session ID rotation). The
      // session_version is only bumped on security events (password change,
      // account deactivation) to invalidate all sessions at once — not on
      // routine login, so multiple concurrent client sessions for the same
      // user remain valid until an explicit security change occurs.
      const issued = await issueServerSession(tx, db, req, res, {
        userId: Number(u.id),
        companyId: Number(m.company_id),
        membershipId: Number(m.membership_id),
        userSessionVersion: Number(u.session_version),
        membershipVersion: Number(m.membership_version),
        supabaseSub,
      });

      await writeAuditLog(tx, {
        companyId: Number(m.company_id),
        actorUserId: Number(u.id),
        actorUsername: u.username,
        action: 'LOGIN_SUCCESS',
        tableName: 'auth_sessions',
        recordId: issued.sessionId,
        newValues: { role: m.role, ipAddress: ip, sessionVersion: Number(u.session_version) },
      });

      const companies = await listUserAuthorizedCompanies(tx, Number(u.id));
      const platformAdmin = await isPlatformAdmin(tx, Number(u.id));

      return {
        ok: true as const,
        sessionToken: issued.sessionToken,
        csrfToken: generateCsrfToken(String(issued.sessionId)),
        user: {
          id: Number(u.id),
          username: u.username,
          email: u.email,
          displayName: u.display_name,
          mustChangePassword: Boolean(u.must_change_password),
          isPlatformAdmin: platformAdmin,
        },
        activeCompany: {
          id: Number(m.company_id),
          slug: m.company_slug,
          name: m.company_name,
          role: m.role,
        },
        permissions: getRolePermissions(m.role),
        companies,
      };
    });

    if (!result.ok) {
      if ((result as any).verificationRequired) {
        return res.status(result.status).json({
          error: result.error,
          code: (result as any).code || 'EMAIL_VERIFICATION_REQUIRED',
          verificationRequired: true,
          email: (result as any).email,
        });
      }
      const ipCount = recordTrackerFailure(failedLoginsByIp, lockKey, now);
      const acctCount = recordTrackerFailure(failedLoginsByAccount, accountKey, now);
      const lockedNow = ipCount >= LOCKOUT_MAX_IP_ATTEMPTS;
      const distributedAlert = acctCount === DISTRIBUTED_ALERT_THRESHOLD;
      await db.withSystemDb(tx =>
        auditUserSecurityEvent(
          tx,
          identifier,
          lockedNow
            ? 'FAILED_LOGIN_LOCKED'
            : distributedAlert
              ? 'FAILED_LOGIN_DISTRIBUTED_ALERT'
              : 'FAILED_LOGIN',
          {
            ipAddress: ip,
            status: result.status,
            twoFactorRequired: Boolean((result as any).twoFactorRequired),
            accountFailCountWindow: acctCount,
          }
        )
      );
      const body: Record<string, unknown> = { error: result.error };
      if ((result as any).twoFactorRequired) body.twoFactorRequired = true;
      return res.status(result.status).json(body);
    }

    failedLoginsByIp.delete(lockKey);
    failedLoginsByAccount.delete(accountKey);

    return res.json({
      authenticated: true,
      sessionToken: result.sessionToken,
      csrfToken: result.csrfToken ?? null,
      user: result.user,
      activeCompany: result.activeCompany,
      permissions: result.permissions,
      companies: result.companies,
    });
  });

  // POST /api/auth/supabase-session — verify live Supabase JWT via ES256 JWKS and mint server session
  router.post('/supabase-session', async (req: Request, res: Response) => {
    const accessToken = String(req.body?.accessToken || '');
    if (!accessToken) {
      return res.status(400).json({ error: 'accessToken is required' });
    }
    let claims;
    try {
      claims = await verifySupabaseJwt(accessToken, db.config);
    } catch (err: any) {
      return res.status(401).json({ error: 'Invalid Supabase JWT: ' + (err?.message || 'verification failed') });
    }

    const verifiedEmail = claims.email && claims.emailVerified === true ? claims.email : null;
    const result = await db.withSystemDb(async tx => {
      const today = new Date().toISOString().slice(0, 10);
      const userRes = await tx.query<{
        id: number;
        username: string;
        email: string;
        display_name: string;
        is_active: boolean;
        expires_on: string | null;
        session_version: number;
        must_change_password: boolean;
      }>(
        `SELECT id, username, email, display_name, is_active, expires_on::text, session_version, must_change_password
           FROM users
          WHERE supabase_uid = $1::uuid OR ($2::text IS NOT NULL AND LOWER(email) = LOWER($2::text))
          LIMIT 1`,
        [claims.sub, verifiedEmail]
      );
      let u: {
        id: number;
        username: string;
        email: string;
        display_name: string;
        is_active: boolean;
        expires_on: string | null;
        session_version: number;
        must_change_password: boolean;
      };

      if (userRes.rows.length === 0) {
        if (!verifiedEmail) {
          return {
            ok: false as const,
            status: 403,
            error: 'Supabase account email must be verified before linking or provisioning a profile',
          };
        }
        const email = String(verifiedEmail).trim().toLowerCase();
        const baseUsername = (email.split('@')[0] || 'user').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 60) || 'user';
        let username = baseUsername;
        const dupCheck = await tx.query<{ id: number }>(
          `SELECT id FROM users WHERE LOWER(username) = LOWER($1) LIMIT 1`,
          [username]
        );
        if (dupCheck.rows.length > 0) {
          username = `${baseUsername.slice(0, 50)}_${claims.sub.slice(0, 8)}`;
        }
        const displayName = username;
        const prov = await tx.query<{ id: number; session_version: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, supabase_uid, is_active)
           VALUES ($1, $2, $3, '!supabase-external-auth', $4::uuid, TRUE)
           RETURNING id, session_version`,
          [username, email, displayName, claims.sub]
        );
        const newUserId = Number(prov.rows[0].id);
        const companyName = `${displayName}'s Company`;
        const comp = await createCompanyInTx(tx, {
          name: companyName,
          legalName: companyName,
          ownerUserId: newUserId,
          ownerUsername: username,
          makeDefault: true,
        });
        await createTrialSubscriptionForNewCompany(tx, {
          companyId: comp.companyId,
          companyName,
          ownerUserId: newUserId,
          ownerUsername: username,
          ownerEmail: email,
        });
        await writeAuditLog(tx, {
          companyId: comp.companyId,
          actorUserId: newUserId,
          actorUsername: username,
          action: 'SUPABASE_USER_PROVISIONED',
          tableName: 'users',
          recordId: newUserId,
          newValues: { email, supabaseUid: claims.sub, companyId: comp.companyId },
        });
        u = {
          id: newUserId,
          username,
          email,
          display_name: displayName,
          is_active: true,
          expires_on: null,
          session_version: Number(prov.rows[0].session_version),
          must_change_password: false,
        };
      } else {
        u = userRes.rows[0];
        if (!u.is_active || (u.expires_on && u.expires_on.slice(0, 10) < today)) {
          return { ok: false as const, status: 403, error: 'User account is deactivated or expired' };
        }
        await tx.query(`UPDATE users SET supabase_uid = COALESCE(supabase_uid, $1::uuid) WHERE id = $2`, [
          claims.sub,
          u.id,
        ]);
      }

      const memRes = await tx.query<{
        membership_id: number;
        company_id: number;
        company_slug: string;
        company_name: string;
        role: CompanyRole;
        membership_version: number;
      }>(
        `SELECT m.id AS membership_id, c.id AS company_id, c.slug AS company_slug, c.name AS company_name,
                m.role, m.membership_version
           FROM company_memberships m
           JOIN companies c ON c.id = m.company_id
          WHERE m.user_id = $1 AND c.is_active = TRUE AND m.is_active = TRUE AND m.revoked_at IS NULL
            AND (m.expires_on IS NULL OR m.expires_on >= $2::date)
          ORDER BY m.is_default DESC, c.id ASC
          LIMIT 1`,
        [u.id, today]
      );
      if (memRes.rows.length === 0) {
        return { ok: false as const, status: 403, error: 'No active company membership assigned' };
      }
      const m = memRes.rows[0];
      const issued = await issueServerSession(tx, db, req, res, {
        userId: Number(u.id),
        companyId: Number(m.company_id),
        membershipId: Number(m.membership_id),
        userSessionVersion: Number(u.session_version),
        membershipVersion: Number(m.membership_version),
        supabaseSub: claims.sub,
      });

      await writeAuditLog(tx, {
        companyId: Number(m.company_id),
        actorUserId: Number(u.id),
        actorUsername: u.username,
        action: 'SUPABASE_SESSION_EXCHANGED',
        tableName: 'auth_sessions',
        recordId: issued.sessionId,
        newValues: { supabaseSub: claims.sub },
      });

      const companies = await listUserAuthorizedCompanies(tx, Number(u.id));
      const platformAdmin = await isPlatformAdmin(tx, Number(u.id));
      return {
        ok: true as const,
        sessionToken: issued.sessionToken,
        csrfToken: generateCsrfToken(String(issued.sessionId)),
        user: {
          id: Number(u.id),
          username: u.username,
          email: u.email,
          displayName: u.display_name,
          mustChangePassword: Boolean(u.must_change_password),
          isPlatformAdmin: platformAdmin,
        },
        activeCompany: {
          id: Number(m.company_id),
          slug: m.company_slug,
          name: m.company_name,
          role: m.role,
        },
        permissions: getRolePermissions(m.role),
        companies,
      };
    });

    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json({ authenticated: true, ...result });
  });

  // POST /api/auth/logout — immediately revokes active session server-side
  router.post('/logout', requireAuth, csrfProtection, async (req: Request, res: Response) => {
    const auth = req.auth!;
    await db.withSystemDb(async tx => {
      if (auth.sessionId) {
        await tx.query(
          `UPDATE auth_sessions SET revoked_at = NOW(), revoke_reason = 'user_logout' WHERE id = $1`,
          [auth.sessionId]
        );
      }
      await writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'LOGOUT',
        tableName: 'auth_sessions',
        recordId: auth.sessionId ?? 0,
      });
    });

    clearSessionCookie(res, db.config.cookieName, req);
    return res.json({ ok: true });
  });

  // POST /api/auth/switch-company — validates target membership and rotates active company binding
  router.post('/switch-company', requireAuth, csrfProtection, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const targetCompanyId = Number(req.body?.companyId);
    if (!Number.isInteger(targetCompanyId) || targetCompanyId <= 0) {
      return res.status(400).json({ error: 'Valid numeric companyId is required' });
    }

    const result = await db.withSystemDb(async tx => {
      const today = new Date().toISOString().slice(0, 10);
      const memRes = await tx.query<{
        membership_id: number;
        company_id: number;
        company_slug: string;
        company_name: string;
        role: CompanyRole;
        membership_version: number;
      }>(
        `SELECT
           m.id AS membership_id,
           c.id AS company_id,
           c.slug AS company_slug,
           c.name AS company_name,
           m.role,
           m.membership_version
         FROM company_memberships m
         JOIN companies c ON c.id = m.company_id
         WHERE m.user_id = $1
           AND m.company_id = $2
           AND c.is_active = TRUE
           AND m.is_active = TRUE
           AND m.revoked_at IS NULL
           AND (m.expires_on IS NULL OR m.expires_on >= $3::date)
         LIMIT 1`,
        [auth.userId, targetCompanyId, today]
      );

      if (memRes.rows.length === 0) {
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'COMPANY_SWITCH_DENIED',
          tableName: 'company_memberships',
          recordId: targetCompanyId,
          newValues: { targetCompanyId },
        });
        return { ok: false as const, status: 403, error: 'Access to target company is not authorized' };
      }

      const target = memRes.rows[0];
      const tabOnly = req.body?.tabOnly === true;
      if (auth.sessionId && !tabOnly) {
        await tx.query(
          `UPDATE auth_sessions
              SET active_company_id = $1,
                  membership_id = $2,
                  membership_version = $3,
                  last_seen_at = NOW()
            WHERE id = $4`,
          [target.company_id, target.membership_id, target.membership_version, auth.sessionId]
        );
      }

      await writeAuditLog(tx, {
        companyId: Number(target.company_id),
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'COMPANY_SWITCHED',
        tableName: 'auth_sessions',
        recordId: auth.sessionId ?? 0,
        oldValues: { companyId: auth.companyId, role: auth.role },
        newValues: { companyId: Number(target.company_id), role: target.role },
      });

      const companies = await listUserAuthorizedCompanies(tx, auth.userId);
      return {
        ok: true as const,
        activeCompany: {
          id: Number(target.company_id),
          slug: target.company_slug,
          name: target.company_name,
          role: target.role,
        },
        permissions: getRolePermissions(target.role),
        companies,
      };
    });

    if (!result.ok) return res.status(result.status).json({ error: result.error });
    return res.json(result);
  });

  // POST /api/auth/password-recovery — creates time-limited recovery token + optional Supabase reset email
  router.post('/password-recovery', async (req: Request, res: Response) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const now = Date.now();
    if (isTrackerLocked(recoveryRequestsByEmail, email, 5, now)) {
      return res.status(429).json({ error: 'Too many password recovery requests. Try again later.' });
    }
    recordTrackerFailure(recoveryRequestsByEmail, email, now);

    const rawToken = generateOpaqueToken(24);
    const tokenHash = sha256Hex(rawToken);

    const smtpConfigured = getSmtpProviderStatus().configured;
    const outcome = await db.withSystemDb(async tx => {
      const uRes = await tx.query<{ id: number; username: string; is_active: boolean }>(
        `SELECT id, username, is_active FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [email]
      );
      if (uRes.rows.length === 0 || !uRes.rows[0].is_active) {
        return { found: false as const };
      }
      const u = uRes.rows[0];
      // Invalidate any prior unused recovery tokens so only the latest link works.
      await tx.query(
        `UPDATE password_recovery_tokens
            SET expires_at = NOW()
          WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()`,
        [u.id]
      );
      const ins = await tx.query<{ id: number }>(
        `INSERT INTO password_recovery_tokens (user_id, email, token_hash, delivery_channel, expires_at)
         VALUES ($1, $2, $3, 'local_token', NOW() + INTERVAL '1 hour')
         RETURNING id`,
        [u.id, email, tokenHash]
      );

      const memRes = await tx.query<{ company_id: number }>(
        `SELECT company_id FROM company_memberships WHERE user_id = $1 LIMIT 1`,
        [u.id]
      );
      if (memRes.rows.length > 0) {
        await writeAuditLog(tx, {
          companyId: Number(memRes.rows[0].company_id),
          actorUserId: Number(u.id),
          actorUsername: u.username,
          action: 'PASSWORD_RECOVERY_REQUESTED',
          tableName: 'password_recovery_tokens',
          recordId: Number(u.id),
          newValues: { email, smtpConfigured },
        });
      }
      return { found: true as const, tokenId: Number(ins.rows[0].id), username: u.username };
    });

    if (outcome.found && smtpConfigured) {
      const sendRes = await defaultSmtpEmailSender.send({
        outboxId: outcome.tokenId,
        replyTo: null,
        to: email,
        subject: 'Password Recovery — PrintFlow Manager',
        eventType: 'password_recovery',
        idempotencyKey: `pwd-recovery-${outcome.tokenId}`,
        text: [
          `Hello ${outcome.username},`,
          '',
          'A password reset was requested for your PrintFlow Manager account.',
          'Use the one-time recovery token below within 1 hour to set a new password:',
          '',
          rawToken,
          '',
          'If you did not request this reset, you can safely ignore this email.',
        ].join('\n'),
        html: `<div style="font-family:sans-serif;max-width:520px;line-height:1.5">
          <h2 style="margin:0 0 12px">Password Recovery</h2>
          <p>Hello ${escapeHtml(outcome.username)},</p>
          <p>A password reset was requested for your PrintFlow Manager account. Enter the one-time recovery token below within <strong>1 hour</strong> to set a new password:</p>
          <p style="font-family:monospace;background:#f1f5f9;padding:12px 14px;border-radius:6px;word-break:break-all">${escapeHtml(rawToken)}</p>
          <p style="color:#64748b;font-size:13px">If you did not request this reset, you can safely ignore this email.</p>
        </div>`,
      });
      if (sendRes.ok) {
        await db.withSystemDb(tx =>
          tx.query(
            `UPDATE password_recovery_tokens SET delivery_channel = 'smtp_email' WHERE id = $1`,
            [outcome.tokenId]
          )
        );
      } else {
        logger.warn('password_recovery_email_failed', { error: sendRes.error, category: sendRes.failureCategory });
      }
    }

    // Never enumerate unregistered emails in response body; only emit preview token when explicitly running non-prod/test harness
    return res.json({
      ok: true,
      message: 'If an active account matches that email, recovery instructions have been issued.',
      ...(outcome.found && !db.config.isProduction ? { devRecoveryToken: rawToken } : {}),
    });
  });

  // POST /api/auth/verify-email — consumes single-use verification token and unlocks sign-in
  router.post('/verify-email', async (req: Request, res: Response) => {
    const token = String(req.body?.token || '').trim();
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required' });
    }
    const tokenHash = sha256Hex(token);
    const outcome = await db.withSystemDb(async tx => {
      const tRes = await tx.query<{
        id: number;
        user_id: number;
        email: string;
        expires_at: string;
        used_at: string | null;
      }>(
        `SELECT id, user_id, email, expires_at::text, used_at::text
           FROM email_verification_tokens
          WHERE token_hash = $1
          LIMIT 1
          FOR UPDATE`,
        [tokenHash]
      );
      if (tRes.rows.length === 0) {
        return { ok: false as const, status: 400, error: 'Invalid verification token' };
      }
      const row = tRes.rows[0];
      if (row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
        return { ok: false as const, status: 400, error: 'Verification token has expired or already been used' };
      }
      await tx.query(
        `UPDATE users SET email_verified = TRUE, email_verified_at = NOW() WHERE id = $1`,
        [row.user_id]
      );
      await tx.query(
        `UPDATE email_verification_tokens SET used_at = NOW() WHERE id = $1`,
        [row.id]
      );
      const memRes = await tx.query<{ company_id: number; username: string }>(
        `SELECT m.company_id, u.username
           FROM company_memberships m
           JOIN users u ON u.id = m.user_id
          WHERE m.user_id = $1
          LIMIT 1`,
        [row.user_id]
      );
      if (memRes.rows.length > 0) {
        await writeAuditLog(tx, {
          companyId: Number(memRes.rows[0].company_id),
          actorUserId: Number(row.user_id),
          actorUsername: memRes.rows[0].username,
          action: 'USER_EMAIL_VERIFIED',
          tableName: 'users',
          recordId: Number(row.user_id),
          newValues: { email: row.email },
        });
      }
      return { ok: true as const, email: row.email };
    });

    if (!outcome.ok) {
      return res.status(outcome.status).json({ error: outcome.error });
    }
    return res.json({
      ok: true,
      verified: true,
      email: outcome.email,
      message: 'Email verified successfully. You can now sign in.',
    });
  });

  // POST /api/auth/resend-verification — issues a fresh 24h token without enumerating accounts
  router.post('/resend-verification', async (req: Request, res: Response) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email address is required' });
    }
    const rawToken = generateOpaqueToken(24);
    const tokenHash = sha256Hex(rawToken);
    const smtpConfigured = getSmtpStatus().configured;

    const outcome = await db.withSystemDb(async tx => {
      const uRes = await tx.query<{
        id: number;
        display_name: string;
        is_active: boolean;
        email_verified: boolean;
      }>(
        `SELECT id, display_name, is_active, COALESCE(email_verified, TRUE) AS email_verified
           FROM users
          WHERE LOWER(email) = LOWER($1)
          LIMIT 1`,
        [email]
      );
      if (uRes.rows.length === 0 || !uRes.rows[0].is_active || uRes.rows[0].email_verified) {
        return { sentCandidate: false as const };
      }
      const u = uRes.rows[0];
      await tx.query(
        `UPDATE email_verification_tokens
            SET expires_at = NOW()
          WHERE user_id = $1 AND used_at IS NULL AND expires_at > NOW()`,
        [u.id]
      );
      const ins = await tx.query<{ id: number }>(
        `INSERT INTO email_verification_tokens (user_id, email, token_hash, delivery_channel, expires_at)
         VALUES ($1, $2, $3, 'pending_smtp', NOW() + INTERVAL '24 hours')
         RETURNING id`,
        [u.id, email, tokenHash]
      );
      return { sentCandidate: true as const, tokenId: Number(ins.rows[0].id), displayName: u.display_name };
    });

    if (outcome.sentCandidate && smtpConfigured) {
      const originHint = typeof req.headers.origin === 'string' ? req.headers.origin : '';
      const baseOrigin = (process.env.APP_URL || originHint || '').replace(/\/+$/, '');
      const verifyUrl = baseOrigin
        ? `${baseOrigin}/?verify_email=${encodeURIComponent(rawToken)}`
        : rawToken;
      const sendRes = await emailSender.send({
        outboxId: outcome.tokenId,
        replyTo: null,
        to: email,
        subject: 'Verify your email — PrintFlow Manager',
        eventType: 'email_verification',
        idempotencyKey: `email-verify-${outcome.tokenId}`,
        text: [
          `Hello ${outcome.displayName},`,
          '',
          'Here is a fresh link to verify your email address (valid for 24 hours):',
          verifyUrl,
          '',
          `Manual verification token: ${rawToken}`,
        ].join('\n'),
        html: buildVerificationEmailHtml(outcome.displayName, null, verifyUrl, rawToken),
      });
      if (sendRes.ok) {
        await db.withSystemDb(tx =>
          tx.query(`UPDATE email_verification_tokens SET delivery_channel = 'smtp_email' WHERE id = $1`, [outcome.tokenId])
        );
      }
    }

    return res.json({
      ok: true,
      emailSent: outcome.sentCandidate && smtpConfigured,
      message: smtpConfigured
        ? 'If an unverified account matches that email, a new verification link has been sent.'
        : 'Outgoing email is not configured yet. Once SMTP is set up, verification emails will be delivered automatically.',
      ...(outcome.sentCandidate && !db.config.isProduction ? { devVerificationToken: rawToken } : {}),
    });
  });

  // POST /api/auth/password-reset — consumes recovery token, resets password, invalidates ALL prior sessions
  router.post('/password-reset', async (req: Request, res: Response) => {
    const token = String(req.body?.token || '').trim();
    const newPassword = String(req.body?.newPassword || '');
    if (!token || newPassword.length < 8) {
      return res.status(400).json({ error: 'Valid recovery token and password (min 8 chars) are required' });
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` });
    }
    const tokenHash = sha256Hex(token);
    const newHash = hashPassword(newPassword);

    const outcome = await db.withSystemDb(async tx => {
      const r = await tx.query<{
        id: number;
        user_id: number;
        email: string;
        username: string;
        display_name: string;
        supabase_uid: string | null;
        expires_at: string;
        used_at: string | null;
      }>(
        `SELECT p.id, p.user_id, p.email, u.username, u.display_name, u.supabase_uid::text,
                p.expires_at::text, p.used_at::text
           FROM password_recovery_tokens p
           JOIN users u ON u.id = p.user_id
          WHERE p.token_hash = $1
          LIMIT 1
          FOR UPDATE OF p`,
        [tokenHash]
      );
      if (r.rows.length === 0) {
        return { ok: false as const, status: 400, error: 'Invalid password recovery token' };
      }
      const row = r.rows[0];
      if (row.used_at || new Date(row.expires_at).getTime() <= Date.now()) {
        return { ok: false as const, status: 400, error: 'Recovery token is already used or expired' };
      }

      await tx.query(`UPDATE password_recovery_tokens SET used_at = NOW() WHERE id = $1`, [row.id]);
      await tx.query(
        `UPDATE users
            SET password_hash = $1,
                session_version = session_version + 1,
                must_change_password = FALSE,
                last_password_change_at = NOW()
          WHERE id = $2`,
        [newHash, row.user_id]
      );
      await tx.query(
        `UPDATE auth_sessions
            SET revoked_at = NOW(), revoke_reason = 'password_reset'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [row.user_id]
      );

      const memRes = await tx.query<{ company_id: number }>(
        `SELECT company_id FROM company_memberships WHERE user_id = $1 LIMIT 1`,
        [row.user_id]
      );
      if (memRes.rows.length > 0) {
        await writeAuditLog(tx, {
          companyId: Number(memRes.rows[0].company_id),
          actorUserId: Number(row.user_id),
          actorUsername: row.username,
          action: 'PASSWORD_RESET_COMPLETED',
          tableName: 'users',
          recordId: Number(row.user_id),
          newValues: { sessionsRevoked: true },
        });
      }

      return { ok: true as const, row };
    });

    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });

    await syncUserToSupabaseAdmin(db.config, {
      email: outcome.row.email,
      password: newPassword,
      displayName: outcome.row.display_name,
      existingSupabaseUid: outcome.row.supabase_uid,
    });

    return res.json({ ok: true, message: 'Password updated and all prior sessions invalidated.' });
  });

  // POST /api/auth/change-password — authenticated password change, revokes ALL active sessions
  router.post('/change-password', requireAuth, csrfProtection, async (req: Request, res: Response) => {
    const auth = req.auth!;
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!currentPassword || newPassword.length < 8) {
      return res.status(400).json({ error: 'Current password and new password (min 8 chars) are required' });
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `New password must be at most ${MAX_PASSWORD_LENGTH} characters` });
    }
    if (currentPassword === newPassword) {
      return res.status(400).json({ error: 'New password must be different from current password' });
    }

    const newHash = hashPassword(newPassword);
    const outcome = await db.withSystemDb(async tx => {
      const uRes = await tx.query<{
        id: number;
        username: string;
        email: string;
        display_name: string;
        password_hash: string;
        supabase_uid: string | null;
      }>(
        `SELECT id, username, email, display_name, password_hash, supabase_uid::text
           FROM users
          WHERE id = $1
          LIMIT 1
          FOR UPDATE`,
        [auth.userId]
      );
      if (uRes.rows.length === 0) {
        return { ok: false as const, status: 404, error: 'User not found' };
      }
      const user = uRes.rows[0];
      if (!verifyPassword(currentPassword, user.password_hash)) {
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'PASSWORD_CHANGE_FAILED',
          tableName: 'users',
          recordId: auth.userId,
          newValues: { reason: 'invalid_current_password' },
        });
        return { ok: false as const, status: 401, error: 'Current password is incorrect' };
      }

      await tx.query(
        `UPDATE users
            SET password_hash = $1,
                session_version = session_version + 1,
                must_change_password = FALSE,
                last_password_change_at = NOW()
          WHERE id = $2`,
        [newHash, auth.userId]
      );
      await tx.query(
        `UPDATE auth_sessions
            SET revoked_at = NOW(), revoke_reason = 'password_changed'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [auth.userId]
      );
      await writeAuditLog(tx, {
        companyId: auth.companyId,
        actorUserId: auth.userId,
        actorUsername: auth.username,
        action: 'PASSWORD_CHANGED',
        tableName: 'users',
        recordId: auth.userId,
        newValues: { sessionsRevoked: true },
      });

      return { ok: true as const, user };
    });

    if (!outcome.ok) return res.status(outcome.status).json({ error: outcome.error });

    await syncUserToSupabaseAdmin(db.config, {
      email: outcome.user.email,
      password: newPassword,
      displayName: outcome.user.display_name,
      existingSupabaseUid: outcome.user.supabase_uid,
    });

    clearSessionCookie(res, db.config.cookieName, req);
    return res.json({ ok: true, message: 'Password changed and all active sessions revoked. Please sign in again.' });
  });

  return router;
}
