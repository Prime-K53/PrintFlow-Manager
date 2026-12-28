import React, { useEffect } from 'react';
import { X, ArrowUpRight } from 'lucide-react';
import { Button } from './ui';
import { JobProgressStrip, type JobProgressStage } from './JobProgressStrip';

export interface RecordPreviewField {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}

export interface RecordPreviewPanelProps {
  open: boolean;
  onClose: () => void;
  eyebrow?: string;
  title: string;
  subtitle?: string;
  status?: React.ReactNode;
  amountLabel?: string;
  amount?: string;
  amountSubtext?: string;
  progressStages?: JobProgressStage[];
  fields?: RecordPreviewField[];
  notes?: string;
  primaryAction?: {
    label: string;
    onClick: () => void;
    icon?: React.ReactNode;
    variant?: 'primary' | 'secondary' | 'emerald';
  };
  openFullLabel?: string;
  onOpenFull?: () => void;
  children?: React.ReactNode;
}

export const RecordPreviewPanel: React.FC<RecordPreviewPanelProps> = ({
  open,
  onClose,
  eyebrow,
  title,
  subtitle,
  status,
  amountLabel,
  amount,
  amountSubtext,
  progressStages,
  fields = [],
  notes,
  primaryAction,
  openFullLabel = 'Open full record',
  onOpenFull,
  children,
}) => {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <aside
      aria-label={`Preview ${title}`}
      className="surface sticky top-4 flex h-fit w-full flex-col overflow-hidden border-l border-slate-200 shadow-lg dark:border-slate-800 lg:w-[360px] lg:shrink-0 xl:w-[390px]"
    >
      {/* Header */}
      <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50/70 px-4 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">
        <div className="min-w-0 flex-1">
          {eyebrow && (
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {eyebrow}
            </div>
          )}
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <h2 className="truncate text-sm font-bold text-slate-900 dark:text-white">
              {title}
            </h2>
            {status}
          </div>
          {subtitle && (
            <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
              {subtitle}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close preview"
          className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div className="flex flex-1 flex-col gap-4 p-4">
        {amount && (
          <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-3 dark:border-slate-800 dark:bg-slate-900/50">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              {amountLabel || 'Amount'}
            </div>
            <div className="mt-0.5 font-mono text-2xl font-extrabold tracking-tight text-slate-900 tabular-nums dark:text-white">
              {amount}
            </div>
            {amountSubtext && (
              <div className="mt-1 text-2xs text-slate-500 dark:text-slate-400">
                {amountSubtext}
              </div>
            )}
          </div>
        )}

        {progressStages && progressStages.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
              Progress
            </div>
            <JobProgressStrip stages={progressStages} compact />
          </div>
        )}

        {fields.length > 0 && (
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2.5 border-t border-slate-200/80 pt-3 text-xs dark:border-slate-800">
            {fields.map(field => (
              <div key={field.label} className="min-w-0">
                <dt className="text-[11px] text-slate-500 dark:text-slate-400">
                  {field.label}
                </dt>
                <dd
                  className={`mt-0.5 truncate font-semibold text-slate-800 dark:text-slate-200 ${
                    field.mono ? 'font-mono tabular-nums' : ''
                  }`}
                >
                  {field.value}
                </dd>
              </div>
            ))}
          </dl>
        )}

        {notes && (
          <div className="border-t border-slate-200/80 pt-3 dark:border-slate-800">
            <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Notes
            </div>
            <p className="mt-1 line-clamp-3 text-xs text-slate-600 dark:text-slate-300">
              {notes}
            </p>
          </div>
        )}

        {children}
      </div>

      {/* Footer actions */}
      {(primaryAction || onOpenFull) && (
        <div className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-900/60">
          {primaryAction && (
            <Button
              variant={primaryAction.variant ?? 'primary'}
              size="sm"
              onClick={primaryAction.onClick}
              icon={primaryAction.icon}
              className="w-full justify-center"
            >
              {primaryAction.label}
            </Button>
          )}
          {onOpenFull && (
            <Button
              variant="secondary"
              size="sm"
              onClick={onOpenFull}
              icon={<ArrowUpRight className="h-3.5 w-3.5" />}
              className="w-full justify-center"
            >
              {openFullLabel}
            </Button>
          )}
        </div>
      )}
    </aside>
  );
};
