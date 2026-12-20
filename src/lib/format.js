import { format, formatDistanceToNowStrict } from 'date-fns';

export function formatTime(epochMs) {
  if (!epochMs) return '—';
  return format(new Date(epochMs), 'h:mm a');
}

export function formatDateTime(epochMs) {
  if (!epochMs) return '—';
  return format(new Date(epochMs), 'MMM d, h:mm a');
}

export function formatRelative(epochMs) {
  if (!epochMs) return '—';
  return formatDistanceToNowStrict(new Date(epochMs), { addSuffix: true });
}

export function formatCountdown(targetMs, nowMs = Date.now()) {
  if (!targetMs) return '—';
  const diffSec = Math.floor((targetMs - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const hours = Math.floor(abs / 3600);
  const mins = Math.floor((abs % 3600) / 60);
  const secs = abs % 60;

  const hh = hours > 0 ? `${hours}h ` : '';
  const mm = `${String(mins).padStart(hours > 0 ? 2 : 1, '0')}m`;
  const ss = hours === 0 ? ` ${String(secs).padStart(2, '0')}s` : '';

  if (diffSec < 0) {
    return `${hh}${mm}${ss} overdue`;
  }
  return `${hh}${mm}${ss} left`;
}

export function formatHoldCountdown(expiresAt, nowMs = Date.now()) {
  if (!expiresAt) return '0:00';
  const diffSec = Math.max(0, Math.ceil((expiresAt - nowMs) / 1000));
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatWaitDuration(startedAtMs, nowMs = Date.now()) {
  if (!startedAtMs) return '0:00';
  const totalSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function statusLabel(status, isOverdue = false, isHeld = false) {
  if (status === 'BORROWED' && isOverdue) return 'Overdue';
  if (status === 'BORROWED') return 'Borrowed';
  if (status === 'MAINTENANCE') return 'Checking';
  if (status === 'AVAILABLE' && isHeld) return 'On hold';
  return 'Available';
}

export function conditionLabel(condition) {
  if (condition === 'OK') return 'OK';
  if (condition === 'MINOR_ISSUE') return 'Minor issue';
  if (condition === 'DAMAGED') return 'Damaged';
  return '—';
}

export function tonightEpoch() {
  const d = new Date();
  d.setHours(20, 0, 0, 0);
  if (d.getTime() <= Date.now() + 15 * 60 * 1000) {
    d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

export function formatPriceLabel(item) {
  if (!item || item.pricingMode !== 'PAID' || !Number(item.priceAmount)) {
    return 'Free';
  }
  const hrs = Number(item.priceDurationHours || 1);
  const hrText = hrs === 1 ? '1h' : `${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)}h`;
  return `₹${Math.round(Number(item.priceAmount))} / ${hrText}`;
}

export function estimateBorrowFee(item, durationMs) {
  if (!item || item.pricingMode !== 'PAID') return 0;
  const rate = Number(item.priceAmount || 0);
  const unitHours = Number(item.priceDurationHours || 0);
  if (rate <= 0 || unitHours <= 0 || durationMs <= 0) return 0;
  return Math.max(1, Math.ceil((durationMs / (60 * 60 * 1000)) / unitHours)) * Math.round(rate);
}
