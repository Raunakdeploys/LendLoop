import React, { useCallback, useEffect, useState } from 'react';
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
  Plus,
  RefreshCw,
  ShieldAlert,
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
  formatTimeAgo,
  isValidPhone,
  mapsCoordsHref,
  normalizePhoneInput,
  phoneToTelHref,
  phoneToWhatsAppHref,
} from '../lib/lendUtils.js';

const CATEGORIES = ['Charger', 'Power', 'Adapter', 'Cable', 'Peripheral', 'Audio', 'Camera', 'Accessory', 'Other'];
const CONDITIONS = [
  { value: 'OK', label: 'OK' },
  { value: 'MINOR_ISSUE', label: 'Minor issue' },
  { value: 'DAMAGED', label: 'Damaged' },
];

function LiveLocationPanel({ requestId, now }) {
  const [loc, setLoc] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const load = () => {
      apiFetch(`/api/lend/requests/${requestId}/location`, { auth: 'user' })
        .then((res) => {
          if (!active) return;
          setLoc(res);
          setError('');
        })
        .catch((err) => {
          if (active) setError(err.message || 'Location unavailable');
        });
    };
    load();
    const id = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [requestId]);

  if (error) {
    return (
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
        {error}
      </div>
    );
  }
  if (!loc) {
    return <p className="text-xs text-[#64748B]">Loading live location…</p>;
  }

  return (
    <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0F172A]">
          <Navigation size={14} className={loc.unavailable ? 'text-amber-600' : 'text-[#059669]'} />
          Live Location
        </span>
        {loc.latest && !loc.unavailable && (
          <span className="text-[11px] font-mono text-[#475569]">
            last seen {formatTimeAgo(loc.latest.recordedAt, now)}
          </span>
        )}
      </div>

      {loc.unavailable && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-900">
          Location unavailable since {formatHHMM(loc.unavailableSince)}
        </div>
      )}

      {loc.latest ? (
        <div className="space-y-1.5 text-xs text-[#334155]">
          <p className="font-mono tabular-nums">
            {loc.latest.lat.toFixed(5)}, {loc.latest.lng.toFixed(5)}
            {loc.latest.accuracy !== null ? ` (±${Math.round(loc.latest.accuracy)}m)` : ''}
          </p>
          {loc.distanceMeters !== null && (
            <p className="font-medium">
              Distance from pickup point: <span className="tabular-nums">{loc.distanceMeters} m</span>
            </p>
          )}
          {loc.nearPickup && (
            <div className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-xs font-semibold text-emerald-800">
              <CheckCircle2 size={13} />
              Borrower is near the pickup point
            </div>
          )}
          <div>
            <a
              href={mapsCoordsHref(loc.latest.lat, loc.latest.lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-3 rounded-lg bg-white border border-[#CBD5E1] text-xs font-semibold text-[#0F172A] hover:bg-[#F1F5F9]"
            >
              <ExternalLink size={14} />
              Open in Google Maps
            </a>
          </div>
        </div>
      ) : (
        <p className="text-xs text-[#64748B]">Waiting for receiver&apos;s first GPS ping…</p>
      )}
    </div>
  );
}

function ReturnUploadForm({ reqItem, onDone, onError }) {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [condition, setCondition] = useState('OK');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const onPickPhoto = async (e) => {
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

  const submit = async (e) => {
    e.preventDefault();
    if (!file) {
      onError('Please take or select a return photo first.');
      return;
    }
    setBusy(true);
    try {
      const form = new FormData();
      form.set('photo', file);
      form.set('condition', condition);
      if (note.trim()) form.set('note', note.trim());
      await apiFetch(`/api/lend/requests/${reqItem.id}/return-photo`, {
        method: 'POST',
        auth: 'user',
        body: form,
      });
      setFile(null);
      if (preview) URL.revokeObjectURL(preview);
      setPreview(null);
      setNote('');
      await onDone();
    } catch (err) {
      onError(err.message || 'Could not upload return photo.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3.5 space-y-3">
      <div className="text-xs font-semibold text-[#0F172A]">Return condition photo</div>
      <div className="flex flex-wrap gap-2">
        {CONDITIONS.map((c) => (
          <button
            key={c.value}
            type="button"
            onClick={() => setCondition(c.value)}
            className={`min-h-[48px] px-3.5 rounded-lg border text-xs font-semibold transition-colors ${
              condition === c.value
                ? 'bg-[#0F172A] text-white border-[#0F172A]'
                : 'bg-white text-[#334155] border-[#CBD5E1] hover:bg-[#F1F5F9]'
            }`}
          >
            {c.label}
          </button>
        ))}
      </div>
      <input
        type="text"
        maxLength={500}
        placeholder="Optional note (e.g. minor scuff, cable missing)"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        className="w-full min-h-[48px] px-3 rounded-lg border border-[#CBD5E1] bg-white text-sm"
      />
      <div className="flex flex-wrap items-center gap-3">
        <label className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-lg border border-[#059669] text-[#047857] bg-white text-xs font-semibold cursor-pointer hover:bg-[#ECFDF5]">
          <Camera size={16} />
          <span>{file ? 'Retake photo' : 'Take return photo'}</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={onPickPhoto}
          />
        </label>
        <button
          type="submit"
          disabled={busy || !file}
          className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-lg bg-[#059669] text-white text-xs font-semibold disabled:opacity-50"
        >
          {busy && <Loader2 size={14} className="animate-spin" />}
          <span>Upload return photo</span>
        </button>
      </div>
      {preview && (
        <img src={preview} alt="Return preview" className="w-full max-h-48 object-cover rounded-lg border border-[#CBD5E1]" />
      )}
    </form>
  );
}

export function LendLenderPage() {
  const { user, userChecked } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionMsg, setActionMsg] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [showAlerts, setShowAlerts] = useState(false);
  const [showListForm, setShowListForm] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  // List-an-item form state
  const [itemName, setItemName] = useState('');
  const [category, setCategory] = useState('Charger');
  const [pickupLocation, setPickupLocation] = useState('');
  const [pickupLat, setPickupLat] = useState('');
  const [pickupLng, setPickupLng] = useState('');
  const [phone, setPhone] = useState('');
  const [description, setDescription] = useState('');
  const [itemPhoto, setItemPhoto] = useState(null);
  const [itemPhotoPreview, setItemPhotoPreview] = useState(null);
  const [geoBusy, setGeoBusy] = useState(false);
  const [listBusy, setListBusy] = useState(false);

  const load = useCallback(async () => {
    if (!user) return;
    try {
      const res = await apiFetch('/api/lend/lender', { auth: 'user' });
      setData(res);
      setError('');
      if (res.contactPhone) {
        setPhone((prev) => prev || res.contactPhone);
      }
    } catch (err) {
      setError(err.message || 'Could not load lender dashboard.');
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!user) return undefined;
    load();
    const poll = setInterval(load, 5000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [user, load]);

  useEffect(() => () => {
    if (itemPhotoPreview) URL.revokeObjectURL(itemPhotoPreview);
  }, [itemPhotoPreview]);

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
        title="Peer Lending — Lender"
        subtitle="Sign in with your student ID and PIN to list items, confirm handovers, and track active loans."
      />
    );
  }

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported in this browser.');
      return;
    }
    setGeoBusy(true);
    setError('');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setPickupLat(pos.coords.latitude.toFixed(6));
        setPickupLng(pos.coords.longitude.toFixed(6));
        setGeoBusy(false);
        setActionMsg('Pickup GPS coordinates captured.');
      },
      (err) => {
        setGeoBusy(false);
        setError(err.message || 'Could not capture current location.');
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleItemPhotoPick = async (e) => {
    const raw = e.target.files?.[0];
    if (!raw) return;
    try {
      const comp = await compressImageFile(raw, 1024, 0.8);
      if (itemPhotoPreview) URL.revokeObjectURL(itemPhotoPreview);
      setItemPhoto(comp.file);
      setItemPhotoPreview(comp.previewUrl);
    } catch (err) {
      setError(err.message || 'Could not process image.');
    }
  };

  const handleCreateItem = async (e) => {
    e.preventDefault();
    setError('');
    setActionMsg('');
    if (!isValidPhone(phone)) {
      setError('Enter a valid phone number (8–15 digits, optional leading +).');
      return;
    }
    setListBusy(true);
    try {
      const form = new FormData();
      form.set('name', itemName.trim());
      form.set('category', category);
      form.set('pickupLocation', pickupLocation.trim());
      form.set('phone', normalizePhoneInput(phone));
      if (description.trim()) form.set('description', description.trim());
      if (pickupLat && pickupLng) {
        form.set('pickupLat', pickupLat);
        form.set('pickupLng', pickupLng);
      }
      if (itemPhoto) form.set('photo', itemPhoto);

      await apiFetch('/api/lend/items', {
        method: 'POST',
        auth: 'user',
        body: form,
      });
      setItemName('');
      setPickupLocation('');
      setPickupLat('');
      setPickupLng('');
      setDescription('');
      setItemPhoto(null);
      if (itemPhotoPreview) URL.revokeObjectURL(itemPhotoPreview);
      setItemPhotoPreview(null);
      setShowListForm(false);
      setActionMsg('Item listed and ready for instant peer borrowing.');
      await load();
    } catch (err) {
      setError(err.message || 'Could not list item.');
    } finally {
      setListBusy(false);
    }
  };

  const runAction = async (key, fn, okMsg = '') => {
    setBusyId(key);
    setError('');
    setActionMsg('');
    try {
      await fn();
      if (okMsg) setActionMsg(okMsg);
      await load();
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

  const unreadAlerts = (data?.alerts || []).filter((a) => !a.readAt);
  const urgentAlert = unreadAlerts[0] || null;
  const openRequests = data?.openRequests || [];
  const pastRequests = data?.pastRequests || [];
  const items = data?.items || [];

  return (
    <Layout wide>
      <div className="space-y-6 animate-rise-in">
        {/* Header + Bell */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0F172A] tracking-tight">
              Lender Desk
            </h1>
            <p className="text-sm text-[#64748B] mt-1">
              Manage your listed gear, confirm handovers, approve extensions, and verify returns.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setShowAlerts((v) => !v)}
              className="relative inline-flex items-center justify-center min-h-[48px] min-w-[48px] rounded-xl border border-[#E2E8F0] bg-white text-[#0F172A] hover:bg-[#F8FAFC]"
              aria-label="Alerts"
            >
              <Bell size={20} />
              {(data?.unreadCount || 0) > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[22px] h-[22px] px-1 rounded-full bg-red-600 text-white text-[11px] font-bold flex items-center justify-center">
                  {data.unreadCount}
                </span>
              )}
            </button>
            <LumenButton onClick={() => setShowListForm((v) => !v)}>
              <Plus size={16} />
              <span>{showListForm ? 'Close form' : 'List an item'}</span>
            </LumenButton>
          </div>
        </div>

        {/* Urgent top banner */}
        {urgentAlert && (
          <div className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 ${
            urgentAlert.type === 'OVERDUE' || urgentAlert.type === 'LOCATION_UNAVAILABLE'
              ? 'bg-red-50 border-red-200 text-red-900'
              : 'bg-amber-50 border-amber-200 text-amber-950'
          }`}>
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle size={18} className="shrink-0 mt-0.5" />
              <div className="text-sm font-medium break-words">{urgentAlert.message}</div>
            </div>
            <button
              type="button"
              disabled={busyId === 'alerts-read'}
              onClick={markAlertsRead}
              className="min-h-[44px] px-3 rounded-lg bg-white border border-current/20 text-xs font-semibold"
            >
              Mark read
            </button>
          </div>
        )}

        {/* Alert drawer */}
        {showAlerts && (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#0F172A]">Recent alerts</h2>
              <div className="flex items-center gap-2">
                {unreadAlerts.length > 0 && (
                  <button
                    type="button"
                    onClick={markAlertsRead}
                    className="min-h-[40px] px-3 rounded-lg text-xs font-semibold text-[#047857] hover:bg-[#ECFDF5]"
                  >
                    Mark all read
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowAlerts(false)}
                  className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center hover:bg-[#F1F5F9]"
                  aria-label="Close alerts"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
            {(data?.alerts || []).length === 0 ? (
              <p className="text-xs text-[#64748B]">No alerts yet.</p>
            ) : (
              <ul className="divide-y divide-[#F1F5F9] max-h-72 overflow-y-auto">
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

        {/* List an item form */}
        {showListForm && (
          <form onSubmit={handleCreateItem} className="bg-white border border-[#E2E8F0] rounded-xl p-5 sm:p-6 space-y-4">
            <h2 className="text-lg font-bold text-[#0F172A]">List an item for peer borrowing</h2>
            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Item name *</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="e.g. MacBook 65W Charger"
                  value={itemName}
                  onChange={(e) => setItemName(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Category *</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
                >
                  {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Pickup location *</label>
                <input
                  type="text"
                  required
                  minLength={2}
                  maxLength={120}
                  placeholder="e.g. Library 2nd Floor Desk"
                  value={pickupLocation}
                  onChange={(e) => setPickupLocation(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Your phone number *</label>
                <input
                  type="tel"
                  required
                  placeholder="e.g. +919876543210"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#0F172A] mb-1">Description (optional)</label>
              <textarea
                rows={2}
                maxLength={500}
                placeholder="Condition notes, included cables, pickup hours…"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={geoBusy}
                onClick={handleUseMyLocation}
                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A] hover:bg-[#F8FAFC]"
              >
                {geoBusy ? <Loader2 size={15} className="animate-spin" /> : <MapPin size={15} />}
                <span>{pickupLat && pickupLng ? `GPS saved (${Number(pickupLat).toFixed(4)}, ${Number(pickupLng).toFixed(4)})` : 'Use my current location'}</span>
              </button>

              <label className="inline-flex items-center justify-center gap-2 min-h-[48px] px-4 rounded-xl border border-[#059669] bg-white text-xs font-semibold text-[#047857] cursor-pointer hover:bg-[#ECFDF5]">
                <Camera size={15} />
                <span>{itemPhoto ? 'Change photo' : 'Add item photo'}</span>
                <input type="file" accept="image/*" capture="environment" className="hidden" onChange={handleItemPhotoPick} />
              </label>
            </div>

            {itemPhotoPreview && (
              <img src={itemPhotoPreview} alt="Item preview" className="w-40 h-32 object-cover rounded-lg border border-[#E2E8F0]" />
            )}

            <div className="flex items-center gap-3 pt-1">
              <LumenButton type="submit" disabled={listBusy}>
                {listBusy && <Loader2 size={15} className="animate-spin" />}
                <span>Publish item</span>
              </LumenButton>
              <button
                type="button"
                onClick={() => setShowListForm(false)}
                className="min-h-[48px] px-4 rounded-xl text-xs font-semibold text-[#64748B] hover:bg-[#F1F5F9]"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {loading && !data ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-10 text-center text-sm text-[#64748B]">
            Loading lender dashboard…
          </div>
        ) : (
          <>
            {/* Active Requests & Loans */}
            <section className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold text-[#0F172A]">Active requests &amp; loans ({openRequests.length})</h2>
                <button
                  type="button"
                  onClick={load}
                  className="inline-flex items-center gap-1.5 min-h-[40px] px-3 rounded-lg text-xs font-medium text-[#475569] hover:bg-white"
                >
                  <RefreshCw size={14} /> Refresh
                </button>
              </div>

              {openRequests.length === 0 ? (
                <div className="bg-white border border-dashed border-[#CBD5E1] rounded-xl p-8 text-center text-sm text-[#64748B]">
                  No active locks or loans right now.
                </div>
              ) : (
                <div className="grid gap-4">
                  {openRequests.map((r) => {
                    const isOverdue = (r.status === 'LENT' || r.status === 'RETURN_PENDING') && r.dueAt && now > r.dueAt;
                    const visionPickup = r.pickupAiVerdict?.vision || null;
                    const visionReturn = r.returnAiVerdict?.vision || null;
                    return (
                      <article
                        key={r.id}
                        className={`bg-white border rounded-xl p-5 space-y-4 ${
                          isOverdue ? 'border-red-300 ring-1 ring-red-200' : 'border-[#E2E8F0]'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-base font-bold text-[#0F172A]">{r.itemName}</h3>
                              <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${
                                isOverdue
                                  ? 'bg-red-100 text-red-800'
                                  : r.status === 'LENT'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : r.status === 'PICKUP_SUBMITTED'
                                      ? 'bg-sky-100 text-sky-800'
                                      : r.status === 'RETURN_PENDING'
                                        ? 'bg-indigo-100 text-indigo-800'
                                        : 'bg-amber-100 text-amber-800'
                              }`}>
                                {isOverdue ? 'OVERDUE' : r.status.replace('_', ' ')}
                              </span>
                              {r.flag && (
                                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-red-50 text-red-700 border border-red-200">
                                  {r.flag}
                                </span>
                              )}
                            </div>
                            <p className="text-sm text-[#475569] mt-1">
                              Receiver: <span className="font-semibold text-[#0F172A]">{r.receiverName}</span> · Duration: {formatDurationLabel(r.durationMinutes)}
                            </p>
                          </div>

                          <div className="flex flex-wrap gap-2">
                            <a
                              href={phoneToTelHref(r.receiverPhone)}
                              className="inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A]"
                            >
                              <Phone size={14} /> Call
                            </a>
                            <a
                              href={phoneToWhatsAppHref(r.receiverPhone, `Hi ${r.receiverName}, regarding ${r.itemName} on LENDLOOP.`)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center justify-center gap-1.5 min-h-[48px] px-3.5 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800"
                            >
                              <MessageCircle size={14} /> WhatsApp
                            </a>
                          </div>
                        </div>

                        {/* LOCKED */}
                        {r.status === 'LOCKED' && (
                          <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
                            <div className="text-sm text-amber-950">
                              <div className="font-semibold">New lock — waiting for pickup photo</div>
                              <div className="text-xs mt-0.5">
                                Pickup countdown:{' '}
                                <span className="font-mono font-bold tabular-nums">
                                  {formatCountdownMMSS(r.pickupDeadline, now)}
                                </span>{' '}
                                (auto-releases at {formatHHMM(r.pickupDeadline)})
                              </div>
                            </div>
                            <button
                              type="button"
                              disabled={busyId === `cancel-${r.id}`}
                              onClick={() =>
                                runAction(
                                  `cancel-${r.id}`,
                                  () => apiFetch(`/api/lend/requests/${r.id}/cancel`, { method: 'POST', auth: 'user' }),
                                  'Request cancelled and item released.'
                                )
                              }
                              className="min-h-[48px] px-4 rounded-xl border border-amber-300 bg-white text-xs font-semibold text-amber-900"
                            >
                              Cancel lock
                            </button>
                          </div>
                        )}

                        {/* PICKUP_SUBMITTED */}
                        {r.status === 'PICKUP_SUBMITTED' && (
                          <div className="rounded-xl border border-sky-200 bg-sky-50 p-4 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-sm font-bold text-sky-950">
                                Pickup photo submitted ({r.pickupCondition})
                              </span>
                              <span className="text-xs text-sky-800 font-mono">{formatHHMM(r.pickupSubmittedAt)}</span>
                            </div>
                            <LendPhoto url={r.pickupPhotoUrl} alt="Pickup condition" className="w-full max-w-md max-h-60 object-cover rounded-lg border border-sky-200" />
                            {visionPickup && (
                              <div className={`rounded-lg border px-3 py-2 text-xs ${
                                visionPickup.damaged || visionPickup.item_matches === false
                                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                                  : 'bg-white border-sky-200 text-[#334155]'
                              }`}>
                                <strong>AI advisory check:</strong> {visionPickup.observation}
                                {visionPickup.item_matches === false && ' · Possible item mismatch'}
                                {visionPickup.damaged && ` · Damage flagged (${Math.round((visionPickup.confidence || 0) * 100)}%)`}
                              </div>
                            )}
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                disabled={busyId === `handover-${r.id}`}
                                onClick={() =>
                                  runAction(
                                    `handover-${r.id}`,
                                    () => apiFetch(`/api/lend/requests/${r.id}/confirm-handover`, { method: 'POST', auth: 'user' }),
                                    'Handover confirmed — timer started.'
                                  )
                                }
                                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl bg-[#059669] text-white text-sm font-semibold disabled:opacity-50"
                              >
                                {busyId === `handover-${r.id}` && <Loader2 size={15} className="animate-spin" />}
                                Confirm I handed it over
                              </button>
                              <button
                                type="button"
                                disabled={busyId === `cancel-${r.id}`}
                                onClick={() =>
                                  runAction(
                                    `cancel-${r.id}`,
                                    () => apiFetch(`/api/lend/requests/${r.id}/cancel`, { method: 'POST', auth: 'user' }),
                                    'Cancelled and item released.'
                                  )
                                }
                                className="min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#334155]"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Pending Extension Request Card */}
                        {r.pendingExtension && (
                          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 flex flex-wrap items-center justify-between gap-3">
                            <div>
                              <div className="text-sm font-bold text-amber-950">
                                Extension request: +{formatDurationLabel(r.pendingExtension.minutes)}
                              </div>
                              {r.pendingExtension.reason && (
                                <p className="text-xs text-amber-900 mt-0.5">&ldquo;{r.pendingExtension.reason}&rdquo;</p>
                              )}
                            </div>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                disabled={busyId === `ext-${r.pendingExtension.id}`}
                                onClick={() =>
                                  runAction(
                                    `ext-${r.pendingExtension.id}`,
                                    () => apiFetch(`/api/lend/extensions/${r.pendingExtension.id}/approve`, { method: 'POST', auth: 'user' }),
                                    'Extension approved.'
                                  )
                                }
                                className="min-h-[48px] px-4 rounded-xl bg-[#059669] text-white text-xs font-semibold"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={busyId === `ext-${r.pendingExtension.id}`}
                                onClick={() =>
                                  runAction(
                                    `ext-${r.pendingExtension.id}`,
                                    () => apiFetch(`/api/lend/extensions/${r.pendingExtension.id}/decline`, { method: 'POST', auth: 'user' }),
                                    'Extension declined.'
                                  )
                                }
                                className="min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#0F172A]"
                              >
                                Decline
                              </button>
                            </div>
                          </div>
                        )}

                        {/* LENT / RETURN_PENDING */}
                        {(r.status === 'LENT' || r.status === 'RETURN_PENDING') && (
                          <div className="space-y-3">
                            <div className={`rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-sm font-semibold ${
                              isOverdue
                                ? 'bg-red-50 border-red-200 text-red-900'
                                : 'bg-emerald-50 border-emerald-200 text-emerald-950'
                            }`}>
                              <span className="inline-flex items-center gap-2">
                                <Clock size={16} />
                                Lent for {formatElapsed(r.lentStartedAt, now)}
                              </span>
                              <span className="font-mono tabular-nums">
                                {formatRemaining(r.dueAt, now)} (due {formatHHMM(r.dueAt)})
                              </span>
                            </div>

                            {isOverdue && (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-red-300 bg-red-50 px-3.5 py-2.5 text-xs text-red-900">
                                <span className="font-semibold">Not returned yet</span>
                                <button
                                  type="button"
                                  disabled={busyId === `rep-${r.id}` || r.flag === 'NOT_RETURNED_REPORTED'}
                                  onClick={() =>
                                    runAction(
                                      `rep-${r.id}`,
                                      () => apiFetch(`/api/lend/requests/${r.id}/report-not-returned`, { method: 'POST', auth: 'user' }),
                                      'Reported to admin review.'
                                    )
                                  }
                                  className="inline-flex items-center gap-1.5 min-h-[44px] px-3 rounded-lg bg-red-600 text-white font-semibold disabled:opacity-50"
                                >
                                  <ShieldAlert size={14} />
                                  {r.flag === 'NOT_RETURNED_REPORTED' ? 'Reported' : 'Report not returned'}
                                </button>
                              </div>
                            )}

                            <LiveLocationPanel requestId={r.id} now={now} />

                            {/* Return verification */}
                            <div className="space-y-2.5 pt-1">
                              <div className="flex flex-wrap gap-2 text-xs">
                                <span className={`px-2.5 py-1 rounded-full font-semibold border ${
                                  r.receiverReturnTickedAt
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-slate-50 text-slate-600 border-slate-200'
                                }`}>
                                  {r.receiverReturnTickedAt ? '✓ Receiver ticked returned' : '○ Waiting for receiver tick'}
                                </span>
                                <span className={`px-2.5 py-1 rounded-full font-semibold border ${
                                  r.hasReturnPhoto
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-slate-50 text-slate-600 border-slate-200'
                                }`}>
                                  {r.hasReturnPhoto ? `✓ Return photo (${r.returnCondition})` : '○ Return photo needed'}
                                </span>
                              </div>

                              {r.hasReturnPhoto ? (
                                <div className="space-y-2">
                                  <LendPhoto url={r.returnPhotoUrl} alt="Return condition" className="w-full max-w-md max-h-56 object-cover rounded-lg border border-[#E2E8F0]" />
                                  {visionReturn && (
                                    <p className="text-xs text-[#475569]">
                                      <strong>AI check:</strong> {visionReturn.observation}
                                    </p>
                                  )}
                                </div>
                              ) : (
                                <ReturnUploadForm reqItem={r} onDone={load} onError={setError} />
                              )}

                              <button
                                type="button"
                                disabled={busyId === `cr-${r.id}` || !r.receiverReturnTickedAt || !r.hasReturnPhoto}
                                onClick={() =>
                                  runAction(
                                    `cr-${r.id}`,
                                    () => apiFetch(`/api/lend/requests/${r.id}/confirm-return`, { method: 'POST', auth: 'user' }),
                                    'Return confirmed. Location data deleted.'
                                  )
                                }
                                className="inline-flex items-center justify-center gap-2 min-h-[48px] px-5 rounded-xl bg-[#0F172A] text-white text-sm font-semibold disabled:opacity-40"
                              >
                                {busyId === `cr-${r.id}` && <Loader2 size={15} className="animate-spin" />}
                                Confirm I received it back
                              </button>
                            </div>
                          </div>
                        )}

                        <LendTimeline requestId={r.id} request={r} now={now} compact />
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            {/* My Listed Items */}
            <section className="space-y-4">
              <h2 className="text-lg font-bold text-[#0F172A]">My listed items ({items.length})</h2>
              {items.length === 0 ? (
                <div className="bg-white border border-dashed border-[#CBD5E1] rounded-xl p-8 text-center text-sm text-[#64748B]">
                  You haven&apos;t listed any items yet. Click &ldquo;List an item&rdquo; above to start.
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {items.map((item) => (
                    <article key={item.id} className="bg-white border border-[#E2E8F0] rounded-xl p-4 flex flex-col justify-between gap-3">
                      <div className="space-y-2">
                        {item.photoUrl && (
                          <img
                            src={item.photoUrl}
                            alt={item.name}
                            className="w-full h-36 object-cover rounded-lg border border-[#E2E8F0]"
                          />
                        )}
                        <div className="flex items-start justify-between gap-2">
                          <h3 className="font-bold text-sm text-[#0F172A]">{item.name}</h3>
                          <span className={`px-2 py-0.5 rounded-full text-[11px] font-semibold shrink-0 ${
                            item.isWithdrawn
                              ? 'bg-slate-100 text-slate-700'
                              : item.status === 'AVAILABLE'
                                ? 'bg-emerald-100 text-emerald-800'
                                : item.status === 'BORROWED'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-red-100 text-red-800'
                          }`}>
                            {item.isWithdrawn ? 'Withdrawn' : item.status}
                          </span>
                        </div>
                        <p className="text-xs text-[#64748B]">{item.category} · {item.pickupLocation}</p>
                        {item.description && (
                          <p className="text-xs text-[#475569]">{item.description}</p>
                        )}
                        {item.status === 'MAINTENANCE' && !item.isWithdrawn && item.maintenanceReason && (
                          <p className="text-xs text-red-700 font-medium">{item.maintenanceReason}</p>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-2 pt-2 border-t border-[#F1F5F9]">
                        {item.status === 'AVAILABLE' && (
                          <>
                            <span className="inline-flex items-center min-h-[44px] px-3 rounded-lg bg-emerald-50 text-emerald-800 text-xs font-semibold">
                              Keep available
                            </span>
                            <button
                              type="button"
                              disabled={busyId === `wd-${item.id}` || item.hasOpenLoan}
                              onClick={() =>
                                runAction(
                                  `wd-${item.id}`,
                                  () => apiFetch(`/api/lend/items/${item.id}/withdraw`, { method: 'POST', auth: 'user' }),
                                  'Item withdrawn from browse.'
                                )
                              }
                              className="min-h-[44px] px-3 rounded-lg border border-[#CBD5E1] bg-white text-xs font-semibold text-[#334155] disabled:opacity-40"
                            >
                              Withdraw
                            </button>
                          </>
                        )}
                        {item.isWithdrawn && (
                          <button
                            type="button"
                            disabled={busyId === `rl-${item.id}`}
                            onClick={() =>
                              runAction(
                                `rl-${item.id}`,
                                () => apiFetch(`/api/lend/items/${item.id}/relist`, { method: 'POST', auth: 'user' }),
                                'Item re-listed and available again.'
                              )
                            }
                            className="min-h-[44px] px-4 rounded-lg bg-[#059669] text-white text-xs font-semibold"
                          >
                            Re-list item
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>

            {/* Past requests */}
            {pastRequests.length > 0 && (
              <section className="space-y-3">
                <h2 className="text-lg font-bold text-[#0F172A]">Past requests</h2>
                <div className="bg-white border border-[#E2E8F0] rounded-xl divide-y divide-[#F1F5F9]">
                  {pastRequests.map((r) => (
                    <div key={r.id} className="p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="font-semibold text-[#0F172A]">{r.itemName}</span>
                        <span className="text-[#64748B]"> · {r.receiverName}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 font-semibold">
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
          </>
        )}
      </div>
    </Layout>
  );
}
