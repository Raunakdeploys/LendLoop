import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, CheckCircle2, Clock, Copy, Download, ExternalLink, LogOut, Loader2, Plus, QrCode, X } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { LumenButton } from '../components/LumenButton.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { SecurePhoto } from '../components/SecurePhoto.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { conditionLabel, formatDateTime, formatPriceLabel, formatRelative, formatWaitDuration, statusLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function MePage() {
  const navigate = useNavigate();
  const { user, identify, logoutUser } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [qrItem, setQrItem] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [tickedIds, setTickedIds] = useState({});
  const [returnTickedIds, setReturnTickedIds] = useState({});
  const [rejectOpenId, setRejectOpenId] = useState(null);
  const [rejectReasonById, setRejectReasonById] = useState({});
  const [rejectHoldById, setRejectHoldById] = useState({});
  const [actionBusyId, setActionBusyId] = useState(null);
  const [lenderError, setLenderError] = useState('');
  const [now, setNow] = useState(() => Date.now());

  // Login form state
  const [studentId, setStudentId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  const loadMe = useCallback(() => {
    if (!user) {
      setData(null);
      return undefined;
    }
    setLoading(true);
    return apiFetch('/api/me', { auth: 'user' })
      .then((res) => setData(res))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [user]);

  useEffect(() => {
    loadMe();
    if (!user) return undefined;
    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (type === 'wall:refresh' || type === 'overdue') {
          loadMe();
        }
      },
    });
    return () => unsubscribe();
  }, [user, loadMe]);

  const hasAnyWaitlist = Boolean(
    data?.lentLoans?.some((l) => l.needsReturnApproval) ||
    data?.activeLoans?.some((l) => l.needsReturnApproval)
  );
  useEffect(() => {
    if (!hasAnyWaitlist) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasAnyWaitlist]);

  const handleConfirmHandover = async (loanId) => {
    if (!tickedIds[loanId]) {
      setLenderError('Please tick the confirmation box before approving.');
      return;
    }
    setLenderError('');
    setActionBusyId(`confirm-${loanId}`);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(loanId)}/confirm-handover`, {
        method: 'POST',
        auth: 'user',
        body: { confirmed: true },
      });
      setTickedIds((prev) => ({ ...prev, [loanId]: false }));
      await loadMe();
    } catch (err) {
      setLenderError(err.message);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleCancelRequest = async (loanId) => {
    setLenderError('');
    setActionBusyId(`cancel-${loanId}`);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(loanId)}/cancel-request`, {
        method: 'POST',
        auth: 'user',
      });
      await loadMe();
    } catch (err) {
      setLenderError(err.message);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleConfirmReturn = async (loanId) => {
    if (!returnTickedIds[loanId]) {
      setLenderError('Please tick the condition confirmation box before approving return.');
      return;
    }
    setLenderError('');
    setActionBusyId(`confirm-return-${loanId}`);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(loanId)}/confirm-return`, {
        method: 'POST',
        auth: 'user',
        body: { confirmed: true },
      });
      setReturnTickedIds((prev) => ({ ...prev, [loanId]: false }));
      setRejectOpenId((prev) => (prev === loanId ? null : prev));
      await loadMe();
    } catch (err) {
      setLenderError(err.message);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleRejectReturn = async (loanId) => {
    setLenderError('');
    setActionBusyId(`reject-return-${loanId}`);
    try {
      await apiFetch(`/api/borrow/${encodeURIComponent(loanId)}/reject-return`, {
        method: 'POST',
        auth: 'user',
        body: {
          reason: (rejectReasonById[loanId] || '').trim() || undefined,
          holdForMaintenance: Boolean(rejectHoldById[loanId]),
        },
      });
      setReturnTickedIds((prev) => ({ ...prev, [loanId]: false }));
      setRejectOpenId(null);
      setRejectReasonById((prev) => ({ ...prev, [loanId]: '' }));
      setRejectHoldById((prev) => ({ ...prev, [loanId]: false }));
      await loadMe();
    } catch (err) {
      setLenderError(err.message);
    } finally {
      setActionBusyId(null);
    }
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setAuthError('');
    setAuthBusy(true);
    try {
      await identify({
        studentId: studentId.trim(),
        pin,
        ...(needsName || name.trim() ? { name: name.trim() } : {}),
      });
    } catch (err) {
      if (err.code === 'NAME_REQUIRED') {
        setNeedsName(true);
        setAuthError('First time here — add your name to register.');
      } else {
        setAuthError(err.message);
      }
    } finally {
      setAuthBusy(false);
    }
  };

  if (!user) {
    return (
      <Layout>
        <div className="max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 mt-4">
          <h1 className="text-2xl font-bold text-[#0F172A] tracking-tight">My Items &amp; Score</h1>
          <p className="text-sm text-[#64748B] mt-1 mb-6">
            Sign in with your student ID and 4-digit PIN to see active borrows and return history.
          </p>
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Student ID</label>
              <input
                type="text"
                required
                autoCapitalize="characters"
                placeholder="e.g. TIU24018"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono uppercase"
              />
            </div>
            {needsName && (
              <div>
                <label className="block text-xs font-medium text-[#0F172A] mb-1">Full name</label>
                <input
                  type="text"
                  required
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">4-digit PIN</label>
              <input
                type="password"
                required
                inputMode="numeric"
                maxLength={4}
                placeholder="••••"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-base font-mono tracking-[0.4em]"
              />
            </div>
            {authError && (
              <p className="text-xs text-red-700 font-medium">{authError}</p>
            )}
            <LumenButton type="submit" fullWidth disabled={authBusy}>
              {authBusy && <Loader2 size={16} className="animate-spin" />}
              <span>{needsName ? 'Register & sign in' : 'Sign in'}</span>
            </LumenButton>
          </form>
        </div>
      </Layout>
    );
  }

  const score = data?.loopScore;

  return (
    <Layout>
      <div className="space-y-8">
        {/* Profile + Loop Score summary */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-br from-slate-900 to-emerald-950 text-white rounded-xl p-6 sm:p-7">
          <div>
            <p className="text-xs font-mono text-slate-400">{user.studentId}</p>
            <h1 className="text-2xl sm:text-3xl font-bold mt-1">{user.name}</h1>
            <button
              type="button"
              onClick={logoutUser}
              className="mt-3 inline-flex items-center gap-1.5 text-xs text-slate-300 hover:text-white underline underline-offset-4 cursor-pointer"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          </div>
          <div className="sm:text-right border-t sm:border-t-0 pt-4 sm:pt-0 border-white/10">
            <p className="text-xs text-slate-400">Loop Score</p>
            <p className="text-5xl font-bold font-mono tabular-nums text-white leading-none mt-1">
              {score?.score !== null && score?.score !== undefined ? score.score : 'New'}
            </p>
            <p className="text-xs text-slate-300 mt-2 tabular-nums">
              {score?.returnedCount > 0
                ? `${score.onTimeRate}% on-time · ${score.cleanRate}% clean (${score.returnedCount} returns)`
                : 'Return your first item to calculate your score'}
            </p>
            <p className="text-[11px] text-[#64748B] mt-1">
              Formula: 70% on-time + 30% clean return
            </p>
          </div>
        </div>

        {/* Lender return approvals, handover approvals & active lent items */}
        {data?.lentLoans?.length > 0 && (
          <section className="space-y-4">
            <h2 className="text-xl font-bold text-[#0F172A]">
              Pending approvals &amp; lent items ({data.lentLoans.length})
            </h2>
            {lenderError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                {lenderError}
              </div>
            )}
            <div className="space-y-4">
              {data.lentLoans.map((loan) => (
                <div
                  key={loan.id}
                  className={`bg-white rounded-xl p-5 space-y-4 border ${
                    loan.needsReturnApproval
                      ? 'border-2 border-amber-400'
                      : loan.needsHandoverApproval
                      ? 'border-2 border-amber-300'
                      : 'border-emerald-200'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className={`text-xs font-semibold uppercase tracking-wider ${
                        loan.needsReturnApproval || loan.needsHandoverApproval ? 'text-amber-800' : 'text-emerald-800'
                      }`}>
                        {loan.needsReturnApproval
                          ? 'Return approval required — check condition & tick to confirm'
                          : loan.needsHandoverApproval
                          ? 'Approval required — tick to confirm handover'
                          : 'Handover confirmed'}
                      </p>
                      <h3 className="text-base font-bold text-[#0F172A] mt-0.5">
                        {loan.itemName} <span className="font-mono text-xs text-[#64748B]">({loan.itemId})</span>
                      </h3>
                      <p className="text-xs text-[#475569] mt-0.5">
                        Borrower: <strong className="text-[#0F172A]">{loan.borrowerFirstName}</strong> · Due {formatDateTime(loan.expectedReturnAt)}
                        {loan.estimatedFee > 0 ? ` · Est. ₹${loan.estimatedFee}` : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      {loan.needsReturnApproval && (
                        <div className="rounded-lg bg-amber-50 border border-amber-300 px-2.5 py-1 text-right">
                          <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800">Waiting</p>
                          <p className="font-mono text-sm font-bold text-amber-950 tabular-nums leading-tight">
                            {formatWaitDuration(loan.returnRequestedAt, now)}
                          </p>
                        </div>
                      )}
                      <Link
                        to={`/item/${loan.itemId}`}
                        className="text-xs font-semibold text-[#0F172A] underline underline-offset-4"
                      >
                        Open item
                      </Link>
                    </div>
                  </div>

                  {loan.needsReturnApproval ? (
                    <div className="space-y-3.5">
                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#475569] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2">
                        <span>Reported condition: <strong className="text-[#0F172A]">{conditionLabel(loan.returnCondition)}</strong></span>
                        <span className={loan.wasLate ? 'text-red-700 font-semibold' : 'text-emerald-800 font-semibold'}>
                          {loan.wasLate ? 'Late' : 'On time'}
                        </span>
                        {loan.returnNote && (
                          <span>Note: <strong className="text-[#0F172A]">{loan.returnNote}</strong></span>
                        )}
                      </div>

                      {(loan.hasOutPhoto || loan.hasInPhoto) && (
                        <EvidenceCompare
                          recordId={loan.id}
                          hasOutPhoto={loan.hasOutPhoto}
                          hasInPhoto={loan.hasInPhoto}
                          auth="user"
                          compact
                        />
                      )}

                      {(loan.aiVerdict?.vision || loan.flag) && (
                        <div className={`rounded-xl border p-3 text-xs space-y-1 ${
                          loan.flag ? 'bg-amber-50 border-amber-300 text-amber-950' : 'bg-[#F8FAFC] border-[#E2E8F0] text-[#334155]'
                        }`}>
                          <p className="font-semibold">
                            Automated check{loan.flag ? ` · Flag: ${loan.flag}` : ''}
                          </p>
                          {loan.aiVerdict?.vision?.observation && (
                            <p>{loan.aiVerdict.vision.observation}</p>
                          )}
                        </div>
                      )}

                      <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(returnTickedIds[loan.id])}
                          onChange={(e) =>
                            setReturnTickedIds((prev) => ({ ...prev, [loan.id]: e.target.checked }))
                          }
                          className="mt-0.5 h-5 w-5 accent-[#059669] shrink-0"
                        />
                        <span className="text-sm font-medium text-[#0F172A]">
                          I received this item back from <strong>{loan.borrowerFirstName}</strong> and confirm its condition matches.
                        </span>
                      </label>

                      <div className="flex flex-wrap gap-2.5">
                        <LumenButton
                          type="button"
                          compact
                          disabled={!returnTickedIds[loan.id] || actionBusyId === `confirm-return-${loan.id}` || actionBusyId === `reject-return-${loan.id}`}
                          onClick={() => handleConfirmReturn(loan.id)}
                        >
                          {actionBusyId === `confirm-return-${loan.id}` ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <CheckCircle2 size={15} />
                          )}
                          <span>Approve return</span>
                        </LumenButton>
                        <button
                          type="button"
                          disabled={actionBusyId === `confirm-return-${loan.id}` || actionBusyId === `reject-return-${loan.id}`}
                          onClick={() => setRejectOpenId((prev) => (prev === loan.id ? null : loan.id))}
                          className="min-h-[40px] px-3.5 rounded-xl border border-red-300 bg-white text-xs font-semibold text-red-700 hover:bg-red-50 cursor-pointer"
                        >
                          {rejectOpenId === loan.id ? 'Cancel rejection' : 'Reject / dispute'}
                        </button>
                      </div>

                      {rejectOpenId === loan.id && (
                        <div className="rounded-xl border border-red-200 bg-red-50/70 p-3.5 space-y-2.5">
                          <textarea
                            rows={2}
                            maxLength={300}
                            placeholder="Reason (e.g. photo blurry, accessory missing, damage noticed)"
                            value={rejectReasonById[loan.id] || ''}
                            onChange={(e) =>
                              setRejectReasonById((prev) => ({ ...prev, [loan.id]: e.target.value }))
                            }
                            className="w-full p-2.5 rounded-lg border border-red-200 bg-white text-xs text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-red-400"
                          />
                          <label className="flex items-start gap-2 text-xs text-red-950 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(rejectHoldById[loan.id])}
                              onChange={(e) =>
                                setRejectHoldById((prev) => ({ ...prev, [loan.id]: e.target.checked }))
                              }
                              className="mt-0.5 h-4 w-4 accent-red-700 shrink-0"
                            />
                            <span>Hold item for damage / maintenance review</span>
                          </label>
                          <button
                            type="button"
                            disabled={actionBusyId === `reject-return-${loan.id}`}
                            onClick={() => handleRejectReturn(loan.id)}
                            className="min-h-[38px] px-3.5 rounded-lg bg-red-700 hover:bg-red-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                          >
                            {actionBusyId === `reject-return-${loan.id}` && <Loader2 size={13} className="animate-spin" />}
                            <span>{rejectHoldById[loan.id] ? 'Flag damage & hold item' : 'Send back to borrower'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      {loan.hasOutPhoto && (
                        <SecurePhoto
                          recordId={loan.id}
                          kind="out"
                          auth="user"
                          label="Borrower pickup condition photo"
                          className="w-full max-w-md max-h-60 object-cover rounded-xl"
                        />
                      )}

                      {loan.needsHandoverApproval ? (
                        <div className="space-y-3">
                          {!loan.hasOutPhoto && (
                            <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                              Waiting for {loan.borrowerFirstName}&apos;s pickup photo (you can still tick to confirm once you hand it over).
                            </p>
                          )}
                          <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(tickedIds[loan.id])}
                              onChange={(e) =>
                                setTickedIds((prev) => ({ ...prev, [loan.id]: e.target.checked }))
                              }
                              className="mt-0.5 h-5 w-5 accent-[#059669] shrink-0"
                            />
                            <span className="text-sm font-medium text-[#0F172A]">
                              I confirm I handed this item over to <strong>{loan.borrowerFirstName}</strong>.
                            </span>
                          </label>
                          <div className="flex flex-wrap gap-2.5">
                            <LumenButton
                              type="button"
                              compact
                              disabled={!tickedIds[loan.id] || actionBusyId === `confirm-${loan.id}`}
                              onClick={() => handleConfirmHandover(loan.id)}
                            >
                              {actionBusyId === `confirm-${loan.id}` ? (
                                <Loader2 size={15} className="animate-spin" />
                              ) : (
                                <CheckCircle2 size={15} />
                              )}
                              <span>Approve &amp; confirm handover</span>
                            </LumenButton>
                            <button
                              type="button"
                              disabled={actionBusyId === `cancel-${loan.id}`}
                              onClick={() => handleCancelRequest(loan.id)}
                              className="min-h-[40px] px-3.5 rounded-xl border border-[#CBD5E1] bg-white text-xs font-semibold text-[#475569] hover:bg-[#F8FAFC] cursor-pointer"
                            >
                              {actionBusyId === `cancel-${loan.id}` ? 'Cancelling…' : 'Reject / cancel'}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800">
                          <CheckCircle2 size={15} />
                          <span>Approved — out with {loan.borrowerFirstName}</span>
                        </p>
                      )}
                    </>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Active loans */}
        <section>
          <h2 className="text-xl font-bold text-[#0F172A] mb-4">Active loans</h2>
          {loading ? (
            <div className="h-24 rounded-xl bg-white border border-[#E2E8F0]" />
          ) : !data?.activeLoans?.length ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-center">
              <p className="text-sm font-medium text-[#0F172A]">No items checked out right now.</p>
              <Link
                to="/"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[#0F172A] underline underline-offset-4"
              >
                <span>Browse available equipment</span>
                <ArrowRight size={15} />
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.activeLoans.map((loan) => (
                <Link
                  key={loan.id}
                  to={`/item/${loan.itemId}`}
                  className="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center justify-between gap-4"
                >
                  <div>
                    <div className="text-xs text-[#64748B] font-mono tabular-nums">
                      {loan.itemId} · {loan.itemLocation}
                    </div>
                    <h3 className="text-base font-semibold text-[#0F172A] mt-1">{loan.itemName}</h3>
                    <p
                      className={`text-xs mt-1 font-mono tabular-nums ${
                        loan.isOverdue ? 'text-red-700 font-semibold' : 'text-[#64748B]'
                      }`}
                    >
                      Due {formatDateTime(loan.expectedReturnAt)} ({formatRelative(loan.expectedReturnAt)})
                      {loan.estimatedFee > 0 ? ` · ₹${loan.estimatedFee} est.` : ''}
                    </p>
                    {loan.needsReturnApproval ? (
                      <p className="mt-1 inline-flex items-center gap-1.5 text-xs font-semibold text-amber-800 font-mono tabular-nums">
                        <Clock size={12} />
                        <span>Waiting for lender return approval · {formatWaitDuration(loan.returnRequestedAt, now)}</span>
                      </p>
                    ) : loan.returnRejectedReason ? (
                      <p className="mt-1 text-xs font-semibold text-red-700">
                        Return rejected: {loan.returnRejectedReason} — tap to resubmit
                      </p>
                    ) : loan.needsHandoverApproval ? (
                      <p className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-amber-800">
                        <Clock size={12} />
                        <span>Waiting for {loan.ownerFirstName || 'lender'} to confirm handover</span>
                      </p>
                    ) : null}
                    {!loan.hasOutPhoto && !loan.needsReturnApproval && (
                      <p className="mt-0.5 text-xs text-[#64748B]">Pickup photo pending</p>
                    )}
                  </div>
                  <span className={`min-h-[40px] px-4 rounded-xl text-white shadow-sm text-xs font-semibold flex items-center shrink-0 ${
                    loan.needsReturnApproval
                      ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-600/20'
                      : 'bg-[#059669] hover:bg-[#047857] shadow-emerald-600/20'
                  }`}>
                    {loan.needsReturnApproval ? 'Waitlist' : loan.needsHandoverApproval ? 'Open' : 'Return'}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Return history */}
        <section>
          <h2 className="text-xl font-bold text-[#0F172A] mb-4">Return history</h2>
          {!data?.history?.length ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-sm text-[#64748B]">
              Completed loans and photo evidence will appear here after your first return.
            </div>
          ) : (
            <div className="space-y-4">
              {data.history.map((rec) => (
                <div key={rec.id} className="bg-white border border-[#E2E8F0] rounded-xl p-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
                    <div>
                      <h3 className="text-base font-semibold text-[#0F172A]">{rec.itemName}</h3>
                      <p className="text-xs text-[#64748B] font-mono tabular-nums">
                        {rec.itemId} · Returned {formatDateTime(rec.returnedAt)}
                      </p>
                    </div>
                    <div className="text-xs font-semibold flex items-center gap-2">
                      <span className={rec.wasLate ? 'text-red-700' : 'text-emerald-800'}>
                        {rec.wasLate ? 'Late' : 'On time'}
                      </span>
                      <span aria-hidden="true" className="text-slate-300">·</span>
                      <span className="text-[#0F172A]">{conditionLabel(rec.returnCondition)}</span>
                      {rec.flag && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-amber-800">{rec.flag}</span>
                        </>
                      )}
                    </div>
                  </div>
                  {(rec.hasOutPhoto || rec.hasInPhoto) && (
                    <div className="mt-4">
                      <EvidenceCompare
                        recordId={rec.id}
                        hasOutPhoto={rec.hasOutPhoto}
                        hasInPhoto={rec.hasInPhoto}
                        auth="user"
                        compact
                      />
                    </div>
                  )}
                  {rec.receiptHash && (
                    <p
                      title={rec.cfRay ? `${rec.receiptHash} (cf-ray: ${rec.cfRay})` : rec.receiptHash}
                      className="mt-3 text-[11px] font-mono text-[#64748B] truncate"
                    >
                      SHA-256 receipt: {rec.receiptHash.slice(0, 16)}…{rec.receiptHash.slice(-8)}
                      {rec.edgeColo ? ` · Edge ${rec.edgeColo}` : ''}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* My listed devices */}
        <section>
          <div className="flex items-center justify-between gap-3 mb-4">
            <h2 className="text-xl font-bold text-[#0F172A]">My listed devices</h2>
            <LumenButton compact onClick={() => navigate('/register')}>
              <Plus size={14} />
              <span>List a device</span>
            </LumenButton>
          </div>
          {!data?.listedItems?.length ? (
            <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-sm text-[#64748B]">
              Have an extra charger, mouse, or adapter? List it for free or set your own rate and get a printable QR code instantly.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.listedItems.map((item) => (
                <div key={item.id} className="bg-white border border-[#E2E8F0] rounded-xl p-5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-[#64748B]">
                      {item.id} · {formatPriceLabel(item)} · {statusLabel(item.status)}
                    </div>
                    <h3 className="text-base font-semibold text-[#0F172A] mt-1 truncate">{item.name}</h3>
                    <p className="text-xs text-[#64748B] mt-0.5 truncate">
                      {item.location} · {item.totalLoans} {item.totalLoans === 1 ? 'loan' : 'loans'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <LumenButton surface="light" compact onClick={() => setQrItem(item)}>
                      <QrCode size={14} />
                      <span>QR</span>
                    </LumenButton>
                    <LumenButton compact onClick={() => navigate(`/item/${item.id}`)}>
                      Open
                    </LumenButton>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {qrItem && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setQrItem(null)}
        >
          <div
            className="bg-white rounded-xl p-6 max-w-xs w-full text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm font-bold text-[#0F172A]">{qrItem.id}</span>
              <button type="button" onClick={() => setQrItem(null)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <img
              src={`/api/items/${qrItem.id}/qr`}
              alt={`QR code for ${qrItem.name}`}
              className="w-52 h-52 mx-auto object-contain rounded-xl border border-[#E2E8F0] p-2"
            />
            <div>
              <p className="font-bold text-[#0F172A]">{qrItem.name}</p>
              <p className="text-xs text-[#64748B] mt-0.5">{formatPriceLabel(qrItem)} · {qrItem.location}</p>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-left">
              <a
                href={`${window.location.origin}/item/${qrItem.id}`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-mono text-[#0F172A] underline underline-offset-2 truncate inline-flex items-center gap-1 min-w-0"
              >
                <span className="truncate">{`${window.location.origin}/item/${qrItem.id}`}</span>
                <ExternalLink size={11} className="shrink-0 text-[#64748B]" />
              </a>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`${window.location.origin}/item/${qrItem.id}`).then(() => {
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
            <LumenButton
              fullWidth
              compact
              onClick={() => {
                const a = document.createElement('a');
                a.href = `/api/items/${qrItem.id}/qr?download=1`;
                a.download = `lendloop-${qrItem.id}`;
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
      )}
    </Layout>
  );
}
