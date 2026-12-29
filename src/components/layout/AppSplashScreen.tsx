import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export interface AppSplashScreenProps {
  /** Called once the splash exit transition begins so the underlying app can settle in. */
  onRevealStart?: () => void;
  /** Called after the exit animation completes and the splash unmounts. */
  onComplete?: () => void;
  /**
   * Controlled dismissal. When provided, the splash holds until `ready` is
   * true and `minimumHoldMs` has elapsed since mount, then exits cleanly.
   * Omit (`undefined`) for the timer-driven boot splash.
   */
  ready?: boolean;
  /** Minimum on-screen time in controlled mode before the exit may begin. */
  minimumHoldMs?: number;
}

/**
 * Total on-screen time on initial boot, exit transition included.
 */
export const APP_SPLASH_TOTAL_MS = 1600;
/** Exit transition length before unmount. */
export const APP_SPLASH_EXIT_MS = 280;
/** Visible hold before the boot exit transition starts. */
export const APP_SPLASH_HOLD_MS = APP_SPLASH_TOTAL_MS - APP_SPLASH_EXIT_MS;
/** Shortened timings for users who prefer reduced motion. */
export const APP_SPLASH_REDUCED_HOLD_MS = 450;
export const APP_SPLASH_REDUCED_EXIT_MS = 120;
/**
 * Controlled mode: brief settle delay once `ready` arrives before exiting.
 */
export const APP_SPLASH_COMPLETE_MS = 80;
/**
 * Controlled workspace phase minimum hold after login so the dashboard appears
 * promptly as soon as data is ready.
 */
export const APP_SPLASH_WORKSPACE_MIN_HOLD_MS = 220;

/**
 * Branded PrintFlow Manager splash screen: deep pine surface with ambient teal
 * and warm amber illumination, a geometric print-registration PF emblem,
 * serif/display wordmark, and a smooth progress hairline. Click or press Escape
 * to skip directly into the app.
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        dismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss]);

  if (unmounted) return null;

  const progressDurationSec = prefersReducedMotion
    ? 0.01
    : Math.max(0.45, effectiveMinimumHoldMs / 1000);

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
          aria-label="PrintFlow Manager is loading"
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{
            opacity: 0,
            scale: prefersReducedMotion ? 1 : 1.02,
            transition: { duration: exitMs / 1000, ease: [0.16, 1, 0.3, 1] },
          }}
          className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#0a3d35] via-[#072d27] to-[#051f1b] px-6 text-white select-none"
        >
          {/* Ambient radial light */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-28 left-1/2 h-[32rem] w-[54rem] -translate-x-1/2 rounded-full bg-[#1a8c7b]/25 blur-[100px]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-24 right-[12%] h-[22rem] w-[30rem] rounded-full bg-[#d99a38]/18 blur-[95px]"
          />

          {/* Subtle print-registration grid frame */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-6 rounded-3xl border border-white/[0.06] sm:inset-10"
          />

          {/* Brand centerpiece */}
          <div className="relative z-10 flex max-w-md flex-col items-center text-center">
            {/* Emblem */}
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.88, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: prefersReducedMotion ? 0.01 : 0.45, ease: [0.16, 1, 0.3, 1] }}
              className="relative mb-6 flex h-20 w-20 items-center justify-center"
            >
              {!prefersReducedMotion && (
                <motion.span
                  aria-hidden="true"
                  className="absolute -inset-2 rounded-[26px] border border-[#f0c472]/30"
                  initial={{ opacity: 0.25, scale: 0.94 }}
                  animate={{ opacity: [0.2, 0.55, 0.2], scale: [0.95, 1.04, 0.95] }}
                  transition={{ duration: 2.2, repeat: Infinity, ease: 'easeInOut' }}
                />
              )}
              <div className="relative flex h-20 w-20 items-center justify-center rounded-3xl border border-white/15 bg-gradient-to-br from-[#137a6c] via-[#0d5c52] to-[#08352e] shadow-[0_20px_48px_-14px_rgba(0,0,0,0.55)]">
                <svg
                  viewBox="0 0 64 64"
                  className="h-11 w-11"
                  fill="none"
                  aria-hidden="true"
                >
                  {/* Layered printed sheets representing PrintFlow */}
                  <rect x="14" y="10" width="32" height="40" rx="5" fill="rgba(255,255,255,0.18)" />
                  <rect x="18" y="14" width="32" height="40" rx="5" fill="#FEFDFB" />
                  <path d="M40 14l10 10h-7a3 3 0 0 1-3-3v-7z" fill="#b4ddd7" />
                  <rect x="24" y="29" width="19" height="4" rx="2" fill="#0e6257" />
                  <rect x="24" y="37" width="13" height="4" rx="2" fill="#0e6257" opacity="0.72" />
                  <rect x="24" y="45" width="17" height="4" rx="2" fill="#d99a38" />
                </svg>
              </div>
            </motion.div>

            {/* Wordmark */}
            <motion.h1
              initial={prefersReducedMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: prefersReducedMotion ? 0.01 : 0.45,
                delay: prefersReducedMotion ? 0 : 0.08,
                ease: [0.16, 1, 0.3, 1],
              }}
              className="font-serif text-[32px] font-normal leading-tight tracking-[-0.01em] text-[#f4faf8] sm:text-[38px]"
              style={{ textWrap: 'balance' }}
            >
              PrintFlow <span className="text-[#f0c472]">Manager</span>
            </motion.h1>

            {/* Divider */}
            <motion.div
              aria-hidden="true"
              initial={prefersReducedMotion ? false : { opacity: 0, scaleX: 0.3 }}
              animate={{ opacity: 1, scaleX: 1 }}
              transition={{
                duration: prefersReducedMotion ? 0.01 : 0.42,
                delay: prefersReducedMotion ? 0 : 0.14,
                ease: [0.16, 1, 0.3, 1],
              }}
              className="my-3.5 flex items-center gap-2.5"
            >
              <span className="h-px w-10 bg-gradient-to-r from-transparent to-[#f0c472]/70" />
              <span className="h-1.5 w-1.5 rotate-45 bg-[#f0c472]" />
              <span className="h-px w-10 bg-gradient-to-l from-transparent to-[#f0c472]/70" />
            </motion.div>

            {/* Tagline */}
            <motion.p
              initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: prefersReducedMotion ? 0.01 : 0.4,
                delay: prefersReducedMotion ? 0 : 0.18,
                ease: [0.16, 1, 0.3, 1],
              }}
              className="text-[13px] font-medium tracking-[0.06em] text-[#cbe0dc] sm:text-[13.5px]"
            >
              Print Production &amp; Financial Management
            </motion.p>

            {/* Progress bar */}
            <motion.div
              initial={prefersReducedMotion ? false : { opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{
                duration: prefersReducedMotion ? 0.01 : 0.3,
                delay: prefersReducedMotion ? 0 : 0.22,
              }}
              className="mt-8 flex w-56 flex-col items-center gap-2.5 sm:w-64"
            >
              <div
                className="h-[3px] w-full overflow-hidden rounded-full bg-white/12"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Loading workspace"
              >
                <motion.div
                  className="h-full w-full origin-left rounded-full bg-gradient-to-r from-[#2ea493] via-[#5ad0be] to-[#f0c472]"
                  initial={{ scaleX: prefersReducedMotion ? 1 : 0.08 }}
                  animate={{ scaleX: ready ? 1 : 0.86 }}
                  transition={{
                    duration: ready ? 0.18 : progressDurationSec,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                />
              </div>
              <span className="text-[11.5px] font-medium tracking-[0.04em] text-[#9ec0ba]">
                {ready ? 'Opening workspace…' : 'Preparing PrintFlow Manager…'}
              </span>
            </motion.div>
          </div>

          {/* Discrete skip control */}
          <button
            type="button"
            onClick={dismiss}
            aria-label="Skip loading screen"
            className="absolute right-6 bottom-6 z-20 rounded-lg border border-white/15 bg-white/[0.06] px-3.5 py-1.5 text-[12px] font-medium text-[#cbe0dc] backdrop-blur-sm transition-colors hover:border-white/25 hover:bg-white/[0.12] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#f0c472]/60 sm:right-8 sm:bottom-8"
          >
            Skip
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export default AppSplashScreen;
