// Concurrent borrow race test + cross-user return 403 + 5-attempt PIN lockout 429
// Usage: BASE_URL=http://localhost:3000 ADMIN_KEY=yourkey npm run test:race

const BASE_URL = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const ADMIN_KEY = process.env.ADMIN_KEY || '';

// Minimal valid 1x1 JPEG image bytes for multipart photo upload
const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

async function jsonReq(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, options);
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

function makeBorrowForm(itemId, expectedReturnAt) {
  const form = new FormData();
  form.set('itemId', itemId);
  form.set('expectedReturnAt', String(expectedReturnAt));
  form.set('photo', new Blob([TINY_JPEG], { type: 'image/jpeg' }), 'out.jpg');
  return form;
}

async function run() {
  if (!ADMIN_KEY) {
    console.error('FAIL: ADMIN_KEY environment variable is required.');
    process.exit(1);
  }

  const stamp = Date.now().toString(36).toUpperCase().slice(-4);
  const itemId = `RT${stamp}`;
  const prefix = `RACE_${stamp}_`;
  const userAId = `${prefix}A`;
  const userBId = `${prefix}B`;
  const userCId = `${prefix}LOCK`;

  let adminToken = null;
  let passed = true;

  try {
    // 1. Admin login
    const adminLogin = await jsonReq('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key: ADMIN_KEY }),
    });
    if (adminLogin.status !== 200 || !adminLogin.body.token) {
      throw new Error(`Admin login failed (${adminLogin.status}): ${adminLogin.body.error || 'unknown'}`);
    }
    adminToken = adminLogin.body.token;

    // 2. Create throwaway item
    const createdItem = await jsonReq('/api/admin/items', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        id: itemId,
        name: `Race Test Cable ${stamp}`,
        category: 'Cable',
        location: 'Test Bench',
      }),
    });
    if (createdItem.status !== 201) {
      throw new Error(`Item create failed (${createdItem.status}): ${createdItem.body.error || 'unknown'}`);
    }

    // 3. Register two throwaway users
    const userA = await jsonReq('/api/auth/identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: userAId, name: 'Test Alpha', pin: '1234' }),
    });
    const userB = await jsonReq('/api/auth/identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: userBId, name: 'Test Beta', pin: '5678' }),
    });
    if (!userA.body.token || !userB.body.token) {
      throw new Error('Failed to register throwaway borrowers');
    }

    // 4. Fire two simultaneous POST /api/borrow requests via Promise.all
    const dueAt = Date.now() + 2 * 60 * 60 * 1000;
    const [resA, resB] = await Promise.all([
      jsonReq('/api/borrow', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userA.body.token}` },
        body: makeBorrowForm(itemId, dueAt),
      }),
      jsonReq('/api/borrow', {
        method: 'POST',
        headers: { Authorization: `Bearer ${userB.body.token}` },
        body: makeBorrowForm(itemId, dueAt),
      }),
    ]);

    const statuses = [resA.status, resB.status].sort((a, b) => a - b);
    console.log(`Concurrent borrow status codes: [${resA.status}, ${resB.status}]`);
    const raceOk = statuses[0] === 201 && statuses[1] === 409;
    console.log(raceOk ? 'PASS: Exactly one 201 and one 409.' : 'FAIL: Race guarantee violated.');
    if (!raceOk) passed = false;

    // 5. Non-borrower cannot return someone else's loan (403)
    const winningRecordId = resA.status === 201 ? resA.body.record?.id : resB.body.record?.id;
    const loserToken = resA.status === 201 ? userB.body.token : userA.body.token;
    if (winningRecordId) {
      const hijackForm = new FormData();
      hijackForm.set('recordId', winningRecordId);
      hijackForm.set('condition', 'OK');
      hijackForm.set('photo', new Blob([TINY_JPEG], { type: 'image/jpeg' }), 'in.jpg');
      const hijack = await jsonReq('/api/return', {
        method: 'POST',
        headers: { Authorization: `Bearer ${loserToken}` },
        body: hijackForm,
      });
      const authOk = hijack.status === 403;
      console.log(
        authOk
          ? `PASS: Non-borrower return blocked (${hijack.status}).`
          : `FAIL: Expected 403 on cross-user return, got ${hijack.status}.`
      );
      if (!authOk) passed = false;
    }

    // 6. Five wrong PINs triggers lockout (429)
    await jsonReq('/api/auth/identify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ studentId: userCId, name: 'Test Lock', pin: '9999' }),
    });
    let lockoutStatus = 0;
    for (let i = 0; i < 5; i += 1) {
      const attempt = await jsonReq('/api/auth/identify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ studentId: userCId, pin: '0000' }),
      });
      lockoutStatus = attempt.status;
    }
    const lockOk = lockoutStatus === 429;
    console.log(
      lockOk
        ? `PASS: 5 wrong PIN attempts triggered lockout (${lockoutStatus}).`
        : `FAIL: Expected 429 lockout, got ${lockoutStatus}.`
    );
    if (!lockOk) passed = false;
  } catch (err) {
    passed = false;
    console.error('FAIL:', err.message);
  } finally {
    if (adminToken) {
      await jsonReq(`/api/admin/items/${itemId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      }).catch(() => {});
      await jsonReq(`/api/admin/test-users?prefix=${encodeURIComponent(prefix)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${adminToken}` },
      }).catch(() => {});
    }
  }

  console.log(passed ? '\nOVERALL: PASS' : '\nOVERALL: FAIL');
  process.exit(passed ? 0 : 1);
}

run();
