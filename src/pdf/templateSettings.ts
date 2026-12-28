import { Font } from '@react-pdf/renderer';
import { logger } from './stubs/services/logger';
import { isPdfDebugLoggingEnabled } from './stubs/utils/debugFlags';

export {
  PRIME_PDF_FONT_OPTIONS,
  DEFAULT_PRIME_TEMPLATE_SETTINGS,
  getStoredCompanyConfig,
  resolvePrimeTemplateSettings,
  getDefaultPaymentTermsLabel,
  type PrimePdfFontFamily,
  type TemplateEngine,
  type PrimeTemplateSettings,
} from './templateConfig';

let fontsInitialized = false;
const pdfDebugLoggingEnabled = isPdfDebugLoggingEnabled();

export const resetFontRegistrationState = () => {
  fontsInitialized = false;
};

/**
 * Embedded monospace face for the contract integrity digest.
 *
 * Registered at module load as well as from `initializePrimePdfFonts`, because
 * the digest must render on EVERY path (browser preview, portal download,
 * server bundle) and a missing registration makes @react-pdf/renderer throw.
 * `/fonts/*.ttf` is resolved from `frontend/public/fonts` in the browser and
 * redirected by `officialDocumentService` in Node.
 */
export const PRIME_MONO_FONT_FAMILY = 'PrimeMono';
let primeMonoRegistered = false;
export const registerPrimeMonoFont = () => {
  if (primeMonoRegistered) return;
  primeMonoRegistered = true;
  try {
    Font.register({
      family: PRIME_MONO_FONT_FAMILY,
      fonts: [{ src: '/fonts/JetBrainsMono-Regular.ttf' }],
    });
  } catch (error) {
    if (pdfDebugLoggingEnabled) {
      logger.error('[PDF Fonts] Failed to register JetBrains Mono', error);
    }
  }
};
registerPrimeMonoFont();

export const initializePrimePdfFonts = async () => {
  if (fontsInitialized) return;
  fontsInitialized = true;
  
  try {
    // Standard PDF fonts (Helvetica, Courier, Times-Roman) are built-in to @react-pdf/renderer
    // Registering Comic Sans MS which requires custom TTF files
    Font.register({
      family: 'Comic Sans MS',
      fonts: [
        { src: '/fonts/comic.ttf' },
        { src: '/fonts/comicbd.ttf', fontWeight: 'bold' },
        { src: '/fonts/comici.ttf', fontStyle: 'italic' },
        { src: '/fonts/comicz.ttf', fontWeight: 'bold', fontStyle: 'italic' },
      ],
    });
    // The integrity digest uses its own embedded mono face; register it on
    // every initialisation path (idempotent).
    registerPrimeMonoFont();
    if (pdfDebugLoggingEnabled) {
      console.log('[PDF Fonts] Custom fonts (Comic Sans MS, JetBrains Mono) registered successfully');
    }
  } catch (error) {
    if (pdfDebugLoggingEnabled) {
      logger.error('[PDF Fonts] Failed to register custom fonts', error);
    }
  }
};
