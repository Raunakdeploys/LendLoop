// Comprehensive Peer-to-Peer Lending flow, race, privacy, and expiry test suite.
// Usage: BASE_URL=http://localhost:3000 ADMIN_KEY=yourkey npm run test:lend
// Optional: DB_PATH=data/lendloop.sqlite (used locally to simulate past pickup_deadline / due_at without test hooks in prod code)

import fs from 'node:fs';
import path from 'node:path';

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_KEY = process.env.ADMIN_KEY || '';
const DB_PATH = process.env.DB_PATH || path.join(process.cwd(), 'data', 'lendloop.sqlite');

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

async function req(urlPath, options = {}) {
  const res = await fetch(`${BASE_URL}${urlPath}`, options);
  const contentType = res.headers.get('content-type') || '';
  const body = contentType.includes('application/json')
    ? await res.json().catch(() => ({}))
    : await res.arrayBuffer().catch(() => null);
  return { status: res.status, body };
}

function authHeader(token) {
  return { Authorization: `Bearer ${token}` };
}

function jsonHeaders(token) {
  return {
    'Content-Type': 'application/json',
    ...(token ? authHeader(token) : {}),
  };
}

function photoForm(fields = {}, fieldName = 'photo', fileName = 'evidence.jpg') {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null) form.set(k, String(v));
  }
  form.set(fieldName, new Blob([TINY_JPEG], { type: 'image/jpeg' }), fileName);
  return form;
}

async function openLocalDb() {
  if (!fs.existsSync(DB_PATH)) return null;
  const { DatabaseSync } = await import('node:sqlite');
  const d = new DatabaseSync(DB_PATH);
  d.exec('PRAGMA busy_timeout = 5000;');
  return d;
}

let failures = 0;
function assert(cond, label, detail = '') {
  if (cond) {
    console.log(`PASS: ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL: ${label}${detail ? ` — ${detail}` : ''}`);
  }
}

async function registerUser(studentId, name, pin) {
  const r = await req('/api/auth/identify', {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ studentId, name, pin }),
  });
  if (r.status !== 201 && r.status !== 200) {
    throw new Error(`Register ${studentId} failed (${r.status}): ${r.body?.error || ''}`);
  }
  return r.body;
}

async function run() {
  const stamp = Date.now().toString(36).toUpperCase().slice(-5);
  const prefix = `LEND_${stamp}_`;
  let adminToken = null;
  let localDb = null;

  try {
    if (ADMIN_KEY) {
      const login = await req('/api/admin/login', {
        method: 'POST',
        headers: jsonHeaders(),
        body: JSON.stringify({ key: ADMIN_KEY }),
      });
      if (login.status === 200 && login.body?.token) {
        adminToken = login.body.token;
      } else {
        throw new Error(`Admin login failed (${login.status}): ${login.body?.error || 'invalid key'}`);
      }
    }

    localDb = await openLocalDb();

    // Create throwaway users: lender, receiverA, receiverB, outsider
    const lender = await registerUser(`${prefix}LENDER`, 'Lender Test', '1111');
    const rxA = await registerUser(`${prefix}RXA`, 'Receiver Alpha', '2222');
    const rxB = await registerUser(`${prefix}RXB`, 'Receiver Beta', '3333');
    const outsider = await registerUser(`${prefix}OUT`, 'Outsider User', '4444');

    // Lender lists item #1 (main flow) and item #2 (race test) and item #3 (expiry test)
    const createItem = async (label) => {
      const r = await req('/api/lend/items', {
        method: 'POST',
        headers: authHeader(lender.token),
        body: photoForm({
          name: `Test Gear ${label} ${stamp}`,
          category: 'Charger',
          pickupLocation: 'Library Desk 2',
          phone: '+919876543210',
          description: 'Clean test unit',
          pickupLat: '22.5726',
          pickupLng: '88.3639',
        }),
      });
      if (r.status !== 201) {
        throw new Error(`Item create failed (${r.status}): ${r.body?.error || ''}`);
      }
      return r.body.item;
    };

    const item1 = await createItem('Main');
    const item2 = await createItem('Race');
    const item3 = await createItem('Expire');

    // 1. Owner locking own item is 403
    const ownLock = await req('/api/lend/requests', {
      method: 'POST',
      headers: jsonHeaders(lender.token),
      body: JSON.stringify({
        itemId: item1.id,
        durationMinutes: 60,
        phone: '+919876543210',
        locationConsent: true,
      }),
    });
    assert(ownLock.status === 403, 'Owner locking own item returns 403', `got ${ownLock.status}`);

    // 2. Receiver A locks item1 -> returns lender name + phone immediately
    const lock1 = await req('/api/lend/requests', {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({
        itemId: item1.id,
        durationMinutes: 60,
        phone: '+919111222333',
        locationConsent: true,
      }),
    });
    assert(lock1.status === 201, 'Lock returns 201', `got ${lock1.status}`);
    assert(
      lock1.body?.lenderName === 'Lender Test' && lock1.body?.lenderPhone === '+919876543210',
      'Lock returns lender name and phone immediately',
      JSON.stringify({ n: lock1.body?.lenderName, p: lock1.body?.lenderPhone })
    );
    const req1Id = lock1.body?.request?.id;

    // 3. Second user gets 409 and sees IN_PROGRESS in /browse with NO PII
    const lock1Again = await req('/api/lend/requests', {
      method: 'POST',
      headers: jsonHeaders(rxB.token),
      body: JSON.stringify({
        itemId: item1.id,
        durationMinutes: 60,
        phone: '+919444555666',
        locationConsent: true,
      }),
    });
    assert(lock1Again.status === 409, 'Second user lock on locked item gets 409', `got ${lock1Again.status}`);

    const browseRxB = await req('/api/lend/browse', {
      headers: authHeader(rxB.token),
    });
    const browseItem1 = (browseRxB.body?.items || []).find((i) => i.id === item1.id);
    assert(browseItem1?.state === 'IN_PROGRESS', 'Browse shows locked item as IN_PROGRESS', JSON.stringify(browseItem1));
    assert(
      !browseItem1?.lenderPhone && !browseItem1?.ownerPhone && !browseItem1?.lenderName && !browseItem1?.receiverName,
      'Browse exposes no names or phone numbers',
      JSON.stringify(browseItem1)
    );

    // 4. Two receivers locking item2 at the exact same instant -> one 201 and one 409
    const [raceA, raceB] = await Promise.all([
      req('/api/lend/requests', {
        method: 'POST',
        headers: jsonHeaders(rxA.token),
        body: JSON.stringify({ itemId: item2.id, durationMinutes: 60, phone: '+919111222333', locationConsent: true }),
      }),
      req('/api/lend/requests', {
        method: 'POST',
        headers: jsonHeaders(rxB.token),
        body: JSON.stringify({ itemId: item2.id, durationMinutes: 60, phone: '+919444555666', locationConsent: true }),
      }),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert(
      raceStatuses[0] === 201 && raceStatuses[1] === 409,
      'Simultaneous locks give exactly one 201 and one 409',
      `got [${raceA.status}, ${raceB.status}]`
    );

    // 5. Location rejected before LENT (while LOCKED)
    const locEarly = await req(`/api/lend/requests/${req1Id}/location`, {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({ lat: 22.573, lng: 88.364, accuracy: 15 }),
    });
    assert(locEarly.status === 409, 'Location rejected while LOCKED (before LENT)', `got ${locEarly.status}`);

    // 6. Confirm handover before photo -> 409
    const earlyConfirm = await req(`/api/lend/requests/${req1Id}/confirm-handover`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(earlyConfirm.status === 409, 'Confirm handover without pickup photo rejected (409)', `got ${earlyConfirm.status}`);

    // 7. Receiver submits pickup photo -> status PICKUP_SUBMITTED, timer NOT started
    const pickup = await req(`/api/lend/requests/${req1Id}/pickup`, {
      method: 'POST',
      headers: authHeader(rxA.token),
      body: photoForm({ condition: 'OK' }),
    });
    assert(pickup.status === 200, 'Pickup photo upload returns 200', `got ${pickup.status}`);
    assert(
      pickup.body?.request?.status === 'PICKUP_SUBMITTED' && !pickup.body?.request?.lentStartedAt && !pickup.body?.request?.dueAt,
      'Handover without lender confirm does NOT start timer',
      JSON.stringify({ status: pickup.body?.request?.status, lentStartedAt: pickup.body?.request?.lentStartedAt })
    );

    // 8. Lender confirms handover -> starts LENT timer
    const handover = await req(`/api/lend/requests/${req1Id}/confirm-handover`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(
      handover.status === 200 && handover.body?.request?.status === 'LENT' && Boolean(handover.body?.request?.dueAt),
      'Lender confirm-handover starts LENT timer',
      JSON.stringify({ status: handover.status, reqStatus: handover.body?.request?.status })
    );
    const originalDueAt = Number(handover.body?.request?.dueAt);

    // 9. Withdraw refused while loan open (409)
    const withdrawOpen = await req(`/api/lend/items/${item1.id}/withdraw`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(withdrawOpen.status === 409, 'Withdraw refused while loan is open (409)', `got ${withdrawOpen.status}`);

    // 10. Non-party gets 403 on pickup photo, location, and timeline
    const outPhoto = await req(`/api/lend/photos/${req1Id}/pickup`, { headers: authHeader(outsider.token) });
    const outLoc = await req(`/api/lend/requests/${req1Id}/location`, { headers: authHeader(outsider.token) });
    const outTl = await req(`/api/lend/requests/${req1Id}/timeline`, { headers: authHeader(outsider.token) });
    assert(outPhoto.status === 403, 'Non-party gets 403 on pickup photo', `got ${outPhoto.status}`);
    assert(outLoc.status === 403, 'Non-party gets 403 on live location', `got ${outLoc.status}`);
    assert(outTl.status === 403, 'Non-party gets 403 on timeline (hides phones)', `got ${outTl.status}`);

    // 11. Extension: request -> second pending rejected -> approve moves due_at -> decline leaves unchanged
    const ext1 = await req(`/api/lend/requests/${req1Id}/extensions`, {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({ minutes: 30, reason: 'Need extra 30m' }),
    });
    assert(ext1.status === 201, 'First extension request created (201)', `got ${ext1.status}`);
    const ext1Id = ext1.body?.extension?.id;

    const extDup = await req(`/api/lend/requests/${req1Id}/extensions`, {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({ minutes: 30, reason: 'Duplicate' }),
    });
    assert(extDup.status === 409, 'Second pending extension rejected (409)', `got ${extDup.status}`);

    const approve1 = await req(`/api/lend/extensions/${ext1Id}/approve`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    const newDueAt = Number(approve1.body?.request?.dueAt);
    assert(
      approve1.status === 200 && newDueAt === originalDueAt + 30 * 60 * 1000,
      'Approving extension moves due_at by exact minutes',
      `before=${originalDueAt} after=${newDueAt}`
    );

    const ext2 = await req(`/api/lend/requests/${req1Id}/extensions`, {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({ minutes: 60, reason: 'Another hour' }),
    });
    const ext2Id = ext2.body?.extension?.id;
    const decline2 = await req(`/api/lend/extensions/${ext2Id}/decline`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(
      decline2.status === 200 && Number(decline2.body?.request?.dueAt) === newDueAt,
      'Declining extension leaves due_at unchanged',
      `expected=${newDueAt} got=${decline2.body?.request?.dueAt}`
    );

    // 12. Location accepted only from receiver while LENT, rejected from lender/outsider
    const locWrongUser = await req(`/api/lend/requests/${req1Id}/location`, {
      method: 'POST',
      headers: jsonHeaders(outsider.token),
      body: JSON.stringify({ lat: 22.573, lng: 88.364, accuracy: 12 }),
    });
    assert(locWrongUser.status === 403, 'Location POST from non-receiver gets 403', `got ${locWrongUser.status}`);

    const locOk = await req(`/api/lend/requests/${req1Id}/location`, {
      method: 'POST',
      headers: jsonHeaders(rxA.token),
      body: JSON.stringify({ lat: 22.573, lng: 88.364, accuracy: 12 }),
    });
    assert(locOk.status === 201, 'Location POST from receiver while LENT returns 201', `got ${locOk.status}`);

    const locViewLender = await req(`/api/lend/requests/${req1Id}/location`, {
      headers: authHeader(lender.token),
    });
    assert(
      locViewLender.status === 200 && locViewLender.body?.latest?.lat === 22.573 && locViewLender.body?.nearPickup === true,
      'Lender can view latest location and nearPickup hint (<200m)',
      JSON.stringify({ s: locViewLender.status, near: locViewLender.body?.nearPickup, d: locViewLender.body?.distanceMeters })
    );

    // 13. Overdue creates exactly one alert per hour (simulated via local SQLite if available)
    if (localDb) {
      const twoMinOverdue = Date.now() - 2 * 60 * 1000;
      localDb.prepare('UPDATE lend_requests SET due_at = ? WHERE id = ?').run(twoMinOverdue, req1Id);
      // Trigger housekeeping twice via normal reads
      await req('/api/lend/lender', { headers: authHeader(lender.token) });
      await req('/api/lend/lender', { headers: authHeader(lender.token) });
      const overdueAlerts = localDb.prepare(
        `SELECT COUNT(*) AS c FROM lend_alerts WHERE request_id = ? AND type = 'OVERDUE' AND user_id = ?`
      ).get(req1Id, lender.user.id);
      assert(
        Number(overdueAlerts?.c) === 1,
        'Overdue creates exactly ONE alert per hour bucket (idempotent)',
        `count=${overdueAlerts?.c}`
      );
      // Restore due_at so return flow isn't flagged overdue unexpectedly
      localDb.prepare('UPDATE lend_requests SET due_at = ? WHERE id = ?').run(newDueAt, req1Id);
    } else {
      console.log('SKIP: Overdue hourly dedupe check (remote BASE_URL without local SQLite DB_PATH).');
    }

    // 14. Return flow: tick + photo required before confirm; RETURNED only on lender confirm; location deleted after RETURNED
    const confirmBeforeAll = await req(`/api/lend/requests/${req1Id}/confirm-return`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(confirmBeforeAll.status === 409, 'Confirm return blocked before tick & photo (409)', `got ${confirmBeforeAll.status}`);

    const tick = await req(`/api/lend/requests/${req1Id}/return-tick`, {
      method: 'POST',
      headers: authHeader(rxA.token),
    });
    assert(tick.status === 200 && tick.body?.request?.status === 'RETURN_PENDING', 'Return tick sets RETURN_PENDING (not RETURNED)', JSON.stringify(tick.body?.request?.status));

    const confirmNoPhoto = await req(`/api/lend/requests/${req1Id}/confirm-return`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(confirmNoPhoto.status === 409, 'Confirm return blocked without return photo (409)', `got ${confirmNoPhoto.status}`);

    const retPhoto = await req(`/api/lend/requests/${req1Id}/return-photo`, {
      method: 'POST',
      headers: authHeader(lender.token),
      body: photoForm({ condition: 'OK', note: 'Returned clean' }),
    });
    assert(retPhoto.status === 200 && retPhoto.body?.request?.status === 'RETURN_PENDING', 'Return photo alone does NOT set RETURNED', JSON.stringify(retPhoto.body?.request?.status));

    const confirmFinal = await req(`/api/lend/requests/${req1Id}/confirm-return`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(
      confirmFinal.status === 200 && confirmFinal.body?.request?.status === 'RETURNED' && confirmFinal.body?.itemStatus === 'AVAILABLE',
      'Lender confirm-return sets RETURNED and releases item to AVAILABLE',
      JSON.stringify({ s: confirmFinal.status, rs: confirmFinal.body?.request?.status, is: confirmFinal.body?.itemStatus })
    );

    const locAfterReturn = await req(`/api/lend/requests/${req1Id}/location`, {
      headers: authHeader(lender.token),
    });
    assert(
      locAfterReturn.status === 200 && locAfterReturn.body?.points?.length === 0 && locAfterReturn.body?.latest === null,
      'All location data deleted after RETURNED',
      JSON.stringify({ count: locAfterReturn.body?.points?.length })
    );

    // 15. Lock past 30 minutes with no photo is EXPIRED and item returns to AVAILABLE in /browse without cron
    const lock3 = await req('/api/lend/requests', {
      method: 'POST',
      headers: jsonHeaders(rxB.token),
      body: JSON.stringify({
        itemId: item3.id,
        durationMinutes: 60,
        phone: '+919444555666',
        locationConsent: true,
      }),
    });
    const req3Id = lock3.body?.request?.id;
    if (localDb && req3Id) {
      localDb.prepare('UPDATE lend_requests SET pickup_deadline = ? WHERE id = ?').run(Date.now() - 1000, req3Id);
      const browseAfterExpiry = await req('/api/lend/browse', { headers: authHeader(rxA.token) });
      const bItem3 = (browseAfterExpiry.body?.items || []).find((i) => i.id === item3.id);
      const expiredRow = localDb.prepare('SELECT status FROM lend_requests WHERE id = ?').get(req3Id);
      assert(
        expiredRow?.status === 'EXPIRED' && bItem3?.state === 'AVAILABLE',
        'Lock past 30m expires via housekeeping and item is AVAILABLE in /browse without cron',
        JSON.stringify({ reqStatus: expiredRow?.status, browseState: bItem3?.state })
      );
    } else {
      console.log('SKIP: 30m expiry DB manipulation check (remote BASE_URL without local SQLite DB_PATH).');
    }

    // 16. Withdraw and Re-list after return
    const withdrawOk = await req(`/api/lend/items/${item1.id}/withdraw`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(withdrawOk.status === 200, 'Withdraw succeeds when no loan is open', `got ${withdrawOk.status}`);

    const relistOk = await req(`/api/lend/items/${item1.id}/relist`, {
      method: 'POST',
      headers: authHeader(lender.token),
    });
    assert(relistOk.status === 200, 'Re-list succeeds for withdrawn item', `got ${relistOk.status}`);
  } catch (err) {
    failures += 1;
    console.error('FATAL:', err?.message || err);
  } finally {
    if (adminToken) {
      await req(`/api/lend/admin/cleanup?prefix=${encodeURIComponent(prefix)}`, {
        method: 'DELETE',
        headers: authHeader(adminToken),
      }).catch(() => {});
    } else if (localDb) {
      // Best-effort local cleanup when ADMIN_KEY is not provided
      try {
        const users = localDb.prepare('SELECT id FROM users WHERE student_id LIKE ?').all(`${prefix}%`);
        for (const u of users) {
          const owned = localDb.prepare('SELECT item_id FROM item_owners WHERE owner_id = ?').all(u.id);
          for (const o of owned) {
            const reqs = localDb.prepare('SELECT id FROM lend_requests WHERE item_id = ?').all(o.item_id);
            for (const r of reqs) {
              localDb.prepare('DELETE FROM lend_locations WHERE request_id = ?').run(r.id);
              localDb.prepare('DELETE FROM lend_alerts WHERE request_id = ?').run(r.id);
              localDb.prepare('DELETE FROM lend_events WHERE request_id = ?').run(r.id);
              localDb.prepare('DELETE FROM lend_extensions WHERE request_id = ?').run(r.id);
            }
            localDb.prepare('DELETE FROM photos WHERE key LIKE ?').run(`lend/item/${o.item_id}/%`);
            localDb.prepare('DELETE FROM lend_requests WHERE item_id = ?').run(o.item_id);
            localDb.prepare('DELETE FROM item_owners WHERE item_id = ?').run(o.item_id);
            localDb.prepare('DELETE FROM activity_logs WHERE item_id = ?').run(o.item_id);
            localDb.prepare('DELETE FROM items WHERE id = ?').run(o.item_id);
          }
          const rxReqs = localDb.prepare('SELECT id FROM lend_requests WHERE receiver_id = ?').all(u.id);
          for (const r of rxReqs) {
            localDb.prepare('DELETE FROM lend_locations WHERE request_id = ?').run(r.id);
            localDb.prepare('DELETE FROM lend_alerts WHERE request_id = ?').run(r.id);
            localDb.prepare('DELETE FROM lend_events WHERE request_id = ?').run(r.id);
            localDb.prepare('DELETE FROM lend_extensions WHERE request_id = ?').run(r.id);
            localDb.prepare('DELETE FROM lend_requests WHERE id = ?').run(r.id);
          }
          localDb.prepare('DELETE FROM lend_alerts WHERE user_id = ?').run(u.id);
          localDb.prepare('DELETE FROM lend_contacts WHERE user_id = ?').run(u.id);
          localDb.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
          localDb.prepare('DELETE FROM activity_logs WHERE user_id = ?').run(u.id);
          localDb.prepare('DELETE FROM users WHERE id = ?').run(u.id);
        }
      } catch (cleanupErr) {
        console.warn('Local cleanup warning:', cleanupErr?.message);
      }
    }
    localDb?.close?.();
  }

  console.log(failures === 0 ? '\nOVERALL: PASS' : `\nOVERALL: FAIL (${failures} assertion(s) failed)`);
  process.exit(failures === 0 ? 0 : 1);
}

run();
