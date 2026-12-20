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

export function scheduleNextAlarm() {
  if (alarmTimer) {
    clearTimeout(alarmTimer);
    alarmTimer = null;
    scheduledFor = null;
  }

  // First sweep anything already due
  processDueAlarms();

  const next = db.prepare(`
    SELECT MIN(expected_return_at) AS next_due
    FROM borrow_records
    WHERE status = 'ACTIVE' AND overdue_flagged_at IS NULL
  `).get();

  const nextDue = next?.next_due ? Number(next.next_due) : null;
  if (!nextDue) return;

  // Node setTimeout caps at ~24.8 days; all loans are <= 48h so always safe.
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
    } catch (err) {
      console.error('[LENDLOOP ALARM] Failed firing overdue alarm:', err?.message || err);
    } finally {
      scheduleNextAlarm();
    }
  }, delayMs);

  alarmTimer.unref?.();
}

export function getNextAlarmTime() {
  return scheduledFor;
}
