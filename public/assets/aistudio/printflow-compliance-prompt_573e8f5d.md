# PrintFlow Manager: privacy, legal, security, accessibility and onboarding

You are working on PrintFlow Manager, a multi-tenant SaaS app for print businesses, operating from Malawi.

## Rules
- Inspect the codebase first. Do not assume the stack, schema or features.
- Audit, reuse, implement. Do not stop at a report. Work through every phase in order without waiting for approval.
- Reuse and extend existing components, middleware, schema and styles. Build new only when nothing suitable exists.
- Stop and ask only before deleting or irreversibly migrating data, changing billing behaviour, adding a paid service or deploying to production.
- If something is blocked, mark it and carry on with the rest.
- Do not change billing or subscription logic unless a task requires it. Report the need first.
- Mark work "implemented, NOT VERIFIED" until its tests have run and passed. Show the real output.
- Never claim the app is legally compliant. Legal text is a DRAFT for a Malawian lawyer.
- Do not invent business details, providers or retention periods. Use [TO CONFIRM] and list them.

## Phase 0: Audit for reuse, then continue
Map personal data, outside services, cookies, and every path that touches tenant data (queries, endpoints, files, exports, reports, caches, jobs). Note what already works, what to extend and what is missing. Keep the notes short, then start Phase 1 immediately, critical gaps first.

## Phase 1: Tenant isolation and security
- Enforce tenant scope on the server (and in the database where supported). Never trust a tenant ID from the client.
- Write tests where tenant A attempts to read, change, delete, export and download tenant B's data. All must fail.
- Server-side role checks, secure password hashing and sessions, login rate limiting, HTTPS only, no secrets in the repo.
- Audit log for logins, role changes, billing actions, exports and deletions.
- Backups with a tested restore. Write a data breach response plan.

## Phase 2: Data rights and minimisation
- Remove or make optional any data that is not needed.
- Record consent where it is relied on: what, who, when, document version.
- Let tenants export their data, and correct or delete individual records.
- Account closure: export window, then deletion after [TO CONFIRM] days, keeping records the law requires.

## Phase 3: Legal pages and business details
- Draft: privacy policy, terms of service, refund and cancellation policy, data processing agreement.
- Terms cover price, renewals, upgrades, non-payment, data ownership, downtime, liability.
- Record terms acceptance with version and time. Show business name and contacts.
- Check drafts against the Malawi Data Protection Act, 2024, including children's data and cross-border transfers. List open legal questions, including MACRA registration.

## Phase 4: Cookies and third parties
- Only if the audit finds non-essential cookies, analytics or embeds: add a cookie policy, consent banner and opt-out, and load nothing before consent.
- If none exist, say so and add no banner.

## Phase 5: Accessibility
- Target WCAG 2.2 AA: contrast, keyboard navigation, visible focus, clear button and form labels, alt text.
- Run automated checks and list what still needs manual testing.

## Phase 6: Content
- List any fake or placeholder reviews, unproven claims and unlicensed images. Propose replacements.

## Phase 7: Onboarding help
- First-login setup wizard for a new tenant: business profile, logo, currency (MWK by default), tax settings, products or services with prices, staff invites and roles. Include only steps the app supports.
- Accepting the terms and privacy policy is a required step. Everything non-essential can be skipped and resumed.
- A setup checklist that tracks real completion, per tenant.
- Short, role-based first-use guidance for owners and staff.
- Useful empty states with a next action, brief field hints, and a searchable help page that can be reopened at any time.
- Optional sample data, clearly labelled, isolated to the tenant and removable without touching real records.
- Keyboard and screen reader friendly, works on phones.
- Test a brand-new tenant, an existing tenant (not forced through setup) and an invited staff member.

## Final report
For each item: status, evidence, tests run, what is unverified, and decisions I must make. Recommend GO or NO-GO.
