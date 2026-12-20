import React, { useEffect, useRef, useState } from 'react';
import { Mic, Square, Loader2 } from 'lucide-react';
import { apiFetch } from '../lib/api.js';

export function VoiceNoteButton({ onTranscript, auth = 'user' }) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState('');
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const timerRef = useRef(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.onstop = null;
        try { recorderRef.current.stop(); } catch { /* noop */ }
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const stopRecording = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setRecording(false);
  };

  const startRecording = async () => {
    setError('');
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('Voice recording not supported here — type your note instead.');
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      streamRef.current = stream;
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosenType = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || '';
      const recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);

      chunksRef.current = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (streamRef.current === stream) streamRef.current = null;
        if (!mountedRef.current) return;
        const mime = recorder.mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size < 200) {
          setError('Recording too short — try again.');
          return;
        }
        setTranscribing(true);
        try {
          const form = new FormData();
          form.set('audio', blob, 'note.webm');
          const res = await apiFetch('/api/return/voice', {
            method: 'POST',
            auth,
            body: form,
          });
          if (mountedRef.current) {
            onTranscript(res.transcript, res.classification || null);
          }
        } catch (err) {
          if (mountedRef.current) setError(err.message);
        } finally {
          if (mountedRef.current) setTranscribing(false);
        }
      };

      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      // Auto-stop after 12 seconds so notes stay snappy and frugal
      timerRef.current = setTimeout(stopRecording, 12000);
    } catch (err) {
      if (mountedRef.current) setError(err?.message || 'Microphone permission denied.');
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={recording ? stopRecording : startRecording}
        disabled={transcribing}
        className={`min-h-[36px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          recording
            ? 'bg-red-700 text-white border-red-700'
            : 'bg-[#FAFAFA] text-[#171717] border-[#E5E5E5] hover:border-[#171717]'
        }`}
      >
        {transcribing ? (
          <>
            <Loader2 size={13} className="animate-spin" />
            <span>Transcribing…</span>
          </>
        ) : recording ? (
          <>
            <Square size={12} fill="currentColor" />
            <span>Stop</span>
          </>
        ) : (
          <>
            <Mic size={13} />
            <span>Speak note</span>
          </>
        )}
      </button>
      {error && <span className="text-[11px] text-red-700 text-right">{error}</span>}
    </div>
  );
}
