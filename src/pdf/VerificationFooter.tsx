import React from 'react';
import QRCode from 'qrcode';
import { View, Text, Image, Svg, Path, Rect } from '@react-pdf/renderer';
import { monoText, monoFill, monoLine, monoInk } from './pdfPrintMode.ts';
import type { PrimeColorMode } from './pdfPrintMode.ts';
import {
  formatFingerprintSummary,
  formatSealedTimestamp,
  formatVerificationCode,
} from './documentIdentity.ts';
import { resolvePdfQrCodeSource } from './companyAssetUtils';
import {
  DEFAULT_SECURITY_EMERALD_HEX,
  normalizeDocumentSecurityFooterSettings,
  resolveCompactnessPaddingPt,
  resolvePdfQrBoxSize,
  type DocumentSecurityFooterSettings,
} from '../shared/documentSecurityFooterConfig.ts';

export interface VerificationFooterBoxProps {
  companyName: string;
  companyPhone?: string;
  companyWebsite?: string;
  documentNumber?: string;
  documentHash?: string | null;
  sealedAt?: string | null;
  qrDataUrl?: string;
  qrPayload?: string;
  verificationUrl?: string;
  fontScale?: number;
  colorMode?: PrimeColorMode;
  unverifiableDraft?: boolean;
  variant?: 'default' | 'compact';
  securityFooter?: Partial<DocumentSecurityFooterSettings> | null;
}

interface VectorQrGrid {
  viewSize: number;
  pathData: string;
}

function buildVectorQr(payload: string): VectorQrGrid | null {
  const clean = String(payload || '').trim();
  if (!clean) return null;
  try {
    // Use 'M' for short payloads and 'L' for long signed verification URLs so
    // module squares stay thicker and reliably scannable even at ~40pt.
    const level = clean.length > 100 ? 'L' : 'M';
    const qr = QRCode.create(clean, { errorCorrectionLevel: level });
    const count = qr.modules.size;
    const quiet = 2;
    const viewSize = count + quiet * 2;
    let d = '';
    for (let r = 0; r < count; r += 1) {
      let c = 0;
      while (c < count) {
        if (!qr.modules.get(r, c)) {
          c += 1;
          continue;
        }
        const startC = c;
        while (c < count && qr.modules.get(r, c)) {
          c += 1;
        }
        const width = c - startC;
        d += `M${startC + quiet} ${r + quiet}h${width}v1h-${width}z`;
      }
    }
    return { viewSize, pathData: d };
  } catch {
    return null;
  }
}

function extractVerifyHost(rawUrl?: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const withProto = /^https?:\/\//i.test(clean) ? clean : `https://${clean}`;
    const parsed = new URL(withProto);
    const host = parsed.host.replace(/^www\./i, '');
    if (!host || host.length > 36) return '';
    return host;
  } catch {
    return '';
  }
}

function resolveVerifyDisplayUrl(
  verificationUrl?: string,
  qrPayload?: string,
  companyWebsite?: string,
): string {
  for (const candidate of [verificationUrl, qrPayload]) {
    const clean = String(candidate || '').trim();
    if (/^https?:\/\//i.test(clean)) {
      const host = extractVerifyHost(clean);
      if (host) {
        return host.toLowerCase().startsWith('verify.') ? host : `${host}/verify`;
      }
    }
  }
  const websiteHost = extractVerifyHost(companyWebsite);
  if (websiteHost) {
    return websiteHost.toLowerCase().startsWith('verify.') ? websiteHost : `${websiteHost}/verify`;
  }
  return '/verify';
}

const ShieldIcon = ({
  size,
  color,
  isUnsealed,
  fill,
}: {
  size: number;
  color: string;
  isUnsealed: boolean;
  fill?: string;
}) => (
  <Svg width={size} height={size} viewBox="0 0 24 24">
    <Path
      d="M12 2.5 L19.5 5.5 V11.2 C19.5 16.2 16.2 20.1 12 21.5 C7.8 20.1 4.5 16.2 4.5 11.2 V5.5 Z"
      stroke={color}
      strokeWidth={1.9}
      strokeLinejoin="round"
      fill={fill || 'none'}
    />
    {isUnsealed ? (
      <>
        <Path
          d="M12 8.2 V13.2"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          fill="none"
        />
        <Path
          d="M12 16.3 L12.01 16.3"
          stroke={color}
          strokeWidth={2.4}
          strokeLinecap="round"
          fill="none"
        />
      </>
    ) : (
      <Path
        d="M8.8 12.1 L11 14.3 L15.4 9.7"
        stroke={color}
        strokeWidth={2.1}
        strokeLinecap="round"
        strokeLinejoin="round"
        fill="none"
      />
    )}
  </Svg>
);

/**
 * Enterprise-grade Document Security & Verification Footer supporting 4 styles:
 * - `premium_compact` (default): balanced verification badge, ref, issuer, fingerprint,
 *   sealed timestamp, signature validity, verification code pill, and permanent vector QR.
 * - `qr_minimal`: ultra-lean single verification statement + permanent QR on the right.
 * - `badge_qr`: refined verification shield emblem, status, ref, sealing timestamp,
 *   signature validity, subtle vertical divider, code pill, and permanent QR.
 * - `text_minimal`: authoritative typographic verification statement + permanent QR.
 *
 * INVARIANT: The QR code slot is ALWAYS rendered in every style and configuration.
 */
export const VerificationFooterBox = ({
  companyName,
  companyWebsite,
  documentNumber,
  documentHash,
  sealedAt,
  qrDataUrl,
  qrPayload,
  verificationUrl,
  fontScale = 1,
  colorMode = 'brand',
  unverifiableDraft = false,
  variant = 'default',
  securityFooter,
}: VerificationFooterBoxProps) => {
  const mode: PrimeColorMode = colorMode ?? 'brand';
  const cfg = normalizeDocumentSecurityFooterSettings(securityFooter);
  const isUnsealed = Boolean(unverifiableDraft);

  const navyInk = monoText(mode, cfg.accentColor);
  const emeraldHex = DEFAULT_SECURITY_EMERALD_HEX;
  const dividerColor = monoLine(mode, '#cbd5e1');
  const subtleTextColor = monoText(mode, '#5b6b63');
  const mutedTextColor = monoText(mode, '#64748b');

  // Badge appearance honors subtle / outline / filled while preserving amber draft state.
  const badgeTextColor = isUnsealed
    ? '#9a5b08'
    : cfg.badgeAppearance === 'filled'
      ? '#ffffff'
      : '#166b4c';
  const badgeBgColor = isUnsealed
    ? '#fdf3dc'
    : cfg.badgeAppearance === 'filled'
      ? emeraldHex
      : cfg.badgeAppearance === 'outline'
        ? '#ffffff'
        : '#e6f4ee';
  const badgeBorderColor = isUnsealed
    ? '#e5bc63'
    : cfg.badgeAppearance === 'subtle'
      ? '#8dd0b3'
      : emeraldHex;

  const issuedBy = cfg.showCompanyName ? String(companyName || '').trim() || 'Prime Printing' : '';
  const referenceDisplay = cfg.showDocumentNumber ? String(documentNumber || '').trim() : '';

  const hash = String(documentHash || '').trim();
  const fingerprintDisplay =
    !isUnsealed && cfg.showFingerprint && hash ? formatFingerprintSummary(hash) || '—' : '';
  const verificationCode =
    !isUnsealed && cfg.showVerificationCode && hash
      ? formatVerificationCode(hash, 'verified')
      : '';
  const sealedDisplay =
    !isUnsealed && cfg.showSealedTimestamp ? formatSealedTimestamp(sealedAt) : '';
  const sigValidityText = cfg.showSignatureValidity ? 'Valid without a signature.' : '';

  const rawQrText = !isUnsealed ? String(qrPayload || verificationUrl || '').trim() : '';
  const vectorQr = rawQrText ? buildVectorQr(rawQrText) : null;
  const qrSource = !isUnsealed ? resolvePdfQrCodeSource(String(qrDataUrl || '').trim()) : '';

  const verifyDisplay = isUnsealed
    ? resolveVerifyDisplayUrl(verificationUrl, qrPayload, companyWebsite)
    : 'Scan the QR Code';

  const fs = Math.min(1.25, Math.max(0.9, fontScale));
  const pillSize = Number(Math.max(8, 8.2 * fs).toFixed(2));
  const refSize = Number(Math.max(8, 8.6 * fs).toFixed(2));
  const metaSize = Number(Math.max(8, 7.6 * fs).toFixed(2));
  const metaSizeLarge = Number((metaSize + 1).toFixed(2));
  const urlSize = Number(Math.max(7.5, 7.5 * fs).toFixed(2));
  const codeSize = Number(Math.max(8, 8.0 * fs).toFixed(2));

  const qrBoxSize = resolvePdfQrBoxSize(cfg.qrSize, cfg.style, variant);
  const qrInnerSize = qrBoxSize - 4;
  const pad = resolveCompactnessPaddingPt(cfg.compactness);
  const justifyContent =
    cfg.alignment === 'left'
      ? 'flex-start'
      : cfg.alignment === 'right'
        ? 'flex-end'
        : 'space-between';

  const statusLabel = isUnsealed ? 'Not sealed yet' : 'Digitally verified';

  // Permanent QR code frame — NEVER omitted regardless of style or company toggles.
  const qrNode = isUnsealed ? (
    <View
      style={{
        width: qrBoxSize,
        height: qrBoxSize,
        backgroundColor: monoFill(mode, '#f8fafc'),
        borderWidth: 0.75,
        borderColor: monoLine(mode, '#cbd5e1'),
        borderRadius: 3,
        padding: 3,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Text
        style={{
          fontSize: 8,
          color: monoText(mode, '#64748b'),
          textAlign: 'center',
          lineHeight: 1.25,
        }}
      >
        Seal to
      </Text>
      <Text
        style={{
          fontSize: 8,
          color: monoText(mode, '#64748b'),
          textAlign: 'center',
          lineHeight: 1.25,
        }}
      >
        get QR
      </Text>
    </View>
  ) : (
    <View
      style={{
        width: qrBoxSize,
        height: qrBoxSize,
        backgroundColor: '#ffffff',
        borderWidth: 0.5,
        borderColor: monoLine(mode, '#cbd5e1'),
        borderRadius: 3,
        padding: 1.5,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      {vectorQr ? (
        <Svg
          width={qrInnerSize}
          height={qrInnerSize}
          viewBox={`0 0 ${vectorQr.viewSize} ${vectorQr.viewSize}`}
        >
          <Rect
            x={0}
            y={0}
            width={vectorQr.viewSize}
            height={vectorQr.viewSize}
            fill="#ffffff"
          />
          <Path d={vectorQr.pathData} fill="#000000" />
        </Svg>
      ) : qrSource ? (
        <Image src={qrSource} style={{ width: qrInnerSize, height: qrInnerSize }} />
      ) : (
        <View
          style={{
            width: qrInnerSize,
            height: qrInnerSize,
            backgroundColor: monoFill(mode, '#f1f5f9'),
          }}
        />
      )}
    </View>
  );

  const codeBadgeNode =
    isUnsealed || verificationCode ? (
      <View
        style={{
          borderRadius: 3.5,
          backgroundColor: isUnsealed
            ? monoFill(mode, '#e2e8f0')
            : monoFill(mode, '#103b31'),
          paddingHorizontal: 6.5,
          paddingVertical: 2.2,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text
          style={{
            fontFamily: 'Courier',
            fontWeight: 'bold',
            fontSize: codeSize,
            letterSpacing: 0.4,
            color: isUnsealed ? monoText(mode, '#64748b') : '#ffffff',
            lineHeight: 1.15,
            maxLines: 1,
          }}
        >
          {isUnsealed ? '---- ---- ----' : verificationCode}
        </Text>
      </View>
    ) : null;

  const statusPillNode = (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3.5,
        borderRadius: 999,
        borderWidth: 0.75,
        borderColor: monoLine(mode, badgeBorderColor),
        backgroundColor: monoFill(mode, badgeBgColor),
        paddingHorizontal: 6.5,
        paddingVertical: 2,
        flexShrink: 0,
      }}
    >
      <ShieldIcon
        size={9.5}
        color={isUnsealed ? monoInk(mode, '#9a5b08') : cfg.badgeAppearance === 'filled' ? '#ffffff' : monoInk(mode, '#166b4c')}
        isUnsealed={isUnsealed}
      />
      <Text
        style={{
          fontSize: pillSize,
          fontWeight: 'bold',
          color: cfg.badgeAppearance === 'filled' && !isUnsealed ? '#ffffff' : monoText(mode, badgeTextColor),
          lineHeight: 1.15,
          maxLines: 1,
        }}
      >
        {statusLabel}
      </Text>
    </View>
  );

  // ---- STYLE 2: QR Minimal ----
  if (cfg.style === 'qr_minimal') {
    const inlineBits = [
      referenceDisplay,
      sealedDisplay ? `Sealed ${sealedDisplay}` : '',
      sigValidityText,
    ].filter(Boolean);
    return (
      <View
        wrap={false}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent,
          gap: 10,
          borderTopWidth: 0.6,
          borderTopColor: dividerColor,
          paddingTop: pad.top,
          paddingBottom: pad.bottom,
        }}
      >
        <View
          style={{
            flex: cfg.alignment === 'spread' ? 1 : undefined,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 6,
          }}
        >
          <ShieldIcon
            size={10}
            color={monoInk(mode, isUnsealed ? '#9a5b08' : emeraldHex)}
            isUnsealed={isUnsealed}
          />
          <Text
            style={{
              fontSize: metaSizeLarge,
              fontWeight: 'bold',
              color: monoText(mode, isUnsealed ? '#9a5b08' : emeraldHex),
              maxLines: 1,
            }}
          >
            {statusLabel}
          </Text>
          {inlineBits.length > 0 ? (
            <Text
              style={{
                flex: cfg.alignment === 'spread' ? 1 : undefined,
                minWidth: 0,
                fontSize: metaSize,
                color: mutedTextColor,
                maxLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              {`· ${inlineBits.join(' · ')}`}
            </Text>
          ) : null}
        </View>
        {qrNode}
      </View>
    );
  }

  // ---- STYLE 3: Badge + QR ----
  if (cfg.style === 'badge_qr') {
    const metaLine = [
      referenceDisplay ? `Ref ${referenceDisplay}` : '',
      sealedDisplay ? `Sealed ${sealedDisplay}` : '',
      fingerprintDisplay ? `Fingerprint ${fingerprintDisplay}` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');

    return (
      <View
        wrap={false}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent,
          borderTopWidth: 0.75,
          borderTopColor: dividerColor,
          paddingTop: pad.top + 1,
          paddingBottom: pad.bottom,
          gap: 10,
        }}
      >
        <View
          style={{
            flex: cfg.alignment === 'spread' ? 1 : undefined,
            minWidth: 0,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 9,
          }}
        >
          <View
            style={{
              width: 28,
              height: 28,
              borderRadius: 5,
              borderWidth: 0.75,
              borderColor: monoLine(mode, isUnsealed ? '#e5bc63' : '#cbd5e1'),
              backgroundColor: monoFill(mode, isUnsealed ? '#fdf6e7' : '#f8fafc'),
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <ShieldIcon
              size={15}
              color={monoInk(mode, isUnsealed ? '#9a5b08' : emeraldHex)}
              isUnsealed={isUnsealed}
            />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <Text
                style={{
                  fontSize: refSize,
                  fontWeight: 'bold',
                  color: monoText(mode, isUnsealed ? '#9a5b08' : emeraldHex),
                  lineHeight: 1.15,
                  maxLines: 1,
                }}
              >
                {statusLabel}
              </Text>
              {issuedBy ? (
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: refSize,
                    fontWeight: 'bold',
                    color: navyInk,
                    lineHeight: 1.15,
                    maxLines: 1,
                    textOverflow: 'ellipsis',
                  }}
                >
                  {`· ${issuedBy}`}
                </Text>
              ) : null}
            </View>
            {isUnsealed ? (
              <Text
                style={{
                  marginTop: 2,
                  fontSize: metaSize,
                  color: subtleTextColor,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                }}
              >
                No fingerprint recorded. Seal before printing.
              </Text>
            ) : (
              <>
                {metaLine ? (
                  <Text
                    style={{
                      marginTop: 2,
                      fontFamily: 'Courier',
                      fontSize: metaSize,
                      color: monoText(mode, '#475569'),
                      lineHeight: 1.2,
                      maxLines: 1,
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {metaLine}
                  </Text>
                ) : null}
                {sigValidityText ? (
                  <Text
                    style={{
                      marginTop: 1,
                      fontSize: metaSize,
                      color: mutedTextColor,
                      maxLines: 1,
                    }}
                  >
                    {sigValidityText}
                  </Text>
                ) : null}
              </>
            )}
          </View>
        </View>

        <View
          style={{
            width: 0,
            borderLeftWidth: 0.75,
            borderLeftColor: dividerColor,
            alignSelf: 'stretch',
            marginVertical: 2,
          }}
        />

        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <View style={{ alignItems: 'flex-end', justifyContent: 'center', gap: 3 }}>
            <Text style={{ fontSize: urlSize, color: mutedTextColor, maxLines: 1 }}>
              {verifyDisplay}
            </Text>
            {codeBadgeNode}
          </View>
          {qrNode}
        </View>
      </View>
    );
  }

  // ---- STYLE 4: Text Minimal ----
  if (cfg.style === 'text_minimal') {
    const lineTwoParts = [
      issuedBy,
      referenceDisplay ? `Ref ${referenceDisplay}` : '',
      sealedDisplay ? `Sealed ${sealedDisplay}` : '',
      fingerprintDisplay ? `Fingerprint ${fingerprintDisplay}` : '',
    ].filter(Boolean);

    return (
      <View
        wrap={false}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent,
          gap: 10,
          borderTopWidth: 0.6,
          borderTopColor: dividerColor,
          paddingTop: pad.top,
          paddingBottom: pad.bottom,
        }}
      >
        <View style={{ flex: cfg.alignment === 'spread' ? 1 : undefined, minWidth: 0 }}>
          <Text
            style={{
              fontSize: metaSizeLarge,
              fontWeight: 'bold',
              color: navyInk,
              lineHeight: 1.2,
              maxLines: 1,
            }}
          >
            {`${statusLabel}${sigValidityText ? ` · ${sigValidityText}` : ''}`}
          </Text>
          {lineTwoParts.length > 0 ? (
            <Text
              style={{
                marginTop: 2,
                fontSize: metaSize,
                color: mutedTextColor,
                lineHeight: 1.2,
                maxLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              {lineTwoParts.join(' · ')}
            </Text>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {codeBadgeNode}
          {qrNode}
        </View>
      </View>
    );
  }

  // ---- STYLE 1: Premium Compact (Default) ----
  return (
    <View
      wrap={false}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent,
        borderTopWidth: 0.75,
        borderTopStyle: 'dashed',
        borderTopColor: dividerColor,
        paddingTop: variant === 'compact' ? pad.top : pad.top + 1,
        paddingBottom: pad.bottom,
      }}
    >
      {/* Left: status badge + reference/issuer row, fingerprint/sealed/signature row */}
      <View style={{ flex: cfg.alignment === 'spread' ? 1 : undefined, minWidth: 0, paddingRight: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {statusPillNode}

          {referenceDisplay ? (
            <Text
              style={{
                fontFamily: 'Courier',
                fontWeight: 'bold',
                fontSize: refSize,
                color: navyInk,
                lineHeight: 1.15,
                maxLines: 1,
                flexShrink: 0,
              }}
            >
              {referenceDisplay}
            </Text>
          ) : null}

          {issuedBy ? (
            <Text
              style={{
                flex: cfg.alignment === 'spread' ? 1 : undefined,
                minWidth: 0,
                fontWeight: 'bold',
                fontSize: refSize,
                color: monoText(mode, '#0f172a'),
                lineHeight: 1.15,
                maxLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              {issuedBy}
            </Text>
          ) : null}
        </View>

        <View style={{ marginTop: pad.gap }}>
          {isUnsealed ? (
            <Text
              style={{
                fontSize: metaSize,
                color: subtleTextColor,
                lineHeight: 1.25,
                maxLines: 1,
                textOverflow: 'ellipsis',
              }}
            >
              No fingerprint recorded. Seal before printing.
            </Text>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: subtleTextColor,
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                }}
              >
                {cfg.showFingerprint ? `Fingerprint ${fingerprintDisplay || '—'}` : ''}
              </Text>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: subtleTextColor,
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                  textAlign: 'center',
                }}
              >
                {sealedDisplay ? `Sealed ${sealedDisplay}` : ''}
              </Text>
              <Text
                style={{
                  flex: 1,
                  minWidth: 0,
                  fontSize: metaSizeLarge,
                  color: subtleTextColor,
                  lineHeight: 1.25,
                  maxLines: 1,
                  textOverflow: 'ellipsis',
                  textAlign: 'right',
                }}
              >
                {sigValidityText}
              </Text>
            </View>
          )}
        </View>
      </View>

      {/* Center: subtle dashed vertical divider */}
      <View
        style={{
          width: 0,
          borderLeftWidth: 0.75,
          borderLeftStyle: 'dashed',
          borderLeftColor: dividerColor,
          alignSelf: 'stretch',
          marginVertical: 1,
        }}
      />

      {/* Right: verification label + code pill + permanent QR */}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingLeft: 10,
          flexShrink: 0,
        }}
      >
        <View style={{ alignItems: 'center', justifyContent: 'center', gap: 3.5 }}>
          <Text
            style={{
              fontSize: urlSize,
              color: monoText(mode, '#475569'),
              textAlign: 'center',
              lineHeight: 1.2,
              maxLines: 1,
            }}
          >
            {verifyDisplay}
          </Text>
          {codeBadgeNode}
        </View>

        {qrNode}
      </View>
    </View>
  );
};
