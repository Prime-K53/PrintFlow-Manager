import React, { useCallback, useEffect, useRef, useState } from 'react';

/** Total on-screen time, including the exit transition. */
export const SPLASH_DURATION_MS = 2200;
/** Exit transition length before unmount. */
export const SPLASH_EXIT_MS = 400;
/** Shortened total for users who prefer reduced motion. */
export const SPLASH_REDUCED_MOTION_MS = 600;

interface SplashTimings {
  reducedMotion: boolean;
  exitMs: number;
  totalMs: number;
  holdMs: number;
}

function resolveTimings(durationMs: number): SplashTimings {
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const exitMs = reducedMotion ? 150 : SPLASH_EXIT_MS;
  const totalMs = reducedMotion ? Math.min(durationMs, SPLASH_REDUCED_MOTION_MS) : durationMs;
  return { reducedMotion, exitMs, totalMs, holdMs: Math.max(0, totalMs - exitMs) };
}

export interface SplashScreenProps {
  /** Total visible time in ms, exit transition included. */
  durationMs?: number;
  /** Called once the exit transition has completed. */
  onFinished?: () => void;
}

/**
 * Branded PrintFlow Manager splash overlay.
 * Clicking or pressing Escape skips to the exit transition.
 */
export const SplashScreen: React.FC<SplashScreenProps> = ({
  durationMs = SPLASH_DURATION_MS,
  onFinished,
}) => {
  const [timings] = useState<SplashTimings>(() => resolveTimings(durationMs));
  const [exiting, setExiting] = useState(false);
  const finishedRef = useRef(false);
  const finishTimerRef = useRef<number | null>(null);

  const finish = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    onFinished?.();
  }, [onFinished]);

  const startExit = useCallback(() => {
    setExiting(prev => {
      if (prev) return prev;
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = window.setTimeout(finish, timings.exitMs);
      return true;
    });
  }, [finish, timings.exitMs]);

  useEffect(() => {
    const holdTimer = window.setTimeout(startExit, timings.holdMs);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') startExit();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(holdTimer);
      if (finishTimerRef.current !== null) window.clearTimeout(finishTimerRef.current);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [startExit, timings.holdMs]);

  return (
    <div
      className={`fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-[#0a3d35] via-[#072d27] to-[#051f1b] px-6 text-white transition-opacity duration-300 select-none ${
        exiting ? 'opacity-0' : 'opacity-100'
      }`}
      data-state={exiting ? 'exiting' : 'visible'}
      role="status"
      aria-label="PrintFlow Manager is loading"
      aria-hidden={exiting || undefined}
      onClick={startExit}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-28 left-1/2 h-[32rem] w-[54rem] -translate-x-1/2 rounded-full bg-[#1a8c7b]/25 blur-[100px]"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 right-[12%] h-[22rem] w-[30rem] rounded-full bg-[#d99a38]/18 blur-[95px]"
      />

      <div className="relative z-10 flex max-w-md flex-col items-center text-center">
        <span className="brand-mark mb-5 !h-16 !w-16 !rounded-2xl !text-lg shadow-[0_18px_40px_-14px_rgba(0,0,0,0.5)]">
          PF
        </span>

        <h1 className="font-serif text-[32px] font-normal leading-tight tracking-[-0.01em] text-[#f4faf8] sm:text-[36px]">
          PrintFlow <span className="text-[#f0c472]">Manager</span>
        </h1>

        <div className="my-3.5 flex items-center gap-2.5" aria-hidden="true">
          <span className="h-px w-10 bg-gradient-to-r from-transparent to-[#f0c472]/70" />
          <span className="h-1.5 w-1.5 rotate-45 bg-[#f0c472]" />
          <span className="h-px w-10 bg-gradient-to-l from-transparent to-[#f0c472]/70" />
        </div>

        <p className="text-[13px] font-medium tracking-[0.06em] text-[#cbe0dc]">
          Print Production &amp; Financial Management
        </p>

        <div className="mt-8 w-56 sm:w-64">
          <div
            className="h-[3px] w-full overflow-hidden rounded-full bg-white/12"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label="Loading workspace"
          >
            <div className="h-full w-full rounded-full bg-gradient-to-r from-[#2ea493] via-[#5ad0be] to-[#f0c472]" />
          </div>
          <p className="mt-2.5 text-[11.5px] font-medium tracking-[0.04em] text-[#9ec0ba]">
            Preparing your workspace
          </p>
        </div>
      </div>
    </div>
  );
};

export default SplashScreen;
