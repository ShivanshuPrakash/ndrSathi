<div align="center">

# 📦 NDR Saathi

**Rescue failed cash-on-delivery orders by chat and voice, in the customer's own language.**

[Live demo](https://ndrsathi.onrender.com) · [Ops console](https://ndrsathi.onrender.com/ops) · [Discovery](docs/discovery.md) · [Decisions](docs/decisions.md)

`Node.js 24` · `SQLite` · `Zero npm dependencies` · `English · हिन्दी · Hinglish · தமிழ்`

</div>

**Quick links:** [Ops console walkthrough](#-evaluator-walkthrough-ops-console) · [Getting started](#-getting-started) · [Configuration](#-configuration) · [Deploy](#-deploy-on-render) · [Tests](#-run-the-tests-and-the-eval) · [Troubleshooting](#-troubleshooting) · [Known limits](#%EF%B8%8F-known-limits)

> Built for the **Dellivery Forward Deployed Engineer** assessment. The live demo runs on a free plan, so the first load can take about a minute.

---

## 🎯 The problem

A courier fails to deliver a COD order (an NDR). If nobody sorts it out quickly, the parcel goes back to the seller (RTO) and someone pays for both trips. NDR Saathi messages the customer, understands the answer, confirms it back, and writes the decision to the courier system.

| Target from the brief | Value |
|---|---|
| RTO rate | 31% → below 24% |
| Re-attempt success | above 70% |
| Median time to resolve | under 2 hours |
| Cost per rescued shipment | about ₹10 or less |

These are targets, not measured results.

---

## ✨ Features

| Feature | Status |
|---|---|
| Chat for all 5 failure reasons, in 4 languages | ✅ Working |
| Confirm-before-write for re-delivery, address, prepaid and return | ✅ Working |
| Date rules: today to +3 days, no Sundays, no passed slots (IST) | ✅ Working, tested |
| `STOP`: no more messages or calls, including later shipments | ✅ Working, tested |
| `PAUSE` / `PLAY`: customer pauses the bot and resumes it | ✅ Working, tested |
| No discount, refund or free-delivery promises | ✅ Working, tested |
| PII masking before any AI call and in logs | ✅ Working, tested |
| Rate limit (30/min), retries, pagination, idempotent writes | ✅ Tested with a mock TMS |
| One reminder, then ops team | ✅ Working, tested |
| 📞 Automatic call to a silent customer | ✅ Browser demo (no real phone number is dialled) |
| 📞 Manual **Call customer** button in the console | ✅ Browser demo |
| WhatsApp-style send: instant bubble, ticks, typing dots | ✅ Working |
| Red flag and alert when a chat needs a person | ✅ Working, tested |
| Request number, waiting timer, close only with an answer | ✅ Working, tested |
| Delivery reminder by message or call, as the customer chooses | ✅ Working, tested |
| Gemini voice on calls, browser voice as fallback | 🟡 Tested with a stand-in, not with a live key |
| Voice note with transcript check | ✅ Depends on browser speech support |
| Live location pin | ✅ Saved by us, not sent to courier |
| Ops console: filters, takeover, timeline, metrics | ✅ Working |
| Gemini fallback for unclear replies | 🟡 Implemented, not verified with a live key |
| Per-brand tone, actions and languages | 🟡 Stored and shown, not yet enforced |
| Real WhatsApp and telephony providers | ❌ Out of scope for this prototype |

---

## 🧭 Evaluator walkthrough: Ops console

1. Open the [live demo](https://ndrsathi.onrender.com). The first load can take about a minute.
2. Click **Open ops dashboard**, or go straight to [`/ops`](https://ndrsathi.onrender.com/ops).
3. Sign in with the evaluator demo credentials below.

| Field | Value |
|---|---|
| Username | `admin` |
| Password | `admin@123` |

<img src="docs/images/ops-login.jpg" alt="Ops console sign-in" width="700">

The server compares the form with the `OPS_USERNAME` and `OPS_PASSWORD` environment variables, then sets an `HttpOnly` session cookie signed with `OPS_SESSION_SECRET`.

4. To create something to try, open **Demo tools**, pick a failure reason and click **Add demo order**. Then select the order and click **Open Customer Chat**.

<img src="docs/images/ops-console.jpg" alt="Ops console after sign-in" width="700">

| What to explore | Where |
|---|---|
| Metrics: contacted, resolved, rescued %, time to resolve, estimated cost | Cards at the top, **More numbers** |
| Shipment conversations, with search and filters | **Live chats** |
| Timeline of each shipment | **History** beside the conversation |
| Human takeover | **Take over chat**, then **Give back to bot** |
| Chats flagged for a person | Red alert bar, or **Needs a person only** |
| Follow-ups | **Next follow-up now**, **Send reminder now**, **Call customer** (browser demo) |
| Wrong bookings and brand settings | **Wrong bookings**, **Brand Settings** |
| Pull new orders from the TMS | **Fetch new orders** |

### Try these in the customer chat

Use a new demo order for each row.

| Failure reason | Type | Expected |
|---|---|---|
| Customer unreachable | `tomorrow evening`, then `yes` | Re-attempt booked |
| Address issue | `correct pincode is 400076`, then `yes` | Pincode updated |
| Cash not ready | `send me the link I will pay by UPI`, then `yes` | Switch to prepaid |
| Customer refused | `I don't want it`, then `yes` | Return confirmed |
| Any | `the product was damaged` | Passed to a person |
| Any (**test last**) | `STOP` | Opted out |

`STOP` applies to the phone number, so later demo orders may stay silent after it.

Metrics from demo orders are test data, not real delivery results.

---

## 🖼️ Screenshots

<table>
<tr>
<td width="50%"><img src="docs/images/landing.jpg" alt="Landing page"><br><b>Landing page</b></td>
<td width="50%"><img src="docs/images/ops-console.jpg" alt="Ops console"><br><b>Ops console:</b> metrics, conversation and history</td>
</tr>
<tr>
<td align="center"><img src="docs/images/call-incoming.jpg" alt="Incoming call" width="300"><br><b>Incoming call:</b> rings when the customer stays silent</td>
<td align="center"><img src="docs/images/call-talking.jpg" alt="Call in progress" width="300"><br><b>On the call:</b> the bot speaks, the customer answers</td>
</tr>
<tr>
<td align="center"><img src="docs/images/chat-after-call.jpg" alt="Chat after the call" width="300"><br><b>After the call:</b> everything is in the chat</td>
<td align="center"><img src="docs/images/chat-address.jpg" alt="Address confirmation" width="300"><br><b>Address fix:</b> pincode checked, then confirmed</td>
</tr>
</table>

<table>
<tr>
<td align="center"><img src="docs/images/chat-typing.jpg" alt="Ticks and typing indicator" width="300"><br><b>Ticks and typing dots</b></td>
<td align="center"><img src="docs/images/chat-reminder.jpg" alt="Reminder choice" width="300"><br><b>Reminder choice after booking</b></td>
</tr>
<tr>
<td colspan="2"><img src="docs/images/ops-flag.jpg" alt="Chat flagged for a person"><br><b>Needs a person:</b> waiting time, request number and ready replies</td>
</tr>
</table>

---

## 🏗️ System architecture

```mermaid
flowchart LR
  TMS[("Dellivery TMS")]
  subgraph APP["NDR Saathi (one Node.js service)"]
    CLIENT["TMS client<br>rate limit, retries, idempotency"]
    ORCH["Orchestrator<br>state machine"]
    NLU["Rule-based NLU<br>4 languages"]
    SAFE["PII mask and<br>promise guard"]
    SCHED["Follow-up timer<br>reminder, ops, call"]
    DB[("SQLite")]
  end
  CUST["Customer<br>chat and call page"]
  OPS["Ops console"]
  AI["Gemini API<br>(optional)"]

  TMS -- "webhook + polling" --> CLIENT
  CLIENT -- "confirmed writes" --> TMS
  CLIENT <--> ORCH
  ORCH <--> NLU
  ORCH <--> SAFE
  ORCH <--> DB
  SCHED --> ORCH
  CUST <--> ORCH
  OPS <--> ORCH
  SAFE -. "masked text only" .-> AI
```

---

## 🔄 Workflow 1: failed delivery → confirmed booking

```mermaid
sequenceDiagram
  autonumber
  participant T as Dellivery TMS
  participant B as NDR Saathi
  participant C as Customer
  T->>B: NDR event (webhook or polling)
  B->>B: De-duplicate by ndr_id, check opt-out
  B->>C: Opening message for the failure reason
  C->>B: "kal shaam"
  B->>B: Resolve date and slot, apply delivery rules
  B->>C: Please confirm: tomorrow, 5 PM to 9 PM
  C->>B: "haan"
  B->>B: Save idempotency key
  B->>T: Schedule re-attempt
  alt response is lost
    B->>T: Read the shipment to see if it was booked
  end
  T-->>B: Booked
  B->>C: Done
```

## 📞 Workflow 2: silent customer → automatic call

```mermaid
flowchart TD
  A["Opening message sent"] --> B{"Replied within<br>the delay?"}
  B -- yes --> Z["Normal chat"]
  B -- no --> C["One reminder"]
  C --> D{"Replied within<br>the delay?"}
  D -- yes --> Z
  D -- no --> E["Move to Needs a person<br>and ring the customer"]
  E --> F{"Answered?"}
  F -- yes --> G["Bot says why it called<br>and asks what to do"]
  G --> H["Customer speaks or types"]
  H --> I["Confirm, then write to TMS"]
  F -- "declined or 60s" --> J["Stays with the ops team"]
  M["Ops clicks Call customer"] --> F
```

- The delay is 30 minutes by default, and automatic steps pause during quiet hours (9 PM to 9 AM).
- Calls ring on the customer's chat page, so **that page must be open**. The browser does the speaking and listening.
- A customer who said `STOP` is never called. Test chats from the eval hooks are never followed up.

### Try the call

1. Set `NO_REPLY_DELAY_SECONDS=30` (demo only; it also ignores quiet hours).
2. In `/ops`, open **Demo tools** and create a demo order.
3. Open the customer chat on your phone or in a second tab, and tap the page once so it can play sound.
4. **Automatic:** do not reply. A reminder arrives, then the call rings.
5. **Manual:** click **📞 Call customer** in the console.
6. Press **Answer**, say "kal shaam", then "haan".

---

## 🚩 When a person is needed

| Trigger | What happens |
|---|---|
| Reply the bot cannot understand | Flagged at once; handed over after the second one |
| Damaged or wrong item, asks for a person | Handed over |
| Another language script, such as Bengali or Telugu | Handed over |
| Swearing with no request | Chat closed politely, flagged for the team |
| Swearing after a booking | Booking kept, flagged for the team |
| Failed booking, no reply | Handed over |

The console shows a red alert bar, the reason, the customer's words, how long they have waited and a request number.

- The customer gets the request number, can ask for its status, and can still book a delivery day.
- A complaint stays open after a booking.
- The team closes a request only by **sending a reply** or **noting a phone call**. Ready-made replies are offered.
- Team replies cannot promise a refund or discount, and are never sent to a customer who said `STOP`.
- Requests waiting longer than 30 minutes (`REPLY_TARGET_MINUTES`) show as overdue.

## ⏸️ STOP and PAUSE

| Customer writes | What happens |
|---|---|
| `STOP` | No more replies, reminders or calls, for this and future orders. It cannot be undone from the chat. |
| `PAUSE` | The bot stops reminders and calls for this order and waits. It acts on nothing until the customer writes `PLAY`. |
| `PLAY` | The chat continues, and the delivery can be changed. |

`STOP` also works while paused. A swear word around a clear request, such as a day and time, does not end the chat: the bot handles the request.

## ⏰ Delivery reminder

After booking for a later day, the customer picks **Message**, **Call** or **No**. It is sent at 9 AM on the delivery day, or 6 PM the evening before for a morning slot. An unanswered reminder call becomes a message.

## 🔊 Call voice

Bot lines are spoken with Gemini (`gemini-3.8-flash-lite-tts`) when a key is set, otherwise with the browser voice. Address confirmations and text containing addresses or phone numbers are never sent to it. Gemini's free tier may use content to improve Google's products, so use test data.

---

## 🧠 How a reply is understood

1. **Rules first.** `src/nlu.js` detects intent, day, slot, pincode and language.
2. **AI only when unsure.** Gemini gets masked text and returns a label. It never writes to the TMS.
3. **Code decides.** Dates, serviceability and opt-out are plain code.
4. **Confirm.** Nothing is written without a yes, except `STOP`, which acts at once.
5. **Hand over.** Two unclear replies, abuse or a failed write are flagged for a person.

---

## 🛠️ Tech stack

| Technology | Why |
|---|---|
| Node.js 24 (`node:http`, `fetch`) | One small service, no build step |
| `node:sqlite` | Keys, opt-outs and history without a separate database |
| Plain HTML, CSS, JavaScript | Fast pages for chat and console |
| Web Speech API | Voice note and demo call |
| Gemini API (optional) | Fallback for unclear replies, call voice |
| `node:test` | 56 tests |
| Docker, Render | Deployment |

---

## 🔌 API reference

| Method | Route | Purpose |
|---|---|---|
| GET | `/health` | Service status |
| POST | `/api/webhooks/ndr` | Receive an NDR event |
| POST | `/api/eval/conversations` | Eval hook: start a conversation |
| POST | `/api/eval/conversations/{id}/messages` | Eval hook: send a customer reply |
| GET | `/api/chat/{id}` | Customer chat (token required) |
| POST | `/api/chat/{id}/messages` · `/voice` · `/location` | Customer input |
| DELETE | `/api/chat/{id}/location` | Remove the location pin |
| POST | `/api/chat/{id}/call` | Answer or decline a ringing call |
| POST | `/api/chat/{id}/speech` | Audio for the bot's own lines |
| POST | `/api/ops/login` · `/logout` | Console sign-in |
| GET | `/api/ops/metrics` · `/conversations` · `/conversations/{id}` | Console data |
| POST | `/api/ops/conversations/{id}/call` | Call the customer |
| POST | `/api/ops/conversations/{id}/takeover` · `/release` · `/reply` | Human takeover |
| POST | `/api/ops/conversations/{id}/resolve` | Reply or note a call, then close the request |
| POST | `/api/ops/poll-now` · `/seed-demo` | Fetch orders, create a demo order |

Eval hooks need `ENABLE_EVAL_HOOKS=true`. Request and response shapes:

```
POST /api/eval/conversations                {"awb","tms_api_key"} → {"conversation_id","messages":[{"text"}]}
POST /api/eval/conversations/{id}/messages  {"text"}              → {"messages":[{"text"}]}
```

---

## 📁 Project structure

```
ndrSathi/
├── src/
│   ├── server.js         # HTTP routes and follow-up timer
│   ├── orchestrator.js   # Conversation state machine and calls
│   ├── nlu.js            # Intent and date understanding
│   ├── templates.js      # Messages and call script, 4 languages
│   ├── tmsClient.js      # Rate limit, retries, idempotent writes
│   ├── dates.js          # IST delivery rules
│   ├── pii.js            # Masking
│   ├── safety.js         # Promise guard
│   ├── llm.js            # Optional Gemini classifier
│   ├── tts.js            # Gemini call voice
│   └── db.js             # SQLite
├── public/               # Landing page, chat, ops console
├── tests/                # Automated tests
├── scripts/              # Accuracy harnesses
├── docs/                 # Discovery, decisions, screenshots
├── Dockerfile
└── render.yaml
```

---

## 🚀 Getting started

**Prerequisites:** Git and **Node.js 22.13 or newer** (Docker and Render use Node 24). The project has no npm dependencies, so there is no `npm install` step. Check with `node -v`.

**1. Clone and create `.env`**

Windows PowerShell:

```powershell
git clone https://github.com/ShivanshuPrakash/ndrSathi.git
cd ndrSathi
Copy-Item .env.example .env
notepad .env
```

Windows CMD:

```bat
git clone https://github.com/ShivanshuPrakash/ndrSathi.git
cd ndrSathi
copy .env.example .env
notepad .env
```

macOS / Linux:

```bash
git clone https://github.com/ShivanshuPrakash/ndrSathi.git
cd ndrSathi
cp .env.example .env
nano .env
```

**2. Set your values** in `.env`: at least `OPS_PASSWORD` (replace the example value) and `TMS_API_KEY`. Never commit this file.

**3. Start** from the project root (all terminals):

```bash
npm start
```

Open <http://localhost:3000> (landing page) and <http://localhost:3000/ops> (console). A customer chat has its own private link: create a demo order and click **Open Customer Chat**.

---

## ⚙️ Configuration

| Variable | Needed? | Purpose |
|---|---|---|
| `OPS_PASSWORD` | **Required** to start | Console password |
| `OPS_USERNAME` | Optional (`admin`) | Console username |
| `OPS_SESSION_SECRET` | Recommended | Signs the login cookie. If unset, a random one is made and restarts sign everyone out |
| `TMS_API_KEY` | Needed for TMS features | TMS sandbox key, used for polling and write-backs |
| `ENABLE_EVAL_HOOKS` | Required for automated evaluation (default `false`) | Turns on the `/api/eval` routes |
| `GEMINI_API_KEY` | Optional | AI fallback for unclear replies, and call voice |
| `NO_REPLY_DELAY_SECONDS` | Optional (`0`) | Demo timing for reminder and call. `0` uses the brand setting; any other value also ignores quiet hours |
| `PORT` | Optional (`3000`) | Server port |
| `DB_PATH` | Optional (`./data/ndr_saathi.db`) | SQLite file location |
| `CALL_RING_SECONDS` | Optional (`60`) | How long a call rings |
| `REPLY_TARGET_MINUTES` | Optional (`30`) | When a waiting request counts as overdue |
| `GEMINI_TTS_MODEL`, `GEMINI_TTS_VOICE` | Optional | Call voice |

`.env.example` lists the rest. A variable already set in the terminal takes priority over `.env`.

---

## 🧪 Run the tests and the eval

```bash
npm test          # automated tests, no setup needed
npm run eval      # accuracy on the 300 sample conversations
```

The sample conversations belong to the pilot pack and are not included in this public repository. Before `npm run eval`, create a `pilot_pack/` folder in the project root and put `sample_conversations.jsonl` from the pack in it.

## ☁️ Deploy on Render

1. Fork or push the repository to your GitHub account.
2. In Render, choose **New → Blueprint** and select the repository. `render.yaml` holds the settings.
3. Enter `TMS_API_KEY`, `OPS_PASSWORD` and, if wanted, `GEMINI_API_KEY`. Keys go only in Render, never in the repository. `OPS_SESSION_SECRET` is generated for you.
4. After the deploy, check `https://<your-service>.onrender.com/health`.
5. Sign in at `https://<your-service>.onrender.com/ops`.

`render.yaml` turns the eval hooks and background polling on. A `Dockerfile` is included for other hosts.

> ⚠️ The free plan sleeps when idle and has no permanent disk. Chats, history and the `STOP` list in the app are lost on restart or redeploy. Production needs persistent storage.

---

## ✅ Test results

| Check | Result |
|---|---|
| `npm test` | 56 / 56 |
| Sample conversations from the pilot pack | 300 / 300 |
| Extra hard messages (written by us) | 100 / 100 |

The harness runs without the AI fallback. `npm run eval` needs the pilot pack's `sample_conversations.jsonl` in `pilot_pack/`, which is not included in this repository.

---

## 🩺 Troubleshooting

| Problem | What to do |
|---|---|
| Error about `node:sqlite` or an unsupported Node version | Run `node -v` and install 22.13 or newer |
| `OPS_PASSWORD environment variable is required` | Set it in `.env` (or in Render) and start again from the project root |
| Ops login says invalid credentials | Check `OPS_USERNAME` and `OPS_PASSWORD`. A value set in the terminal overrides `.env`. Restart after changes |
| Port 3000 already in use | Set another port, for example `PORT=3001` in `.env` |
| TMS requests fail with `401` | Check `TMS_API_KEY` is a valid sandbox key with no extra spaces, then restart |
| First page load is slow | The free Render service was asleep. Wait about a minute and reload |
| Orders or `STOP` entries disappeared | Expected on the free plan. Use a persistent disk and point `DB_PATH` to it |

---

## ⚠️ Known limits

- The call is a browser demo. A production version needs a telephony provider.
- The browser's speech service receives the audio, so use test data only.
- SQLite is lost when free hosting restarts.
- "Booked" is not "delivered". Real success needs the courier's delivery events.



## AI usage log

| Tool | Used for |
|---|---|
| ChatGPT | Preparing the README improvement instructions |
| Claude | Understanding the brief, testing, bug fixes, tests and documentation |
