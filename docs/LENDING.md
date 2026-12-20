# Peer Lending

LENDLOOP's additive peer-to-peer lending system connects student lenders (`/lend/lender`) and receivers (`/lend/receiver`) without changing any existing desk-borrowing routes, tables, or UI screens.

## Flow

1. **Instant Lock (`LOCKED`)**: A receiver picks a duration (`30m`, `1h`, `2h`, `3h`, or custom up to 48h), confirms their phone number, and ticks mandatory live location consent. The item claims atomically (`items.status = 'BORROWED'`) and opens a 30-minute pickup window. Both parties immediately see contact links (tap-to-call, WhatsApp), pickup location, Maps link, countdown, and timeline.
2. **Other Users**: Browse (`GET /api/lend/browse`) shows locked or lent items as `In progress, back around HH:MM` (greyed, non-requestable, zero names or phone numbers). Withdrawn items are hidden.
3. **Pickup Photo (`PICKUP_SUBMITTED`)**: Within 30 minutes, the receiver uploads a camera photo and condition (`OK`, `MINOR_ISSUE`, `DAMAGED`). The existing AI vision helper runs advisory-only (8s timeout, fail-open; never blocks). No timer starts yet.
4. **Handover Confirmation (`LENT`)**: Only when the lender taps **Confirm I handed it over** does the loan timer start (`lent_started_at = now`, `due_at = now + duration_minutes`).
5. **No-Show Expiry & Cancel**: If no pickup photo arrives before `pickup_deadline`, housekeeping marks the request `EXPIRED` and releases the item to `AVAILABLE`. If a photo arrived in time without lender confirmation, housekeeping never auto-expires; it alerts the lender at 5 and 15 minutes. Either side can cancel before handover confirmation (`CANCELLED`, item released).
6. **Extensions**: While `LENT`, the receiver may request `+30m`, `+1h`, `+2h`, or custom minutes. One pending extension at a time, max 3 approved extensions, total lent time capped at 72h. Approve atomically shifts `due_at`; decline leaves `due_at` unchanged.
7. **Overdue**: Once `now > due_at`, the receiver sees a red overdue banner and the lender receives an immediate alert plus one reminder per hour (deduplicated by `UNIQUE(request_id, type, dedupe_key)`). The lender can Call, WhatsApp, view live location, or **Report not returned** (sets `flag = 'NOT_RETURNED_REPORTED'` and logs to admin activity).
8. **Return (`RETURN_PENDING` → `RETURNED`)**: Completion requires all three:
   - Receiver ticks **I have returned it** (moves loan to `RETURN_PENDING`; location sharing continues)
   - Lender uploads a return condition photo (`OK` / `MINOR_ISSUE` / `DAMAGED`) + optional note (AI check runs advisory-only)
   - Lender taps **Confirm I received it back** (sets `RETURNED`, `returned_at`, `was_late`, deletes all location points, and releases the item to `AVAILABLE` — or `MAINTENANCE` under the escalate-only rule if `DAMAGED`, AI confidence ≥ 0.75, or note severity `major`).
9. **After Return**: Owners can keep items available (default), **Withdraw** (only when no open request exists; sets `maintenance_reason = 'Withdrawn by owner'`), or **Re-list** (only when `maintenance_reason` matches that exact string).

## State Machine

```
LOCKED ──(no photo past 30m)──▶ EXPIRED   (item -> AVAILABLE)
LOCKED | PICKUP_SUBMITTED ──(cancel)──▶ CANCELLED (item -> AVAILABLE)
LOCKED ──(receiver photo)──▶ PICKUP_SUBMITTED
PICKUP_SUBMITTED ──(lender confirm)──▶ LENT (timer starts, location tracking begins)
LENT ──(receiver tick)──▶ RETURN_PENDING (location tracking continues)
LENT | RETURN_PENDING ──(tick + return photo + lender confirm)──▶ RETURNED
   (location rows deleted; item -> AVAILABLE or MAINTENANCE)
```

## Tables (`migrations/0002_lending.sql`)

No existing table is altered. Seven new tables are added:

- `item_owners` — owner mapping, phone, pickup location, optional GPS lat/lng, description
- `lend_contacts` — latest validated phone per user (`^\+?\d{8,15}$`)
- `lend_requests` — request lifecycle state, photo keys, AI verdicts, timestamps, flags (enforces partial unique index `uq_lend_one_open_request`)
- `lend_extensions` — extension requests (enforces partial unique index `uq_lend_one_pending_ext`)
- `lend_events` — append-only vertical timeline source
- `lend_alerts` — deduplicated notifications (`UNIQUE(request_id, type, dedupe_key)`)
- `lend_locations` — ephemeral GPS points (capped at latest + last 50; wiped on `RETURNED`)

## 30-Minute Auto-Release & Housekeeping

`lendHousekeeping(now)` runs at the start of every `/api/lend/*` endpoint (plus a lightweight periodic sweep in Node.js and inside `alarm()` / `scheduled()` on Cloudflare Workers). It does not depend on cron to stay accurate: the moment a request passes `pickup_deadline`, the very next API call expires it and restores the item to `AVAILABLE` in browse.

## Privacy Rules

- **Mandatory consent**: Receivers must explicitly consent to live location sharing at lock time.
- **Role-scoped visibility**: Phone numbers, photos, and timelines return `403` to non-parties (allowed only for that loan's lender, receiver, or admin). Live location (`GET /api/lend/requests/:id/location`) is visible only to that loan's lender and admin.
- **Zero PII on browse**: `GET /api/lend/browse` exposes no names, phone numbers, or coordinates.
- **Automatic deletion**: All rows in `lend_locations` for a loan are deleted immediately when the lender confirms `RETURNED`.

## Honest Limits

- **No background tracking**: Standard web browsers pause `navigator.geolocation.watchPosition` when a tab is closed or backgrounded. Receivers must keep `/lend/receiver` open while borrowing for continuous updates.
- **AI is advisory**: Vision and note checks fail open after 8s and can only flag or escalate to `MAINTENANCE`; they never block pickup or clear a reported issue.
- **PIN auth stand-in**: The existing Student ID + 4-digit PIN auth is a lightweight stand-in for campus SSO.
