# Discovery — NDR Saathi (Dellivery NDR Rescue Pilot)

## 1. Users & Stakeholders
- **Ritu Malhotra (Head of Last-Mile Operations)**: Owns RTO rate, re-attempt success, resolution speed, and cost per rescued shipment (target ≤ ₹10). Needs auditability for wrong reschedules and brand-safe messaging.
- **Fatima (NDR Desk Lead) & 40-person Gurugram NDR desk**: Currently calls customers from spreadsheets. Needs a single live console, a prioritized "Needs attention" queue (no reply, unclear, abuse, failed TMS write), and one-click takeover.
- **Karan (TMS Engineer)**: Owns the legacy TMS (30 req/min per key, flaky 5xx responses, lossy webhooks, Idempotency-Key deduplication).
- **End Customers**: COD shoppers across India replying in English, Hindi (Devanagari), Hinglish (Roman script), or Tamil.
- **D2C Brands** (e.g., Wakefit, boAt, Mamaearth, Plum, Snitch, Bewakoof): Paying ₹150–200 two-way freight per RTO; strictly forbid unauthorized discounts/refunds/free delivery promises.

## 2. Today's Process & Pain Points
1. ~18% of COD shipments fail on the first attempt (NDR).
2. The 40-person desk manually calls from a spreadsheet, reaching only **~35%** of customers — often *after* the courier has already marked the shipment for RTO.
3. Unreliable TMS integrations previously caused duplicate re-attempts on retry (penalizing couriers).
4. Unauthorized ad-hoc promises (e.g., 10% off) led to brand billing disputes.
5. Legal forbids sending customer phones/addresses to third-party AI logs and requires permanent `STOP` opt-out enforcement.

## 3. Success Metrics (4-Week Rollout Targets)
| Metric | Baseline | Target |
|---|---|---|
| Pilot brand RTO rate | 31% | **< 24%** |
| Re-attempt success rate | — | **> 70%** |
| Median time to resolve | Hours / post-cutoff | **< 2 hours** (first msg < 30 min) |
| Cost per rescued shipment | Manual calling | **≤ ₹10** |

*Important measurement rule*: A booked re-attempt is counted as **"saved, awaiting delivery"** — never as delivered — until the courier actually delivers.

## 4. Scope & Non-Scope
**In Scope (Pilot)**
- Dual NDR ingestion (webhook + 50/page polling) with shared 30 req/min rate limiting & deduplication.
- WhatsApp-style web chat in English, Hindi, Hinglish, and Tamil for all 5 NDR reason codes.
- Confirmation-gated TMS write-backs: re-attempt (today to +3 IST, no Sundays), address update (after TMS pincode check), prepaid payment link (`PREPAID_PENDING`), RTO confirmation, and immediate `STOP` opt-out.
- Password-protected Ops Console with live filters, timeline, takeover, metrics, wrong-reschedule view, and per-brand settings.
- PII masking before any LLM call or log; outgoing promise guardrail.

**Out of Scope (Non-Scope)**
- Live delivery-boy GPS tracking.
- Modifying brand pricing, issuing discounts, refunds, or free delivery.
- Guaranteeing payment receipt (TMS returns `PREPAID_PENDING` only).
- Sending non-urgent reminders during quiet hours (21:00–09:00 IST).
- Direct WhatsApp Business API provisioning (web chat simulates WhatsApp for the pilot).

## 5. Key Risks & Mitigations
- **TMS instability & rate limits**: Single shared priority rate limiter (writes before polling), exponential backoff on 5xx/timeouts, `429 Retry-After` handling.
- **Double-booking from lost write responses**: Persist `Idempotency-Key` *before* every POST, reuse on retry, pre-check `GET /v1/shipments/{awb}`, and reconcile state on ambiguous failures.
- **PII leakage to AI providers**: Local regex masking + local address extraction before any LLM call or log line.
- **Wrong reschedules**: Mandatory customer confirmation of exact resolved IST date/slot (including "kal"/"parso" conversion) before writing, plus audit view for ops.
- **Brand/legal violations**: Approved templates per language, outgoing promise blocker, prompt-injection defense, and cross-shipment `STOP` opt-out registry.
