import React, { useState, useEffect } from 'react';
import QRCode from 'qrcode';
import { Shield, CheckCircle2, AlertTriangle, Key, Copy } from 'lucide-react';
import { useAccounting } from '../../context/AccountingContext';
import { appDialog } from '../../design-system';
import { requestJsonRaw } from '../../services/http';

export const TwoFactorSetup: React.FC = () => {
  const { triggerShortcutNotice } = useAccounting();
  const [status, setStatus] = useState<{ enabled: boolean; hasSecret: boolean; backupCodesRemaining: number } | null>(null);
  const [enrollData, setEnrollData] = useState<{ secret: string; uri: string } | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [verifyCode, setVerifyCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);

  const loadStatus = async () => {
    try {
      const { ok, data } = await requestJsonRaw<any>('/api/auth/2fa/status');
      if (ok) setStatus(data);
    } catch (err) {
      console.error('Failed to load 2FA status:', err);
    }
  };

  useEffect(() => { loadStatus(); }, []);

  useEffect(() => {
    let cancelled = false;
    if (!enrollData?.uri) {
      setQrDataUrl('');
      return;
    }
    QRCode.toDataURL(enrollData.uri, {
      width: 192,
      margin: 1,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(url => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [enrollData?.uri]);

  const handleEnroll = async () => {
    setLoading(true);
    try {
      const { ok, data } = await requestJsonRaw<any>('/api/auth/2fa/enroll', { method: 'POST' });
      if (ok && data?.uri) setEnrollData(data);
      else triggerShortcutNotice?.(data?.error || 'Failed to start enrolment');
    } catch {
      triggerShortcutNotice?.('Failed to start enrolment');
    } finally {
      setLoading(false);
    }
  };

  const handleVerify = async () => {
    if (!verifyCode) return;
    setLoading(true);
    try {
      const { data } = await requestJsonRaw<any>('/api/auth/2fa/verify', {
        method: 'POST',
        body: JSON.stringify({ code: verifyCode }),
      });
      if (data?.enabled) {
        triggerShortcutNotice?.('2FA enabled successfully');
        setEnrollData(null);
        setQrDataUrl('');
        setVerifyCode('');
        loadStatus();
      } else {
        triggerShortcutNotice?.(data?.error || 'Invalid code. Please try again.');
      }
    } catch {
      triggerShortcutNotice?.('Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const handleGenerateBackupCodes = async () => {
    setLoading(true);
    try {
      const { ok, data } = await requestJsonRaw<any>('/api/auth/2fa/backup-codes', { method: 'POST' });
      if (ok) setBackupCodes(data?.codes || []);
      else triggerShortcutNotice?.(data?.error || 'Failed to generate backup codes');
    } catch {
      triggerShortcutNotice?.('Failed to generate backup codes');
    } finally {
      setLoading(false);
    }
  };

  const handleDisable = async () => {
    const confirmed = await appDialog.confirm({
      title: 'Disable Two-Factor Authentication',
      message: 'Are you sure you want to disable two-factor authentication for your account?',
      confirmLabel: 'Continue',
      destructive: true,
    });
    if (!confirmed) return;
    const password = await appDialog.prompt({
      title: 'Confirm Identity',
      message: 'Enter your account password to confirm disabling 2FA.',
      label: 'Password',
      inputType: 'password',
      required: true,
      destructive: true,
      confirmLabel: 'Disable 2FA',
    });
    if (password === null) return;
    setLoading(true);
    try {
      const { data } = await requestJsonRaw<any>('/api/auth/2fa/disable', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      if (data?.disabled) {
        triggerShortcutNotice?.('2FA disabled');
        loadStatus();
      } else {
        triggerShortcutNotice?.(data?.error || 'Failed to disable 2FA');
      }
    } catch {
      triggerShortcutNotice?.('Failed to disable 2FA');
    } finally {
      setLoading(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text).then(
      () => triggerShortcutNotice?.('Copied to clipboard'),
      () => triggerShortcutNotice?.('Could not copy to clipboard')
    );
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-lg border border-slate-200 dark:border-white/10 p-5 max-w-lg">
      <div className="flex items-center gap-2 mb-4">
        <Shield className="w-5 h-5 text-brand-500" />
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">Two-Factor Authentication</h2>
      </div>

      {status?.enabled ? (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="w-5 h-5" />
            <span className="font-medium">2FA is enabled</span>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Backup codes remaining: <span className="font-semibold tabular-nums">{status.backupCodesRemaining}</span>
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleGenerateBackupCodes}
              className="flex items-center gap-2 bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-60"
              disabled={loading}
            >
              <Key className="w-4 h-4" />
              Regenerate Backup Codes
            </button>
            <button
              type="button"
              onClick={handleDisable}
              className="flex items-center gap-2 bg-rose-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-rose-700 disabled:opacity-60"
              disabled={loading}
            >
              Disable 2FA
            </button>
          </div>
          {backupCodes.length > 0 && (
            <div className="bg-slate-50 dark:bg-white/[0.05] border border-slate-200 dark:border-white/10 rounded-lg p-4">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200 mb-2">Save these backup codes in a safe place:</p>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-sm">
                {backupCodes.map((code, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <span>{code}</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard(code)}
                      className="text-brand-600 dark:text-brand-400 hover:opacity-80"
                      aria-label={`Copy backup code ${i + 1}`}
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : enrollData ? (
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Scan this QR code with your authenticator app (Google Authenticator, Authy, 1Password), or enter the setup key manually:
          </p>
          {qrDataUrl && (
            <div className="flex justify-center p-3 bg-white rounded-lg border border-slate-200 w-fit mx-auto">
              <img
                src={qrDataUrl}
                alt="Two-factor authentication setup QR code"
                width={192}
                height={192}
                className="block w-48 h-48"
              />
            </div>
          )}
          <div className="bg-slate-50 dark:bg-white/[0.05] border border-slate-200 dark:border-white/10 rounded-lg p-3 flex items-center justify-between gap-2">
            <span className="font-mono text-xs sm:text-sm break-all text-slate-800 dark:text-slate-200">{enrollData.secret}</span>
            <button
              type="button"
              onClick={() => copyToClipboard(enrollData.secret)}
              className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-white/15 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy
            </button>
          </div>
          <div>
            <label htmlFor="twofa-verify-code" className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1">
              Enter 6-digit code from your app
            </label>
            <input
              id="twofa-verify-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={verifyCode}
              onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
              className="w-full border border-slate-300 dark:border-white/15 rounded-lg px-3 py-2 bg-white dark:bg-slate-900 font-mono tracking-widest text-base"
              placeholder="000000"
              maxLength={6}
            />
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleVerify}
              className="flex-1 bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-60"
              disabled={loading || verifyCode.length !== 6}
            >
              {loading ? 'Verifying...' : 'Verify & Enable'}
            </button>
            <button
              type="button"
              onClick={() => { setEnrollData(null); setQrDataUrl(''); setVerifyCode(''); }}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-white/15 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-white/[0.06]"
              disabled={loading}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-amber-700 dark:text-amber-400">
            <AlertTriangle className="w-5 h-5" />
            <span className="font-medium">2FA is not enabled</span>
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Enable two-factor authentication to add an extra layer of security to your account.
          </p>
          <button
            type="button"
            onClick={handleEnroll}
            className="w-full bg-brand-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-brand-700 disabled:opacity-60"
            disabled={loading}
          >
            {loading ? 'Starting...' : 'Enable 2FA'}
          </button>
        </div>
      )}
    </div>
  );
};