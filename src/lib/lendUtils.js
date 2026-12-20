// Pure helper utilities for Peer-to-Peer Lending screens.
// No external map libraries, no secrets, safe URL builders only.

export function normalizePhoneInput(raw) {
  return String(raw || '').trim().replace(/[\s()-]/g, '');
}

export function isValidPhone(raw) {
  return /^\+?\d{8,15}$/.test(normalizePhoneInput(raw));
}

export function phoneToTelHref(phone) {
  const clean = normalizePhoneInput(phone);
  if (!/^\+?\d{8,15}$/.test(clean)) return '#';
  return `tel:${clean}`;
}

export function phoneToWhatsAppHref(phone, message = '') {
  const digits = normalizePhoneInput(phone).replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return '#';
  const query = message ? `?text=${encodeURIComponent(message)}` : '';
  return `https://wa.me/${digits}${query}`;
}

export function mapsQueryHref(query) {
  if (!query) return '#';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(String(query))}`;
}

export function mapsCoordsHref(lat, lng) {
  if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return '#';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${Number(lat)},${Number(lng)}`)}`;
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function formatHHMM(epochMs) {
  if (!epochMs) return '—';
  const d = new Date(epochMs);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function formatCountdownMMSS(targetMs, nowMs = Date.now()) {
  if (!targetMs) return '00:00';
  const sec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatElapsed(startedAtMs, nowMs = Date.now()) {
  if (!startedAtMs) return '0m';
  const totalMin = Math.max(0, Math.floor((nowMs - startedAtMs) / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

export function formatRemaining(dueAtMs, nowMs = Date.now()) {
  if (!dueAtMs) return '—';
  const diffMin = Math.ceil((dueAtMs - nowMs) / 60000);
  if (diffMin <= 0) {
    const overMin = Math.max(1, Math.floor((nowMs - dueAtMs) / 60000));
    const h = Math.floor(overMin / 60);
    const m = overMin % 60;
    return h > 0 ? `Overdue by ${h}h ${m}m` : `Overdue by ${m}m`;
  }
  const h = Math.floor(diffMin / 60);
  const m = diffMin % 60;
  if (h === 0) return `Due in ${m}m`;
  return `Due in ${h}h ${m}m`;
}

export function formatDurationLabel(minutes) {
  const m = Number(minutes || 0);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem === 0 ? `${h}h` : `${h}h ${rem}m`;
}

export function formatTimeAgo(epochMs, nowMs = Date.now()) {
  if (!epochMs) return 'never';
  const diffSec = Math.max(0, Math.floor((nowMs - epochMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min ago`;
  const diffHr = Math.floor(diffMin / 60);
  return `${diffHr}h ${diffMin % 60}m ago`;
}
