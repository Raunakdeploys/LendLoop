import React, { useEffect, useState } from 'react';
import { Printer } from 'lucide-react';
import { AdminShell } from '../components/AdminShell.jsx';
import { LoopLogo } from '../components/Logo.jsx';
import { apiFetch } from '../lib/api.js';
import { formatPriceLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminStickersPage() {
  const { adminStatus } = useAuth();
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!adminStatus.authenticated) return;
    apiFetch('/api/admin/items', { auth: 'admin' })
      .then((data) => setItems(data.items || []))
      .finally(() => setLoading(false));
  }, [adminStatus.authenticated]);

  return (
    <AdminShell
      title="Printable QR stickers"
      subtitle="3-column print-ready sheet. Cut along the dashed border and tape onto each item."
      actions={
        <button
          type="button"
          onClick={() => window.print()}
          className="min-h-[42px] px-4 rounded-[8px] bg-[#171717] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Printer size={15} />
          <span>Print sheet</span>
        </button>
      }
    >
      {loading ? (
        <div className="py-12 text-center text-sm text-[#737373]">Loading QR stickers…</div>
      ) : (
        <div className="print-sheet grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {items.map((item) => {
            const qrSrc = `/api/items/${encodeURIComponent(item.id)}/qr`;
            const productUrl = `${window.location.origin}/item/${encodeURIComponent(item.id)}`;
            return (
              <div
                key={item.id}
                className="sticker-card bg-white border-2 border-dashed border-[#E5E5E5] rounded-[8px] p-5 flex flex-col items-center text-center"
              >
                <div className="flex items-center gap-2 mb-3">
                  <LoopLogo size={20} />
                  <span className="text-xs font-bold tracking-tight text-[#171717]" style={{ fontFamily: 'var(--font-display)' }}>
                    LENDLOOP
                  </span>
                </div>
                <img
                  src={qrSrc}
                  alt={`QR code for ${item.name} (${item.id})`}
                  width={144}
                  height={144}
                  className="w-36 h-36 rounded-lg border border-[#E5E5E5] bg-white p-1"
                />
                <p className="mt-3 font-bold text-base text-[#171717] leading-snug">{item.name}</p>
                <p className="mt-1 font-mono text-xl font-bold tracking-[0.18em] text-[#171717] tabular-nums">
                  {item.id}
                </p>
                <p className="mt-1 text-[11px] font-semibold text-[#171717]">
                  {formatPriceLabel(item)}
                  {item.ownerFirstName ? ` · Listed by ${item.ownerFirstName}` : ''}
                </p>
                <p className="mt-0.5 text-[11px] text-[#737373]">
                  Scan to borrow &amp; return · {item.location}
                </p>
                <p className="mt-1 text-[10px] font-mono text-[#A3A3A3] max-w-full truncate">
                  {productUrl}
                </p>
              </div>
            );
          })}
        </div>
      )}
    </AdminShell>
  );
}
