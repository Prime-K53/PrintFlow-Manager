import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import {
  APP_SPLASH_COMPLETE_MS,
  APP_SPLASH_HOLD_MS,
  APP_SPLASH_REDUCED_HOLD_MS,
  APP_SPLASH_TOTAL_MS,
  AppSplashScreen,
} from './AppSplashScreen';

// motion caches its matchMedia listener on first mount, so per-test
// matchMedia stubs cannot flip useReducedMotion. Drive it via a mock instead.
const reducedMotion = vi.hoisted(() => ({ value: false }));

vi.mock('motion/react', async importOriginal => {
  const orig = await importOriginal<typeof import('motion/react')>();
  return { ...orig, useReducedMotion: () => reducedMotion.value };
});

describe('AppSplashScreen', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    reducedMotion.value = false;
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
  });

  it('renders the branded PrintFlow Manager splash screen with status semantics, progressbar, and skip button', () => {
    render(<AppSplashScreen onRevealStart={vi.fn()} />);

    const status = screen.getByRole('status', { name: 'PrintFlow Manager is loading' });
    expect(status).toBeInTheDocument();
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('PrintFlow Manager');
    expect(screen.getByRole('progressbar', { name: 'Loading workspace' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Skip loading screen' })).toBeInTheDocument();
  });

  it('auto-dismisses after the hold duration', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_HOLD_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('controlled mode: does not auto-dismiss while not ready, even past the hold', () => {
    const onRevealStart = vi.fn();
    render(<AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_TOTAL_MS * 3);
    });
    expect(onRevealStart).not.toHaveBeenCalled();
  });

  it('controlled mode: exits only after ready, the remaining minimum hold, and the settle delay', () => {
    const onRevealStart = vi.fn();
    const { rerender } = render(
      <AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />,
    );

    act(() => {
      vi.advanceTimersByTime(400);
    });
    rerender(<AppSplashScreen ready={true} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(600 + APP_SPLASH_COMPLETE_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('controlled mode: ready arriving after the minimum hold exits after the settle delay only', () => {
    const onRevealStart = vi.fn();
    const { rerender } = render(
      <AppSplashScreen ready={false} minimumHoldMs={1000} onRevealStart={onRevealStart} />,
    );

    act(() => {
      vi.advanceTimersByTime(1200);
    });
    rerender(<AppSplashScreen ready={true} minimumHoldMs={1000} onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_COMPLETE_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });

  it('uses the shortened hold for reduced-motion users', () => {
    reducedMotion.value = true;
    const onRevealStart = vi.fn();
    render(<AppSplashScreen onRevealStart={onRevealStart} />);

    act(() => {
      vi.advanceTimersByTime(APP_SPLASH_REDUCED_HOLD_MS - 1);
    });
    expect(onRevealStart).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onRevealStart).toHaveBeenCalledTimes(1);
  });
});
