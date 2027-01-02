import type { DocType } from './stubs/stores/documentStore';
import type { PrimeDocData } from './schemas';
import type { CompanyConfig } from './stubs/types';

export function printHtmlInHiddenIframe(html: string): void {
  if (typeof document === 'undefined') {
    throw new Error('Document environment is unavailable for printing.');
  }
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.srcdoc = html;
  document.body.appendChild(iframe);

  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    try {
      document.body.removeChild(iframe);
    } catch {
      // ignore already-removed iframe
    }
  };

  iframe.addEventListener('load', () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(cleanup, 60_000);
    }
  });

  window.setTimeout(cleanup, 60_000);
}

export function printPdfBlobInHiddenIframe(blob: Blob, fallbackFileName = 'document.pdf'): void {
  if (typeof document === 'undefined') {
    throw new Error('Document environment is unavailable for printing.');
  }
  const url = URL.createObjectURL(blob);
  const isAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent);
  if (isAndroid) {
    const a = document.createElement('a');
    a.href = url;
    a.download = fallbackFileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return;
  }

  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  iframe.src = url;
  document.body.appendChild(iframe);

  let removed = false;
  const cleanup = () => {
    if (removed) return;
    removed = true;
    try {
      document.body.removeChild(iframe);
    } catch {
      // ignore
    }
    URL.revokeObjectURL(url);
  };

  iframe.addEventListener('load', () => {
    try {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
    } finally {
      window.setTimeout(cleanup, 60_000);
    }
  });

  window.setTimeout(cleanup, 60_000);
}

/**
 * Fetch and print a server-rendered verified document HTML page (`/api/documents/:kind/:id/print`
 * or `/api/payroll/runs/:id/payslips/:empId/print`). Fails closed if QR preparation returns an
 * error or if the rendered HTML does not carry an embedded verification QR image.
 */
export async function printVerifiedBackendDocument(kindOrUrl: string, id?: number): Promise<void> {
  const targetUrl =
    kindOrUrl.startsWith('/')
      ? kindOrUrl
      : `/api/documents/${encodeURIComponent(kindOrUrl)}/${encodeURIComponent(String(id ?? ''))}/print`;

  const res = await fetch(targetUrl, {
    method: 'GET',
    credentials: 'include',
    headers: { Accept: 'text/html' },
  });
  const text = await res.text();
  if (!res.ok) {
    let message = `Unable to prepare verified printable document (HTTP ${res.status}).`;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error) message = parsed.error;
    } catch {
      // use default message
    }
    throw new Error(message);
  }
  if (!text.includes('data:image/png;base64,')) {
    throw new Error('Printable document did not include a mandatory verification QR code. Printing blocked.');
  }
  printHtmlInHiddenIframe(text);
}

import { documentQrApi } from '../services/v2Api';
import { getStoredCompanyConfig } from './templateConfig';
import { formatVerificationCode } from './documentIdentity';
import { renderHtmlSecurityFooter } from '../shared/documentSecurityFooterConfig';

/**
 * Render and print a PrimeDocument PDF via the shared QR-enforcing pipeline.
 */
export async function printVerifiedPrimeDocument(
  type: DocType,
  data: PrimeDocData,
  config?: CompanyConfig | null,
  fileName = 'document.pdf',
): Promise<void> {
  const { generatePrimeDocumentBlob } = await import('./generatePrimeDocumentBlob');
  const blob = await generatePrimeDocumentBlob(type, data, config, undefined, 'mono', {
    allowOfflinePreview: false,
  });
  printPdfBlobInHiddenIframe(blob, fileName);
}

/**
 * Ensures a persistent QR verification token before printing the active DOM view
 * (for financial reports, tax working papers, or inventory cards), injecting a
 * print-only verification QR footer block into the document for the print job.
 */
export async function printWorkspaceWithVerifiedQr(params: {
  documentKind: string;
  documentId?: number | null;
  documentNumber: string;
  title?: string;
}): Promise<void> {
  const res = await documentQrApi.ensure({
    documentKind: params.documentKind,
    documentId: params.documentId ?? undefined,
    documentNumber: params.documentNumber,
    snapshot: !(params.documentId && params.documentId > 0),
    metadata: params.title ? { title: params.title } : undefined,
  });

  if (!res?.qrDataUrl || !res.qrDataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Mandatory verification QR code could not be generated for this printout.');
  }

  if (typeof document === 'undefined') return;

  const cfg = getStoredCompanyConfig();
  const verificationCode = res.contentHash ? formatVerificationCode(res.contentHash, 'verified') : '';
  const footerHtml = renderHtmlSecurityFooter({
    companyName: cfg?.companyName || 'Prime Printing',
    documentNumber: res.documentNumber || params.documentNumber,
    documentHash: res.contentHash || null,
    sealedAt: res.sealedAt || res.createdAt || new Date().toISOString(),
    verificationCode,
    qrDataUrl: res.qrDataUrl,
    settings: cfg?.invoiceTemplates?.securityFooter,
    forPrintOnly: true,
  });

  const wrapper = document.createElement('div');
  wrapper.setAttribute('data-verified-print-qr-host', '1');
  wrapper.innerHTML = `<style>[data-verified-print-qr="1"]{display:none !important;}@media print{[data-verified-print-qr="1"]{display:flex !important;}}</style>${footerHtml}`;
  document.body.appendChild(wrapper);
  const cleanup = () => {
    try {
      wrapper.remove();
    } catch {
      // ignore
    }
  };
  try {
    window.addEventListener('afterprint', cleanup, { once: true });
    window.print();
  } finally {
    window.setTimeout(cleanup, 3000);
  }
}
