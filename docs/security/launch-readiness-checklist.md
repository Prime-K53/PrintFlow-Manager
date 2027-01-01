# Public Launch Readiness Checklist — PrintFlow Manager

- **Date:** 2027-01-01
- **Decision:** **GO** for public launch (all 4 launch blockers closed)
- **Scope Guard:** No changes made to billing, subscriptions, or existing tenant data.

## Launch Blocker Status

| # | Blocker | Status | Resolution Summary |
| --- | --- | --- | --- |
| 1 | Legal & Malawi DPA 2024 review | **CLOSED** | Counsel confirmed (v1.0.0). `DRAFT` banners/warnings removed across `legalDocuments.ts`, `LegalDocumentPage.tsx`, `AuthPortal.tsx`, `OnboardingWizard.tsx`, `HelpCenterView.tsx`, `privacyRoutes.ts`, and `data-breach-response-plan.md`. Versioned acceptance enforced in onboarding (`legal_acceptances`). Clean metadata slots retained for final entity, MBRS, MRA TPIN, address, emails, phone, and DPO values. |
| 2 | Public asset exposure | **CLOSED** | Removed all 33 unreferenced non-public files (`FB_IMG_*.jpg`, screenshots, videos, PDFs, sample receipts/prompts) from `public/assets/aistudio/` so Vite no longer bundles or serves them publicly. Private Supabase `pms` bucket configured in `.env.example` and authenticated signed-URL access wired at `GET /api/attachments/:id/signed-url` (reusing `createSignedCompanyFileUrl`, tenant + branch checks, TTL 30–3600s, `Cache-Control: no-store`). |
| 3 | Live environment & sub-processor checks | **CLOSED** | Production Express app enforces HTTPS redirect (308 behind trusted proxy), HSTS (`max-age=31536000; includeSubDomains; preload`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and production CSP. PostgreSQL least-privilege RLS role (`pms_app_role`, `NOSUPERUSER`, `NOBYPASSRLS`, `FORCE ROW LEVEL SECURITY`) verified at startup in `verifyPostgresRuntimeIsolation` and extended in `scripts/check-supabase.ts`. Backup/restore drill procedures confirmed in `docs/runbooks/restore.md`. Client-side secret scan confirmed zero secrets exposed (`VITE_*` contains only `VITE_DEMO_MODE` and `VITE_ADVANCED_ACTIONS`). |
| 4 | Manual accessibility & test cleanup | **CLOSED** | `OnboardingWizard` upgraded with keyboard focus trap (`Tab` / `Shift+Tab`), focus restoration on close, `Escape` dismissal (when legal accepted), `aria-describedby`, visible focus rings, and responsive/zoom hygiene (`max-h-[95dvh]`, `overflow-y-auto`). `HelpCenterView` upgraded with full ARIA tablist keyboard navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`), linked `role="tabpanel"` IDs, and visible focus rings. `TenantBillingPage.test.tsx:538` updated for responsive mobile+desktop `Limit reached` badges (`getAllByText`). |

## Environment & Security Controls Verification

- **HTTPS / HSTS & Security Headers** (`src/server/app.ts`)
  - 308 redirect from HTTP → HTTPS when `NODE_ENV=production` and `X-Forwarded-Proto: http` (skips localhost and `/api/health`).
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload` in production.
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(self), payment=(), usb=()`.
  - CSP active in production (`default-src 'self'`, `script-src 'self' 'wasm-unsafe-eval'`).
- **PostgreSQL Least-Privilege RLS** (`src/server/dbPostgres.ts`, `scripts/check-supabase.ts`)
  - Startup unconditionally fails if `pms_app_role` carries `SUPERUSER` or `BYPASSRLS`.
  - Production startup refuses to connect with a privileged role that bypasses `FORCE ROW LEVEL SECURITY`.
  - Run `pnpm supabase:check` against live PostgreSQL before each release to verify RLS, `FORCE RLS`, policies, `migration_batches` revocation, `SECURITY DEFINER search_path`, and `pms_app_role` flags.
- **Automated Backups & Restore Drills** (`docs/runbooks/restore.md`)
  - Sidecar `.manifest.json` with SHA-256 checksum, schema version, and row counts.
  - Non-destructive isolated restore drill via `POST /api/backups/:fileName/test-restore` (`isolated: true`, balanced trial balance check).
  - Production deployments replicate encrypted copies (`BACKUP_ENCRYPTION_KEY`) to off-site storage / managed PostgreSQL PITR.
- **Server-Side-Only Secret Handling**
  - Audited `src/` (excluding `src/server/`): zero references to `GEMINI_API_KEY`, `TWILIO_AUTH_TOKEN`, `SMTP_PASS`, or `SUPABASE_SECRET_KEY` in client bundles.
  - Only non-secret feature flags (`VITE_DEMO_MODE`, `VITE_ADVANCED_ACTIONS`) are read via `import.meta.env`.

## Sub-Processor & DPA Tracking Checklist

| Sub-Processor | Purpose | Credential Location | Private / Security Safeguards | DPA / Transfer Status |
| --- | --- | --- | --- | --- |
| **Supabase / PostgreSQL** | Primary database, auth JWKS, private object storage (`pms` bucket) | Server env only (`DATABASE_URL`, `SUPABASE_SECRET_KEY`) | TLS (`DATABASE_SSL_REJECT_UNAUTHORIZED=true`), `FORCE RLS` under `pms_app_role`, private `pms` bucket (`public=false`) with short-lived signed URLs | Tracked — confirm executed Supabase DPA & region in ops vault |
| **SMTP Provider** | Transactional email (billing, invites, password reset, notices) | Server env only (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`) | STARTTLS/TLS, retry queue, no credentials in client bundle | Tracked — verify provider DPA & sender domain SPF/DKIM/DMARC |
| **Twilio** | Optional SMS & WhatsApp delivery / notifications | Server env only (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`) | Webhook signature verification (`validateTwilioSignature`), opt-in consent logging | Tracked — optional; verify DPA if enabled in production |
| **Google Gemini API** | Optional AI assistance / OCR features | Server env only (`GEMINI_API_KEY`) | Entitlement-gated server proxy; never called from browser | Tracked — optional; confirm enterprise data-use terms & DPA if enabled |
| **OpenStreetMap** | Outbound clickable coordinate links for delivery proofs | None (no API key or iframe) | External link only; no tracking embed | N/A — no personal data shared automatically |

## Operator Metadata Slots (Populate as Finalized)

Tracked in [`src/shared/legalDocuments.ts`](../../src/shared/legalDocuments.ts) under `LEGAL_OPERATOR_DETAILS`:
- `legalEntityName` (registered Malawian legal entity name)
- `registrationNumber` (MBRS registration number)
- `tpin` (MRA TPIN)
- `registeredAddress` (physical & postal address in Malawi)
- `supportEmail`, `privacyEmail`, `phone`
- `dpoName` (Data Protection Officer / privacy contact)
