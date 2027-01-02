import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS,
  DOCUMENT_SECURITY_FOOTER_STYLES,
  normalizeDocumentSecurityFooterSettings,
  renderHtmlSecurityFooter,
  resolveHtmlQrPx,
  resolvePdfQrBoxSize,
} from './documentSecurityFooterConfig.ts';

test('normalizeDocumentSecurityFooterSettings forces qrAlwaysVisible to true even when caller attempts false', () => {
  const normalized = normalizeDocumentSecurityFooterSettings({
    style: 'qr_minimal',
    qrAlwaysVisible: false,
    showQr: false,
    accentColor: '#1E3A5F',
    qrSize: 'lg',
  } as any);

  assert.equal(normalized.style, 'qr_minimal');
  assert.equal(normalized.qrAlwaysVisible, true);
  assert.equal(normalized.accentColor, '#1e3a5f');
  assert.equal(normalized.qrSize, 'lg');
});

test('normalizeDocumentSecurityFooterSettings rejects invalid enum and hex color values cleanly', () => {
  const normalized = normalizeDocumentSecurityFooterSettings(
    {
      style: 'hidden_style' as any,
      qrSize: 'zero' as any,
      badgeAppearance: 'neon' as any,
      accentColor: 'javascript:alert(1)',
      alignment: 'diagonal' as any,
      compactness: 'giant' as any,
    },
    '#0f2744'
  );

  assert.equal(normalized.style, DEFAULT_DOCUMENT_SECURITY_FOOTER_SETTINGS.style);
  assert.equal(normalized.qrSize, 'md');
  assert.equal(normalized.badgeAppearance, 'subtle');
  assert.equal(normalized.accentColor, '#0f2744');
  assert.equal(normalized.alignment, 'spread');
  assert.equal(normalized.compactness, 'standard');
  assert.equal(normalized.qrAlwaysVisible, true);
});

test('QR sizes always remain positive and scannable across all styles', () => {
  for (const style of DOCUMENT_SECURITY_FOOTER_STYLES) {
    assert.ok(resolvePdfQrBoxSize('sm', style) >= 38);
    assert.ok(resolvePdfQrBoxSize('md', style) >= 42);
    assert.ok(resolvePdfQrBoxSize('lg', style) >= 54);
    assert.ok(resolveHtmlQrPx('sm', style) >= 44);
    assert.ok(resolveHtmlQrPx('md', style) >= 48);
    assert.ok(resolveHtmlQrPx('lg', style) >= 64);
  }
});

test('renderHtmlSecurityFooter includes permanent QR image in all 4 styles and escapes untrusted text', () => {
  const fakePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

  for (const style of DOCUMENT_SECURITY_FOOTER_STYLES) {
    const html = renderHtmlSecurityFooter({
      companyName: 'Acme <script>alert(1)</script> Press',
      documentNumber: 'INV-1001" onmouseover="x()',
      documentHash: '7f3a91c2b55c28a1d3e9f40123456789',
      sealedAt: '2026-12-14T09:42:00Z',
      verificationCode: 'ABCD-EFGH-JKLM',
      qrDataUrl: fakePng,
      settings: { style, qrAlwaysVisible: false as any },
    });

    assert.ok(html.includes(fakePng), `style ${style} must keep QR image visible`);
    assert.ok(!html.includes('<script>'), `style ${style} must escape HTML tags`);
    assert.ok(!html.includes('onmouseover="x()'), `style ${style} must escape attributes`);
  }
});
