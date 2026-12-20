import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, Copy, Download, ExternalLink, LogOut, Loader2, Plus, QrCode, X } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { apiFetch } from '../lib/api.js';
import { conditionLabel, formatDateTime, formatPriceLabel, formatRelative, statusLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function MePage() {
  const { user, identify, logoutUser } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [qrItem, setQrItem] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Login form state
  const [studentId, setStudentId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [authError, setAuthError] = useState('');
  const [authBusy, setAuthBusy] = useState(false);

  useEffect(() => {
    if (!user) {
      setData(null);
      return;
    }
    let active = true;
    setLoading(true);
    apiFetch('/api/me', { auth: 'user' })
      .then((res) => {
        if (active) setData(res);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user]);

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
            <button
              type="submit"
              disabled={authBusy}
              className="w-full min-h-[48px] rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {authBusy && <Loader2 size={16} className="animate-spin" />}
              <span>{needsName ? 'Register & sign in' : 'Sign in'}</span>
            </button>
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
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-gradient-to-br from-slate-900 to-blue-950 text-white rounded-xl p-6 sm:p-7">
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

        {/* Active loans */}
        <section>
          <h2 className="text-xl font-bold text-[#0F172A] mb-4">Active loans</h2>
          {loading ? (
            <div className="h-24 rounded-xl bg-white border border-[#E2E8F0] animate-pulse" />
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
                  className="bg-white border border-[#E2E8F0] hover:border-[#2563EB] rounded-xl p-5 flex items-center justify-between gap-4 transition-colors"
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
                  </div>
                  <span className="min-h-[40px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center shrink-0">
                    Return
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
            <Link
              to="/register"
              className="min-h-[40px] px-3.5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Plus size={14} />
              <span>List a device</span>
            </Link>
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
                    <button
                      type="button"
                      onClick={() => setQrItem(item)}
                      className="min-h-[40px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 hover:border-[#2563EB] cursor-pointer"
                    >
                      <QrCode size={14} />
                      <span>QR</span>
                    </button>
                    <Link
                      to={`/item/${item.id}`}
                      className="min-h-[40px] px-3 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold inline-flex items-center"
                    >
                      Open
                    </Link>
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
            <a
              href={`/api/items/${qrItem.id}/qr?download=1`}
              className="w-full min-h-[44px] rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Download size={14} />
              <span>Download QR</span>
            </a>
          </div>
        </div>
      )}
    </Layout>
  );
}
