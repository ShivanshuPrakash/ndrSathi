# Architecture

NDR Saathi is one Node.js service with a SQLite database and no npm dependencies.

## Diagram

```mermaid
flowchart LR
  TMS[("Dellivery TMS")] -- "webhook / polling" --> ORCH["Orchestrator (state machine)"]
  CUST["Customer chat"] <--> ORCH
  OPS["Ops console"] <--> ORCH
  ORCH <--> NLU["Rule-based NLU"]
  NLU -. "unclear only, PII masked" .-> AI["Gemini (optional)"]
  ORCH <--> DB[("SQLite")]
  ORCH -- "confirmed writes" --> CLIENT["TMS client: rate limit, retries, idempotency"]
  CLIENT --> TMS
```

## Data model

```mermaid
erDiagram
  ndr_events ||--o| conversations : "ndr_id"
  conversations ||--o{ messages : "conversation_id"
  conversations ||--o{ timeline_events : "conversation_id"
```

| Table | What it holds |
|---|---|
| `ndr_events` | Failed delivery: reason, payment, customer, address, TMS status |
| `conversations` | State, language, pending and confirmed action, takeover and attention flags |
| `messages` | Chat messages, with masked text |
| `timeline_events` | History of each shipment, marked whether sent to the courier |
| `idempotency_keys` | Each TMS write, its key, status and attempts |
| `opt_outs` | Customers who sent STOP |
| `brand_settings` | Tone, actions, languages, reminder settings |
| `wrong_reschedules` | Reported wrong bookings for review |

## Trade-offs

| Choice | Gain | Cost |
|---|---|---|
| Rules first, AI only when unsure | Predictable, cheap, AI never writes to the TMS | New wording can be misunderstood |
| SQLite in one process | Simple, nothing extra to run | Lost on free hosting restarts; single instance only |
| In-memory rate limiter | Simple 30 requests per minute control | Needs a shared store with several instances |
| Web chat instead of WhatsApp | Fast to build and test | Not a real messaging channel |
| Browser call demo | Shows the follow-up flow | No real phone call; chat page must be open |

More detail: [docs/decisions.md](docs/decisions.md).
