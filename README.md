# LENDLOOP

**Borrow it. Use it. Bring it back.**

> *"A register tells you who borrowed it. LENDLOOP proves what condition it left in and what condition it came back in."*

Built for **HackDay TIU (MLH Hack Day)** — mobile-first QR borrowing & peer-to-peer student device lending where every loan has photo evidence, escalate-only AI damage checks, exact-second overdue alarms, live projector push, and zero external backend servers.

---

## Why This Uses Cloudflare Better Than a Typical Wrapper

Most hackathon projects deploy a static site on Pages and still bolt on an external database, Socket.io server, cron job, and third-party AI key. **LENDLOOP collapses the entire backend pipeline into ONE Cloudflare Worker deploy and ONE URL** (`cloudflare/worker.js`, **171.24 KiB / 35.26 KiB gzipped**):

```
Student Phone (Scan QR / List Gear / Return Photo / Voice Note)
   │
   ▼
Cloudflare Worker (Single URL · One Deploy)
   ├── Static Assets (env.ASSETS) ── Serves the React SPA from the edge
   └── /api/* ──► SQLite Durable Object: DeskRoom (env.DESK_ROOM)
                    ├── Atomic Claims + uq_one_active_borrow unique index (zero double-borrows)
                    ├── SQLite Tables: users, sessions, items, borrow_records, photos, activity_logs
                    ├── Edge SVG QR Generator (cached in DO SQLite on first creation)
                    ├── WebSocket Hibernation (/api/ws) ── Live push to /wall, /, /item, /admin
                    ├── Exact-Second DO Alarms ── Per-loan overdue trigger (no 15-min polling lag)
                    ├── SHA-256 Edge Receipt ── hashes out-photo + in-photo + cf.colo + cf-ray
                    └── 3-Model Chained Workers AI Pipeline (env.AI)
                          ├── Vision:  @cf/meta/llama-3.2-11b-vision-instruct (auto license agree)
                          ├── Note:    @cf/meta/llama-3.1-8b-instruct (native JSON Schema Mode)
                          └── Voice:   @cf/openai/whisper-large-v3-turbo (HI/BN/EN → EN) → JSON Mode
```

### Service-to-Job Map (Every Binding Has a Visible Job in the Demo)

| Cloudflare Primitive | Exact Job in LENDLOOP |
|---|---|
| **Workers Static Assets** | Serves the entire React SPA and routes `/api/*` straight into `DeskRoom` |
| **Durable Objects (SQLite)** | Single-threaded atomic borrow claims, partial unique index, peer free/paid pricing, photo BLOBs, QR SVG cache, zero-downtime schema migrations |
| **WebSocket Hibernation** | Pushes instant borrow/return/overdue updates to `/wall`, `/`, `/item/:id`, and `/admin` with zero idle billing |
| **Durable Object Alarms** | Wakes up at the exact second the next loan becomes due to flag it `OVERDUE` and broadcast live |
| **Workers AI (Vision + LLM + Whisper)** | Checks return photo damage, classifies note severity in strict JSON Schema Mode, and translates voice notes (EN/HI/BN → EN) before classifying |
| **Edge Metadata (`request.cf.colo` / `cf-ray`)** | Signs the real Cloudflare PoP and ray ID into each return's SHA-256 custody receipt |

*(For local preview inside environments without Cloudflare credentials, `server/index.js` mirrors the exact same REST API using Node.js 22 + `node:sqlite` + SSE auto-negotiation via `/api/health`, so zero fake edge metadata or mock data is ever returned.)*

---

## Core Features (Understandable in Under 60 Seconds)

1. **Borrow in 3 taps**: Scan the item QR (or type the 6-char code) → identify with student ID & 4-digit PIN → snap an out-photo → claim atomically.
2. **Return with evidence**: Scan again → snap return photo (or dictate note by voice) → AI checks damage → **escalate-only rule**: AI can flag or hold an item in `MAINTENANCE`, never clear a borrower-reported issue.
3. **Peer student lending (Free or Paid)**: Students can list their own gear via `/register` with contact details, free or monetized pricing (e.g. `₹10 / 2h`), and receive an instant backend-generated downloadable QR sticker. Owner contact details are **never exposed publicly** (only visible to signed-in users).
4. **Live `/wall` display**: Real-time availability, overdue countdowns, and top-5 **Loop Score** leaderboard (first name only — no student IDs, no photos).
5. **Admin console (`/admin`)**: Live desk overview, inventory management, 3-column printable QR sticker sheet with pricing labels, and human-only maintenance review queue with side-by-side out/in photo comparison.

---

## Loop Score Formula

Computed in SQL over each borrower's returned loans (`n`):

- `on_time_rate = SUM(was_late = 0) / n`
- `clean_rate = SUM(return_condition = 'OK' AND caused_maintenance = 0) / n`
- `score = ROUND(70 * on_time_rate + 30 * clean_rate)`
- If `n = 0`, displays **"New"**.

---

## Engineering & Security Guarantees

- **Zero race conditions**: Conditional `UPDATE items SET status='BORROWED' WHERE id=? AND status='AVAILABLE'` + `CREATE UNIQUE INDEX uq_one_active_borrow ON borrow_records(item_id) WHERE status='ACTIVE'` + compensating rollback on error. Verified with `npm run test:race` (concurrent grabs always yield one `201` and one `409`).
- **Privacy by default**: Public endpoints (`/api/public/wall`, `/api/public/items`, anonymous `/api/items/:id`) never return owner email, owner phone, student IDs, or photos.
- **Auth & lockout**: 4-digit PINs hashed with PBKDF2-SHA256 (`100,000` iterations, random per-user salt). Five wrong attempts trigger a 5-minute `429` lockout. Session tokens are hashed with SHA-256 at rest; cookie mutations enforce same-origin CSRF checks.
- **Fail-open AI with strict timeout**: AI checks run inside an 8-second `Promise.race` timeout. Outages log `ai_status='FAILED'` and never trap a borrower during return.
- **Zero fake data**: Seeded only with 8 real starter equipment items (`CHR65W`, `PWB20K`, `HDM4KA`, `MSE01B`, `EXT6SK`, `HUB7IN`, `CBL2MB`, `STDALU`). Zero fake borrowers or loans.
- **Honest limits**: PIN auth is a hackathon stand-in (college SSO is the production path). Paid listings display estimated fees settled directly (cash/UPI) — no escrow/payment gateway yet. Single-tenant.

---

## Run Locally & Verify

```bash
npm install
npm run build
npm start
```

Verify concurrency safety, cross-user return blocking (`403`), and PIN lockout (`429`):

```bash
BASE_URL=http://localhost:3000 ADMIN_KEY=your-admin-key npm run test:race
```

## Deploy to Cloudflare (Full Guide in `CLOUDFLARE_DEPLOY.md`)

```bash
npm run cf:preflight
cf auth login
npm run cf:deploy
cf workers secrets update ADMIN_KEY --worker lendloop --type secret_text --text "<your-strong-passphrase>"
```

## Pilot Metric Queries (SQLite / Durable Object SQL)

```sql
SELECT COUNT(*) AS items FROM items;
SELECT COUNT(*) AS unique_borrowers FROM users;
SELECT COUNT(*) AS total_borrows, SUM(status = 'RETURNED') AS total_returns FROM borrow_records;
SELECT ROUND(100.0 * SUM(was_late = 0) / COUNT(*), 1) AS on_time_pct
FROM borrow_records WHERE status = 'RETURNED';
SELECT COUNT(*) AS flagged_returns FROM borrow_records WHERE flag IS NOT NULL;
```
