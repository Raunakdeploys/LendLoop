import React, { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Layout } from './Layout.jsx';
import { LumenButton } from './LumenButton.jsx';
import { useAuth } from '../context/AuthContext.jsx';

export function LendAuthGate({ title, subtitle }) {
  const { identify } = useAuth();
  const [studentId, setStudentId] = useState('');
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [needsName, setNeedsName] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await identify({
        studentId: studentId.trim(),
        pin,
        ...(needsName || name.trim() ? { name: name.trim() } : {}),
      });
    } catch (err) {
      if (err.code === 'NAME_REQUIRED') {
        setNeedsName(true);
        setError('First time here — add your name to register.');
      } else {
        setError(err.message || 'Sign in failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Layout>
      <div className="max-w-md mx-auto bg-white border border-[#E2E8F0] rounded-xl p-6 sm:p-8 mt-4 animate-rise-in">
        <h1 className="text-2xl font-bold text-[#0F172A] tracking-tight">{title}</h1>
        <p className="text-sm text-[#64748B] mt-1 mb-6">{subtitle}</p>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-[#0F172A] mb-1">Student ID</label>
            <input
              type="text"
              required
              autoCapitalize="characters"
              placeholder="e.g. TIU24018"
              value={studentId}
              onChange={(e) => setStudentId(e.target.value)}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm font-mono uppercase"
            />
          </div>
          {needsName && (
            <div>
              <label className="block text-xs font-medium text-[#0F172A] mb-1">Full name</label>
              <input
                type="text"
                required
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-sm"
              />
            </div>
          )}
          <div>
            <label className="block text-xs font-medium text-[#0F172A] mb-1">4-digit PIN</label>
            <input
              type="password"
              required
              inputMode="numeric"
              maxLength={4}
              placeholder="••••"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
              className="w-full min-h-[48px] px-3.5 rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] text-base font-mono tracking-[0.4em]"
            />
          </div>
          {error && <p className="text-xs text-red-700 font-medium">{error}</p>}
          <LumenButton type="submit" fullWidth disabled={busy}>
            {busy && <Loader2 size={16} className="animate-spin" />}
            <span>{needsName ? 'Register & continue' : 'Sign in'}</span>
          </LumenButton>
        </form>
      </div>
    </Layout>
  );
}
