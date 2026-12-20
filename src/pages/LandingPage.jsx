import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  BatteryCharging,
  Cable,
  Camera,
  Cpu,
  Mouse,
  Package,
  Plus,
  QrCode,
  ScanLine,
  ShieldCheck,
  Zap,
} from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { QrScannerModal } from '../components/QrScannerModal.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatHoldCountdown, formatPriceLabel, formatTime, statusLabel } from '../lib/format.js';

const CARD_BACKDROPS = ['bg-[#F2F2F0]', 'bg-[#EFEFED]', 'bg-[#F4F4F2]', 'bg-[#ECECE9]', 'bg-[#F0F0EE]', 'bg-[#EDEDEA]'];

function CategoryVisual({ category }) {
  const key = String(category || '').toLowerCase();
  let Icon = Package;
  if (key.includes('charger')) Icon = Zap;
  else if (key.includes('mouse')) Icon = Mouse;
  else if (key.includes('power')) Icon = BatteryCharging;
  else if (key.includes('cable') || key.includes('adapter')) Icon = Cable;
  else if (key.includes('lab')) Icon = Cpu;
  return <Icon size={44} strokeWidth={1.1} className="text-[#262626]/75" aria-hidden="true" />;
}

export function LandingPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('ALL');
  const [imgFailed, setImgFailed] = useState(false);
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
      setCodeError('Enter the 6-character code printed on the item sticker.');
      return;
    }
    setCodeError('');
    navigate(`/item/${clean}`);
  };

  const filtered = items.filter((item) => {
    if (filter === 'ALL') return true;
    if (filter === 'AVAILABLE') return item.status === 'AVAILABLE';
    if (filter === 'BORROWED') return item.status === 'BORROWED';
    if (filter === 'FREE') return item.pricingMode !== 'PAID';
    if (filter === 'PAID') return item.pricingMode === 'PAID';
    return true;
  });

  const availableCount = items.filter((i) => i.status === 'AVAILABLE' && !(i.isHeld && i.holdExpiresAt > now)).length;
  const borrowedCount = items.filter((i) => i.status === 'BORROWED').length;

  return (
    <Layout wide>
      {/* Image-led equipment grid */}
      <section aria-label="Equipment catalog">
        {/* Quiet filter + quick-code toolbar */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[14px]">
            {[
              { id: 'ALL', label: 'All' },
              { id: 'AVAILABLE', label: 'Available' },
              { id: 'FREE', label: 'Free' },
              { id: 'PAID', label: 'Paid' },
              { id: 'BORROWED', label: 'Borrowed' },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`py-1 whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#171717] ${
                  filter === tab.id
                    ? 'text-[#171717] font-medium'
                    : 'text-[#737373] font-normal hover:text-[#171717]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleGo} className="flex items-center gap-1.5 min-w-0">
              <label htmlFor="item-code-input" className="sr-only">Or enter 6-character code</label>
              <input
                id="item-code-input"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="Enter code (e.g. CHR65W)"
                maxLength={10}
                value={code}
                onChange={(e) => {
                  setCode(e.target.value.toUpperCase());
                  if (codeError) setCodeError('');
                }}
                className="w-40 sm:w-44 min-h-[38px] px-3 rounded-[8px] border border-[#E5E5E5] bg-white font-mono text-[13px] tracking-wider text-[#171717] placeholder:text-[#A3A3A3] placeholder:font-sans placeholder:tracking-normal focus:outline-none focus:border-[#171717]"
              />
              <button
                type="submit"
                className="min-h-[38px] px-3 rounded-[8px] border border-[#E5E5E5] bg-white text-[#171717] text-[13px] font-medium inline-flex items-center gap-1 hover:border-[#171717] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
              >
                <span>Go</span>
                <ArrowRight size={13} />
              </button>
            </form>

            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="min-h-[38px] px-3.5 rounded-[8px] bg-[#171717] text-white text-[13px] font-medium inline-flex items-center gap-1.5 hover:bg-[#262626] transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
            >
              <ScanLine size={14} />
              <span>Scan item QR</span>
            </button>

            <Link
              to="/register"
              className="min-h-[38px] px-3 rounded-[8px] text-[13px] font-medium text-[#171717] inline-flex items-center gap-1 hover:bg-[#EFEFED] transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
            >
              <Plus size={14} />
              <span>List your device</span>
            </Link>
          </div>
        </div>

        {codeError && (
          <p className="mb-4 text-[13px] text-red-700 font-medium">{codeError}</p>
        )}

        {loading ? (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-[10px]">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="min-w-0 animate-pulse">
                <div className="aspect-[4/5] w-full rounded-[8px] bg-[#EBEBEB]" />
                <div className="mt-2.5 h-3.5 w-3/4 rounded bg-[#EBEBEB]" />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="h-3 w-12 rounded bg-[#EFEFEF]" />
                  <div className="h-3 w-14 rounded bg-[#EFEFEF]" />
                </div>
              </div>
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="py-24 text-center">
            <p className="text-[14px] text-[#737373]">No items match this filter.</p>
            <p className="text-[12px] text-[#A3A3A3] mt-1">Switch to All to see the full equipment table.</p>
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-[10px]">
            {filtered.map((item, idx) => {
              const isHeldNow = item.status === 'AVAILABLE' && Boolean(item.isHeld) && item.holdExpiresAt > now;
              const label = isHeldNow
                ? `On hold · ${formatHoldCountdown(item.holdExpiresAt, now)}`
                : statusLabel(item.status, item.isOverdue, isHeldNow);
              const backdrop = CARD_BACKDROPS[idx % CARD_BACKDROPS.length];
              const stateTextClass = item.isOverdue
                ? 'text-red-700'
                : isHeldNow
                ? 'text-amber-800'
                : item.status === 'AVAILABLE'
                ? 'text-[#525252]'
                : item.status === 'MAINTENANCE'
                ? 'text-amber-800'
                : 'text-[#171717]';

              return (
                <Link
                  key={item.id}
                  to={`/item/${item.id}`}
                  className="group min-w-0 flex flex-col cursor-pointer rounded-[8px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
                >
                  <div className={`relative aspect-[4/5] w-full overflow-hidden rounded-[8px] ${backdrop}`}>
                    <div className="absolute inset-0 flex items-center justify-center transition-transform duration-200 ease-out group-hover:scale-[1.02]">
                      <CategoryVisual category={item.category} />
                    </div>
                    <div className="relative z-10 flex items-center justify-between gap-2 px-3 pt-2.5 text-[11px]">
                      <span className="font-mono text-[#737373] tabular-nums">{item.id}</span>
                      <span className={`font-medium tabular-nums truncate ${stateTextClass}`}>{label}</span>
                    </div>
                    <div className="absolute bottom-2.5 left-3 right-3 text-[11px] text-[#737373] truncate">
                      {item.ownerFirstName ? `by ${item.ownerFirstName} · ` : ''}{item.location}
                    </div>
                  </div>

                  <div className="pt-2.5 pb-4 min-w-0">
                    <h3 className="text-[14px] sm:text-[15px] font-medium text-[#171717] leading-[1.35] truncate">
                      {item.name}
                    </h3>
                    <div className="mt-0.5 flex items-baseline justify-between gap-2 min-w-0">
                      <span className="text-[14px] font-normal text-[#404040] tabular-nums truncate">
                        {item.status === 'BORROWED' && item.expectedReturnAt
                          ? `Due ${formatTime(item.expectedReturnAt)}`
                          : isHeldNow
                          ? `Locked (${item.holderFirstName})`
                          : formatPriceLabel(item)}
                      </span>
                      <span className="text-[12px] font-normal text-[#737373] truncate shrink-0">
                        {item.category || 'Gear'}
                      </span>
                    </div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {/* Editorial overview & proof section */}
      <section className="mt-16 sm:mt-24 pt-12 sm:pt-16 border-t border-[#E5E5E5] grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
        <div className="lg:col-span-6 flex flex-col justify-between min-w-0">
          <div>
            <p className="text-[13px] text-[#737373] mb-3">
              Borrow it. Use it. Bring it back.
            </p>
            <h1
              className="text-3xl sm:text-4xl font-semibold tracking-tight text-[#171717] leading-[1.12] mb-4"
              style={{ textWrap: 'balance' }}
            >
              Proof of condition for every shared item.
            </h1>
            <p className="text-[15px] text-[#525252] leading-relaxed max-w-xl">
              A register tells you who borrowed it. LENDLOOP proves what condition it left in and what condition it came back in.
            </p>
          </div>

          <div className="mt-8 pt-6 border-t border-[#E5E5E5] grid grid-cols-3 gap-4 max-w-lg">
            <div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-[#171717]">
                {loading ? '—' : items.length}
              </p>
              <p className="text-[12px] text-[#737373] mt-0.5">Tracked items</p>
            </div>
            <div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-[#171717]">
                {loading ? '—' : availableCount}
              </p>
              <p className="text-[12px] text-[#737373] mt-0.5">Ready now</p>
            </div>
            <div>
              <p className="text-2xl font-semibold font-mono tabular-nums text-[#171717]">
                {loading ? '—' : borrowedCount}
              </p>
              <p className="text-[12px] text-[#737373] mt-0.5">Checked out</p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 min-w-0">
          <div className="h-full min-h-[260px] rounded-[8px] overflow-hidden bg-[#EFEFED]">
            {!imgFailed ? (
              <img
                src="/src/assets/images/lendloop_gear_table_1797751169901.jpg"
                alt="Shared chargers, power bank, HDMI adapter, and mouse arranged with LENDLOOP tags"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full min-h-[260px] flex flex-col items-center justify-center bg-[#EFEFED] text-[#171717] p-8 text-center">
                <QrCode size={42} strokeWidth={1.3} className="text-[#525252] mb-3" />
                <p className="text-[15px] font-medium">Shared Equipment Desk</p>
                <p className="text-[13px] text-[#737373] mt-1">Scan any sticker or enter its 6-character code to borrow.</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Crisp 3-point differentiator strip */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 mt-12 pt-8 border-t border-[#E5E5E5]">
        <div className="flex items-start gap-3">
          <QrCode size={18} strokeWidth={1.5} className="text-[#171717] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-[14px] font-medium text-[#171717]">Atomic borrow lock</h2>
            <p className="text-[13px] text-[#737373] mt-0.5 leading-relaxed">
              Two simultaneous grabs yield one checkout and one clean 409 block.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <Camera size={18} strokeWidth={1.5} className="text-[#171717] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-[14px] font-medium text-[#171717]">SHA-256 photo receipt</h2>
            <p className="text-[13px] text-[#737373] mt-0.5 leading-relaxed">
              Out and return photos are hashed together into a verifiable custody digest.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-3">
          <ShieldCheck size={18} strokeWidth={1.5} className="text-[#171717] shrink-0 mt-0.5" />
          <div>
            <h2 className="text-[14px] font-medium text-[#171717]">Escalate-only AI</h2>
            <p className="text-[13px] text-[#737373] mt-0.5 leading-relaxed">
              Automated checks can flag damage for review — never clear a reported problem.
            </p>
          </div>
        </div>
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
