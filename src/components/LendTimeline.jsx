import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Lock,
  Radio,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api.js';
import { formatHHMM, formatElapsed, formatRemaining } from '../lib/lendUtils.js';

const EVENT_META = {
  LOCKED: { label: 'Locked', Icon: Lock, tone: 'text-amber-700 bg-amber-50 border-amber-200' },
  PICKUP_SUBMITTED: { label: 'Photo submitted', Icon: Camera, tone: 'text-sky-700 bg-sky-50 border-sky-200' },
  HANDOVER_CONFIRMED: { label: 'Lender confirmed handover (timer started)', Icon: CheckCircle2, tone: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  EXTENSION_REQUESTED: { label: 'Extension requested', Icon: Clock, tone: 'text-amber-700 bg-amber-50 border-amber-200' },
  EXTENSION_APPROVED: { label: 'Extension approved', Icon: CheckCircle2, tone: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  EXTENSION_DECLINED: { label: 'Extension declined', Icon: XCircle, tone: 'text-slate-700 bg-slate-50 border-slate-200' },
  OVERDUE: { label: 'Overdue', Icon: AlertTriangle, tone: 'text-red-700 bg-red-50 border-red-200' },
  RETURN_TICKED: { label: 'Return ticked by receiver', Icon: RotateCcw, tone: 'text-sky-700 bg-sky-50 border-sky-200' },
  RETURN_PHOTO: { label: 'Return photo uploaded by lender', Icon: Camera, tone: 'text-indigo-700 bg-indigo-50 border-indigo-200' },
  RETURN_CONFIRMED: { label: 'Lender confirmed return', Icon: CheckCircle2, tone: 'text-emerald-700 bg-emerald-50 border-emerald-200' },
  REPORTED_NOT_RETURNED: { label: 'Reported not returned', Icon: AlertTriangle, tone: 'text-red-700 bg-red-50 border-red-200' },
  CANCELLED: { label: 'Cancelled', Icon: XCircle, tone: 'text-slate-700 bg-slate-50 border-slate-200' },
  EXPIRED: { label: 'Expired (no pickup photo)', Icon: XCircle, tone: 'text-slate-700 bg-slate-50 border-slate-200' },
};

export function LendTimeline({ requestId, request, now = Date.now(), compact = false }) {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!requestId) return undefined;
    let active = true;
    const load = () => {
      apiFetch(`/api/lend/requests/${requestId}/timeline`, { auth: 'user' })
        .then((res) => {
          if (!active) return;
          setEvents(res.events || []);
          setError('');
        })
        .catch((err) => {
          if (active) setError(err.message || 'Could not load timeline');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [requestId]);

  const inUseActive = request && (request.status === 'LENT' || request.status === 'RETURN_PENDING');
  const isOverdue = inUseActive && request.dueAt && now > request.dueAt;

  // Insert live pulsing IN USE row right after HANDOVER_CONFIRMED
  const handoverIdx = events.findIndex((e) => e.event === 'HANDOVER_CONFIRMED');

  if (loading && events.length === 0) {
    return <p className="text-xs text-[#64748B] py-2">Loading timeline…</p>;
  }
  if (error && events.length === 0) {
    return <p className="text-xs text-red-700 py-2">{error}</p>;
  }
  if (events.length === 0) {
    return <p className="text-xs text-[#64748B] py-2">No timeline events yet.</p>;
  }

  const renderInUseRow = () => (
    <li key="live-in-use" className="relative pl-8 pb-4">
      <span
        className={`absolute -left-3 top-0.5 w-6 h-6 rounded-full border flex items-center justify-center ${
          isOverdue
            ? 'text-red-700 bg-red-50 border-red-300 animate-pulse'
            : 'text-emerald-700 bg-emerald-50 border-emerald-300 animate-pulse'
        }`}
      >
        <Radio size={12} />
      </span>
      <div className={`rounded-lg border px-3 py-2 text-xs ${isOverdue ? 'bg-red-50 border-red-200 text-red-900' : 'bg-emerald-50 border-emerald-200 text-emerald-900'}`}>
        <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
          <span>{isOverdue ? 'OVERDUE · IN USE' : 'IN USE (live)'}</span>
          <span className="tabular-nums font-mono">
            Lent for {formatElapsed(request.lentStartedAt, now)} · {formatRemaining(request.dueAt, now)}
          </span>
        </div>
      </div>
    </li>
  );

  return (
    <div className={compact ? 'mt-3' : 'mt-4'}>
      <h4 className="text-xs font-semibold uppercase tracking-wider text-[#64748B] mb-3">
        Timeline
      </h4>
      <ol className="relative border-l border-[#E2E8F0] ml-3 space-y-0">
        {events.map((evt, idx) => {
          const meta = EVENT_META[evt.event] || {
            label: evt.event,
            Icon: Clock,
            tone: 'text-slate-700 bg-slate-50 border-slate-200',
          };
          const Icon = meta.Icon;
          return (
            <React.Fragment key={evt.id}>
              <li className="relative pl-8 pb-4 last:pb-0">
                <span className={`absolute -left-3 top-0.5 w-6 h-6 rounded-full border flex items-center justify-center ${meta.tone}`}>
                  <Icon size={12} />
                </span>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-xs font-semibold text-[#0F172A]">{meta.label}</span>
                  <span className="text-[11px] font-mono text-[#64748B] tabular-nums shrink-0">
                    {formatHHMM(evt.createdAt)}
                  </span>
                </div>
                {evt.details && (
                  <p className="text-xs text-[#475569] mt-0.5 break-words">{evt.details}</p>
                )}
              </li>
              {inUseActive && idx === handoverIdx && renderInUseRow()}
            </React.Fragment>
          );
        })}
        {inUseActive && handoverIdx === -1 && renderInUseRow()}
      </ol>
    </div>
  );
}
