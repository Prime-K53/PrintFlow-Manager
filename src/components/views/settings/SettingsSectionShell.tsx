import React, { createContext, useContext, useEffect, useId, useRef } from 'react';
import { Lock, RotateCcw, Save } from 'lucide-react';
import {
  MasterSettingsBundle,
  MasterSettingsSectionKey,
  SettingsDestinationId,
} from '../../../shared/settingsSchema';
import { MasterSettingsPayload } from '../../../services/settingsApi';
import { Button } from '../../common/ui';

export interface SettingsPanelProps {
  destinationId: SettingsDestinationId;
  payload: MasterSettingsPayload;
  canEdit: boolean;
  savingSection: string | null;
  onSaveSection: <K extends MasterSettingsSectionKey>(
    section: K,
    patch: Partial<MasterSettingsBundle[K]>
  ) => Promise<void>;
  onRefresh: () => Promise<void>;
}

export interface SettingsSaveController {
  dirty: boolean;
  saving: boolean;
  canEdit: boolean;
  saveLabel: string;
  onSave: () => void;
  onReset: () => void;
}

export interface SettingsDirtyContextValue {
  reportDirty: (key: string, dirty: boolean) => void;
  registerSaveController?: (key: string, controller: SettingsSaveController | null) => void;
}

const DEFAULT_DIRTY_CONTEXT: SettingsDirtyContextValue = {
  reportDirty: () => {},
  registerSaveController: undefined,
};

const SettingsDirtyContext = createContext<
  SettingsDirtyContextValue | ((key: string, dirty: boolean) => void)
>(DEFAULT_DIRTY_CONTEXT);

export const SettingsDirtyProvider = SettingsDirtyContext.Provider;

function useDirtyContext(): SettingsDirtyContextValue {
  const ctx = useContext(SettingsDirtyContext);
  if (typeof ctx === 'function') {
    return { reportDirty: ctx };
  }
  return ctx;
}

export function useReportSettingsDirty(dirty: boolean): void {
  const { reportDirty } = useDirtyContext();
  const id = useId();
  useEffect(() => {
    reportDirty(id, dirty);
    return () => reportDirty(id, false);
  }, [id, dirty, reportDirty]);
}

/**
 * Previously rendered database ownership and canonical read/write internals.
 * Intentionally returns null so business owners only see plain-language controls.
 */
export const OwnershipMetadataBanner: React.FC<{
  destinationId: SettingsDestinationId;
}> = () => null;

export const SectionCard: React.FC<{
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
  children: React.ReactNode;
}> = ({ title, subtitle, actions, children }) => (
  <section className="rounded-xl border border-slate-200 bg-white dark:border-white/10 dark:bg-slate-900">
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 px-5 py-3.5 dark:border-white/10">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
        {subtitle && (
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        )}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
    <div className="space-y-4 p-5">{children}</div>
  </section>
);

export const FieldRow: React.FC<{
  label: string;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}> = ({ label, hint, required, children, className = '' }) => (
  <div className={`space-y-1.5 ${className}`}>
    <label className="block text-sm font-medium text-slate-700 dark:text-slate-200">
      {label}
      {required && <span className="ml-0.5 text-rose-500">*</span>}
    </label>
    {children}
    {hint && <p className="text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
  </div>
);

export const ToggleRow: React.FC<{
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  lockedNotice?: string;
  onChange: (next: boolean) => void;
}> = ({ label, description, checked, disabled = false, lockedNotice, onChange }) => (
  <div className="flex items-start justify-between gap-4 rounded-lg border border-slate-200/90 bg-slate-50/70 px-3.5 py-3 dark:border-white/10 dark:bg-white/[0.02]">
    <div className="min-w-0 space-y-0.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-800 dark:text-slate-100">{label}</span>
        {lockedNotice && (
          <span className="inline-flex items-center gap-1 rounded border border-amber-300/70 bg-amber-50 px-1.5 py-0.5 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
            <Lock className="h-3 w-3 shrink-0" />
            {lockedNotice}
          </span>
        )}
      </div>
      {description && (
        <p className="text-xs text-slate-500 dark:text-slate-400">{description}</p>
      )}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/40 disabled:cursor-not-allowed disabled:opacity-60 ${
        checked
          ? 'border-brand-600 bg-brand-600 dark:border-brand-500 dark:bg-brand-500'
          : 'border-slate-300 bg-slate-200 dark:border-white/20 dark:bg-slate-700'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  </div>
);

export const SectionSaveBar: React.FC<{
  canEdit: boolean;
  dirty: boolean;
  saving: boolean;
  onReset: () => void;
  onSave: () => void;
  saveLabel?: string;
}> = ({ canEdit, dirty, saving, onReset, onSave, saveLabel = 'Save changes' }) => {
  const { registerSaveController } = useDirtyContext();
  const id = useId();
  const onSaveRef = useRef(onSave);
  const onResetRef = useRef(onReset);
  onSaveRef.current = onSave;
  onResetRef.current = onReset;

  useReportSettingsDirty(canEdit && dirty);

  useEffect(() => {
    if (!registerSaveController) return;
    registerSaveController(id, {
      dirty: canEdit && dirty,
      saving,
      canEdit,
      saveLabel,
      onSave: () => onSaveRef.current(),
      onReset: () => onResetRef.current(),
    });
    return () => registerSaveController(id, null);
  }, [id, canEdit, dirty, saving, saveLabel, registerSaveController]);

  if (!canEdit) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300">
        <Lock className="h-3.5 w-3.5 shrink-0" />
        <span>You can view these settings, but only an administrator can save changes.</span>
      </div>
    );
  }

  // Delegate to the single sticky save bar when mounted inside SettingsView so
  // users never see duplicate "Save changes" bars at the same time.
  if (registerSaveController) {
    return null;
  }

  if (!dirty && !saving) {
    return null;
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50/70 px-4 py-3 dark:border-amber-500/30 dark:bg-amber-500/10">
      <div className="text-sm font-medium text-amber-900 dark:text-amber-200">
        You have unsaved changes.
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={onReset}
          disabled={saving}
          icon={<RotateCcw className="h-3.5 w-3.5" />}
        >
          Revert
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={saving}
          loading={saving}
          onClick={onSave}
          icon={<Save className="h-3.5 w-3.5" />}
        >
          {saveLabel}
        </Button>
      </div>
    </div>
  );
};
