import React, { useEffect, useState } from 'react';
import { Camera } from 'lucide-react';
import { getAdminToken, getUserToken } from '../lib/api.js';

export function SecurePhoto({ recordId, kind, label, auth = 'any', className = 'w-full h-44 object-cover rounded-lg' }) {
  const [objectUrl, setObjectUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let createdUrl = null;
    setObjectUrl(null);
    setFailed(false);

    const headers = {};
    const token =
      auth === 'admin'
        ? getAdminToken()
        : auth === 'user'
        ? getUserToken()
        : getAdminToken() || getUserToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    fetch(`/api/photos/${encodeURIComponent(recordId)}/${encodeURIComponent(kind)}`, {
      credentials: 'same-origin',
      headers,
    })
      .then((res) => {
        if (!res.ok) throw new Error('Photo unavailable');
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [recordId, kind, auth]);

  if (failed) {
    return (
      <div className="w-full h-44 rounded-lg bg-[#F2F2F0] border border-[#E5E5E5] flex flex-col items-center justify-center text-xs text-[#737373] gap-1.5">
        <Camera size={20} strokeWidth={1.6} />
        <span>{label || 'No photo'}</span>
      </div>
    );
  }

  if (!objectUrl) {
    return (
      <div className="w-full h-44 rounded-lg bg-[#F2F2F0] animate-pulse" aria-label="Loading photo evidence" />
    );
  }

  return (
    <img
      src={objectUrl}
      alt={label || `${kind} evidence photo`}
      referrerPolicy="no-referrer"
      className={`${className} border border-[#E5E5E5] bg-white`}
    />
  );
}
