import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Download, LogOut, Loader2, Plus, QrCode, X } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { SecurePhoto } from '../components/SecurePhoto.jsx';
import { apiFetch } from '../lib/api.js';
import { conditionLabel, formatDateTime, formatPriceLabel, formatRelative, statusLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function MePage() {
  const { user, identify, logoutUser } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [qrItem, setQrItem] = useState(null);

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
        <div className="max-w-md mx-auto bg-white border border-[#E5E7EB] rounded-2xl p-6 sm:p-8 mt-4">
          <h1 className="text-2xl font-bold text-[#111827] tracking-tight">My loans &amp; Loop Score</h1>
          <p className="text-sm text-[#64748B] mt-1 mb-6">
            Sign in with your student ID and 4-digit PIN to see active borrows and return history.
          </p>
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#111827] mb-1">Student ID</label>
              <input
                type="text"
                required
                autoCapitalize="characters"
                placeholder="e.g. TIU24018"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm font-mono uppercase"
              />
            </div>
            {needsName && (
              <div>
                <label className="block text-xs font-medium text-[#111827] mb-1">Full name</label>
                <input
                  type="text"
                  required
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-[#111827] mb-1">4-digit PIN</label>
              <input
                type="password"
                required
                inputMode="numeric"
                maxLength={4}
                placeholder="••••"
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-base font-mono tracking-[0.4em]"
              />
            </div>
            {authError && (
              <p className="text-xs text-red-700 font-medium">{authError}</p>
            )}
            <button
              type="submit"
              disabled={authBusy}
              className="w-full min-h-[48px] rounded-xl bg-[#111827] text-[#B8F36B] font-semibold text-sm flex items-center justify-center gap-2 cursor-pointer"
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
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-[#111827] text-[#F8F9F5] rounded-2xl p-6 sm:p-7">
          <div>
            <p className="text-xs font-mono text-[#94A3B8]">{user.studentId}</p>
            <h1 className="text-2xl sm:text-3xl font-bold mt-1">{user.name}</h1>
            <button
              type="button"
              onClick={logoutUser}
              className="mt-3 inline-flex items-center gap-1.5 text-xs text-[#CBD5E1] hover:text-white underline underline-offset-4 cursor-pointer"
            >
              <LogOut size={14} />
              <span>Sign out</span>
            </button>
          </div>
          <div className="sm:text-right border-t sm:border-t-0 pt-4 sm:pt-0 border-white/10">
            <p className="text-xs text-[#94A3B8]">Loop Score</p>
            <p className="text-5xl font-bold font-mono tabular-nums text-[#B8F36B] leading-none mt-1">
              {score?.score !== null && score?.score !== undefined ? score.score : 'New'}
            </p>
            <p className="text-xs text-[#CBD5E1] mt-2 tabular-nums">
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
          <h2 className="text-xl font-bold text-[#111827] mb-4">Active loans</h2>
          {loading ? (
            <div className="h-24 rounded-2xl bg-white border border-[#E5E7EB] animate-pulse" />
          ) : !data?.activeLoans?.length ? (
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 text-center">
              <p className="text-sm font-medium text-[#111827]">No items checked out right now.</p>
              <Link
                to="/"
                className="mt-3 inline-flex items-center gap-1.5 text-sm font-semibold text-[#111827] underline underline-offset-4"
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
                  className="bg-white border border-[#E5E7EB] hover:border-[#111827] rounded-2xl p-5 flex items-center justify-between gap-4 transition-colors"
                >
                  <div>
                    <div className="text-xs text-[#64748B] font-mono tabular-nums">
                      {loan.itemId} · {loan.itemLocation}
                    </div>
                    <h3 className="text-base font-semibold text-[#111827] mt-1">{loan.itemName}</h3>
                    <p
                      className={`text-xs mt-1 font-mono tabular-nums ${
                        loan.isOverdue ? 'text-red-700 font-semibold' : 'text-[#64748B]'
                      }`}
                    >
                      Due {formatDateTime(loan.expectedReturnAt)} ({formatRelative(loan.expectedReturnAt)})
                      {loan.estimatedFee > 0 ? ` · ₹${loan.estimatedFee} est.` : ''}
                    </p>
                  </div>
                  <span className="min-h-[40px] px-4 rounded-xl bg-[#111827] text-[#B8F36B] text-xs font-semibold flex items-center shrink-0">
                    Return
                  </span>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Return history */}
        <section>
          <h2 className="text-xl font-bold text-[#111827] mb-4">Return history</h2>
          {!data?.history?.length ? (
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 text-sm text-[#64748B]">
              Completed loans and photo evidence will appear here after your first return.
            </div>
          ) : (
            <div className="space-y-4">
              {data.history.map((rec) => (
                <div key={rec.id} className="bg-white border border-[#E5E7EB] rounded-2xl p-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#F1F5F9]">
                    <div>
                      <h3 className="text-base font-semibold text-[#111827]">{rec.itemName}</h3>
                      <p className="text-xs text-[#64748B] font-mono tabular-nums">
                        {rec.itemId} · Returned {formatDateTime(rec.returnedAt)}
                      </p>
                    </div>
                    <div className="text-xs font-semibold flex items-center gap-2">
                      <span className={rec.wasLate ? 'text-red-700' : 'text-emerald-800'}>
                        {rec.wasLate ? 'Late' : 'On time'}
                      </span>
                      <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                      <span className="text-[#111827]">{conditionLabel(rec.returnCondition)}</span>
                      {rec.flag && (
                        <>
                          <span aria-hidden="true" className="text-[#CBD5E1]">·</span>
                          <span className="text-amber-800">{rec.flag}</span>
                        </>
                      )}
                    </div>
                  </div>
                  {(rec.hasOutPhoto || rec.hasInPhoto) && (
                    <div className="grid grid-cols-2 gap-3 mt-4">
                      <div>
                        <p className="text-[11px] text-[#64748B] mb-1">Borrow photo</p>
                        <SecurePhoto recordId={rec.id} kind="out" auth="user" label="No borrow photo" />
                      </div>
                      <div>
                        <p className="text-[11px] text-[#64748B] mb-1">Return photo</p>
                        <SecurePhoto recordId={rec.id} kind="in" auth="user" label="No return photo" />
                      </div>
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
            <h2 className="text-xl font-bold text-[#111827]">My listed devices</h2>
            <Link
              to="/register"
              className="min-h-[40px] px-3.5 rounded-xl bg-[#111827] text-[#B8F36B] text-xs font-semibold inline-flex items-center gap-1.5 shrink-0"
            >
              <Plus size={14} />
              <span>List a device</span>
            </Link>
          </div>
          {!data?.listedItems?.length ? (
            <div className="bg-white border border-[#E5E7EB] rounded-2xl p-6 text-sm text-[#64748B]">
              Have an extra charger, mouse, or adapter? List it for free or set your own rate and get a printable QR code instantly.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {data.listedItems.map((item) => (
                <div key={item.id} className="bg-white border border-[#E5E7EB] rounded-2xl p-5 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <div className="text-xs font-mono text-[#64748B]">
                      {item.id} · {formatPriceLabel(item)} · {statusLabel(item.status)}
                    </div>
                    <h3 className="text-base font-semibold text-[#111827] mt-1 truncate">{item.name}</h3>
                    <p className="text-xs text-[#64748B] mt-0.5 truncate">
                      {item.location} · {item.totalLoans} {item.totalLoans === 1 ? 'loan' : 'loans'}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setQrItem(item)}
                      className="min-h-[40px] px-3 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] text-xs font-semibold text-[#111827] inline-flex items-center gap-1.5 hover:border-[#111827] cursor-pointer"
                    >
                      <QrCode size={14} />
                      <span>QR</span>
                    </button>
                    <Link
                      to={`/item/${item.id}`}
                      className="min-h-[40px] px-3 rounded-xl bg-[#111827] text-[#B8F36B] text-xs font-semibold inline-flex items-center"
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
            className="bg-white rounded-2xl p-6 max-w-xs w-full text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm font-bold text-[#111827]">{qrItem.id}</span>
              <button type="button" onClick={() => setQrItem(null)} className="text-[#64748B] hover:text-[#111827] cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <img
              src={qrItem.qrDataUrl || qrItem.qrImageUrl}
              alt={`QR code for ${qrItem.name}`}
              className="w-52 h-52 mx-auto object-contain rounded-xl border border-[#E5E7EB] p-2"
            />
            <div>
              <p className="font-bold text-[#111827]">{qrItem.name}</p>
              <p className="text-xs text-[#64748B] mt-0.5">{formatPriceLabel(qrItem)} · {qrItem.location}</p>
            </div>
            <a
              href={`/api/items/${qrItem.id}/qr?download=1`}
              className="w-full min-h-[44px] rounded-xl bg-[#111827] text-[#B8F36B] text-xs font-semibold flex items-center justify-center gap-1.5"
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
