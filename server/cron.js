import { db, logActivity } from './db.js';
import { cleanupExpiredSessions } from './auth.js';

const CRON_INTERVAL_MS = 15 * 60 * 1000; // Every 15 minutes

export function flagOverdueLoans() {
  const now = Date.now();
  const overdueRows = db.prepare(`
    SELECT br.id, br.item_id, br.borrower_id, i.name AS item_name
    FROM borrow_records br
    JOIN items i ON i.id = br.item_id
    WHERE br.status = 'ACTIVE'
      AND br.expected_return_at < ?
      AND br.overdue_flagged_at IS NULL
  `).all(now);

  if (overdueRows.length === 0) return 0;

  const markStmt = db.prepare(`
    UPDATE borrow_records SET overdue_flagged_at = ? WHERE id = ? AND overdue_flagged_at IS NULL
  `);

  let flagged = 0;
  for (const row of overdueRows) {
    const result = markStmt.run(now, row.id);
    if (result.changes > 0) {
      flagged += 1;
      logActivity({
        itemId: row.item_id,
        userId: row.borrower_id,
        action: 'OVERDUE',
        details: `${row.item_name} passed its return deadline`,
      });
    }
  }

  cleanupExpiredSessions();
  return flagged;
}

export function startOverdueCron() {
  // Run once on startup and then every 15 minutes
  try {
    flagOverdueLoans();
  } catch (err) {
    console.error('[LENDLOOP CRON] Initial check failed:', err?.message || err);
  }

  const handle = setInterval(() => {
    try {
      const count = flagOverdueLoans();
      if (count > 0) {
        console.log(`[LENDLOOP CRON] Flagged ${count} overdue loan(s)`);
      }
    } catch (err) {
      console.error('[LENDLOOP CRON] Scheduled check failed:', err?.message || err);
    }
  }, CRON_INTERVAL_MS);

  handle.unref?.();
  return handle;
}
