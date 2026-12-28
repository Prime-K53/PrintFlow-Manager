import React from 'react';
import { motion } from 'motion/react';

export interface PrimeBooksLogoProps {
  /** Render immediately in final resting state when the user prefers reduced motion. */
  reducedMotion?: boolean;
  /** Optional wrapper class name. */
  className?: string;
  /** Surface tone — dark renders ivory/emerald/gold on deep pine; light keeps classic petrol teal on white. */
  variant?: 'dark' | 'light';
}

const TEAL = '#07414C';
const TEAL_LIGHT = '#0F6A5D';
const TEAL_GLOW = '#2EA493';
const AMBER = '#EE9800';
const AMBER_BRIGHT = '#F7B93E';
const AMBER_DEEP = '#D98200';
const EASE_OUT_EXPO: [number, number, number, number] = [0.16, 1, 0.3, 1];
const EASE_DRAW: [number, number, number, number] = [0.22, 1, 0.36, 1];

const LEDGER_LINES = [
  'M 122 86 C 145 81, 168 83, 186 91',
  'M 120 103 C 143 98, 166 100, 184 108',
  'M 118 120 C 141 115, 164 117, 182 125',
  'M 116 137 C 139 132, 162 134, 180 142',
];

const CHART_BARS = [
  { x: 229, y: 120, width: 10, height: 21, delay: 0.72 },
  { x: 244, y: 112, width: 10, height: 29, delay: 0.79 },
  { x: 259, y: 102, width: 10, height: 39, delay: 0.86 },
  { x: 274, y: 91, width: 10, height: 50, delay: 0.93 },
];

const PRIME_PREFIX = 'Pr';
const PRIME_SUFFIX = 'me';
const BOOKS_TEXT = 'Books';

/**
 * Choreographed Prime Books emblem and wordmark reveal:
 * 1. Central spine beam ignites and registration orbit draws around the stage.
 * 2. Open ledger pages unfold symmetrically from the spine (teal left, gold right).
 * 3. Outer cover wings and sweeping crescent arc wrap around with a light stroke.
 * 4. Ledger lines write sequentially on the left; growth bars and arrow rise on the right.
 * 5. Masked letter-by-letter "Prime Books" typography rises with the crowned book "i".
 * 6. Flanking amber hairlines expand outward framing "Printing Financial System".
 *
 * Uses compositor-safe transforms, opacity, and SVG pathLength only.
 */
export const PrimeBooksLogo: React.FC<PrimeBooksLogoProps> = ({
  reducedMotion = false,
  className = '',
  variant = 'dark',
}) => {
  const instant = reducedMotion;
  const isDark = variant === 'dark';

  const wordmarkPrimaryColor = isDark ? '#F2F8F6' : TEAL;
  const wordmarkAccentColor = isDark ? AMBER_BRIGHT : AMBER;
  const taglineColor = isDark ? '#CBE0DC' : TEAL;
  const ringStroke = isDark ? 'rgba(247, 185, 62, 0.24)' : 'rgba(7, 65, 76, 0.14)';
  const ringAccent = isDark ? 'rgba(46, 164, 147, 0.34)' : 'rgba(238, 152, 0, 0.26)';
  const miniTeal = isDark ? TEAL_GLOW : TEAL;

  return (
    <div className={`flex flex-col items-center text-center select-none ${className}`}>
      {/* Emblem stage with rotating precision registration rings */}
      <div className="relative flex w-full max-w-[330px] items-center justify-center sm:max-w-[390px]">
        {/* Soft radiant glow breathing behind the emblem */}
        <motion.div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-10 inset-y-4 rounded-full"
          style={{
            background: isDark
              ? 'radial-gradient(ellipse at center, rgba(46, 164, 147, 0.28) 0%, rgba(238, 152, 0, 0.08) 46%, transparent 72%)'
              : 'radial-gradient(ellipse at center, rgba(14, 98, 87, 0.12) 0%, transparent 70%)',
            filter: 'blur(22px)',
          }}
          initial={instant ? { opacity: 0.75, scale: 1 } : { opacity: 0, scale: 0.65 }}
          animate={
            instant
              ? { opacity: 0.75, scale: 1 }
              : { opacity: [0, 0.9, 0.68, 0.9], scale: [0.65, 1.08, 0.98, 1.06] }
          }
          transition={
            instant
              ? { duration: 0 }
              : {
                  duration: 3.4,
                  times: [0, 0.28, 0.64, 1],
                  repeat: Infinity,
                  repeatType: 'mirror',
                  ease: 'easeInOut',
                }
          }
        />

        {/* Subtle geometric print registration ring framing the book */}
        <svg
          viewBox="0 0 420 206"
          className="relative z-10 h-auto w-full overflow-visible"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id="pb-teal-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={isDark ? '#1A8C7B' : TEAL_LIGHT} />
              <stop offset="100%" stopColor={isDark ? '#0A5147' : TEAL} />
            </linearGradient>
            <linearGradient id="pb-amber-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor={AMBER_BRIGHT} />
              <stop offset="100%" stopColor={AMBER_DEEP} />
            </linearGradient>
            <linearGradient id="pb-spine-glow" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor={AMBER_BRIGHT} stopOpacity="0" />
              <stop offset="50%" stopColor={AMBER_BRIGHT} stopOpacity="0.95" />
              <stop offset="100%" stopColor={TEAL_GLOW} stopOpacity="0" />
            </linearGradient>
            <linearGradient id="pb-sheen-grad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0" />
              <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0" />
            </linearGradient>
            <clipPath id="pb-emblem-clip">
              <path d="M 103 141 C 138 133, 174 140, 201 163 L 198 76 C 172 52, 138 42, 107 49 Z" />
              <path d="M 208 163 C 236 140, 272 133, 307 141 L 301 49 C 270 42, 236 52, 211 76 Z" />
            </clipPath>
          </defs>

          {/* Outer precision registration ring drawing around the mark */}
          <motion.ellipse
            cx="210"
            cy="104"
            rx="168"
            ry="88"
            fill="none"
            stroke={ringStroke}
            strokeWidth="1"
            strokeDasharray="6 6"
            initial={instant ? { pathLength: 1, opacity: 1 } : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 1.0, delay: instant ? 0 : 0.1, ease: EASE_DRAW }}
          />
          {!instant && (
            <motion.circle
              cx="210"
              cy="104"
              r="98"
              fill="none"
              stroke={ringAccent}
              strokeWidth="1"
              strokeDasharray="24 220"
              style={{ transformOrigin: '210px 104px' }}
              initial={{ opacity: 0, rotate: 0 }}
              animate={{ opacity: [0, 0.9, 0.65], rotate: 360 }}
              transition={{
                opacity: { duration: 0.7, delay: 0.25 },
                rotate: { duration: 12, repeat: Infinity, ease: 'linear' },
              }}
            />
          )}

          {/* Stage 1: vertical golden spine beam */}
          {!instant && (
            <motion.line
              x1="205"
              y1="42"
              x2="205"
              y2="176"
              stroke="url(#pb-spine-glow)"
              strokeWidth="3"
              strokeLinecap="round"
              initial={{ scaleY: 0, opacity: 0 }}
              animate={{ scaleY: [0, 1, 0.85, 0], opacity: [0, 1, 0.6, 0] }}
              style={{ transformOrigin: '205px 160px' }}
              transition={{ duration: 0.9, times: [0, 0.35, 0.7, 1], ease: EASE_OUT_EXPO }}
            />
          )}

          {/* Outer amber book back cover jacket (left & right wings) */}
          <motion.path
            d="M 86 149 L 94 56 L 106 53 L 98 143 Z"
            fill="url(#pb-amber-grad)"
            initial={instant ? { opacity: 1, x: 0 } : { opacity: 0, x: 14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: instant ? 0 : 0.28, ease: EASE_OUT_EXPO }}
          />
          <motion.path
            d="M 326 143 L 312 52 L 300 55 L 312 138 Z"
            fill="url(#pb-amber-grad)"
            initial={instant ? { opacity: 1, x: 0 } : { opacity: 0, x: -14 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.45, delay: instant ? 0 : 0.28, ease: EASE_OUT_EXPO }}
          />

          {/* Lower amber spine wing swooping right */}
          <motion.path
            d="M 205 170 C 242 152, 286 146, 336 150 C 318 134, 294 128, 266 130 L 210 156 Z"
            fill="url(#pb-amber-grad)"
            initial={instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.82 }}
            animate={{ opacity: 1, scale: 1 }}
            style={{ transformOrigin: '215px 158px' }}
            transition={{ duration: 0.52, delay: instant ? 0 : 0.38, ease: EASE_OUT_EXPO }}
          />

          {/* Stage 2: Left open page (luminous teal) unfolding from spine */}
          <motion.g
            style={{ transformOrigin: '201px 160px' }}
            initial={
              instant
                ? { opacity: 1, scaleX: 1, rotate: 0, y: 0 }
                : { opacity: 0, scaleX: 0.05, rotate: 16, y: 6 }
            }
            animate={{ opacity: 1, scaleX: 1, rotate: 0, y: 0 }}
            transition={{ duration: 0.58, delay: instant ? 0 : 0.08, ease: EASE_OUT_EXPO }}
          >
            <path
              d="M 103 141 C 138 133, 174 140, 201 163 L 198 76 C 172 52, 138 42, 107 49 Z"
              fill="url(#pb-teal-grad)"
            />
            <path
              d="M 192 78 C 194 105, 196 131, 198 156"
              stroke="rgba(255,255,255,0.28)"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
          </motion.g>

          {/* Stage 2: Right open page (warm amber gold) unfolding from spine */}
          <motion.g
            style={{ transformOrigin: '208px 160px' }}
            initial={
              instant
                ? { opacity: 1, scaleX: 1, rotate: 0, y: 0 }
                : { opacity: 0, scaleX: 0.05, rotate: -16, y: 6 }
            }
            animate={{ opacity: 1, scaleX: 1, rotate: 0, y: 0 }}
            transition={{ duration: 0.58, delay: instant ? 0 : 0.12, ease: EASE_OUT_EXPO }}
          >
            <path
              d="M 208 163 C 236 140, 272 133, 307 141 L 301 49 C 270 42, 236 52, 211 76 Z"
              fill="url(#pb-amber-grad)"
            />
            <path
              d="M 217 78 C 215 105, 213 131, 211 156"
              stroke="rgba(255,255,255,0.34)"
              strokeWidth="2"
              strokeLinecap="round"
              fill="none"
            />
          </motion.g>

          {/* Subtle diagonal specular sheen passing over the opened pages */}
          {!instant && (
            <g clipPath="url(#pb-emblem-clip)">
              <motion.rect
                x="40"
                y="20"
                width="62"
                height="180"
                fill="url(#pb-sheen-grad)"
                style={{ transformOrigin: '210px 110px', transform: 'skewX(-18deg)' }}
                initial={{ x: -120, opacity: 0 }}
                animate={{ x: [0, 320], opacity: [0, 1, 0] }}
                transition={{
                  duration: 1.05,
                  delay: 1.25,
                  times: [0, 0.5, 1],
                  ease: EASE_DRAW,
                }}
              />
            </g>
          )}

          {/* Secondary thin teal rim peeking along right outer edge */}
          <motion.path
            d="M 307 58 C 316 86, 323 116, 327 142 C 331 143, 336 146, 340 150 C 334 114, 326 82, 315 55 Z"
            fill={isDark ? '#1A8C7B' : TEAL}
            initial={instant ? { opacity: 1 } : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.36, delay: instant ? 0 : 0.44 }}
          />

          {/* Dynamic sweeping teal crescent swoosh wrapping under spine & up over right */}
          <motion.path
            d="M 56 156 C 122 184, 240 189, 322 150 C 384 121, 391 54, 318 22 C 369 57, 361 112, 309 140 C 238 178, 128 178, 56 156 Z"
            fill={isDark ? TEAL_GLOW : 'url(#pb-teal-grad)'}
            initial={instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.86 }}
            animate={{ opacity: 1, scale: 1 }}
            style={{ transformOrigin: '218px 140px' }}
            transition={{ duration: 0.65, delay: instant ? 0 : 0.34, ease: EASE_OUT_EXPO }}
          />
          {!instant && (
            <motion.path
              d="M 60 157 C 130 183, 244 185, 320 147 C 374 119, 378 59, 322 26"
              stroke="rgba(255,255,255,0.68)"
              strokeWidth="2.4"
              strokeLinecap="round"
              fill="none"
              initial={{ pathLength: 0, opacity: 0 }}
              animate={{ pathLength: [0, 1, 1], opacity: [0, 0.95, 0] }}
              transition={{
                duration: 0.95,
                delay: 0.38,
                times: [0, 0.65, 1],
                ease: EASE_DRAW,
              }}
            />
          )}

          {/* Stage 3: Left page ledger lines writing sequentially */}
          {LEDGER_LINES.map((d, idx) => (
            <motion.path
              key={d}
              d={d}
              stroke="#FFFFFF"
              strokeWidth="5.2"
              strokeLinecap="round"
              fill="none"
              initial={instant ? { pathLength: 1, opacity: 0.96 } : { pathLength: 0, opacity: 0 }}
              animate={{ pathLength: 1, opacity: 0.96 }}
              transition={{
                duration: 0.38,
                delay: instant ? 0 : 0.56 + idx * 0.075,
                ease: EASE_DRAW,
              }}
            />
          ))}

          {/* Stage 3: Right page bar chart rising with crisp elastic settle */}
          {CHART_BARS.map(bar => (
            <motion.rect
              key={bar.x}
              x={bar.x}
              y={bar.y}
              width={bar.width}
              height={bar.height}
              rx="2"
              fill="#FFFFFF"
              style={{ transformOrigin: `${bar.x + bar.width / 2}px ${bar.y + bar.height}px` }}
              initial={instant ? { scaleY: 1, opacity: 1 } : { scaleY: 0, opacity: 0 }}
              animate={{ scaleY: 1, opacity: 1 }}
              transition={{
                duration: 0.44,
                delay: instant ? 0 : bar.delay,
                ease: EASE_OUT_EXPO,
              }}
            />
          ))}

          {/* Curved growth arrow sweeping upward across the bars */}
          <motion.path
            d="M 225 110 C 245 104, 261 92, 276 74"
            stroke="#FFFFFF"
            strokeWidth="5"
            strokeLinecap="round"
            fill="none"
            initial={instant ? { pathLength: 1, opacity: 1 } : { pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{ duration: 0.45, delay: instant ? 0 : 0.88, ease: EASE_DRAW }}
          />
          <motion.path
            d="M 264 74 L 281 67 L 279 86 Z"
            fill="#FFFFFF"
            initial={instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.35 }}
            animate={{ opacity: 1, scale: 1 }}
            style={{ transformOrigin: '275px 74px' }}
            transition={{ duration: 0.28, delay: instant ? 0 : 1.18, ease: EASE_OUT_EXPO }}
          />
        </svg>
      </div>

      {/* Stage 4: Masked kinetic wordmark reveal */}
      <h1
        aria-label="Prime Books"
        className="mt-1 flex items-baseline justify-center font-extrabold leading-[1.08] tracking-[-0.03em] text-[2.7rem] sm:text-[3.7rem]"
        style={{ fontFamily: "'Plus Jakarta Sans', var(--font-sans)" }}
      >
        <span className="inline-flex items-baseline" style={{ color: wordmarkPrimaryColor }}>
          {PRIME_PREFIX.split('').map((ch, idx) => (
            <span key={`pr-${idx}`} className="inline-block overflow-hidden pb-1">
              <motion.span
                aria-hidden="true"
                initial={instant ? { opacity: 1, y: '0%' } : { opacity: 0, y: '105%' }}
                animate={{ opacity: 1, y: '0%' }}
                transition={{
                  duration: 0.46,
                  delay: instant ? 0 : 0.92 + idx * 0.055,
                  ease: EASE_OUT_EXPO,
                }}
                className="inline-block"
              >
                {ch}
              </motion.span>
            </span>
          ))}

          {/* Dotless "ı" crowned by the miniature two-tone open book */}
          <motion.span
            aria-hidden="true"
            initial={instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.46, delay: instant ? 0 : 1.03, ease: EASE_OUT_EXPO }}
            className="relative inline-flex flex-col items-center"
          >
            <motion.svg
              viewBox="0 0 36 22"
              aria-hidden="true"
              className="absolute -top-[0.09em] left-1/2 h-[0.42em] w-[0.68em] -translate-x-1/2 overflow-visible"
              initial={instant ? { opacity: 1, scale: 1, y: 0 } : { opacity: 0, scale: 0.35, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ duration: 0.44, delay: instant ? 0 : 1.28, ease: EASE_OUT_EXPO }}
            >
              <path d="M 3 16 L 17 20 L 17 6 L 5 2 Z" fill={wordmarkAccentColor} />
              <path d="M 33 16 L 19 20 L 19 6 L 31 2 Z" fill={wordmarkAccentColor} />
              <path d="M 1 17 L 3 6 L 5 6 L 3 15 Z" fill={miniTeal} />
              <path d="M 35 17 L 33 6 L 31 6 L 33 15 Z" fill={miniTeal} />
            </motion.svg>
            <span>{'\u0131'}</span>
          </motion.span>

          {PRIME_SUFFIX.split('').map((ch, idx) => (
            <span key={`me-${idx}`} className="inline-block overflow-hidden pb-1">
              <motion.span
                aria-hidden="true"
                initial={instant ? { opacity: 1, y: '0%' } : { opacity: 0, y: '105%' }}
                animate={{ opacity: 1, y: '0%' }}
                transition={{
                  duration: 0.46,
                  delay: instant ? 0 : 1.09 + idx * 0.055,
                  ease: EASE_OUT_EXPO,
                }}
                className="inline-block"
              >
                {ch}
              </motion.span>
            </span>
          ))}
        </span>

        <span className="inline-flex items-baseline ml-[0.22em]" style={{ color: wordmarkAccentColor }}>
          {BOOKS_TEXT.split('').map((ch, idx) => (
            <span key={`bk-${idx}`} className="inline-block overflow-hidden pb-1">
              <motion.span
                aria-hidden="true"
                initial={instant ? { opacity: 1, y: '0%' } : { opacity: 0, y: '105%' }}
                animate={{ opacity: 1, y: '0%' }}
                transition={{
                  duration: 0.46,
                  delay: instant ? 0 : 1.2 + idx * 0.055,
                  ease: EASE_OUT_EXPO,
                }}
                className="inline-block"
              >
                {ch}
              </motion.span>
            </span>
          ))}
        </span>
      </h1>

      {/* Stage 5: Symmetrical amber rules + "Printing Financial System" tagline */}
      <div className="mt-1.5 flex w-full max-w-[360px] items-center justify-center gap-3 sm:max-w-[430px]">
        <motion.span
          aria-hidden="true"
          className="h-[2px] flex-1 origin-right rounded-full"
          style={{
            background: isDark
              ? `linear-gradient(90deg, transparent 0%, ${AMBER_BRIGHT} 100%)`
              : AMBER,
          }}
          initial={instant ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 1 }}
          transition={{ duration: 0.5, delay: instant ? 0 : 1.56, ease: EASE_OUT_EXPO }}
        />
        <motion.p
          initial={instant ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.46, delay: instant ? 0 : 1.5, ease: EASE_OUT_EXPO }}
          className="whitespace-nowrap shrink-0 text-[0.9rem] font-semibold italic tracking-[0.02em] sm:text-[1.12rem]"
          style={{ color: taglineColor, fontFamily: "'Plus Jakarta Sans', var(--font-sans)" }}
        >
          Printing Financial System
        </motion.p>
        <motion.span
          aria-hidden="true"
          className="h-[2px] flex-1 origin-left rounded-full"
          style={{
            background: isDark
              ? `linear-gradient(270deg, transparent 0%, ${AMBER_BRIGHT} 100%)`
              : AMBER,
          }}
          initial={instant ? { scaleX: 1, opacity: 1 } : { scaleX: 0, opacity: 0 }}
          animate={{ scaleX: 1, opacity: 1 }}
          transition={{ duration: 0.5, delay: instant ? 0 : 1.56, ease: EASE_OUT_EXPO }}
        />
      </div>
    </div>
  );
};

export default PrimeBooksLogo;
