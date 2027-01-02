import { Font } from '@react-pdf/renderer';
import { logger } from './stubs/services/logger';
import { isPdfDebugLoggingEnabled } from './stubs/utils/debugFlags';

export {
  PRIME_PDF_FONT_OPTIONS,
  DEFAULT_PRIME_TEMPLATE_SETTINGS,
  getStoredCompanyConfig,
  resolvePrimeTemplateSettings,
  resolvePrimeTemplateSettingsForDocument,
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

export const PRIME_COMIC_FONT_FAMILY = 'Comic Sans MS';
let primeComicRegistered = false;
export const registerPrimeComicFont = () => {
  if (primeComicRegistered) return;
  primeComicRegistered = true;
  try {
    Font.register({
      family: PRIME_COMIC_FONT_FAMILY,
      fonts: [
        { src: '/fonts/comic.ttf' },
        { src: '/fonts/comicbd.ttf', fontWeight: 'bold' },
        { src: '/fonts/comici.ttf', fontStyle: 'italic' },
        { src: '/fonts/comicz.ttf', fontWeight: 'bold', fontStyle: 'italic' },
      ],
    });
  } catch (error) {
    if (pdfDebugLoggingEnabled) {
      logger.error('[PDF Fonts] Failed to register Comic Sans MS', error);
    }
  }
};
registerPrimeComicFont();

export const initializePrimePdfFonts = async () => {
  if (fontsInitialized) return;
  fontsInitialized = true;
  
  try {
    // Built-in standard PDF fonts (Helvetica, Courier, Times-Roman) require no TTF registration.
    // Register bundled custom faces (JetBrains Mono & Comic Sans MS) idempotently.
    registerPrimeMonoFont();
    registerPrimeComicFont();
    if (pdfDebugLoggingEnabled) {
      console.log('[PDF Fonts] Custom fonts (JetBrains Mono, Comic Sans MS) registered successfully');
    }
  } catch (error) {
    if (pdfDebugLoggingEnabled) {
      logger.error('[PDF Fonts] Failed to register custom fonts', error);
    }
  }
};
