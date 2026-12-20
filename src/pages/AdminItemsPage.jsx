import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Copy, Download, ExternalLink, Plus, Search, QrCode, X, Loader2 } from 'lucide-react';
import { AdminShell } from '../components/AdminShell.jsx';
import { apiFetch } from '../lib/api.js';
import { formatPriceLabel, statusLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminItemsPage() {
  const { adminStatus } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [items, setItems] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [qrItem, setQrItem] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Add item form (auto-opens when navigated with ?new=1)
  const [showAdd, setShowAdd] = useState(() => searchParams.get('new') === '1');
  const [form, setForm] = useState({
    name: '',
    category: 'Charger',
    location: 'Helpdesk Table A',
    id: '',
    pricingMode: 'FREE',
    priceAmount: '10',
    priceDurationHours: '2',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setShowAdd(true);
    }
  }, [searchParams]);

  const load = async () => {
    setLoading(true);
    try {
      const data = await apiFetch('/api/admin/items', { auth: 'admin' });
      setItems(data.items || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (adminStatus.authenticated) load();
  }, [adminStatus.authenticated]);

  const handleCreate = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const created = await apiFetch('/api/admin/items', {
        method: 'POST',
        auth: 'admin',
        body: {
          name: form.name.trim(),
          category: form.category.trim(),
          location: form.location.trim(),
          pricingMode: form.pricingMode,
          ...(form.pricingMode === 'PAID'
            ? { priceAmount: Number(form.priceAmount), priceDurationHours: Number(form.priceDurationHours) }
            : {}),
          ...(form.id.trim() ? { id: form.id.trim() } : {}),
        },
      });
      setForm({
        name: '',
        category: 'Charger',
        location: 'Helpdesk Table A',
        id: '',
        pricingMode: 'FREE',
        priceAmount: '10',
        priceDurationHours: '2',
      });
      setShowAdd(false);
      if (searchParams.get('new')) {
        searchParams.delete('new');
        setSearchParams(searchParams, { replace: true });
      }
      await load();
      // Immediately pop up the new item's QR code so it's ready to scan and borrow
      if (created?.item) {
        setQrItem(created.item);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const filtered = items.filter((item) => {
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      item.name.toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      item.category.toLowerCase().includes(q) ||
      item.location.toLowerCase().includes(q);
    const matchesStatus = statusFilter === 'ALL' || item.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  return (
    <AdminShell
      title="Inventory"
      subtitle="Add equipment, preview QR codes, and open photo-evidence histories."
      actions={
        <button
          type="button"
          onClick={() => setShowAdd((v) => !v)}
          className="min-h-[42px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Plus size={15} />
          <span>Add item</span>
        </button>
      }
    >
      {showAdd && (
        <form onSubmit={handleCreate} className="bg-white border border-[#E2E8F0] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-[#0F172A]">Register new equipment</h2>
            <button type="button" onClick={() => setShowAdd(false)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
              <X size={18} />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Item name</label>
              <input
                type="text"
                required
                placeholder="e.g. USB-C 100W Charger"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Category</label>
              <input
                type="text"
                required
                value={form.category}
                onChange={(e) => setForm({ ...form, category: e.target.value })}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Location</label>
              <input
                type="text"
                required
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Code (optional)</label>
              <input
                type="text"
                maxLength={10}
                placeholder="Auto-generated"
                value={form.id}
                onChange={(e) => setForm({ ...form, id: e.target.value.toUpperCase() })}
                className="w-full min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono uppercase"
              />
            </div>
          </div>
          <div className="flex flex-wrap items-end gap-3 pt-1">
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Pricing</label>
              <select
                value={form.pricingMode}
                onChange={(e) => setForm({ ...form, pricingMode: e.target.value })}
                className="min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              >
                <option value="FREE">Free</option>
                <option value="PAID">Paid</option>
              </select>
            </div>
            {form.pricingMode === 'PAID' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-[#0F172A] mb-1">Charge (₹)</label>
                  <input
                    type="number"
                    min={1}
                    max={5000}
                    value={form.priceAmount}
                    onChange={(e) => setForm({ ...form, priceAmount: e.target.value })}
                    className="w-24 min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#0F172A] mb-1">Per (hrs)</label>
                  <input
                    type="number"
                    min={0.5}
                    max={48}
                    step={0.5}
                    value={form.priceDurationHours}
                    onChange={(e) => setForm({ ...form, priceDurationHours: e.target.value })}
                    className="w-24 min-h-[44px] px-3 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono"
                  />
                </div>
              </>
            )}
          </div>
          {error && <p className="text-xs text-red-700 font-medium">{error}</p>}
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] px-5 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              <span>Save item</span>
            </button>
          </div>
        </form>
      )}

      {/* Search + filter */}
      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1 max-w-sm">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#64748B]" />
          <input
            type="text"
            placeholder="Search by name, code, or desk"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-[#E2E8F0] bg-white text-sm"
          />
        </div>
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-xl self-start">
          {['ALL', 'AVAILABLE', 'BORROWED', 'MAINTENANCE'].map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setStatusFilter(s)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg cursor-pointer whitespace-nowrap shrink-0 ${
                statusFilter === s ? 'bg-white text-[#0F172A] shadow-sm' : 'text-[#64748B]'
              }`}
            >
              {s === 'ALL' ? 'All' : statusLabel(s)}
            </button>
          ))}
        </div>
      </div>

      {/* Items table */}
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs text-[#64748B]">
              <tr>
                <th className="py-3 px-5 font-medium">Code</th>
                <th className="py-3 px-4 font-medium">Item</th>
                <th className="py-3 px-4 font-medium">Location</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Loans</th>
                <th className="py-3 px-5 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F0F0F0]">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[#64748B]">Loading inventory…</td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-[#64748B]">No matching items.</td>
                </tr>
              ) : (
                filtered.map((item) => (
                  <tr key={item.id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3 px-5 font-mono font-semibold text-[#0F172A] tabular-nums">{item.id}</td>
                    <td className="py-3 px-4">
                      <div className="font-semibold text-[#0F172A]">{item.name}</div>
                      <div className="text-xs text-[#64748B]">
                        {item.category} · <span className={item.pricingMode === 'PAID' ? 'font-mono text-[#0F172A] font-semibold' : ''}>{formatPriceLabel(item)}</span>
                        {item.ownerName ? ` · ${item.ownerName}` : ''}
                      </div>
                      {(item.ownerEmail || item.ownerPhone) && (
                        <div className="text-[11px] text-[#64748B] font-mono mt-0.5">
                          {[item.ownerEmail, item.ownerPhone].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-xs text-[#475569]">{item.location}</td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      <span className={
                        item.status === 'AVAILABLE'
                          ? 'text-emerald-800'
                          : item.status === 'MAINTENANCE'
                          ? 'text-amber-800'
                          : 'text-[#0F172A]'
                      }>
                        {statusLabel(item.status)}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-[#475569]">
                      {item.totalLoans}
                    </td>
                    <td className="py-3 px-5 text-right">
                      <div className="inline-flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => setQrItem(item)}
                          className="text-xs font-semibold text-[#0F172A] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <QrCode size={14} />
                          <span>QR</span>
                        </button>
                        <Link
                          to={`/admin/item/${item.id}`}
                          className="text-xs font-semibold text-[#0F172A] hover:underline"
                        >
                          History
                        </Link>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* QR preview modal */}
      {qrItem && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setQrItem(null)}
        >
          <div
            className="bg-white rounded-xl p-6 max-w-xs w-full text-center space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span className="font-mono text-sm font-bold text-[#0F172A]">{qrItem.id}</span>
              <button type="button" onClick={() => setQrItem(null)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X size={18} />
              </button>
            </div>
            <div className="flex justify-center">
              <img
                src={`/api/items/${qrItem.id}/qr`}
                alt={`QR code for ${qrItem.name}`}
                className="w-52 h-52 object-contain rounded-xl border border-[#E2E8F0] p-2"
              />
            </div>
            <div>
              <p className="font-bold text-[#0F172A]">{qrItem.name}</p>
              <p className="text-xs text-[#64748B] mt-0.5">{formatPriceLabel(qrItem)} · {qrItem.location}</p>
            </div>
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-2 text-left">
              <a
                href={`${window.location.origin}/item/${qrItem.id}`}
                target="_blank"
                rel="noreferrer"
                className="text-[11px] font-mono text-[#0F172A] underline underline-offset-2 truncate inline-flex items-center gap-1 min-w-0"
              >
                <span className="truncate">{`${window.location.origin}/item/${qrItem.id}`}</span>
                <ExternalLink size={11} className="shrink-0 text-[#64748B]" />
              </a>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(`${window.location.origin}/item/${qrItem.id}`).then(() => {
                    setCopiedUrl(true);
                    setTimeout(() => setCopiedUrl(false), 1800);
                  }).catch(() => {});
                }}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0F172A] shrink-0 cursor-pointer"
              >
                {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <a
                href={`/api/items/${qrItem.id}/qr?download=1`}
                className="min-h-[44px] rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <Download size={14} />
                <span>Download</span>
              </a>
              <Link
                to={`/item/${qrItem.id}`}
                className="min-h-[44px] rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center justify-center"
              >
                Open page
              </Link>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
