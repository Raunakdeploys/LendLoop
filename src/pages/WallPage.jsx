import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, Lock, Trophy, AlertTriangle, Wrench } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatCountdown, formatHoldCountdown, formatPriceLabel, formatTime } from '../lib/format.js';

function SectionGroup({ title, subtitle, count, tone = 'slate', items, now, kind }) {
  if (!items.length) return null;

  const toneMap = {
    red: 'text-red-700 bg-red-50 border-red-200',
    amber: 'text-amber-800 bg-amber-50 border-amber-200',
    blue: 'text-blue-700 bg-blue-50 border-blue-200',
    emerald: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    orange: 'text-orange-800 bg-orange-50 border-orange-200',
  };

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-[#0F172A] flex items-center gap-2">
            <span>{title}</span>
            <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border tabular-nums ${toneMap[tone]}`}>
              {count}
            </span>
          </h2>
          {subtitle && <p className="text-xs text-[#64748B] mt-0.5">{subtitle}</p>}
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
        {items.map((item) => {
          const isOverdue = kind === 'overdue';
          const isHeld = kind === 'held';
          const isBorrowed = kind === 'borrowed';
          const isMaint = kind === 'maintenance';

          const cardClass = isOverdue
            ? 'border-red-300 bg-red-50/40'
            : isHeld
            ? 'border-amber-300 bg-amber-50/40'
            : isBorrowed
            ? 'border-blue-200 bg-white'
            : isMaint
            ? 'border-orange-200 bg-orange-50/30'
            : 'border-[#E2E8F0] bg-white hover:border-emerald-300';

          return (
            <Link
              key={item.id}
              to={`/item/${item.id}`}
              className={`group rounded-2xl border p-4 transition-all hover:shadow-sm flex flex-col justify-between gap-3 ${cardClass}`}
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs mb-1.5">
                  <span className="font-mono font-semibold text-[#64748B]">{item.id}</span>
                  {isOverdue && (
                    <span className="inline-flex items-center gap-1 font-semibold text-red-700">
                      <AlertTriangle size={13} /> Overdue
                    </span>
                  )}
                  {isHeld && (
                    <span className="inline-flex items-center gap-1 font-semibold text-amber-800 tabular-nums">
                      <Lock size={13} /> {formatHoldCountdown(item.holdExpiresAt, now)} left
                    </span>
                  )}
                  {isBorrowed && (
                    <span className="inline-flex items-center gap-1 font-semibold text-blue-700">
                      <Clock size={13} /> Borrowed
                    </span>
                  )}
                  {isMaint && (
                    <span className="inline-flex items-center gap-1 font-semibold text-orange-800">
                      <Wrench size={13} /> Checking
                    </span>
                  )}
                  {kind === 'ready' && (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                      <CheckCircle2 size={13} /> Ready
                    </span>
                  )}
                </div>

                <h3 className="text-[15px] font-bold text-[#0F172A] leading-snug">{item.name}</h3>
                <p className="text-xs text-[#64748B] mt-0.5 truncate">
                  {item.category} · {item.location}
                </p>
              </div>

              <div className="pt-2.5 border-t border-black/5 flex items-center justify-between gap-2 text-xs">
                {isOverdue || isBorrowed ? (
                  <>
                    <span className="font-medium text-[#334155]">With {item.borrowerFirstName}</span>
                    <span className={`font-mono font-semibold tabular-nums ${isOverdue ? 'text-red-700' : 'text-blue-700'}`}>
                      {isOverdue ? formatCountdown(item.expectedReturnAt, now) : `Due ${formatTime(item.expectedReturnAt)}`}
                    </span>
                  </>
                ) : isHeld ? (
                  <>
                    <span className="font-medium text-amber-950">Locked by {item.holderFirstName}</span>
                    <span className="font-semibold text-amber-800">Checkout</span>
                  </>
                ) : (
                  <>
                    <span className={`font-semibold ${item.pricingMode === 'PAID' ? 'text-[#0F172A]' : 'text-emerald-700'}`}>
                      {formatPriceLabel(item)}
                    </span>
                    <span className="inline-flex items-center gap-0.5 font-semibold text-blue-600 group-hover:translate-x-0.5 transition-transform">
                      {kind === 'ready' ? 'Borrow' : 'Open'} <ArrowRight size={13} />
                    </span>
                  </>
                )}
              </div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

export function WallPage() {
  const [wall, setWall] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState('');
  const [liveState, setLiveState] = useState({ connected: false, transport: 'none' });
  const [activeTab, setActiveTab] = useState('ALL');

  useEffect(() => {
    let active = true;
    const fetchWall = () => {
      apiFetch('/api/public/wall', { auth: 'none' })
        .then((data) => {
          if (active) {
            setWall(data);
            setError('');
          }
        })
        .catch((err) => {
          if (active) setError(err.message);
        });
    };

    fetchWall();

    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (
          type === 'wall:refresh' ||
          type === 'overdue' ||
          type === 'hold:acquired' ||
          type === 'hold:released'
        ) {
          fetchWall();
        }
      },
      onStatusChange: (status) => {
        if (active) setLiveState(status);
      },
    });

    const fallbackPoll = setInterval(fetchWall, 20000);
    const tick = setInterval(() => setNow(Date.now()), 1000);

    return () => {
      active = false;
      unsubscribe();
      clearInterval(fallbackPoll);
      clearInterval(tick);
    };
  }, []);

  const allItems = wall?.items || [];
  const overdueItems = allItems.filter((i) => i.status === 'BORROWED' && i.expectedReturnAt < now);
  const heldItems = allItems.filter((i) => i.status === 'AVAILABLE' && Boolean(i.isHeld) && i.holdExpiresAt > now);
  const borrowedItems = allItems.filter((i) => i.status === 'BORROWED' && i.expectedReturnAt >= now);
  const maintenanceItems = allItems.filter((i) => i.status === 'MAINTENANCE');
  const readyItems = allItems.filter((i) => i.status === 'AVAILABLE' && !(Boolean(i.isHeld) && i.holdExpiresAt > now));
  const stats = wall?.stats;

  const summaryTiles = [
    { id: 'READY', label: 'Ready now', value: stats ? readyItems.length : '—', color: 'text-emerald-700', ring: 'border-emerald-200 bg-emerald-50/50' },
    { id: 'HELD', label: 'On hold', value: stats ? heldItems.length : '—', color: 'text-amber-700', ring: 'border-amber-200 bg-amber-50/50' },
    { id: 'OUT', label: 'Checked out', value: stats ? overdueItems.length + borrowedItems.length : '—', color: overdueItems.length > 0 ? 'text-red-700' : 'text-blue-700', ring: overdueItems.length > 0 ? 'border-red-200 bg-red-50/50' : 'border-blue-200 bg-blue-50/50' },
    { id: 'ALL', label: 'On-time rate', value: stats && stats.onTimePct !== null ? `${stats.onTimePct}%` : '—', color: 'text-[#0F172A]', ring: 'border-[#E2E8F0] bg-white' },
  ];

  return (
    <Layout wide>
      {/* Clear, plain-English header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
        <div>
          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700 mb-1.5">
            <span className={`w-2 h-2 rounded-full ${liveState.connected ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`} />
            <span>{liveState.connected ? 'Updating live' : 'Syncing status'}</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0F172A]">
            Live Gear Status
          </h1>
          <p className="text-sm text-[#64748B] mt-1">
            See instantly what is free to borrow, locked in checkout, or out with someone else.
          </p>
        </div>

        <Link
          to="/"
          className="min-h-[42px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold inline-flex items-center justify-center gap-1.5 shadow-sm shadow-blue-600/20 self-start sm:self-auto"
        >
          <span>Browse &amp; borrow</span>
          <ArrowRight size={15} />
        </Link>
      </div>

      {/* Clickable color-coded summary cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 mb-7">
        {summaryTiles.map((tile) => {
          const selected = activeTab === tile.id && tile.id !== 'ALL';
          return (
            <button
              key={tile.label}
              type="button"
              onClick={() => setActiveTab((prev) => (prev === tile.id ? 'ALL' : tile.id))}
              className={`rounded-2xl border p-4 sm:p-5 text-left transition-all cursor-pointer ${tile.ring} ${
                selected ? 'ring-2 ring-[#2563EB] ring-offset-1' : 'hover:shadow-sm'
              }`}
            >
              <p className="text-xs font-semibold text-[#64748B]">{tile.label}</p>
              <p className={`text-3xl sm:text-4xl font-bold font-mono tabular-nums mt-1 leading-none ${tile.color}`}>
                {tile.value}
              </p>
              {tile.id === 'OUT' && overdueItems.length > 0 && (
                <p className="text-xs font-semibold text-red-700 mt-1.5">
                  {overdueItems.length} overdue
                </p>
              )}
              {tile.id === 'ALL' && stats && (
                <p className="text-xs text-[#64748B] mt-1.5 tabular-nums">
                  {stats.borrowsToday} {stats.borrowsToday === 1 ? 'borrow' : 'borrows'} today
                </p>
              )}
            </button>
          );
        })}
      </section>

      {error && (
        <div className="mb-5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
          {error}
        </div>
      )}

      {/* Main grouped status board + compact Top Returners */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-9 space-y-8 min-w-0">
          {activeTab !== 'ALL' && (
            <div className="flex items-center justify-between text-xs text-[#64748B]">
              <span>Showing filtered view</span>
              <button
                type="button"
                onClick={() => setActiveTab('ALL')}
                className="font-semibold text-[#2563EB] hover:underline cursor-pointer"
              >
                Show all groups
              </button>
            </div>
          )}

          {(activeTab === 'ALL' || activeTab === 'OUT') && (
            <SectionGroup
              title="Overdue"
              subtitle="Past the promised return time — please bring these back."
              count={overdueItems.length}
              tone="red"
              items={overdueItems}
              now={now}
              kind="overdue"
            />
          )}

          {(activeTab === 'ALL' || activeTab === 'HELD') && (
            <SectionGroup
              title="On hold right now"
              subtitle="Temporarily locked for 2 minutes while someone finishes checkout."
              count={heldItems.length}
              tone="amber"
              items={heldItems}
              now={now}
              kind="held"
            />
          )}

          {(activeTab === 'ALL' || activeTab === 'OUT') && (
            <SectionGroup
              title="Checked out"
              subtitle="Currently with a borrower."
              count={borrowedItems.length}
              tone="blue"
              items={borrowedItems}
              now={now}
              kind="borrowed"
            />
          )}

          {(activeTab === 'ALL' || activeTab === 'READY') && (
            <SectionGroup
              title="Ready to borrow"
              subtitle="Tap any item to hold and check it out immediately."
              count={readyItems.length}
              tone="emerald"
              items={readyItems}
              now={now}
              kind="ready"
            />
          )}

          {activeTab === 'ALL' && (
            <SectionGroup
              title="Being checked"
              subtitle="Temporarily paused for inspection."
              count={maintenanceItems.length}
              tone="orange"
              items={maintenanceItems}
              now={now}
              kind="maintenance"
            />
          )}

          {wall && allItems.length > 0 && activeTab !== 'ALL' && (
            ((activeTab === 'HELD' && heldItems.length === 0) ||
              (activeTab === 'OUT' && overdueItems.length + borrowedItems.length === 0) ||
              (activeTab === 'READY' && readyItems.length === 0)) && (
              <div className="rounded-2xl bg-white border border-[#E2E8F0] p-10 text-center">
                <p className="text-sm font-semibold text-[#0F172A]">Nothing in this group right now.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab('ALL')}
                  className="mt-3 text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer"
                >
                  Show all items
                </button>
              </div>
            )
          )}
        </div>

        <aside className="xl:col-span-3 min-w-0">
          <div className="rounded-2xl bg-white border border-[#E2E8F0] p-5">
            <div className="flex items-center gap-2 mb-1">
              <Trophy size={18} className="text-amber-500" />
              <h2 className="text-base font-bold text-[#0F172A]">Top Returners</h2>
            </div>
            <p className="text-xs text-[#64748B] mb-4">
              Ranked by returning on time and in good condition.
            </p>
            {!wall?.leaderboard?.length ? (
              <p className="text-xs text-[#64748B] leading-relaxed bg-[#F8FAFC] rounded-xl p-3.5 border border-[#E2E8F0]">
                No completed returns yet. Be the first to return an item and claim #1.
              </p>
            ) : (
              <ol className="space-y-2.5">
                {wall.leaderboard.map((entry, idx) => (
                  <li
                    key={`${entry.firstName}-${idx}`}
                    className="flex items-center justify-between py-2.5 px-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0]"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className={`w-6 h-6 rounded-full text-xs font-bold flex items-center justify-center shrink-0 ${
                        idx === 0 ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'
                      }`}>
                        {idx + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#0F172A] truncate">{entry.firstName}</p>
                        <p className="text-[11px] text-[#64748B] tabular-nums">
                          {entry.returnedCount} {entry.returnedCount === 1 ? 'return' : 'returns'}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-lg font-bold text-blue-700 tabular-nums">
                      {entry.score}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </aside>
      </div>
    </Layout>
  );
}
