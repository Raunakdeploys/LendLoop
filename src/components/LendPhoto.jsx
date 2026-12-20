import React, { useEffect, useState } from 'react';
import { getUserToken, getAdminToken } from '../lib/api.js';

export function LendPhoto({ url, alt = 'Evidence photo', className = 'w-full h-48 object-cover rounded-lg border border-[#E2E8F0]' }) {
  const [src, setSrc] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!url) {
      setSrc(null);
      return undefined;
    }
    let active = true;
    let objectUrl = null;
    setFailed(false);

    const headers = { 'X-Requested-With': 'lendloop' };
    const token = getUserToken() || getAdminToken();
    if (token) headers.Authorization = `Bearer ${token}`;

    fetch(url, { credentials: 'same-origin', headers })
      .then((res) => {
        if (!res.ok) throw new Error('Photo load failed');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url]);

  if (!url || failed) {
    return (
      <div className="w-full h-32 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] flex items-center justify-center text-xs text-[#64748B]">
        {failed ? 'Photo unavailable' : 'No photo yet'}
      </div>
    );
  }
  if (!src) {
    return <div className="w-full h-32 rounded-lg bg-[#F1F5F9] animate-pulse" />;
  }
  return <img src={src} alt={alt} className={className} />;
}
