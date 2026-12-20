import React, { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Home, PlusCircle, User, Monitor, Shield, ScanLine, ShoppingBag } from 'lucide-react';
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
    <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col bg-[#FAFAFA] text-[#171717]">
      {/* Minimal full-width white top bar (~58px) */}
      <header className="no-print sticky top-0 z-30 w-full bg-white border-b border-[#E5E5E5]">
        <div className="w-full max-w-[1600px] mx-auto px-4 sm:px-6 lg:px-8 h-[58px] grid grid-cols-[1fr_auto] md:grid-cols-[1fr_auto_1fr] items-center gap-4">
          <Link
            to="/"
            className="justify-self-start flex items-center gap-2 text-[15px] font-semibold tracking-tight text-[#171717] whitespace-nowrap shrink-0 rounded focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#171717]"
          >
            <LoopLogo size={20} />
            <span>LENDLOOP</span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden md:flex items-center justify-center gap-7 text-[14px]">
            {navItems.map((item) => {
              const active = item.match(location.pathname);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`whitespace-nowrap shrink-0 py-1 rounded transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#171717] ${
                    active
                      ? 'text-[#171717] font-medium'
                      : 'text-[#737373] font-normal hover:text-[#171717]'
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          <div className="justify-self-end flex items-center gap-1 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              aria-label="Scan QR code"
              title="Scan QR"
              className="w-10 h-10 inline-flex items-center justify-center rounded-full text-[#171717] hover:bg-[#F5F5F5] transition-colors duration-150 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
            >
              <ScanLine size={19} strokeWidth={1.6} />
            </button>
            <Link
              to="/me"
              aria-label={user ? `${user.firstName}'s loans` : 'My loans'}
              title={user ? `${user.firstName} · My Loans` : 'My Loans'}
              className="min-w-[40px] h-10 px-2 inline-flex items-center justify-center gap-1.5 rounded-full text-[#171717] hover:bg-[#F5F5F5] transition-colors duration-150 whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171717]"
            >
              <ShoppingBag size={19} strokeWidth={1.6} />
              {user && (
                <span className="hidden sm:inline text-[13px] font-medium text-[#171717]">
                  {user.firstName}
                </span>
              )}
            </Link>
          </div>
        </div>
      </header>

      <main className={`flex-1 w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pb-24 md:pb-16 ${wide ? 'max-w-[1600px] pt-10 sm:pt-[60px]' : 'max-w-5xl pt-8 sm:pt-12'}`}>
        {children}
      </main>

      <footer className="no-print hidden md:block border-t border-[#E5E5E5] bg-[#FAFAFA]">
        <div className="max-w-[1600px] mx-auto px-8 py-6 flex items-center justify-between text-[12px] text-[#737373]">
          <span>LENDLOOP · Borrow it. Use it. Bring it back.</span>
          <div className="flex items-center gap-6">
            <Link to="/wall" className="hover:text-[#171717] transition-colors">Projector Wall</Link>
            <Link to="/admin/stickers" className="hover:text-[#171717] transition-colors">QR Stickers</Link>
            <Link to="/admin/review" className="hover:text-[#171717] transition-colors">Review Queue</Link>
          </div>
        </div>
      </footer>

      {/* Mobile thumb-zone bottom tab bar */}
      <nav
        aria-label="Mobile navigation"
        className="no-print md:hidden fixed bottom-0 left-0 right-0 z-30 bg-white border-t border-[#E5E5E5] grid grid-cols-5 h-[58px]"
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
            className={`flex flex-col items-center justify-center min-h-[48px] text-[11px] transition-colors ${
              active ? 'text-[#171717] font-medium' : 'text-[#737373] font-normal'
            }`}
          >
            <Icon size={18} strokeWidth={active ? 2 : 1.5} />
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
