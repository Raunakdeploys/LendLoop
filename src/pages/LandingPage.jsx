import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BatteryCharging,
  Cable,
  Cpu,
  Mouse,
  Package,
  Plus,
  ScanLine,
  Search,
  Zap,
} from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { QrScannerModal } from '../components/QrScannerModal.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatHoldCountdown, formatPriceLabel, formatTime, statusLabel } from '../lib/format.js';

function getCategoryStyle(category) {
  const key = String(category || '').toLowerCase();
  if (key.includes('charger')) {
    return {
      bucket: 'Chargers',
      Icon: Zap,
      bg: 'bg-blue-50',
      iconColor: 'text-blue-600',
      ring: 'bg-blue-100/80',
    };
  }
  if (key.includes('power')) {
    return {
      bucket: 'Power',
      Icon: BatteryCharging,
      bg: 'bg-emerald-50',
      iconColor: 'text-emerald-600',
      ring: 'bg-emerald-100/80',
    };
  }
  if (key.includes('cable') || key.includes('adapter') || key.includes('hub')) {
    return {
      bucket: 'Adapters & Cables',
      Icon: Cable,
      bg: 'bg-violet-50',
      iconColor: 'text-violet-600',
      ring: 'bg-violet-100/80',
    };
  }
  if (key.includes('mouse') || key.includes('peripheral') || key.includes('keyboard')) {
    return {
      bucket: 'Peripherals',
      Icon: Mouse,
      bg: 'bg-amber-50',
      iconColor: 'text-amber-600',
      ring: 'bg-amber-100/80',
    };
  }
  if (key.includes('lab')) {
    return {
      bucket: 'Accessories',
      Icon: Cpu,
      bg: 'bg-cyan-50',
      iconColor: 'text-cyan-600',
      ring: 'bg-cyan-100/80',
    };
  }
  return {
    bucket: 'Accessories',
    Icon: Package,
    bg: 'bg-rose-50',
    iconColor: 'text-rose-600',
    ring: 'bg-rose-100/80',
  };
}

const CATEGORY_ORDER = ['All', 'Chargers', 'Power', 'Adapters & Cables', 'Peripherals', 'Accessories'];

export function LandingPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [onlyReady, setOnlyReady] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let active = true;
    const loadItems = () => {
      apiFetch('/api/public/items', { auth: 'none' })
        .then((data) => {
          if (active) setItems(data.items || []);
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
    };
    loadItems();

    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (
          type === 'wall:refresh' ||
          type === 'overdue' ||
          type === 'hold:acquired' ||
          type === 'hold:released'
        ) {
          loadItems();
        }
      },
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const hasHeldItems = items.some((i) => i.isHeld && i.holdExpiresAt && i.holdExpiresAt > now);
  useEffect(() => {
    if (!hasHeldItems) return undefined;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (items.some((i) => i.isHeld && i.holdExpiresAt && i.holdExpiresAt <= current)) {
        apiFetch('/api/public/items', { auth: 'none' })
          .then((data) => setItems(data.items || []))
          .catch(() => {});
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [hasHeldItems, items]);

  const handleGo = (e) => {
    e.preventDefault();
    const clean = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!clean) {
      setCodeError('Type the short code printed on the sticker (e.g. CHR65W).');
      return;
    }
    setCodeError('');
    navigate(`/item/${clean}`);
  };

  const availableCategories = useMemo(() => {
    const present = new Set(items.map((item) => getCategoryStyle(item.category).bucket));
    return CATEGORY_ORDER.filter((cat) => cat === 'All' || present.has(cat));
  }, [items]);

  const filtered = items.filter((item) => {
    const isHeldNow = item.status === 'AVAILABLE' && Boolean(item.isHeld) && item.holdExpiresAt > now;
    if (categoryFilter !== 'All' && getCategoryStyle(item.category).bucket !== categoryFilter) {
      return false;
    }
    if (onlyReady && (item.status !== 'AVAILABLE' || isHeldNow)) {
      return false;
    }
    if (onlyFree && item.pricingMode === 'PAID') {
      return false;
    }
    return true;
  });

  const readyCount = items.filter((i) => i.status === 'AVAILABLE' && !(i.isHeld && i.holdExpiresAt > now)).length;
  const heldCount = items.filter((i) => i.status === 'AVAILABLE' && Boolean(i.isHeld) && i.holdExpiresAt > now).length;
  const borrowedCount = items.filter((i) => i.status === 'BORROWED').length;

  return (
    <Layout wide>
      {/* Focused welcome & quick actions */}
      <section className="rounded-2xl bg-gradient-to-br from-blue-600 via-blue-600 to-indigo-700 text-white p-6 sm:p-8 shadow-sm shadow-blue-900/10 mb-7">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="max-w-xl">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight leading-tight">
              Borrow shared gear in seconds.
            </h1>
            <p className="text-blue-100 text-sm sm:text-[15px] mt-2 leading-relaxed">
              Scan a sticker or tap an item below to lock it for 2 minutes while you check out.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="min-h-[46px] px-5 rounded-xl bg-white hover:bg-blue-50 text-blue-700 text-sm font-bold shadow-sm inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <ScanLine size={18} strokeWidth={2.2} />
                <span>Scan QR sticker</span>
              </button>
              <Link
                to="/register"
                className="min-h-[46px] px-5 rounded-xl bg-blue-500/35 hover:bg-blue-500/50 border border-white/30 text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
              >
                <Plus size={18} strokeWidth={2.2} />
                <span>List your gear</span>
              </Link>
            </div>
          </div>

          <div className="flex flex-col gap-3 lg:items-end min-w-0">
            <form onSubmit={handleGo} className="flex items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-56">
                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <label htmlFor="item-code-input" className="sr-only">Enter item code</label>
                <input
                  id="item-code-input"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  placeholder="Code (e.g. CHR65W)"
                  maxLength={10}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.toUpperCase());
                    if (codeError) setCodeError('');
                  }}
                  className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-white text-slate-900 font-mono text-sm placeholder:text-slate-400 placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-blue-200"
                />
              </div>
              <button
                type="submit"
                className="min-h-[44px] px-4 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
              >
                <span>Open</span>
                <ArrowRight size={15} />
              </button>
            </form>
            {codeError && (
              <p className="text-xs text-amber-200 font-medium">{codeError}</p>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs sm:text-[13px] text-blue-100 font-medium">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400" />
                <span className="tabular-nums">{loading ? '—' : readyCount} ready</span>
              </span>
              {heldCount > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-amber-300" />
                  <span className="tabular-nums">{heldCount} on hold</span>
                </span>
              )}
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-sky-300" />
                <span className="tabular-nums">{loading ? '—' : borrowedCount} borrowed</span>
              </span>
              <Link to="/wall" className="underline underline-offset-4 text-white hover:text-blue-100">
                Live status
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Clean category tabs + quick toggles */}
      <section aria-label="Equipment catalog">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-5">
          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {availableCategories.map((cat) => {
              const active = categoryFilter === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setCategoryFilter(cat)}
                  className={`min-h-[38px] px-4 rounded-xl text-[13px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#0F172A] text-white'
                      : 'bg-white text-[#475569] border border-[#E2E8F0] hover:border-[#94A3B8] hover:text-[#0F172A]'
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setOnlyReady((v) => !v)}
              className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                onlyReady
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                  : 'bg-white text-[#475569] border-[#E2E8F0] hover:border-[#94A3B8]'
              }`}
            >
              Ready only
            </button>
            <button
              type="button"
              onClick={() => setOnlyFree((v) => !v)}
              className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                onlyFree
                  ? 'bg-blue-50 text-blue-700 border-blue-300'
                  : 'bg-white text-[#475569] border-[#E2E8F0] hover:border-[#94A3B8]'
              }`}
            >
              Free only
            </button>
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {Array.from({ length: 8 }).map((_, idx) => (
              <div key={idx} className="rounded-2xl bg-white border border-[#E2E8F0] p-3 animate-pulse">
                <div className="aspect-[4/3] w-full rounded-xl bg-slate-100" />
                <div className="mt-3 h-4 w-3/4 rounded bg-slate-100" />
                <div className="mt-2 h-3 w-1/2 rounded bg-slate-100" />
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl bg-white border border-[#E2E8F0] py-16 px-6 text-center">
            <p className="text-base font-semibold text-[#0F172A]">No gear matches these filters</p>
            <p className="text-sm text-[#64748B] mt-1">Try switching back to All categories or turning off filters.</p>
            <button
              type="button"
              onClick={() => {
                setCategoryFilter('All');
                setOnlyReady(false);
                setOnlyFree(false);
              }}
              className="mt-4 min-h-[40px] px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold cursor-pointer"
            >
              Show all gear
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
            {filtered.map((item) => {
              const cat = getCategoryStyle(item.category);
              const Icon = cat.Icon;
              const isHeldNow = item.status === 'AVAILABLE' && Boolean(item.isHeld) && item.holdExpiresAt > now;
              const isReady = item.status === 'AVAILABLE' && !isHeldNow;
              const label = isHeldNow
                ? `On hold · ${formatHoldCountdown(item.holdExpiresAt, now)}`
                : statusLabel(item.status, item.isOverdue, isHeldNow);

              const badgeStyle = item.isOverdue
                ? 'bg-red-50 text-red-700 border-red-200'
                : isHeldNow
                ? 'bg-amber-50 text-amber-800 border-amber-200'
                : isReady
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : item.status === 'MAINTENANCE'
                ? 'bg-orange-50 text-orange-800 border-orange-200'
                : 'bg-blue-50 text-blue-700 border-blue-200';

              const dotStyle = item.isOverdue
                ? 'bg-red-500'
                : isHeldNow
                ? 'bg-amber-500'
                : isReady
                ? 'bg-emerald-500'
                : item.status === 'MAINTENANCE'
                ? 'bg-orange-500'
                : 'bg-blue-500';

              return (
                <Link
                  key={item.id}
                  to={`/item/${item.id}`}
                  className="group min-w-0 flex flex-col rounded-2xl bg-white border border-[#E2E8F0] hover:border-blue-300 hover:shadow-md hover:shadow-blue-900/5 p-3 transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
                >
                  <div className={`relative aspect-[4/3] w-full overflow-hidden rounded-xl ${cat.bg} flex items-center justify-center`}>
                    <div className={`w-16 h-16 rounded-2xl ${cat.ring} flex items-center justify-center transition-transform duration-200 group-hover:scale-105`}>
                      <Icon size={32} strokeWidth={1.7} className={cat.iconColor} aria-hidden="true" />
                    </div>
                    <span className={`absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${badgeStyle}`}>
                      <span className={`w-1.5 h-1.5 rounded-full ${dotStyle}`} />
                      <span className="tabular-nums">{label}</span>
                    </span>
                    <span className="absolute bottom-2 right-2.5 font-mono text-[10px] font-semibold text-slate-500">
                      {item.id}
                    </span>
                  </div>

                  <div className="pt-3 px-0.5 flex-1 flex flex-col min-w-0">
                    <h3 className="text-[14px] sm:text-[15px] font-semibold text-[#0F172A] leading-snug line-clamp-2">
                      {item.name}
                    </h3>
                    <p className="text-xs text-[#64748B] mt-1 truncate">
                      {item.location}{item.ownerFirstName ? ` · by ${item.ownerFirstName}` : ''}
                    </p>

                    <div className="mt-auto pt-3 flex items-center justify-between gap-2 border-t border-slate-100">
                      <span className={`text-[13px] font-semibold tabular-nums truncate ${
                        item.status === 'BORROWED'
                          ? 'text-blue-700'
                          : isHeldNow
                          ? 'text-amber-800'
                          : item.pricingMode === 'PAID'
                          ? 'text-[#0F172A]'
                          : 'text-emerald-700'
                      }`}>
                        {item.status === 'BORROWED' && item.expectedReturnAt
                          ? `Due ${formatTime(item.expectedReturnAt)}`
                          : isHeldNow
                          ? `Held (${item.holderFirstName})`
                          : formatPriceLabel(item)}
                      </span>
                      <span className={`text-xs font-semibold shrink-0 inline-flex items-center gap-0.5 ${
                        isReady ? 'text-blue-600 group-hover:translate-x-0.5 transition-transform' : 'text-[#64748B]'
                      }`}>
                        {isReady ? 'Borrow' : 'View'}
                        <ArrowRight size={13} />
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onCode={(scannedCode) => {
          setScannerOpen(false);
          navigate(`/item/${scannedCode}`);
        }}
      />
    </Layout>
  );
}
