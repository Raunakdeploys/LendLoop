# Deploy LENDLOOP on Cloudflare (with `cf` CLI v1.2.0)

LENDLOOP is configured and verified for Cloudflare Workers using the unified **`cf` CLI** (`cloudflare.config.ts` + `wrangler.config.ts`, pure JavaScript, zero Vite, zero `tsconfig.json`).

## Verified Bundle (`cf deploy --dry-run`)

- **Total Upload**: `171.24 KiB` / `35.26 KiB` gzipped
- **Static Assets**: 7 files served from `.cloudflare/output/v1/workers/default/assets`
- **Bindings**:
  - `env.DESK_ROOM` (`DeskRoom` SQLite-backed Durable Object — atomic claims, WebSocket Hibernation `/api/ws`, exact-second Alarms, zero-downtime column migrations, cached SVG QR codes)
  - `env.AI` (Workers AI — `@cf/meta/llama-3.2-11b-vision-instruct`, `@cf/meta/llama-3.1-8b-instruct` native JSON Mode, `@cf/openai/whisper-large-v3-turbo` chained to JSON Mode)
  - `env.ASSETS` (Workers Static Assets SPA with `/api/*` routed to Worker first)
  - `env.REQUIRE_PHOTOS` (`"true"`)

## Deploy from Your Machine (Recommended — Keeps Your Credentials Private)

```bash
# 1. Install cf globally (Node.js 22.19+)
npm install --global cf

# 2. Authenticate in your browser
cf auth login

# 3. Run preflight + dry-run bundle check
npm run cf:preflight
npm run cf:check

# 4. Deploy live to https://lendloop.<your-subdomain>.workers.dev
npm run cf:deploy

# 5. Upload your ADMIN_KEY secret (replace with a strong passphrase)
cf workers secrets update ADMIN_KEY --worker lendloop --type secret_text --text "<your-strong-passphrase>"
```

*(Safer alternative to step 5 so your key stays out of shell history: put `ADMIN_KEY=<your-strong-passphrase>` in a gitignored `.env.cf` file and run `cf deploy --secrets-file .env.cf`.)*

## Post-Deploy Verification

```bash
# Prove atomic single-winner borrowing, 403 cross-user return guard, and 429 PIN lockout
BASE_URL=https://lendloop.<your-subdomain>.workers.dev ADMIN_KEY="<your-strong-passphrase>" npm run test:race

# Check health & live edge metadata
curl https://lendloop.<your-subdomain>.workers.dev/api/health

# Stream live Worker logs
npm run cf:tail
```

Confirm `/api/health` returns `"runtime": "cloudflare-workers-durable-object-sqlite"`, `"liveTransport": "ws"`, `"aiConfigured": true`, and your real `"edgeColo"` airport code.

## Optional: First-Time Workers AI & Durable Objects Notes

- **Free Plan Support**: SQLite-backed Durable Objects and Workers AI run on Cloudflare's Workers Free plan (check your account quota if running heavy traffic).
- **Llama 3.2 Vision License**: `cloudflare/worker.js` automatically handles Meta's one-time `{ prompt: "agree" }` license acceptance call on the first vision inspection.
- **Admin Key**: On Cloudflare, admin login requires `ADMIN_KEY` to be set as a Worker secret. Until it is set, `/admin` shows exact setup instructions instead of allowing unauthenticated setup.
- **Sandbox Limitation**: This AI Studio container runs Node.js v22.24.0 without a Cloudflare login session, and its VM CPU does not support the local `workerd` simulator binary (`Illegal instruction`). Bundling and `cf deploy --dry-run` pass completely here; live edge execution happens once deployed to your Cloudflare account.

## Headless / CI Deploy (API Token Requirements)

If you want a CI runner (or coding agent) to deploy without browser login, provide:
- `CLOUDFLARE_ACCOUNT_ID` — from Cloudflare Dashboard → Workers & Pages (right sidebar)
- `CLOUDFLARE_API_TOKEN` — custom token with **Workers Scripts: Edit**, **Workers AI: Read/Write** (or Workers AI permission), and **Account Settings: Read** (rotate/revoke the token after deploying if shared in chat)
- `ADMIN_KEY` — the organizer passphrase you want stored as a Cloudflare secret
