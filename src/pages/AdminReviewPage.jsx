import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, AlertTriangle, Loader2 } from 'lucide-react';
import { AdminShell } from '../components/AdminShell.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { apiFetch } from '../lib/api.js';
import { conditionLabel, formatDateTime } from '../lib/format.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminReviewPage() {
  const { adminStatus } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [error, setError] = useState('');

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await apiFetch('/api/admin/review', { auth: 'admin' });
      setData(res);
    } catch (err) {
      setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!adminStatus.authenticated) return;
    load(false);
    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (type === 'wall:refresh' || type === 'overdue') {
          load(true);
        }
      },
    });
    return unsubscribe;
  }, [adminStatus.authenticated]);

  const handleResolve = async (itemId) => {
    setBusyId(itemId);
    setError('');
    try {
      await apiFetch(`/api/admin/items/${encodeURIComponent(itemId)}/resolve`, {
        method: 'POST',
        auth: 'admin',
        body: { note: 'Cleared from review queue' },
      });
      await load(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <AdminShell
      title="Review queue"
      subtitle="AI checks can escalate items here, never clear them. Only an organizer returns an item to available."
    >
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">{error}</div>
      )}
      {/* Active maintenance holds */}
      <section className="space-y-3">
        <h2 className="text-lg font-bold text-[#0F172A]">
          Items held in maintenance ({data?.maintenanceItems?.length || 0})
        </h2>
        {loading ? (
          <div className="h-24 rounded-xl bg-white border border-[#E2E8F0] animate-pulse" />
        ) : !data?.maintenanceItems?.length ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-sm text-[#64748B]">
            All clear — no items are currently held for inspection.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.maintenanceItems.map((item) => (
              <div key={item.id} className="bg-amber-50 border border-amber-300 rounded-xl p-5 flex flex-col justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2 text-xs font-semibold text-amber-900 mb-1">
                    <AlertTriangle size={15} />
                    <span className="font-mono">{item.id}</span>
                    <span>· {item.location}</span>
                  </div>
                  <h3 className="text-lg font-bold text-amber-950">{item.name}</h3>
                  <p className="text-sm text-amber-900 mt-1">
                    {item.maintenanceReason || 'Flagged for physical check.'}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    onClick={() => handleResolve(item.id)}
                    className="min-h-[44px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    {busyId === item.id ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
                    <span>Resolve, back to available</span>
                  </button>
                  <Link
                    to={`/admin/item/${item.id}`}
                    className="text-xs font-semibold text-amber-950 underline underline-offset-4"
                  >
                    Compare photos
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Flagged records history */}
      <section className="space-y-3 pt-4">
        <h2 className="text-lg font-bold text-[#0F172A]">
          Flagged return records ({data?.flaggedRecords?.length || 0})
        </h2>
        {!data?.flaggedRecords?.length ? (
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-6 text-sm text-[#64748B]">
            No flagged returns yet.
          </div>
        ) : (
          <div className="space-y-4">
            {data.flaggedRecords.map((rec) => (
              <div key={rec.id} className="bg-white border border-[#E2E8F0] rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
                <div className="md:col-span-5">
                  <EvidenceCompare
                    recordId={rec.id}
                    hasOutPhoto={rec.hasOutPhoto !== false}
                    hasInPhoto={rec.hasInPhoto !== false}
                    auth="admin"
                    compact
                  />
                </div>
                <div className="md:col-span-7 space-y-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                    <span className="font-mono text-[#0F172A]">{rec.itemId}</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="text-amber-800">{rec.flag || conditionLabel(rec.returnCondition)}</span>
                    <span aria-hidden="true" className="text-slate-300">·</span>
                    <span className="text-[#64748B] font-normal">{formatDateTime(rec.returnedAt)}</span>
                  </div>
                  <h3 className="text-base font-bold text-[#0F172A]">
                    {rec.itemName} — returned by {rec.borrowerName}
                  </h3>
                  {rec.returnNote && (
                    <p className="text-sm text-[#475569]">Note: “{rec.returnNote}”</p>
                  )}
                  {rec.aiVerdict?.vision && (
                    <p className="text-xs text-[#64748B]">
                      AI vision ({Math.round(rec.aiVerdict.vision.confidence * 100)}%): {rec.aiVerdict.vision.observation}
                    </p>
                  )}
                  <Link
                    to={`/admin/item/${rec.itemId}`}
                    className="inline-block text-xs font-semibold text-[#0F172A] underline underline-offset-4 pt-1"
                  >
                    Open full item history
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </AdminShell>
  );
}
