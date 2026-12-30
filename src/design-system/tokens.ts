/**
 * Prime Printing ERP — Unified Design System Tokens
 * -----------------------------------------------------------------------------
 * Single source of truth mirrored by src/styles/tokens.css.
 * Governs typography (Inter + JetBrains Mono), Prime Forest Teal brand color,
 * unified teal-tinted neutral ramp, WCAG AA semantic statuses, 4px spacing scale,
 * two card densities (12px compact / 16px standard), and 1440px page measure.
 */

export const DESIGN_TOKENS = {
  version: '2026.2',
  name: 'Prime Printing ERP Design System',

  typography: {
    fontFamily: {
      sans: "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
      mono: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
    },
    /** Six named type-scale steps (12, 13, 14, 16, 20, 24px). */
    scale: {
      xs: { fontSize: '0.75rem', lineHeight: 1.4, fontWeight: 500 }, // 12px — labels, table headers, captions
      sm: { fontSize: '0.8125rem', lineHeight: 1.45, fontWeight: 400 }, // 13px — compact UI & table cells
      base: { fontSize: '0.875rem', lineHeight: 1.5, fontWeight: 400 }, // 14px — body & desktop inputs
      lg: { fontSize: '1rem', lineHeight: 1.4, fontWeight: 600, tracking: '-0.01em' }, // 16px — section & modal titles, touch inputs
      xl: { fontSize: '1.25rem', lineHeight: 1.3, fontWeight: 600, tracking: '-0.02em' }, // 20px — subpage titles & KPI totals
      '2xl': { fontSize: '1.5rem', lineHeight: 1.2, fontWeight: 600, tracking: '-0.02em' }, // 24px — primary page titles
    },
    /** Allowed weights: 400–700 for sans, 400–600 for mono. */
    weights: {
      body: 400,
      label: 500,
      heading: 600,
      emphasis: 700,
      monoMax: 600,
    },
    numericVariant: 'tabular-nums',
  },

  color: {
    /** Brand: Prime Forest Teal (AA >= 6.2:1 with white text on 600). */
    brand: {
      50: '#eef7f6',
      100: '#d3ece9',
      200: '#a6d9d3',
      300: '#72c0b7',
      400: '#3fa294',
      500: '#1f8577',
      600: '#146b60',
      700: '#0f544c',
      800: '#0b3e39',
      900: '#082e2a',
      950: '#062f2b',
    },
    /** Secondary accent: Prime Gold (single value per theme). */
    gold: {
      100: '#fbead0',
      300: '#eec27a',
      500: '#d99a3f', // light theme
      dark: '#f0b35c', // dark theme
      600: '#a16207', // AA text on light backgrounds
    },
    /** One unified teal-tinted neutral ramp (mapped to --color-slate-* in CSS). */
    neutral: {
      50: '#f6f9f8',
      100: '#eef4f2',
      200: '#e3ebe8',
      300: '#cdd9d5',
      400: '#758783', // icons / disabled / placeholders only
      500: '#526460', // >= 5.8:1 on canvas, >= 6.2:1 on white
      600: '#445753',
      700: '#314440',
      800: '#1f302c',
      900: '#172b27',
      950: '#0c1614',
    },
    /** WCAG AA >= 4.5:1 semantic status palette (info distinct from brand teal). */
    semantic: {
      neutral: { lightText: '#445753', lightBg: '#eef4f2', lightFill: '#526460', darkText: '#cbd5e1' },
      info: { lightText: '#0369a1', lightBg: '#f0f9ff', lightFill: '#0284c7', darkText: '#7dd3fc' },
      success: { lightText: '#047857', lightBg: '#ecfdf5', lightFill: '#059669', darkText: '#6ee7b7' },
      warning: { lightText: '#b45309', lightBg: '#fffbeb', lightFill: '#d97706', darkText: '#fcd34d' },
      danger: { lightText: '#be123c', lightBg: '#fff1f2', lightFill: '#e11d48', darkText: '#fda4af' },
      purple: { lightText: '#6d28d9', lightBg: '#f5f3ff', lightFill: '#7c3aed', darkText: '#c4b5fd' },
    },
    themes: ['slate', 'classic', 'midnight'] as const,
  },

  spacing: {
    /** Strict 4px-based scale: 4, 8, 12, 16, 24, 32px. */
    baseUnitPx: 4,
    scalePx: [4, 8, 12, 16, 24, 32] as const,
    pagePadding: 'px-[var(--page-pad-x)] py-[var(--page-pad-y)]',
    pageMaxWidth: 'max-w-[1440px] mx-auto',
    pageMaxWidthPx: 1440,
    sectionGap: 'space-y-6',
    /** Two card padding densities only: 12px compact, 16px standard. */
    cardPadding: 'p-4',
    cardPaddingCompact: 'p-3',
    gridGap: 'gap-4',
    tableCell: {
      comfortable: 'px-3 py-2.5',
      compact: 'px-2.5 py-1.5',
    },
  },

  radius: {
    control: '0.5rem', // 8px
    surface: '0.625rem', // 10px
    card: '0.875rem', // 14px
    modal: '1rem', // 16px
    badge: '0.375rem', // 6px
  },

  iconography: {
    family: 'lucide-react',
    strokeWidth: 1.75,
    sizes: {
      xs: 14,
      sm: 16,
      md: 18,
      lg: 20,
      xl: 24,
    },
  },

  breakpoints: {
    phoneSm: 320,
    phone: 360,
    phoneLg: 390,
    tabletSm: 600,
    tabletPortrait: 768,
    tabletLandscape: 900,
    desktop: 1200,
    sm: 640,
    md: 768,
    lg: 1024,
    xl: 1280,
    '2xl': 1440,
  },

  accessibility: {
    minTouchTargetTouchPx: 44,
    minControlHeightDesktopPx: 36,
    minContrastRatioText: 4.5,
    minContrastRatioLarge: 3.0,
    focusRing: '2px solid #1f8577',
    focusOffset: '2px',
    respectsReducedMotion: true,
  },

  uiStates: [
    'loading',
    'empty',
    'error',
    'success',
    'disabled',
    'interactive',
  ] as const,
} as const;

export type DesignTheme = (typeof DESIGN_TOKENS.color.themes)[number];
export type DesignUiState = (typeof DESIGN_TOKENS.uiStates)[number];
export type IconSizeToken = keyof typeof DESIGN_TOKENS.iconography.sizes;
