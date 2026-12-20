// EFB Universal - fase 0: muestra los datos del simulador en vivo.
// Se conecta por WebSocket al plugin que sirve esta página y se reconecta solo.

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const statusEl = $('status');
  const statusText = $('status-text');

  const fmt = (v, digits = 0) =>
    Number.isFinite(v) ? v.toLocaleString('es-ES', { maximumFractionDigits: digits, minimumFractionDigits: digits, useGrouping: false }) : '—';

  const coord = (v, pos, neg) => {
    if (!Number.isFinite(v)) return '—';
    const a = Math.abs(v);
    const d = Math.floor(a);
    const m = (a - d) * 60;
    return `${a === v ? pos : neg}${d}° ${m.toFixed(2)}′`;
  };

  function setStatus(state, text) {
    statusEl.dataset.state = state;
    statusText.textContent = text;
    document.body.classList.toggle('stale', state !== 'live');
  }

  function render(s) {
    if (!s.valid) {
      setStatus('connecting', 'Esperando al simulador…');
      return;
    }
    $('aircraft').textContent = s.aircraft || '—';
    $('ias').textContent = fmt(s.iasKt);
    $('alt').textContent = fmt(s.altFt);
    $('hdg').textContent = Number.isFinite(s.hdgMag) ? String(Math.round(s.hdgMag) % 360 || 360).padStart(3, '0') : '—';
    $('vs').textContent = fmt(s.vsFpm);
    $('gs').textContent = fmt(s.gsKt);
    $('weight').textContent = fmt(s.weightKg);
    $('pos').textContent = `${coord(s.lat, 'N', 'S')}  ${coord(s.lon, 'E', 'W')}`;
    $('ground').textContent = s.onGround ? 'En tierra' : 'En vuelo';
  }

  // --- Conexión con reconexión automática --------------------------------
  let ws = null;
  let retryMs = 500;
  let lastMsg = 0;
  let retryTimer = null;

  function connect() {
    clearTimeout(retryTimer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL('ws', `${proto}//${location.host}/`);
    setStatus('connecting', 'Conectando…');

    try {
      ws = new WebSocket(url);
    } catch {
      scheduleRetry();
      return;
    }

    ws.onopen = () => { retryMs = 500; };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type !== 'state') return;
      lastMsg = Date.now();
      if (msg.valid) setStatus('live', 'En vivo');
      render(msg);
    };
    ws.onclose = () => { ws = null; scheduleRetry(); };
    ws.onerror = () => { if (ws) ws.close(); };
  }

  function scheduleRetry() {
    setStatus('offline', `Sin conexión, reintentando en ${Math.ceil(retryMs / 1000)} s`);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 5000);
  }

  // Si dejan de llegar datos (wifi caído sin cierre limpio), forzar reconexión.
  setInterval(() => {
    if (ws && ws.readyState === WebSocket.OPEN && lastMsg && Date.now() - lastMsg > 3000) {
      ws.close();
    }
  }, 1000);

  // Al volver a la app (tablet bloqueada o en segundo plano), reconectar ya.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !ws) {
      retryMs = 500;
      connect();
    }
  });

  $('fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
  });

  connect();
})();
