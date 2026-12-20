// In-memory token store only (never persisted to localStorage or sessionStorage)
let userToken = null;
let adminToken = null;

export function setUserToken(token) {
  userToken = token || null;
}

export function setAdminToken(token) {
  adminToken = token || null;
}

export function getUserToken() {
  return userToken;
}

export function getAdminToken() {
  return adminToken;
}

export async function apiFetch(url, options = {}) {
  const { auth = 'user', headers = {}, body, ...rest } = options;
  const finalHeaders = {
    'X-Requested-With': 'lendloop',
    ...headers,
  };

  if (auth === 'admin' && adminToken) {
    finalHeaders.Authorization = `Bearer ${adminToken}`;
  } else if (auth === 'user' && userToken) {
    finalHeaders.Authorization = `Bearer ${userToken}`;
  } else if (auth === 'any') {
    const t = adminToken || userToken;
    if (t) finalHeaders.Authorization = `Bearer ${t}`;
  }

  let finalBody = body;
  if (body && !(body instanceof FormData) && typeof body === 'object') {
    finalHeaders['Content-Type'] = 'application/json';
    finalBody = JSON.stringify(body);
  }

  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: finalHeaders,
    body: finalBody,
    ...rest,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code || 'ERROR';
    err.data = data;
    throw err;
  }
  return data;
}
