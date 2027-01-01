import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { EASE_OUT_EXPO, isTestEnvironment, MOTION_DURATIONS } from './motionTokens';

export interface PageTransitionProps {
  /** Unique identifier for the current ERP module or sub-tab. */
  viewKey: string;
  children: React.ReactNode;
  className?: string;
  /** Subtle vertical travel in pixels on entry (defaults to 10px). */
  yOffset?: number;
}

/**
 * Seamless module and tab viewport transition.
 *
 * Uses `opacity + translateY + subtle scale` (~360ms enter / 180ms exit) so
 * switching modules never flashes a blank screen and preserves inner routing.
 */
export const PageTransition: React.FC<PageTransitionProps> = ({
  viewKey,
  children,
  className = '',
  yOffset = 10,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const skipAnimation = Boolean(prefersReducedMotion) || isTestEnvironment();

  if (skipAnimation) {
    return (
      <div key={viewKey} className={className} data-page-transition={viewKey}>
        {children}
      </div>
    );
  }

  return (
    <motion.div
      key={viewKey}
      data-page-transition={viewKey}
      initial={{ opacity: 0, y: yOffset, scale: 0.994 }}
      animate={{
        opacity: 1,
        y: 0,
        scale: 1,
        transition: {
          duration: MOTION_DURATIONS.pageEnter,
          ease: EASE_OUT_EXPO,
        },
      }}
      className={className}
      style={{ willChange: 'transform, opacity' }}
    >
      {children}
    </motion.div>
  );
};
