import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../config.ts';

export const ALLOWED_EVIDENCE_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const DEFAULT_STORAGE_TIMEOUT_MS = 15_000;

export type StorageFailureCategory =
  | 'not_configured'
  | 'credentials_missing'
  | 'credentials_invalid'
  | 'provider_unavailable'
  | 'timeout'
  | 'private_access_invalid'
  | 'integrity_mismatch'
  | 'io_error';

export type StorageReadinessState =
  | 'not_configured'
  | 'credentials_missing'
  | 'credentials_invalid'
  | 'provider_unavailable'
  | 'private_access_invalid'
  | 'configured_unverified'
  | 'verified_operational';

export class StorageVaultError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly category: StorageFailureCategory;

  constructor(
    statusCode: number,
    message: string,
    code: string,
    category: StorageFailureCategory
  ) {
    super(message);
    this.name = 'StorageVaultError';
    this.statusCode = statusCode;
    this.code = code;
    this.category = category;
  }
}

const EVIDENCE_EXT_BY_MIME: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const BASE64_CHARS_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const MAX_BASE64_LEN = Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4;

/** Strips path components and unsafe chars for display/Content-Disposition only (never used as object key). */
export function sanitizeEvidenceDisplayName(rawName: string): string {
  const base = path.basename(String(rawName || '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
    .slice(0, 180);
  return cleaned || 'evidence';
}

/** Generates a fully opaque storage object key with zero original filename metadata. */
export function buildOpaqueEvidenceStorageKey(contentType: string): string {
  const ext = EVIDENCE_EXT_BY_MIME[contentType.toLowerCase()] || 'bin';
  return `${crypto.randomUUID()}.${ext}`;
}

/** Detects real file format via magic-byte signatures rather than trusting client Content-Type. */
export function detectEvidenceFileSignature(buffer: Buffer): string | null {
  if (!buffer || buffer.length < 4) return null;
  // PDF: "%PDF-"
  if (
    buffer.length >= 5 &&
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  // WebP: "RIFF" <4 bytes> "WEBP"
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

export interface ValidatedEvidencePayload {
  displayName: string;
  contentType: string;
  buffer: Buffer;
  sha256Hex: string;
  sizeBytes: number;
}

/** Validates filename, declared MIME, strict base64 encoding, byte limits, and magic-byte signature. */
export function validateEvidenceUploadPayload(input: {
  originalName: unknown;
  contentType: unknown;
  contentBase64: unknown;
}): ValidatedEvidencePayload {
  const rawName = String(input.originalName ?? '').trim();
  const declaredType = String(input.contentType ?? '').trim().toLowerCase();
  const rawBase64 = String(input.contentBase64 ?? '').trim();

  if (!rawName || rawName.length > 200 || /[\x00-\x1f\x7f]/.test(rawName)) {
    throw new StorageVaultError(400, 'Valid originalName is required.', 'INVALID_EVIDENCE_NAME', 'io_error');
  }
  if (!ALLOWED_EVIDENCE_TYPES.has(declaredType)) {
    throw new StorageVaultError(
      400,
      'Payment evidence must be a PDF, PNG, JPEG, or WebP file.',
      'INVALID_EVIDENCE_TYPE',
      'io_error'
    );
  }
  if (!rawBase64) {
    throw new StorageVaultError(400, 'File contentBase64 is required.', 'EMPTY_EVIDENCE_FILE', 'io_error');
  }
  // Support optional RFC 2045 line wrapping in base64 inputs while rejecting invalid characters without regex backtracking.
  const normalizedBase64 = rawBase64.replace(/\s+/g, '');
  if (normalizedBase64.length === 0) {
    throw new StorageVaultError(
      400,
      'Payment evidence file cannot be empty.',
      'EMPTY_EVIDENCE_FILE',
      'io_error'
    );
  }
  if (normalizedBase64.length > MAX_BASE64_LEN + 4) {
    throw new StorageVaultError(
      413,
      'Payment evidence file exceeds the 10 MB maximum size.',
      'EVIDENCE_FILE_TOO_LARGE',
      'io_error'
    );
  }
  if (normalizedBase64.length % 4 !== 0 || !BASE64_CHARS_RE.test(normalizedBase64)) {
    throw new StorageVaultError(
      400,
      'Payment evidence payload is not valid base64.',
      'INVALID_EVIDENCE_ENCODING',
      'io_error'
    );
  }
  const buffer = Buffer.from(normalizedBase64, 'base64');
  if (buffer.length === 0) {
    throw new StorageVaultError(
      400,
      'Payment evidence file cannot be empty.',
      'EMPTY_EVIDENCE_FILE',
      'io_error'
    );
  }
  if (buffer.length > MAX_EVIDENCE_BYTES) {
    throw new StorageVaultError(
      413,
      'Payment evidence file exceeds the 10 MB maximum size.',
      'EVIDENCE_FILE_TOO_LARGE',
      'io_error'
    );
  }

  const detectedType = detectEvidenceFileSignature(buffer);
  if (!detectedType) {
    throw new StorageVaultError(
      400,
      'Uploaded file content does not match a supported PDF, PNG, JPEG, or WebP file signature.',
      'INVALID_EVIDENCE_SIGNATURE',
      'io_error'
    );
  }
  if (detectedType !== declaredType) {
    throw new StorageVaultError(
      400,
      'Declared file type does not match the actual uploaded file content.',
      'EVIDENCE_MIME_MISMATCH',
      'io_error'
    );
  }

  return {
    displayName: sanitizeEvidenceDisplayName(rawName),
    contentType: detectedType,
    buffer,
    sha256Hex: crypto.createHash('sha256').update(buffer).digest('hex'),
    sizeBytes: buffer.length,
  };
}

function sanitizeStorageFileName(storageKey: string): string {
  return path.basename(storageKey).replace(/[^A-Za-z0-9._-]/g, '_');
}

function resolveLocalFilePath(attachmentsDir: string, companyId: number, storageKey: string): string {
  const baseDir = path.resolve(attachmentsDir, `company_${companyId}`);
  const safeName = sanitizeStorageFileName(storageKey);
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new StorageVaultError(400, 'Invalid attachment path.', 'INVALID_STORAGE_KEY', 'io_error');
  }
  const resolved = path.resolve(baseDir, safeName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new StorageVaultError(400, 'Invalid attachment path.', 'INVALID_STORAGE_KEY', 'io_error');
  }
  return resolved;
}

function createSupabaseStorageClient(config: ServerConfig) {
  if (!config.supabaseUrl || !config.supabaseSecretKey || !config.supabaseStorageBucket) {
    return null;
  }
  return createClient(config.supabaseUrl, config.supabaseSecretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function withStorageTimeout<T>(promise: Promise<T>, timeoutMs: number, opLabel: string): Promise<T> {
  const ms = Math.max(50, Math.min(60_000, Math.floor(timeoutMs || DEFAULT_STORAGE_TIMEOUT_MS)));
  let timer: ReturnType<typeof setTimeout> | null = null;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new StorageVaultError(
          504,
          `Payment evidence storage timed out during ${opLabel}.`,
          'STORAGE_TIMEOUT',
          'timeout'
        )
      );
    }, ms);
    promise.then(
      val => {
        if (timer) clearTimeout(timer);
        resolve(val);
      },
      err => {
        if (timer) clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function classifyProviderError(
  err: { message?: string; status?: number; statusCode?: string | number } | null | undefined,
  opLabel: string
): StorageVaultError {
  if (err instanceof StorageVaultError) return err;
  const rawStatus = Number(err?.status ?? err?.statusCode ?? 0);
  const msg = String(err?.message || '').toLowerCase();
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('abort')) {
    return new StorageVaultError(
      504,
      `Payment evidence storage timed out during ${opLabel}.`,
      'STORAGE_TIMEOUT',
      'timeout'
    );
  }
  if (
    rawStatus === 401 ||
    rawStatus === 403 ||
    msg.includes('unauthorized') ||
    msg.includes('invalid api key') ||
    msg.includes('jwt') ||
    msg.includes('forbidden')
  ) {
    return new StorageVaultError(
      503,
      `Payment evidence storage authentication failed during ${opLabel}.`,
      'STORAGE_CREDENTIALS_INVALID',
      'credentials_invalid'
    );
  }
  return new StorageVaultError(
    503,
    `Payment evidence storage is temporarily unavailable during ${opLabel}.`,
    'STORAGE_UNAVAILABLE',
    'provider_unavailable'
  );
}

function isObjectNotFoundError(err: { message?: string; status?: number; statusCode?: string | number } | null | undefined): boolean {
  if (!err) return false;
  const status = Number(err.status ?? err.statusCode ?? 0);
  if (status === 404) return true;
  const msg = String(err.message || '').toLowerCase();
  return msg.includes('not found') || msg.includes('no such object') || msg.includes('does not exist');
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function storeCompanyFile(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  buffer: Buffer;
  contentType: string;
  /** Only enabled by idempotency-key-guarded callers so retries after a mid-flight DB error succeed without duplicate objects. */
  upsert?: boolean;
  timeoutMs?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<{ storageKind: 'local' | 'supabase' }> {
  const {
    config,
    companyId,
    storageKey,
    buffer,
    contentType,
    upsert = false,
    timeoutMs = DEFAULT_STORAGE_TIMEOUT_MS,
    bucketAdapter,
  } = params;
  const safeKey = sanitizeStorageFileName(storageKey);

  if (bucketAdapter) {
    const objectPath = `company_${companyId}/${safeKey}`;
    try {
      const { error } = await withStorageTimeout(
        bucketAdapter.upload(objectPath, buffer, {
          contentType: contentType || 'application/octet-stream',
          upsert,
        }),
        timeoutMs,
        'upload'
      );
      if (error) throw classifyProviderError(error, 'upload');
      return { storageKind: 'supabase' };
    } catch (err: any) {
      throw classifyProviderError(err, 'upload');
    }
  }

  const supabase = createSupabaseStorageClient(config);

  if (supabase && config.supabaseStorageBucket) {
    const objectPath = `company_${companyId}/${safeKey}`;
    try {
      const { error } = await withStorageTimeout(
        supabase.storage
          .from(config.supabaseStorageBucket)
          .upload(objectPath, buffer, {
            contentType: contentType || 'application/octet-stream',
            upsert,
          }),
        timeoutMs,
        'upload'
      );
      if (error) {
        throw classifyProviderError(error, 'upload');
      }
      return { storageKind: 'supabase' };
    } catch (err: any) {
      throw classifyProviderError(err, 'upload');
    }
  }

  const companyDir = path.resolve(config.attachmentsDir, `company_${companyId}`);
  const resolved = resolveLocalFilePath(config.attachmentsDir, companyId, safeKey);
  fs.mkdirSync(companyDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(companyDir, 0o700); } catch {}
  const tmpPath = `${resolved}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY, 0o600);
    fs.writeFileSync(fd, buffer);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    try { fs.chmodSync(tmpPath, 0o600); } catch {}
    fs.renameSync(tmpPath, resolved);
    try { fs.chmodSync(resolved, 0o600); } catch {}
  } catch (err) {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw new StorageVaultError(
      503,
      'Payment evidence storage write failed.',
      'STORAGE_UNAVAILABLE',
      'io_error'
    );
  }
  return { storageKind: 'local' };
}

export type CompanyFileReadResult =
  | { status: 'ok'; buffer: Buffer }
  | { status: 'missing' }
  | { status: 'unavailable'; category: StorageFailureCategory; code: string; statusCode: number; message: string };

/** Distinguishes missing objects from provider outages, timeouts, and missing/invalid credentials. */
export async function loadCompanyFileResult(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  storageKind?: string | null;
  timeoutMs?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<CompanyFileReadResult> {
  const {
    config,
    companyId,
    storageKey,
    storageKind,
    timeoutMs = DEFAULT_STORAGE_TIMEOUT_MS,
    bucketAdapter,
  } = params;
  const safeKey = sanitizeStorageFileName(storageKey);

  if (storageKind === 'supabase' || bucketAdapter) {
    const objectPath = `company_${companyId}/${safeKey}`;
    try {
      let adapter = bucketAdapter;
      if (!adapter) {
        const supabase = createSupabaseStorageClient(config);
        if (!supabase || !config.supabaseStorageBucket) {
          return {
            status: 'unavailable',
            category: 'credentials_missing',
            code: 'STORAGE_NOT_CONFIGURED',
            statusCode: 503,
            message: 'Durable object storage credentials are not configured.',
          };
        }
        const bucket = supabase.storage.from(config.supabaseStorageBucket);
        adapter = {
          upload: (p, b, o) => bucket.upload(p, b, o),
          download: p => bucket.download(p),
        };
      }
      const { data, error } = await withStorageTimeout(adapter.download(objectPath), timeoutMs, 'download');
      if (error) {
        if (isObjectNotFoundError(error)) return { status: 'missing' };
        const typed = classifyProviderError(error, 'download');
        return {
          status: 'unavailable',
          category: typed.category,
          code: typed.code,
          statusCode: typed.statusCode,
          message: typed.message,
        };
      }
      if (!data) return { status: 'missing' };
      const buf = Buffer.from(await data.arrayBuffer());
      return { status: 'ok', buffer: buf };
    } catch (err: any) {
      const typed = classifyProviderError(err, 'download');
      return {
        status: 'unavailable',
        category: typed.category,
        code: typed.code,
        statusCode: typed.statusCode,
        message: typed.message,
      };
    }
  }

  try {
    const resolved = resolveLocalFilePath(config.attachmentsDir, companyId, safeKey);
    if (!fs.existsSync(resolved)) {
      return { status: 'missing' };
    }
    return { status: 'ok', buffer: fs.readFileSync(resolved) };
  } catch {
    return {
      status: 'unavailable',
      category: 'io_error',
      code: 'STORAGE_UNAVAILABLE',
      statusCode: 503,
      message: 'Payment evidence storage read failed.',
    };
  }
}

export async function loadCompanyFileBuffer(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  storageKind?: string | null;
  timeoutMs?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<Buffer | null> {
  const result = await loadCompanyFileResult(params);
  return result.status === 'ok' ? result.buffer : null;
}

export async function deleteCompanyFile(params: {
  config?: ServerConfig;
  attachmentsDir: string;
  companyId: number;
  storageKey: string;
  storageKind?: string | null;
  timeoutMs?: number;
}): Promise<{ deleted: boolean; storageKind: 'local' | 'supabase' }> {
  const { config, attachmentsDir, companyId, storageKey, storageKind, timeoutMs = DEFAULT_STORAGE_TIMEOUT_MS } = params;
  const safeKey = sanitizeStorageFileName(storageKey);

  if (storageKind === 'supabase' && config) {
    const supabase = createSupabaseStorageClient(config);
    if (supabase && config.supabaseStorageBucket) {
      const objectPath = `company_${companyId}/${safeKey}`;
      try {
        const { error } = await withStorageTimeout(
          supabase.storage.from(config.supabaseStorageBucket).remove([objectPath]),
          timeoutMs,
          'cleanup'
        );
        if (error) {
          console.warn('[fileVault] Failed to delete remote evidence object.');
          return { deleted: false, storageKind: 'supabase' };
        }
        return { deleted: true, storageKind: 'supabase' };
      } catch {
        console.warn('[fileVault] Remote evidence cleanup timed out or failed.');
        return { deleted: false, storageKind: 'supabase' };
      }
    }
    return { deleted: false, storageKind: 'supabase' };
  }

  const resolved = resolveLocalFilePath(attachmentsDir, companyId, safeKey);
  if (fs.existsSync(resolved)) {
    fs.unlinkSync(resolved);
    return { deleted: true, storageKind: 'local' };
  }
  return { deleted: false, storageKind: 'local' };
}

export interface StorageHealthReport {
  mode: 'supabase' | 'local';
  status: 'ok' | 'warning' | 'error' | 'not_configured';
  writable: boolean | null;
  detail: string;
  readinessState?: StorageReadinessState;
  durable?: boolean;
}

export interface StorageReadinessReport {
  evaluatedAt: string;
  mode: 'supabase' | 'local';
  state: StorageReadinessState;
  durable: boolean;
  privateAccessConfirmed: boolean;
  operationalVerified: boolean;
  /** Always false unless live probe against private object storage succeeded. */
  productionReady: boolean;
  detail: string;
  missingEnvKeys: string[];
  lastProbeAt: string | null;
  lastProbeState: StorageReadinessState | null;
}

export interface BucketPrivacyInspector {
  getBucket(
    bucketName: string
  ): Promise<{ data: { public?: boolean; name?: string } | null; error: { message?: string; status?: number; statusCode?: string | number } | null }>;
}

let lastVerifiedProbe: {
  fingerprint: string;
  at: string;
  state: StorageReadinessState;
  detail: string;
} | null = null;

function configFingerprint(config: ServerConfig): string {
  return crypto
    .createHash('sha256')
    .update(`${config.supabaseUrl}|${config.supabaseStorageBucket || ''}|${config.supabasePublicCatalogBucket || ''}`)
    .digest('hex')
    .slice(0, 16);
}

/** Evaluates storage readiness strictly without ever exposing secrets or inferring live verification from env vars alone. */
export async function evaluateStorageReadiness(
  config: ServerConfig,
  opts: {
    probeLive?: boolean;
    timeoutMs?: number;
    bucketInspector?: BucketPrivacyInspector;
    now?: Date;
    ignoreCache?: boolean;
  } = {}
): Promise<StorageReadinessReport> {
  const now = opts.now ?? new Date();
  const hasUrl = Boolean(config.supabaseUrl);
  const hasSecret = Boolean(config.supabaseSecretKey);
  const hasBucket = Boolean(config.supabaseStorageBucket);
  const missingEnvKeys: string[] = [];
  if (!hasUrl) missingEnvKeys.push('SUPABASE_URL');
  if (!hasSecret) missingEnvKeys.push('SUPABASE_SECRET_KEY');
  if (!hasBucket) missingEnvKeys.push('SUPABASE_STORAGE_BUCKET');

  // Bucket collision check always runs first (even in dev/test).
  if (
    hasBucket &&
    config.supabasePublicCatalogBucket &&
    config.supabaseStorageBucket === config.supabasePublicCatalogBucket
  ) {
    return {
      evaluatedAt: now.toISOString(),
      mode: 'supabase',
      state: 'private_access_invalid',
      durable: false,
      privateAccessConfirmed: false,
      operationalVerified: false,
      productionReady: false,
      detail: 'Private payment evidence bucket must be distinct from the public catalogue bucket.',
      missingEnvKeys,
      lastProbeAt: null,
      lastProbeState: 'private_access_invalid',
    };
  }

  // No durable storage env vars set at all -> local ephemeral fallback (never production-ready).
  if (!hasUrl && !hasSecret && !hasBucket) {
    return {
      evaluatedAt: now.toISOString(),
      mode: 'local',
      state: 'not_configured',
      durable: false,
      privateAccessConfirmed: false,
      operationalVerified: false,
      productionReady: false,
      detail:
        'Durable private object storage is not configured. Local disk is ephemeral and must not be relied on for commercial production payment evidence.',
      missingEnvKeys,
      lastProbeAt: null,
      lastProbeState: null,
    };
  }

  // Partial or malformed configuration -> credentials_missing.
  if (missingEnvKeys.length > 0) {
    return {
      evaluatedAt: now.toISOString(),
      mode: 'supabase',
      state: 'credentials_missing',
      durable: false,
      privateAccessConfirmed: false,
      operationalVerified: false,
      productionReady: false,
      detail: `Durable object storage configuration is incomplete. Missing: ${missingEnvKeys.join(', ')}.`,
      missingEnvKeys,
      lastProbeAt: null,
      lastProbeState: null,
    };
  }

  if (!isValidHttpUrl(config.supabaseUrl)) {
    return {
      evaluatedAt: now.toISOString(),
      mode: 'supabase',
      state: 'credentials_missing',
      durable: false,
      privateAccessConfirmed: false,
      operationalVerified: false,
      productionReady: false,
      detail: 'SUPABASE_URL must be a valid HTTP(S) origin.',
      missingEnvKeys: [],
      lastProbeAt: null,
      lastProbeState: null,
    };
  }

  const fp = configFingerprint(config);

  if (opts.probeLive) {
    const inspector: BucketPrivacyInspector | null =
      opts.bucketInspector ??
      (() => {
        const supabase = createSupabaseStorageClient(config);
        return supabase ? supabase.storage : null;
      })();

    if (!inspector) {
      return {
        evaluatedAt: now.toISOString(),
        mode: 'supabase',
        state: 'credentials_missing',
        durable: false,
        privateAccessConfirmed: false,
        operationalVerified: false,
        productionReady: false,
        detail: 'Unable to initialize private object storage client from configured credentials.',
        missingEnvKeys: [],
        lastProbeAt: now.toISOString(),
        lastProbeState: 'credentials_missing',
      };
    }

    try {
      const { data, error } = await withStorageTimeout(
        inspector.getBucket(config.supabaseStorageBucket!),
        opts.timeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS,
        'readiness_probe'
      );
      if (error || !data) {
        const typed = classifyProviderError(error || { message: 'Bucket lookup failed' }, 'readiness_probe');
        const state: StorageReadinessState =
          typed.category === 'credentials_invalid' ? 'credentials_invalid' : 'provider_unavailable';
        const detail =
          state === 'credentials_invalid'
            ? 'Private object storage rejected the configured credentials.'
            : typed.category === 'timeout'
              ? 'Private object storage readiness probe timed out.'
              : 'Private object storage provider is unavailable or bucket could not be verified.';
        if (!opts.bucketInspector) {
          lastVerifiedProbe = { fingerprint: fp, at: now.toISOString(), state, detail };
        }
        return {
          evaluatedAt: now.toISOString(),
          mode: 'supabase',
          state,
          durable: false,
          privateAccessConfirmed: false,
          operationalVerified: false,
          productionReady: false,
          detail,
          missingEnvKeys: [],
          lastProbeAt: now.toISOString(),
          lastProbeState: state,
        };
      }

      if (data.public === true) {
        const detail = 'Configured payment evidence bucket is marked public. Private access (public=false) is required.';
        if (!opts.bucketInspector) {
          lastVerifiedProbe = { fingerprint: fp, at: now.toISOString(), state: 'private_access_invalid', detail };
        }
        return {
          evaluatedAt: now.toISOString(),
          mode: 'supabase',
          state: 'private_access_invalid',
          durable: false,
          privateAccessConfirmed: false,
          operationalVerified: false,
          productionReady: false,
          detail,
          missingEnvKeys: [],
          lastProbeAt: now.toISOString(),
          lastProbeState: 'private_access_invalid',
        };
      }

      const detail = 'Private object storage bucket responded and confirmed public=false.';
      if (!opts.bucketInspector) {
        lastVerifiedProbe = { fingerprint: fp, at: now.toISOString(), state: 'verified_operational', detail };
      }
      return {
        evaluatedAt: now.toISOString(),
        mode: 'supabase',
        state: 'verified_operational',
        durable: true,
        privateAccessConfirmed: true,
        operationalVerified: true,
        productionReady: true,
        detail,
        missingEnvKeys: [],
        lastProbeAt: now.toISOString(),
        lastProbeState: 'verified_operational',
      };
    } catch (err: any) {
      const typed = classifyProviderError(err, 'readiness_probe');
      const state: StorageReadinessState =
        typed.category === 'credentials_invalid' ? 'credentials_invalid' : 'provider_unavailable';
      const detail =
        typed.category === 'timeout'
          ? 'Private object storage readiness probe timed out.'
          : 'Private object storage provider is unavailable during verification.';
      if (!opts.bucketInspector) {
        lastVerifiedProbe = { fingerprint: fp, at: now.toISOString(), state, detail };
      }
      return {
        evaluatedAt: now.toISOString(),
        mode: 'supabase',
        state,
        durable: false,
        privateAccessConfirmed: false,
        operationalVerified: false,
        productionReady: false,
        detail,
        missingEnvKeys: [],
        lastProbeAt: now.toISOString(),
        lastProbeState: state,
      };
    }
  }

  // Return cached live probe result if it matches current config fingerprint.
  if (!opts.ignoreCache && lastVerifiedProbe && lastVerifiedProbe.fingerprint === fp) {
    const isVerified = lastVerifiedProbe.state === 'verified_operational';
    return {
      evaluatedAt: now.toISOString(),
      mode: 'supabase',
      state: lastVerifiedProbe.state,
      durable: isVerified,
      privateAccessConfirmed: isVerified,
      operationalVerified: isVerified,
      productionReady: isVerified,
      detail: lastVerifiedProbe.detail,
      missingEnvKeys: [],
      lastProbeAt: lastVerifiedProbe.at,
      lastProbeState: lastVerifiedProbe.state,
    };
  }

  // Env vars exist, but live verification has NOT run — never claim verified based on env vars alone!
  return {
    evaluatedAt: now.toISOString(),
    mode: 'supabase',
    state: 'configured_unverified',
    durable: false,
    privateAccessConfirmed: false,
    operationalVerified: false,
    productionReady: false,
    detail:
      'Private object storage environment variables are present, but live bucket availability and private access (public=false) have not been verified yet.',
    missingEnvKeys: [],
    lastProbeAt: null,
    lastProbeState: null,
  };
}

export interface StorageRoundTripReport {
  evaluatedAt: string;
  ok: boolean;
  mode: 'supabase' | 'local';
  bucket: string | null;
  objectPath: string | null;
  steps: {
    configured: boolean;
    bucketPrivate: boolean;
    upload: boolean;
    download: boolean;
    integrity: boolean;
    publicBlocked: boolean;
    deleted: boolean;
  };
  publicHttpStatus: number | null;
  detail: string;
  errorCode: string | null;
}

export interface StorageRoundTripAdapter {
  getBucket(
    bucketName: string
  ): Promise<{ data: { public?: boolean; name?: string } | null; error: { message?: string; status?: number; statusCode?: string | number } | null }>;
  upload(
    objectPath: string,
    buffer: Buffer,
    options: { contentType: string; upsert?: boolean }
  ): Promise<{ error: { message?: string; status?: number; statusCode?: string | number } | null }>;
  download(
    objectPath: string
  ): Promise<{ data: Blob | ArrayBuffer | Buffer | Uint8Array | null; error: { message?: string; status?: number; statusCode?: string | number } | null }>;
  remove(
    objectPaths: string[]
  ): Promise<{ error: { message?: string; status?: number; statusCode?: string | number } | null }>;
}

/**
 * Performs a safe live upload -> download -> SHA-256 verify -> unauthenticated
 * public-URL refusal check -> delete cycle against the private payment-evidence bucket.
 * Always attempts cleanup in `finally` so no probe objects remain.
 */
export async function runStorageRoundTripProbe(
  config: ServerConfig,
  opts: {
    adapter?: StorageRoundTripAdapter;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    now?: Date;
  } = {}
): Promise<StorageRoundTripReport> {
  const now = opts.now ?? new Date();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_STORAGE_TIMEOUT_MS;
  const steps = {
    configured: false,
    bucketPrivate: false,
    upload: false,
    download: false,
    integrity: false,
    publicBlocked: false,
    deleted: false,
  };

  const baseFail = (detail: string, errorCode: string, objectPath: string | null = null, publicHttpStatus: number | null = null): StorageRoundTripReport => ({
    evaluatedAt: now.toISOString(),
    ok: false,
    mode: config.supabaseUrl || config.supabaseSecretKey || config.supabaseStorageBucket ? 'supabase' : 'local',
    bucket: config.supabaseStorageBucket || null,
    objectPath,
    steps,
    publicHttpStatus,
    detail,
    errorCode,
  });

  if (
    config.supabaseStorageBucket &&
    config.supabasePublicCatalogBucket &&
    config.supabaseStorageBucket === config.supabasePublicCatalogBucket
  ) {
    return baseFail(
      'Private payment evidence bucket must be distinct from SUPABASE_PUBLIC_CATALOG_BUCKET.',
      'BUCKET_NOT_DISTINCT'
    );
  }

  const hasAll = Boolean(config.supabaseUrl && config.supabaseSecretKey && config.supabaseStorageBucket);
  if (!opts.adapter && !hasAll) {
    const missing: string[] = [];
    if (!config.supabaseUrl) missing.push('SUPABASE_URL');
    if (!config.supabaseSecretKey) missing.push('SUPABASE_SECRET_KEY');
    if (!config.supabaseStorageBucket) missing.push('SUPABASE_STORAGE_BUCKET');
    return baseFail(
      `Private Supabase Storage is not fully configured. Missing: ${missing.join(', ')}.`,
      'STORAGE_NOT_CONFIGURED'
    );
  }

  if (!opts.adapter && !isValidHttpUrl(config.supabaseUrl)) {
    return baseFail('SUPABASE_URL must be a valid HTTP(S) origin.', 'INVALID_SUPABASE_URL');
  }

  steps.configured = true;

  let adapter: StorageRoundTripAdapter | null = opts.adapter ?? null;
  if (!adapter) {
    const supabase = createSupabaseStorageClient(config);
    if (!supabase || !config.supabaseStorageBucket) {
      return baseFail('Unable to initialize Supabase Storage client.', 'STORAGE_CLIENT_INIT_FAILED');
    }
    const bucketClient = supabase.storage.from(config.supabaseStorageBucket);
    adapter = {
      getBucket: name => supabase.storage.getBucket(name),
      upload: (objectPath, buffer, options) => bucketClient.upload(objectPath, buffer, options),
      download: objectPath => bucketClient.download(objectPath),
      remove: objectPaths => bucketClient.remove(objectPaths),
    };
  }

  const bucketName = config.supabaseStorageBucket || 'private-evidence';
  const probePayload = Buffer.from(`%PDF-1.4\n%printflow-readiness-probe:${crypto.randomUUID()}\n%%EOF\n`, 'utf8');
  const expectedSha = crypto.createHash('sha256').update(probePayload).digest('hex');
  const objectPath = `__readiness_probe/${crypto.randomUUID()}.pdf`;
  let uploaded = false;
  let publicHttpStatus: number | null = null;
  let failureDetail: string | null = null;
  let failureCode: string | null = null;

  try {
    // 1. Verify bucket exists and is private (public === false)
    const bucketRes = await withStorageTimeout(adapter.getBucket(bucketName), timeoutMs, 'readiness_get_bucket');
    if (bucketRes.error || !bucketRes.data) {
      return baseFail(
        'Private object storage bucket could not be verified with current credentials.',
        'BUCKET_LOOKUP_FAILED',
        objectPath
      );
    }
    if (bucketRes.data.public === true) {
      return baseFail(
        'Payment evidence bucket is marked public. Set public=false before accepting payment proofs.',
        'BUCKET_IS_PUBLIC',
        objectPath
      );
    }
    steps.bucketPrivate = true;

    // 2. Upload probe PDF
    const upRes = await withStorageTimeout(
      adapter.upload(objectPath, probePayload, { contentType: 'application/pdf', upsert: false }),
      timeoutMs,
      'readiness_upload'
    );
    if (upRes.error) {
      return baseFail('Probe upload to private storage failed.', 'PROBE_UPLOAD_FAILED', objectPath);
    }
    uploaded = true;
    steps.upload = true;

    // 3. Download probe PDF and verify SHA-256 integrity
    const dlRes = await withStorageTimeout(adapter.download(objectPath), timeoutMs, 'readiness_download');
    if (dlRes.error || !dlRes.data) {
      failureDetail = 'Probe download from private storage failed.';
      failureCode = 'PROBE_DOWNLOAD_FAILED';
    } else {
      steps.download = true;
      let downloadedBuf: Buffer;
      if (Buffer.isBuffer(dlRes.data)) {
        downloadedBuf = dlRes.data;
      } else if (dlRes.data instanceof ArrayBuffer) {
        downloadedBuf = Buffer.from(dlRes.data);
      } else if (dlRes.data instanceof Uint8Array) {
        downloadedBuf = Buffer.from(dlRes.data);
      } else {
        downloadedBuf = Buffer.from(await (dlRes.data as Blob).arrayBuffer());
      }
      const actualSha = crypto.createHash('sha256').update(downloadedBuf).digest('hex');
      if (actualSha === expectedSha && downloadedBuf.length === probePayload.length) {
        steps.integrity = true;
      } else {
        failureDetail = 'Downloaded probe bytes did not match uploaded SHA-256 checksum.';
        failureCode = 'PROBE_INTEGRITY_MISMATCH';
      }
    }

    // 4. Confirm unauthenticated public URL cannot read the uploaded object
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;
    if (config.supabaseUrl && isValidHttpUrl(config.supabaseUrl) && typeof fetchFn === 'function') {
      const encodedPath = objectPath.split('/').map(encodeURIComponent).join('/');
      const publicUrl = `${config.supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/${encodeURIComponent(bucketName)}/${encodedPath}`;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, 8_000));
        try {
          const pubRes = await fetchFn(publicUrl, { method: 'GET', signal: controller.signal });
          publicHttpStatus = pubRes.status;
          if (pubRes.status >= 200 && pubRes.status < 300) {
            steps.publicBlocked = false;
            failureDetail = failureDetail ?? `Probe object was publicly readable (HTTP ${pubRes.status}). Bucket must be private.`;
            failureCode = failureCode ?? 'PUBLIC_ACCESS_EXPOSED';
          } else {
            steps.publicBlocked = true;
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // Network abort/error during unauthenticated fetch does not mean public access succeeded;
        // report explicitly as not confirmed if we could not reach the public endpoint.
        steps.publicBlocked = false;
        failureDetail = failureDetail ?? 'Could not confirm public URL refusal (unauthenticated request errored).';
        failureCode = failureCode ?? 'PUBLIC_CHECK_INCONCLUSIVE';
      }
    } else if (steps.bucketPrivate) {
      steps.publicBlocked = true;
    }
  } finally {
    // 5. Always delete probe object if upload succeeded
    if (uploaded) {
      try {
        const rmRes = await withStorageTimeout(adapter.remove([objectPath]), timeoutMs, 'readiness_delete');
        steps.deleted = !rmRes.error;
        if (!steps.deleted && !failureCode) {
          failureDetail = 'Probe object delete failed; remove __readiness_probe object manually.';
          failureCode = 'PROBE_DELETE_FAILED';
        }
      } catch {
        steps.deleted = false;
        if (!failureCode) {
          failureDetail = 'Probe object delete timed out or threw an error.';
          failureCode = 'PROBE_DELETE_FAILED';
        }
      }
    }
  }

  const ok =
    steps.configured &&
    steps.bucketPrivate &&
    steps.upload &&
    steps.download &&
    steps.integrity &&
    steps.publicBlocked &&
    steps.deleted;

  if (ok && !opts.adapter) {
    lastVerifiedProbe = {
      fingerprint: configFingerprint(config),
      at: now.toISOString(),
      state: 'verified_operational',
      detail: 'Private object storage verified: public=false, upload/download/SHA-256/public-refusal/delete all passed.',
    };
  }

  return {
    evaluatedAt: now.toISOString(),
    ok,
    mode: 'supabase',
    bucket: bucketName,
    objectPath,
    steps,
    publicHttpStatus,
    detail: ok
      ? 'All private storage checks passed (bucket private, upload, download, SHA-256 integrity, public URL blocked, delete cleanup).'
      : failureDetail || 'Private storage round-trip probe failed.',
    errorCode: ok ? null : failureCode || 'PROBE_FAILED',
  };
}

export function resetStorageProbeCacheForTests(): void {
  lastVerifiedProbe = null;
}

export function checkStorageHealth(config: ServerConfig): StorageHealthReport {
  const hasUrl = Boolean(config.supabaseUrl);
  const hasSecret = Boolean(config.supabaseSecretKey);
  const hasBucket = Boolean(config.supabaseStorageBucket);

  if (
    hasBucket &&
    config.supabasePublicCatalogBucket &&
    config.supabaseStorageBucket === config.supabasePublicCatalogBucket
  ) {
    return {
      mode: 'supabase',
      status: 'error',
      writable: false,
      durable: false,
      readinessState: 'private_access_invalid',
      detail: 'Private payment evidence bucket must be distinct from the public catalogue bucket.',
    };
  }

  if (hasUrl && hasSecret && hasBucket) {
    if (!isValidHttpUrl(config.supabaseUrl)) {
      return {
        mode: 'supabase',
        status: 'error',
        writable: false,
        durable: false,
        readinessState: 'credentials_missing',
        detail: 'SUPABASE_URL must be a valid HTTP(S) origin.',
      };
    }
    const fp = configFingerprint(config);
    if (lastVerifiedProbe && lastVerifiedProbe.fingerprint === fp) {
      if (lastVerifiedProbe.state === 'verified_operational') {
        return {
          mode: 'supabase',
          status: 'ok',
          writable: true,
          durable: true,
          readinessState: 'verified_operational',
          detail: lastVerifiedProbe.detail,
        };
      }
      return {
        mode: 'supabase',
        status: 'error',
        writable: false,
        durable: false,
        readinessState: lastVerifiedProbe.state,
        detail: lastVerifiedProbe.detail,
      };
    }
    return {
      mode: 'supabase',
      status: 'warning',
      writable: null,
      durable: false,
      readinessState: 'configured_unverified',
      detail: `Private object storage bucket configured; remote bucket policies, backups and availability require live verification.`,
    };
  }

  if (hasUrl || hasSecret || hasBucket) {
    return {
      mode: 'supabase',
      status: 'error',
      writable: false,
      durable: false,
      readinessState: 'credentials_missing',
      detail: 'Durable object storage configuration is incomplete (SUPABASE_URL, SUPABASE_SECRET_KEY, and SUPABASE_STORAGE_BUCKET are all required).',
    };
  }

  const dir = path.resolve(config.attachmentsDir);
  if (!fs.existsSync(dir)) {
    if (config.isProduction && config.databaseUrl) {
      return {
        mode: 'local',
        status: 'error',
        writable: false,
        durable: false,
        readinessState: 'not_configured',
        detail: 'Durable private object storage is not configured and local attachment directory does not exist.',
      };
    }
    return {
      mode: 'local',
      status: 'not_configured',
      writable: false,
      durable: false,
      readinessState: 'not_configured',
      detail: 'Local attachment directory not yet initialized; durable private object storage is not configured.',
    };
  }

  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK);
    if (config.isProduction && config.databaseUrl) {
      return {
        mode: 'local',
        status: 'warning',
        writable: true,
        durable: false,
        readinessState: 'not_configured',
        detail:
          'Local attachment storage is writable, but multi-instance production requires durable private object storage with backup replication.',
      };
    }
    return {
      mode: 'local',
      status: 'ok',
      writable: true,
      durable: false,
      readinessState: 'not_configured',
      detail: 'Local attachment vault writable for local development (not durable object storage).',
    };
  } catch {
    return {
      mode: 'local',
      status: 'error',
      writable: false,
      durable: false,
      readinessState: 'not_configured',
      detail: 'Local attachment directory is not readable/writable and durable object storage is not configured.',
    };
  }
}

export interface AttachmentPresenceCheck {
  checkedCount: number;
  missingCount: number;
  missingSamples: string[];
}

export interface EvidenceConsistencyReport {
  dryRun: true;
  checkedMetadataCount: number;
  missingObjectCount: number;
  checksumMismatchCount: number;
  providerErrorCount: number;
  unreferencedLocalFileCount: number;
  minOrphanAgeMs: number;
  /** Safe opaque IDs only — never includes original filenames or filesystem paths. */
  missingObjectFileIds: number[];
  checksumMismatchFileIds: number[];
}

/**
 * Read-only, non-destructive inspection of payment evidence metadata vs stored objects.
 * Never deletes evidence objects or payment records.
 */
export async function inspectEvidenceStorageConsistency(params: {
  tx: { query: <T>(sql: string, values?: unknown[]) => Promise<{ rows: T[] }> };
  config: ServerConfig;
  companyId?: number | null;
  minOrphanAgeMs?: number;
  verifyChecksums?: boolean;
  limit?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<EvidenceConsistencyReport> {
  const limit = Math.max(1, Math.min(1000, Math.floor(params.limit ?? 200)));
  const minOrphanAgeMs = Math.max(60_000, Math.floor(params.minOrphanAgeMs ?? 24 * 60 * 60 * 1000));
  const nowMs = Date.now();

  const metaRes = params.companyId
    ? await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        storage_kind: string;
        sha256_hex: string;
      }>(
        `SELECT DISTINCT f.id, f.company_id::text, f.storage_key, f.storage_kind, f.sha256_hex
           FROM stored_files f
           JOIN subscription_payment_submissions p
             ON p.company_id = f.company_id AND p.evidence_stored_file_id = f.id
          WHERE f.company_id = $1
          ORDER BY f.id DESC
          LIMIT $2`,
        [params.companyId, limit]
      )
    : await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        storage_kind: string;
        sha256_hex: string;
      }>(
        `SELECT DISTINCT f.id, f.company_id::text, f.storage_key, f.storage_kind, f.sha256_hex
           FROM stored_files f
           JOIN subscription_payment_submissions p
             ON p.company_id = f.company_id AND p.evidence_stored_file_id = f.id
          ORDER BY f.id DESC
          LIMIT $1`,
        [limit]
      );

  const missingObjectFileIds: number[] = [];
  const checksumMismatchFileIds: number[] = [];
  let providerErrorCount = 0;

  for (const row of metaRes.rows) {
    const fileId = Number(row.id);
    const companyId = Number(row.company_id);
    const res = await loadCompanyFileResult({
      config: params.config,
      companyId,
      storageKey: row.storage_key,
      storageKind: row.storage_kind,
      bucketAdapter: params.bucketAdapter,
    });
    if (res.status === 'missing') {
      missingObjectFileIds.push(fileId);
    } else if (res.status === 'unavailable') {
      providerErrorCount += 1;
    } else if (params.verifyChecksums && !verifyBufferSha256(res.buffer, row.sha256_hex)) {
      checksumMismatchFileIds.push(fileId);
    }
  }

  // Scan local disk for aged unreferenced files (dry-run count only; never deletes).
  let unreferencedLocalFileCount = 0;
  const knownLocalKeysRes = params.companyId
    ? await params.tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key FROM stored_files WHERE company_id = $1 AND storage_kind = 'local'`,
        [params.companyId]
      )
    : await params.tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key FROM stored_files WHERE storage_kind = 'local'`
      );
  const knownSet = new Set(
    knownLocalKeysRes.rows.map(r => `${Number(r.company_id)}:${sanitizeStorageFileName(r.storage_key)}`)
  );

  const rootDir = path.resolve(params.config.attachmentsDir);
  if (fs.existsSync(rootDir)) {
    const companyDirs = params.companyId
      ? [`company_${params.companyId}`]
      : fs.readdirSync(rootDir).filter(d => /^company_\d+$/.test(d));
    for (const dirName of companyDirs) {
      const m = dirName.match(/^company_(\d+)$/);
      if (!m) continue;
      const cid = Number(m[1]);
      const fullDir = path.resolve(rootDir, dirName);
      if (!fullDir.startsWith(rootDir + path.sep) || !fs.existsSync(fullDir)) continue;
      for (const entry of fs.readdirSync(fullDir)) {
        if (entry.includes('.tmp.')) continue;
        const safeName = sanitizeStorageFileName(entry);
        if (knownSet.has(`${cid}:${safeName}`)) continue;
        try {
          const stat = fs.statSync(path.join(fullDir, entry));
          if (stat.isFile() && nowMs - stat.mtimeMs >= minOrphanAgeMs) {
            unreferencedLocalFileCount += 1;
          }
        } catch {
          // Ignore unreadable transient entries
        }
      }
    }
  }

  return {
    dryRun: true,
    checkedMetadataCount: metaRes.rows.length,
    missingObjectCount: missingObjectFileIds.length,
    checksumMismatchCount: checksumMismatchFileIds.length,
    providerErrorCount,
    unreferencedLocalFileCount,
    minOrphanAgeMs,
    missingObjectFileIds: missingObjectFileIds.slice(0, 50),
    checksumMismatchFileIds: checksumMismatchFileIds.slice(0, 50),
  };
}

/**
 * Cross-checks local `stored_files` records against disk so restoring a DB
 * without its attachment payloads cannot silently appear healthy.
 */
export async function verifyLocalAttachmentsOnDisk(
  tx: { query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }> },
  companyId: number | null,
  attachmentsDir: string,
  limit = 500
): Promise<AttachmentPresenceCheck> {
  const res = companyId
    ? await tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key
           FROM stored_files
          WHERE company_id = $1 AND storage_kind = 'local'
          ORDER BY id DESC
          LIMIT $2`,
        [companyId, limit]
      )
    : await tx.query<{ company_id: string; storage_key: string }>(
        `SELECT company_id::text, storage_key
           FROM stored_files
          WHERE storage_kind = 'local'
          ORDER BY id DESC
          LIMIT $1`,
        [limit]
      );

  let missingCount = 0;
  const missingSamples: string[] = [];
  for (const row of res.rows) {
    const resolved = resolveLocalFilePath(attachmentsDir, Number(row.company_id), row.storage_key);
    if (!fs.existsSync(resolved)) {
      missingCount += 1;
      if (missingSamples.length < 5) {
        missingSamples.push(`company_${row.company_id}/${sanitizeStorageFileName(row.storage_key)}`);
      }
    }
  }
  return { checkedCount: res.rows.length, missingCount, missingSamples };
}

export interface SignedUrlResult {
  signedUrl: string;
  expiresInSeconds: number;
  objectPath: string;
}

/** Constant-time SHA-256 verification for uploaded, downloaded, or migrated buffers. */
export function verifyBufferSha256(buffer: Buffer, expectedHex: string): boolean {
  if (!expectedHex || !/^[0-9a-f]{64}$/i.test(expectedHex)) return false;
  const actualHex = crypto.createHash('sha256').update(buffer).digest('hex');
  return crypto.timingSafeEqual(
    Buffer.from(actualHex, 'hex'),
    Buffer.from(expectedHex.toLowerCase(), 'hex')
  );
}

/**
 * Generates an expiring signed URL for a private Supabase Storage object.
 * Refuses predictable public URLs and caps expiry between 30s and 3600s.
 */
export async function createSignedCompanyFileUrl(params: {
  config: ServerConfig;
  companyId: number;
  storageKey: string;
  expiresInSeconds?: number;
  storageClientOverride?: {
    createSignedUrl(
      objectPath: string,
      expiresIn: number
    ): Promise<{ data: { signedUrl?: string } | null; error: { message: string } | null }>;
  };
}): Promise<SignedUrlResult | null> {
  const { config, companyId, storageKey, storageClientOverride } = params;
  const safeKey = sanitizeStorageFileName(storageKey);
  const objectPath = `company_${companyId}/${safeKey}`;
  const ttl = Math.max(30, Math.min(3600, Math.floor(params.expiresInSeconds ?? 300)));

  if (storageClientOverride) {
    const { data, error } = await storageClientOverride.createSignedUrl(objectPath, ttl);
    if (error || !data?.signedUrl) return null;
    return { signedUrl: data.signedUrl, expiresInSeconds: ttl, objectPath };
  }

  const supabase = createSupabaseStorageClient(config);
  if (!supabase || !config.supabaseStorageBucket) return null;
  const { data, error } = await supabase.storage
    .from(config.supabaseStorageBucket)
    .createSignedUrl(objectPath, ttl);
  if (error || !data?.signedUrl) return null;
  return { signedUrl: data.signedUrl, expiresInSeconds: ttl, objectPath };
}

export interface StorageMigrationItemResult {
  fileId: number;
  companyId: number;
  storageKey: string;
  objectPath: string;
  sizeBytes: number;
  sha256Hex: string;
  status: 'completed' | 'skipped' | 'failed' | 'pending';
  error?: string;
}

export interface StorageMigrationReport {
  dryRun: boolean;
  totalFound: number;
  completed: number;
  skipped: number;
  failed: number;
  pending: number;
  localSourcePreserved: true;
  items: StorageMigrationItemResult[];
}

export interface StorageBucketAdapter {
  upload(
    objectPath: string,
    buffer: Buffer,
    options: { contentType: string; upsert: boolean }
  ): Promise<{ error: { message: string } | null }>;
  download(
    objectPath: string
  ): Promise<{ data: { arrayBuffer(): Promise<ArrayBuffer> } | null; error: { message: string } | null }>;
}

/**
 * Retryable local -> Supabase private bucket migration.
 * - Never deletes local source files.
 * - Verifies SHA-256 of source file before upload AND re-downloads to verify object integrity.
 * - Updates `stored_files.storage_kind = 'supabase'` ONLY after read-back checksum passes.
 * - Supports `dryRun: true` and injectable `bucketAdapter` for offline rehearsal tests.
 */
export async function migrateLocalFilesToSupabase(params: {
  tx: { query: <T>(sql: string, values?: unknown[]) => Promise<{ rows: T[] }> };
  config: ServerConfig;
  companyId?: number | null;
  dryRun?: boolean;
  limit?: number;
  bucketAdapter?: StorageBucketAdapter;
}): Promise<StorageMigrationReport> {
  const dryRun = Boolean(params.dryRun);
  const limit = Math.max(1, Math.min(5000, Math.floor(params.limit ?? 500)));

  let adapter: StorageBucketAdapter | null = params.bucketAdapter ?? null;
  if (!adapter && !dryRun) {
    const supabase = createSupabaseStorageClient(params.config);
    if (!supabase || !params.config.supabaseStorageBucket) {
      throw new Error(
        'Supabase Storage is not configured (SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_STORAGE_BUCKET required).'
      );
    }
    const bucket = supabase.storage.from(params.config.supabaseStorageBucket);
    adapter = {
      upload: (objectPath, buffer, options) => bucket.upload(objectPath, buffer, options),
      download: objectPath => bucket.download(objectPath),
    };
  }

  const rowsRes = params.companyId
    ? await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        content_type: string;
        size_bytes: string;
        sha256_hex: string;
      }>(
        `SELECT id::text, company_id::text, storage_key, content_type, size_bytes::text, sha256_hex
           FROM stored_files
          WHERE company_id = $1 AND storage_kind = 'local'
          ORDER BY id ASC
          LIMIT $2`,
        [params.companyId, limit]
      )
    : await params.tx.query<{
        id: string;
        company_id: string;
        storage_key: string;
        content_type: string;
        size_bytes: string;
        sha256_hex: string;
      }>(
        `SELECT id::text, company_id::text, storage_key, content_type, size_bytes::text, sha256_hex
           FROM stored_files
          WHERE storage_kind = 'local'
          ORDER BY id ASC
          LIMIT $1`,
        [limit]
      );

  const report: StorageMigrationReport = {
    dryRun,
    totalFound: rowsRes.rows.length,
    completed: 0,
    skipped: 0,
    failed: 0,
    pending: 0,
    localSourcePreserved: true,
    items: [],
  };

  for (const row of rowsRes.rows) {
    const fileId = Number(row.id);
    const companyId = Number(row.company_id);
    const safeKey = sanitizeStorageFileName(row.storage_key);
    const objectPath = `company_${companyId}/${safeKey}`;
    const expectedSha = (row.sha256_hex || '').trim().toLowerCase();
    const expectedSize = Number(row.size_bytes || 0);

    const localPath = resolveLocalFilePath(params.config.attachmentsDir, companyId, safeKey);
    if (!fs.existsSync(localPath)) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: expectedSize,
        sha256Hex: expectedSha,
        status: 'failed',
        error: 'Local source file missing on disk',
      });
      continue;
    }

    const buf = fs.readFileSync(localPath);
    if (buf.length !== expectedSize || !verifyBufferSha256(buf, expectedSha)) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'failed',
        error: 'Local source size or SHA-256 checksum mismatch',
      });
      continue;
    }

    if (dryRun) {
      report.pending += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'pending',
      });
      continue;
    }

    try {
      const { error: upErr } = await adapter!.upload(objectPath, buf, {
        contentType: row.content_type || 'application/octet-stream',
        upsert: true,
      });
      if (upErr) {
        throw new Error(`Upload failed: ${upErr.message}`);
      }

      const { data: dlData, error: dlErr } = await adapter!.download(objectPath);
      if (dlErr || !dlData) {
        throw new Error(`Post-upload verification download failed: ${dlErr?.message || 'empty payload'}`);
      }
      const verifiedBuf = Buffer.from(await dlData.arrayBuffer());
      if (verifiedBuf.length !== buf.length || !verifyBufferSha256(verifiedBuf, expectedSha)) {
        throw new Error('Post-upload SHA-256 verification mismatch');
      }

      await params.tx.query(
        `UPDATE stored_files SET storage_kind = 'supabase' WHERE company_id = $1 AND id = $2`,
        [companyId, fileId]
      );

      report.completed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'completed',
      });
    } catch (err: any) {
      report.failed += 1;
      report.items.push({
        fileId,
        companyId,
        storageKey: safeKey,
        objectPath,
        sizeBytes: buf.length,
        sha256Hex: expectedSha,
        status: 'failed',
        error: err?.message || String(err),
      });
    }
  }

  return report;
}


