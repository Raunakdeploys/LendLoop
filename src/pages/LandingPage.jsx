import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Camera, Plus, QrCode, ScanLine, ShieldCheck } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { QrScannerModal } from '../components/QrScannerModal.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { formatPriceLabel, formatTime, statusLabel } from '../lib/format.js';

export function LandingPage() {
  const navigate = useNavigate();
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState('');
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('ALL');
  const [imgFailed, setImgFailed] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);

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
        if (type === 'wall:refresh' || type === 'overdue') {
          loadItems();
        }
      },
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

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

  const availableCount = items.filter((i) => i.status === 'AVAILABLE').length;
  const borrowedCount = items.filter((i) => i.status === 'BORROWED').length;

  return (
    <Layout wide>
      {/* Hero Split */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-stretch mb-12 sm:mb-16">
        <div className="lg:col-span-6 flex flex-col justify-between">
          <div>
            <p className="text-sm font-medium text-[#64748B] mb-3">
              Borrow it. Use it. Bring it back.
            </p>
            <h1
              className="text-4xl sm:text-5xl font-bold tracking-tight text-[#111827] leading-[1.06] mb-5"
              style={{ textWrap: 'balance' }}
            >
              Proof of condition for every shared item.
            </h1>
            <p className="text-base sm:text-lg text-[#475569] leading-relaxed max-w-xl mb-8">
              A register tells you who borrowed it. LENDLOOP proves what condition it left in and what condition it came back in.
            </p>

            {/* Primary Action: Enter item code */}
            <form onSubmit={handleGo} className="bg-white border border-[#E5E7EB] rounded-2xl p-4 sm:p-5 max-w-lg">
              <label
                htmlFor="item-code-input"
                className="block text-sm font-semibold text-[#111827] mb-2.5"
              >
                Enter item code
              </label>
              <div className="flex flex-col sm:flex-row gap-3">
                <input
                  id="item-code-input"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="characters"
                  placeholder="e.g. CHR65W"
                  maxLength={10}
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value.toUpperCase());
                    if (codeError) setCodeError('');
                  }}
                  className="flex-1 min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-[#F8F9F5] font-mono text-lg tracking-wider text-[#111827] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#111827]"
                />
                <button
                  type="submit"
                  className="min-h-[48px] px-5 rounded-xl bg-[#111827] text-[#B8F36B] font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#1F2937] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>Open</span>
                  <ArrowRight size={17} />
                </button>
                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="min-h-[48px] px-4 rounded-xl border border-[#CBD5E1] bg-white text-[#111827] font-semibold text-sm flex items-center justify-center gap-1.5 hover:border-[#111827] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ScanLine size={17} />
                  <span>Scan QR</span>
                </button>
              </div>
              {codeError && (
                <p className="mt-2 text-xs text-red-700 font-medium">{codeError}</p>
              )}
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#64748B]">
                <span>No app install required</span>
                <span aria-hidden="true">·</span>
                <Link to="/wall" className="text-[#111827] font-medium underline underline-offset-4 hover:opacity-75">
                  Open live wall
                </Link>
                <span aria-hidden="true">·</span>
                <Link to="/admin" className="text-[#111827] font-medium underline underline-offset-4 hover:opacity-75">
                  Admin console
                </Link>
              </div>
            </form>
          </div>

          <div className="mt-8 pt-6 border-t border-[#E5E7EB] grid grid-cols-3 gap-4 max-w-lg">
            <div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#111827]">
                {loading ? '—' : items.length}
              </p>
              <p className="text-xs text-[#64748B] mt-0.5">Tracked items</p>
            </div>
            <div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#111827]">
                {loading ? '—' : availableCount}
              </p>
              <p className="text-xs text-[#64748B] mt-0.5">Ready now</p>
            </div>
            <div>
              <p className="text-2xl font-bold font-mono tabular-nums text-[#111827]">
                {loading ? '—' : borrowedCount}
              </p>
              <p className="text-xs text-[#64748B] mt-0.5">Checked out</p>
            </div>
          </div>
        </div>

        <div className="lg:col-span-6">
          <div className="h-full min-h-[280px] rounded-2xl overflow-hidden border border-[#E5E7EB] bg-white">
            {!imgFailed ? (
              <img
                src="/src/assets/images/lendloop_gear_table_1797751169901.jpg"
                alt="Shared chargers, power bank, HDMI adapter, and mouse arranged with LENDLOOP tags"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full min-h-[280px] flex flex-col items-center justify-center bg-[#111827] text-[#F8F9F5] p-8 text-center">
                <QrCode size={48} className="text-[#B8F36B] mb-4" />
                <p className="text-lg font-semibold">Shared Equipment Desk</p>
                <p className="text-sm text-[#94A3B8] mt-1">Scan any sticker or enter its 6-character code to borrow.</p>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Three-step explainer */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-6 py-8 border-y border-[#E5E7EB] mb-12">
        <div className="flex gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#111827] text-[#B8F36B] flex items-center justify-center shrink-0">
            <QrCode size={20} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#111827]">01. Scan or type code</h2>
            <p className="text-sm text-[#64748B] mt-1 leading-relaxed">
              Scan the QR sticker on the charger or enter the 6-character code above. Sign in once with student ID and a 4-digit PIN.
            </p>
          </div>
        </div>
        <div className="flex gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#111827] text-[#B8F36B] flex items-center justify-center shrink-0">
            <Camera size={20} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#111827]">02. Snap photo evidence</h2>
            <p className="text-sm text-[#64748B] mt-1 leading-relaxed">
              Take a quick photo on borrow and return. Images are compressed on your phone before upload and stored with the loan record.
            </p>
          </div>
        </div>
        <div className="flex gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#111827] text-[#B8F36B] flex items-center justify-center shrink-0">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h2 className="text-base font-semibold text-[#111827]">03. Escalate-only checks</h2>
            <p className="text-sm text-[#64748B] mt-1 leading-relaxed">
              Vision and note checks can flag possible damage for review, never clear a reported problem. Build your Loop Score with clean returns.
            </p>
          </div>
        </div>
      </section>

      {/* Equipment Shelf */}
      <section>
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 mb-6">
          <div>
            <h2 className="text-2xl font-bold text-[#111827] tracking-tight">Equipment table</h2>
            <p className="text-sm text-[#64748B] mt-1">
              Tap any item to inspect its live status, borrow, or return.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-[#EAECE4] rounded-xl">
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
                  className={`px-3 py-2 min-h-[36px] text-xs font-semibold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    filter === tab.id
                      ? 'bg-white text-[#111827] shadow-sm'
                      : 'text-[#64748B] hover:text-[#111827]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <Link
              to="/register"
              className="min-h-[44px] px-4 rounded-xl bg-[#111827] text-[#B8F36B] text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#1F2937] transition-colors whitespace-nowrap shrink-0"
            >
              <Plus size={15} />
              <span>List your device</span>
            </Link>
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="h-32 rounded-2xl bg-white border border-[#E5E7EB] animate-pulse" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl border border-[#E5E7EB] bg-white p-10 text-center">
            <p className="text-sm font-medium text-[#111827]">No items match this filter.</p>
            <p className="text-xs text-[#64748B] mt-1">Switch to All to see the full equipment table.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {filtered.map((item) => {
              const label = statusLabel(item.status, item.isOverdue);
              const stateTextClass =
                item.isOverdue
                  ? 'text-red-700'
                  : item.status === 'AVAILABLE'
                  ? 'text-emerald-800'
                  : item.status === 'MAINTENANCE'
                  ? 'text-amber-800'
                  : 'text-[#111827]';

              return (
                <Link
                  key={item.id}
                  to={`/item/${item.id}`}
                  className="group bg-white border border-[#E5E7EB] rounded-2xl p-5 hover:border-[#111827] transition-colors flex flex-col justify-between min-h-[144px]"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs text-[#64748B] mb-2">
                      <span className="font-mono font-medium text-[#111827] tabular-nums">{item.id}</span>
                      <span className={`font-semibold ${stateTextClass}`}>{label}</span>
                    </div>
                    <h3 className="text-base font-semibold text-[#111827] leading-snug group-hover:underline underline-offset-4">
                      {item.name}
                    </h3>
                  </div>

                  <div className="mt-4 pt-3 border-t border-[#F1F5F9] flex items-center justify-between gap-2 text-xs text-[#64748B]">
                    <span className="truncate">
                      {item.ownerFirstName ? `by ${item.ownerFirstName} · ` : ''}{item.location}
                    </span>
                    <span className={`font-mono tabular-nums font-semibold shrink-0 ${item.pricingMode === 'PAID' ? 'text-[#111827]' : 'text-emerald-800'}`}>
                      {item.status === 'BORROWED' && item.expectedReturnAt
                        ? `Due ${formatTime(item.expectedReturnAt)}`
                        : formatPriceLabel(item)}
                    </span>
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
