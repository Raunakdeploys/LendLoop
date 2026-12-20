import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Home, User, Radio, Shield, ScanLine } from 'lucide-react';
import { LoopLogo } from './Logo.jsx';
import { QrScannerModal } from './QrScannerModal.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export function Layout({ children, wide = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [scannerOpen, setScannerOpen] = useState(false);

  const navItems = [
    { to: '/', label: 'Browse', match: (p) => p === '/' || p.startsWith('/item/') },
    { to: '/wall', label: 'Live Status', match: (p) => p === '/wall' },
    { to: '/me', label: 'My Items', match: (p) => p === '/me' || p === '/register' },
    { to: '/admin', label: 'Admin', match: (p) => p.startsWith('/admin') },
  ];

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-[#F8FAFC] text-[#0F172A]">
      {/* Clean top bar with prominent primary action */}
      <header className="no-print sticky top-0 z-30 w-full bg-white/95 backdrop-blur-sm border-b border-[#E2E8F0]">
        <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 lg:gap-8 min-w-0">
            <Link
              to="/"
              className="flex items-center gap-2.5 text-[16px] font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#2563EB]"
            >
              <LoopLogo size={28} />
              <span>LENDLOOP</span>
            </Link>

            <nav aria-label="Primary navigation" className="hidden md:flex items-center gap-1.5 text-[14px]">
              {navItems.map((item) => {
                const active = item.match(location.pathname);
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`px-3.5 py-2 rounded-lg whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB] ${
                      active
                        ? 'bg-[#EFF6FF] text-[#1D4ED8] font-semibold'
                        : 'text-[#475569] font-medium hover:text-[#0F172A] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    {item.label}
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {user && (
              <Link
                to="/me"
                className="hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] font-medium text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors whitespace-nowrap"
              >
                <User size={15} />
                <span>{user.firstName}</span>
              </Link>
            )}
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="min-h-[40px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[13px] font-semibold shadow-sm shadow-blue-600/20 inline-flex items-center gap-1.5 transition-all cursor-pointer whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563EB]"
            >
              <ScanLine size={16} strokeWidth={2.2} />
              <span>Scan QR</span>
            </button>
          </div>
        </div>
      </header>

      <main className={`flex-1 w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pb-24 md:pb-16 ${wide ? 'max-w-7xl pt-6 sm:pt-8' : 'max-w-4xl pt-6 sm:pt-10'}`}>
        {children}
      </main>

      <footer className="no-print hidden md:block border-t border-[#E2E8F0] bg-white">
        <div className="max-w-7xl mx-auto px-8 py-5 flex items-center justify-between text-[13px] text-[#64748B]">
          <span>LENDLOOP · Simple, photo-verified gear sharing</span>
          <div className="flex items-center gap-6">
            <Link to="/register" className="hover:text-[#2563EB] font-medium transition-colors">List your gear</Link>
            <Link to="/wall" className="hover:text-[#2563EB] font-medium transition-colors">Live Status</Link>
            <Link to="/admin/stickers" className="hover:text-[#2563EB] font-medium transition-colors">Print QR Labels</Link>
          </div>
        </div>
      </footer>

      {/* Clean 4-tab mobile bottom bar */}
      <nav
        aria-label="Mobile navigation"
        className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E2E8F0] grid grid-cols-4 h-[62px]"
      >
        {[
          { to: '/', label: 'Browse', Icon: Home, active: location.pathname === '/' || location.pathname.startsWith('/item/') },
          { to: '/wall', label: 'Live', Icon: Radio, active: location.pathname === '/wall' },
          { to: '/me', label: 'My Items', Icon: User, active: location.pathname === '/me' || location.pathname === '/register' },
          { to: '/admin', label: 'Admin', Icon: Shield, active: location.pathname.startsWith('/admin') },
        ].map(({ to, label, Icon, active }) => (
          <Link
            key={to}
            to={to}
            className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] transition-colors ${
              active ? 'text-[#2563EB] font-semibold' : 'text-[#64748B] font-medium'
            }`}
          >
            <Icon size={19} strokeWidth={active ? 2.2 : 1.7} />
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
