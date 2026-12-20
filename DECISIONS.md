# LENDLOOP Decisions

- **Pure JavaScript stack (no Vite, no TypeScript app code)**: Built with React 19, `esbuild` (`build.js`), `@tailwindcss/cli`, and Node.js 22. Only Cloudflare's generated `cloudflare.config.ts` / `wrangler.config.ts` use `.ts` (stripped natively by Node 22.19+).
- **Unified Cloudflare architecture (single Worker + SQLite Durable Object)**: Collapsed backend API, database, photo storage, QR SVG cache, real-time push (`WebSocket Hibernation` at `/api/ws`), exact-second overdue scheduling (`Durable Object Alarms`), and SPA static hosting into one Worker deploy (`cloudflare/worker.js`) so there are zero external databases, socket servers, or cron delays.
- **Local preview parity (`node:sqlite` + SSE)**: Mirrors the exact API contract in `server/index.js` using Node 22's built-in SQLite and SSE; `/api/health` declares `liveTransport` (`"ws"` on Cloudflare, `"sse"` locally) so the React app auto-negotiates with zero 404s and zero fake edge metadata.
- **G1 (Photo storage)**: Compressed client-side JPEG (`max 1024px`, quality `0.8`) stored as BLOBs inside the `photos` table behind authorized `/api/photos/:recordId/:kind` streaming, with orphaned BLOB cleanup on item/test-user deletion.
- **G2 (3-model Workers AI pipeline)**: Uses `@cf/meta/llama-3.2-11b-vision-instruct` (auto-accepting Meta's one-time `{ prompt: 'agree' }` license prompt), `@cf/meta/llama-3.1-8b-instruct` (native JSON Schema Mode), and `@cf/openai/whisper-large-v3-turbo` (`task: 'translate'`, `vad_filter: true`) chained into the JSON note classifier; local preview falls back to server-side `@google/genai` (`gemini-helium`).
- **Edge custody receipt**: Computes a SHA-256 digest over out-photo hash, in-photo hash, condition, timestamp, and real `request.cf.colo` / `cf-ray` headers (null locally, never faked).
- **Peer student lending & pricing**: Added student-owned device listings (`/register`) supporting `FREE` or `PAID` (`₹1–₹5,000` per `0.5–48h`) with direct settlement disclaimer, privacy-gated owner contact (hidden on all public endpoints), and backend-generated QR codes (SVG cached in DO SQLite on Cloudflare, PNG locally).
- **Extra library reasons**:
  - `react-router-dom`: Client-side routes (`/`, `/register`, `/item/:id`, `/me`, `/wall`, `/admin/*`).
  - `multer`: Multipart photo/audio upload parsing with MIME allowlist and size caps in Node.
  - `cookie-parser`: HttpOnly session cookie parsing alongside in-memory Bearer token support.
  - `qrcode`: Zero-dependency SVG QR generation at the Cloudflare edge and PNG QR generation on Node.
  - `jsqr`: On-device camera QR decoding without external scanner services.
  - `@tailwindcss/cli`: Compiles Tailwind CSS v4 without Vite.
- **Admin key security**: Cloudflare strictly requires `ADMIN_KEY` as a Worker secret (`503` until configured); local preview supports `ADMIN_KEY` env var or one-time salted `scrypt` setup stored in `app_config`.
- **Zero fake data**: Seeded only 8 real equipment items (`CHR65W`, `PWB20K`, `HDM4KA`, `MSE01B`, `EXT6SK`, `HUB7IN`, `CBL2MB`, `STDALU`). No fake borrowers or transactions.
