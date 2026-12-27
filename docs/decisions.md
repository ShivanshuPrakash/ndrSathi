# Design Decisions & Trade-offs

## 1. Key Technical Trade-offs
- **Zero-dependency Node.js 24 (`node:http`, `node:sqlite`, native `fetch`, `node:test`)**: Chosen for instant startup, zero native build failures across Windows/Linux containers, and trivial deployment. SQLite WAL mode gives ACID persistence for idempotency keys, opt-outs, timelines, and real PII without requiring an external database service for the pilot.
- **Deterministic Rules First, LLM Optional**: Plain code decides dates, Sunday exclusions, pincode checks, `STOP`, abuse, discount refusals, and *every* TMS write. An optional Gemini API classifier (`src/llm.js`) runs **only** when deterministic NLU returns `unclear`, receives **only** PII-masked text, and degrades gracefully on timeouts/rate limits. This keeps latency low, cost well under ₹10/rescued shipment, and eliminates hallucinated writes.
- **Single Shared Priority Rate Limiter**: Both background polling and live writes share one 30 req/min rolling-window bucket per API key. High-priority writes and eval calls always dequeue ahead of low-priority polling so background sync never starves a live customer confirmation.
- **Dual Reconciliation for Lost Writes**: Every write stores its `Idempotency-Key` in SQLite *before* calling the TMS. If a write fails ambiguously (timeout, socket drop, 5xx), we check `GET /v1/shipments/{awb}` before declaring failure or retrying with the same key. If the customer changes their choice, a new payload generates a new key.
- **Strict Separation of Un-supported TMS Fields**: Because the TMS API has no fields for live GPS pins, backup time preferences (slots 2 & 3), prepaid priority, delivery-day reminders, or demo voice calls, we store them locally in SQLite and explicitly badge them `"not sent to courier"` in the UI and timeline.

## 2. What Was Left Out & Why
- **Live delivery-boy tracking**: Explicitly excluded from pilot scope; adds high mobile/telemetry complexity without solving NDR resolution.
- **Real phone calls**: No telephony provider is connected. A silent customer gets one reminder; if still silent, the case moves to ops and the bot rings the customer's chat page at the same moment, so the reminder-then-ops rule is unchanged and the call is an extra chance to rescue. The browser speaks and listens; it only rings while the page is open. Production would swap this for a telephony provider behind the same `startCall` step.
- **Speech-to-speech AI calls**: Gemini only turns the bot's fixed replies into audio. Listening stays in the browser and booking stays in plain code, so a voice model can never decide what is written to the courier. Addresses are never sent to it.
- **Real WhatsApp Business API (BSP)**: Web chat simulates the WhatsApp UX for fast pilot validation and deterministic eval testing without Meta template approval delays.
- **Multi-node distributed rate limiter**: Per-process rolling-window limiter is sufficient for a single-instance pilot. For multi-replica production rollout, swap the bucket state to Redis.

## 3. What to Measure in Week 1
1. **Contact timing**: % of NDRs receiving the first message within 30 minutes of `attempted_at` (including webhook drop recovery via polling).
2. **Language & intent accuracy**: Track `unclear` handoff rate and wrong-reschedule flags segmented by language (`en`, `hi`, `hinglish`, `ta`) and reason code.
3. **TMS reliability**: 5xx rate, 429 rate, retry count, lost-write reconciliations, and verify **zero** duplicate courier bookings.
4. **Conversion funnel**: Contacted → Replied → Confirmed → Written to TMS (`saved_awaiting_delivery`) → Actually Delivered (join with courier delivery events!).
5. **Opt-out & safety compliance**: Confirm zero messages sent after `STOP` (including later shipments) and zero unauthorized promise alerts.
6. **True unit economics**: Token cost + messaging cost + ops desk minutes per rescued shipment vs. the ₹10 target.

## 4. How to Explain a Wrong Reschedule to the Ops Head (Ritu)
When investigating a wrong reschedule in the **Wrong Reschedules** tab of the Ops Console:
1. **Show the exact evidence chain**: customer's raw message, the PII-masked text sent to any classifier, the exact date/slot/address our code resolved, the confirmation prompt shown to the customer, the customer's `"Yes"` reply, the TMS `Idempotency-Key` request/response, and the UTC/IST timestamp.
2. **Classify the root cause plainly** (no hand-waving):
   - *Date ambiguity / relative phrasing* (e.g., "kal" near midnight IST),
   - *NLU misclassification* (e.g., Hinglish/Tamil phrase),
   - *Customer changed mind after confirmation*, or
   - *TMS state mismatch / lost-response retry*.
3. **Explain immediate containment & prevention**:
   - Fix the affected shipment (ops takeover or updated re-attempt),
   - Confirm no duplicate booking exists on the courier run (`GET /v1/shipments/{awb}`),
   - Add the anonymized utterance to `scripts/eval_harness.js` as a regression test before deploying the fix.

## STOP and PAUSE
- `STOP` ends all messages and calls for the phone number, including future orders. There is no opt-back-in from the chat.
- `PAUSE` is a break for that order's chat: no reminders or calls, and the bot waits until the customer types `PLAY`.
