import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2 } from 'lucide-react';
import { AdminShell } from '../components/AdminShell.jsx';
import { EvidenceCompare } from '../components/EvidenceCompare.jsx';
import { apiFetch } from '../lib/api.js';
import { conditionLabel, formatDateTime, statusLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminItemHistoryPage() {
  const { id } = useParams();
  const { adminStatus } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [resolving, setResolving] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await apiFetch(`/api/admin/items/${encodeURIComponent(id)}/history`, { auth: 'admin' });
      setData(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (adminStatus.authenticated) load();
  }, [id, adminStatus.authenticated]);

  const handleResolve = async () => {
    setResolving(true);
    try {
      await apiFetch(`/api/admin/items/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
        auth: 'admin',
        body: { note: 'Verified ok by admin' },
      });
      load();
    } finally {
      setResolving(false);
    }
  };

  const item = data?.item;

  return (
    <AdminShell
      title={item ? `${item.name} (${item.id})` : `Item ${id}`}
      subtitle={item ? `${item.category} · ${item.location} · Status: ${statusLabel(item.status)}` : 'Photo evidence timeline'}
      actions={
        <div className="flex items-center gap-2">
          {item?.status === 'MAINTENANCE' && (
            <button
              type="button"
              disabled={resolving}
              onClick={handleResolve}
              className="min-h-[40px] px-4 rounded-[8px] bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <CheckCircle2 size={14} />
              <span>Resolve to available</span>
            </button>
          )}
          <Link
            to="/admin/items"
            className="min-h-[40px] px-4 rounded-[8px] border border-[#E5E5E5] bg-white text-xs font-semibold text-[#171717] flex items-center gap-1.5"
          >
            <ArrowLeft size={14} />
            <span>Inventory</span>
          </Link>
        </div>
      }
    >
      {loading ? (
        <div className="py-12 text-center text-sm text-[#737373]">Loading history…</div>
      ) : !data?.records?.length ? (
        <div className="bg-white border border-[#E5E5E5] rounded-[8px] p-8 text-center">
          <p className="text-sm font-medium text-[#171717]">No borrow records yet for this item.</p>
          <p className="text-xs text-[#737373] mt-1">Out and return photos will appear side by side after the first loan.</p>
        </div>
      ) : (
        <div className="space-y-5">
          {data.records.map((rec) => (
            <article key={rec.id} className="bg-white border border-[#E5E5E5] rounded-[8px] p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-[#F0F0F0]">
                <div>
                  <p className="font-bold text-[#171717]">
                    {rec.borrowerName}{' '}
                    <span className="font-mono text-xs font-normal text-[#737373]">({rec.studentId})</span>
                  </p>
                  <p className="text-xs font-mono text-[#737373] tabular-nums mt-0.5">
                    Out {formatDateTime(rec.borrowedAt)}
                    {rec.returnedAt ? ` · Returned ${formatDateTime(rec.returnedAt)}` : ` · Due ${formatDateTime(rec.expectedReturnAt)}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                  <span className={rec.status === 'ACTIVE' ? 'text-[#171717]' : rec.wasLate ? 'text-red-700' : 'text-emerald-800'}>
                    {rec.status === 'ACTIVE' ? 'Active loan' : rec.wasLate ? 'Late return' : 'On time'}
                  </span>
                  {rec.returnCondition && (
                    <>
                      <span aria-hidden="true" className="text-[#D4D4D4]">·</span>
                      <span className="text-[#171717]">{conditionLabel(rec.returnCondition)}</span>
                    </>
                  )}
                  {rec.flag && (
                    <>
                      <span aria-hidden="true" className="text-[#D4D4D4]">·</span>
                      <span className="text-amber-800">{rec.flag}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Interactive Out / Return photo comparison */}
              <EvidenceCompare
                recordId={rec.id}
                hasOutPhoto={rec.hasOutPhoto}
                hasInPhoto={rec.hasInPhoto}
                auth="admin"
                active={rec.status === 'ACTIVE'}
              />

              {(rec.returnNote || rec.aiVerdict || rec.aiStatus === 'FAILED' || rec.receiptHash) && (
                <div className="rounded-[8px] bg-[#FAFAFA] border border-[#E5E5E5] p-4 space-y-2 text-xs">
                  {rec.returnNote && (
                    <p className="text-[#171717]">
                      <strong>Borrower note:</strong> {rec.returnNote}
                    </p>
                  )}
                  {rec.aiVerdict?.vision && (
                    <p className="text-[#171717]">
                      <strong>AI vision ({Math.round(rec.aiVerdict.vision.confidence * 100)}%):</strong>{' '}
                      {rec.aiVerdict.vision.observation}
                      {rec.aiVerdict.vision.damaged ? ' · Flagged damaged' : ' · No visible damage'}
                      {!rec.aiVerdict.vision.item_matches ? ' · Possible item mismatch' : ''}
                    </p>
                  )}
                  {rec.aiVerdict?.note && (
                    <p className="text-[#525252]">
                      <strong>Note classification:</strong> {rec.aiVerdict.note.severity} ({rec.aiVerdict.note.category})
                    </p>
                  )}
                  {rec.aiStatus === 'FAILED' && (
                    <p className="text-[#737373]">
                      Automated check failed open ({rec.aiVerdict?.error || 'logged error'}).
                    </p>
                  )}
                  {(rec.outPhotoHash || rec.receiptHash) && (
                    <p
                      className="font-mono text-[11px] text-[#737373] truncate pt-1 border-t border-[#E5E5E5]"
                      title={rec.cfRay ? `${rec.receiptHash || rec.outPhotoHash} (cf-ray: ${rec.cfRay})` : (rec.receiptHash || rec.outPhotoHash)}
                    >
                      Proof SHA-256: {rec.receiptHash ? `${rec.receiptHash.slice(0, 16)}…${rec.receiptHash.slice(-8)}` : `out ${rec.outPhotoHash.slice(0, 16)}…`}
                      {rec.edgeColo ? ` · Edge PoP: ${rec.edgeColo}` : ''}
                      {rec.cfRay ? ` · Ray ${rec.cfRay.slice(0, 12)}` : ''}
                    </p>
                  )}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </AdminShell>
  );
}
