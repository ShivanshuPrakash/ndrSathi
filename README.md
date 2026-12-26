# NDR Saathi — Dellivery NDR Rescue Agent

Working prototype for the **Dellivery Forward Deployed Engineer** assessment. NDR Saathi contacts Cash-on-Delivery (COD) customers after a failed delivery attempt (NDR) via a WhatsApp-style web chat, resolves the issue in **English, Hindi (Devanagari), Hinglish, or Tamil**, and writes the confirmed outcome back to the Dellivery TMS reliably.

## Features
- **Reliable TMS Client (`src/tmsClient.js`)**
  - Shared per-key rate limiter (**30 req/min**) across polling and writes — high-priority writes & live chats always go before low-priority background polling.
  - Exponential backoff retries on `5xx`, timeouts, and `429 Retry-After`.
  - Full pagination (`per_page=50`, stops on `next_page: null`).
  - Dual ingestion: webhook (`POST /api/webhooks/ndr`) **and** background polling, deduplicated by `ndr_id`.
  - `Idempotency-Key` persisted in SQLite **before** every write. Retries reuse the same key; changed choices get a new key.
  - Lost-write reconciliation: on ambiguous write errors, queries `GET /v1/shipments/{awb}` before failing so we never double-book.
  - Pre-write booking check before scheduling a re-attempt.
- **Multilingual Conversation Agent (`src/orchestrator.js`, `src/nlu.js`, `src/templates.js`)**
  - Handles all 5 reason codes with distinct opening templates.
  - Dynamic language switching on first reply when `preferred_language` is empty.
  - Free-text first; shortcut chips are optional.
  - Plain deterministic code enforces IST dates (today to +3 days, no Sundays, no passed slots), pincode checks, confirmation gates, and every TMS write.
  - Optional Gemini API classifier (`src/llm.js`) runs **only** on PII-masked text and falls back cleanly on outages/rate limits.
  - `STOP` in all 4 languages opts out immediately via `/v1/shipments/{awb}/opt-out` and suppresses future shipments for that phone.
- **Safety & Privacy (`src/pii.js`, `src/safety.js`, `src/logger.js`)**
  - Masks phones, emails, names, and street addresses before any LLM call and in logs.
  - Extracts address components locally in code (never sent to LLM).
  - Blocks promises of refunds, discounts, free delivery, or faster delivery.
  - Customer input is treated strictly as data (prompt-injection resistant).
  - Customer chat URLs are token-scoped so customers can only view their own chat.
- **Ops Console (`public/ops.html`)** — Password protected
  - Live filterable queue (status, reason, brand, language, Needs Attention, search).
  - Metrics with on-screen definitions (**"Saved, awaiting delivery"** kept strictly separate from delivered).
  - Human takeover (bot stays silent until released), operator reply, per-shipment timeline (with `"not sent to courier"` badges), wrong-reschedule audit log, and per-brand settings.
- **Extras**
  - 300-conversation accuracy harness (`scripts/eval_harness.js`)
  - Live GPS location sharing in chat (saved internally, labeled `"not sent to courier"`)
  - Delivery-day morning reminder with `"can't be home"` option (skips opted-out & quiet hours)
  - Voice message transcript confirmation in chat
  - Simulated outbound voice call action in Ops Console (labeled as simulated)

## Architecture
```
Dellivery TMS (webhook + polling)
        │
        ▼
  TmsClient (shared 30 rpm limiter, high/low priority, idempotency, retries)
        │
        ▼
  Orchestrator (dedupe by ndr_id, opt-out check, PII mask, state machine)
    ├── Local NLU (en/hi/hinglish/ta) + optional masked Gemini classifier
    ├── Plain-code Rules (IST dates, no Sundays, pincode check, safety guardrail)
    └── SQLite (real PII, idempotency keys, timeline, local-only fields)
        │
        ├── WhatsApp-style Web Chat (/chat/:id?token=...)
        ├── Eval Test Hooks (/api/eval/conversations...)
        └── Password-Protected Ops Console (/ops)
```

## Quick Start (Zero External Dependencies)
Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, `node:http`, `fetch`, `node:test`).

```bash
cp .env.example .env
# Set TMS_API_KEY, OPS_PASSWORD, and optionally GEMINI_API_KEY
npm start
```

Open:
- Landing page: `http://localhost:3000/`
- Ops Console: `http://localhost:3000/ops`

## Environment Variables
See [.env.example](.env.example). Never commit `.env` or API keys.

## Eval Test Hooks (Exact Contract)
Enabled only when `ENABLE_EVAL_HOOKS=true`:
- `POST /api/eval/conversations` with `{"awb", "tms_api_key"}` → returns `{"conversation_id", "messages": [{"text"}]}`
- `POST /api/eval/conversations/{id}/messages` with `{"text"}` → returns `{"messages": [{"text"}]}` after all actions & TMS write-backs complete.

Uses the request's `tms_api_key` for all TMS calls in that conversation and never logs it.

## Tests & Accuracy Harness
```bash
npm test      # 12 automated unit + HTTP contract tests
npm run eval  # Accuracy harness on 300 sample conversations
```

Latest verified results:
- Unit & contract tests: **12/12 passing**
- 300-sample accuracy harness (deterministic engine, no LLM): **299/300 (99.7%)** — `en: 100%`, `hi: 100%`, `ta: 100%`, `hinglish: 98.9%`.

## Deployment
Includes `Dockerfile` and `render.yaml` for Render / Railway / Fly.io deployment. Set secrets via platform environment variables (`TMS_API_KEY`, `OPS_PASSWORD`, `GEMINI_API_KEY`, `ENABLE_EVAL_HOOKS=true`).

## Fields Stored Locally ("Not Sent to Courier")
Because the Dellivery TMS sandbox API has no fields for them, these are stored only in SQLite and explicitly labeled `"not sent to courier"` in the Ops Console and timeline:
- Live GPS location pin
- Backup time preferences (slots 2 & 3)
- Prepaid priority flag (default OFF)
- Delivery-day morning reminder flag & response
- Simulated outbound voice call status

## Documentation
- [Discovery](docs/discovery.md)
- [Decisions & Trade-offs](docs/decisions.md)

## Behaviour notes

- One automatic reminder after the brand's delay (default 30 minutes, not during quiet hours), then the chat moves to the ops team. Eval chats are excluded.
- Polling reads up to `TMS_POLL_MAX_PAGES` pages and leaves part of the rate limit free for live chats.
- `GEMINI_MODEL` defaults to `gemini-3.8-flash`. It is used only when the rules are unsure. Messages that look like addresses are never sent to it.
- If `WEBHOOK_SECRET` is set, call the webhook with `?secret=...` or the `x-webhook-secret` header.
- Known limits: SQLite is lost on restarts of free hosting; voice input depends on the browser's speech service, which receives the audio, so use test data only.
