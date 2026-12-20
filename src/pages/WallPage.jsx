import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Trophy } from 'lucide-react';
import { LoopLogo } from '../components/Logo.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatCountdown, formatHoldCountdown, formatPriceLabel, formatTime } from '../lib/format.js';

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
    <div className="min-h-screen overflow-x-hidden bg-[#171717] text-[#FAFAFA] p-5 sm:p-8 flex flex-col">
      {/* Header */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-white/10">
        <div className="flex items-center gap-3.5">
          <LoopLogo size={38} dark />
          <div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight leading-none">
              LENDLOOP Live Wall
            </h1>
            <p className="text-xs sm:text-sm text-[#A3A3A3] mt-1">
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
              className={`hidden sm:inline-block font-mono text-xs font-medium tabular-nums px-2.5 py-1 rounded-[8px] border ${
                nextDueAt <= now
                  ? 'border-red-500/60 bg-red-950/50 text-red-300'
                  : 'border-white/15 bg-white/5 text-[#D4D4D4]'
              }`}
            >
              Alarm: {formatCountdown(nextDueAt, now)}
            </span>
          )}
          <span className="font-mono text-lg sm:text-xl text-white tabular-nums">
            {formatTime(now)}
          </span>
          <Link
            to="/"
            className="min-h-[40px] px-3.5 rounded-[8px] bg-white/10 hover:bg-white/15 text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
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
            className="rounded-[8px] bg-white/[0.04] border border-white/10 p-5 sm:p-6"
          >
            <p className="text-xs sm:text-sm text-[#A3A3A3]">{tile.label}</p>
            <p
              className={`text-4xl sm:text-5xl font-semibold font-mono tabular-nums mt-2 leading-none ${
                tile.warn
                  ? 'text-red-400'
                  : tile.accent
                  ? 'text-white'
                  : 'text-white'
              }`}
            >
              {tile.value}
            </p>
            {tile.warn && (
              <p className="text-xs text-red-400 font-medium mt-2 tabular-nums">
                {stats.overdue} overdue
              </p>
            )}
            {tile.accent && stats?.held > 0 && (
              <p className="text-xs text-amber-300 font-medium mt-2 tabular-nums">
                {stats.held} on hold
              </p>
            )}
          </div>
        ))}
      </section>

      {error && (
        <div className="mb-4 p-3 rounded-[8px] bg-red-950/60 border border-red-500/40 text-xs text-red-200">
          {error}
        </div>
      )}

      {/* Main grid: live items + Top-5 Loop Scores */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 flex-1">
        <section className="xl:col-span-9 min-w-0">
          <h2 className="text-sm font-medium text-[#A3A3A3] mb-3">
            Equipment status ({wall?.items?.length || 0})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {(wall?.items || []).map((item) => {
              const isOverdue = item.status === 'BORROWED' && item.expectedReturnAt < now;
              const isHeldNow = item.status === 'AVAILABLE' && Boolean(item.isHeld) && item.holdExpiresAt > now;
              return (
                <div
                  key={item.id}
                  className={`rounded-[8px] p-5 border transition-colors ${
                    isOverdue
                      ? 'bg-red-950/40 border-red-500 animate-overdue'
                      : isHeldNow
                      ? 'bg-amber-950/30 border-amber-400/60'
                      : item.status === 'AVAILABLE'
                      ? 'bg-white/[0.04] border-white/10'
                      : item.status === 'MAINTENANCE'
                      ? 'bg-amber-950/30 border-amber-500/50'
                      : 'bg-white/[0.08] border-white/30'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs mb-2">
                    <span className="font-mono text-[#A3A3A3] tabular-nums">{item.id}</span>
                    <span
                      className={`font-medium tabular-nums ${
                        isOverdue
                          ? 'text-red-400'
                          : isHeldNow
                          ? 'text-amber-300'
                          : item.status === 'AVAILABLE'
                          ? 'text-emerald-400'
                          : item.status === 'MAINTENANCE'
                          ? 'text-amber-300'
                          : 'text-white'
                      }`}
                    >
                      {isOverdue
                        ? 'OVERDUE'
                        : isHeldNow
                        ? `On hold · ${formatHoldCountdown(item.holdExpiresAt, now)}`
                        : item.status === 'AVAILABLE'
                        ? 'Available'
                        : item.status === 'MAINTENANCE'
                        ? 'Checking'
                        : 'Borrowed'}
                    </span>
                  </div>
                  <h3 className="text-xl font-semibold leading-snug text-white">{item.name}</h3>
                  {item.status === 'BORROWED' ? (
                    <div className="mt-4 pt-3 border-t border-white/10 flex items-end justify-between gap-2">
                      <div>
                        <p className="text-xs text-[#A3A3A3]">With</p>
                        <p className="text-base font-medium text-white">{item.borrowerFirstName}</p>
                      </div>
                      <div className="text-right">
                        <p className={`font-mono text-sm font-medium tabular-nums ${isOverdue ? 'text-red-400' : 'text-white'}`}>
                          {formatCountdown(item.expectedReturnAt, now)}
                        </p>
                        <p className="text-[11px] text-[#A3A3A3] font-mono tabular-nums">
                          Due {formatTime(item.expectedReturnAt)}
                        </p>
                      </div>
                    </div>
                  ) : isHeldNow ? (
                    <div className="mt-4 pt-3 border-t border-white/10 flex items-end justify-between gap-2">
                      <div>
                        <p className="text-xs text-amber-200/80">Locked by</p>
                        <p className="text-base font-medium text-white">{item.holderFirstName}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-sm font-medium text-amber-300 tabular-nums">
                          {formatHoldCountdown(item.holdExpiresAt, now)} left
                        </p>
                        <p className="text-[11px] text-[#A3A3A3]">Checkout hold</p>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-4 pt-3 border-t border-white/10 text-xs text-[#A3A3A3] flex items-center justify-between gap-2">
                      <span className="truncate">{item.category} · {item.location}</span>
                      <span className="font-mono text-white font-medium shrink-0">{formatPriceLabel(item)}</span>
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* Leaderboard */}
        <aside className="xl:col-span-3 min-w-0">
          <div className="rounded-[8px] bg-white/[0.04] border border-white/10 p-5 h-full">
            <div className="flex items-center gap-2 mb-4">
              <Trophy size={18} className="text-white" />
              <h2 className="text-base font-semibold text-white">Top Loop Scores</h2>
            </div>
            {!wall?.leaderboard?.length ? (
              <p className="text-sm text-[#A3A3A3] leading-relaxed">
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
                      <span className="font-mono text-xs text-[#A3A3A3] tabular-nums w-4">
                        {idx + 1}.
                      </span>
                      <div>
                        <p className="text-base font-medium text-white">{entry.firstName}</p>
                        <p className="text-xs text-[#A3A3A3] tabular-nums">
                          {entry.returnedCount} {entry.returnedCount === 1 ? 'return' : 'returns'}
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-2xl font-semibold text-white tabular-nums">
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
