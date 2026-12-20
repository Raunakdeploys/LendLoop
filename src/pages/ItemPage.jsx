import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  Loader2,
  Mail,
  Phone,
  QrCode,
  ShieldAlert,
} from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { VoiceNoteButton } from '../components/VoiceNoteButton.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { compressImageFile } from '../lib/image.js';
import {
  estimateBorrowFee,
  formatDateTime,
  formatPriceLabel,
  formatTime,
  statusLabel,
  tonightEpoch,
} from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

function AnimatedScore({ target }) {
  const [display, setDisplay] = useState(0);

  useEffect(() => {
    if (typeof target !== 'number') return;
    let start = null;
    let raf;
    const duration = 650;
    const step = (ts) => {
      if (!start) start = ts;
      const pct = Math.min(1, (ts - start) / duration);
      const eased = 1 - Math.pow(1 - pct, 3);
      setDisplay(Math.round(eased * target));
      if (pct < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  if (typeof target !== 'number') {
    return <span className="font-mono">New</span>;
  }
  return <span className="font-mono tabular-nums">{display}</span>;
}

function IdentifyForm({ onSuccess }) {
  const { identify } = useAuth();
  const [studentId, setStudentId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^\d{4}$/.test(pin)) {
      setError('Enter a 4-digit numeric PIN.');
      return;
    }
    setBusy(true);
    try {
      const payload = { studentId: studentId.trim(), pin };
      if (needsName || name.trim()) payload.name = name.trim();
      const res = await identify(payload);
      onSuccess?.(res);
    } catch (err) {
      if (err.code === 'NAME_REQUIRED') {
        setNeedsName(true);
        setError('First time borrowing — add your name to register.');
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <h3 className="text-base font-semibold text-[#111827]">Identify yourself</h3>
        <p className="text-xs text-[#64748B] mt-0.5">
          First use registers your student ID and 4-digit PIN. Returning users just enter ID and PIN.
        </p>
      </div>
      <div>
        <label className="block text-xs font-medium text-[#111827] mb-1">Student ID</label>
        <input
          type="text"
          required
          autoCapitalize="characters"
          placeholder="e.g. TIU24018"
          value={studentId}
          onChange={(e) => setStudentId(e.target.value)}
          className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#111827]"
        />
      </div>
      {needsName && (
        <div>
          <label className="block text-xs font-medium text-[#111827] mb-1">Your full name</label>
          <input
            type="text"
            required
            placeholder="e.g. Priya Sharma"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm focus:outline-none focus:ring-2 focus:ring-[#111827]"
          />
        </div>
      )}
      <div>
        <label className="block text-xs font-medium text-[#111827] mb-1">4-digit PIN</label>
        <input
          type="password"
          required
          inputMode="numeric"
          pattern="\d{4}"
          maxLength={4}
          placeholder="••••"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-base font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-[#111827]"
        />
      </div>
      {!needsName && (
        <button
          type="button"
          onClick={() => setNeedsName(true)}
          className="text-xs font-medium text-[#64748B] underline underline-offset-4 hover:text-[#111827] cursor-pointer"
        >
          First time? Add your name now
        </button>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
          {error}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full min-h-[48px] rounded-xl bg-[#111827] text-[#B8F36B] font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#1F2937] disabled:opacity-60 transition-colors cursor-pointer"
      >
        {busy && <Loader2 size={16} className="animate-spin" />}
        <span>{needsName ? 'Create profile & continue' : 'Continue'}</span>
      </button>
    </form>
  );
}

export function ItemPage() {
  const { id } = useParams();
  const { user, adminStatus, setLoopScore, refreshMe } = useAuth();
  const [item, setItem] = useState(null);
  const [requirePhotos, setRequirePhotos] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // Borrow state
  const [durationChoice, setDurationChoice] = useState('3h');
  const [customDue, setCustomDue] = useState('');
  const [photo, setPhoto] = useState(null); // { file, previewUrl, sizeBytes }
  const [compressing, setCompressing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [actionError, setActionError] = useState('');
  const [conflictInfo, setConflictInfo] = useState(null);
  const [borrowDone, setBorrowDone] = useState(null);

  // Return state
  const [condition, setCondition] = useState('OK');
  const [note, setNote] = useState('');
  const [voiceHint, setVoiceHint] = useState(null);
  const [returnDone, setReturnDone] = useState(null);
  const [showQr, setShowQr] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);

  const fileInputRef = useRef(null);

  const loadItem = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const data = await apiFetch(`/api/items/${encodeURIComponent(id)}`, {
        auth: adminStatus.authenticated ? 'any' : 'user',
      });
      setItem(data.item);
      setRequirePhotos(Boolean(data.requirePhotos));
    } catch (err) {
      setLoadError(err.message);
      setItem(null);
    } finally {
      setLoading(false);
    }
  }, [id, adminStatus.authenticated]);

  useEffect(() => {
    loadItem();
    setPhoto(null);
    setActionError('');
    setConflictInfo(null);
    setBorrowDone(null);
    setReturnDone(null);
    setVoiceHint(null);

    const unsubscribe = subscribeLiveEvents({
      onEvent: (type, payload = {}) => {
        if (type === 'wall:refresh' || type === 'overdue') {
          if (!payload.itemId || payload.itemId === String(id).toUpperCase()) {
            loadItem();
          }
        }
      },
    });
    return () => {
      unsubscribe();
    };
  }, [loadItem, id]);

  useEffect(() => {
    return () => {
      if (photo?.previewUrl) URL.revokeObjectURL(photo.previewUrl);
    };
  }, [photo]);

  const handlePhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setActionError('');
    setCompressing(true);
    try {
      const compressed = await compressImageFile(file, 1024, 0.8);
      if (photo?.previewUrl) URL.revokeObjectURL(photo.previewUrl);
      setPhoto(compressed);
    } catch (err) {
      setActionError(err.message);
    } finally {
      setCompressing(false);
      e.target.value = '';
    }
  };

  const computeDueEpoch = () => {
    if (durationChoice === '30s') return Date.now() + 30 * 1000;
    if (durationChoice === '1h') return Date.now() + 60 * 60 * 1000;
    if (durationChoice === '3h') return Date.now() + 3 * 60 * 60 * 1000;
    if (durationChoice === 'tonight') return tonightEpoch();
    if (customDue) return new Date(customDue).getTime();
    return Date.now() + 3 * 60 * 60 * 1000;
  };

  const handleBorrow = async (e) => {
    e.preventDefault();
    setActionError('');
    setConflictInfo(null);

    if (requirePhotos && !photo?.file) {
      setActionError('Take a quick photo of the item before borrowing.');
      return;
    }

    const due = computeDueEpoch();
    if (!due || Number.isNaN(due) || due <= Date.now() + 15 * 1000) {
      setActionError('Pick a return time at least 15 seconds in the future.');
      return;
    }

    setSubmitting(true);
    try {
      const form = new FormData();
      form.set('itemId', item.id);
      form.set('expectedReturnAt', String(Math.floor(due)));
      if (photo?.file) form.set('photo', photo.file, 'out.jpg');

      const data = await apiFetch('/api/borrow', {
        method: 'POST',
        auth: 'user',
        body: form,
      });

      setBorrowDone(data.record);
      setPhoto(null);
      await loadItem();
      refreshMe();
    } catch (err) {
      if (err.status === 409 && err.data?.conflict) {
        setConflictInfo(err.data.conflict);
        setActionError(err.message);
        loadItem();
      } else {
        setActionError(err.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleReturn = async (e) => {
    e.preventDefault();
    setActionError('');

    if (requirePhotos && !photo?.file) {
      setActionError('Take a return photo to prove item condition.');
      return;
    }

    setSubmitting(true);
    try {
      const form = new FormData();
      form.set('recordId', item.activeLoan.recordId);
      form.set('condition', condition);
      if (note.trim()) form.set('note', note.trim());
      if (photo?.file) form.set('photo', photo.file, 'in.jpg');

      const data = await apiFetch('/api/return', {
        method: 'POST',
        auth: item.activeLoan.isMine ? 'user' : 'admin',
        body: form,
      });

      setReturnDone(data);
      if (data.loopScore) setLoopScore(data.loopScore);
      setPhoto(null);
      setNote('');
      await loadItem();
      refreshMe();
    } catch (err) {
      setActionError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Layout>
      <div className="max-w-2xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#64748B] hover:text-[#111827] mb-5"
        >
          <ArrowLeft size={16} />
          <span>All items</span>
        </Link>

        {loading && !item ? (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-8 animate-pulse space-y-4">
            <div className="h-4 w-24 bg-[#EAECE4] rounded" />
            <div className="h-8 w-2/3 bg-[#EAECE4] rounded" />
            <div className="h-24 w-full bg-[#F1F5F9] rounded-xl" />
          </div>
        ) : loadError ? (
          <div className="bg-white border border-[#E5E7EB] rounded-2xl p-8 text-center">
            <p className="text-lg font-semibold text-[#111827]">Item not found</p>
            <p className="text-sm text-[#64748B] mt-1 mb-5">{loadError}</p>
            <Link
              to="/"
              className="inline-flex items-center justify-center min-h-[48px] px-6 rounded-xl bg-[#111827] text-[#B8F36B] text-sm font-semibold"
            >
              Enter another code
            </Link>
          </div>
        ) : item ? (
          <div className="space-y-5 animate-rise-in">
            {/* Item header card */}
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#64748B] mb-1.5">
                    <span className="font-mono font-semibold text-[#111827] tabular-nums">{item.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.location}</span>
                    <span aria-hidden="true">·</span>
                    <span className={`font-semibold ${item.pricingMode === 'PAID' ? 'text-[#111827]' : 'text-emerald-800'}`}>
                      {formatPriceLabel(item)}
                    </span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#111827]">
                    {item.name}
                  </h1>
                  {item.ownerFirstName && (
                    <p className="text-xs text-[#64748B] mt-1">
                      Listed by <strong className="text-[#111827]">{item.ownerFirstName}</strong>
                      {item.isOwner ? ' (your device)' : ''}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <span
                    className={`text-sm font-semibold whitespace-nowrap pt-1 ${
                      item.activeLoan?.isOverdue
                        ? 'text-red-700'
                        : item.status === 'AVAILABLE'
                        ? 'text-emerald-800'
                        : item.status === 'MAINTENANCE'
                        ? 'text-amber-800'
                        : 'text-[#111827]'
                    }`}
                  >
                    {statusLabel(item.status, item.activeLoan?.isOverdue)}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowQr((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#475569] hover:text-[#111827] underline underline-offset-4 cursor-pointer"
                  >
                    <QrCode size={14} />
                    <span>{showQr ? 'Hide QR' : 'Show QR'}</span>
                  </button>
                </div>
              </div>

              {item.ownerContact && (
                <div className="pt-3 border-t border-[#F1F5F9] flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[#475569]">
                  {item.ownerContact.email && (
                    <a href={`mailto:${item.ownerContact.email}`} className="inline-flex items-center gap-1.5 hover:text-[#111827]">
                      <Mail size={13} />
                      <span>{item.ownerContact.email}</span>
                    </a>
                  )}
                  {item.ownerContact.phone && (
                    <a href={`tel:${item.ownerContact.phone}`} className="inline-flex items-center gap-1.5 font-mono hover:text-[#111827]">
                      <Phone size={13} />
                      <span>{item.ownerContact.phone}</span>
                    </a>
                  )}
                </div>
              )}

              {!item.ownerContact && item.hasOwnerContact && (
                <p className="pt-3 border-t border-[#F1F5F9] text-xs text-[#64748B]">
                  Sign in below to view owner email and contact number for pickup.
                </p>
              )}

              {showQr && (
                <div className="pt-4 border-t border-[#F1F5F9] flex flex-col sm:flex-row items-center gap-4">
                  <div className="p-2 rounded-xl border border-[#E5E7EB] bg-white shrink-0">
                    <img
                      src={item.qrDataUrl || item.qrImageUrl}
                      alt={`QR code for ${item.name}`}
                      className="w-32 h-32 object-contain"
                    />
                  </div>
                  <div className="text-center sm:text-left space-y-2">
                    <p className="text-xs text-[#64748B]">
                      Backend-generated QR for <strong className="font-mono text-[#111827]">{item.id}</strong>. Stick it on the device so anyone can scan to borrow or return.
                    </p>
                    <a
                      href={`/api/items/${item.id}/qr?download=1`}
                      className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 rounded-lg bg-[#111827] text-[#B8F36B] text-xs font-semibold"
                    >
                      <Download size={14} />
                      <span>Download QR</span>
                    </a>
                  </div>
                </div>
              )}
            </div>

            {/* Post-return confirmation with animated Loop Score */}
            {returnDone && (
              <div className="bg-[#111827] text-[#F8F9F5] rounded-2xl p-6 sm:p-7 space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 text-[#B8F36B] text-sm font-semibold mb-1">
                      <CheckCircle2 size={18} />
                      <span>Return recorded</span>
                    </div>
                    <h2 className="text-2xl font-bold">
                      {returnDone.itemStatus === 'MAINTENANCE'
                        ? 'Held for desk review'
                        : 'Item is available again'}
                    </h2>
                    <p className="text-sm text-[#CBD5E1] mt-1">
                      {returnDone.record.wasLate
                        ? 'Returned past the deadline.'
                        : 'Returned on time.'}{' '}
                      Condition: {returnDone.record.returnCondition}.
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs text-[#94A3B8]">Loop Score</p>
                    <p className="text-4xl font-bold text-[#B8F36B] leading-none mt-1">
                      <AnimatedScore target={returnDone.loopScore?.score} />
                    </p>
                  </div>
                </div>

                {returnDone.record.id && (returnDone.record.outPhotoHash || returnDone.record.inPhotoHash) && (
                  <EvidenceCompare
                    recordId={returnDone.record.id}
                    hasOutPhoto={Boolean(returnDone.record.outPhotoHash)}
                    hasInPhoto={Boolean(returnDone.record.inPhotoHash)}
                    auth={adminStatus.authenticated ? 'any' : 'user'}
                    compact
                    dark
                  />
                )}

                {returnDone.record.aiVerdict?.vision && (
                  <div className="rounded-xl bg-white/5 border border-white/10 p-4 text-sm">
                    <p className="text-xs text-[#94A3B8] mb-1">Vision photo check</p>
                    <p className="text-[#F8F9F5]">
                      {returnDone.record.aiVerdict.vision.observation}
                    </p>
                    <p className="text-xs text-[#94A3B8] mt-1 font-mono tabular-nums">
                      Confidence: {Math.round(returnDone.record.aiVerdict.vision.confidence * 100)}%
                      {!returnDone.record.aiVerdict.vision.item_matches ? ' · Photo may not match item' : ''}
                    </p>
                  </div>
                )}

                {returnDone.record.aiStatus === 'FAILED' && (
                  <p className="text-xs text-[#94A3B8]">
                    Automated photo check was unavailable; return was saved and logged normally.
                  </p>
                )}

                {returnDone.record.receiptHash && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-white/5 border border-white/10 px-3 py-2">
                    <p
                      title={returnDone.record.cfRay ? `${returnDone.record.receiptHash} (cf-ray: ${returnDone.record.cfRay})` : returnDone.record.receiptHash}
                      className="text-[11px] font-mono text-[#CBD5E1] truncate"
                    >
                      SHA-256: {returnDone.record.receiptHash.slice(0, 14)}…{returnDone.record.receiptHash.slice(-8)}
                      {returnDone.record.edgeColo ? ` · Edge ${returnDone.record.edgeColo}` : ''}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(returnDone.record.receiptHash).then(() => {
                          setCopiedReceipt(true);
                          setTimeout(() => setCopiedReceipt(false), 1800);
                        }).catch(() => {});
                      }}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B8F36B] hover:opacity-80 shrink-0 cursor-pointer"
                    >
                      {copiedReceipt ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedReceipt ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-3 pt-1">
                  <Link
                    to="/me"
                    className="min-h-[44px] px-5 rounded-xl bg-[#B8F36B] text-[#111827] text-sm font-semibold inline-flex items-center justify-center"
                  >
                    View my loans
                  </Link>
                  <Link
                    to="/"
                    className="min-h-[44px] px-5 rounded-xl bg-white/10 text-white text-sm font-semibold inline-flex items-center justify-center"
                  >
                    Back to table
                  </Link>
                </div>
              </div>
            )}

            {/* Post-borrow confirmation */}
            {borrowDone && (
              <div className="bg-[#111827] text-[#F8F9F5] rounded-2xl p-6 space-y-3">
                <div className="flex items-center gap-2 text-[#B8F36B] text-sm font-semibold">
                  <CheckCircle2 size={18} />
                  <span>Checked out to you</span>
                </div>
                <p className="text-sm text-[#CBD5E1]">
                  Return {borrowDone.itemName} by{' '}
                  <span className="font-mono text-white font-semibold tabular-nums">
                    {formatDateTime(borrowDone.expectedReturnAt)}
                  </span>
                  {borrowDone.estimatedFee > 0 ? ` · Estimated charge: ₹${borrowDone.estimatedFee} (pay owner directly)` : ''}
                  . Scan this same sticker again when you bring it back.
                </p>
                <div className="pt-1 flex gap-3">
                  <Link
                    to="/me"
                    className="min-h-[44px] px-5 rounded-xl bg-[#B8F36B] text-[#111827] text-sm font-semibold inline-flex items-center justify-center"
                  >
                    My active loans
                  </Link>
                  <Link
                    to="/wall"
                    className="min-h-[44px] px-5 rounded-xl bg-white/10 text-white text-sm font-semibold inline-flex items-center justify-center"
                  >
                    See live wall
                  </Link>
                </div>
              </div>
            )}

            {/* Conflict banner on 409 */}
            {conflictInfo && (
              <div className="bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-start gap-3">
                <AlertTriangle size={20} className="text-amber-700 shrink-0 mt-0.5" />
                <div className="text-sm text-amber-950">
                  <p className="font-semibold">Atomic lock prevented double-borrow</p>
                  <p className="mt-0.5 text-amber-900">
                    {conflictInfo.borrowerFirstName
                      ? `Just claimed by ${conflictInfo.borrowerFirstName}, due ${formatTime(conflictInfo.expectedReturnAt)}.`
                      : conflictInfo.maintenanceReason || 'It is no longer available.'}
                  </p>
                </div>
              </div>
            )}

            {/* Main action card based on status */}
            {item.status === 'AVAILABLE' && !returnDone && (
              <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
                {!user ? (
                  <IdentifyForm onSuccess={() => loadItem()} />
                ) : (
                  <form onSubmit={handleBorrow} className="space-y-5">
                    <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-[#F1F5F9]">
                      <span>Borrowing as <strong className="text-[#111827]">{user.name}</strong></span>
                      <span className="font-mono">{user.studentId}</span>
                    </div>

                    <div>
                      <p className="text-sm font-semibold text-[#111827] mb-2.5">When will you return it?</p>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {[
                          { id: '30s', label: '30s demo' },
                          { id: '1h', label: '1 hour' },
                          { id: '3h', label: '3 hours' },
                          { id: 'tonight', label: 'Tonight' },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setDurationChoice(opt.id)}
                            className={`min-h-[48px] px-3 rounded-xl text-sm font-semibold border transition-colors cursor-pointer ${
                              durationChoice === opt.id
                                ? 'bg-[#111827] text-[#B8F36B] border-[#111827]'
                                : 'bg-[#F8F9F5] text-[#111827] border-[#CBD5E1] hover:border-[#111827]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      {durationChoice === '30s' && (
                        <p className="mt-1.5 text-xs text-[#64748B]">
                          Triggers the live overdue alarm on /wall automatically in 30 seconds.
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => setDurationChoice('custom')}
                        className={`mt-2 text-xs font-medium underline underline-offset-4 cursor-pointer ${
                          durationChoice === 'custom' ? 'text-[#111827]' : 'text-[#64748B]'
                        }`}
                      >
                        Pick a custom time (up to 48h)
                      </button>
                      {durationChoice === 'custom' && (
                        <input
                          type="datetime-local"
                          value={customDue}
                          onChange={(e) => setCustomDue(e.target.value)}
                          className="mt-2 w-full min-h-[48px] px-3 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm font-mono"
                        />
                      )}
                      {item.pricingMode === 'PAID' && (
                        <div className="mt-3 rounded-xl bg-[#F8F9F5] border border-[#E5E7EB] p-3 text-xs text-[#475569] flex items-center justify-between gap-2">
                          <span>
                            Rate: <strong className="text-[#111827]">{formatPriceLabel(item)}</strong> · Pay owner directly (cash/UPI).
                          </span>
                          <span className="font-mono font-bold text-[#111827] shrink-0">
                            Est. ₹{estimateBorrowFee(item, Math.max(60 * 1000, computeDueEpoch() - Date.now()))}
                          </span>
                        </div>
                      )}
                    </div>

                    <div>
                      <p className="text-sm font-semibold text-[#111827] mb-2">
                        Condition photo {requirePhotos ? '(required)' : '(optional)'}
                      </p>
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        capture="environment"
                        onChange={handlePhotoSelect}
                        className="sr-only"
                      />
                      {photo ? (
                        <div className="space-y-2">
                          <img
                            src={photo.previewUrl}
                            alt="Borrow photo preview"
                            className="w-full max-h-64 object-cover rounded-xl border border-[#E5E7EB]"
                          />
                          <div className="flex items-center justify-between text-xs text-[#64748B]">
                            <span className="font-mono tabular-nums">
                              Compressed: {Math.round(photo.sizeBytes / 1024)} KB
                            </span>
                            <button
                              type="button"
                              onClick={() => fileInputRef.current?.click()}
                              className="text-[#111827] font-semibold underline underline-offset-4 cursor-pointer"
                            >
                              Retake photo
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          disabled={compressing}
                          className="w-full min-h-[112px] rounded-xl border-2 border-dashed border-[#CBD5E1] bg-[#F8F9F5] hover:border-[#111827] flex flex-col items-center justify-center gap-2 text-sm font-medium text-[#111827] transition-colors cursor-pointer"
                        >
                          {compressing ? (
                            <Loader2 size={22} className="animate-spin text-[#64748B]" />
                          ) : (
                            <Camera size={24} className="text-[#111827]" />
                          )}
                          <span>{compressing ? 'Compressing photo…' : 'Take photo of item'}</span>
                          <span className="text-xs text-[#64748B] font-normal">
                            Resized automatically on your phone
                          </span>
                        </button>
                      )}
                    </div>

                    {actionError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {actionError}
                      </div>
                    )}

                    <button
                      type="submit"
                      disabled={submitting || compressing}
                      className="w-full min-h-[52px] rounded-xl bg-[#111827] text-[#B8F36B] font-semibold text-base flex items-center justify-center gap-2 hover:bg-[#1F2937] disabled:opacity-60 transition-colors cursor-pointer"
                    >
                      {submitting && <Loader2 size={18} className="animate-spin" />}
                      <span>{submitting ? 'Claiming item…' : 'Confirm borrow'}</span>
                    </button>
                  </form>
                )}
              </div>
            )}

            {item.status === 'BORROWED' && item.activeLoan?.canReturn && (
              <div className="bg-white border border-[#E5E7EB] rounded-2xl p-5 sm:p-6">
                <form onSubmit={handleReturn} className="space-y-5">
                  <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-[#F1F5F9]">
                    <span>
                      {item.activeLoan.isMine ? 'Checked out to you' : `Admin return for ${item.activeLoan.borrowerFirstName}`}
                    </span>
                    <span className="font-mono tabular-nums">
                      Due {formatTime(item.activeLoan.expectedReturnAt)}
                    </span>
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-[#111827] mb-2.5">How is the condition?</p>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        { id: 'OK', label: 'OK' },
                        { id: 'MINOR_ISSUE', label: 'Minor issue' },
                        { id: 'DAMAGED', label: 'Damaged' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setCondition(opt.id)}
                          className={`min-h-[48px] px-2 rounded-xl text-sm font-semibold border transition-colors cursor-pointer ${
                            condition === opt.id
                              ? opt.id === 'DAMAGED'
                                ? 'bg-red-700 text-white border-red-700'
                                : opt.id === 'MINOR_ISSUE'
                                ? 'bg-amber-600 text-white border-amber-600'
                                : 'bg-[#111827] text-[#B8F36B] border-[#111827]'
                              : 'bg-[#F8F9F5] text-[#111827] border-[#CBD5E1] hover:border-[#111827]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    {condition === 'DAMAGED' && (
                      <p className="mt-2 text-xs text-red-700 font-medium">
                        Reporting damage holds this item for desk review. Automated checks cannot override your report.
                      </p>
                    )}
                  </div>

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label htmlFor="return-note" className="text-sm font-semibold text-[#111827]">
                        Optional note
                      </label>
                      <VoiceNoteButton
                        auth={item.activeLoan.isMine ? 'user' : 'admin'}
                        onTranscript={(text, classification) => {
                          setNote((prev) => (prev ? `${prev} ${text}` : text));
                          setVoiceHint(classification);
                        }}
                      />
                    </div>
                    <textarea
                      id="return-note"
                      rows={2}
                      maxLength={500}
                      placeholder="Speak in English, Hindi, or Bengali — or type a quick note"
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      className="w-full p-3 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm focus:outline-none focus:ring-2 focus:ring-[#111827]"
                    />
                    {voiceHint && (
                      <p className="mt-1 text-xs text-[#64748B]">
                        Voice note detected: <strong className={voiceHint.severity === 'major' ? 'text-red-700' : 'text-[#111827]'}>{voiceHint.severity}</strong> ({voiceHint.category})
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-[#111827] mb-2">
                      Return photo {requirePhotos ? '(required)' : '(optional)'}
                    </p>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handlePhotoSelect}
                      className="sr-only"
                    />
                    {photo ? (
                      <div className="space-y-2">
                        <img
                          src={photo.previewUrl}
                          alt="Return photo preview"
                          className="w-full max-h-64 object-cover rounded-xl border border-[#E5E7EB]"
                        />
                        <div className="flex items-center justify-between text-xs text-[#64748B]">
                          <span className="font-mono tabular-nums">
                            Compressed: {Math.round(photo.sizeBytes / 1024)} KB
                          </span>
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="text-[#111827] font-semibold underline underline-offset-4 cursor-pointer"
                          >
                            Retake photo
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={compressing}
                        className="w-full min-h-[112px] rounded-xl border-2 border-dashed border-[#CBD5E1] bg-[#F8F9F5] hover:border-[#111827] flex flex-col items-center justify-center gap-2 text-sm font-medium text-[#111827] transition-colors cursor-pointer"
                      >
                        {compressing ? (
                          <Loader2 size={22} className="animate-spin text-[#64748B]" />
                        ) : (
                          <Camera size={24} className="text-[#111827]" />
                        )}
                        <span>{compressing ? 'Compressing photo…' : 'Take return photo'}</span>
                      </button>
                    )}
                  </div>

                  {actionError && (
                    <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                      {actionError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting || compressing}
                    className="w-full min-h-[52px] rounded-xl bg-[#111827] text-[#B8F36B] font-semibold text-base flex items-center justify-center gap-2 hover:bg-[#1F2937] disabled:opacity-60 transition-colors cursor-pointer"
                  >
                    {submitting && <Loader2 size={18} className="animate-spin" />}
                    <span>{submitting ? 'Checking photo…' : 'Return item'}</span>
                  </button>
                </form>
              </div>
            )}

            {item.status === 'BORROWED' && !item.activeLoan?.canReturn && (
              <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <Clock size={22} className={item.activeLoan?.isOverdue ? 'text-red-700 mt-0.5' : 'text-[#111827] mt-0.5'} />
                  <div>
                    <h2 className="text-lg font-semibold text-[#111827]">
                      Currently borrowed by {item.activeLoan?.borrowerFirstName}
                    </h2>
                    <p className="text-sm text-[#64748B] mt-1 font-mono tabular-nums">
                      Due {formatDateTime(item.activeLoan?.expectedReturnAt)}
                      {item.activeLoan?.isOverdue ? ' · Overdue' : ''}
                    </p>
                  </div>
                </div>
                {!user && (
                  <div className="pt-4 border-t border-[#E5E7EB]">
                    <p className="text-xs text-[#64748B] mb-3">
                      Are you the borrower? Sign in to return this item.
                    </p>
                    <IdentifyForm onSuccess={() => loadItem()} />
                  </div>
                )}
              </div>
            )}

            {item.status === 'MAINTENANCE' && !returnDone && (
              <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 flex items-start gap-3">
                <ShieldAlert size={22} className="text-amber-800 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-lg font-semibold text-amber-950">Being checked</h2>
                  <p className="text-sm text-amber-900 mt-1">
                    {item.maintenanceReason || 'An organizer is inspecting this item before it goes back out.'}
                  </p>
                </div>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </Layout>
  );
}
