# Prime Books — Phase 5C: Remaining Findings Triage (Findings A–I, K)

**Date:** 2026-12-26  
**Scope:** Triage only. **None of Findings A–I or K were fixed in Phase 5C.**

---

## 1. Triage Matrix

| Order | ID | Severity | Area / Location | Business Impact | Dependencies | Proposed Remediation |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | **A** | **Medium** | `.github/workflows/phase2b1-pg-concurrency.yml:9-13,69,109`; `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts:351` | Changes to migrations `0174`–`0176` or `entitlements.ts` do not trigger the PG16 concurrency workflow; the concurrency test stops at migration `0173`, leaving `0174`–`0176` untested in multi-session PG16. | None (must precede B and final PG16 gate). | Add `0174`–`0176` and `entitlements.ts` to workflow path triggers, fix stale `0172/0173` and `6-scenario` labels, and bump target migration to `'0176'`. |
| 2 | **B** | **Medium** | `tests/subscriptions/phase2b1-payment-concurrency.pg.test.ts` | No real multi-session PG16 race test covers standard invoice idempotency (`0176`), `submitManualPayment` vs `platformSuspendSubscription`, or `verifyManualPayment` (stale upgrade) vs early `renewal` (Phase 5C). | Depends on **A** (target migration `0176`). | Add PG16 Scenarios 8–10 (standard invoice idempotency race, suspend vs payment submit race, stale upgrade approval vs early renewal race). |
| 3 | **D** | **Low–Medium** | `src/server/services/subscriptionService.ts:3384-3397,3457-3477,3547-3552,3610-3616,3738-3740,3812-3825,3982-3991` | Platform lifecycle actions read raw `cur.status` instead of `deriveEffectiveSubscriptionStatus`. An already-effectively-cancelled row can be cancelled again; an effectively `read_only` row (pre-sync) can be rejected by `platformReactivateSubscription`. | None. | Use `deriveEffectiveSubscriptionStatus` across all platform lifecycle actions for parity with Phase 5A tenant hardening. |
| 4 | **E** | **Low–Medium** | `src/server/services/entitlements.ts:272-276,306` | `usePreview` checks raw `s.status === 'trial'`, so expired unsynced trials still resolve `planSlug` to their preview plan (`gold`) during `grace`/`read_only`. | Product confirmation on whether grace-period trial tenants should retain preview plan display or revert to base plan. | Change line `306` to `derived.status === 'trial'` (and verify `applyPendingDowngrade` uses derived status consistently). |
| 5 | **C** | **Low–Medium** | `src/server/services/subscriptionService.ts:2693-2698` | Platform `outstandingInvoices` excludes `'rejected'` invoices (`status IN ('open','pending_verification')`), whereas tenant UI summary includes `'rejected'` invoices after Phase 5A. | Product confirmation on KPI definition (`outstandingInvoices` vs separate `rejectedCount`/`rejectedAmount`). | Align platform overview metric with tenant UI or add dedicated rejected-invoice breakdown fields. |
| 6 | **F** | **Low** | `src/server/services/subscriptionService.ts:2725,2741,2815` | Expired overrides (`admin_override_expires_at <= now`) continue incrementing `totals.overrideActiveCount` on the platform overview even though read-time entitlement checks already neutralize them. | None. | Count only unexpired overrides (`admin_override_expires_at IS NULL OR admin_override_expires_at > now`), optionally adding `expiredOverrideCount`. |
| 7 | **K** | **Low** | `src/server/routes/subscriptionRoutes.ts:1024,1788`; `src/server/services/subscriptionService.ts:2680-2681` | Platform company filters (`?status=...`) and per-plan subscriber counts read raw `s.status`, drifting from derived status when scheduler sync lags. | Related to **D** and scheduler monitoring. | Align status filtering/aggregation with derived effective status expressions or document sync lag in admin UI. |
| 8 | **H** | **Low** | `src/server/services/subscriptionService.ts:2229-2234` | `verifyManualPayment` reject path omits `updInv.rowCount === 1` check (low risk due to invoice row lock `#1`, but asymmetrical with approve path). | None. | Assert `updInv.rowCount === 1` and throw `409 INVOICE_STATE_CONFLICT` on mismatch. |
| 9 | **I** | **Low** | `src/server/routes/subscriptionRoutes.ts:1710-1712` (and tenant evidence handler) | SHA-256 tamper failures correctly return `409 EVIDENCE_INTEGRITY_FAILURE` and skip `PAYMENT_EVIDENCE_VIEWED`, but write no dedicated tamper-alert audit record. | Confirm audit event type naming for monitoring alerts. | Emit `PAYMENT_EVIDENCE_INTEGRITY_FAILED` append-only audit event on digest mismatch. |
| 10 | **G** | **Low** | `src/server/services/subscriptionService.ts:2482-2485` | Re-granting a previously revoked billing admin updates `is_active` and clears revocation fields, leaving original `granted_by` unchanged (audit trail still records new actor). | None. | Update `granted_by` in `ON CONFLICT DO UPDATE` when `EXCLUDED.is_active = TRUE`. |

---

## 2. Additional Related Observations (Out of Phase 5C Scope)
- **Tenant UI handling of `409 PREPAID_RENEWAL_UPGRADE_REQUIRES_REVIEW`:** Currently displays the backend error message cleanly on quote/invoice failure. A dedicated banner/CTA explaining prepaid-renewal upgrades can be added once the owner chooses Policy Option A/B/C/D.
- **Pre-existing React `act(...)` warning** in `TenantBillingPage.test.tsx` (`SubscriptionEnforcementBanner` test) does not affect runtime behavior or test outcome.
