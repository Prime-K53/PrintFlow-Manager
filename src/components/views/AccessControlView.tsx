import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ServerCompanyRole, useAuth } from '../../context/AuthContext';
import { requestJsonRaw } from '../../services/http';
import { useResponsiveHeader } from '../../hooks/useResponsiveHeader';
import {
  Button,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
  PageHeader,
  PageShell,
  Tabs,
} from '../common/ui';
import { Avatar, AvatarStack } from '../../design-system';
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  MoreHorizontal,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserMinus,
  UserPlus,
  AlertTriangle,
} from 'lucide-react';

interface MemberRow {
  membershipId: number;
  userId: number;
  username: string;
  email: string;
  displayName: string;
  userActive: boolean;
  role: ServerCompanyRole;
  membershipActive: boolean;
  expiresOn: string | null;
  revokedAt: string | null;
  membershipVersion: number;
  lastLoginAt: string | null;
}

interface InvitationRow {
  id: number;
  email: string;
  username: string;
  displayName: string;
  role: ServerCompanyRole;
  status: string;
  expiresOn: string | null;
  inviteExpiresAt: string;
}

interface MatrixRow {
  permission: string;
  roles: Record<ServerCompanyRole, boolean>;
}

interface AuditLogEntry {
  id: number;
  occurredAt: string;
  actorUsername: string | null;
  action: string;
  tableName: string;
  recordId: number;
  sha256Hash: string;
}

type SectionTab = 'members' | 'matrix' | 'audit';

type ConfirmMemberAction =
  | { kind: 'revoke'; member: MemberRow }
  | { kind: 'restore'; member: MemberRow }
  | { kind: 'deactivate'; member: MemberRow }
  | { kind: 'role'; member: MemberRow; nextRole: ServerCompanyRole };

const ROLE_OPTIONS: ServerCompanyRole[] = [
  'Administrator',
  'Bookkeeper',
  'Accountant',
  'ProductionManager',
  'Read-Only',
];

const formatRoleLabel = (role?: string | null): string => {
  if (!role) return '';
  if (role === 'ProductionManager') return 'Production Manager';
  return role.replace(/([a-z])([A-Z])/g, '$1 $2');
};

export const AccessControlView: React.FC = () => {
  const {
    user,
    activeCompany,
    hasPermission,
    refreshStatus,
  } = useAuth();

  const [tab, setTab] = useState<SectionTab>('members');
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [matrixRows, setMatrixRows] = useState<MatrixRow[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const { isPhone } = useResponsiveHeader();

  // Row menu, user detail panel, and confirmation state
  const [openMenuUserId, setOpenMenuUserId] = useState<number | null>(null);
  const [selectedMember, setSelectedMember] = useState<MemberRow | null>(null);
  const [draftRole, setDraftRole] = useState<ServerCompanyRole>('Bookkeeper');
  const [confirmAction, setConfirmAction] = useState<ConfirmMemberAction | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  // Invite form state
  const [invEmail, setInvEmail] = useState('');
  const [invUsername, setInvUsername] = useState('');
  const [invDisplayName, setInvDisplayName] = useState('');
  const [invRole, setInvRole] = useState<ServerCompanyRole>('Bookkeeper');
  const [invExpiresOn, setInvExpiresOn] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteActionId, setInviteActionId] = useState<number | null>(null);
  const [showAllInvitations, setShowAllInvitations] = useState(false);
  const [issuedToken, setIssuedToken] = useState<string | null>(null);
  const [issuedUrl, setIssuedUrl] = useState<string | null>(null);
  const [copiedInvite, setCopiedInvite] = useState(false);

  // Audit log pagination & filter state
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditQuery, setAuditQuery] = useState('');
  const [auditLoadingMore, setAuditLoadingMore] = useState(false);

  const canManageUsers = hasPermission('users:list');
  const canReadAudit = hasPermission('audit:read');

  useEffect(() => {
    if (openMenuUserId === null) return;
    const onDocClick = (event: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(event.target as Node)) {
        setOpenMenuUserId(null);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [openMenuUserId]);

  const buildInviteUrl = (token: string) =>
    `${window.location.origin}/?invite=${encodeURIComponent(token)}`;

  const fetchAuditLogs = useCallback(
    async (opts: { offset?: number; append?: boolean; q?: string } = {}) => {
      if (!canReadAudit) {
        setAuditLogs([]);
        setAuditTotal(0);
        return true;
      }
      const offset = opts.offset ?? 0;
      const q = (opts.q ?? auditQuery).trim();
      const qs = new URLSearchParams({ limit: '50', offset: String(offset) });
      if (q) qs.set('q', q);
      const aRes = await requestJsonRaw<any>(`/api/audit/logs?${qs.toString()}`);
      if (!aRes.ok) return false;
      const rows: AuditLogEntry[] = aRes.data?.logs || [];
      setAuditLogs(prev => (opts.append ? [...prev, ...rows] : rows));
      setAuditTotal(Number(aRes.data?.total ?? rows.length));
      return true;
    },
    [canReadAudit, auditQuery]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    const failures: string[] = [];
    try {
      const mRes = await requestJsonRaw<any>('/api/permissions/matrix');
      if (mRes.ok) {
        setMatrixRows(mRes.data?.matrix || []);
      } else {
        failures.push(mRes.data?.error || 'permission matrix');
      }

      if (canManageUsers) {
        const uRes = await requestJsonRaw<any>('/api/users');
        if (uRes.ok) {
          setMembers(uRes.data?.members || []);
          setInvitations(uRes.data?.invitations || []);
        } else {
          failures.push(uRes.data?.error || 'members & invitations');
        }
      } else {
        setMembers([]);
        setInvitations([]);
      }

      if (canReadAudit) {
        const okAudit = await fetchAuditLogs({ offset: 0, append: false });
        if (!okAudit) failures.push('audit log');
      } else {
        setAuditLogs([]);
        setAuditTotal(0);
      }

      if (failures.length > 0) {
        setStatusMsg({
          type: 'err',
          text: `Could not load ${failures.join(', ')}. Click Refresh to try again.`,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [canManageUsers, canReadAudit, fetchAuditLogs]);

  useEffect(() => {
    loadData();
  }, [loadData, activeCompany?.id]);

  const openMemberDetails = (member: MemberRow) => {
    setOpenMenuUserId(null);
    setSelectedMember(member);
    setDraftRole(member.role);
  };

  const handleCopyInvite = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedInvite(true);
      window.setTimeout(() => setCopiedInvite(false), 2000);
      setStatusMsg({ type: 'ok', text: 'Invite link copied to clipboard.' });
    } catch {
      setStatusMsg({ type: 'err', text: 'Could not copy automatically. Select the link and copy manually.' });
    }
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (inviteBusy) return;
    setInviteBusy(true);
    setStatusMsg(null);
    setIssuedToken(null);
    setIssuedUrl(null);
    try {
      const { ok, data } = await requestJsonRaw<any>('/api/invitations', {
        method: 'POST',
        body: JSON.stringify({
          email: invEmail,
          username: invUsername || invEmail.split('@')[0],
          displayName: invDisplayName || invUsername || invEmail.split('@')[0],
          role: invRole,
          expiresOn: invExpiresOn || null,
        }),
      });
      if (!ok) {
        setStatusMsg({ type: 'err', text: data?.error || 'Failed to create invite link' });
        return;
      }
      const token = data?.invitation?.oneTimeInviteToken || null;
      setIssuedToken(token);
      setIssuedUrl(token ? buildInviteUrl(token) : null);
      const emailSent = Boolean(data?.invitation?.emailSent);
      setStatusMsg({
        type: 'ok',
        text: emailSent
          ? `Invitation emailed to ${invEmail} (${invRole}). You can also copy the one-time link below.`
          : `One-time invite link created for ${invEmail} (${invRole}). Copy and share it with them.`,
      });
      setInvEmail('');
      setInvUsername('');
      setInvDisplayName('');
      setInvExpiresOn('');
      await loadData();
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRevokeInvitation = async (inv: InvitationRow) => {
    setInviteActionId(inv.id);
    setStatusMsg(null);
    try {
      const { ok, data } = await requestJsonRaw<any>(`/api/invitations/${inv.id}`, { method: 'DELETE' });
      if (!ok) {
        setStatusMsg({ type: 'err', text: data?.error || 'Failed to revoke invitation' });
        return;
      }
      setStatusMsg({ type: 'ok', text: `Revoked invitation for ${inv.email}.` });
      await loadData();
    } finally {
      setInviteActionId(null);
    }
  };

  const handleResendInvitation = async (inv: InvitationRow) => {
    setInviteActionId(inv.id);
    setStatusMsg(null);
    try {
      const { ok, data } = await requestJsonRaw<any>(`/api/invitations/${inv.id}/resend`, { method: 'POST' });
      if (!ok) {
        setStatusMsg({ type: 'err', text: data?.error || 'Failed to resend invitation' });
        return;
      }
      const token = data?.invitation?.oneTimeInviteToken || null;
      setIssuedToken(token);
      setIssuedUrl(token ? buildInviteUrl(token) : null);
      const emailSent = Boolean(data?.invitation?.emailSent);
      setStatusMsg({
        type: 'ok',
        text: emailSent
          ? `Renewed and emailed invitation to ${inv.email}.`
          : `Renewed invite link for ${inv.email} (valid 72 hours). Copy it below.`,
      });
      await loadData();
    } finally {
      setInviteActionId(null);
    }
  };

  const handleLoadMoreAudit = async () => {
    setAuditLoadingMore(true);
    try {
      await fetchAuditLogs({ offset: auditLogs.length, append: true });
    } finally {
      setAuditLoadingMore(false);
    }
  };

  const handleExportAuditCsv = () => {
    const header = ['Timestamp', 'Actor', 'Action', 'Table', 'RecordId', 'Digest'];
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = auditLogs.map(log =>
      [log.occurredAt, log.actorUsername || 'system', log.action, log.tableName, log.recordId, log.sha256Hash]
        .map(esc)
        .join(',')
    );
    const csv = [header.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleRoleChange = async (targetUserId: number, role: ServerCompanyRole) => {
    setStatusMsg(null);
    const { ok, data } = await requestJsonRaw<any>(`/api/users/${targetUserId}/membership`, {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    });
    if (!ok) {
      setStatusMsg({ type: 'err', text: data?.error || 'Role update failed' });
      return;
    }
    setStatusMsg({ type: 'ok', text: `Updated role to ${role}. Active sessions were refreshed.` });
    setSelectedMember(null);
    await refreshStatus();
    await loadData();
  };

  const handleRevokeMembership = async (targetUserId: number, username: string) => {
    setStatusMsg(null);
    const { ok, data } = await requestJsonRaw<any>(`/api/users/${targetUserId}/membership`, {
      method: 'DELETE',
    });
    if (!ok) {
      setStatusMsg({ type: 'err', text: data?.error || 'Unable to revoke access' });
      return;
    }
    setStatusMsg({ type: 'ok', text: `Removed access to ${activeCompany?.name} for ${username}.` });
    setSelectedMember(null);
    await loadData();
  };

  const handleDeactivateUser = async (targetUserId: number, username: string) => {
    setStatusMsg(null);
    const { ok, data } = await requestJsonRaw<any>(`/api/users/${targetUserId}/deactivate`, {
      method: 'POST',
    });
    if (!ok) {
      setStatusMsg({ type: 'err', text: data?.error || 'Unable to deactivate account' });
      return;
    }
    setStatusMsg({ type: 'ok', text: `Deactivated account for ${username} and signed them out everywhere.` });
    setSelectedMember(null);
    await loadData();
  };

  const handleReactivateMembership = async (targetUserId: number, username: string) => {
    setStatusMsg(null);
    const { ok, data } = await requestJsonRaw<any>(`/api/users/${targetUserId}/membership`, {
      method: 'PATCH',
      body: JSON.stringify({ isActive: true }),
    });
    if (!ok) {
      setStatusMsg({ type: 'err', text: data?.error || 'Unable to restore access' });
      return;
    }
    setStatusMsg({ type: 'ok', text: `Restored access for ${username}.` });
    setSelectedMember(null);
    await loadData();
  };

  const handleExecuteConfirm = async () => {
    if (!confirmAction) return;
    setActionBusy(true);
    try {
      const { member } = confirmAction;
      if (confirmAction.kind === 'revoke') {
        await handleRevokeMembership(member.userId, member.username);
      } else if (confirmAction.kind === 'restore') {
        await handleReactivateMembership(member.userId, member.username);
      } else if (confirmAction.kind === 'deactivate') {
        await handleDeactivateUser(member.userId, member.username);
      } else if (confirmAction.kind === 'role') {
        await handleRoleChange(member.userId, confirmAction.nextRole);
      }
      setConfirmAction(null);
    } finally {
      setActionBusy(false);
    }
  };

  const confirmCopy = (() => {
    if (!confirmAction) return null;
    const name = confirmAction.member.displayName || confirmAction.member.username;
    switch (confirmAction.kind) {
      case 'revoke':
        return {
          title: `Revoke access for ${name}?`,
          description: `This removes ${name}'s access to ${activeCompany?.name || 'this company'}. They will no longer be able to view or edit records here until you restore their access.`,
          confirmLabel: 'Revoke access',
          variant: 'danger' as const,
        };
      case 'restore':
        return {
          title: `Restore access for ${name}?`,
          description: `This gives ${name} access to ${activeCompany?.name || 'this company'} again with the role ${formatRoleLabel(confirmAction.member.role)}.`,
          confirmLabel: 'Restore access',
          variant: 'primary' as const,
        };
      case 'deactivate':
        return {
          title: `Deactivate ${name}'s account?`,
          description: `This signs ${name} out everywhere and blocks sign-in across all companies. Use this only if they should no longer access the system.`,
          confirmLabel: 'Deactivate account',
          variant: 'danger' as const,
        };
      case 'role':
        return {
          title: `Change ${name}'s role to ${formatRoleLabel(confirmAction.nextRole)}?`,
          description: `Permissions will update immediately from ${formatRoleLabel(confirmAction.member.role)} to ${formatRoleLabel(confirmAction.nextRole)}. Their active sessions will refresh.`,
          confirmLabel: 'Confirm & save role',
          variant: 'primary' as const,
        };
    }
  })();

  return (
    <PageShell>
      <PageHeader
        title="Users & Permissions"
        subtitle={`Active company ${activeCompany?.name} · Signed in as ${user?.username} (${formatRoleLabel(activeCompany?.role)})`}
        icon={<ShieldCheck className="h-5 w-5" />}
        actions={
          <Button
            variant="secondary"
            size="sm"
            onClick={loadData}
            title="Refresh users and permissions"
            aria-label="Refresh users and permissions"
            icon={<RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />}
          >
            Refresh
          </Button>
        }
      />

      <Tabs
        ariaLabel="Users and permissions sections"
        tabs={[
          { id: 'members', label: 'Members & Invites' },
          { id: 'matrix', label: 'Permission Matrix' },
          { id: 'audit', label: 'Security Audit Log' },
        ]}
        value={tab}
        onChange={id => setTab(id as SectionTab)}
      />

      {statusMsg && (
        <div
          role="status"
          className={`p-3 rounded border text-xs flex items-center gap-2 ${
            statusMsg.type === 'ok'
              ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/30 text-rose-700 dark:text-rose-300'
          }`}
        >
          {statusMsg.type === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* TAB 1: MEMBERS & INVITATIONS */}
      {tab === 'members' && (
        <div className="space-y-6">
          {!canManageUsers ? (
            <div className="p-6 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm text-slate-600 dark:text-slate-300">
              <div className="font-semibold text-slate-900 dark:text-white mb-1">
                Administrator Permission Required
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Your server-verified role ({formatRoleLabel(activeCompany?.role)}) does not include <span className="font-mono">users:list</span> or <span className="font-mono">users:manage</span>. Switch to an Administrator account to manage memberships and invitations.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              {/* Company Members Table */}
              <div
                ref={menuContainerRef}
                className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-visible"
              >
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                      Team Members
                    </h2>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      People with access to {activeCompany?.name}. Select a member to change their role.
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    {members.length > 0 && (
                      <AvatarStack
                        size={24}
                        max={4}
                        items={members.map(m => ({
                          id: m.membershipId,
                          name: m.displayName || m.username,
                          shape: 'circle',
                          status:
                            m.userActive && m.membershipActive && !m.revokedAt
                              ? 'online'
                              : 'offline',
                        }))}
                      />
                    )}
                    <span className="text-xs font-mono tabular-nums text-slate-500">
                      {members.length} members
                    </span>
                  </div>
                </div>
                {isPhone ? (
                  <div className="divide-y divide-[var(--border)]">
                    {members.map(m => {
                      const isSelf = m.userId === user?.id;
                      const isActiveMembership = m.membershipActive && !m.revokedAt;
                      const menuOpen = openMenuUserId === m.userId;
                      return (
                        <div
                          key={m.membershipId}
                          role="button"
                          tabIndex={0}
                          onClick={() => openMemberDetails(m)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              openMemberDetails(m);
                            }
                          }}
                          className="relative flex flex-col gap-2 p-4 text-left transition-colors active:bg-[var(--surface-inset)]"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2">
                              <Avatar
                                name={m.displayName || m.username}
                                size={32}
                                shape="circle"
                                status={m.userActive && isActiveMembership ? 'online' : 'offline'}
                              />
                              <div className="min-w-0">
                                <div className="truncate text-sm font-semibold text-slate-900 dark:text-white">
                                  {m.displayName} {isSelf && <span className="font-normal text-[var(--text-3)]">(you)</span>}
                                </div>
                                <div className="truncate text-xs text-[var(--text-3)]">
                                  {m.email || m.username}
                                </div>
                              </div>
                            </div>

                            <div
                              className="relative shrink-0"
                              onClick={e => e.stopPropagation()}
                              onKeyDown={e => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                aria-label={`Actions for ${m.displayName || m.username}`}
                                aria-haspopup="menu"
                                aria-expanded={menuOpen}
                                onClick={() => setOpenMenuUserId(menuOpen ? null : m.userId)}
                                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--text-2)] hover:bg-[var(--surface-inset)]"
                              >
                                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                              </button>
                              {menuOpen && (
                                <div
                                  role="menu"
                                  className="absolute right-0 top-10 z-30 w-48 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1 text-left text-xs shadow-lg"
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    onClick={() => openMemberDetails(m)}
                                    className="flex w-full items-center gap-2 px-3 py-2 text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                                  >
                                    <UserCheck className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                                    <span>View &amp; change role</span>
                                  </button>
                                  {isActiveMembership ? (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuUserId(null);
                                        setConfirmAction({ kind: 'revoke', member: m });
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-2 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/30"
                                    >
                                      <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Revoke access</span>
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuUserId(null);
                                        setConfirmAction({ kind: 'restore', member: m });
                                      }}
                                      className="flex w-full items-center gap-2 px-3 py-2 text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-950/30"
                                    >
                                      <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Restore access</span>
                                    </button>
                                  )}
                                  {!isSelf && m.userActive && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => {
                                        setOpenMenuUserId(null);
                                        setConfirmAction({ kind: 'deactivate', member: m });
                                      }}
                                      className="flex w-full items-center gap-2 border-t border-[var(--border)] px-3 py-2 text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-950/30"
                                    >
                                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                      <span>Deactivate account</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 pl-[46px] text-xs">
                            <span className="font-medium text-slate-700 dark:text-slate-200">
                              Role: <strong className="font-semibold text-slate-900 dark:text-white">{formatRoleLabel(m.role)}</strong>
                            </span>
                            <span
                              className={`font-semibold ${
                                !m.userActive
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : isActiveMembership
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-amber-700 dark:text-amber-400'
                              }`}
                            >
                              {!m.userActive
                                ? 'Account Deactivated'
                                : isActiveMembership
                                ? 'Active'
                                : 'Revoked'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>User</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th className="text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {members.map(m => {
                          const isSelf = m.userId === user?.id;
                          const isActiveMembership = m.membershipActive && !m.revokedAt;
                          const menuOpen = openMenuUserId === m.userId;
                          return (
                            <tr
                              key={m.membershipId}
                              className="cursor-pointer"
                              onClick={() => openMemberDetails(m)}
                            >
                              <td>
                                <div className="flex items-center gap-2">
                                  <Avatar
                                    name={m.displayName || m.username}
                                    size={32}
                                    shape="circle"
                                    status={
                                      m.userActive && isActiveMembership
                                        ? 'online'
                                        : 'offline'
                                    }
                                  />
                                  <div className="min-w-0">
                                    <div className="font-semibold text-slate-900 dark:text-white truncate">
                                      {m.displayName} {isSelf && <span className="text-slate-500 font-normal">(you)</span>}
                                    </div>
                                    <div className="text-xs text-slate-500 font-mono truncate">
                                      {m.username} · {m.email}
                                    </div>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <span className="text-xs font-medium text-slate-800 dark:text-slate-200">
                                  {formatRoleLabel(m.role)}
                                </span>
                              </td>
                              <td>
                                <span
                                  className={`text-xs font-semibold ${
                                    !m.userActive
                                      ? 'text-rose-600 dark:text-rose-400'
                                      : isActiveMembership
                                      ? 'text-emerald-700 dark:text-emerald-400'
                                      : 'text-amber-700 dark:text-amber-400'
                                  }`}
                                >
                                  {!m.userActive
                                    ? 'Account Deactivated'
                                    : isActiveMembership
                                    ? 'Active'
                                    : 'Revoked'}
                                </span>
                                {m.expiresOn && (
                                  <div className="text-xs text-slate-500 font-mono">Exp {m.expiresOn}</div>
                                )}
                              </td>
                              <td
                                className="text-right whitespace-nowrap relative"
                                onClick={e => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  aria-label={`Actions for ${m.displayName || m.username}`}
                                  aria-haspopup="menu"
                                  aria-expanded={menuOpen}
                                  onClick={() => setOpenMenuUserId(menuOpen ? null : m.userId)}
                                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                                >
                                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                                </button>
                                {menuOpen && (
                                  <div
                                    role="menu"
                                    className="absolute right-3 top-11 z-30 w-48 rounded-lg border border-slate-200 bg-white py-1 text-left text-xs shadow-lg dark:border-white/10 dark:bg-slate-900"
                                  >
                                    <button
                                      type="button"
                                      role="menuitem"
                                      onClick={() => openMemberDetails(m)}
                                      className="flex w-full items-center gap-2 px-3 py-2 text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-white/[0.06]"
                                    >
                                      <UserCheck className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                                      <span>View &amp; change role</span>
                                    </button>
                                    {isActiveMembership ? (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuUserId(null);
                                          setConfirmAction({ kind: 'revoke', member: m });
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-amber-700 hover:bg-amber-50 dark:text-amber-300 dark:hover:bg-amber-950/30"
                                      >
                                        <UserMinus className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>Revoke access</span>
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuUserId(null);
                                          setConfirmAction({ kind: 'restore', member: m });
                                        }}
                                        className="flex w-full items-center gap-2 px-3 py-2 text-brand-700 hover:bg-brand-50 dark:text-brand-300 dark:hover:bg-brand-950/30"
                                      >
                                        <UserCheck className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>Restore access</span>
                                      </button>
                                    )}
                                    {!isSelf && m.userActive && (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => {
                                          setOpenMenuUserId(null);
                                          setConfirmAction({ kind: 'deactivate', member: m });
                                        }}
                                        className="flex w-full items-center gap-2 border-t border-slate-100 px-3 py-2 text-rose-700 hover:bg-rose-50 dark:border-white/[0.06] dark:text-rose-300 dark:hover:bg-rose-950/30"
                                      >
                                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                                        <span>Deactivate account</span>
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Pending / Recent Invitations */}
                <div className="border-t border-slate-200 dark:border-slate-800 px-4 py-3 bg-slate-50/70 dark:bg-slate-800/30">
                  <div className="flex items-center justify-between mb-2">
                    <div className="text-xs font-bold text-slate-800 dark:text-slate-200">
                      Recent Invitations ({invitations.length})
                    </div>
                    {invitations.length > 6 && (
                      <button
                        type="button"
                        onClick={() => setShowAllInvitations(v => !v)}
                        className="text-xs font-medium text-brand-700 dark:text-brand-400 hover:underline"
                      >
                        {showAllInvitations ? 'Show fewer' : `Show all (${invitations.length})`}
                      </button>
                    )}
                  </div>
                  {invitations.length === 0 ? (
                    <div className="text-xs text-slate-500">No invitations sent yet for this company.</div>
                  ) : (
                    <div className="space-y-2 text-xs">
                      {(showAllInvitations ? invitations : invitations.slice(0, 6)).map(inv => (
                        <div
                          key={inv.id}
                          className="flex flex-wrap items-center justify-between gap-2 text-slate-700 dark:text-slate-300"
                        >
                          <div className="min-w-0">
                            <span>
                              <strong>{inv.email}</strong> · {formatRoleLabel(inv.role)}
                            </span>
                            {inv.inviteExpiresAt && (
                              <span className="ml-2 text-[11px] text-slate-500">
                                Exp {new Date(inv.inviteExpiresAt).toLocaleDateString()}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="font-mono text-[11px] text-slate-500">{inv.status}</span>
                            {(inv.status === 'pending' || inv.status === 'expired') && (
                              <button
                                type="button"
                                disabled={inviteActionId === inv.id}
                                onClick={() => void handleResendInvitation(inv)}
                                className="inline-flex items-center gap-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 py-0.5 text-[11px] font-medium hover:bg-slate-50 disabled:opacity-50"
                              >
                                <RefreshCw className="w-3 h-3" aria-hidden="true" />
                                Resend
                              </button>
                            )}
                            {inv.status === 'pending' && (
                              <button
                                type="button"
                                disabled={inviteActionId === inv.id}
                                onClick={() => void handleRevokeInvitation(inv)}
                                className="inline-flex items-center gap-1 rounded border border-rose-200 dark:border-rose-800 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-300 hover:bg-rose-50 disabled:opacity-50"
                              >
                                <Trash2 className="w-3 h-3" aria-hidden="true" />
                                Revoke
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Invite New User Panel */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-4 self-start">
                <div className="flex items-center gap-2">
                  <UserPlus className="w-4 h-4 text-brand-600 dark:text-brand-400" />
                  <h2 className="text-sm font-bold text-slate-900 dark:text-white">Invite Team Member</h2>
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Send a one-time invite link for {activeCompany?.name}. They will choose their own password when accepting.
                </p>

                <form onSubmit={handleInviteSubmit} className="space-y-3">
                  <div>
                    <label htmlFor="invite-email" className="block text-xs font-medium mb-1">Email</label>
                    <input
                      id="invite-email"
                      type="email"
                      required
                      value={invEmail}
                      onChange={e => setInvEmail(e.target.value)}
                      placeholder="staff@yourprintshop.mw"
                      className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label htmlFor="invite-username" className="block text-xs font-medium mb-1">Username</label>
                      <input
                        id="invite-username"
                        type="text"
                        required
                        value={invUsername}
                        onChange={e => setInvUsername(e.target.value)}
                        placeholder="clerk"
                        className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                    </div>
                    <div>
                      <label htmlFor="invite-role" className="block text-xs font-medium mb-1">Role</label>
                      <select
                        id="invite-role"
                        value={invRole}
                        onChange={e => setInvRole(e.target.value as ServerCompanyRole)}
                        className="w-full px-2 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {ROLE_OPTIONS.map(r => (
                          <option key={r} value={r}>
                            {formatRoleLabel(r)}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="invite-display-name" className="block text-xs font-medium mb-1">Display Name</label>
                    <input
                      id="invite-display-name"
                      type="text"
                      value={invDisplayName}
                      onChange={e => setInvDisplayName(e.target.value)}
                      placeholder="Full Name"
                      className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <div>
                    <label htmlFor="invite-expires-on" className="block text-xs font-medium mb-1">Access Expiration Date (optional)</label>
                    <input
                      id="invite-expires-on"
                      type="date"
                      value={invExpiresOn}
                      onChange={e => setInvExpiresOn(e.target.value)}
                      className="w-full px-3 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={inviteBusy}
                    className="btn btn-primary w-full justify-center disabled:opacity-60"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>{inviteBusy ? 'Creating invite…' : 'Send a one-time invite link'}</span>
                  </button>
                </form>

                {issuedToken && (
                  <div className="p-3 rounded border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/30 space-y-1.5 text-xs">
                    <div className="font-semibold text-emerald-800 dark:text-emerald-300">
                      One-time invite link (copy and share):
                    </div>
                    <div className="flex items-center gap-2">
                      <code className="flex-1 font-mono text-xs break-all bg-white dark:bg-slate-950 p-1.5 rounded border border-emerald-200 dark:border-emerald-900">
                        {issuedUrl || issuedToken}
                      </code>
                      <button
                        type="button"
                        onClick={() => void handleCopyInvite(issuedUrl || issuedToken)}
                        className="inline-flex items-center gap-1 px-2 py-1.5 rounded border border-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-900 text-emerald-900 dark:text-emerald-100"
                        title="Copy invite link"
                        aria-label="Copy invite link"
                      >
                        {copiedInvite ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* User Detail Panel (Role change with confirm & save) */}
          <ModalShell
            open={Boolean(selectedMember)}
            onClose={() => setSelectedMember(null)}
            size="md"
          >
            <ModalHeader
              title={selectedMember?.displayName || selectedMember?.username || 'Member details'}
              subtitle={selectedMember ? `${selectedMember.username} · ${selectedMember.email}` : undefined}
              onClose={() => setSelectedMember(null)}
            />
            <ModalBody>
              {selectedMember && (
                <div className="space-y-4 text-xs">
                  <div className="flex items-center gap-3">
                    <Avatar
                      name={selectedMember.displayName || selectedMember.username}
                      size={40}
                      shape="circle"
                      status={
                        selectedMember.userActive && selectedMember.membershipActive && !selectedMember.revokedAt
                          ? 'online'
                          : 'offline'
                      }
                    />
                    <div>
                      <div className="font-semibold text-slate-900 dark:text-white">
                        {selectedMember.displayName || selectedMember.username}
                      </div>
                      <div className="text-xs text-slate-500">
                        Status:{' '}
                        {!selectedMember.userActive
                          ? 'Account Deactivated'
                          : selectedMember.membershipActive && !selectedMember.revokedAt
                            ? 'Active'
                            : 'Revoked'}
                        {selectedMember.expiresOn ? ` · Expires ${selectedMember.expiresOn}` : ''}
                      </div>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="member-detail-role" className="block text-xs font-medium mb-1.5 text-slate-700 dark:text-slate-200">
                      Role in {activeCompany?.name}
                    </label>
                    <select
                      id="member-detail-role"
                      value={draftRole}
                      onChange={e => setDraftRole(e.target.value as ServerCompanyRole)}
                      className="app-input"
                    >
                      {ROLE_OPTIONS.map(r => (
                        <option key={r} value={r}>
                          {formatRoleLabel(r)}
                        </option>
                      ))}
                    </select>
                    <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400">
                      Saving a new role updates what this user can see and do right away. You will be asked to confirm before saving.
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-2 border-t border-slate-100 pt-3 dark:border-white/[0.06]">
                    {selectedMember.membershipActive && !selectedMember.revokedAt ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setConfirmAction({ kind: 'revoke', member: selectedMember })}
                      >
                        Revoke access
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setConfirmAction({ kind: 'restore', member: selectedMember })}
                      >
                        Restore access
                      </Button>
                    )}
                    {selectedMember.userId !== user?.id && selectedMember.userActive && (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => setConfirmAction({ kind: 'deactivate', member: selectedMember })}
                      >
                        Deactivate account
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </ModalBody>
            <ModalFooter
              onCancel={() => setSelectedMember(null)}
              onSubmit={
                selectedMember && draftRole !== selectedMember.role
                  ? () => setConfirmAction({ kind: 'role', member: selectedMember, nextRole: draftRole })
                  : undefined
              }
              disabled={!selectedMember || draftRole === selectedMember.role}
              submitLabel="Save role"
            />
          </ModalShell>

          {/* Confirmation modal for role, revoke, restore, deactivate */}
          <ModalShell
            open={Boolean(confirmAction && confirmCopy)}
            onClose={() => !actionBusy && setConfirmAction(null)}
            size="sm"
          >
            <ModalHeader
              title={confirmCopy?.title || 'Confirm action'}
              onClose={() => !actionBusy && setConfirmAction(null)}
            />
            <ModalBody>
              <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                {confirmCopy?.description}
              </p>
            </ModalBody>
            <ModalFooter
              onCancel={() => !actionBusy && setConfirmAction(null)}
              onSubmit={() => void handleExecuteConfirm()}
              submitLabel={confirmCopy?.confirmLabel || 'Confirm'}
              tone={confirmCopy?.variant === 'danger' ? 'rose' : 'brand'}
              busy={actionBusy}
            />
          </ModalShell>
        </div>
      )}

      {/* TAB 2: RBAC PERMISSION MATRIX */}
      {tab === 'matrix' && (
        <div className="surface overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-white/[0.08] flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Server-Enforced Role Permission Matrix
              </h2>
              <div className="text-xs text-slate-500">
                Active role highlighted: {formatRoleLabel(activeCompany?.role)}
              </div>
            </div>
            <ShieldCheck className="w-4 h-4 text-emerald-700 dark:text-emerald-400" />
          </div>
          <div className="overflow-x-auto">
            <table className="data-table data-table-compact">
              <thead>
                <tr>
                  <th>Capability</th>
                  {ROLE_OPTIONS.map(r => (
                    <th
                      key={r}
                      className={`text-center ${
                        r === activeCompany?.role ? 'text-brand-800 dark:text-amber-400 underline' : ''
                      }`}
                    >
                      {formatRoleLabel(r)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {matrixRows.map(row => (
                  <tr key={row.permission}>
                    <td className="font-mono text-xs text-slate-800 dark:text-slate-200">
                      {row.permission}
                    </td>
                    {ROLE_OPTIONS.map(r => (
                      <td key={r} className="text-center">
                        {row.roles[r] ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-semibold">Allow</span>
                        ) : (
                          <span className="text-slate-500">—</span>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: SECURITY AUDIT TRAIL */}
      {tab === 'audit' && (
        <div className="surface overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Tamper-Evident Security &amp; Access Audit Log
              </h2>
              <div className="text-xs text-slate-500">
                Append-only records isolated to {activeCompany?.name}
                {auditTotal > 0 ? ` · Showing ${auditLogs.length} of ${auditTotal}` : ''}
              </div>
            </div>
            {canReadAudit && (
              <div className="flex flex-wrap items-center gap-2">
                <form
                  onSubmit={e => {
                    e.preventDefault();
                    void fetchAuditLogs({ offset: 0, append: false, q: auditQuery });
                  }}
                  className="flex items-center gap-1.5"
                >
                  <input
                    type="search"
                    value={auditQuery}
                    onChange={e => setAuditQuery(e.target.value)}
                    placeholder="Filter by action or user…"
                    aria-label="Filter audit logs"
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 w-48"
                  />
                  <Button type="submit" variant="secondary" size="sm">
                    Filter
                  </Button>
                </form>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleExportAuditCsv}
                  disabled={auditLogs.length === 0}
                  icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Export CSV
                </Button>
              </div>
            )}
          </div>

          {!canReadAudit ? (
            <div className="p-6 text-xs text-slate-500">
              Audit log access requires <span className="font-mono">audit:read</span> permission (Administrator or Accountant).
            </div>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Timestamp</th>
                      <th>Actor</th>
                      <th>Action</th>
                      <th>Target</th>
                      <th>SHA-256 Digest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {auditLogs.map(log => (
                      <tr key={log.id}>
                        <td className="font-mono tabular-nums text-xs text-slate-500">
                          {new Date(log.occurredAt).toLocaleString()}
                        </td>
                        <td className="font-medium text-slate-900 dark:text-white">
                          {log.actorUsername || 'system'}
                        </td>
                        <td className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                          {log.action}
                        </td>
                        <td className="font-mono text-xs text-slate-500">
                          {log.tableName}#{log.recordId}
                        </td>
                        <td className="font-mono text-xs text-slate-500">
                          {log.sha256Hash.slice(0, 16)}…
                        </td>
                      </tr>
                    ))}
                    {auditLogs.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-slate-500">
                          No audit events match your filter in this company.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {auditLogs.length < auditTotal && (
                <div className="px-4 py-3 border-t border-slate-200 dark:border-white/[0.08] flex justify-center">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleLoadMoreAudit()}
                    disabled={auditLoadingMore}
                  >
                    {auditLoadingMore ? 'Loading…' : `Load more (${auditTotal - auditLogs.length} remaining)`}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      )}

    </PageShell>
  );
};
