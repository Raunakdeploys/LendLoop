import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Loader2, LogOut } from 'lucide-react';
import { Layout } from './Layout.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminShell({ title, subtitle, actions, children }) {
  const location = useLocation();
  const { adminStatus, loginAdmin, setupAdmin, logoutAdmin } = useAuth();
  const [keyInput, setKeyInput] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!adminStatus.loaded) {
    return (
      <Layout wide>
        <div className="py-16 flex items-center justify-center text-sm text-[#64748B] gap-2">
          <Loader2 size={18} className="animate-spin" />
          <span>Checking admin session…</span>
        </div>
      </Layout>
    );
  }

  if (!adminStatus.authenticated) {
    if (adminStatus.source === 'env' && !adminStatus.configured) {
      return (
        <Layout>
          <div className="max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 mt-6">
            <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">
              Set ADMIN_KEY secret
            </h1>
            <p className="text-sm text-[#64748B] mt-2 leading-relaxed">
              This Cloudflare Worker requires an <span className="font-mono text-[#0F172A]">ADMIN_KEY</span> secret before organizer sign-in is enabled.
            </p>
            <div className="mt-4 p-3 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] font-mono text-xs text-[#0F172A]">
              cf workers secrets update ADMIN_KEY
            </div>
            <p className="text-xs text-[#64748B] mt-3">
              Reload this page after uploading the secret.
            </p>
          </div>
        </Layout>
      );
    }

    const isSetup = !adminStatus.configured;

    const handleSubmit = async (e) => {
      e.preventDefault();
      setError('');
      if (isSetup) {
        if (keyInput.trim().length < 6) {
          setError('Choose an admin key of at least 6 characters.');
          return;
        }
        if (keyInput !== confirmKey) {
          setError('Keys do not match.');
          return;
        }
      }
      setBusy(true);
      try {
        if (isSetup) {
          await setupAdmin(keyInput.trim());
        } else {
          await loginAdmin(keyInput);
        }
        setKeyInput('');
        setConfirmKey('');
      } catch (err) {
        setError(err.message);
      } finally {
        setBusy(false);
      }
    };

    return (
      <Layout>
        <div className="max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 mt-6">
          <h1 className="text-xl font-semibold text-[#0F172A] tracking-tight">
            {isSetup ? 'Set up admin key' : 'Admin sign in'}
          </h1>
          <p className="text-sm text-[#64748B] mt-1.5 mb-6 leading-relaxed">
            {isSetup
              ? 'No ADMIN_KEY environment secret is set yet. Create a one-time admin passphrase to manage items, printable stickers, and the review queue.'
              : 'Enter the organizer admin key to manage inventory, inspect photo evidence, and resolve flagged items.'}
          </p>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">
                {isSetup ? 'New admin key' : 'Admin key'}
              </label>
              <input
                type="password"
                required
                autoFocus
                placeholder={isSetup ? 'At least 6 characters' : 'Enter admin key'}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono focus:outline-none focus:border-[#2563EB]"
              />
            </div>
            {isSetup && (
              <div>
                <label className="block text-xs font-medium text-[#0F172A] mb-1">
                  Confirm admin key
                </label>
                <input
                  type="password"
                  required
                  placeholder="Re-enter admin key"
                  value={confirmKey}
                  onChange={(e) => setConfirmKey(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            )}
            {error && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                {error}
              </div>
            )}
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[44px] rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 font-medium text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {busy && <Loader2 size={16} className="animate-spin" />}
              <span>{isSetup ? 'Save admin key & open console' : 'Sign in'}</span>
            </button>
          </form>
        </div>
      </Layout>
    );
  }

  const tabs = [
    { to: '/admin', label: 'Overview', exact: true },
    { to: '/admin/items', label: 'Items' },
    { to: '/admin/stickers', label: 'QR Stickers' },
    { to: '/admin/review', label: 'Review Queue' },
  ];

  return (
    <Layout wide>
      <div className="space-y-6">
        <div className="no-print flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-[#E2E8F0]">
          <div>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 mb-4 text-[14px]">
              {tabs.map((tab) => {
                const active = tab.exact
                  ? location.pathname === tab.to
                  : location.pathname.startsWith(tab.to);
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    className={`py-0.5 transition-colors whitespace-nowrap shrink-0 rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#2563EB] ${
                      active
                        ? 'text-[#0F172A] font-medium'
                        : 'text-[#64748B] font-normal hover:text-[#0F172A]'
                    }`}
                  >
                    {tab.label}
                  </Link>
                );
              })}
              <button
                type="button"
                onClick={logoutAdmin}
                className="py-0.5 text-[13px] font-normal text-[#64748B] hover:text-red-700 inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut size={13} />
                <span>Sign out</span>
              </button>
            </div>
            <h1 className="text-2xl font-semibold text-[#0F172A] tracking-tight">{title}</h1>
            {subtitle && <p className="text-[14px] text-[#64748B] mt-1">{subtitle}</p>}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
        {children}
      </div>
    </Layout>
  );
}
