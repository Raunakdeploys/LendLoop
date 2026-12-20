import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Trophy } from 'lucide-react';
import { LoopLogo } from '../components/Logo.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatCountdown, formatPriceLabel, formatTime } from '../lib/format.js';

export function WallPage() {
  const [wall, setWall] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useState('');
  const [liveState, setLiveState] = useState({ connected: false, transport: 'none' });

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
        if (type === 'wall:refresh' || type === 'overdue') {
          fetchWall();
        }
      },
      onStatusChange: (status) => {
        if (active) setLiveState(status);
      },
    });

    // Slow safety resync only (primary updates arrive via instant live push)
    const fallbackPoll = setInterval(fetchWall, 20000);
    const tick = setInterval(() => setNow(Date.now()), 1000);

    return () => {
      active = false;
      unsubscribe();
      clearInterval(fallbackPoll);
      clearInterval(tick);
    };
  }, []);

  const stats = wall?.stats;
  const activeDueTimes = (wall?.items || [])
    .filter((i) => i.status === 'BORROWED' && i.expectedReturnAt)
    .map((i) => Number(i.expectedReturnAt))
    .sort((a, b) => a - b);
  const nextDueAt = activeDueTimes.length ? activeDueTimes[0] : null;

  return (
    <div className="min-h-screen bg-[#111827] text-[#F8F9F5] p-5 sm:p-8 flex flex-col">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-white/10">
        <div className="flex items-center gap-3.5">
          <LoopLogo size={38} dark />
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-none">
              LENDLOOP Live Wall
            </h1>
            <p className="text-xs sm:text-sm text-[#94A3B8] mt-1">
              Scan any sticker to borrow ·{' '}
              {liveState.connected
                ? liveState.transport === 'ws'
                  ? 'Live via DO WebSocket'
                  : 'Live push'
                : 'Auto-syncing'}
              {wall?.edgeColo ? ` · Edge ${wall.edgeColo}` : ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4">
          {nextDueAt && (
            <span
              className={`hidden sm:inline-block font-mono text-xs font-semibold tabular-nums px-2.5 py-1 rounded-md border ${
                nextDueAt <= now
                  ? 'border-red-500/60 bg-red-950/50 text-red-300'
                  : 'border-white/15 bg-white/5 text-[#CBD5E1]'
              }`}
            >
              Alarm: {formatCountdown(nextDueAt, now)}
            </span>
          )}
          <span className="font-mono text-lg sm:text-xl text-[#B8F36B] tabular-nums">
            {formatTime(now)}
          </span>
          <Link
            to="/"
            className="min-h-[40px] px-3.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </Link>
        </div>
      </header>

      {/* Big stats strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 my-6">
        {[
          { label: 'Available now', value: stats ? stats.available : '—', accent: true },
          { label: 'Checked out', value: stats ? stats.borrowed : '—', warn: stats?.overdue > 0 },
          { label: 'Borrows today', value: stats ? stats.borrowsToday : '—' },
          {
            label: 'On-time returns',
            value: stats && stats.onTimePct !== null ? `${stats.onTimePct}%` : '—',
          },
        ].map((tile) => (
          <div
            key={tile.label}
            className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 sm:p-6"
          >
            <p className="text-xs sm:text-sm text-[#94A3B8]">{tile.label}</p>
            <p
              className={`text-4xl sm:text-5xl font-bold font-mono tabular-nums mt-2 leading-none ${
                tile.warn
                  ? 'text-red-400'
                  : tile.accent
                  ? 'text-[#B8F36B]'
                  : 'text-white'
              }`}
            >
              {tile.value}
            </p>
            {tile.warn && (
              <p className="text-xs text-red-400 font-semibold mt-2 tabular-nums">
                {stats.overdue} overdue
              </p>
            )}
          </div>
        ))}
      </section>

      {error && (
        <div className="mb-4 p-3 rounded-xl bg-red-950/60 border border-red-500/40 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Main grid: live items + Top-5 Loop Scores */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 flex-1">
        <section className="xl:col-span-9">
          <h2 className="text-sm font-semibold text-[#94A3B8] mb-3">
            Equipment status ({wall?.items?.length || 0})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(wall?.items || []).map((item) => {
              const isOverdue = item.status === 'BORROWED' && item.expectedReturnAt < now;
              return (
                <div
                  key={item.id}
                  className={`rounded-2xl p-5 border transition-colors ${
                    isOverdue
                      ? 'bg-red-950/40 border-red-500 animate-overdue'
                      : item.status === 'AVAILABLE'
                      ? 'bg-white/[0.04] border-white/10'
                      : item.status === 'MAINTENANCE'
                      ? 'bg-amber-950/30 border-amber-500/50'
                      : 'bg-white/[0.08] border-[#B8F36B]/40'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs mb-2">
                    <span className="font-mono text-[#94A3B8] tabular-nums">{item.id}</span>
                    <span
                      className={`font-semibold ${
                        isOverdue
                          ? 'text-red-400'
                          : item.status === 'AVAILABLE'
                          ? 'text-[#B8F36B]'
                          : item.status === 'MAINTENANCE'
                          ? 'text-amber-300'
                          : 'text-white'
                      }`}
                    >
                      {isOverdue
                        ? 'OVERDUE'
                        : item.status === 'AVAILABLE'
                        ? 'Available'
                        : item.status === 'MAINTENANCE'
                        ? 'Checking'
                        : 'Borrowed'}
                    </span>
                  </div>
                  <h3 className="text-xl font-bold leading-snug text-white">{item.name}</h3>
                  {item.status === 'BORROWED' ? (
                    <div className="mt-4 pt-3 border-t border-white/10 flex items-end justify-between gap-2">
                      <div>
                        <p className="text-xs text-[#94A3B8]">With</p>
                        <p className="text-base font-semibold text-white">{item.borrowerFirstName}</p>
                      </div>
                      <div className="text-right">
                        <p className={`font-mono text-sm font-semibold tabular-nums ${isOverdue ? 'text-red-400' : 'text-[#B8F36B]'}`}>
                          {formatCountdown(item.expectedReturnAt, now)}
                        </p>
                        <p className="text-[11px] text-[#94A3B8] font-mono tabular-nums">
                          Due {formatTime(item.expectedReturnAt)}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-4 pt-3 border-t border-white/10 text-xs text-[#94A3B8] flex items-center justify-between gap-2">
                      <span className="truncate">{item.category} · {item.location}</span>
                      <span className="font-mono text-[#B8F36B] font-semibold shrink-0">{formatPriceLabel(item)}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Leaderboard */}
        <aside className="xl:col-span-3">
          <div className="rounded-2xl bg-white/[0.04] border border-white/10 p-5 h-full">
            <div className="flex items-center gap-2 mb-4">
              <Trophy size={18} className="text-[#B8F36B]" />
              <h2 className="text-base font-bold text-white">Top Loop Scores</h2>
            </div>
            {!wall?.leaderboard?.length ? (
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                No returned loans yet. First clean return sets the board.
              </p>
            ) : (
              <ol className="space-y-3">
                {wall.leaderboard.map((entry, idx) => (
                  <li
                    key={`${entry.firstName}-${idx}`}
                    className="flex items-center justify-between py-2.5 border-b border-white/10 last:border-b-0"
                  >
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-xs text-[#94A3B8] tabular-nums w-4">
                        {idx + 1}.
                      </span>
                      <div>
                        <p className="text-base font-semibold text-white">{entry.firstName}</p>
                        <p className="text-xs text-[#94A3B8] tabular-nums">
                          {entry.returnedCount} {entry.returnedCount === 1 ? 'return' : 'returns'}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-2xl font-bold text-[#B8F36B] tabular-nums">
                      {entry.score}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
