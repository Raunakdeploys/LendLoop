/**
 * Unified real-time event subscriber.
 * - On Cloudflare Workers: connects to Durable Object WebSocket Hibernation (/api/ws).
 * - On local Node.js runtime: connects to Server-Sent Events (/api/events).
 * Discovers the active transport directly from /api/health so there are zero 404s.
 */
export function subscribeLiveEvents({ onEvent, onStatusChange }) {
  let closed = false;
  let ws = null;
  let es = null;
  let pingTimer = null;
  let retryTimer = null;
  let attempt = 0;

  const emitStatus = (connected, transport) => {
    if (!closed && onStatusChange) {
      onStatusChange({ connected, transport });
    }
  };

  const cleanupConnections = () => {
    if (pingTimer) {
      clearInterval(pingTimer);
      pingTimer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    if (ws) {
      try { ws.close(); } catch { /* noop */ }
      ws = null;
    }
    if (es) {
      try { es.close(); } catch { /* noop */ }
      es = null;
    }
  };

  const scheduleReconnect = (connectFn) => {
    if (closed) return;
    attempt = Math.min(attempt + 1, 5);
    const delay = Math.min(10000, 1000 * 2 ** (attempt - 1));
    retryTimer = setTimeout(() => {
      if (!closed) connectFn();
    }, delay);
  };

  const connectWebSocket = () => {
    if (closed) return;
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/api/ws`;
    try {
      ws = new WebSocket(wsUrl);
    } catch {
      emitStatus(false, 'ws');
      scheduleReconnect(connectWebSocket);
      return;
    }

    ws.onopen = () => {
      attempt = 0;
      emitStatus(true, 'ws');
      pingTimer = setInterval(() => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send('ping');
        }
      }, 25000);
    };

    ws.onmessage = (ev) => {
      if (ev.data === 'pong') return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg?.type && msg.type !== 'connected') {
          onEvent?.(msg.type, msg);
        }
      } catch {
        // Ignore non-JSON control frames
      }
    };

    ws.onclose = () => {
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      emitStatus(false, 'ws');
      scheduleReconnect(connectWebSocket);
    };

    ws.onerror = () => {
      try { ws?.close(); } catch { /* noop */ }
    };
  };

  const connectSse = () => {
    if (closed || typeof EventSource === 'undefined') {
      emitStatus(false, 'none');
      return;
    }
    try {
      es = new EventSource('/api/events');
    } catch {
      emitStatus(false, 'sse');
      scheduleReconnect(connectSse);
      return;
    }

    es.addEventListener('connected', () => {
      attempt = 0;
      emitStatus(true, 'sse');
    });

    es.addEventListener('wall:refresh', (ev) => {
      try {
        onEvent?.('wall:refresh', JSON.parse(ev.data || '{}'));
      } catch {
        onEvent?.('wall:refresh', {});
      }
    });

    es.addEventListener('overdue', (ev) => {
      try {
        onEvent?.('overdue', JSON.parse(ev.data || '{}'));
      } catch {
        onEvent?.('overdue', {});
      }
    });

    es.onerror = () => {
      emitStatus(false, 'sse');
    };
  };

  fetch('/api/health', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : {}))
    .then((health) => {
      if (closed) return;
      if (health.liveTransport === 'ws') {
        connectWebSocket();
      } else {
        connectSse();
      }
    })
    .catch(() => {
      if (!closed) connectSse();
    });

  return () => {
    closed = true;
    cleanupConnections();
  };
}
