import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Camera,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  MessageCircle,
  Navigation,
  Phone,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { LumenButton } from '../components/LumenButton.jsx';
import { LendAuthGate } from '../components/LendAuthGate.jsx';
import { LendPhoto } from '../components/LendPhoto.jsx';
import { LendTimeline } from '../components/LendTimeline.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { apiFetch } from '../lib/api.js';
import { compressImageFile } from '../lib/image.js';
import {
  formatCountdownMMSS,
  formatDurationLabel,
  formatElapsed,
  formatHHMM,
  formatRemaining,
  isValidPhone,
  mapsCoordsHref,
  mapsQueryHref,
  normalizePhoneInput,
  phoneToTelHref,
  phoneToWhatsAppHref,
} from '../lib/lendUtils.js';

const DURATION_CHIPS = [
  { label: '30m', minutes: 30 },
  { label: '1h', minutes: 60 },
  { label: '2h', minutes: 120 },
  { label: '3h', minutes: 180 },
];
const EXT_CHIPS = [
  { label: '+30m', minutes: 30 },
  { label: '+1h', minutes: 60 },
  { label: '+2h', minutes: 120 },
];
const CONDITIONS = [
  { value: 'OK', label: 'OK' },
  { value: 'MINOR_ISSUE', label: 'Minor issue' },
  { value: 'DAMAGED', label: 'Damaged' },
];
const STEPS = ['Locked', 'Photo', 'Handed over', 'Lent', 'Returned'];

function currentStepIndex(status) {
  if (status === 'LOCKED') return 0;
  if (status === 'PICKUP_SUBMITTED') return 1;
  if (status === 'LENT') return 3;
  if (status === 'RETURN_PENDING') return 3;
  if (status === 'RETURNED') return 4;
  return 0;
}

function StepTracker({ status }) {
  const activeIdx = currentStepIndex(status);
  return (
    <div className="flex items-center gap-1 overflow-x-auto pb-1">
      {STEPS.map((label, idx) => {
        const done = idx < activeIdx || status === 'RETURNED';
        const current = idx === activeIdx && status !== 'RETURNED';
        return (
          <React.Fragment key={label}>
            <div
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap border ${
                done
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : current
                    ? 'bg-[#0F172A] text-white border-[#0F172A]'
                    : 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
              }`}
            >
              {label}
            </div>
            {idx < STEPS.length - 1 && (
              <span className="text-[#CBD5E1] text-xs font-bold shrink-0">›</span>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}

function PickupPhotoForm({ reqId, onDone, onError }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [condition, setCondition] = useState('OK');
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const handlePick = async (e) => {
    const raw = e.target.files?.[0];
    if (!raw) return;
    try {
      const comp = await compressImageFile(raw, 1024, 0.8);
      if (preview) URL.revokeObjectURL(preview);
      setFile(comp.file);
      setPreview(comp.previewUrl);
    } catch (err) {
      onError(err.message || 'Could not process image.');
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!file) {
      onError('Take a photo of the item as received first.');
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set('photo', file);
      form.set('condition', condition);
      await apiFetch(`/api/lend/requests/${reqId}/pickup`, {
        method: 'POST',
        auth: 'user',
        body: form,
      });
      setFile(null);
      if (preview) URL.revokeObjectURL(preview);
      setPreview(null);
      await onDone();
    } catch (err) {
      onError(err.message || 'Failed to upload pickup photo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4 space-y-3">
      <div className="text-xs font-bold text-[#0F172A]">Step 2: Take pickup photo as received</div>
      <div className="flex flex-wrap gap-2">
        {CONDITIONS.map((c) => (
          <button
            key={c.value}
            type="button"
            onClick={() => setCondition(c.value)}
            className={`min-h-[48px] px-3.5 rounded-lg border text-xs font-semibold ${
              condition === c.value
                ? 'bg-[#0F172A] text-white border-[#0F172A]'
                : 'bg-white text-[#334155] border-[#CBD5E1]'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#059669] bg-white text-xs font-semibold text-[#047857] cursor-pointer hover:bg-[#ECFDF5]">
          <Camera size={16} />
          <span>{file ? 'Retake photo' : 'Open camera / photo'}</span>
          <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handlePick} />
        </label>
        <button
          type="submit"
          disabled={busy || !file}
          className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl bg-[#059669] text-white text-xs font-semibold disabled:opacity-50"
        >
          {busy && <Loader2 size={14} className="animate-spin" />}
          Submit pickup photo
        </button>
      </div>
      {preview && (
        <img src={preview} alt="Pickup preview" className="w-full max-w-md max-h-56 object-cover rounded-lg border border-[#CBD5E1]" />
      )}
    </form>
  );
}

// Tracks live geolocation via watchPosition at most every 20s for active LENT/RETURN_PENDING loans
function LocationSharer({ requestId }) {
  const [status, setStatus] = useState('starting');
  const [lastSentAt, setLastSentAt] = useState(null);
  const lastPostRef = useRef(0);

  useEffect(() => {
    if (!navigator.geolocation) {
      setStatus('unsupported');
      return undefined;
    }

    const sendCoords = (pos) => {
      const now = Date.now();
      if (now - lastPostRef.current < 20000) return;
      lastPostRef.current = now;
      apiFetch(`/api/lend/requests/${requestId}/location`, {
        method: 'POST',
        auth: 'user',
        body: {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null,
        },
      })
        .then((res) => {
          setStatus('active');
          setLastSentAt(res.recordedAt || Date.now());
        })
        .catch((err) => {
          if (err.status === 429) {
            setStatus('active');
          } else {
            setStatus('error');
          }
        });
    };

    const watchId = navigator.geolocation.watchPosition(
      sendCoords,
      (err) => {
        if (err.code === 1) setStatus('denied');
        else setStatus('unavailable');
      },
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 15000 }
    );

    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [requestId]);

  const chipStyle =
    status === 'active'
      ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
      : status === 'denied' || status === 'unsupported'
        ? 'bg-red-50 text-red-800 border-red-200'
        : 'bg-amber-50 text-amber-900 border-amber-200';

  const label =
    status === 'active'
      ? `Sharing live location${lastSentAt ? ` · sent ${formatHHMM(lastSentAt)}` : ''}`
      : status === 'denied'
        ? 'Location permission denied'
        : status === 'unsupported'
          ? 'Geolocation unsupported'
          : status === 'starting'
            ? 'Starting live location…'
            : 'Location unavailable';

  return (
    <div className="space-y-1">
      <span className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold ${chipStyle}`}>
        <Navigation size={13} className={status === 'active' ? 'animate-pulse' : ''} />
        {label}
      </span>
      <p className="text-[11px] text-[#64748B]">
        Keep this page open while borrowing — browsers cannot track location in the background.
      </p>
    </div>
  );
}

export function LendReceiverPage() {
  const { user, userChecked } = useAuth();
  const [data, setData] = useState(null);
  const [browseItems, setBrowseItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [showAlerts, setShowAlerts] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // Browse filters
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');

  // Lock modal
  const [lockTarget, setLockTarget] = useState(null);
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [customMinutes, setCustomMinutes] = useState('');
  const [phone, setPhone] = useState('');
  const [consent, setConsent] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);

  // Extension modal
  const [extTarget, setExtTarget] = useState(null);
  const [extMinutes, setExtMinutes] = useState(30);
  const [extCustom, setExtCustom] = useState('');
  const [extReason, setExtReason] = useState('');
  const [extBusy, setExtBusy] = useState(false);

  const loadAll = useCallback(async () => {
    if (!user) return;
    try {
      const [rxRes, brRes] = await Promise.all([
        apiFetch('/api/lend/receiver', { auth: 'user' }),
        apiFetch('/api/lend/browse', { auth: 'user' }),
      ]);
      setData(rxRes);
      setBrowseItems(brRes.items || []);
      setError('');
      if (rxRes.contactPhone) {
        setPhone((prev) => prev || rxRes.contactPhone);
      }
    } catch (err) {
      setError(err.message || 'Could not load borrowing dashboard.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) return undefined;
    loadAll();
    const poll = setInterval(loadAll, 5000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [user, loadAll]);

  const categories = useMemo(() => {
    const set = new Set(['All']);
    for (const item of browseItems) {
      if (item.category) set.add(item.category);
    }
    return Array.from(set);
  }, [browseItems]);

  const filteredBrowse = useMemo(() => {
    const q = search.trim().toLowerCase();
    return browseItems.filter((item) => {
      if (categoryFilter !== 'All' && item.category !== categoryFilter) return false;
      if (q && !`${item.name} ${item.category} ${item.pickupLocation} ${item.description || ''}`.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [browseItems, search, categoryFilter]);

  if (!userChecked) {
    return (
      <Layout>
        <div className="py-12 text-center text-sm text-[#64748B]">Loading…</div>
      </Layout>
    );
  }
  if (!user) {
    return (
      <LendAuthGate
        title="Peer Lending — Borrow"
        subtitle="Sign in with your student ID and PIN to browse peer items, lock instantly, and manage active borrows."
      />
    );
  }

  const handleLockSubmit = async (e) => {
    e.preventDefault();
    if (!lockTarget) return;
    setError('');
    setActionMsg('');
    const finalMinutes = customMinutes ? Math.round(Number(customMinutes)) : durationMinutes;
    if (!Number.isInteger(finalMinutes) || finalMinutes < 1 || finalMinutes > 2880) {
      setError('Duration must be between 1 minute and 48 hours (2880 min).');
      return;
    }
    if (!isValidPhone(phone)) {
      setError('Enter a valid phone number (8–15 digits, optional leading +).');
      return;
    }
    if (!consent) {
      setError('Please tick the live location sharing consent checkbox.');
      return;
    }
    setLockBusy(true);
    try {
      await apiFetch('/api/lend/requests', {
        method: 'POST',
        auth: 'user',
        body: {
          itemId: lockTarget.id,
          durationMinutes: finalMinutes,
          phone: normalizePhoneInput(phone),
          locationConsent: true,
        },
      });
      setLockTarget(null);
      setCustomMinutes('');
      setConsent(false);
      setActionMsg('Item locked! Go pick it up and upload the photo before the 30-minute timer ends.');
      await loadAll();
    } catch (err) {
      setError(err.message || 'Could not lock item.');
    } finally {
      setLockBusy(false);
    }
  };

  const handleExtSubmit = async (e) => {
    e.preventDefault();
    if (!extTarget) return;
    const mins = extCustom ? Math.round(Number(extCustom)) : extMinutes;
    if (!Number.isInteger(mins) || mins < 5) {
      setError('Enter at least 5 minutes for the extension.');
      return;
    }
    setExtBusy(true);
    setError('');
    try {
      await apiFetch(`/api/lend/requests/${extTarget.id}/extensions`, {
        method: 'POST',
        auth: 'user',
        body: { minutes: mins, ...(extReason.trim() ? { reason: extReason.trim() } : {}) },
      });
      setExtTarget(null);
      setExtCustom('');
      setExtReason('');
      setActionMsg('Extension request sent to lender.');
      await loadAll();
    } catch (err) {
      setError(err.message || 'Could not request extension.');
    } finally {
      setExtBusy(false);
    }
  };

  const runAction = async (key, fn, msg = '') => {
    setBusyId(key);
    setError('');
    setActionMsg('');
    try {
      await fn();
      if (msg) setActionMsg(msg);
      await loadAll();
    } catch (err) {
      setError(err.message || 'Action failed.');
    } finally {
      setBusyId(null);
    }
  };

  const markAlertsRead = () =>
    runAction('alerts-read', () =>
      apiFetch('/api/lend/alerts/read', { method: 'POST', auth: 'user', body: {} })
    );

  const openRequests = data?.openRequests || [];
  const history = data?.history || [];
  const loopScore = data?.loopScore || null;
  const unreadAlerts = (data?.alerts || []).filter((a) => !a.readAt);

  return (
    <Layout wide>
      <div className="space-y-6 animate-rise-in">
        {/* Header + Loop Score + Bell */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0F172A] tracking-tight">
              Borrow Peer Gear
            </h1>
            <p className="text-sm text-[#64748B] mt-1">
              Instant lock with a 30-minute pickup window, verified handover photos, and live timers.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="px-3.5 py-2 rounded-xl bg-white border border-[#E2E8F0] text-right">
              <div className="text-[11px] uppercase tracking-wider text-[#64748B] font-semibold">Loop Score</div>
              <div className="text-lg font-bold text-[#059669] tabular-nums leading-tight">
                {loopScore?.score !== null && loopScore?.score !== undefined ? `${loopScore.score}/100` : 'New'}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAlerts((v) => !v)}
              className="relative inline-flex items-center justify-center min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A]"
              aria-label="Alerts"
            >
              <Bell size={20} />
              {(data?.unreadCount || 0) > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center justify-center">
                  {data.unreadCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {showAlerts && (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">Notifications</h2>
              <div className="flex items-center gap-2">
                {unreadAlerts.length > 0 && (
                  <button
                    type="button"
                    onClick={markAlertsRead}
                    className="min-h-[40px] px-3 text-xs font-semibold text-[#047857]"
                  >
                    Mark all read
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAlerts(false)}
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-[#F1F5F9]"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            {(data?.alerts || []).length === 0 ? (
              <p className="text-xs text-[#64748B]">No alerts yet.</p>
            ) : (
              <ul className="divide-y divide-[#F1F5F9] max-h-64 overflow-y-auto">
                {data.alerts.map((a) => (
                  <li key={a.id} className={`py-2.5 text-xs flex justify-between gap-3 ${a.readAt ? 'text-[#64748B]' : 'text-[#0F172A] font-medium'}`}>
                    <span className="break-words">{a.message}</span>
                    <span className="font-mono text-[11px] shrink-0">{formatHHMM(a.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 font-medium">
            {error}
          </div>
        )}
        {actionMsg && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 font-medium">
            {actionMsg}
          </div>
        )}

        {/* Active Locked / Lent Cards */}
        {openRequests.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-lg font-bold text-[#0F172A]">Your active borrows ({openRequests.length})</h2>
            <div className="grid gap-4">
              {openRequests.map((r) => {
                const isLentOrPending = r.status === 'LENT' || r.status === 'RETURN_PENDING';
                const remainMs = isLentOrPending && r.dueAt ? r.dueAt - now : null;
                const isOverdue = remainMs !== null && remainMs < 0;
                const isDueSoon = remainMs !== null && remainMs > 0 && remainMs <= 15 * 60 * 1000;
                const mapsHref = r.pickupLat !== null && r.pickupLng !== null
                  ? mapsCoordsHref(r.pickupLat, r.pickupLng)
                  : mapsQueryHref(r.pickupLocation);

                return (
                  <article
                    key={r.id}
                    className={`bg-white border rounded-xl p-5 space-y-4 ${
                      isOverdue ? 'border-red-300 ring-1 ring-red-200' : 'border-[#E2E8F0]'
                    }`}
                  >
                    {/* Header */}
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold uppercase tracking-wider text-[#059669]">
                          {r.status === 'LOCKED'
                            ? 'Your item is locked'
                            : r.status === 'PICKUP_SUBMITTED'
                              ? 'Waiting for lender confirmation'
                              : r.status === 'RETURN_PENDING'
                                ? 'Return pending lender confirmation'
                                : 'Active loan'}
                        </div>
                        <h3 className="text-xl font-bold text-[#0F172A] mt-0.5">{r.itemName}</h3>
                        <p className="text-sm text-[#475569]">
                          Lender: <span className="font-semibold text-[#0F172A]">{r.lenderName}</span> · Duration: {formatDurationLabel(r.durationMinutes)}
                        </p>
                      </div>

                      {r.status === 'LOCKED' && (
                        <div className="rounded-xl bg-amber-50 border border-amber-200 px-4 py-2.5 text-center">
                          <div className="text-[11px] uppercase tracking-wider text-amber-800 font-semibold">Pickup window</div>
                          <div className="text-2xl font-bold font-mono text-amber-950 tabular-nums">
                            {formatCountdownMMSS(r.pickupDeadline, now)}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Warning banners for due soon / overdue */}
                    {isOverdue && (
                      <div className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm font-bold text-red-800 flex items-center gap-2">
                        <AlertTriangle size={18} />
                        {formatRemaining(r.dueAt, now)} — return immediately to {r.lenderName}
                      </div>
                    )}
                    {isDueSoon && (
                      <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-950 flex items-center gap-2">
                        <Clock size={18} />
                        Return it by {formatHHMM(r.dueAt)} ({formatRemaining(r.dueAt, now)})
                      </div>
                    )}

                    {/* Contact + Pickup location */}
                    <div className="flex flex-wrap items-center gap-2.5">
                      <a
                        href={phoneToTelHref(r.lenderPhone)}
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl bg-[#0F172A] text-white text-xs font-semibold"
                      >
                        <Phone size={15} /> Call {r.lenderPhone}
                      </a>
                      <a
                        href={phoneToWhatsAppHref(r.lenderPhone, `Hi ${r.lenderName}, I locked ${r.itemName} on LENDLOOP.`)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800"
                      >
                        <MessageCircle size={15} /> WhatsApp
                      </a>
                      <a
                        href={mapsHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A]"
                      >
                        <MapPin size={15} /> {r.pickupLocation} · Open in Maps
                        <ExternalLink size={13} />
                      </a>
                    </div>

                    <StepTracker status={r.status} />

                    {/* LOCKED step: pickup photo form + cancel */}
                    {r.status === 'LOCKED' && (
                      <div className="space-y-3">
                        <PickupPhotoForm reqId={r.id} onDone={loadAll} onError={setError} />
                        <button
                          type="button"
                          disabled={busyId === `cancel-${r.id}`}
                          onClick={() =>
                            runAction(
                              `cancel-${r.id}`,
                              () => apiFetch(`/api/lend/requests/${r.id}/cancel`, { method: 'POST', auth: 'user' }),
                              'Request cancelled.'
                            )
                          }
                          className="min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#475569]"
                        >
                          Cancel lock
                        </button>
                      </div>
                    )}

                    {/* PICKUP_SUBMITTED step */}
                    {r.status === 'PICKUP_SUBMITTED' && (
                      <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 space-y-3">
                        <p className="text-sm font-medium text-sky-950">
                          Pickup photo submitted ({r.pickupCondition}). Waiting for {r.lenderName} to tap &ldquo;Confirm I handed it over&rdquo; before the timer starts.
                        </p>
                        <LendPhoto url={r.pickupPhotoUrl} alt="Your pickup photo" className="w-full max-w-md max-h-52 object-cover rounded-lg border border-sky-200" />
                        <button
                          type="button"
                          disabled={busyId === `cancel-${r.id}`}
                          onClick={() =>
                            runAction(
                              `cancel-${r.id}`,
                              () => apiFetch(`/api/lend/requests/${r.id}/cancel`, { method: 'POST', auth: 'user' }),
                              'Cancelled before handover.'
                            )
                          }
                          className="min-h-[48px] px-4 rounded-xl border border-sky-300 bg-white text-xs font-semibold text-sky-900"
                        >
                          Cancel request
                        </button>
                      </div>
                    )}

                    {/* LENT / RETURN_PENDING step */}
                    {isLentOrPending && (
                      <div className="space-y-4">
                        <div className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-sm font-semibold ${
                          isOverdue ? 'bg-red-50 border-red-200 text-red-900' : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                        }`}>
                          <span>Lent for {formatElapsed(r.lentStartedAt, now)}</span>
                          <span className="font-mono tabular-nums">
                            {formatRemaining(r.dueAt, now)} · Due {formatHHMM(r.dueAt)}
                          </span>
                        </div>

                        <LocationSharer requestId={r.id} />

                        {r.pendingExtension && (
                          <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 font-medium">
                            Extension pending approval: +{formatDurationLabel(r.pendingExtension.minutes)}
                          </div>
                        )}

                        {r.hasReturnPhoto && (
                          <div className="space-y-1.5">
                            <p className="text-xs font-semibold text-[#0F172A]">
                              Lender uploaded return photo ({r.returnCondition})
                            </p>
                            <LendPhoto url={r.returnPhotoUrl} alt="Return photo" className="w-full max-w-md max-h-48 object-cover rounded-lg border border-[#E2E8F0]" />
                          </div>
                        )}

                        <div className="flex flex-wrap gap-2.5">
                          {r.status === 'LENT' && !r.pendingExtension && r.extensionsCount < 3 && (
                            <button
                              type="button"
                              onClick={() => {
                                setExtTarget(r);
                                setExtMinutes(30);
                                setExtCustom('');
                                setExtReason('');
                              }}
                              className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A]"
                            >
                              <Clock size={15} /> Need more time
                            </button>
                          )}

                          <button
                            type="button"
                            disabled={busyId === `tick-${r.id}` || Boolean(r.receiverReturnTickedAt)}
                            onClick={() =>
                              runAction(
                                `tick-${r.id}`,
                                () => apiFetch(`/api/lend/requests/${r.id}/return-tick`, { method: 'POST', auth: 'user' }),
                                'Marked as returned. Waiting for lender photo and final confirmation.'
                              )
                            }
                            className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl bg-[#059669] text-white text-sm font-semibold disabled:opacity-60"
                          >
                            {busyId === `tick-${r.id}` ? (
                              <Loader2 size={15} className="animate-spin" />
                            ) : r.receiverReturnTickedAt ? (
                              <CheckCircle2 size={16} />
                            ) : (
                              <RotateCcw size={15} />
                            )}
                            {r.receiverReturnTickedAt ? 'Returned (awaiting lender confirm)' : 'I have returned it'}
                          </button>
                        </div>
                      </div>
                    )}

                    <LendTimeline requestId={r.id} request={r} now={now} compact />
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Browse Available Peer Items */}
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-bold text-[#0F172A]">Browse items ({filteredBrowse.length})</h2>
            <button
              type="button"
              onClick={loadAll}
              className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-medium text-[#475569] hover:bg-white"
            >
              <RefreshCw size={14} /> Refresh
            </button>
          </div>

          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
              <input
                type="text"
                placeholder="Search chargers, adapters, pickup location…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full min-h-[48px] pl-10 pr-4 rounded-xl border border-[#E2E8F0] bg-white text-sm"
              />
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-1">
              {categories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[48px] px-3.5 rounded-xl text-xs font-semibold whitespace-nowrap border ${
                    categoryFilter === cat
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-white text-[#475569] border-[#E2E8F0]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {loading && !data ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center text-sm text-[#64748B]">
              Loading peer items…
            </div>
          ) : filteredBrowse.length === 0 ? (
            <div className="bg-white border border-dashed border-[#CBD5E1] rounded-xl p-10 text-center text-sm text-[#64748B]">
              No items from other lenders match right now.
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredBrowse.map((item) => {
                const inProgress = item.state === 'IN_PROGRESS';
                return (
                  <article
                    key={item.id}
                    className={`bg-white border rounded-xl p-4 flex flex-col justify-between gap-3 ${
                      inProgress ? 'border-[#E2E8F0] opacity-65' : 'border-[#E2E8F0]'
                    }`}
                  >
                    <div className="space-y-2">
                      {item.photoUrl && (
                        <img
                          src={item.photoUrl}
                          alt={item.name}
                          className={`w-full h-36 object-cover rounded-lg border border-[#E2E8F0] ${inProgress ? 'grayscale' : ''}`}
                        />
                      )}
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-bold text-sm text-[#0F172A]">{item.name}</h3>
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#F1F5F9] text-[#475569] shrink-0">
                          {item.category}
                        </span>
                      </div>
                      <p className="text-xs text-[#64748B] flex items-center gap-1">
                        <MapPin size={12} /> {item.pickupLocation}
                      </p>
                      {item.description && (
                        <p className="text-xs text-[#475569] line-clamp-2">{item.description}</p>
                      )}
                    </div>

                    {inProgress ? (
                      <div className="min-h-[48px] px-3 rounded-xl bg-[#F1F5F9] text-[#64748B] text-xs font-semibold flex items-center justify-center">
                        In progress{item.backAroundLabel ? `, back around ${item.backAroundLabel}` : ''}
                      </div>
                    ) : (
                      <LumenButton
                        fullWidth
                        onClick={() => {
                          setLockTarget(item);
                          setDurationMinutes(60);
                          setCustomMinutes('');
                          setConsent(false);
                          setError('');
                        }}
                      >
                        Borrow
                      </LumenButton>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* History */}
        {history.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-lg font-bold text-[#0F172A]">Borrow history</h2>
            <div className="bg-white border border-[#E2E8F0] rounded-xl divide-y divide-[#F1F5F9]">
              {history.map((r) => (
                <div key={r.id} className="p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-[#0F172A]">{r.itemName}</span>
                    <span className="text-[#64748B]"> · {r.lenderName}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-full font-semibold ${
                      r.status === 'RETURNED'
                        ? 'bg-emerald-50 text-emerald-800'
                        : 'bg-slate-100 text-slate-700'
                    }`}>
                      {r.status}
                    </span>
                    <span className="font-mono text-[#64748B]">
                      {formatHHMM(r.returnedAt || r.lockedAt)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Lock modal */}
      {lockTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4">
          <form
            onSubmit={handleLockSubmit}
            className="w-full max-w-md bg-white rounded-2xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-[#0F172A]">Borrow {lockTarget.name}</h3>
                <p className="text-xs text-[#64748B]">Locks immediately for a 30-minute pickup window.</p>
              </div>
              <button
                type="button"
                onClick={() => setLockTarget(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-[#F1F5F9]"
              >
                <X size={18} />
              </button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1.5">How long?</label>
              <div className="grid grid-cols-4 gap-2">
                {DURATION_CHIPS.map((c) => (
                  <button
                    key={c.minutes}
                    type="button"
                    onClick={() => {
                      setDurationMinutes(c.minutes);
                      setCustomMinutes('');
                    }}
                    className={`min-h-[48px] rounded-xl border text-xs font-semibold ${
                      !customMinutes && durationMinutes === c.minutes
                        ? 'bg-[#0F172A] text-white border-[#0F172A]'
                        : 'bg-[#F8FAFC] text-[#334155] border-[#E2E8F0]'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <input
                type="number"
                min={1}
                max={2880}
                placeholder="Or custom minutes (max 2880 = 48h)"
                value={customMinutes}
                onChange={(e) => setCustomMinutes(e.target.value)}
                className="mt-2 w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">Your phone number *</label>
              <input
                type="tel"
                required
                placeholder="e.g. +919111222333"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono"
              />
            </div>

            <label className="flex items-start gap-2.5 text-xs text-[#334155] cursor-pointer">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                className="mt-0.5 h-5 w-5 accent-[#059669]"
              />
              <span>
                I consent to sharing my live browser location with the lender while this item is lent.
                All location data is deleted when the return is confirmed.
              </span>
            </label>

            <div className="flex gap-2.5 pt-1">
              <LumenButton type="submit" fullWidth disabled={lockBusy}>
                {lockBusy && <Loader2 size={15} className="animate-spin" />}
                Lock item now
              </LumenButton>
            </div>
          </form>
        </div>
      )}

      {/* Extension modal */}
      {extTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4">
          <form
            onSubmit={handleExtSubmit}
            className="w-full max-w-md bg-white rounded-2xl p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-[#0F172A]">Need more time?</h3>
                <p className="text-xs text-[#64748B]">
                  {extTarget.itemName} · {3 - extTarget.extensionsCount} extension(s) left (max 72h total).
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExtTarget(null)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg hover:bg-[#F1F5F9]"
              >
                <X size={18} />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {EXT_CHIPS.map((c) => (
                <button
                  key={c.minutes}
                  type="button"
                  onClick={() => {
                    setExtMinutes(c.minutes);
                    setExtCustom('');
                  }}
                  className={`min-h-[48px] rounded-xl border text-xs font-semibold ${
                    !extCustom && extMinutes === c.minutes
                      ? 'bg-[#0F172A] text-white border-[#0F172A]'
                      : 'bg-[#F8FAFC] text-[#334155] border-[#E2E8F0]'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <input
              type="number"
              min={5}
              max={4320}
              placeholder="Or custom minutes"
              value={extCustom}
              onChange={(e) => setExtCustom(e.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
            />
            <input
              type="text"
              maxLength={240}
              placeholder="Optional reason for lender"
              value={extReason}
              onChange={(e) => setExtReason(e.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
            />
            <LumenButton type="submit" fullWidth disabled={extBusy}>
              {extBusy && <Loader2 size={15} className="animate-spin" />}
              Send extension request
            </LumenButton>
          </form>
        </div>
      )}
    </Layout>
  );
}
