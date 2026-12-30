/**
 * Dedicated palette for print documents, receipts, invoices, and PDF exports.
 * Kept separate from the interactive UI theme tokens so dark mode and theme
 * changes never alter printable paper output.
 */
export const PRINT_PALETTE = {
  paper: '#ffffff',
  surfaceSubtle: '#f6f9f8',
  border: '#cdd9d5',
  borderLight: '#e3ebe8',
  ink: '#172b27',
  inkMuted: '#445753',
  inkSubtle: '#526460',
  brandPrimary: '#146b60',
  brandDark: '#0f544c',
  brandTint: '#eef7f6',
  accentGold: '#d99a3f',
  success: '#047857',
  warning: '#b45309',
  danger: '#be123c',
  info: '#0369a1',
} as const;
