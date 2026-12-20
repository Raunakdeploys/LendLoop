import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { apiFetch, setUserToken, setAdminToken } from '../lib/api.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loopScore, setLoopScore] = useState(null);
  const [userChecked, setUserChecked] = useState(false);

  const [adminStatus, setAdminStatus] = useState({
    configured: true,
    source: 'none',
    authenticated: false,
    loaded: false,
  });

  const refreshMe = useCallback(async () => {
    try {
      const data = await apiFetch('/api/me', { auth: 'user' });
      setUser(data.user);
      setLoopScore(data.loopScore);
      return data;
    } catch {
      setUser(null);
      setLoopScore(null);
      return null;
    } finally {
      setUserChecked(true);
    }
  }, []);

  const refreshAdminStatus = useCallback(async () => {
    try {
      const data = await apiFetch('/api/admin/status', { auth: 'admin' });
      setAdminStatus({ ...data, loaded: true });
      return data;
    } catch {
      setAdminStatus({ configured: false, source: 'none', authenticated: false, loaded: true });
      return null;
    }
  }, []);

  useEffect(() => {
    refreshMe();
    refreshAdminStatus();
  }, [refreshMe, refreshAdminStatus]);

  const identify = async ({ studentId, name, pin }) => {
    const data = await apiFetch('/api/auth/identify', {
      method: 'POST',
      auth: 'none',
      body: { studentId, name, pin },
    });
    if (data.token) setUserToken(data.token);
    setUser(data.user);
    setLoopScore(data.loopScore);
    return data;
  };

  const logoutUser = async () => {
    await apiFetch('/api/auth/logout', { method: 'POST', auth: 'user' }).catch(() => {});
    setUserToken(null);
    setUser(null);
    setLoopScore(null);
  };

  const loginAdmin = async (key) => {
    const data = await apiFetch('/api/admin/login', {
      method: 'POST',
      auth: 'none',
      body: { key },
    });
    if (data.token) setAdminToken(data.token);
    setAdminStatus((prev) => ({ ...prev, configured: true, authenticated: true }));
    return data;
  };

  const setupAdmin = async (key) => {
    const data = await apiFetch('/api/admin/setup', {
      method: 'POST',
      auth: 'none',
      body: { key },
    });
    if (data.token) setAdminToken(data.token);
    setAdminStatus({ configured: true, source: 'setup', authenticated: true, loaded: true });
    return data;
  };

  const logoutAdmin = async () => {
    await apiFetch('/api/admin/logout', { method: 'POST', auth: 'admin' }).catch(() => {});
    setAdminToken(null);
    setAdminStatus((prev) => ({ ...prev, authenticated: false }));
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loopScore,
        userChecked,
        setLoopScore,
        refreshMe,
        identify,
        logoutUser,
        adminStatus,
        refreshAdminStatus,
        loginAdmin,
        setupAdmin,
        logoutAdmin,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
