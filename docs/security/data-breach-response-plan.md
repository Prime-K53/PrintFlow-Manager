# Data Breach Response Plan (DRAFT) — PrintFlow Manager

> **Status:** DRAFT operational plan aligned with Malawi Data Protection Act, 2024 concepts for review by a qualified Malawian lawyer. This document is **not** legal advice and does not claim legal compliance. Replace every `[TO CONFIRM]` placeholder before production launch.

This plan complements [`docs/runbooks/incident-response.md`](./incident-response.md) (specifically **Playbook 13: Account Compromise & Cross-Tenant Exposure**).

## 1. Roles & Contacts

| Role | Responsibility | Name / Contact |
| --- | --- | --- |
| Incident Lead | Coordinates containment, timeline, and internal communication | `[TO CONFIRM]` |
| Technical Lead | Logs, isolation, rotation, forensic preservation, recovery | `[TO CONFIRM]` |
| Data Protection Officer / Privacy Lead | Assesses affected personal data, drafts regulatory & tenant notices | `[TO CONFIRM]` |
| Legal Counsel (Malawi) | Advises on Malawi Data Protection Act, 2024 obligations & wording | `[TO CONFIRM]` |
| Supervisory Authority | MACRA / designated Data Protection Authority notification channel | `[TO CONFIRM]` |
| Executive Approver | Signs off external communications and post-incident closure | `[TO CONFIRM]` |

## 2. What Triggers This Plan

Activate this plan immediately if any suspected or confirmed event involves **unauthorized access, disclosure, alteration, loss, or destruction of personal data**, including:
- Suspected cross-tenant exposure (`CROSS_COMPANY_ATTEMPT` anomalies or leaked records).
- Compromised administrator, staff, or platform superuser credentials / session tokens.
- Unauthorized export or bulk download of customer, vendor, or payroll data.
- Exposure of database backups, attachments, API secrets, or encryption keys.
- Malicious modification or deletion of personal data or audit log tampering (`audit_chain` failure).

## 3. Response Phases & Timeline

### Phase A — Triage & Containment (0 to 1 hour)
1. Assign Incident Lead and open an incident ticket recording UTC and Malawi local time (CAT, UTC+2).
2. **Do not destroy evidence.** Preserve logs, `audit_log` rows, request correlation IDs (`x-request-id`), and backups.
3. Contain immediately:
   - Deactivate compromised user accounts (`POST /api/users/:id/deactivate`) to increment `session_version` / `membership_version` and revoke sessions instantly.
   - Rotate exposed secrets (`AUTH_SESSION_SECRET`, `TOTP_ENC_KEY`, `BACKUP_ENCRYPTION_KEY`, `SUPABASE_SECRET_KEY`, SMTP/Twilio/Gemini keys as applicable).
   - Restrict affected integrations or public endpoints if active exploitation is ongoing.
4. Check `GET /api/admin/audit/verify` and `GET /api/admin/security/overview`.

### Phase B — Investigation & Scope Assessment (1 to 24 hours)
1. Determine:
   - Which tenant(s) (`company_id`) and individuals are affected.
   - Categories of personal data involved (contact info, financial, payroll/HR, signatures, contracts, login credentials).
   - Approximate number of affected records and individuals.
   - Whether data was encrypted/hashed (e.g., `scrypt` password hashes, encrypted TOTP secrets) and whether exposure was read-only or involved modification/exfiltration.
   - Root cause, attack vector, and duration of exposure.
2. Document all findings with supporting evidence references in the incident ticket.

### Phase C — Regulatory & Affected Party Notification (`[TO CONFIRM]` statutory window)
1. Consult Malawian legal counsel immediately to confirm whether the breach is notifiable under the **Malawi Data Protection Act, 2024**.
2. Target regulatory notification window: **`[TO CONFIRM — commonly 72 hours from becoming aware]`** to MACRA / designated Data Protection Authority, including:
   - Nature of the personal data breach, categories and approximate count of data subjects/records.
   - Name and contact details of the DPO or privacy contact.
   - Likely consequences of the breach.
   - Containment and mitigation steps taken or proposed.
3. Notify affected tenant administrators (as Data Controllers under the DPA) **without undue delay** (`[TO CONFIRM SLA — recommended within 48 hours of confirmation]`) with clear, plain-language remediation steps (e.g., password resets, 2FA enrollment, reviewing user roles).
4. Notify affected data subjects directly where required by law (e.g., high risk to rights and freedoms).

### Phase D — Eradication, Recovery & Hardening
1. Deploy and verify fix (e.g., missing guard, RLS patch, credential rotation).
2. Re-run `npm run test:security`, `tests/security/csrf.test.ts`, and `GET /api/admin/audit/verify`.
3. Follow [`docs/runbooks/restore.md`](../runbooks/restore.md) if restoring from a verified backup is necessary (isolated restore drill first).

### Phase E — Post-Incident Review (within 48 hours to 14 days)
1. Hold a blameless post-incident review.
2. Update the internal breach register (even for breaches determined not to require external notification).
3. Record preventive actions, owners, and due dates.
4. Schedule periodic tabletop review (`[TO CONFIRM cadence, e.g., annually]`).

## 4. Minimum Breach Register Fields
- Incident ID & severity (`SEV-1` / `SEV-2` / `SEV-3`)
- Date/time discovered & date/time occurred (if known)
- Affected tenants (`company_id`), data categories, approximate record count
- Cause & containment actions taken
- Notification decision (MACRA notified? Tenants notified? Data subjects notified?) with timestamps and rationale
- Remediation completed & sign-off owner
