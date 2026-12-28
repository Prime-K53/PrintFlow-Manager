import React from 'react';
import { CheckCircle2 } from 'lucide-react';

export type JobStageId = 'quoted' | 'production' | 'delivered' | 'paid';

export interface JobProgressStage {
  id: JobStageId;
  label: string;
  state: 'completed' | 'current' | 'pending' | 'blocked';
  detail?: string;
  onClick?: () => void;
}

export const DEFAULT_JOB_STAGES: JobStageId[] = ['quoted', 'production', 'delivered', 'paid'];

const STAGE_LABELS: Record<JobStageId, string> = {
  quoted: 'Quoted',
  production: 'Production',
  delivered: 'Delivered',
  paid: 'Paid',
};

export interface JobProgressStripProps {
  stages: JobProgressStage[];
  compact?: boolean;
  className?: string;
  ariaLabel?: string;
}

export function buildJobProgressStages(input: {
  quoted?: boolean;
  quotedDetail?: string;
  production?: boolean;
  productionDetail?: string;
  delivered?: boolean;
  deliveredDetail?: string;
  paid?: boolean;
  paidDetail?: string;
  voided?: boolean;
  onOpenQuoted?: () => void;
  onOpenProduction?: () => void;
  onOpenDelivered?: () => void;
  onOpenPaid?: () => void;
}): JobProgressStage[] {
  const completed: Record<JobStageId, boolean> = {
    quoted: Boolean(input.quoted),
    production: Boolean(input.production),
    delivered: Boolean(input.delivered),
    paid: Boolean(input.paid),
  };

  let foundCurrent = false;
  const order: JobStageId[] = ['quoted', 'production', 'delivered', 'paid'];

  // Determine highest completed index so preceding stages show complete consistently
  let maxDoneIdx = -1;
  order.forEach((id, idx) => {
    if (completed[id]) maxDoneIdx = idx;
  });

  const details: Record<JobStageId, string | undefined> = {
    quoted: input.quotedDetail,
    production: input.productionDetail,
    delivered: input.deliveredDetail,
    paid: input.paidDetail,
  };

  const handlers: Record<JobStageId, (() => void) | undefined> = {
    quoted: input.onOpenQuoted,
    production: input.onOpenProduction,
    delivered: input.onOpenDelivered,
    paid: input.onOpenPaid,
  };

  return order.map((id, idx) => {
    if (input.voided) {
      return {
        id,
        label: STAGE_LABELS[id],
        state: 'blocked',
        detail: idx === 0 ? 'Voided' : undefined,
        onClick: handlers[id],
      };
    }

    if (idx <= maxDoneIdx || completed[id]) {
      return {
        id,
        label: STAGE_LABELS[id],
        state: 'completed',
        detail: details[id],
        onClick: handlers[id],
      };
    }

    if (!foundCurrent) {
      foundCurrent = true;
      return {
        id,
        label: STAGE_LABELS[id],
        state: 'current',
        detail: details[id],
        onClick: handlers[id],
      };
    }

    return {
      id,
      label: STAGE_LABELS[id],
      state: 'pending',
      detail: details[id],
      onClick: handlers[id],
    };
  });
}

export const JobProgressStrip: React.FC<JobProgressStripProps> = ({
  stages,
  compact = false,
  className = '',
  ariaLabel = 'Job progress',
}) => {
  return (
    <nav aria-label={ariaLabel} className={`w-full ${className}`}>
      <ol className={`flex items-center ${compact ? 'gap-1.5' : 'gap-2 sm:gap-3'}`}>
        {stages.map((stage, idx) => {
          const isCompleted = stage.state === 'completed';
          const isCurrent = stage.state === 'current';
          const isBlocked = stage.state === 'blocked';
          const InteractiveTag = stage.onClick ? 'button' : 'div';
          const connectorDone = isCompleted && stages[idx + 1]?.state !== 'pending' && !isBlocked;

          return (
            <React.Fragment key={stage.id}>
              <li className="min-w-0 flex-1">
                <InteractiveTag
                  {...(stage.onClick ? { type: 'button' as const, onClick: stage.onClick } : {})}
                  className={`group flex w-full items-center gap-2 rounded-lg border text-left transition-colors ${
                    compact ? 'px-2 py-1.5' : 'px-2.5 py-2 sm:px-3'
                  } ${
                    stage.onClick ? 'cursor-pointer hover:border-brand-400 dark:hover:border-brand-600' : ''
                  } ${
                    isCompleted
                      ? 'border-teal-200/90 bg-teal-50/75 text-teal-900 dark:border-teal-900/70 dark:bg-teal-950/30 dark:text-teal-200'
                      : isCurrent
                        ? 'border-amber-300 bg-amber-50/85 text-amber-950 dark:border-amber-700/80 dark:bg-amber-950/35 dark:text-amber-100'
                        : isBlocked
                          ? 'border-slate-200 bg-slate-100/70 text-slate-400 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-500'
                          : 'border-slate-200 bg-white text-slate-500 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-400'
                  }`}
                  aria-current={isCurrent ? 'step' : undefined}
                >
                  <span
                    className={`flex shrink-0 items-center justify-center rounded-full font-mono text-[10px] font-bold ${
                      compact ? 'h-4 w-4' : 'h-5 w-5'
                    } ${
                      isCompleted
                        ? 'bg-teal-600 text-white dark:bg-teal-500'
                        : isCurrent
                          ? 'bg-amber-500 text-white dark:bg-amber-400 dark:text-slate-950'
                          : isBlocked
                            ? 'bg-slate-300 text-slate-500 dark:bg-slate-700 dark:text-slate-400'
                            : 'bg-slate-200 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {isCompleted ? (
                      <CheckCircle2 className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} strokeWidth={2.5} />
                    ) : (
                      idx + 1
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block truncate font-semibold leading-tight ${
                        compact ? 'text-[11px]' : 'text-xs'
                      }`}
                    >
                      {stage.label}
                    </span>
                    {!compact && stage.detail && (
                      <span className="block truncate text-[10px] font-medium opacity-75">
                        {stage.detail}
                      </span>
                    )}
                  </span>
                </InteractiveTag>
              </li>
              {idx < stages.length - 1 && (
                <li aria-hidden="true" className="hidden shrink-0 sm:block">
                  <div
                    className={`h-0.5 w-3 rounded-full ${
                      connectorDone ? 'bg-teal-500 dark:bg-teal-400' : 'bg-slate-200 dark:bg-slate-700'
                    }`}
                  />
                </li>
              )}
            </React.Fragment>
          );
        })}
      </ol>
    </nav>
  );
};
