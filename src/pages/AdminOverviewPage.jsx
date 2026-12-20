import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, RefreshCw } from 'lucide-react';
import { AdminShell } from '../components/AdminShell.jsx';
import { apiFetch } from '../lib/api.js';
import { formatDateTime, formatRelative } from '../lib/format.js';
import { subscribeLiveEvents } from '../lib/live.js';
import { useAuth } from '../context/AuthContext.jsx';

export function AdminOverviewPage() {
  const { adminStatus } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = async (silent = false) => {
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await apiFetch('/api/admin/overview', { auth: 'admin' });
      setData(res);
    } catch (err) {
      setError(err.message);
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    if (!adminStatus.authenticated) return;
    load(false);
    const unsubscribe = subscribeLiveEvents({
      onEvent: (type) => {
        if (type === 'wall:refresh' || type === 'overdue') {
          load(true);
        }
      },
    });
    return unsubscribe;
  }, [adminStatus.authenticated]);

  const counts = data?.counts;

  return (
    <AdminShell
      title="Desk overview"
      subtitle="Live equipment counts, active borrows, overdue loans, and recent activity."
      actions={
        <div className="flex items-center gap-2">
          <Link
            to="/admin/items?new=1"
            className="min-h-[40px] px-4 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] text-white shadow-sm shadow-blue-600/20 text-xs font-semibold flex items-center gap-1.5"
          >
            <Plus size={14} />
            <span>Register item</span>
          </Link>
          <button
            type="button"
            onClick={() => load(false)}
            className="min-h-[40px] px-4 rounded-xl border border-[#E2E8F0] bg-white text-xs font-semibold text-[#0F172A] flex items-center gap-1.5 hover:border-[#2563EB] cursor-pointer"
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>
        </div>
      }
    >
      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">{error}</div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[
          { label: 'Total items', value: counts?.total },
          { label: 'Available', value: counts?.available, accent: 'text-emerald-800' },
          { label: 'Borrowed', value: counts?.borrowed },
          { label: 'Overdue', value: counts?.overdue, accent: counts?.overdue > 0 ? 'text-red-700' : '' },
          { label: 'In review', value: counts?.maintenance, accent: counts?.maintenance > 0 ? 'text-amber-800' : '' },
        ].map((kpi) => (
          <div key={kpi.label} className="bg-white border border-[#E2E8F0] rounded-xl p-5">
            <p className="text-xs text-[#64748B]">{kpi.label}</p>
            <p className={`text-3xl font-bold font-mono tabular-nums mt-1.5 ${kpi.accent || 'text-[#0F172A]'}`}>
              {loading ? '—' : kpi.value ?? 0}
            </p>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Active Loans */}
        <section className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
            <h2 className="text-base font-bold text-[#0F172A]">Active loans</h2>
            <span className="text-xs font-mono text-[#64748B] tabular-nums">
              {data?.activeLoans?.length || 0} out
            </span>
          </div>
          {!data?.activeLoans?.length ? (
            <div className="p-8 text-center text-sm text-[#64748B]">
              No items are currently borrowed.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs text-[#64748B]">
                  <tr>
                    <th className="py-2.5 px-5 font-medium">Item</th>
                    <th className="py-2.5 px-4 font-medium">Borrower</th>
                    <th className="py-2.5 px-5 font-medium text-right">Due</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F0F0F0]">
                  {data.activeLoans.map((loan) => (
                    <tr key={loan.id} className="hover:bg-[#F8FAFC]">
                      <td className="py-3 px-5">
                        <Link to={`/admin/item/${loan.itemId}`} className="font-semibold text-[#0F172A] hover:underline">
                          {loan.itemName}
                        </Link>
                        <div className="text-xs font-mono text-[#64748B] tabular-nums">{loan.itemId}</div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-[#0F172A] font-medium">{loan.borrowerName}</div>
                        <div className="text-xs font-mono text-[#64748B]">{loan.studentId}</div>
                      </td>
                      <td className="py-3 px-5 text-right">
                        <div className={`text-xs font-mono font-semibold tabular-nums ${loan.isOverdue ? 'text-red-700' : 'text-[#0F172A]'}`}>
                          {loan.isOverdue ? 'OVERDUE' : formatDateTime(loan.expectedReturnAt)}
                        </div>
                        <div className="text-[11px] text-[#64748B]">
                          {formatRelative(loan.expectedReturnAt)}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Recent Activity */}
        <section className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#E2E8F0]">
            <h2 className="text-base font-bold text-[#0F172A]">Recent activity</h2>
          </div>
          {!data?.activity?.length ? (
            <div className="p-8 text-center text-sm text-[#64748B]">No events logged yet.</div>
          ) : (
            <ul className="divide-y divide-[#F0F0F0] max-h-[420px] overflow-y-auto">
              {data.activity.map((ev) => (
                <li key={ev.id} className="px-5 py-3 text-sm">
                  <div className="flex items-center justify-between gap-2 text-xs mb-0.5">
                    <span className={`font-semibold ${
                      ev.action === 'OVERDUE' || ev.action === 'MAINTENANCE'
                        ? 'text-red-700'
                        : ev.action === 'FLAGGED'
                        ? 'text-amber-800'
                        : ev.action === 'RESOLVED'
                        ? 'text-emerald-800'
                        : 'text-[#0F172A]'
                    }`}>
                      {ev.action}
                    </span>
                    <span className="font-mono text-[#64748B] tabular-nums">
                      {formatRelative(ev.createdAt)}
                    </span>
                  </div>
                  <p className="text-xs text-[#475569] leading-relaxed">{ev.details}</p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </AdminShell>
  );
}
