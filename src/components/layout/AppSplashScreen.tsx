import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export interface AppSplashScreenProps {
  /** Called once the splash exit transition begins so the underlying app can settle in. */
  onRevealStart?: () => void;
  /** Called after the exit animation completes and the splash unmounts. */
  onComplete?: () => void;
  /**
   * Controlled dismissal. When provided, the skeleton holds until `ready` is
   * true and `minimumHoldMs` has elapsed since mount, then exits cleanly.
   * Omit (`undefined`) for the timer-driven boot splash.
   */
  ready?: boolean;
  /** Minimum on-screen time in controlled mode before the exit may begin. */
  minimumHoldMs?: number;
}

/**
 * Total on-screen time, exit transition included.
 */
export const APP_SPLASH_TOTAL_MS = 1200;
/** Exit transition length before unmount. */
export const APP_SPLASH_EXIT_MS = 250;
/** Visible hold before the exit transition starts. */
export const APP_SPLASH_HOLD_MS = APP_SPLASH_TOTAL_MS - APP_SPLASH_EXIT_MS;
/** Shortened timings for users who prefer reduced motion (800ms total). */
export const APP_SPLASH_REDUCED_HOLD_MS = 650;
export const APP_SPLASH_REDUCED_EXIT_MS = 150;
/**
 * Controlled mode: brief settle delay once `ready` arrives before exiting.
 */
export const APP_SPLASH_COMPLETE_MS = 200;
/**
 * Controlled workspace phase minimum hold.
 */
export const APP_SPLASH_WORKSPACE_MIN_HOLD_MS = 400;

/**
 * App-shell skeleton loading screen matching Prime Books' real layout
 * (teal sidebar rail, top bar, header, KPI strip, and list rows) with
 * nothing to skip.
 */
export const AppSplashScreen: React.FC<AppSplashScreenProps> = ({
  onRevealStart,
  onComplete,
  ready,
  minimumHoldMs,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(true);
  const [unmounted, setUnmounted] = useState(false);
  const dismissedRef = useRef(false);

  const holdMs = prefersReducedMotion ? APP_SPLASH_REDUCED_HOLD_MS : APP_SPLASH_HOLD_MS;
  const exitMs = prefersReducedMotion ? APP_SPLASH_REDUCED_EXIT_MS : APP_SPLASH_EXIT_MS;

  const isControlled = ready !== undefined;
  const mountedAtRef = useRef(Date.now());
  const minimumHoldMsResolved = Math.max(0, minimumHoldMs ?? holdMs);
  const effectiveMinimumHoldMs = prefersReducedMotion
    ? Math.min(minimumHoldMsResolved, APP_SPLASH_REDUCED_HOLD_MS)
    : minimumHoldMsResolved;

  const dismiss = useCallback(() => {
    if (dismissedRef.current) return;
    dismissedRef.current = true;
    onRevealStart?.();
    setVisible(false);
  }, [onRevealStart]);

  useEffect(() => {
    if (!isControlled || !ready || dismissedRef.current) return;

    const elapsedMs = Date.now() - mountedAtRef.current;
    const waitMs = Math.max(0, effectiveMinimumHoldMs - elapsedMs);
    const completeMs = prefersReducedMotion ? 0 : APP_SPLASH_COMPLETE_MS;

    const dismissTimer = window.setTimeout(dismiss, waitMs + completeMs);
    return () => {
      window.clearTimeout(dismissTimer);
    };
  }, [isControlled, ready, effectiveMinimumHoldMs, prefersReducedMotion, dismiss]);

  useEffect(() => {
    if (isControlled) return;
    const timer = window.setTimeout(dismiss, holdMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [dismiss, holdMs, isControlled]);

  if (unmounted) return null;

  const pulse = prefersReducedMotion ? '' : 'animate-pulse';

  return (
    <AnimatePresence
      onExitComplete={() => {
        setUnmounted(true);
        onComplete?.();
      }}
    >
      {visible && (
        <motion.div
          key="app-launch-splash"
          role="status"
          aria-live="polite"
          aria-busy="true"
          aria-label="Prime Books is loading"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: exitMs / 1000, ease: 'easeOut' } }}
          className="fixed inset-0 z-[100] flex flex-col overflow-hidden bg-[var(--color-canvas)]"
        >
          {/* Top bar skeleton */}
          <div className="flex h-[52px] shrink-0 items-center justify-between gap-4 border-b border-slate-200/80 bg-white px-4 dark:border-white/10 dark:bg-slate-900">
            <div className="flex items-center gap-3">
              <div className={`h-8 w-8 rounded-full bg-brand-700/15 dark:bg-brand-400/20 ${pulse}`} />
              <div className={`hidden h-3.5 w-32 rounded-md bg-slate-200/90 sm:block dark:bg-white/10 ${pulse}`} />
            </div>
            <div className={`hidden h-8 w-full max-w-sm rounded-full bg-slate-100 md:block dark:bg-white/[0.06] ${pulse}`} />
            <div className="flex items-center gap-2">
              <div className={`h-8 w-16 rounded-lg bg-brand-600/20 dark:bg-brand-400/25 ${pulse}`} />
              <div className={`h-8 w-8 rounded-full bg-slate-200/80 dark:bg-white/10 ${pulse}`} />
              <div className={`h-8 w-8 rounded-full bg-slate-200/90 dark:bg-white/15 ${pulse}`} />
            </div>
          </div>

          <div className="flex min-h-0 flex-1 overflow-hidden">
            {/* Desktop sidebar rail skeleton */}
            <aside
              aria-hidden="true"
              className="hidden w-[248px] shrink-0 flex-col gap-5 bg-[var(--sidebar-bg,#08352e)] px-3 py-5 min-[1200px]:flex"
            >
              <div className="space-y-2">
                <div className={`h-2.5 w-14 rounded bg-white/15 ${pulse}`} />
                <div className={`h-8 w-full rounded-lg bg-white/12 ${pulse}`} />
                <div className={`h-8 w-5/6 rounded-lg bg-white/8 ${pulse}`} />
                <div className={`h-8 w-4/5 rounded-lg bg-white/8 ${pulse}`} />
              </div>
              <div className="space-y-2">
                <div className={`h-2.5 w-20 rounded bg-white/15 ${pulse}`} />
                {Array.from({ length: 7 }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`h-8 rounded-lg bg-white/8 ${pulse}`}
                    style={{ width: `${74 + (idx % 3) * 10}%` }}
                  />
                ))}
              </div>
            </aside>

            {/* Main workspace skeleton */}
            <main aria-hidden="true" className="min-w-0 flex-1 overflow-hidden p-4 sm:p-6 lg:p-8">
              <div className="mx-auto max-w-[1440px] space-y-5">
                {/* Page header row */}
                <div className="flex items-center justify-between gap-4">
                  <div className="space-y-2">
                    <div className={`h-6 w-52 rounded-md bg-slate-200 dark:bg-white/10 ${pulse}`} />
                    <div className={`hidden h-3 w-72 rounded bg-slate-200/70 sm:block dark:bg-white/[0.06] ${pulse}`} />
                  </div>
                  <div className="flex items-center gap-2">
                    <div className={`hidden h-8 w-24 rounded-lg bg-slate-200/80 sm:block dark:bg-white/10 ${pulse}`} />
                    <div className={`h-8 w-28 rounded-lg bg-brand-600/25 dark:bg-brand-400/25 ${pulse}`} />
                  </div>
                </div>

                {/* KPI card strip */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl bg-brand-900/90 p-5 sm:col-span-2 lg:col-span-1">
                    <div className={`h-3 w-28 rounded bg-white/25 ${pulse}`} />
                    <div className={`mt-3 h-7 w-36 rounded bg-white/30 ${pulse}`} />
                    <div className={`mt-3 h-3 w-24 rounded bg-white/15 ${pulse}`} />
                  </div>
                  {Array.from({ length: 3 }).map((_, idx) => (
                    <div
                      key={idx}
                      className="rounded-2xl border border-slate-200/80 bg-white p-5 dark:border-white/10 dark:bg-slate-900"
                    >
                      <div className={`h-3 w-24 rounded bg-slate-200/90 dark:bg-white/10 ${pulse}`} />
                      <div className={`mt-3 h-7 w-28 rounded bg-slate-200 dark:bg-white/15 ${pulse}`} />
                      <div className={`mt-3 h-3 w-20 rounded bg-slate-100 dark:bg-white/[0.06] ${pulse}`} />
                    </div>
                  ))}
                </div>

                {/* Table card skeleton */}
                <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white dark:border-white/10 dark:bg-slate-900">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 dark:border-white/[0.06]">
                    <div className={`h-8 w-48 rounded-lg bg-slate-100 dark:bg-white/[0.06] ${pulse}`} />
                    <div className={`hidden h-7 w-64 rounded-lg bg-slate-100 sm:block dark:bg-white/[0.06] ${pulse}`} />
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                    {Array.from({ length: 6 }).map((_, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-4 px-4 py-3.5">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <div className={`h-4 w-4 shrink-0 rounded bg-slate-200/80 dark:bg-white/10 ${pulse}`} />
                          <div className={`h-3.5 w-40 rounded bg-slate-200/90 dark:bg-white/10 ${pulse}`} />
                          <div className={`hidden h-3 w-24 rounded bg-slate-100 md:block dark:bg-white/[0.06] ${pulse}`} />
                        </div>
                        <div className={`h-3.5 w-20 rounded bg-slate-200/90 dark:bg-white/10 ${pulse}`} />
                        <div className={`hidden h-5 w-16 rounded-full bg-slate-100 sm:block dark:bg-white/[0.08] ${pulse}`} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </main>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default AppSplashScreen;
