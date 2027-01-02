import { Router, Request, Response } from 'express';
import { ServerDatabase } from '../db.ts';
import { createAuthMiddleware } from '../middleware/auth.ts';
import { csrfProtection } from '../middleware/csrf.ts';
import {
  ALL_COMPANY_ROLES,
  CompanyRole,
  getPermissionMatrixRows,
  getRolePermissions,
  isValidCompanyRole,
} from '../permissions.ts';
import {
  generateOpaqueToken,
  hashPassword,
  sha256Hex,
  syncUserToSupabaseAdmin,
} from '../supabaseAuth.ts';
import { writeAuditLog } from '../audit.ts';
import { AccountingError } from '../services/accountingEngine.ts';
import { assertCanAllocateSeat } from '../services/entitlements.ts';
import {
  defaultSmtpEmailSender,
  escapeHtml,
  getSmtpProviderStatus,
} from '../services/subscriptionNotificationService.ts';

const MAX_PASSWORD_LENGTH = 128;

async function sendStaffInviteEmail(params: {
  inviteId: number;
  email: string;
  displayName: string;
  companyName: string;
  role: string;
  rawToken: string;
  originHint?: string;
}): Promise<boolean> {
  if (!getSmtpProviderStatus().configured) return false;
  const baseUrl = (process.env.APP_URL || params.originHint || '').replace(/\/+$/, '');
  const inviteUrl = baseUrl ? `${baseUrl}/?invite=${encodeURIComponent(params.rawToken)}` : params.rawToken;
  const res = await defaultSmtpEmailSender.send({
    outboxId: params.inviteId,
    replyTo: null,
    to: params.email,
    subject: `You're invited to ${params.companyName} on PrintFlow Manager`,
    eventType: 'staff_invitation',
    idempotencyKey: `staff-invite-${params.inviteId}-${params.rawToken.slice(0, 8)}`,
    text: [
      `Hello ${params.displayName},`,
      '',
      `You have been invited to join ${params.companyName} as ${params.role}.`,
      baseUrl ? `Open this link within 72 hours to accept and set your password:\n${inviteUrl}` : `Use this one-time invitation token within 72 hours:\n${params.rawToken}`,
    ].join('\n'),
    html: `<div style="font-family:sans-serif;max-width:520px;line-height:1.5">
      <h2 style="margin:0 0 12px">You&apos;re Invited to ${escapeHtml(params.companyName)}</h2>
      <p>Hello ${escapeHtml(params.displayName)},</p>
      <p>You have been invited to join <strong>${escapeHtml(params.companyName)}</strong> as <strong>${escapeHtml(params.role)}</strong>.</p>
      <p>${
        baseUrl
          ? `<a href="${escapeHtml(inviteUrl)}" style="display:inline-block;padding:10px 16px;background:#0f172a;color:#fff;text-decoration:none;border-radius:6px">Accept Invitation</a></p><p style="font-size:12px;color:#64748b">Or paste this link into your browser:<br/>${escapeHtml(inviteUrl)}`
          : `Use this one-time invitation token within 72 hours:<br/><code style="background:#f1f5f9;padding:6px 10px;border-radius:4px">${escapeHtml(params.rawToken)}</code>`
      }</p>
      <p style="color:#64748b;font-size:12px">This invitation expires in 72 hours.</p>
    </div>`,
  });
  return res.ok;
}

export function createUserRouter(db: ServerDatabase): Router {
  const router = Router();
  const { requireAuth, rejectCrossCompanyParams, requirePermission } = createAuthMiddleware(db);

  // GET /api/permissions/matrix — inspect RBAC matrix & active session role
  router.get('/permissions/matrix', requireAuth, async (req: Request, res: Response) => {
    return res.json({
      roles: ALL_COMPANY_ROLES,
      currentRole: req.auth!.role,
      currentPermissions: getRolePermissions(req.auth!.role),
      matrix: getPermissionMatrixRows(),
    });
  });

  // GET /api/users — Administrator only; strictly scoped to active company via RLS
  router.get(
    '/users',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:list'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const data = await db.withCompanyDb(auth.companyId, async tx => {
        const members = await tx.query<{
          membership_id: number;
          user_id: number;
          username: string;
          email: string;
          display_name: string;
          user_active: boolean;
          role: CompanyRole;
          membership_active: boolean;
          expires_on: string | null;
          revoked_at: string | null;
          membership_version: number;
          last_login_at: string | null;
          created_at: string;
        }>(
          `SELECT
             m.id AS membership_id,
             u.id AS user_id,
             u.username,
             u.email,
             u.display_name,
             u.is_active AS user_active,
             m.role,
             m.is_active AS membership_active,
             m.expires_on::text,
             m.revoked_at::text,
             m.membership_version,
             u.last_login_at::text,
             m.created_at::text
           FROM company_memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.company_id = $1
           ORDER BY m.id ASC`,
          [auth.companyId]
        );

        const invites = await tx.query<{
          id: number;
          email: string;
          username: string;
          display_name: string;
          role: CompanyRole;
          status: string;
          expires_on: string | null;
          invite_expires_at: string;
          created_at: string;
        }>(
          `SELECT id, email, username, display_name, role, status, expires_on::text,
                  invite_expires_at::text, created_at::text
             FROM user_invitations
            WHERE company_id = $1
            ORDER BY created_at DESC`,
          [auth.companyId]
        );

        return { members: members.rows, invitations: invites.rows };
      });

      return res.json({
        companyId: auth.companyId,
        members: data.members.map(m => ({
          membershipId: Number(m.membership_id),
          userId: Number(m.user_id),
          username: m.username,
          email: m.email,
          displayName: m.display_name,
          userActive: Boolean(m.user_active),
          role: m.role,
          membershipActive: Boolean(m.membership_active),
          expiresOn: m.expires_on,
          revokedAt: m.revoked_at,
          membershipVersion: Number(m.membership_version),
          lastLoginAt: m.last_login_at,
          createdAt: m.created_at,
        })),
        invitations: data.invitations.map(inv => ({
          id: Number(inv.id),
          email: inv.email,
          username: inv.username,
          displayName: inv.display_name,
          role: inv.role,
          status: inv.status,
          expiresOn: inv.expires_on,
          inviteExpiresAt: inv.invite_expires_at,
          createdAt: inv.created_at,
        })),
      });
    }
  );

  // POST /api/invitations — Administrator creates one-time invite token bound to active company
  router.post(
    '/invitations',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:invite'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const email = String(req.body?.email || '').trim().toLowerCase();
      const username = String(req.body?.username || email.split('@')[0] || '').trim();
      const displayName = String(req.body?.displayName || username).trim();
      const role = req.body?.role;
      const expiresOn = req.body?.expiresOn ? String(req.body.expiresOn).slice(0, 10) : null;

      if (!email || !email.includes('@')) {
        return res.status(400).json({ error: 'Valid invitee email is required' });
      }
      if (!username || username.length < 3) {
        return res.status(400).json({ error: 'Username must be at least 3 characters' });
      }
      if (!isValidCompanyRole(role)) {
        return res.status(400).json({ error: `Invalid role. Must be one of: ${ALL_COMPANY_ROLES.join(', ')}` });
      }

      const rawToken = generateOpaqueToken(24);
      const tokenHash = sha256Hex(rawToken);

      let invite: { id: number; inviteExpiresAt: string };
      try {
        invite = await db.withSystemDb(async tx => {
          // Ensure active billable seats are not already full before issuing new invites.
          // Pending invitations themselves are NOT counted as active seats per approved policy.
          await assertCanAllocateSeat(tx, auth.companyId);

          const resInv = await tx.query<{ id: number; invite_expires_at: string }>(
            `INSERT INTO user_invitations (
               company_id, email, username, display_name, role, token_hash,
               invited_by, expires_on, invite_expires_at
             ) VALUES (
               $1, $2, $3, $4, $5, $6,
               $7, $8::date, NOW() + INTERVAL '72 hours'
             ) RETURNING id, invite_expires_at::text`,
            [auth.companyId, email, username, displayName, role, tokenHash, auth.userId, expiresOn]
          );
          const inviteId = Number(resInv.rows[0].id);

          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'USER_INVITED',
            tableName: 'user_invitations',
            recordId: inviteId,
            newValues: { email, username, role, expiresOn },
          });

          return { id: inviteId, inviteExpiresAt: resInv.rows[0].invite_expires_at };
        });
      } catch (err) {
        if (err instanceof AccountingError) {
          return res.status(err.statusCode).json({ error: err.message, code: err.code });
        }
        throw err;
      }

      const originHint = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const emailSent = await sendStaffInviteEmail({
        inviteId: invite.id,
        email,
        displayName,
        companyName: auth.companyName,
        role,
        rawToken,
        originHint,
      }).catch(() => false);

      return res.status(201).json({
        invitation: {
          id: invite.id,
          companyId: auth.companyId,
          email,
          username,
          displayName,
          role,
          expiresOn,
          inviteExpiresAt: invite.inviteExpiresAt,
          emailSent,
          // Returned once to the Administrator so they can share the one-time invite link/token cleanly
          oneTimeInviteToken: rawToken,
        },
      });
    }
  );

  // DELETE /api/invitations/:id — Administrator revokes a pending invitation
  router.delete(
    '/invitations/:id',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:invite'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const inviteId = Number(req.params.id);
      if (!Number.isInteger(inviteId) || inviteId <= 0) {
        return res.status(400).json({ error: 'Invalid invitation id' });
      }
      const revoked = await db.withSystemDb(async tx => {
        const r = await tx.query<{ id: number; email: string }>(
          `UPDATE user_invitations
              SET status = 'revoked'
            WHERE id = $1 AND company_id = $2 AND status = 'pending'
            RETURNING id, email`,
          [inviteId, auth.companyId]
        );
        if (r.rows.length === 0) return false;
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'INVITATION_REVOKED',
          tableName: 'user_invitations',
          recordId: inviteId,
          newValues: { email: r.rows[0].email },
        });
        return true;
      });
      if (!revoked) {
        return res.status(404).json({ error: 'Pending invitation not found' });
      }
      return res.json({ ok: true });
    }
  );

  // POST /api/invitations/:id/resend — rotates token, extends expiry by 72h, and emails invitee if SMTP is configured
  router.post(
    '/invitations/:id/resend',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:invite'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const inviteId = Number(req.params.id);
      if (!Number.isInteger(inviteId) || inviteId <= 0) {
        return res.status(400).json({ error: 'Invalid invitation id' });
      }
      const rawToken = generateOpaqueToken(24);
      const tokenHash = sha256Hex(rawToken);
      const updated = await db.withSystemDb(async tx => {
        const r = await tx.query<{
          id: number;
          email: string;
          display_name: string;
          role: CompanyRole;
          invite_expires_at: string;
        }>(
          `UPDATE user_invitations
              SET token_hash = $1,
                  invite_expires_at = NOW() + INTERVAL '72 hours',
                  status = 'pending'
            WHERE id = $2 AND company_id = $3 AND status IN ('pending', 'expired')
            RETURNING id, email, display_name, role, invite_expires_at::text`,
          [tokenHash, inviteId, auth.companyId]
        );
        if (r.rows.length === 0) return null;
        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'INVITATION_RESENT',
          tableName: 'user_invitations',
          recordId: inviteId,
          newValues: { email: r.rows[0].email },
        });
        return r.rows[0];
      });
      if (!updated) {
        return res.status(404).json({ error: 'Invitation cannot be resent' });
      }
      const originHint = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      const emailSent = await sendStaffInviteEmail({
        inviteId: Number(updated.id),
        email: updated.email,
        displayName: updated.display_name,
        companyName: auth.companyName,
        role: updated.role,
        rawToken,
        originHint,
      }).catch(() => false);
      return res.json({
        ok: true,
        invitation: {
          id: Number(updated.id),
          email: updated.email,
          inviteExpiresAt: updated.invite_expires_at,
          emailSent,
          oneTimeInviteToken: rawToken,
        },
      });
    }
  );

  // POST /api/invitations/accept — Invitee redeems one-time token and sets their own password
  router.post('/invitations/accept', async (req: Request, res: Response) => {
    const token = String(req.body?.token || '').trim();
    const password = String(req.body?.password || '');
    if (!token || password.length < 8) {
      return res.status(400).json({ error: 'Valid invitation token and password (min 8 chars) are required' });
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ error: `Password must be at most ${MAX_PASSWORD_LENGTH} characters` });
    }

    const tokenHash = sha256Hex(token);
    const passHash = hashPassword(password);

    const outcome = await db.withSystemDb(async tx => {
      const invRes = await tx.query<{
        id: number;
        company_id: number;
        email: string;
        username: string;
        display_name: string;
        role: CompanyRole;
        expires_on: string | null;
        invite_expires_at: string;
        status: string;
        invited_by: number;
      }>(
        `SELECT id, company_id, email, username, display_name, role,
                expires_on::text, invite_expires_at::text, status, invited_by
           FROM user_invitations
          WHERE token_hash = $1
          LIMIT 1
          FOR UPDATE`,
        [tokenHash]
      );
      if (invRes.rows.length === 0) {
        return { ok: false as const, status: 400, error: 'Invalid invitation token' };
      }
      const inv = invRes.rows[0];
      if (inv.status !== 'pending' || new Date(inv.invite_expires_at).getTime() <= Date.now()) {
        return { ok: false as const, status: 400, error: 'Invitation has already been used, revoked, or expired' };
      }

      // Lock company & subscription rows and verify active seat capacity atomically
      // so concurrent invitation acceptances can never exceed purchased seats.
      try {
        await assertCanAllocateSeat(tx, Number(inv.company_id));
      } catch (err) {
        if (err instanceof AccountingError) {
          return { ok: false as const, status: err.statusCode, error: err.message, code: err.code };
        }
        throw err;
      }

      // Security guard: NEVER overwrite the global password of an existing user
      // via an invitation token issued by another company administrator.
      let userId: number;
      let existingUid: string | null = null;
      let assignedUsername = inv.username;
      const uLookup = await tx.query<{ id: number; supabase_uid: string | null }>(
        `SELECT id, supabase_uid::text FROM users WHERE LOWER(email) = LOWER($1) LIMIT 1`,
        [inv.email]
      );
      if (uLookup.rows.length > 0) {
        return {
          ok: false as const,
          status: 409,
          error: 'An account with this email already exists. Invitation acceptance cannot reset an existing password.',
        };
      } else {
        // Deduplicate username if collision exists across companies
        let candidateUsername = inv.username;
        const dupName = await tx.query<{ id: number }>(
          `SELECT id FROM users WHERE LOWER(username) = LOWER($1)`,
          [candidateUsername]
        );
        if (dupName.rows.length > 0) {
          candidateUsername = `${inv.username}_${inv.company_id}`;
        }
        assignedUsername = candidateUsername;
        const uIns = await tx.query<{ id: number }>(
          `INSERT INTO users (username, email, display_name, password_hash, is_active, email_verified, email_verified_at, last_password_change_at)
           VALUES ($1, $2, $3, $4, TRUE, TRUE, NOW(), NOW()) RETURNING id`,
          [candidateUsername, inv.email, inv.display_name, passHash]
        );
        userId = Number(uIns.rows[0].id);
      }

      await tx.query(
        `INSERT INTO company_memberships (company_id, user_id, role, is_default, is_active, expires_on, invited_by)
         VALUES ($1, $2, $3, FALSE, TRUE, $4::date, $5)
         ON CONFLICT (company_id, user_id) DO UPDATE
           SET role = EXCLUDED.role,
               is_active = TRUE,
               revoked_at = NULL,
               revoked_by = NULL,
               expires_on = EXCLUDED.expires_on,
               membership_version = company_memberships.membership_version + 1`,
        [inv.company_id, userId, inv.role, inv.expires_on, inv.invited_by]
      );

      await tx.query(
        `UPDATE user_invitations
            SET status = 'accepted', accepted_by_user_id = $1, accepted_at = NOW()
          WHERE id = $2`,
        [userId, inv.id]
      );

      await writeAuditLog(tx, {
        companyId: Number(inv.company_id),
        actorUserId: userId,
        actorUsername: assignedUsername,
        action: 'INVITATION_ACCEPTED',
        tableName: 'company_memberships',
        recordId: userId,
        newValues: { role: inv.role, invitationId: Number(inv.id), username: assignedUsername },
      });

      return { ok: true as const, inv, userId, existingUid, assignedUsername };
    });

    if (!outcome.ok) {
      return res.status(outcome.status).json({
        error: outcome.error,
        ...('code' in outcome && outcome.code ? { code: outcome.code } : {}),
      });
    }

    const sbSync = await syncUserToSupabaseAdmin(db.config, {
      email: outcome.inv.email,
      password,
      displayName: outcome.inv.display_name,
      existingSupabaseUid: outcome.existingUid,
    });
    if (sbSync.supabaseUid && sbSync.supabaseUid !== outcome.existingUid) {
      await db.withSystemDb(tx =>
        tx.query(`UPDATE users SET supabase_uid = $1::uuid WHERE id = $2`, [sbSync.supabaseUid, outcome.userId])
      );
    }

    return res.json({
      ok: true,
      companyId: Number(outcome.inv.company_id),
      role: outcome.inv.role,
      username: outcome.assignedUsername,
      message: `Invitation accepted. You can now sign in with ${outcome.assignedUsername} or ${outcome.inv.email}.`,
    });
  });

  // PATCH /api/users/:userId/membership — change role, expiry, active status; protects last active Admin
  router.patch(
    '/users/:userId/membership',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const targetUserId = Number(req.params.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Invalid userId' });
      }

      const nextRole = req.body?.role;
      if (nextRole !== undefined && !isValidCompanyRole(nextRole)) {
        return res.status(400).json({ error: 'Invalid company role' });
      }
      const nextIsActive = req.body?.isActive !== undefined ? Boolean(req.body.isActive) : undefined;
      const nextExpiresOn =
        req.body?.expiresOn === null
          ? null
          : req.body?.expiresOn !== undefined
          ? String(req.body.expiresOn).slice(0, 10)
          : undefined;

      const result = await db.withSystemDb(async tx => {
        const curRes = await tx.query<{
          id: number;
          role: CompanyRole;
          is_active: boolean;
          expires_on: string | null;
        }>(
          `SELECT id, role, is_active, expires_on::text
             FROM company_memberships
            WHERE company_id = $1 AND user_id = $2
            LIMIT 1`,
          [auth.companyId, targetUserId]
        );
        if (curRes.rows.length === 0) {
          return { ok: false as const, status: 404, error: 'Company membership not found' };
        }
        const cur = curRes.rows[0];
        const effectiveRole = (nextRole ?? cur.role) as CompanyRole;
        const effectiveActive = nextIsActive ?? cur.is_active;

        // Reactivating an inactive membership increases active seats and must obey limits transactionally.
        if (!cur.is_active && effectiveActive) {
          try {
            await assertCanAllocateSeat(tx, auth.companyId);
          } catch (err) {
            if (err instanceof AccountingError) {
              return { ok: false as const, status: err.statusCode, error: err.message, code: err.code };
            }
            throw err;
          }
        }

        // Enforce last-active-administrator invariant (SlowBooks #admin-guard)
        if (cur.role === 'Administrator' && cur.is_active && (effectiveRole !== 'Administrator' || !effectiveActive)) {
          const adminCnt = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
               FROM company_memberships
              WHERE company_id = $1 AND role = 'Administrator' AND is_active = TRUE AND revoked_at IS NULL`,
            [auth.companyId]
          );
          if (Number(adminCnt.rows[0].cnt) <= 1) {
            return {
              ok: false as const,
              status: 409,
              error: 'Cannot demote or deactivate the last active Administrator of this company',
            };
          }
        }

        const updateParams =
          nextExpiresOn === undefined
            ? [effectiveRole, effectiveActive, auth.userId, cur.id]
            : [effectiveRole, effectiveActive, auth.userId, cur.id, nextExpiresOn];
        const updated = await tx.query<{
          id: number;
          role: CompanyRole;
          is_active: boolean;
          expires_on: string | null;
          membership_version: number;
        }>(
          `UPDATE company_memberships
              SET role = $1,
                  is_active = $2::BOOLEAN,
                  expires_on = ${nextExpiresOn === undefined ? 'expires_on' : '$5::date'},
                  revoked_at = CASE WHEN $2::BOOLEAN = FALSE THEN COALESCE(revoked_at, NOW()) ELSE NULL END,
                  revoked_by = CASE WHEN $2::BOOLEAN = FALSE THEN $3::BIGINT ELSE NULL END,
                  membership_version = membership_version + 1
            WHERE id = $4
            RETURNING id, role, is_active, expires_on::text, membership_version`,
          updateParams
        );

        // Immediately revoke any active sessions for this user on this company so changes apply on next request
        await tx.query(
          `UPDATE auth_sessions
              SET revoked_at = NOW(), revoke_reason = 'membership_updated'
            WHERE user_id = $1 AND active_company_id = $2 AND revoked_at IS NULL`,
          [targetUserId, auth.companyId]
        );

        // Immediately revoke delegated billing authority if membership is deactivated.
        if (!effectiveActive) {
          await tx.query(
            `UPDATE company_billing_admins
                SET is_active = FALSE,
                    revoked_at = COALESCE(revoked_at, NOW()),
                    revoked_by = COALESCE(revoked_by, $3)
              WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE`,
            [auth.companyId, targetUserId, auth.userId]
          );
        }

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'MEMBERSHIP_UPDATED',
          tableName: 'company_memberships',
          recordId: Number(cur.id),
          oldValues: { role: cur.role, isActive: cur.is_active, expiresOn: cur.expires_on },
          newValues: { role: effectiveRole, isActive: effectiveActive },
        });
        if (effectiveRole !== cur.role) {
          await writeAuditLog(tx, {
            companyId: auth.companyId,
            actorUserId: auth.userId,
            actorUsername: auth.username,
            action: 'USER_ROLE_CHANGED',
            tableName: 'company_memberships',
            recordId: Number(cur.id),
            oldValues: { role: cur.role, targetUserId },
            newValues: { role: effectiveRole, targetUserId },
          });
        }

        return { ok: true as const, membership: updated.rows[0] };
      });

      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ membership: result.membership });
    }
  );

  // DELETE /api/users/:userId/membership — immediate revocation + session invalidation
  router.delete(
    '/users/:userId/membership',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const targetUserId = Number(req.params.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Invalid userId' });
      }

      const result = await db.withSystemDb(async tx => {
        const curRes = await tx.query<{ id: number; role: CompanyRole; is_active: boolean }>(
          `SELECT id, role, is_active FROM company_memberships WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
          [auth.companyId, targetUserId]
        );
        if (curRes.rows.length === 0) {
          return { ok: false as const, status: 404, error: 'Membership not found' };
        }
        const cur = curRes.rows[0];
        if (cur.role === 'Administrator' && cur.is_active) {
          const adminCnt = await tx.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt
               FROM company_memberships
              WHERE company_id = $1 AND role = 'Administrator' AND is_active = TRUE AND revoked_at IS NULL`,
            [auth.companyId]
          );
          if (Number(adminCnt.rows[0].cnt) <= 1) {
            return {
              ok: false as const,
              status: 409,
              error: 'Cannot revoke the last active Administrator of this company',
            };
          }
        }

        await tx.query(
          `UPDATE company_memberships
              SET is_active = FALSE,
                  revoked_at = NOW(),
                  revoked_by = $1,
                  membership_version = membership_version + 1
            WHERE id = $2`,
          [auth.userId, cur.id]
        );

        await tx.query(
          `UPDATE auth_sessions
              SET revoked_at = NOW(), revoke_reason = 'membership_revoked'
            WHERE user_id = $1 AND active_company_id = $2 AND revoked_at IS NULL`,
          [targetUserId, auth.companyId]
        );

        // Immediately revoke delegated billing authority when membership is revoked.
        await tx.query(
          `UPDATE company_billing_admins
              SET is_active = FALSE,
                  revoked_at = COALESCE(revoked_at, NOW()),
                  revoked_by = COALESCE(revoked_by, $3)
            WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE`,
          [auth.companyId, targetUserId, auth.userId]
        );

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'MEMBERSHIP_REVOKED',
          tableName: 'company_memberships',
          recordId: Number(cur.id),
          newValues: { targetUserId },
        });

        return { ok: true as const };
      });

      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ ok: true });
    }
  );

  // POST /api/users/:userId/deactivate-global — Administrator global account deactivation (revokes all sessions)
  router.post(
    '/users/:userId/deactivate',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('users:manage'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const targetUserId = Number(req.params.userId);
      if (!Number.isInteger(targetUserId) || targetUserId <= 0) {
        return res.status(400).json({ error: 'Invalid userId' });
      }
      if (targetUserId === auth.userId) {
        return res.status(409).json({ error: 'Administrators cannot deactivate their own active account' });
      }

      const result = await db.withSystemDb(async tx => {
        const memCheck = await tx.query<{ id: number; role: CompanyRole }>(
          `SELECT id, role FROM company_memberships WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
          [auth.companyId, targetUserId]
        );
        if (memCheck.rows.length === 0) {
          return { ok: false as const, status: 404, error: 'User does not belong to the active company' };
        }

        // Prevent cross-company blast radius: never globally deactivate an account that still belongs to another active company.
        const otherCompanies = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
             FROM company_memberships
            WHERE user_id = $1 AND company_id <> $2 AND is_active = TRUE AND revoked_at IS NULL`,
          [targetUserId, auth.companyId]
        );
        if (Number(otherCompanies.rows[0]?.cnt ?? 0) > 0) {
          return {
            ok: false as const,
            status: 409,
            error: 'This user also belongs to another active company. Deactivate their company membership instead of disabling their global account.',
          };
        }

        await tx.query(
          `UPDATE users SET is_active = FALSE, session_version = session_version + 1 WHERE id = $1`,
          [targetUserId]
        );
        await tx.query(
          `UPDATE auth_sessions SET revoked_at = NOW(), revoke_reason = 'user_deactivated'
            WHERE user_id = $1 AND revoked_at IS NULL`,
          [targetUserId]
        );
        await tx.query(
          `UPDATE company_billing_admins
              SET is_active = FALSE,
                  revoked_at = COALESCE(revoked_at, NOW()),
                  revoked_by = COALESCE(revoked_by, $3)
            WHERE company_id = $1 AND user_id = $2 AND is_active = TRUE`,
          [auth.companyId, targetUserId, auth.userId]
        );

        await writeAuditLog(tx, {
          companyId: auth.companyId,
          actorUserId: auth.userId,
          actorUsername: auth.username,
          action: 'USER_DEACTIVATED',
          tableName: 'users',
          recordId: targetUserId,
        });

        return { ok: true as const };
      });

      if (!result.ok) return res.status(result.status).json({ error: result.error });
      return res.json({ ok: true });
    }
  );

  // GET /api/audit/logs — Administrator & Accountant only, strictly RLS-isolated to active company
  router.get(
    '/audit/logs',
    requireAuth, csrfProtection,
    rejectCrossCompanyParams,
    requirePermission('audit:read'),
    async (req: Request, res: Response) => {
      const auth = req.auth!;
      const limit = Math.min(200, Math.max(1, Number(req.query?.limit || 50)));
      const offset = Math.max(0, Number(req.query?.offset || 0));
      const actionFilter = String(req.query?.action || '').trim().toUpperCase();
      const searchQ = String(req.query?.q || '').trim().toLowerCase();

      const data = await db.withCompanyDb(auth.companyId, async tx => {
        const where: string[] = [];
        const params: unknown[] = [];
        if (actionFilter) {
          params.push(`%${actionFilter}%`);
          where.push(`UPPER(action) LIKE $${params.length}`);
        }
        if (searchQ) {
          params.push(`%${searchQ}%`);
          const pIdx = params.length;
          where.push(
            `(LOWER(COALESCE(actor_username, '')) LIKE $${pIdx} OR LOWER(action) LIKE $${pIdx} OR LOWER(table_name) LIKE $${pIdx} OR LOWER(COALESCE(new_values::text, '')) LIKE $${pIdx})`
          );
        }
        const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
        const countRes = await tx.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM audit_log ${whereSql}`,
          params
        );
        const queryParams = [...params, limit, offset];
        const r = await tx.query<{
          id: number;
          occurred_at: string;
          actor_user_id: number | null;
          actor_username: string | null;
          action: string;
          table_name: string;
          record_id: number;
          new_values: Record<string, unknown> | null;
          sha256_hash: string;
          source: string;
        }>(
          `SELECT id, occurred_at::text, actor_user_id, actor_username, action,
                  table_name, record_id, new_values, sha256_hash, source
             FROM audit_log
             ${whereSql}
            ORDER BY id DESC
            LIMIT $${queryParams.length - 1} OFFSET $${queryParams.length}`,
          queryParams
        );
        return { total: Number(countRes.rows[0]?.cnt ?? 0), rows: r.rows };
      });

      return res.json({
        companyId: auth.companyId,
        total: data.total,
        limit,
        offset,
        logs: data.rows.map(r => ({
          id: Number(r.id),
          occurredAt: r.occurred_at,
          actorUserId: r.actor_user_id ? Number(r.actor_user_id) : null,
          actorUsername: r.actor_username,
          action: r.action,
          tableName: r.table_name,
          recordId: Number(r.record_id),
          newValues: r.new_values,
          sha256Hash: r.sha256_hash,
          source: r.source,
        })),
      });
    }
  );

  return router;
}
