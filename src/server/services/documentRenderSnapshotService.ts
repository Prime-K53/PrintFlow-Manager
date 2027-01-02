import {
  DEFAULT_BODY_FONT_SIZE,
  DEFAULT_COMPANY_NAME_FONT_SIZE,
  DEFAULT_LOGO_WIDTH_MM,
  DOCUMENT_TEMPLATE_VERSION,
  PDF_DEFAULT_FONT_FAMILY,
  PRIME_BRAND_TEAL_HEX,
  getPdfFontScale,
  mmToPdfPt,
  normalizeBodyFontSize,
  normalizeCompanyNameFontSize,
  normalizeLegacyBodyFontSize,
  normalizeLegacyLogoWidthPtToMm,
  normalizeLogoWidthMm,
  resolveDocumentDesignGroup,
  type DocumentDesignGroup,
} from '../../pdf/typeScale.ts';
import type { DocumentRenderSnapshot } from '../../pdf/stubs/types.ts';

type Queryable = {
  query: <R extends Record<string, any> = Record<string, any>>(
    sql: string,
    params?: unknown[]
  ) => Promise<{ rows: R[]; rowCount?: number | null }>;
};

export interface CompanyDocumentDesignConfig {
  transactionFontSize: number;
  statementFontSize: number;
  transactionLogoWidthMm: number;
  statementLogoWidthMm: number;
  fontFamily: string;
  accentColor: string;
  engine: string;
  companyNameFontSize: number;
  showCompanyLogo: boolean;
}

export interface ResolvedDocumentRenderDesign extends DocumentRenderSnapshot {
  documentGroup: DocumentDesignGroup;
  contentFontSize: number;
  logoWidthMm: number;
  logoWidthPt: number;
  fontScale: number;
  fontFamily: string;
  accentColor: string;
  engine: string;
  companyNameFontSize: number;
  showCompanyLogo: boolean;
  templateVersion: number;
  fromSnapshot: boolean;
}

const ALLOWED_ENGINES = new Set([
  'Standard',
  'Advanced',
  'Custom',
  'Classic',
  'Modern',
  'Professional',
  'Clean',
]);

const ALLOWED_FONTS = new Set(['Helvetica', 'Courier', 'Times-Roman', 'Comic Sans MS']);

export function normalizeSnapshotDocumentKind(kind: string): string {
  return String(kind || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
}

function safeParseJson(raw?: string | null): Record<string, any> {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function sanitizeFontFamily(raw: unknown): string {
  const s = String(raw || '').trim();
  if (ALLOWED_FONTS.has(s)) return s;
  return PDF_DEFAULT_FONT_FAMILY;
}

function sanitizeAccentColor(raw: unknown, fallback = PRIME_BRAND_TEAL_HEX): string {
  const s = String(raw || '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : fallback;
}

function sanitizeEngine(raw: unknown): string {
  const s = String(raw || '').trim();
  return ALLOWED_ENGINES.has(s) ? s : 'Classic';
}

export function resolveCompanyPdfDesignFromJson(
  pdfJson: Record<string, any>,
  companyAccent?: string | null
): CompanyDocumentDesignConfig {
  const hasTxFont =
    pdfJson.transactionFontSize !== undefined &&
    pdfJson.transactionFontSize !== null &&
    String(pdfJson.transactionFontSize).trim() !== '';
  const hasStmtFont =
    pdfJson.statementFontSize !== undefined &&
    pdfJson.statementFontSize !== null &&
    String(pdfJson.statementFontSize).trim() !== '';

  const fallbackFont =
    hasTxFont || hasStmtFont
      ? DEFAULT_BODY_FONT_SIZE
      : pdfJson.bodyFontSize !== undefined && pdfJson.bodyFontSize !== null
        ? normalizeLegacyBodyFontSize(pdfJson.bodyFontSize)
        : DEFAULT_BODY_FONT_SIZE;

  const transactionFontSize = hasTxFont
    ? normalizeBodyFontSize(pdfJson.transactionFontSize)
    : fallbackFont;
  const statementFontSize = hasStmtFont
    ? normalizeBodyFontSize(pdfJson.statementFontSize)
    : fallbackFont;

  const hasTxLogo =
    pdfJson.transactionLogoWidthMm !== undefined &&
    pdfJson.transactionLogoWidthMm !== null &&
    String(pdfJson.transactionLogoWidthMm).trim() !== '';
  const hasStmtLogo =
    pdfJson.statementLogoWidthMm !== undefined &&
    pdfJson.statementLogoWidthMm !== null &&
    String(pdfJson.statementLogoWidthMm).trim() !== '';

  const fallbackLogoMm =
    hasTxLogo || hasStmtLogo
      ? DEFAULT_LOGO_WIDTH_MM
      : pdfJson.logoWidth !== undefined && pdfJson.logoWidth !== null
        ? normalizeLegacyLogoWidthPtToMm(pdfJson.logoWidth)
        : DEFAULT_LOGO_WIDTH_MM;

  const transactionLogoWidthMm = hasTxLogo
    ? normalizeLogoWidthMm(pdfJson.transactionLogoWidthMm, DEFAULT_LOGO_WIDTH_MM)
    : fallbackLogoMm;
  const statementLogoWidthMm = hasStmtLogo
    ? normalizeLogoWidthMm(pdfJson.statementLogoWidthMm, DEFAULT_LOGO_WIDTH_MM)
    : fallbackLogoMm;

  return {
    transactionFontSize,
    statementFontSize,
    transactionLogoWidthMm,
    statementLogoWidthMm,
    fontFamily: sanitizeFontFamily(pdfJson.fontFamily),
    accentColor: sanitizeAccentColor(
      pdfJson.accentColor,
      sanitizeAccentColor(companyAccent, PRIME_BRAND_TEAL_HEX)
    ),
    engine: sanitizeEngine(pdfJson.engine),
    companyNameFontSize: normalizeCompanyNameFontSize(
      pdfJson.companyNameFontSize ?? DEFAULT_COMPANY_NAME_FONT_SIZE
    ),
    showCompanyLogo: pdfJson.showCompanyLogo !== false,
  };
}

export async function getCompanyPdfDesignSettings(
  tx: Queryable,
  companyId: number
): Promise<CompanyDocumentDesignConfig> {
  const res = await tx.query<{
    setting_value: string | null;
    accent_color: string | null;
  }>(
    `SELECT cs.setting_value, c.accent_color
       FROM companies c
       LEFT JOIN company_settings cs
         ON cs.company_id = c.id
        AND cs.setting_key = 'master_settings.pdfTemplates'
      WHERE c.id = $1
      LIMIT 1`,
    [companyId]
  );
  const row = res.rows[0];
  const pdfJson = safeParseJson(row?.setting_value);
  return resolveCompanyPdfDesignFromJson(pdfJson, row?.accent_color);
}

export async function getDocumentRenderSnapshot(
  tx: Queryable,
  companyId: number,
  documentKind: string,
  documentId: number
): Promise<ResolvedDocumentRenderDesign | null> {
  const normalizedKind = normalizeSnapshotDocumentKind(documentKind);
  if (!Number.isFinite(documentId) || documentId <= 0) return null;
  try {
    const res = await tx.query<{
      document_group: DocumentDesignGroup;
      content_font_size: string | number;
      logo_width_mm: string | number;
      font_family: string;
      accent_color: string;
      engine: string;
      company_name_font_size: string | number;
      show_company_logo: boolean;
      template_version: number;
      captured_at: string | Date;
    }>(
      `SELECT document_group,
              content_font_size,
              logo_width_mm,
              font_family,
              accent_color,
              engine,
              company_name_font_size,
              show_company_logo,
              template_version,
              captured_at
         FROM document_render_snapshots
        WHERE company_id = $1
          AND document_kind = $2
          AND document_id = $3
        LIMIT 1`,
      [companyId, normalizedKind, documentId]
    );
    const row = res.rows[0];
    if (!row) return null;
    const contentFontSize = normalizeBodyFontSize(row.content_font_size);
    const logoWidthMm = normalizeLogoWidthMm(row.logo_width_mm, DEFAULT_LOGO_WIDTH_MM);
    return {
      documentGroup: row.document_group,
      contentFontSize,
      logoWidthMm,
      logoWidthPt: mmToPdfPt(logoWidthMm),
      fontScale: getPdfFontScale(contentFontSize),
      fontFamily: sanitizeFontFamily(row.font_family),
      accentColor: sanitizeAccentColor(row.accent_color),
      engine: sanitizeEngine(row.engine),
      companyNameFontSize: normalizeCompanyNameFontSize(row.company_name_font_size),
      showCompanyLogo: Boolean(row.show_company_logo),
      templateVersion: Number(row.template_version) || DOCUMENT_TEMPLATE_VERSION,
      capturedAt: row.captured_at ? new Date(row.captured_at).toISOString() : undefined,
      fromSnapshot: true,
    };
  } catch (err: any) {
    // Gracefully handle pre-0191 schemas during rolling deploys without throwing.
    if (err?.code === '42P01') return null;
    throw err;
  }
}

/**
 * Captures an immutable snapshot of the company's current group-specific
 * document design when a document or agreement is issued/finalised/executed.
 * Uses ON CONFLICT DO NOTHING so an existing historical snapshot is never overwritten.
 */
export async function captureDocumentRenderSnapshot(
  tx: Queryable,
  companyId: number,
  params: {
    documentKind: string;
    documentId: number;
    documentNumber?: string | null;
    documentGroup?: DocumentDesignGroup;
    source?: string;
  }
): Promise<ResolvedDocumentRenderDesign> {
  const normalizedKind = normalizeSnapshotDocumentKind(params.documentKind);
  const existing = await getDocumentRenderSnapshot(tx, companyId, normalizedKind, params.documentId);
  if (existing) return existing;

  const group: DocumentDesignGroup =
    params.documentGroup || resolveDocumentDesignGroup(normalizedKind);
  const cfg = await getCompanyPdfDesignSettings(tx, companyId);
  const contentFontSize =
    group === 'statement_contract' ? cfg.statementFontSize : cfg.transactionFontSize;
  const logoWidthMm =
    group === 'statement_contract' ? cfg.statementLogoWidthMm : cfg.transactionLogoWidthMm;

  const snapshotJson = {
    documentGroup: group,
    contentFontSize,
    logoWidthMm,
    fontFamily: cfg.fontFamily,
    accentColor: cfg.accentColor,
    engine: cfg.engine,
    companyNameFontSize: cfg.companyNameFontSize,
    showCompanyLogo: cfg.showCompanyLogo,
    templateVersion: DOCUMENT_TEMPLATE_VERSION,
    source: params.source || 'issued_capture',
  };

  try {
    await tx.query(
      `INSERT INTO document_render_snapshots (
         company_id, document_kind, document_id, document_number, document_group,
         content_font_size, logo_width_mm, font_family, accent_color, engine,
         company_name_font_size, show_company_logo, template_version, snapshot_json
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
       ON CONFLICT (company_id, document_kind, document_id) DO NOTHING`,
      [
        companyId,
        normalizedKind,
        params.documentId,
        params.documentNumber || null,
        group,
        contentFontSize,
        logoWidthMm,
        cfg.fontFamily,
        cfg.accentColor,
        cfg.engine,
        cfg.companyNameFontSize,
        cfg.showCompanyLogo,
        DOCUMENT_TEMPLATE_VERSION,
        JSON.stringify(snapshotJson),
      ]
    );
  } catch (err: any) {
    if (err?.code !== '42P01') throw err;
  }

  return (
    (await getDocumentRenderSnapshot(tx, companyId, normalizedKind, params.documentId)) || {
      documentGroup: group,
      contentFontSize,
      logoWidthMm,
      logoWidthPt: mmToPdfPt(logoWidthMm),
      fontScale: getPdfFontScale(contentFontSize),
      fontFamily: cfg.fontFamily,
      accentColor: cfg.accentColor,
      engine: cfg.engine,
      companyNameFontSize: cfg.companyNameFontSize,
      showCompanyLogo: cfg.showCompanyLogo,
      templateVersion: DOCUMENT_TEMPLATE_VERSION,
      fromSnapshot: false,
    }
  );
}

/**
 * Resolves the render design for a document preview or reprint:
 *   - Returns the immutable historical snapshot when one exists.
 *   - If `captureIfFinal` is true and no snapshot exists yet, captures one now.
 *   - Otherwise returns the company's current live settings for the document's group.
 */
export async function resolveDocumentRenderDesign(
  tx: Queryable,
  companyId: number,
  params: {
    documentKind: string;
    documentId: number;
    documentNumber?: string | null;
    documentGroup?: DocumentDesignGroup;
    captureIfFinal?: boolean;
  }
): Promise<ResolvedDocumentRenderDesign> {
  const normalizedKind = normalizeSnapshotDocumentKind(params.documentKind);
  const existing = await getDocumentRenderSnapshot(tx, companyId, normalizedKind, params.documentId);
  if (existing) return existing;

  if (params.captureIfFinal) {
    return captureDocumentRenderSnapshot(tx, companyId, {
      documentKind: normalizedKind,
      documentId: params.documentId,
      documentNumber: params.documentNumber,
      documentGroup: params.documentGroup,
      source: 'finalised_render',
    });
  }

  const group: DocumentDesignGroup =
    params.documentGroup || resolveDocumentDesignGroup(normalizedKind);
  const cfg = await getCompanyPdfDesignSettings(tx, companyId);
  const contentFontSize =
    group === 'statement_contract' ? cfg.statementFontSize : cfg.transactionFontSize;
  const logoWidthMm =
    group === 'statement_contract' ? cfg.statementLogoWidthMm : cfg.transactionLogoWidthMm;

  return {
    documentGroup: group,
    contentFontSize,
    logoWidthMm,
    logoWidthPt: mmToPdfPt(logoWidthMm),
    fontScale: getPdfFontScale(contentFontSize),
    fontFamily: cfg.fontFamily,
    accentColor: cfg.accentColor,
    engine: cfg.engine,
    companyNameFontSize: cfg.companyNameFontSize,
    showCompanyLogo: cfg.showCompanyLogo,
    templateVersion: DOCUMENT_TEMPLATE_VERSION,
    fromSnapshot: false,
  };
}
