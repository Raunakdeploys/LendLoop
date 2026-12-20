import React, { useEffect, useState, useCallback, useRef } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Camera,
  CheckCircle2,
  AlertTriangle,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  Lock,
  Mail,
  Phone,
  QrCode,
  ShieldAlert,
  Unlock,
} from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { LumenButton } from '../components/LumenButton.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { SecurePhoto } from '../components/SecurePhoto.jsx';
import { VoiceNoteButton } from '../components/VoiceNoteButton.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { compressImageFile } from '../lib/image.js';
import {
  conditionLabel,
  estimateBorrowFee,
  formatDateTime,
  formatHoldCountdown,
  formatPriceLabel,
  formatTime,
  formatWaitDuration,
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
        <h3 className="text-base font-semibold text-[#0F172A]">Identify yourself</h3>
        <p className="text-xs text-[#64748B] mt-0.5">
          First use registers your student ID and 4-digit PIN. Returning users just enter ID and PIN.
        </p>
      </div>
      <div>
        <label className="block text-xs font-medium text-[#0F172A] mb-1">Student ID</label>
        <input
          type="text"
          required
          autoCapitalize="characters"
          placeholder="e.g. TIU24018"
          value={studentId}
          onChange={(e) => setStudentId(e.target.value)}
          className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#059669]"
        />
      </div>
      {needsName && (
        <div>
          <label className="block text-xs font-medium text-[#0F172A] mb-1">Your full name</label>
          <input
            type="text"
            required
            placeholder="Your full name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm focus:outline-none focus:ring-2 focus:ring-[#059669]"
          />
        </div>
      )}
      <div>
        <label className="block text-xs font-medium text-[#0F172A] mb-1">4-digit PIN</label>
        <input
          type="password"
          required
          inputMode="numeric"
          pattern="\d{4}"
          maxLength={4}
          placeholder="••••"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-base font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-[#059669]"
        />
      </div>
      {!needsName && (
        <button
          type="button"
          onClick={() => setNeedsName(true)}
          className="text-xs font-medium text-[#64748B] underline underline-offset-4 hover:text-[#0F172A] cursor-pointer"
        >
          First time? Add your name now
        </button>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
          {error}
        </div>
      )}
      <LumenButton type="submit" fullWidth disabled={busy}>
        {busy && <Loader2 size={16} className="animate-spin" />}
        <span>{needsName ? 'Create profile & continue' : 'Continue'}</span>
      </LumenButton>
    </form>
  );
}

export function ItemPage() {
  const { id } = useParams();
  const navigate = useNavigate();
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
  const [pickupPhoto, setPickupPhoto] = useState(null);
  const [pickupCompressing, setPickupCompressing] = useState(false);
  const [pickupUploading, setPickupUploading] = useState(false);
  const [pickupError, setPickupError] = useState('');
  const [handoverTicked, setHandoverTicked] = useState(false);
  const [handoverBusy, setHandoverBusy] = useState(false);
  const [handoverError, setHandoverError] = useState('');
  const [cancelReqBusy, setCancelReqBusy] = useState(false);
  // Lender return-approval state
  const [returnTicked, setReturnTicked] = useState(false);
  const [returnApproveBusy, setReturnApproveBusy] = useState(false);
  const [returnApproveError, setReturnApproveError] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectHoldDamage, setRejectHoldDamage] = useState(false);
  const [rejectBusy, setRejectBusy] = useState(false);
  // Borrower return waitlist state
  const [showResubmitForm, setShowResubmitForm] = useState(false);
  const [lenderApprovedBanner, setLenderApprovedBanner] = useState(null);
  const [showQr, setShowQr] = useState(false);
  const [copiedReceipt, setCopiedReceipt] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [holdBusy, setHoldBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const fileInputRef = useRef(null);
  const pickupFileInputRef = useRef(null);
  const wasWaitingForReturnRef = useRef(false);
  const lastOwnerNameRef = useRef(null);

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
    setPickupPhoto(null);
    setPickupError('');
    setHandoverTicked(false);
    setHandoverError('');
    setReturnTicked(false);
    setReturnApproveError('');
    setShowRejectBox(false);
    setRejectReason('');
    setRejectHoldDamage(false);
    setShowResubmitForm(false);
    setLenderApprovedBanner(null);
    wasWaitingForReturnRef.current = false;
    lastOwnerNameRef.current = null;
    setActionError('');
    setConflictInfo(null);
    setBorrowDone(null);
    setReturnDone(null);
    setVoiceHint(null);

    const unsubscribe = subscribeLiveEvents({
      onEvent: (type, payload = {}) => {
        if (
          type === 'wall:refresh' ||
          type === 'overdue' ||
          type === 'hold:acquired' ||
          type === 'hold:released'
        ) {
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

  // 1-second tick while a checkout hold OR return approval waitlist is active
  const activeHoldExpiresAt = item?.hold?.holdExpiresAt || null;
  const activeReturnRequestedAt = item?.activeLoan?.needsReturnApproval ? item.activeLoan.returnRequestedAt : null;
  useEffect(() => {
    if (!activeHoldExpiresAt && !activeReturnRequestedAt) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (activeHoldExpiresAt && activeHoldExpiresAt <= current) {
        clearInterval(timer);
        loadItem();
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [activeHoldExpiresAt, activeReturnRequestedAt, loadItem]);

  // Detect live transition when lender approves the borrower's waiting return
  useEffect(() => {
    if (!item) return;
    if (item.ownerFirstName) lastOwnerNameRef.current = item.ownerFirstName;
    if (item.activeLoan?.needsReturnApproval && item.activeLoan?.isMine) {
      wasWaitingForReturnRef.current = true;
      setLenderApprovedBanner(null);
    } else if (wasWaitingForReturnRef.current && item.status !== 'BORROWED') {
      wasWaitingForReturnRef.current = false;
      setLenderApprovedBanner({
        ownerFirstName: lastOwnerNameRef.current || 'the lender',
        itemStatus: item.status,
        reason: item.maintenanceReason || null,
      });
      setShowResubmitForm(false);
      refreshMe();
    } else if (wasWaitingForReturnRef.current && item.activeLoan?.returnRejectedReason) {
      wasWaitingForReturnRef.current = false;
      setShowResubmitForm(true);
    }
  }, [item, refreshMe]);

  useEffect(() => {
    return () => {
      if (photo?.previewUrl) URL.revokeObjectURL(photo.previewUrl);
    };
  }, [photo]);

  useEffect(() => {
    return () => {
      if (pickupPhoto?.previewUrl) URL.revokeObjectURL(pickupPhoto.previewUrl);
    };
  }, [pickupPhoto]);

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

  const handlePickupPhotoSelect = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setPickupError('');
    setPickupCompressing(true);
    try {
      const compressed = await compressImageFile(file, 1024, 0.8);
      if (pickupPhoto?.previewUrl) URL.revokeObjectURL(pickupPhoto.previewUrl);
      setPickupPhoto(compressed);
    } catch (err) {
      setPickupError(err.message);
    } finally {
      setPickupCompressing(false);
      e.target.value = '';
    }
  };

  const handleUploadPickupPhoto = async () => {
    if (!pickupPhoto?.file || !item?.activeLoan?.recordId) return;
    setPickupError('');
    setPickupUploading(true);
    try {
      const form = new FormData();
      form.set('photo', pickupPhoto.file, 'out.jpg');
      await apiFetch(`/api/borrow/${encodeURIComponent(item.activeLoan.recordId)}/out-photo`, {
        method: 'POST',
        auth: item.activeLoan.isMine ? 'user' : 'admin',
        body: form,
      });
      setPickupPhoto(null);
      setBorrowDone((prev) => (prev ? { ...prev, hasOutPhoto: true } : prev));
      await loadItem();
    } catch (err) {
      setPickupError(err.message);
    } finally {
      setPickupUploading(false);
    }
  };

  const handleConfirmHandover = async () => {
    if (!item?.activeLoan?.recordId) return;
    if (!handoverTicked) {
      setHandoverError('Tick the confirmation box first to approve handover.');
      return;
    }
    setHandoverError('');
    setHandoverBusy(true);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(item.activeLoan.recordId)}/confirm-handover`, {
        method: 'POST',
        auth: item.activeLoan.isOwner ? 'user' : 'admin',
        body: { confirmed: true },
      });
      setHandoverTicked(false);
      await loadItem();
      refreshMe();
    } catch (err) {
      setHandoverError(err.message);
    } finally {
      setHandoverBusy(false);
    }
  };

  const handleCancelUnconfirmedRequest = async () => {
    if (!item?.activeLoan?.recordId) return;
    setHandoverError('');
    setActionError('');
    setCancelReqBusy(true);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(item.activeLoan.recordId)}/cancel-request`, {
        method: 'POST',
        auth: item.activeLoan.isOwner || item.activeLoan.isMine ? 'user' : 'admin',
      });
      setHandoverTicked(false);
      setBorrowDone(null);
      setPickupPhoto(null);
      await loadItem();
      refreshMe();
    } catch (err) {
      setHandoverError(err.message);
      setActionError(err.message);
    } finally {
      setCancelReqBusy(false);
    }
  };

  const handleConfirmReturn = async () => {
    if (!item?.activeLoan?.recordId) return;
    if (!returnTicked) {
      setReturnApproveError('Tick the confirmation box first to confirm the item condition.');
      return;
    }
    setReturnApproveError('');
    setReturnApproveBusy(true);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(item.activeLoan.recordId)}/confirm-return`, {
        method: 'POST',
        auth: item.activeLoan.isOwner ? 'user' : 'admin',
        body: { confirmed: true },
      });
      setReturnTicked(false);
      setShowRejectBox(false);
      setRejectReason('');
      setRejectHoldDamage(false);
      await loadItem();
      refreshMe();
    } catch (err) {
      setReturnApproveError(err.message);
    } finally {
      setReturnApproveBusy(false);
    }
  };

  const handleRejectReturn = async () => {
    if (!item?.activeLoan?.recordId) return;
    setReturnApproveError('');
    setRejectBusy(true);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(item.activeLoan.recordId)}/reject-return`, {
        method: 'POST',
        auth: item.activeLoan.isOwner ? 'user' : 'admin',
        body: {
          reason: rejectReason.trim() || undefined,
          holdForMaintenance: rejectHoldDamage,
        },
      });
      setReturnTicked(false);
      setShowRejectBox(false);
      setRejectReason('');
      setRejectHoldDamage(false);
      await loadItem();
      refreshMe();
    } catch (err) {
      setReturnApproveError(err.message);
    } finally {
      setRejectBusy(false);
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
      } else if (err.code === 'ITEM_HELD' || err.data?.code === 'ITEM_HELD') {
        setActionError(err.message);
        loadItem();
      } else {
        setActionError(err.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcquireHold = async () => {
    setActionError('');
    setConflictInfo(null);
    setHoldBusy(true);
    try {
      const data = await apiFetch(`/api/items/${encodeURIComponent(item.id)}/hold`, {
        method: 'POST',
        auth: 'user',
      });
      setNow(Date.now());
      setItem((prev) => (prev ? { ...prev, isHeld: true, hold: data.hold } : prev));
    } catch (err) {
      setActionError(err.message);
      loadItem();
    } finally {
      setHoldBusy(false);
    }
  };

  const handleReleaseHold = async () => {
    setActionError('');
    setHoldBusy(true);
    try {
      await apiFetch(`/api/items/${encodeURIComponent(item.id)}/hold`, {
        method: 'DELETE',
        auth: 'user',
      });
      setItem((prev) => (prev ? { ...prev, isHeld: false, hold: null } : prev));
      setPhoto(null);
    } catch (err) {
      setActionError(err.message);
      loadItem();
    } finally {
      setHoldBusy(false);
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

      if (data.pendingApproval) {
        setReturnDone(null);
        setShowResubmitForm(false);
        setPhoto(null);
        setNote('');
        wasWaitingForReturnRef.current = true;
        setNow(Date.now());
        await loadItem();
        refreshMe();
      } else {
        setReturnDone(data);
        if (data.loopScore) setLoopScore(data.loopScore);
        setPhoto(null);
        setNote('');
        await loadItem();
        refreshMe();
      }
    } catch (err) {
      setActionError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const activeHold = item?.status === 'AVAILABLE' && item?.hold && item.hold.holdExpiresAt > now
    ? item.hold
    : null;
  const holdRemainingMs = activeHold ? Math.max(0, activeHold.holdExpiresAt - now) : 0;
  const holdTtlMs = activeHold?.ttlMs || 120000;
  const holdPct = activeHold ? Math.min(100, Math.max(0, (holdRemainingMs / holdTtlMs) * 100)) : 0;
  const liveProductUrl = item ? `${window.location.origin}/item/${item.id}` : '';

  return (
    <Layout>
      <div className="max-w-2xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#64748B] hover:text-[#0F172A] mb-5"
        >
          <ArrowLeft size={16} />
          <span>Browse gear</span>
        </Link>

        {loading && !item ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 space-y-4">
            <div className="h-4 w-24 bg-slate-100 rounded" />
            <div className="h-8 w-2/3 bg-slate-100 rounded" />
            <div className="h-24 w-full bg-slate-100 rounded-xl" />
          </div>
        ) : loadError ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-8 text-center">
            <p className="text-lg font-semibold text-[#0F172A]">Item not found</p>
            <p className="text-sm text-[#64748B] mt-1 mb-5">{loadError}</p>
            <LumenButton onClick={() => navigate('/')}>
              Enter another code
            </LumenButton>
          </div>
        ) : item ? (
          <div className="space-y-5">
            {/* Item header card */}
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 sm:p-6 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-[#64748B] mb-1.5">
                    <span className="font-mono font-semibold text-[#0F172A] tabular-nums">{item.id}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.category}</span>
                    <span aria-hidden="true">·</span>
                    <span>{item.location}</span>
                    <span aria-hidden="true">·</span>
                    <span className={`font-semibold ${item.pricingMode === 'PAID' ? 'text-[#0F172A]' : 'text-emerald-800'}`}>
                      {formatPriceLabel(item)}
                    </span>
                  </div>
                  <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A]">
                    {item.name}
                  </h1>
                  {item.ownerFirstName && (
                    <p className="text-xs text-[#64748B] mt-1">
                      Listed by <strong className="text-[#0F172A]">{item.ownerFirstName}</strong>
                      {item.isOwner ? ' (your device)' : ''}
                    </p>
                  )}
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <span
                    className={`text-sm font-semibold whitespace-nowrap pt-1 ${
                      item.activeLoan?.isOverdue
                        ? 'text-red-700'
                        : activeHold
                        ? 'text-amber-800'
                        : item.status === 'AVAILABLE'
                        ? 'text-emerald-800'
                        : item.status === 'MAINTENANCE'
                        ? 'text-amber-800'
                        : 'text-[#0F172A]'
                    }`}
                  >
                    {activeHold
                      ? `On hold · ${formatHoldCountdown(activeHold.holdExpiresAt, now)}`
                      : statusLabel(item.status, item.activeLoan?.isOverdue, Boolean(activeHold))}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowQr((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#475569] hover:text-[#0F172A] underline underline-offset-4 cursor-pointer"
                  >
                    <QrCode size={14} />
                    <span>{showQr ? 'Hide QR' : 'Show QR'}</span>
                  </button>
                </div>
              </div>

              {item.ownerContact && (
                <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-[#475569]">
                  {item.ownerContact.email && (
                    <a href={`mailto:${item.ownerContact.email}`} className="inline-flex items-center gap-1.5 hover:text-[#0F172A]">
                      <Mail size={13} />
                      <span>{item.ownerContact.email}</span>
                    </a>
                  )}
                  {item.ownerContact.phone && (
                    <a href={`tel:${item.ownerContact.phone}`} className="inline-flex items-center gap-1.5 font-mono hover:text-[#0F172A]">
                      <Phone size={13} />
                      <span>{item.ownerContact.phone}</span>
                    </a>
                  )}
                </div>
              )}

              {!item.ownerContact && item.hasOwnerContact && (
                <p className="pt-3 border-t border-slate-100 text-xs text-[#64748B]">
                  Sign in below to view owner email and contact number for pickup.
                </p>
              )}

              {showQr && (
                <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-center gap-4">
                  <div className="p-2 rounded-xl border border-[#E2E8F0] bg-white shrink-0">
                    <img
                      src={`/api/items/${item.id}/qr`}
                      alt={`QR code for ${item.name}`}
                      className="w-32 h-32 object-contain"
                    />
                  </div>
                  <div className="text-center sm:text-left space-y-2.5 min-w-0 flex-1">
                    <p className="text-xs text-[#64748B]">
                      Live QR redirecting straight to this listing (<strong className="font-mono text-[#0F172A]">{item.id}</strong>). Stick it on the device so anyone can scan to borrow or return.
                    </p>
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-left">
                      <a
                        href={liveProductUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[11px] font-mono text-[#0F172A] underline underline-offset-2 truncate inline-flex items-center gap-1 min-w-0"
                      >
                        <span className="truncate">{liveProductUrl}</span>
                        <ExternalLink size={11} className="shrink-0 text-[#64748B]" />
                      </a>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard?.writeText(liveProductUrl).then(() => {
                            setCopiedUrl(true);
                            setTimeout(() => setCopiedUrl(false), 1800);
                          }).catch(() => {});
                        }}
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F172A] shrink-0 cursor-pointer"
                      >
                        {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                        <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap justify-center sm:justify-start gap-2">
                      <LumenButton
                        compact
                        onClick={() => {
                          const a = document.createElement('a');
                          a.href = `/api/items/${item.id}/qr?download=1`;
                          a.download = `lendloop-${item.id}`;
                          document.body.appendChild(a);
                          a.click();
                          a.remove();
                        }}
                      >
                        <Download size={14} />
                        <span>Download QR</span>
                      </LumenButton>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Live confirmation banner when lender approves a waiting return */}
            {lenderApprovedBanner && !returnDone && (
              <div
                className={`rounded-xl p-6 space-y-3 border ${
                  lenderApprovedBanner.itemStatus === 'MAINTENANCE'
                    ? 'bg-amber-50 border-amber-300 text-amber-950'
                    : 'bg-gradient-to-br from-slate-900 to-emerald-950 text-white border-transparent'
                }`}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">
                  {lenderApprovedBanner.itemStatus === 'MAINTENANCE' ? (
                    <ShieldAlert size={19} className="text-amber-700" />
                  ) : (
                    <CheckCircle2 size={19} className="text-emerald-400" />
                  )}
                  <span>
                    {lenderApprovedBanner.itemStatus === 'MAINTENANCE'
                      ? `Return flagged for review by ${lenderApprovedBanner.ownerFirstName}`
                      : `Return approved by ${lenderApprovedBanner.ownerFirstName}!`}
                  </span>
                </div>
                <p className={`text-sm ${lenderApprovedBanner.itemStatus === 'MAINTENANCE' ? 'text-amber-900' : 'text-slate-300'}`}>
                  {lenderApprovedBanner.itemStatus === 'MAINTENANCE'
                    ? (lenderApprovedBanner.reason || 'This item has been held for maintenance inspection.')
                    : 'Your return is officially confirmed and your Loop Score has been updated.'}
                </p>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  <LumenButton compact onClick={() => navigate('/me')}>
                    View Loop Score &amp; receipt
                  </LumenButton>
                  <LumenButton
                    compact
                    surface={lenderApprovedBanner.itemStatus === 'MAINTENANCE' ? 'light' : 'dark'}
                    onClick={() => navigate('/')}
                  >
                    Browse gear
                  </LumenButton>
                </div>
              </div>
            )}

            {/* Post-return confirmation with animated Loop Score */}
            {returnDone && (
              <div className="bg-gradient-to-br from-slate-900 to-emerald-950 text-white rounded-xl p-6 sm:p-7 space-y-5">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2 text-white text-sm font-semibold mb-1">
                      <CheckCircle2 size={18} />
                      <span>Return recorded</span>
                    </div>
                    <h2 className="text-2xl font-bold">
                      {returnDone.itemStatus === 'MAINTENANCE'
                        ? 'Held for desk review'
                        : 'Item is available again'}
                    </h2>
                    <p className="text-sm text-slate-300 mt-1">
                      {returnDone.record.wasLate
                        ? 'Returned past the deadline.'
                        : 'Returned on time.'}{' '}
                      Condition: {returnDone.record.returnCondition}.
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs text-slate-400">Loop Score</p>
                    <p className="text-4xl font-bold text-white leading-none mt-1">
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
                    <p className="text-xs text-slate-400 mb-1">Vision photo check</p>
                    <p className="text-[#FAFAFA]">
                      {returnDone.record.aiVerdict.vision.observation}
                    </p>
                    <p className="text-xs text-slate-400 mt-1 font-mono tabular-nums">
                      Confidence: {Math.round(returnDone.record.aiVerdict.vision.confidence * 100)}%
                      {!returnDone.record.aiVerdict.vision.item_matches ? ' · Photo may not match item' : ''}
                    </p>
                  </div>
                )}

                {returnDone.record.aiStatus === 'FAILED' && (
                  <p className="text-xs text-slate-400">
                    Automated photo check was unavailable; return was saved and logged normally.
                  </p>
                )}

                {returnDone.record.receiptHash && (
                  <div className="flex items-center justify-between gap-2 rounded-lg bg-white/5 border border-white/10 px-3 py-2">
                    <p
                      title={returnDone.record.cfRay ? `${returnDone.record.receiptHash} (cf-ray: ${returnDone.record.cfRay})` : returnDone.record.receiptHash}
                      className="text-[11px] font-mono text-slate-300 truncate"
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
                      className="inline-flex items-center gap-1 text-[11px] font-semibold text-white hover:opacity-80 shrink-0 cursor-pointer"
                    >
                      {copiedReceipt ? <Check size={13} /> : <Copy size={13} />}
                      <span>{copiedReceipt ? 'Copied' : 'Copy'}</span>
                    </button>
                  </div>
                )}

                <div className="flex flex-wrap gap-3 pt-1">
                  <LumenButton onClick={() => navigate('/me')}>
                    View my loans
                  </LumenButton>
                  <LumenButton surface="dark" onClick={() => navigate('/')}>
                    Browse gear
                  </LumenButton>
                </div>
              </div>
            )}

            {/* Post-borrow confirmation */}
            {borrowDone && (
              <div className="bg-gradient-to-br from-slate-900 to-emerald-950 text-white rounded-xl p-6 space-y-3">
                <div className="flex items-center gap-2 text-white text-sm font-semibold">
                  <CheckCircle2 size={18} />
                  <span>{borrowDone.needsHandoverApproval ? 'Borrow requested — awaiting lender approval' : 'Checked out to you'}</span>
                </div>
                <p className="text-sm text-slate-300">
                  Return {borrowDone.itemName} by{' '}
                  <span className="font-mono text-white font-semibold tabular-nums">
                    {formatDateTime(borrowDone.expectedReturnAt)}
                  </span>
                  {borrowDone.estimatedFee > 0 ? ` · Estimated charge: ₹${borrowDone.estimatedFee} (pay owner directly)` : ''}
                  . {borrowDone.needsHandoverApproval
                    ? 'Take your pickup photo below once you have the item, then the lender will tick to confirm handover.'
                    : !borrowDone.hasOutPhoto
                    ? 'Once you pick up the item, take your pickup condition photo below.'
                    : 'Scan this same sticker again when you bring it back.'}
                </p>
                <div className="pt-1 flex flex-wrap gap-3">
                  <LumenButton onClick={() => navigate('/me')}>
                    My active loans
                  </LumenButton>
                  <LumenButton surface="dark" onClick={() => navigate('/wall')}>
                    Live status
                  </LumenButton>
                </div>
              </div>
            )}

            {/* Conflict banner on 409 */}
            {conflictInfo && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex items-start gap-3">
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
              <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 sm:p-6">
                {activeHold && !activeHold.isMine ? (
                  <div className="space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <Lock size={20} className="text-amber-800 shrink-0 mt-0.5" />
                        <div>
                          <h2 className="text-base font-semibold text-[#0F172A]">
                            Temporarily locked for checkout
                          </h2>
                          <p className="text-sm text-[#475569] mt-0.5">
                            Held by <strong className="text-[#0F172A]">{activeHold.holderFirstName}</strong> while they complete checkout.
                          </p>
                        </div>
                      </div>
                      <span className="font-mono text-lg font-semibold text-amber-800 tabular-nums shrink-0">
                        {formatHoldCountdown(activeHold.holdExpiresAt, now)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className="h-full bg-amber-600 transition-[width] duration-1000 ease-linear"
                        style={{ width: `${holdPct}%` }}
                      />
                    </div>
                    <p className="text-xs text-[#64748B]">
                      Just like a seat booking hold — this item unlocks automatically if checkout is not completed in time. This page updates live.
                    </p>
                  </div>
                ) : item.isOwner ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-slate-100">
                      <span>Your listing (Lender view)</span>
                      <span className="font-mono font-semibold text-emerald-800">Available</span>
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[#0F172A]">Waiting for a borrower</h2>
                      <p className="text-sm text-[#475569] mt-1">
                        Because you listed this item, you won&apos;t see a borrow button here. As soon as a borrower requests this item and uploads a pickup photo, their confirmation tick box will appear right here and in <strong className="text-[#0F172A]">My Items</strong>.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2.5">
                      <LumenButton compact onClick={() => setShowQr(true)}>
                        <QrCode size={15} />
                        <span>Show QR sticker</span>
                      </LumenButton>
                      <LumenButton surface="light" compact onClick={() => navigate('/me')}>
                        <span>Manage in My Items</span>
                      </LumenButton>
                    </div>
                  </div>
                ) : !user ? (
                  <IdentifyForm onSuccess={() => loadItem()} />
                ) : !activeHold ? (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-slate-100">
                      <span>Signed in as <strong className="text-[#0F172A]">{user.name}</strong></span>
                      <span className="font-mono">{user.studentId}</span>
                    </div>
                    <div>
                      <h2 className="text-base font-semibold text-[#0F172A]">Ready to borrow?</h2>
                      <p className="text-sm text-[#475569] mt-1">
                        Hold this item exclusively for 2 minutes while you choose a return time and confirm your borrow. Nobody else can grab it during your hold. You&apos;ll take the condition photo after you have the item in hand.
                      </p>
                    </div>
                    {actionError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {actionError}
                      </div>
                    )}
                    <LumenButton fullWidth disabled={holdBusy} onClick={handleAcquireHold}>
                      {holdBusy ? <Loader2 size={17} className="animate-spin" /> : <Lock size={17} />}
                      <span>{holdBusy ? 'Locking item…' : 'Hold & start borrowing'}</span>
                    </LumenButton>
                  </div>
                ) : (
                  <form onSubmit={handleBorrow} className="space-y-5">
                    <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-amber-950 text-xs sm:text-sm font-semibold min-w-0">
                          <Lock size={15} className="text-amber-800 shrink-0" />
                          <span className="truncate">Held exclusively for you</span>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <span className="font-mono text-sm font-semibold text-amber-900 tabular-nums">
                            {formatHoldCountdown(activeHold.holdExpiresAt, now)} left
                          </span>
                          <button
                            type="button"
                            onClick={handleReleaseHold}
                            disabled={holdBusy || submitting}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-amber-950 underline underline-offset-4 hover:opacity-75 disabled:opacity-50 cursor-pointer"
                          >
                            <Unlock size={12} />
                            <span>Release</span>
                          </button>
                        </div>
                      </div>
                      <div className="h-1 w-full rounded-full bg-amber-200/80 overflow-hidden">
                        <div
                          className="h-full bg-amber-700 transition-[width] duration-1000 ease-linear"
                          style={{ width: `${holdPct}%` }}
                        />
                      </div>
                    </div>

                    <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-slate-100">
                      <span>Borrowing as <strong className="text-[#0F172A]">{user.name}</strong></span>
                      <span className="font-mono">{user.studentId}</span>
                    </div>

                    <div>
                      <p className="text-sm font-semibold text-[#0F172A] mb-2.5">When will you return it?</p>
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
                                ? 'bg-[#059669] hover:bg-[#047857] text-white shadow-sm shadow-emerald-600/20 border-[#059669]'
                                : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-[#059669]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      {durationChoice === '30s' && (
                        <p className="mt-1.5 text-xs text-[#64748B]">
                          Triggers the live overdue alert on Live Status automatically in 30 seconds.
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => setDurationChoice('custom')}
                        className={`mt-2 text-xs font-medium underline underline-offset-4 cursor-pointer ${
                          durationChoice === 'custom' ? 'text-[#0F172A]' : 'text-[#64748B]'
                        }`}
                      >
                        Pick a custom time (up to 48h)
                      </button>
                      {durationChoice === 'custom' && (
                        <input
                          type="datetime-local"
                          value={customDue}
                          onChange={(e) => setCustomDue(e.target.value)}
                          className="mt-2 w-full min-h-[48px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono"
                        />
                      )}
                      {item.pricingMode === 'PAID' && (
                        <div className="mt-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3 text-xs text-[#475569] flex items-center justify-between gap-2">
                          <span>
                            Rate: <strong className="text-[#0F172A]">{formatPriceLabel(item)}</strong> · Pay owner directly (cash/UPI).
                          </span>
                          <span className="font-mono font-bold text-[#0F172A] shrink-0">
                            Est. ₹{estimateBorrowFee(item, Math.max(60 * 1000, computeDueEpoch() - Date.now()))}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-3.5 text-xs text-[#475569] flex items-start gap-2.5">
                      <Camera size={16} className="text-[#059669] shrink-0 mt-0.5" />
                      <p>
                        <strong className="text-[#0F172A]">No photo needed yet.</strong> Once you confirm and physically pick up the item, you can take the pickup condition photo right on the next screen.
                      </p>
                    </div>

                    {actionError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {actionError}
                      </div>
                    )}

                    <LumenButton type="submit" fullWidth disabled={submitting}>
                      {submitting && <Loader2 size={17} className="animate-spin" />}
                      <span>{submitting ? 'Claiming item…' : 'Confirm borrow'}</span>
                    </LumenButton>
                  </form>
                )}
              </div>
            )}

            {item.status === 'BORROWED' && item.activeLoan?.isOwner && !item.activeLoan?.canReturn && (
              <div className="space-y-4">
                {item.activeLoan.needsReturnApproval ? (
                  <div className="bg-white border-2 border-amber-400 rounded-xl p-5 sm:p-6 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-amber-800">
                          Return approval required
                        </p>
                        <h2 className="text-lg font-bold text-[#0F172A] mt-0.5">
                          {item.activeLoan.borrowerFirstName} wants to return this item
                        </h2>
                        <p className="text-xs text-[#475569] mt-0.5">
                          Reported condition: <strong className="text-[#0F172A]">{conditionLabel(item.activeLoan.returnCondition)}</strong>
                          {' · '}
                          <span className={item.activeLoan.wasLate ? 'text-red-700 font-semibold' : 'text-emerald-800 font-semibold'}>
                            {item.activeLoan.wasLate ? 'Late' : 'On time'}
                          </span>
                          {item.activeLoan.estimatedFee > 0 ? ` · Est. ₹${item.activeLoan.estimatedFee}` : ''}
                        </p>
                      </div>
                      <div className="rounded-lg bg-amber-50 border border-amber-300 px-3 py-1.5 text-right shrink-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">Borrower waiting</p>
                        <p className="font-mono text-base font-bold text-amber-950 tabular-nums leading-tight">
                          {formatWaitDuration(item.activeLoan.returnRequestedAt, now)}
                        </p>
                      </div>
                    </div>

                    {item.activeLoan.returnNote && (
                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5 text-xs text-[#334155]">
                        <span className="font-semibold text-[#0F172A]">Borrower note: </span>
                        {item.activeLoan.returnNote}
                      </div>
                    )}

                    {(item.activeLoan.hasOutPhoto || item.activeLoan.hasInPhoto) && item.activeLoan.recordId && (
                      <EvidenceCompare
                        recordId={item.activeLoan.recordId}
                        hasOutPhoto={item.activeLoan.hasOutPhoto}
                        hasInPhoto={item.activeLoan.hasInPhoto}
                        auth="user"
                        compact
                      />
                    )}

                    {(item.activeLoan.aiVerdict?.vision || item.activeLoan.flag) && (
                      <div className={`rounded-xl border p-3.5 text-xs space-y-1 ${
                        item.activeLoan.flag ? 'bg-amber-50 border-amber-300 text-amber-950' : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
                      }`}>
                        <p className="font-semibold">
                          Automated check{item.activeLoan.flag ? ` · Flag: ${item.activeLoan.flag}` : ''}
                        </p>
                        {item.activeLoan.aiVerdict?.vision?.observation && (
                          <p>{item.activeLoan.aiVerdict.vision.observation}</p>
                        )}
                      </div>
                    )}

                    <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={returnTicked}
                        onChange={(e) => {
                          setReturnTicked(e.target.checked);
                          if (returnApproveError) setReturnApproveError('');
                        }}
                        className="mt-0.5 h-5 w-5 accent-[#059669] shrink-0"
                      />
                      <span className="text-sm font-medium text-[#0F172A]">
                        I have received this item back from <strong>{item.activeLoan.borrowerFirstName}</strong> and confirm its condition matches.
                      </span>
                    </label>

                    {returnApproveError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {returnApproveError}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2.5">
                      <LumenButton
                        type="button"
                        disabled={!returnTicked || returnApproveBusy || rejectBusy}
                        onClick={handleConfirmReturn}
                      >
                        {returnApproveBusy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                        <span>{returnApproveBusy ? 'Approving…' : 'Approve return'}</span>
                      </LumenButton>
                      <button
                        type="button"
                        disabled={returnApproveBusy || rejectBusy}
                        onClick={() => setShowRejectBox((v) => !v)}
                        className="min-h-[48px] px-4 rounded-xl border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50 cursor-pointer"
                      >
                        {showRejectBox ? 'Cancel rejection' : 'Reject / dispute return'}
                      </button>
                    </div>

                    {showRejectBox && (
                      <div className="rounded-xl border border-red-200 bg-red-50/70 p-4 space-y-3">
                        <label className="block text-xs font-semibold text-red-900">
                          Why are you rejecting this return?
                        </label>
                        <textarea
                          rows={2}
                          maxLength={300}
                          placeholder="e.g. Return photo is blurry, cable is missing, or visible scratch on corner"
                          value={rejectReason}
                          onChange={(e) => setRejectReason(e.target.value)}
                          className="w-full p-2.5 rounded-lg border border-red-200 bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-red-400"
                        />
                        <label className="flex items-start gap-2 text-xs text-red-950 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={rejectHoldDamage}
                            onChange={(e) => setRejectHoldDamage(e.target.checked)}
                            className="mt-0.5 h-4 w-4 accent-red-700 shrink-0"
                          />
                          <span>Hold item for damage / maintenance review (otherwise borrower stays active and can resubmit)</span>
                        </label>
                        <button
                          type="button"
                          disabled={rejectBusy}
                          onClick={handleRejectReturn}
                          className="min-h-[40px] px-4 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                        >
                          {rejectBusy && <Loader2 size={14} className="animate-spin" />}
                          <span>{rejectHoldDamage ? 'Flag damage & hold item' : 'Send back to borrower'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : item.activeLoan.needsHandoverApproval ? (
                  <div className="bg-white border-2 border-amber-300 rounded-xl p-5 sm:p-6 space-y-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-amber-800">
                          Lender approval required
                        </p>
                        <h2 className="text-lg font-bold text-[#0F172A] mt-0.5">
                          {item.activeLoan.borrowerFirstName} wants to take this item
                        </h2>
                        <p className="text-xs text-[#64748B] mt-0.5 font-mono tabular-nums">
                          Due back {formatDateTime(item.activeLoan.expectedReturnAt)}
                          {item.activeLoan.estimatedFee > 0 ? ` · Est. ₹${item.activeLoan.estimatedFee}` : ''}
                        </p>
                      </div>
                    </div>

                    {item.activeLoan.hasOutPhoto && item.activeLoan.recordId ? (
                      <div className="space-y-1.5">
                        <p className="text-xs font-semibold text-[#0F172A]">Borrower&apos;s pickup condition photo</p>
                        <SecurePhoto
                          recordId={item.activeLoan.recordId}
                          kind="out"
                          auth="user"
                          label="Borrower pickup condition photo"
                          className="w-full max-h-72 object-cover rounded-xl"
                        />
                      </div>
                    ) : (
                      <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 text-xs text-amber-950">
                        {item.activeLoan.borrowerFirstName} hasn&apos;t uploaded a pickup condition photo yet. You can wait for their photo, or confirm once you hand it over.
                      </div>
                    )}

                    <label className="flex items-start gap-3 p-3.5 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={handoverTicked}
                        onChange={(e) => {
                          setHandoverTicked(e.target.checked);
                          if (handoverError) setHandoverError('');
                        }}
                        className="mt-0.5 h-5 w-5 accent-[#059669] shrink-0"
                      />
                      <span className="text-sm font-medium text-[#0F172A]">
                        I confirm I have handed this item over to <strong>{item.activeLoan.borrowerFirstName}</strong> in the condition shown.
                      </span>
                    </label>

                    {handoverError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {handoverError}
                      </div>
                    )}

                    <div className="flex flex-wrap gap-2.5">
                      <LumenButton
                        type="button"
                        disabled={!handoverTicked || handoverBusy}
                        onClick={handleConfirmHandover}
                      >
                        {handoverBusy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                        <span>{handoverBusy ? 'Confirming…' : 'Approve & confirm handover'}</span>
                      </LumenButton>
                      <button
                        type="button"
                        disabled={cancelReqBusy || handoverBusy}
                        onClick={handleCancelUnconfirmedRequest}
                        className="min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#475569] hover:bg-[#F8FAFC] disabled:opacity-50 cursor-pointer"
                      >
                        {cancelReqBusy ? 'Cancelling…' : 'Reject / cancel request'}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="bg-white border border-emerald-200 rounded-xl p-5 sm:p-6 space-y-4">
                    <div className="flex items-start gap-3">
                      <CheckCircle2 size={22} className="text-emerald-700 shrink-0 mt-0.5" />
                      <div>
                        <h2 className="text-lg font-semibold text-[#0F172A]">
                          Handed over to {item.activeLoan.borrowerFirstName}
                        </h2>
                        <p className="text-sm text-[#64748B] mt-0.5 font-mono tabular-nums">
                          Due {formatDateTime(item.activeLoan.expectedReturnAt)}
                          {item.activeLoan.isOverdue ? ' · Overdue' : ''}
                          {item.activeLoan.estimatedFee > 0 ? ` · Est. ₹${item.activeLoan.estimatedFee}` : ''}
                        </p>
                      </div>
                    </div>
                    {item.activeLoan.hasOutPhoto && item.activeLoan.recordId && (
                      <SecurePhoto
                        recordId={item.activeLoan.recordId}
                        kind="out"
                        auth="user"
                        label="Pickup condition photo"
                        className="w-full max-h-64 object-cover rounded-xl"
                      />
                    )}
                  </div>
                )}
              </div>
            )}

            {item.status === 'BORROWED' && item.activeLoan?.canReturn && (
              <div className="space-y-5">
                {item.isPeerItem && item.activeLoan.needsHandoverApproval && (
                  <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-start gap-2.5 text-xs sm:text-sm text-amber-950">
                      <Clock size={18} className="text-amber-700 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-semibold">
                          Waiting for {item.ownerFirstName || 'the lender'} to confirm handover
                        </p>
                        <p className="text-xs text-amber-900 mt-0.5">
                          {item.activeLoan.hasOutPhoto
                            ? 'Your pickup photo is visible to the lender. Ask them to tick the approval checkbox on their screen.'
                            : 'Take the pickup photo below once you have the item, then the lender can tick & approve handover.'}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={cancelReqBusy}
                      onClick={handleCancelUnconfirmedRequest}
                      className="min-h-[40px] px-3 rounded-lg border border-amber-400 bg-white text-xs font-semibold text-amber-950 hover:bg-amber-100 disabled:opacity-50 cursor-pointer"
                    >
                      {cancelReqBusy ? 'Cancelling…' : 'Cancel request'}
                    </button>
                  </div>
                )}
                {item.isPeerItem && item.activeLoan.handoverConfirmed && (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center gap-2 text-xs font-semibold text-emerald-900">
                    <CheckCircle2 size={16} className="text-emerald-700 shrink-0" />
                    <span>Handover confirmed by {item.ownerFirstName || 'the lender'}.</span>
                  </div>
                )}
                {!item.activeLoan.hasOutPhoto && !(item.isPeerItem && item.activeLoan.needsReturnApproval && item.activeLoan.isMine && !showResubmitForm) ? (
                  <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 sm:p-6 space-y-4">
                    <div>
                      <p className="text-sm font-semibold text-[#0F172A]">
                        Pickup condition photo (once you have the item)
                      </p>
                      <p className="text-xs text-[#64748B] mt-0.5">
                        Now that this item is checked out to you, snap a photo after picking it up so its starting condition is on record.
                      </p>
                    </div>
                    <input
                      ref={pickupFileInputRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      onChange={handlePickupPhotoSelect}
                      className="sr-only"
                    />
                    {pickupPhoto ? (
                      <div className="space-y-3">
                        <img
                          src={pickupPhoto.previewUrl}
                          alt="Pickup condition photo preview"
                          className="w-full max-h-64 object-cover rounded-xl border border-[#E2E8F0]"
                        />
                        <div className="flex items-center justify-between text-xs text-[#64748B]">
                          <span className="font-mono tabular-nums">
                            Compressed: {Math.round(pickupPhoto.sizeBytes / 1024)} KB
                          </span>
                          <button
                            type="button"
                            onClick={() => pickupFileInputRef.current?.click()}
                            className="text-[#0F172A] font-semibold underline underline-offset-4 cursor-pointer"
                          >
                            Retake photo
                          </button>
                        </div>
                        <LumenButton
                          type="button"
                          fullWidth
                          disabled={pickupUploading || pickupCompressing}
                          onClick={handleUploadPickupPhoto}
                        >
                          {pickupUploading && <Loader2 size={17} className="animate-spin" />}
                          <span>{pickupUploading ? 'Saving pickup photo…' : 'Save pickup photo'}</span>
                        </LumenButton>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => pickupFileInputRef.current?.click()}
                        disabled={pickupCompressing}
                        className="w-full min-h-[112px] rounded-xl border-2 border-dashed border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#059669] flex flex-col items-center justify-center gap-2 text-sm font-medium text-[#0F172A] transition-colors cursor-pointer"
                      >
                        {pickupCompressing ? (
                          <Loader2 size={22} className="animate-spin text-[#64748B]" />
                        ) : (
                          <Camera size={24} className="text-[#0F172A]" />
                        )}
                        <span>{pickupCompressing ? 'Compressing photo…' : 'Take pickup photo'}</span>
                        <span className="text-xs text-[#64748B] font-normal">
                          Resized automatically on your phone
                        </span>
                      </button>
                    )}
                    {pickupError && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                        {pickupError}
                      </div>
                    )}
                  </div>
                ) : !item.activeLoan.needsReturnApproval ? (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-3 flex items-center gap-2 text-xs font-medium text-emerald-900">
                    <CheckCircle2 size={16} className="text-emerald-700 shrink-0" />
                    <span>Pickup condition photo is saved on record for comparison when you return this item.</span>
                  </div>
                ) : null}

                {item.isPeerItem && item.activeLoan.needsReturnApproval && item.activeLoan.isMine && !showResubmitForm && (
                  <div className="bg-white border-2 border-amber-400 rounded-xl p-5 sm:p-6 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <p className="text-xs font-semibold uppercase tracking-wider text-amber-800 inline-flex items-center gap-1.5">
                          <Clock size={13} />
                          <span>Return waitlist · awaiting lender approval</span>
                        </p>
                        <h2 className="text-lg sm:text-xl font-bold text-[#0F172A]">
                          Waiting for {item.ownerFirstName || 'the lender'} to approve your return
                        </h2>
                        <p className="text-xs text-[#475569]">
                          Your return is only valid once {item.ownerFirstName || 'the lender'} checks the item condition and approves it. This screen updates automatically the moment they respond.
                        </p>
                      </div>
                      <div className="rounded-xl bg-amber-50 border border-amber-300 px-3.5 py-2 text-right shrink-0">
                        <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">Waiting time</p>
                        <p className="font-mono text-xl font-bold text-amber-950 tabular-nums leading-tight">
                          {formatWaitDuration(item.activeLoan.returnRequestedAt, now)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3.5 py-2.5">
                      <span>Submitted condition: <strong className="text-[#0F172A]">{conditionLabel(item.activeLoan.returnCondition)}</strong></span>
                      <span>Status: <strong className={item.activeLoan.wasLate ? 'text-red-700' : 'text-emerald-800'}>{item.activeLoan.wasLate ? 'Submitted late' : 'Submitted on time'}</strong></span>
                      {item.activeLoan.returnNote && (
                        <span>Note: <strong className="text-[#0F172A]">{item.activeLoan.returnNote}</strong></span>
                      )}
                    </div>

                    {(item.activeLoan.hasOutPhoto || item.activeLoan.hasInPhoto) && item.activeLoan.recordId && (
                      <EvidenceCompare
                        recordId={item.activeLoan.recordId}
                        hasOutPhoto={item.activeLoan.hasOutPhoto}
                        hasInPhoto={item.activeLoan.hasInPhoto}
                        auth="user"
                        compact
                      />
                    )}

                    {item.activeLoan.aiVerdict?.vision?.observation && (
                      <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2.5 text-xs text-[#334155]">
                        <span className="font-semibold text-[#0F172A]">Photo check note: </span>
                        {item.activeLoan.aiVerdict.vision.observation}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setShowResubmitForm(true)}
                        className="text-xs font-semibold text-[#475569] hover:text-[#0F172A] underline underline-offset-4 cursor-pointer"
                      >
                        Update photo or return details
                      </button>
                      <Link
                        to="/me"
                        className="text-xs font-semibold text-[#059669] hover:underline underline-offset-4"
                      >
                        View in My Items
                      </Link>
                    </div>
                  </div>
                )}

                {item.isPeerItem && !item.activeLoan.needsReturnApproval && item.activeLoan.returnRejectedReason && (
                  <div className="bg-red-50 border border-red-300 rounded-xl p-4 flex items-start gap-2.5 text-xs sm:text-sm text-red-950">
                    <AlertTriangle size={18} className="text-red-700 shrink-0 mt-0.5" />
                    <div>
                      <p className="font-semibold">
                        {item.ownerFirstName || 'The lender'} asked you to resubmit your return
                      </p>
                      <p className="text-xs text-red-900 mt-0.5">
                        Reason: {item.activeLoan.returnRejectedReason}
                      </p>
                    </div>
                  </div>
                )}

                {(!item.isPeerItem || !item.activeLoan.needsReturnApproval || showResubmitForm) && (
                <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 sm:p-6">
                  {showResubmitForm && item.activeLoan.needsReturnApproval && (
                    <div className="mb-4 pb-3 border-b border-slate-100 flex items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-[#0F172A]">Update your submitted return request</p>
                      <button
                        type="button"
                        onClick={() => setShowResubmitForm(false)}
                        className="text-xs font-semibold text-[#64748B] hover:text-[#0F172A] underline underline-offset-4 cursor-pointer"
                      >
                        Back to waitlist
                      </button>
                    </div>
                  )}
                  <form onSubmit={handleReturn} className="space-y-5">
                    <div className="flex items-center justify-between text-xs text-[#64748B] pb-3 border-b border-slate-100">
                      <span>
                        {item.activeLoan.isMine ? 'Checked out to you' : `Admin return for ${item.activeLoan.borrowerFirstName}`}
                      </span>
                      <span className="font-mono tabular-nums">
                        Due {formatTime(item.activeLoan.expectedReturnAt)}
                      </span>
                    </div>

                  <div>
                    <p className="text-sm font-semibold text-[#0F172A] mb-2.5">How is the condition?</p>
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
                                : 'bg-[#059669] hover:bg-[#047857] text-white shadow-sm shadow-emerald-600/20 border-[#059669]'
                              : 'bg-[#F8FAFC] text-[#0F172A] border-[#E2E8F0] hover:border-[#059669]'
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
                      <label htmlFor="return-note" className="text-sm font-semibold text-[#0F172A]">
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
                      className="w-full p-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm focus:outline-none focus:ring-2 focus:ring-[#059669]"
                    />
                    {voiceHint && (
                      <p className="mt-1 text-xs text-[#64748B]">
                        Voice note detected: <strong className={voiceHint.severity === 'major' ? 'text-red-700' : 'text-[#0F172A]'}>{voiceHint.severity}</strong> ({voiceHint.category})
                      </p>
                    )}
                  </div>

                  <div>
                    <p className="text-sm font-semibold text-[#0F172A] mb-2">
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
                          className="w-full max-h-64 object-cover rounded-xl border border-[#E2E8F0]"
                        />
                        <div className="flex items-center justify-between text-xs text-[#64748B]">
                          <span className="font-mono tabular-nums">
                            Compressed: {Math.round(photo.sizeBytes / 1024)} KB
                          </span>
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            className="text-[#0F172A] font-semibold underline underline-offset-4 cursor-pointer"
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
                        className="w-full min-h-[112px] rounded-xl border-2 border-dashed border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#059669] flex flex-col items-center justify-center gap-2 text-sm font-medium text-[#0F172A] transition-colors cursor-pointer"
                      >
                        {compressing ? (
                          <Loader2 size={22} className="animate-spin text-[#64748B]" />
                        ) : (
                          <Camera size={24} className="text-[#0F172A]" />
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

                  <LumenButton type="submit" fullWidth disabled={submitting || compressing}>
                    {submitting && <Loader2 size={17} className="animate-spin" />}
                    <span>
                      {submitting
                        ? 'Submitting return…'
                        : item.isPeerItem && item.activeLoan.isMine
                        ? 'Submit return for lender approval'
                        : 'Return item'}
                    </span>
                  </LumenButton>
                </form>
                </div>
                )}
              </div>
            )}

            {item.status === 'BORROWED' && !item.activeLoan?.canReturn && !item.activeLoan?.isOwner && (
              <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <Clock size={22} className={item.activeLoan?.isOverdue ? 'text-red-700 mt-0.5' : 'text-[#0F172A] mt-0.5'} />
                  <div>
                    <h2 className="text-lg font-semibold text-[#0F172A]">
                      Currently borrowed by {item.activeLoan?.borrowerFirstName}
                    </h2>
                    <p className="text-sm text-[#64748B] mt-1 font-mono tabular-nums">
                      Due {formatDateTime(item.activeLoan?.expectedReturnAt)}
                      {item.activeLoan?.isOverdue ? ' · Overdue' : ''}
                    </p>
                  </div>
                </div>
                {!user && (
                  <div className="pt-4 border-t border-[#E2E8F0]">
                    <p className="text-xs text-[#64748B] mb-3">
                      Are you the borrower? Sign in to return this item.
                    </p>
                    <IdentifyForm onSuccess={() => loadItem()} />
                  </div>
                )}
              </div>
            )}

            {item.status === 'MAINTENANCE' && !returnDone && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 flex items-start gap-3">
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
