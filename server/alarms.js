import { db, logActivity } from './db.js';
import { broadcastEvent } from './events.js';

// Exact-second per-loan overdue alarm engine.
// Mirrors Cloudflare Durable Object Alarms: wakes up on the exact millisecond
// the earliest active loan expires, flags it OVERDUE, pushes live to /wall, and reschedules.

let alarmTimer = null;
let scheduledFor = null;

export function processDueAlarms() {
  const now = Date.now();
  const overdueRows = db.prepare(`
    SELECT br.id, br.item_id, br.borrower_id, br.expected_return_at, i.name AS item_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.status = 'ACTIVE'
      AND br.expected_return_at <= ?
      AND br.overdue_flagged_at IS NULL
  `).all(now);

  const markStmt = db.prepare(`
    UPDATE borrow_records SET overdue_flagged_at = ? WHERE id = ? AND overdue_flagged_at IS NULL
  `);

  let flagged = 0;
  for (const row of overdueRows) {
    const res = markStmt.run(now, row.id);
    if (res.changes > 0) {
      flagged += 1;
      logActivity({
        itemId: row.item_id,
        userId: row.borrower_id,
        action: 'OVERDUE',
        details: `${row.item_name} passed its exact return alarm`,
      });
      broadcastEvent('overdue', { itemId: row.item_id, recordId: row.id });
    }
  }

  return flagged;
}

export function processExpiredHolds() {
  const now = Date.now();
  const expired = db.prepare(`
    SELECT id FROM items
    WHERE hold_expires_at IS NOT NULL AND hold_expires_at <= ?
  `).all(now);

  if (expired.length === 0) return 0;

  const clearStmt = db.prepare(`
    UPDATE items
    SET hold_user_id = NULL, hold_user_name = NULL, hold_expires_at = NULL
    WHERE id = ? AND hold_expires_at IS NOT NULL AND hold_expires_at <= ?
  `);

  let cleared = 0;
  for (const row of expired) {
    const res = clearStmt.run(row.id, now);
    if (res.changes > 0) {
      cleared += 1;
      broadcastEvent('hold:released', { itemId: row.id, reason: 'expired' });
      broadcastEvent('wall:refresh', { reason: 'hold:expired', itemId: row.id });
    }
  }
  return cleared;
}

export function scheduleNextAlarm() {
  if (alarmTimer) {
    clearTimeout(alarmTimer);
    alarmTimer = null;
    scheduledFor = null;
  }

  // First sweep anything already due (loans + expired temporary holds)
  processDueAlarms();
  processExpiredHolds();

  const nextLoan = db.prepare(`
    SELECT MIN(expected_return_at) AS next_due
    FROM borrow_records
    WHERE status = 'ACTIVE' AND overdue_flagged_at IS NULL
  `).get();

  const nextHold = db.prepare(`
    SELECT MIN(hold_expires_at) AS next_hold
    FROM items
    WHERE status = 'AVAILABLE' AND hold_expires_at IS NOT NULL
  `).get();

  const candidates = [
    nextLoan?.next_due ? Number(nextLoan.next_due) : null,
    nextHold?.next_hold ? Number(nextHold.next_hold) : null,
  ].filter((t) => typeof t === 'number' && Number.isFinite(t));

  if (candidates.length === 0) return;

  const nextDue = Math.min(...candidates);

  // Node setTimeout caps at ~24.8 days; all loans are <= 48h and holds are <= 2m so always safe.
  const delayMs = Math.max(50, nextDue - Date.now());
  scheduledFor = nextDue;

  alarmTimer = setTimeout(() => {
    alarmTimer = null;
    scheduledFor = null;
    try {
      const count = processDueAlarms();
      if (count > 0) {
        broadcastEvent('wall:refresh', { reason: 'alarm', flagged: count });
      }
      processExpiredHolds();
    } catch (err) {
      console.error('[LENDLOOP ALARM] Failed firing alarm:', err?.message || err);
    } finally {
      scheduleNextAlarm();
    }
  }, delayMs);

  alarmTimer.unref?.();
}

export function getNextAlarmTime() {
  return scheduledFor;
}
