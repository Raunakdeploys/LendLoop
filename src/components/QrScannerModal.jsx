import React, { useEffect, useRef, useState } from 'react';
import { X, Camera, Loader2 } from 'lucide-react';
import jsQR from 'jsqr';

function extractItemCode(rawText) {
  const text = String(rawText || '').trim();
  if (!text) return null;
  try {
    const parsed = new URL(text);
    const match = parsed.pathname.match(/\/item\/([A-Za-z0-9]+)/i);
    if (match) return match[1].toUpperCase();
  } catch {
    // Plain item code or relative URL
    const rel = text.match(/\/item\/([A-Za-z0-9]+)/i);
    if (rel) return rel[1].toUpperCase();
  }
  const clean = text.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (clean.length >= 3 && clean.length <= 12) return clean;
  return null;
}

export function QrScannerModal({ open, onClose, onCode }) {
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [starting, setStarting] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;

    let stopped = false;
    let stream = null;
    let rafId = null;

    setStarting(true);
    setError('');

    const startCamera = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Camera access is not available in this browser.');
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false,
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play();
        }
        setStarting(false);

        const scanFrame = () => {
          if (stopped) return;
          const v = videoRef.current;
          const canvas = canvasRef.current;
          if (v && canvas && v.readyState === v.HAVE_ENOUGH_DATA) {
            const w = Math.min(640, v.videoWidth || 640);
            const h = Math.round((w * (v.videoHeight || 480)) / (v.videoWidth || 640));
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d', { willReadFrequently: true });
            ctx.drawImage(v, 0, 0, w, h);
            const imgData = ctx.getImageData(0, 0, w, h);
            const decoded = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
            if (decoded?.data) {
              const code = extractItemCode(decoded.data);
              if (code) {
                stopped = true;
                stream?.getTracks().forEach((t) => t.stop());
                onCode(code);
                return;
              }
            }
          }
          rafId = requestAnimationFrame(scanFrame);
        };
        rafId = requestAnimationFrame(scanFrame);
      } catch (err) {
        if (!stopped) {
          setStarting(false);
          setError(err?.message || 'Camera permission denied. Enter the 6-character code instead.');
        }
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    startCamera();

    return () => {
      stopped = true;
      window.removeEventListener('keydown', onKeyDown);
      if (rafId) cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [open, onCode, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bg-[#111827] text-white rounded-2xl overflow-hidden border border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Camera size={16} className="text-[#B8F36B]" />
            <span>Scan item QR</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close scanner"
            className="min-w-[36px] min-h-[36px] flex items-center justify-center rounded-lg hover:bg-white/10 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="relative aspect-square bg-black flex items-center justify-center overflow-hidden">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-full object-cover"
          />
          <canvas ref={canvasRef} className="hidden" />

          {!error && (
            <div className="pointer-events-none absolute inset-10 border-2 border-[#B8F36B]/85 rounded-2xl" />
          )}

          {starting && !error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-xs text-[#CBD5E1]">
              <Loader2 size={22} className="animate-spin text-[#B8F36B]" />
              <span>Opening camera…</span>
            </div>
          )}

          {error && (
            <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-[#111827] gap-3">
              <p className="text-sm text-[#F8F9F5] font-medium">{error}</p>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[44px] px-5 rounded-xl bg-[#B8F36B] text-[#111827] text-xs font-semibold cursor-pointer"
              >
                Type code instead
              </button>
            </div>
          )}
        </div>

        <p className="px-4 py-3 text-center text-xs text-[#94A3B8]">
          Point at any LENDLOOP sticker to open it instantly.
        </p>
      </div>
    </div>
  );
}
