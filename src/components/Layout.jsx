import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Home, PlusCircle, User, Monitor, Shield, ScanLine } from 'lucide-react';
import { LoopLogo } from './Logo.jsx';
import { QrScannerModal } from './QrScannerModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export function Layout({ children, wide = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [scannerOpen, setScannerOpen] = useState(false);

  const navItems = [
    { to: '/', label: 'Borrow', match: (p) => p === '/' || p.startsWith('/item/') },
    { to: '/register', label: 'List Gear', match: (p) => p === '/register' },
    { to: '/me', label: 'My Loans', match: (p) => p === '/me' },
    { to: '/wall', label: 'Live Wall', match: (p) => p === '/wall' },
    { to: '/admin', label: 'Admin', match: (p) => p.startsWith('/admin') },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F9F5] text-[#111827]">
      {/* Strict 3-zone top bar */}
      <header className="no-print sticky top-0 z-30 bg-[#F8F9F5]/95 backdrop-blur-md border-b border-[#E5E7EB]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-8">
          <Link
            to="/"
            className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-[#111827] whitespace-nowrap shrink-0"
            style={{ fontFamily: 'var(--font-display)' }}
          >
            <LoopLogo size={26} />
            <span>LENDLOOP</span>
          </Link>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => {
              const active = item.match(location.pathname);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`whitespace-nowrap shrink-0 py-1 border-b-2 transition-colors ${
                    active
                      ? 'border-[#111827] text-[#111827]'
                      : 'border-transparent text-[#64748B] hover:text-[#111827]'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="flex items-center shrink-0">
            {user ? (
              <Link
                to="/me"
                className="px-4 py-2 min-h-[40px] flex items-center justify-center rounded-lg bg-[#111827] text-[#B8F36B] text-xs font-semibold hover:bg-[#1F2937] transition-colors whitespace-nowrap shrink-0"
              >
                {user.firstName}
              </Link>
            ) : (
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="px-4 py-2 min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#111827] text-[#B8F36B] text-xs font-semibold hover:bg-[#1F2937] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <ScanLine size={14} />
                <span>Scan QR</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main className={`flex-1 w-full mx-auto px-4 sm:px-6 py-6 sm:py-10 pb-24 md:pb-12 ${wide ? 'max-w-7xl' : 'max-w-6xl'}`}>
        {children}
      </main>

      <footer className="no-print hidden md:block border-t border-[#E5E7EB] bg-[#F8F9F5]">
        <div className="max-w-7xl mx-auto px-6 py-5 flex items-center justify-between text-xs text-[#64748B]">
          <span>LENDLOOP · Borrow it. Use it. Bring it back.</span>
          <div className="flex items-center gap-5">
            <Link to="/wall" className="hover:text-[#111827] transition-colors">Projector Wall</Link>
            <Link to="/admin/stickers" className="hover:text-[#111827] transition-colors">QR Stickers</Link>
            <Link to="/admin/review" className="hover:text-[#111827] transition-colors">Review Queue</Link>
          </div>
        </div>
      </footer>

      {/* Mobile thumb-zone bottom tab bar (compact height <= 60px) */}
      <nav
        aria-label="Mobile navigation"
        className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E5E7EB] grid grid-cols-5 h-[60px]"
      >
        {[
          { to: '/', label: 'Borrow', Icon: Home, active: location.pathname === '/' || location.pathname.startsWith('/item/') },
          { to: '/register', label: 'List', Icon: PlusCircle, active: location.pathname === '/register' },
          { to: '/me', label: 'Loans', Icon: User, active: location.pathname === '/me' },
          { to: '/wall', label: 'Wall', Icon: Monitor, active: location.pathname === '/wall' },
          { to: '/admin', label: 'Admin', Icon: Shield, active: location.pathname.startsWith('/admin') },
        ].map(({ to, label, Icon, active }) => (
          <Link
            key={to}
            to={to}
            className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] font-medium transition-colors ${
              active ? 'text-[#111827]' : 'text-[#64748B]'
            }`}
          >
            <Icon size={19} strokeWidth={active ? 2.4 : 1.8} />
            <span className="mt-0.5 whitespace-nowrap">{label}</span>
          </Link>
        ))}
      </nav>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onCode={(scannedCode) => {
          setScannerOpen(false);
          navigate(`/item/${scannedCode}`);
        }}
      />
    </div>
  );
}
