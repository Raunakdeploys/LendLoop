import React, { useEffect, useState } from 'react';
import { Camera, Columns2, SlidersHorizontal } from 'lucide-react';
import { getAdminToken, getUserToken } from '../lib/api.js';

function useAuthPhoto(recordId, kind, auth, enabled) {
  const [url, setUrl] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setUrl(null);
      setFailed(true);
      return undefined;
    }

    let active = true;
    let created = null;
    setUrl(null);
    setFailed(false);

    const headers = {};
    const token =
      auth === 'admin'
        ? getAdminToken()
        : auth === 'user'
        ? getUserToken()
        : getAdminToken() || getUserToken();
    if (token) headers.Authorization = `Bearer ${token}`;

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
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [recordId, kind, auth, enabled]);

  return { url, failed };
}

function EmptyPhoto({ label, heightClass }) {
  return (
    <div
      className={`w-full ${heightClass} rounded-[8px] bg-[#F2F2F0] flex flex-col items-center justify-center text-xs text-[#737373] gap-1.5`}
    >
      <Camera size={18} strokeWidth={1.5} />
      <span>{label}</span>
    </div>
  );
}

/**
 * Interactive Out vs Return photo evidence comparator.
 * Defaults to drag-to-compare slider when both photos exist, with a one-tap
 * toggle to side-by-side view. Strictly uses authorized photo fetches.
 */
export function EvidenceCompare({
  recordId,
  hasOutPhoto = true,
  hasInPhoto = true,
  auth = 'any',
  active = false,
  compact = false,
  defaultMode = 'slider',
  dark = false,
}) {
  const out = useAuthPhoto(recordId, 'out', auth, hasOutPhoto);
  const inn = useAuthPhoto(recordId, 'in', auth, hasInPhoto);
  const canSlide = Boolean(out.url && inn.url);
  const [mode, setMode] = useState(defaultMode);
  const [split, setSplit] = useState(50);

  const heightClass = compact ? 'h-40 sm:h-44' : 'h-56 sm:h-64';
  const sliderHeightClass = compact ? 'h-44 sm:h-48' : 'h-64 sm:h-72';
  const showingSlider = canSlide && mode === 'slider';

  return (
    <div className="space-y-2.5">
      {canSlide && (
        <div className="flex items-center justify-between gap-2">
          <p className={`text-[12px] ${dark ? 'text-[#D4D4D4]' : 'text-[#737373]'}`}>
            {showingSlider ? 'Drag slider to compare borrow vs return condition' : 'Side-by-side condition photos'}
          </p>
          <div className="inline-flex items-center gap-3 shrink-0 text-[12px]">
            <button
              type="button"
              onClick={() => setMode('slider')}
              className={`inline-flex items-center gap-1 transition-colors cursor-pointer ${
                mode === 'slider'
                  ? dark
                    ? 'text-white font-medium'
                    : 'text-[#171717] font-medium'
                  : dark
                  ? 'text-[#A3A3A3] hover:text-white'
                  : 'text-[#737373] hover:text-[#171717]'
              }`}
            >
              <SlidersHorizontal size={12} />
              <span>Slider</span>
            </button>
            <button
              type="button"
              onClick={() => setMode('side')}
              className={`inline-flex items-center gap-1 transition-colors cursor-pointer ${
                mode === 'side'
                  ? dark
                    ? 'text-white font-medium'
                    : 'text-[#171717] font-medium'
                  : dark
                  ? 'text-[#A3A3A3] hover:text-white'
                  : 'text-[#737373] hover:text-[#171717]'
              }`}
            >
              <Columns2 size={12} />
              <span>Side</span>
            </button>
          </div>
        </div>
      )}

      {showingSlider ? (
        <div className={`relative w-full ${sliderHeightClass} rounded-[8px] overflow-hidden bg-[#171717] select-none`}>
          {/* Return photo (IN) sits full width underneath */}
          <img
            src={inn.url}
            alt="Return condition photo (in)"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover"
          />

          {/* Borrow photo (OUT) clipped on the left */}
          <div
            className="absolute inset-0 overflow-hidden"
            style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
          >
            <img
              src={out.url}
              alt="Borrow condition photo (out)"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>

          {/* Corner labels */}
          <span className="pointer-events-none absolute top-2.5 left-2.5 px-2 py-0.5 rounded bg-[#171717]/80 text-white font-mono text-[10px] font-medium tracking-wider">
            OUT
          </span>
          <span className="pointer-events-none absolute top-2.5 right-2.5 px-2 py-0.5 rounded bg-[#171717]/80 text-white font-mono text-[10px] font-medium tracking-wider">
            IN
          </span>

          {/* Vertical divider + handle */}
          <div
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white"
            style={{ left: `${split}%`, transform: 'translateX(-50%)' }}
          >
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-white border border-[#E5E5E5] text-[#171717] flex items-center justify-center">
              <SlidersHorizontal size={13} />
            </div>
          </div>

          {/* Accessible touch/mouse/keyboard range overlay */}
          <input
            type="range"
            min={0}
            max={100}
            value={split}
            aria-label="Compare borrow photo (left) and return photo (right)"
            onChange={(e) => setSplit(Number(e.target.value))}
            className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <p className={`text-[12px] mb-1 ${dark ? 'text-[#A3A3A3]' : 'text-[#737373]'}`}>Borrow photo (out)</p>
            {out.url ? (
              <img
                src={out.url}
                alt="Borrow photo (out)"
                referrerPolicy="no-referrer"
                className={`w-full ${heightClass} object-cover rounded-[8px] bg-[#F2F2F0]`}
              />
            ) : out.failed ? (
              <EmptyPhoto label="No borrow photo" heightClass={heightClass} />
            ) : (
              <div className={`w-full ${heightClass} rounded-[8px] bg-[#EBEBEB] animate-pulse`} />
            )}
          </div>
          <div>
            <p className={`text-[12px] mb-1 ${dark ? 'text-[#A3A3A3]' : 'text-[#737373]'}`}>Return photo (in)</p>
            {inn.url ? (
              <img
                src={inn.url}
                alt="Return photo (in)"
                referrerPolicy="no-referrer"
                className={`w-full ${heightClass} object-cover rounded-[8px] bg-[#F2F2F0]`}
              />
            ) : inn.failed ? (
              <EmptyPhoto label={active ? 'Awaiting return' : 'No return photo'} heightClass={heightClass} />
            ) : (
              <div className={`w-full ${heightClass} rounded-[8px] bg-[#EBEBEB] animate-pulse`} />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
