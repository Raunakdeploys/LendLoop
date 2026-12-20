import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Check, CheckCircle2, Copy, Download, ExternalLink, Loader2, Plus, QrCode } from 'lucide-react';
import { Layout } from '../components/Layout.jsx';
import { apiFetch } from '../lib/api.js';
import { formatPriceLabel } from '../lib/format.js';
import { useAuth } from '../context/AuthContext.jsx';

const CATEGORY_OPTIONS = ['Mouse', 'Charger', 'Power Bank', 'Adapter', 'Cable', 'Accessory', 'Lab Gear', 'Other'];

function InlineStudentSignIn() {
  const { identify } = useAuth();
  const [studentId, setStudentId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!/^\d{4}$/.test(pin)) {
      setError('Enter a 4-digit numeric PIN.');
      return;
    }
    setBusy(true);
    try {
      const payload = { studentId: studentId.trim(), pin };
      if (needsName || name.trim()) payload.name = name.trim();
      await identify(payload);
    } catch (err) {
      if (err.code === 'NAME_REQUIRED') {
        setNeedsName(true);
        setError('First time here — add your name to register.');
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="bg-white border border-[#E5E5E5] rounded-[8px] p-6 sm:p-8 space-y-4">
      <div>
        <h2 className="text-xl font-bold text-[#171717]">Sign in to register your device</h2>
        <p className="text-sm text-[#737373] mt-1">
          Use your student ID and a 4-digit PIN so borrowers know who owns the item and your QR links directly to your listing.
        </p>
      </div>
      <div>
        <label className="block text-xs font-medium text-[#171717] mb-1">Student ID</label>
        <input
          type="text"
          required
          autoCapitalize="characters"
          placeholder="e.g. TIU24018"
          value={studentId}
          onChange={(e) => setStudentId(e.target.value)}
          className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#171717]"
        />
      </div>
      {needsName && (
        <div>
          <label className="block text-xs font-medium text-[#171717] mb-1">Your full name</label>
          <input
            type="text"
            required
            placeholder="e.g. Rohan Das"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
          />
        </div>
      )}
      <div>
        <label className="block text-xs font-medium text-[#171717] mb-1">4-digit PIN</label>
        <input
          type="password"
          required
          inputMode="numeric"
          maxLength={4}
          placeholder="••••"
          value={pin}
          onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-base font-mono tracking-[0.4em] focus:outline-none focus:ring-2 focus:ring-[#171717]"
        />
      </div>
      {!needsName && (
        <button
          type="button"
          onClick={() => setNeedsName(true)}
          className="text-xs font-medium text-[#737373] underline underline-offset-4 hover:text-[#171717] cursor-pointer"
        >
          First time? Add your name now
        </button>
      )}
      {error && (
        <div className="p-3 rounded-[8px] bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
          {error}
        </div>
      )}
      <button
        type="submit"
        disabled={busy}
        className="w-full min-h-[48px] rounded-[8px] bg-[#171717] text-white font-semibold text-sm flex items-center justify-center gap-2 hover:bg-[#262626] cursor-pointer"
      >
        {busy && <Loader2 size={16} className="animate-spin" />}
        <span>{needsName ? 'Create profile & continue' : 'Continue'}</span>
      </button>
    </form>
  );
}

export function RegisterItemPage() {
  const { user } = useAuth();
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Mouse');
  const [location, setLocation] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [pricingMode, setPricingMode] = useState('FREE');
  const [priceAmount, setPriceAmount] = useState('10');
  const [priceDurationHours, setPriceDurationHours] = useState('2');
  const [ownerName, setOwnerName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPhone, setOwnerPhone] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  useEffect(() => {
    if (user?.name && !ownerName) {
      setOwnerName(user.name);
    }
  }, [user, ownerName]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const payload = {
        name: name.trim(),
        category: category.trim(),
        location: location.trim(),
        pricingMode,
        ownerName: (ownerName || user?.name || '').trim(),
        ownerEmail: ownerEmail.trim(),
        ownerPhone: ownerPhone.trim(),
        ...(customCode.trim() ? { id: customCode.trim() } : {}),
      };
      if (pricingMode === 'PAID') {
        payload.priceAmount = Number(priceAmount);
        payload.priceDurationHours = Number(priceDurationHours);
      }

      const res = await apiFetch('/api/items', {
        method: 'POST',
        auth: 'user',
        body: payload,
      });
      setCreated(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    setCreated(null);
    setName('');
    setLocation('');
    setCustomCode('');
    setError('');
  };

  const handleDownloadQr = () => {
    if (!created?.item?.id) return;
    const ext = created.qrCode?.format === 'svg' ? 'svg' : 'png';
    const a = document.createElement('a');
    a.href = `/api/items/${created.item.id}/qr?download=1`;
    a.download = `lendloop-${created.item.id}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const liveProductUrl = created?.item?.id
    ? `${window.location.origin}/item/${created.item.id}`
    : '';

  return (
    <Layout>
      <div className="max-w-2xl mx-auto">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#737373] hover:text-[#171717] mb-5"
        >
          <ArrowLeft size={16} />
          <span>Back to equipment table</span>
        </Link>

        <div className="mb-6">
          <h1 className="text-3xl font-bold tracking-tight text-[#171717]">
            List your device
          </h1>
          <p className="text-sm sm:text-base text-[#737373] mt-1.5">
            Share an extra charger, mouse, or adapter for free — or set your own rate. We generate a scannable QR code immediately after you submit.
          </p>
        </div>

        {!user ? (
          <InlineStudentSignIn />
        ) : created ? (
          <div className="bg-white border border-[#E5E5E5] rounded-[8px] p-6 sm:p-8 text-center space-y-6 animate-rise-in">
            <div className="inline-flex items-center gap-2 text-emerald-800 text-sm font-semibold">
              <CheckCircle2 size={18} />
              <span>Device registered &amp; QR code generated</span>
            </div>

            <div className="flex flex-col items-center gap-3">
              <div className="p-4 rounded-[8px] border border-[#E5E5E5] bg-white inline-block">
                <img
                  src={`/api/items/${created.item.id}/qr`}
                  alt={`QR code for ${created.item.name}`}
                  className="w-56 h-56 object-contain"
                />
              </div>
              <p className="font-mono text-2xl font-bold tracking-widest text-[#171717]">
                {created.item.id}
              </p>
              <p className="text-sm font-semibold text-[#171717]">{created.item.name}</p>
              <p className="text-xs text-[#737373]">
                {formatPriceLabel(created.item)} · {created.item.category} · {created.item.location}
              </p>
              <div className="w-full max-w-md flex items-center justify-between gap-2 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] px-3 py-2 text-left">
                <a
                  href={liveProductUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-xs font-mono text-[#171717] underline underline-offset-2 truncate inline-flex items-center gap-1 min-w-0"
                >
                  <span className="truncate">{liveProductUrl}</span>
                  <ExternalLink size={12} className="shrink-0 text-[#737373]" />
                </a>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(liveProductUrl).then(() => {
                      setCopiedUrl(true);
                      setTimeout(() => setCopiedUrl(false), 1800);
                    }).catch(() => {});
                  }}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#171717] hover:opacity-75 shrink-0 cursor-pointer"
                >
                  {copiedUrl ? <Check size={13} /> : <Copy size={13} />}
                  <span>{copiedUrl ? 'Copied' : 'Copy'}</span>
                </button>
              </div>
            </div>

            <div className="rounded-[8px] bg-[#FAFAFA] border border-[#E5E5E5] p-4 text-left text-xs text-[#525252] space-y-1">
              <p>
                <strong className="text-[#171717]">Owner:</strong> {created.item.ownerName}
              </p>
              <p>
                <strong className="text-[#171717]">Email:</strong> {created.item.ownerEmail}
              </p>
              <p>
                <strong className="text-[#171717]">Contact:</strong> {created.item.ownerPhone}
              </p>
              {created.item.pricingMode === 'PAID' && (
                <p className="pt-1 text-[#737373]">
                  Borrowers pay you directly (cash/UPI) on pickup. LENDLOOP tracks condition photos and time.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={handleDownloadQr}
                className="min-h-[48px] px-4 rounded-[8px] bg-[#171717] text-white text-sm font-semibold flex items-center justify-center gap-2 hover:bg-[#262626] cursor-pointer"
              >
                <Download size={16} />
                <span>Download QR</span>
              </button>
              <Link
                to={`/item/${created.item.id}`}
                className="min-h-[48px] px-4 rounded-[8px] border border-[#E5E5E5] bg-white text-[#171717] text-sm font-semibold flex items-center justify-center gap-2 hover:border-[#171717]"
              >
                <QrCode size={16} />
                <span>Open listing</span>
              </Link>
              <button
                type="button"
                onClick={resetForm}
                className="min-h-[48px] px-4 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-[#171717] text-sm font-semibold flex items-center justify-center gap-2 hover:border-[#171717] cursor-pointer"
              >
                <Plus size={16} />
                <span>Add another</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="bg-white border border-[#E5E5E5] rounded-[8px] p-6 sm:p-8 space-y-6">
            {/* Section 1: Device details */}
            <div className="space-y-4">
              <h2 className="text-base font-bold text-[#171717]">1. Device details</h2>
              <div>
                <label htmlFor="reg-name" className="block text-xs font-medium text-[#171717] mb-1">
                  Item name
                </label>
                <input
                  id="reg-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="e.g. Logitech Wireless Mouse"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="reg-category" className="block text-xs font-medium text-[#171717] mb-1">
                    Category
                  </label>
                  <select
                    id="reg-category"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
                  >
                    {CATEGORY_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>{opt}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="reg-location" className="block text-xs font-medium text-[#171717] mb-1">
                    Pickup spot
                  </label>
                  <input
                    id="reg-location"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    placeholder="e.g. HackDay Table 4 / Hostel B-204"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="reg-code" className="block text-xs font-medium text-[#171717] mb-1">
                  Custom short code <span className="text-[#737373] font-normal">(optional — auto-generated if blank)</span>
                </label>
                <input
                  id="reg-code"
                  type="text"
                  maxLength={10}
                  placeholder="e.g. RMOUSE"
                  value={customCode}
                  onChange={(e) => setCustomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                  className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-[#171717]"
                />
              </div>
            </div>

            {/* Section 2: Free or monetize */}
            <div className="pt-5 border-t border-[#E5E5E5] space-y-4">
              <h2 className="text-base font-bold text-[#171717]">2. Free or paid?</h2>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setPricingMode('FREE')}
                  className={`min-h-[64px] p-3.5 rounded-[8px] border text-left transition-colors cursor-pointer ${
                    pricingMode === 'FREE'
                      ? 'bg-[#171717] text-[#FAFAFA] border-[#171717]'
                      : 'bg-[#FAFAFA] text-[#171717] border-[#E5E5E5] hover:border-[#171717]'
                  }`}
                >
                  <p className="text-sm font-bold">Free</p>
                  <p className={`text-xs mt-0.5 ${pricingMode === 'FREE' ? 'text-white' : 'text-[#737373]'}`}>
                    ₹0 · Community share
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setPricingMode('PAID')}
                  className={`min-h-[64px] p-3.5 rounded-[8px] border text-left transition-colors cursor-pointer ${
                    pricingMode === 'PAID'
                      ? 'bg-[#171717] text-[#FAFAFA] border-[#171717]'
                      : 'bg-[#FAFAFA] text-[#171717] border-[#E5E5E5] hover:border-[#171717]'
                  }`}
                >
                  <p className="text-sm font-bold">Paid (monetize)</p>
                  <p className={`text-xs mt-0.5 ${pricingMode === 'PAID' ? 'text-white' : 'text-[#737373]'}`}>
                    Set your rate per hour
                  </p>
                </button>
              </div>

              {pricingMode === 'PAID' && (
                <div className="rounded-[8px] bg-[#FAFAFA] border border-[#E5E5E5] p-4 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="reg-price" className="block text-xs font-medium text-[#171717] mb-1">
                        Charge (₹)
                      </label>
                      <input
                        id="reg-price"
                        type="number"
                        required
                        min={1}
                        max={5000}
                        step={1}
                        value={priceAmount}
                        onChange={(e) => setPriceAmount(e.target.value)}
                        className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-white text-base font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#171717]"
                      />
                    </div>
                    <div>
                      <label htmlFor="reg-duration" className="block text-xs font-medium text-[#171717] mb-1">
                        Per (hours)
                      </label>
                      <input
                        id="reg-duration"
                        type="number"
                        required
                        min={0.5}
                        max={48}
                        step={0.5}
                        value={priceDurationHours}
                        onChange={(e) => setPriceDurationHours(e.target.value)}
                        className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-white text-base font-mono tabular-nums focus:outline-none focus:ring-2 focus:ring-[#171717]"
                      />
                    </div>
                  </div>
                  <p className="text-xs text-[#525252]">
                    Borrowers see <strong className="text-[#171717]">₹{priceAmount || 0} / {priceDurationHours || 1}h</strong>. Payment happens directly between you and the borrower on pickup (cash or UPI).
                  </p>
                </div>
              )}
            </div>

            {/* Section 3: Owner contact details */}
            <div className="pt-5 border-t border-[#E5E5E5] space-y-4">
              <div>
                <h2 className="text-base font-bold text-[#171717]">3. Your contact details</h2>
                <p className="text-xs text-[#737373] mt-0.5">
                  Shown only to signed-in borrowers and desk admins so they can reach you for pickup and return.
                </p>
              </div>
              <div>
                <label htmlFor="reg-owner-name" className="block text-xs font-medium text-[#171717] mb-1">
                  Full name
                </label>
                <input
                  id="reg-owner-name"
                  type="text"
                  required
                  minLength={2}
                  maxLength={80}
                  value={ownerName}
                  onChange={(e) => setOwnerName(e.target.value)}
                  className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="reg-email" className="block text-xs font-medium text-[#171717] mb-1">
                    Email ID
                  </label>
                  <input
                    id="reg-email"
                    type="email"
                    required
                    maxLength={120}
                    placeholder="you@college.edu"
                    value={ownerEmail}
                    onChange={(e) => setOwnerEmail(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm focus:outline-none focus:ring-2 focus:ring-[#171717]"
                  />
                </div>
                <div>
                  <label htmlFor="reg-phone" className="block text-xs font-medium text-[#171717] mb-1">
                    Contact number
                  </label>
                  <input
                    id="reg-phone"
                    type="tel"
                    required
                    maxLength={20}
                    placeholder="+91 98765 43210"
                    value={ownerPhone}
                    onChange={(e) => setOwnerPhone(e.target.value)}
                    className="w-full min-h-[48px] px-3.5 rounded-[8px] border border-[#E5E5E5] bg-[#FAFAFA] text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#171717]"
                  />
                </div>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-[8px] bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full min-h-[52px] rounded-[8px] bg-[#171717] text-white font-semibold text-base flex items-center justify-center gap-2 hover:bg-[#262626] disabled:opacity-60 transition-colors cursor-pointer"
            >
              {submitting ? <Loader2 size={18} className="animate-spin" /> : <QrCode size={18} />}
              <span>{submitting ? 'Generating QR code…' : 'Register & generate QR'}</span>
            </button>
          </form>
        )}
      </div>
    </Layout>
  );
}
