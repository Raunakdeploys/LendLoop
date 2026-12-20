import React, { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Home, User, Radio, Shield, ScanLine, BellRing, ArrowRight } from 'lucide-react';
import { LoopLogo } from './Logo.jsx';
import { LumenButton } from './LumenButton.jsx';
import { QrScannerModal } from './QrScannerModal.jsx';
import { apiFetch } from '../lib/api.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { useAuth } from '../context/AuthContext.jsx';

export function Layout({ children, wide = false }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [scannerOpen, setScannerOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState({ total: 0, returns: 0, handovers: 0 });

  const loadApprovals = useCallback(() => {
    if (!user) {
      setPendingApprovals({ total: 0, returns: 0, handovers: 0 });
      return;
    }
    apiFetch('/api/me', { auth: 'user' })
      .then((res) => {
        const lent = Array.isArray(res?.lentLoans) ? res.lentLoans : [];
        const returns = lent.filter((l) => l.needsReturnApproval).length;
        const handovers = lent.filter((l) => l.needsHandoverApproval && !l.needsReturnApproval).length;
        const total = typeof res?.pendingApprovalCount === 'number' ? res.pendingApprovalCount : returns + handovers;
        setPendingApprovals({ total, returns, handovers });
      })
      .catch(() => {});
  }, [user]);

  useEffect(() => {
    loadApprovals();
    if (!user) return undefined;
    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (type === 'wall:refresh' || type === 'overdue') {
          loadApprovals();
        }
      },
    });
    return () => unsubscribe();
  }, [user, loadApprovals, location.pathname]);

  const navItems = [
    { to: '/', label: 'Browse', match: (p) => p === '/' || p.startsWith('/item/') },
    { to: '/wall', label: 'Live Status', match: (p) => p === '/wall' },
    { to: '/me', label: 'My Items', match: (p) => p === '/me' || p === '/register', badge: pendingApprovals.total },
    { to: '/admin', label: 'Admin', match: (p) => p.startsWith('/admin') },
  ];

  const showBanner = Boolean(user && pendingApprovals.total > 0 && location.pathname !== '/me');
  const bannerLabel =
    pendingApprovals.returns > 0 && pendingApprovals.handovers > 0
      ? `${pendingApprovals.returns} return ${pendingApprovals.returns === 1 ? 'approval' : 'approvals'} & ${pendingApprovals.handovers} handover ${pendingApprovals.handovers === 1 ? 'request' : 'requests'} waiting for you`
      : pendingApprovals.returns > 0
      ? `${pendingApprovals.returns} borrower ${pendingApprovals.returns === 1 ? 'is' : 'are'} waiting on your return approval`
      : `${pendingApprovals.handovers} handover ${pendingApprovals.handovers === 1 ? 'request' : 'requests'} waiting for your approval`;

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden flex flex-col app-textured-bg text-[#0F172A]">
      {/* Clean top bar with prominent primary action */}
      <header className="no-print sticky top-0 z-30 w-full bg-white/95 backdrop-blur-sm border-b border-[#E2E8F0]">
        <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-6 lg:gap-8 min-w-0">
            <Link
              to="/"
              className="flex items-center gap-2.5 text-[16px] font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#059669]"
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
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg whitespace-nowrap shrink-0 transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#059669] ${
                      active
                        ? 'bg-[#ECFDF5] text-[#047857] font-semibold'
                        : 'text-[#475569] font-medium hover:text-[#0F172A] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    <span>{item.label}</span>
                    {item.badge > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-amber-600 text-white text-[11px] font-mono font-bold tabular-nums leading-none">
                        {item.badge}
                      </span>
                    )}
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
                {pendingApprovals.total > 0 && (
                  <span className="w-2 h-2 rounded-full bg-amber-500" aria-label={`${pendingApprovals.total} pending approvals`} />
                )}
              </Link>
            )}
            <LumenButton
              compact
              onClick={() => setScannerOpen(true)}
            >
              <ScanLine size={15} strokeWidth={2.2} />
              <span>Scan QR</span>
            </LumenButton>
          </div>
        </div>
      </header>

      {showBanner && (
        <div className="no-print bg-amber-50 border-b border-amber-300">
          <Link
            to="/me"
            className="w-full max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold text-amber-950 hover:bg-amber-100/70 transition-colors"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <BellRing size={16} className="text-amber-700 shrink-0" />
              <span className="truncate">{bannerLabel}</span>
            </span>
            <span className="inline-flex items-center gap-1 shrink-0 underline underline-offset-4">
              <span>Review now</span>
              <ArrowRight size={14} />
            </span>
          </Link>
        </div>
      )}

      <main className={`flex-1 w-full min-w-0 mx-auto px-4 sm:px-6 lg:px-8 pb-24 md:pb-16 ${wide ? 'max-w-7xl pt-6 sm:pt-8' : 'max-w-4xl pt-6 sm:pt-10'}`}>
        {children}
      </main>

      <footer className="no-print hidden md:block border-t border-[#E2E8F0] bg-white">
        <div className="max-w-7xl mx-auto px-8 py-5 flex items-center justify-between text-[13px] text-[#64748B]">
          <span>LENDLOOP · Simple, photo-verified gear sharing</span>
          <div className="flex items-center gap-6">
            <Link to="/register" className="hover:text-[#059669] font-medium transition-colors">List your gear</Link>
            <Link to="/wall" className="hover:text-[#059669] font-medium transition-colors">Live Status</Link>
            <Link to="/admin/stickers" className="hover:text-[#059669] font-medium transition-colors">Print QR Labels</Link>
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
          { to: '/me', label: 'My Items', Icon: User, active: location.pathname === '/me' || location.pathname === '/register', badge: pendingApprovals.total },
          { to: '/admin', label: 'Admin', Icon: Shield, active: location.pathname.startsWith('/admin') },
        ].map(({ to, label, Icon, active, badge }) => (
          <Link
            key={to}
            to={to}
            className={`relative flex flex-col items-center justify-center min-h-[48px] text-[11px] transition-colors ${
              active ? 'text-[#059669] font-semibold' : 'text-[#64748B] font-medium'
            }`}
          >
            <span className="relative">
              <Icon size={19} strokeWidth={active ? 2.2 : 1.7} />
              {badge > 0 && (
                <span className="absolute -top-1.5 -right-2 inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full bg-amber-600 text-white text-[9px] font-mono font-bold tabular-nums leading-none">
                  {badge}
                </span>
              )}
            </span>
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
