import React, { useRef, useState } from 'react';
import {
  Bell,
  Building2,
  Check,
  Download,
  HelpCircle,
  Info,
  Lock,
  LogOut,
  Printer,
  Settings,
  Shield,
  ShieldCheck,
  Sparkles,
  User,
} from 'lucide-react';
import { useAccounting } from '../../../context/AccountingContext';
import { useAuth } from '../../../context/AuthContext';
import type { ThemeStyle } from '../../../types/accounting';
import { DropdownPanel } from './DropdownPanel';
import { HeaderHelpContent } from './HeaderMenuItems';
import { requestJsonRaw } from '../../../services/http';
import { settingsApi } from '../../../services/settingsApi';
import { requestInstall, useInstaller } from '../../../pwa/installer';
import { useSpotlight } from '../../animation';
import { Avatar } from '../../../design-system';
import {
  Button,
  FormField,
  InlineAlert,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalShell,
} from '../../common/ui';
import { TwoFactorSetup } from '../../auth/TwoFactorSetup';

interface UserProfileMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPrint: () => void;
}

type ActiveModal = null | 'profile' | 'password' | 'preferences' | 'help' | 'about' | 'twoFactor';

const THEMES: ThemeStyle[] = ['light', 'dark'];

const THEME_LABELS: Record<ThemeStyle, string> = {
  light: 'Light',
  dark: 'Dark',
};

const formatRoleLabel = (role?: string | null): string => {
  if (!role) return '';
  if (role === 'ProductionManager') return 'Production Manager';
  return role.replace(/([a-z])([A-Z])/g, '$1 $2');
};

export const UserProfileMenu: React.FC<UserProfileMenuProps> = ({
  open,
  onOpenChange,
  onPrint,
}) => {
  const { user, activeCompany, companies, switchCompany, logout } = useAuth();
  const { companyProfile, updateCompanyProfile, setCurrentView, setIsCommandPaletteOpen } =
    useAccounting();
  const { installed: appInstalled } = useInstaller();
  const { triggerSpotlight } = useSpotlight();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const [activeModal, setActiveModal] = useState<ActiveModal>(null);

  // Change password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState<string | null>(null);

  const userDisplayName = user?.displayName || user?.username || 'User';
  const userInitials =
    userDisplayName
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map(part => part[0]?.toUpperCase() || '')
      .join('') || 'U';
  const role = activeCompany?.role || companyProfile.currentUserRole;
  const roleLabel = formatRoleLabel(role);

  const closeAndRun = (action: () => void) => {
    onOpenChange(false);
    action();
  };

  const navigateTo = (view: string) => closeAndRun(() => setCurrentView(view));

  const openPasswordModal = () => {
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setPasswordSuccess(null);
    setActiveModal('password');
  };

  const closeModal = () => {
    if (passwordBusy) return;
    setActiveModal(null);
  };

  const handlePasswordSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setPasswordError(null);
    setPasswordSuccess(null);

    if (!currentPassword) {
      setPasswordError('Please enter your current password.');
      return;
    }
    if (newPassword.length < 8) {
      setPasswordError('New password must be at least 8 characters long.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('New password must be different from your current password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New password and confirmation do not match.');
      return;
    }

    setPasswordBusy(true);
    try {
      const { ok, data } = await requestJsonRaw<{ ok?: boolean; message?: string; error?: string }>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({ currentPassword, newPassword }),
        }
      );

      if (!ok) {
        setPasswordError(data?.error || 'Could not change password. Please try again.');
        return;
      }

      setPasswordSuccess(
        data?.message || 'Password updated. All active sessions were revoked — please sign in again.'
      );
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      window.setTimeout(() => {
        setActiveModal(null);
        void logout();
      }, 1500);
    } catch {
      setPasswordError('Network error while changing password. Please try again.');
    } finally {
      setPasswordBusy(false);
    }
  };

  return (
    <div className="hdr-user">
      <button
        ref={triggerRef}
        id="hdr-user-menu-button"
        type="button"
        className="hdr-user-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="hdr-user-menu"
        aria-label={`Account menu for ${userDisplayName}, ${roleLabel}`}
        title={`${userDisplayName} — ${roleLabel}`}
        onClick={() => onOpenChange(!open)}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) onOpenChange(true);
          }
        }}
      >
        <span className="hdr-user-initials" aria-hidden="true">
          {userInitials}
        </span>
      </button>

      <DropdownPanel
        id="hdr-user-menu"
        open={open}
        onClose={() => onOpenChange(false)}
        anchorRef={triggerRef}
        labelledBy="hdr-user-menu-button"
        align="end"
        className="hdr-user-panel"
      >
        <div className="hdr-user-panel-identity">
          <Avatar
            name={userDisplayName}
            size={40}
            shape="circle"
            status="online"
            ringColor="var(--color-surface, #ffffff)"
          />
          <div className="hdr-user-panel-copy">
            <div className="hdr-user-panel-name">{userDisplayName}</div>
            <div className="hdr-user-panel-role">{roleLabel || 'Team member'}</div>
          </div>
        </div>

        <div className="hdr-user-menu-divider" role="separator" />

        <div className="hdr-user-menu-list" role="group" aria-label="Account menu">
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => closeAndRun(() => setActiveModal('profile'))}
          >
            <User aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">My Profile</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => closeAndRun(openPasswordModal)}
          >
            <Lock aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">Change Password</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => closeAndRun(() => setActiveModal('preferences'))}
          >
            <Settings aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">Preferences</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => navigateTo('notifications')}
          >
            <Bell aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">Notifications</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => closeAndRun(() => setActiveModal('help'))}
          >
            <HelpCircle aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">Help &amp; Support</span>
          </button>

          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item"
            onClick={() => closeAndRun(() => setActiveModal('about'))}
          >
            <Info aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">About PrintFlow Manager</span>
          </button>
        </div>

        <div className="hdr-user-menu-divider" role="separator" />

        <div className="hdr-user-menu-footer">
          <button
            type="button"
            role="menuitem"
            data-menu-item
            className="hdr-user-menu-item hdr-user-menu-item-logout"
            onClick={() => closeAndRun(() => void logout())}
          >
            <LogOut aria-hidden="true" className="hdr-user-menu-icon" />
            <span className="hdr-user-menu-label">Logout</span>
          </button>
        </div>
      </DropdownPanel>

      {/* My Profile modal */}
      <ModalShell
        open={activeModal === 'profile'}
        onClose={closeModal}
        size="md"
        titleId="my-profile-modal-title"
      >
        <ModalHeader
          titleId="my-profile-modal-title"
          title="My Profile"
          subtitle="Account identity, active workspace, and security settings."
          icon={<User className="h-4 w-4" />}
          onClose={closeModal}
        />
        <ModalBody className="space-y-5">
          <div className="flex items-center gap-4 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface-subtle)] p-4">
            <Avatar
              name={userDisplayName}
              size={64}
              shape="circle"
              status="online"
              ringColor="var(--color-surface-subtle, #f8fafc)"
            />
            <div className="min-w-0">
              <div className="truncate text-base font-bold text-[var(--color-fg-heading)]">
                {userDisplayName}
              </div>
              <div className="text-sm text-[var(--color-fg-muted)]">{roleLabel || 'Team member'}</div>
            </div>
          </div>

          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-lg border border-[var(--color-line)] px-3.5 py-2.5">
              <dt className="text-xs font-medium text-[var(--color-fg-subtle)]">Username</dt>
              <dd className="mt-0.5 truncate text-sm font-semibold text-[var(--color-fg)]">
                {user?.username || '—'}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--color-line)] px-3.5 py-2.5">
              <dt className="text-xs font-medium text-[var(--color-fg-subtle)]">Email</dt>
              <dd className="mt-0.5 truncate text-sm font-semibold text-[var(--color-fg)]">
                {user?.email || 'No email on file'}
              </dd>
            </div>
            <div className="rounded-lg border border-[var(--color-line)] px-3.5 py-2.5 sm:col-span-2">
              <dt className="text-xs font-medium text-[var(--color-fg-subtle)]">Active company</dt>
              <dd className="mt-0.5 flex items-center gap-2 text-sm font-semibold text-[var(--color-fg)]">
                <Building2 className="h-4 w-4 shrink-0 text-[var(--color-brand-600)]" aria-hidden="true" />
                <span className="truncate">{activeCompany?.name || companyProfile.name || '—'}</span>
              </dd>
            </div>
          </dl>

          {companies.length > 1 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase tracking-wide text-[var(--color-fg-subtle)]">
                Switch company
              </div>
              <div className="divide-y divide-[var(--color-line)] overflow-hidden rounded-lg border border-[var(--color-line)]">
                {companies.map(company => {
                  const isActive = activeCompany?.id === company.id;
                  return (
                    <button
                      key={company.id}
                      type="button"
                      onClick={() => {
                        setActiveModal(null);
                        void switchCompany(Number(company.id));
                      }}
                      className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-sm transition-colors hover:bg-[var(--color-row-hover)]"
                    >
                      <Avatar name={company.name} size={24} shape="square" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold text-[var(--color-fg)]">
                          {company.name}
                        </div>
                        <div className="text-xs text-[var(--color-fg-subtle)]">
                          {formatRoleLabel(company.role)}
                        </div>
                      </div>
                      {isActive && (
                        <Check
                          className="h-4 w-4 shrink-0 text-[var(--color-brand-600)]"
                          aria-label="Active company"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t border-[var(--color-line)] pt-4">
            <Button
              variant="secondary"
              size="sm"
              icon={<ShieldCheck className="h-4 w-4" aria-hidden="true" />}
              onClick={() => setActiveModal('twoFactor')}
            >
              My 2FA
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Lock className="h-4 w-4" aria-hidden="true" />}
              onClick={openPasswordModal}
            >
              Change password
            </Button>
            <Button
              variant="ghost"
              size="sm"
              icon={<Shield className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                setActiveModal(null);
                setCurrentView('access-control');
              }}
            >
              Manage users &amp; permissions
            </Button>
          </div>
        </ModalBody>
      </ModalShell>

      {/* Change Password modal */}
      <ModalShell
        open={activeModal === 'password'}
        onClose={closeModal}
        size="sm"
        titleId="change-password-modal-title"
      >
        <ModalHeader
          titleId="change-password-modal-title"
          title="Change Password"
          subtitle="Changing your password signs out all active sessions for security."
          icon={<Lock className="h-4 w-4" />}
          onClose={closeModal}
        />
        <form onSubmit={handlePasswordSubmit}>
          <ModalBody className="space-y-4">
            {passwordError && <InlineAlert tone="error">{passwordError}</InlineAlert>}
            {passwordSuccess && <InlineAlert tone="success">{passwordSuccess}</InlineAlert>}

            <FormField label="Current password" required>
              <input
                id="pwd-current"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={e => setCurrentPassword(e.target.value)}
                disabled={passwordBusy || Boolean(passwordSuccess)}
                className="w-full rounded-lg border border-[var(--color-line-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-fg)] focus:border-[var(--color-brand-600)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-600)]/20"
              />
            </FormField>

            <FormField label="New password" required hint="Minimum 8 characters.">
              <input
                id="pwd-new"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={e => setNewPassword(e.target.value)}
                disabled={passwordBusy || Boolean(passwordSuccess)}
                className="w-full rounded-lg border border-[var(--color-line-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-fg)] focus:border-[var(--color-brand-600)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-600)]/20"
              />
            </FormField>

            <FormField label="Confirm new password" required>
              <input
                id="pwd-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={e => setConfirmPassword(e.target.value)}
                disabled={passwordBusy || Boolean(passwordSuccess)}
                className="w-full rounded-lg border border-[var(--color-line-strong)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-fg)] focus:border-[var(--color-brand-600)] focus:outline-none focus:ring-2 focus:ring-[var(--color-brand-600)]/20"
              />
            </FormField>
          </ModalBody>
          <ModalFooter
            onCancel={closeModal}
            submitLabel={passwordBusy ? 'Updating...' : 'Update password'}
            disabled={passwordBusy || Boolean(passwordSuccess)}
            busy={passwordBusy}
          />
        </form>
      </ModalShell>

      {/* Preferences modal */}
      <ModalShell
        open={activeModal === 'preferences'}
        onClose={closeModal}
        size="sm"
        titleId="preferences-modal-title"
      >
        <ModalHeader
          titleId="preferences-modal-title"
          title="Preferences"
          subtitle="Appearance and quick workspace options."
          icon={<Settings className="h-4 w-4" />}
          onClose={closeModal}
        />
        <ModalBody className="space-y-5">
          <div className="space-y-2">
            <div className="text-sm font-semibold text-[var(--color-fg)]">Appearance</div>
            <div className="grid grid-cols-2 gap-2.5">
              {THEMES.map(theme => {
                const isActive = companyProfile.theme === theme;
                return (
                  <button
                    key={theme}
                    type="button"
                    aria-pressed={isActive}
                    onClick={event => {
                      triggerSpotlight({
                        origin: event,
                        onReveal: () => {
                          updateCompanyProfile({ theme });
                          void settingsApi.updateSection('appearance', { theme }).catch(() => {});
                        },
                      });
                    }}
                    className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors ${
                      isActive
                        ? 'border-[var(--color-brand-600)] bg-[var(--color-brand-50)] text-[var(--color-brand-700)] dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-fg)] hover:bg-[var(--color-row-hover)]'
                    }`}
                  >
                    <span className="hdr-theme-dot" data-theme-dot={theme} aria-hidden="true" />
                    <span>{THEME_LABELS[theme]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 border-t border-[var(--color-line)] pt-4">
            <button
              type="button"
              onClick={() => {
                setActiveModal(null);
                setCurrentView('settings');
              }}
              className="flex w-full items-center gap-3 rounded-lg border border-[var(--color-line)] px-3.5 py-2.5 text-left text-sm font-medium text-[var(--color-fg)] transition-colors hover:bg-[var(--color-row-hover)]"
            >
              <Settings className="h-4 w-4 text-[var(--color-fg-muted)]" aria-hidden="true" />
              <span>Open Master Settings Centre</span>
            </button>
            {!appInstalled && (
              <button
                type="button"
                onClick={() => {
                  setActiveModal(null);
                  void requestInstall();
                }}
                className="flex w-full items-center gap-3 rounded-lg border border-[var(--color-line)] px-3.5 py-2.5 text-left text-sm font-medium text-[var(--color-fg)] transition-colors hover:bg-[var(--color-row-hover)]"
              >
                <Download className="h-4 w-4 text-[var(--color-fg-muted)]" aria-hidden="true" />
                <span>Install app on this device</span>
              </button>
            )}
          </div>
        </ModalBody>
      </ModalShell>

      {/* Help & Support modal */}
      <ModalShell
        open={activeModal === 'help'}
        onClose={closeModal}
        size="md"
        titleId="help-support-modal-title"
      >
        <ModalHeader
          titleId="help-support-modal-title"
          title="Help & Support"
          subtitle="Keyboard shortcuts and quick workspace actions."
          icon={<HelpCircle className="h-4 w-4" />}
          onClose={closeModal}
        />
        <ModalBody className="space-y-4">
          <HeaderHelpContent />
          <div className="flex flex-wrap gap-2 border-t border-[var(--color-line)] pt-4">
            <Button
              variant="secondary"
              size="sm"
              icon={<Sparkles className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                setActiveModal(null);
                setIsCommandPaletteOpen(true);
              }}
            >
              Command palette (Ctrl+K)
            </Button>
            <Button
              variant="secondary"
              size="sm"
              icon={<Printer className="h-4 w-4" aria-hidden="true" />}
              onClick={() => {
                setActiveModal(null);
                onPrint();
              }}
            >
              Print current view (Ctrl+P)
            </Button>
          </div>
        </ModalBody>
      </ModalShell>

      {/* About modal */}
      <ModalShell
        open={activeModal === 'about'}
        onClose={closeModal}
        size="sm"
        titleId="about-erp-modal-title"
      >
        <ModalHeader
          titleId="about-erp-modal-title"
          title="About PrintFlow Manager"
          icon={<Info className="h-4 w-4" />}
          onClose={closeModal}
        />
        <ModalBody className="space-y-4">
          <div>
            <div className="text-base font-bold text-[var(--color-fg-heading)]">
              Prime Printing ERP
            </div>
            <p className="mt-1 text-sm text-[var(--color-fg-muted)]">
              Integrated print production, inventory, invoicing, payroll, and multi-company
              accounting platform.
            </p>
          </div>
          <dl className="divide-y divide-[var(--color-line)] overflow-hidden rounded-lg border border-[var(--color-line)] text-sm">
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-[var(--color-fg-subtle)]">Active company</dt>
              <dd className="truncate font-semibold text-[var(--color-fg)]">
                {activeCompany?.name || companyProfile.name || '—'}
              </dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-[var(--color-fg-subtle)]">Signed in as</dt>
              <dd className="truncate font-semibold text-[var(--color-fg)]">{userDisplayName}</dd>
            </div>
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5">
              <dt className="text-[var(--color-fg-subtle)]">Role</dt>
              <dd className="truncate font-semibold text-[var(--color-fg)]">
                {roleLabel || 'Team member'}
              </dd>
            </div>
          </dl>
        </ModalBody>
        <ModalFooter
          right={
            <Button type="button" variant="primary" onClick={closeModal}>
              Close
            </Button>
          }
        />
      </ModalShell>

      {/* Two-Factor Authentication modal */}
      <ModalShell
        open={activeModal === 'twoFactor'}
        onClose={closeModal}
        size="lg"
        titleId="my-2fa-modal-title"
      >
        <ModalHeader
          titleId="my-2fa-modal-title"
          title="My Two-Factor Authentication"
          subtitle="Protect your account with an authenticator app and backup codes."
          icon={<ShieldCheck className="h-4 w-4" />}
          tone="emerald"
          onClose={closeModal}
        />
        <ModalBody>
          <TwoFactorSetup />
        </ModalBody>
      </ModalShell>
    </div>
  );
};
