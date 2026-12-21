// EFB Universal: datos del simulador en vivo y cálculo de despegue y aterrizaje.
// Se conecta por WebSocket al plugin que sirve esta página y se reconecta solo.

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const statusEl = $('status');
  const statusText = $('status-text');

  // Sin separador de miles (209327, no 209.327) para que no se confunda con decimales.
  const fmt = (v, digits = 0) =>
    Number.isFinite(v) ? v.toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits, useGrouping: false }) : '—';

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

  let latest = null;  // último estado recibido del simulador

  // --- Unidades ---------------------------------------------------------------
  // Por dentro todo va en kg y hPa (también lo que se manda a la otra tablet);
  // aquí solo se convierte lo que se ve y se escribe.
  const LB_PER_KG = 2.20462;
  const HPA_PER_INHG = 33.8639;
  const units = (() => {
    try { return { w: 'kg', p: 'hpa', ...JSON.parse(localStorage.getItem('efb.units')) }; } catch { return { w: 'kg', p: 'hpa' }; }
  })();
  const wOut = (kg) => (units.w === 'lb' ? kg * LB_PER_KG : kg);
  const wIn = (v) => (units.w === 'lb' ? v / LB_PER_KG : v);
  const pOut = (hpa) => (units.p === 'inhg' ? hpa / HPA_PER_INHG : hpa);
  const pIn = (v) => (units.p === 'inhg' ? v * HPA_PER_INHG : v);
  const fmtW = (kg) => fmt(wOut(kg));
  const fmtP = (hpa) => (units.p === 'inhg' ? `${fmt(pOut(hpa), 2)} inHg` : `${fmt(hpa)} hPa`);
  function showUnits() {
    $('unit-w').textContent = units.w.toUpperCase();
    $('unit-p').textContent = units.p === 'inhg' ? 'INHG' : 'HPA';
    for (const el of document.querySelectorAll('[data-unit="w"]')) el.textContent = units.w;
    for (const el of document.querySelectorAll('[data-unit="p"]')) el.textContent = units.p === 'inhg' ? 'inHg' : 'hPa';
  }
  function changeUnits(change) {
    const snaps = panels.map((p) => p.snapshot());
    Object.assign(units, change);
    try { localStorage.setItem('efb.units', JSON.stringify(units)); } catch {}
    showUnits();
    panels.forEach((p, i) => p.restore(snaps[i]));
    if (latest) render(latest);
  }
  $('unit-w').addEventListener('click', () => changeUnits({ w: units.w === 'kg' ? 'lb' : 'kg' }));
  $('unit-p').addEventListener('click', () => changeUnits({ p: units.p === 'hpa' ? 'inhg' : 'hpa' }));

  function render(s) {
    latest = s;
    if (!s.valid) {
      setStatus('connecting', 'Waiting for simulator…');
      return;
    }
    $('aircraft').textContent = s.aircraft || '—';
    if (s.version) $('version').textContent = s.version;
    $('ias').textContent = fmt(s.iasKt);
    $('alt').textContent = fmt(s.altFt);
    // Altitud QNH: la que marcaría el altímetro con el QNH real puesto
    // (unos 27 ft por hPa de diferencia con el reglaje actual).
    const baroOk = Number.isFinite(s.baroHpa) && s.baroHpa > 800;
    const qnhOk = Number.isFinite(s.qnhHpa);
    $('alt-baro').textContent = baroOk ? `BARO ${fmtP(s.baroHpa)}` : '';
    $('alt-qnh').textContent = baroOk && qnhOk ? fmt(s.altFt + (s.qnhHpa - s.baroHpa) * 27.3) : '—';
    $('qnh-live').textContent = qnhOk ? `QNH ${fmtP(s.qnhHpa)}` : '';
    $('hdg').textContent = Number.isFinite(s.hdgMag) ? String(Math.round(s.hdgMag) % 360 || 360).padStart(3, '0') : '—';
    $('vs').textContent = fmt(s.vsFpm);
    $('gs').textContent = fmt(s.gsKt);
    $('weight').textContent = fmtW(s.weightKg);
    $('pos').textContent = `${coord(s.lat, 'N', 'S')}  ${coord(s.lon, 'E', 'W')}`;
    $('ground').textContent = s.onGround ? 'ON GROUND' : 'AIRBORNE';
    for (const p of panels) {
      try { p.onState(s); } catch (err) { console.error(err); }
    }
  }

  // --- Pestañas --------------------------------------------------------------

  const tabs = document.querySelectorAll('.tabs [data-view]');
  function showView(name) {
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.view === name));
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
    try { localStorage.setItem('efb.view', name); } catch {}
  }
  for (const t of tabs) t.addEventListener('click', () => showView(t.dataset.view));

  // --- Despegue y aterrizaje -------------------------------------------------

  const P = window.EFBPerf;
  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } },
    set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} },
  };
  const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
  const meters = (v) => (Number.isFinite(v) ? `${fmt(Math.round(v / 10) * 10)} m` : '—');

  function PerfPanel(kind) {
    const isTo = kind === 'takeoff';
    const root = $(`view-${kind}`);
    root.append($('perf-template').content.cloneNode(true));
    const form = root.querySelector('form');
    const f = form.elements;
    const out = (name) => root.querySelector(`[data-out="${name}"]`);
    for (const el of root.querySelectorAll('[data-only]')) el.hidden = el.dataset.only !== kind;

    const saveKey = `efb.perf.${kind}`;
    let airport = null;
    let filled = false;
    let lastIcaoAcf = null;
    let retryTimer = null;

    // Campos con unidades: se guardan en kg / hPa y se enseñan en las elegidas.
    const WEIGHTS = ['empty', 'pax', 'cargo', 'fuel'];
    function toUi(k, v) {
      const n = num(v);
      if (WEIGHTS.includes(k)) return Number.isFinite(n) ? String(Math.round(wOut(n))) : '';
      if (k === 'qnh') return Number.isFinite(n) ? (units.p === 'inhg' ? pOut(n).toFixed(2) : String(Math.round(n))) : '';
      return v === undefined || v === null ? '' : String(v);
    }
    function fromUi(k) {
      const n = num(f[k].value);
      if (!Number.isFinite(n)) return NaN;
      if (WEIGHTS.includes(k)) return wIn(n);
      if (k === 'qnh') return pIn(n);
      return n;
    }
    function setQnhLimits() {
      const inHg = units.p === 'inhg';
      f.qnh.step = inHg ? '0.01' : '1';
      f.qnh.min = inHg ? '26.5' : '900';
      f.qnh.max = inHg ? '32.5' : '1100';
    }
    setQnhLimits();

    // Restaurar lo que el usuario escribió la última vez.
    const saved = store.get(saveKey);
    // Versiones anteriores guardaban solo «payload»: pasa entero a PAX.
    if (saved.pax === undefined && saved.payload !== undefined) { saved.pax = saved.payload; saved.cargo = '0'; }
    for (const k of ['icao', 'wet', 'windDir', 'windKt', 'oat', 'qnh', 'empty', 'pax', 'cargo', 'fuel', 'cg']) {
      if (saved[k] !== undefined && f[k]) f[k].value = toUi(k, saved[k]);
    }
    // Peso y clima siguen al simulador hasta que el usuario los cambia a mano;
    // los botones «Peso actual» y «Leer clima del simulador» vuelven a enlazarlos.
    const follow = { weight: saved.followWeight ?? true, wx: saved.followWx ?? true };

    const FIELDS = ['icao', 'rwy', 'wet', 'windDir', 'windKt', 'oat', 'qnh', 'empty', 'pax', 'cargo', 'fuel', 'cg', 'flaps', 'thrust', 'brake'];

    function collect() {
      const v = {};
      const prev = store.get(saveKey);
      for (const k of FIELDS) {
        if (!f[k]) continue;
        // Un desplegable aún sin opciones (avión o aeropuerto sin cargar)
        // conserva lo guardado en vez de perderlo.
        const empty = f[k].tagName === 'SELECT' && !f[k].options.length;
        if (empty) v[k] = prev[k] ?? '';
        else if (WEIGHTS.includes(k)) v[k] = Number.isFinite(fromUi(k)) ? String(Math.round(fromUi(k))) : '';
        else if (k === 'qnh') v[k] = Number.isFinite(fromUi(k)) ? String(Math.round(fromUi(k) * 10) / 10) : '';
        else v[k] = f[k].value;
      }
      v.followWeight = follow.weight;
      v.followWx = follow.wx;
      return v;
    }

    // Guarda en la tablet y, si lo ha cambiado el piloto (publish), lo manda
    // al plugin para que la otra tablet se ponga igual.
    let publishTimer = null;
    function save(publish = false) {
      store.set(saveKey, collect());
      if (publish) {
        clearTimeout(publishTimer);
        publishTimer = setTimeout(publishNow, 250);
      }
    }
    function publishNow() {
      clearTimeout(publishTimer);
      wsSend({ type: 'inputs', kind, from: clientId, data: collect() });
    }

    // Datos que llegan de la otra tablet.
    let gotRemote = false;
    function applyRemote(data) {
      gotRemote = true;
      if (!data || typeof data !== 'object') return;
      const icaoChanged = (data.icao || '') !== (airport?.icao || f.icao.value);
      for (const k of FIELDS) {
        if (data[k] === undefined || !f[k]) continue;
        if (k === 'rwy' && icaoChanged) continue;  // se elige al cargar el aeropuerto
        f[k].value = toUi(k, data[k]);
      }
      if (typeof data.followWeight === 'boolean') follow.weight = data.followWeight;
      if (typeof data.followWx === 'boolean') follow.wx = data.followWx;
      showFollow();
      store.set(saveKey, { ...collect(), ...data });
      if (icaoChanged && data.icao) loadAirport(data.icao, false);
      compute();
    }

    function fillWeather(s) {
      if (Number.isFinite(s.windDirTrue)) f.windDir.value = Math.round(s.windDirTrue) % 360;
      if (Number.isFinite(s.windKt)) f.windKt.value = Math.round(s.windKt);
      if (Number.isFinite(s.oatC)) f.oat.value = Math.round(s.oatC);
      if (Number.isFinite(s.qnhHpa)) f.qnh.value = toUi('qnh', s.qnhHpa);
    }

    function showFollow() {
      out('weight-src').textContent = follow.weight ? 'OEW and payload follow the sim. FOB is always the aircraft fuel.' : 'OEW and payload entered manually. FOB is always the aircraft fuel.';
      out('wx-src').textContent = follow.wx ? 'Following sim weather.' : 'Weather entered manually.';
    }
    showFollow();

    // X-Plane: total = vacío + pasajeros y carga (m_fixed) + combustible.
    // El vacío se saca por diferencia para que la suma cuadre con el total.
    // X-Plane solo da la carga total: CARGO se queda como esté y PAX es el resto.
    function fillWeight(s) {
      if (!Number.isFinite(s.weightKg)) return;
      const fuel = Number.isFinite(s.fuelKg) ? s.fuelKg : 0;
      const payload = Number.isFinite(s.payloadKg) ? s.payloadKg : 0;
      const cargo = Math.min(payload, Math.max(0, fromUi('cargo') || 0));
      f.empty.value = toUi('empty', s.weightKg - fuel - payload);
      f.cargo.value = toUi('cargo', cargo);
      f.pax.value = toUi('pax', payload - cargo);
    }
    // El combustible es siempre el real del avión.
    function fillFuel(s) {
      if (Number.isFinite(s.fuelKg)) f.fuel.value = toUi('fuel', s.fuelKg);
    }
    out('tow-label').textContent = isTo ? 'TOW' : 'LW';

    // Copia del simulador lo que siga enlazado. Devuelve true si cambió algo.
    function syncFromSim(s) {
      const fields = () => [f.empty.value, f.pax.value, f.cargo.value, f.fuel.value, f.windDir.value, f.windKt.value, f.oat.value, f.qnh.value].join();
      const before = fields();
      fillFuel(s);
      if (follow.weight) fillWeight(s);
      if (follow.wx) fillWeather(s);
      return before !== fields();
    }

    function setOptions(select, labels, keep) {
      const prev = keep ?? select.value;
      select.replaceChildren(...labels.map((l, i) => new Option(l, String(i))));
      if (prev !== '' && prev < labels.length) select.value = prev;
    }

    // Cambia de avión: etiquetas de flaps y frenos, y correcciones guardadas.
    function onAircraft(s) {
      if (s.aircraft === lastIcaoAcf) return;
      lastIcaoAcf = s.aircraft;
      const m = P.aircraftModel(s.acf, s.aircraft);
      const sv = store.get(saveKey);
      setOptions(f.flaps, isTo ? m.labels.to : m.labels.ldg, sv.flaps ?? '1');
      setOptions(f.brake, m.labels.brake, sv.brake ?? '1');
      // Empuje con los nombres de la cabina (TOGA/FLEX, TO-1 + ATM…).
      const opts = P.thrustOptions(m);
      const t = P.parseThrust(sv.thrust);
      const want = `${t.rating}${t.flex ? 'f' : ''}`;
      f.thrust.replaceChildren(...opts.map((o) => new Option(o.label, o.value)));
      f.thrust.value = opts.some((o) => o.value === want) ? want : opts[0].value;
    }

    async function loadAirport(icao, publish = true) {
      clearTimeout(retryTimer);
      const q = icao ? `?icao=${encodeURIComponent(icao)}` : '';
      out('airport').textContent = 'Searching…';
      let res;
      try {
        res = await fetch(`api/airport${q}`, { cache: 'no-store' });
      } catch {
        out('airport').textContent = 'No connection to the simulator.';
        return;
      }
      if (res.status === 503) {
        out('airport').textContent = 'X-Plane is loading airports, one moment…';
        retryTimer = setTimeout(() => loadAirport(icao, publish), 2000);
        return;
      }
      if (!res.ok) {
        airport = null;
        out('airport').textContent = icao ? `${icao.toUpperCase()} not found.` : 'No airport nearby.';
        f.rwy.replaceChildren();
        compute();
        return;
      }
      airport = await res.json();
      f.icao.value = airport.icao;
      const dist = Number.isFinite(airport.distanceNm) && airport.distanceNm > 1 ? ` · ${fmt(airport.distanceNm)} NM away` : '';
      out('airport').textContent = `${airport.name} · ${fmt(airport.elevFt)} ft${dist}`;
      const prev = store.get(saveKey).rwy;
      f.rwy.replaceChildren(...airport.runways.map((r) => new Option(
        `${r.name} · ${fmt(isTo ? r.toraM : r.ldaM)} m`, r.name)));
      if (airport.runways.some((r) => r.name === prev)) f.rwy.value = prev;
      else pickRunwayIntoWind();
      save(publish);
      compute();
    }

    function pickRunwayIntoWind() {
      if (!airport?.runways.length) return;
      const dir = num(f.windDir.value), kt = num(f.windKt.value) || 0;
      let best = airport.runways[0], bestScore = -Infinity;
      for (const r of airport.runways) {
        const head = Number.isFinite(dir) ? P.windComponents(dir, kt, r.headingTrue).head : 0;
        const score = head * 100 + (isTo ? r.toraM : r.ldaM) / 1000;
        if (score > bestScore) { bestScore = score; best = r; }
      }
      f.rwy.value = best.name;
    }

    function compute() {
      const s = latest;
      const speedsEl = out('speeds'), factsEl = out('facts'), warnEl = out('warnings'), bar = out('bar');
      const rwy = airport?.runways.find((r) => r.name === f.rwy.value);
      const missing = [];
      if (!s?.valid) missing.push('sim data');
      if (!rwy) missing.push('airport and runway');
      const payload = (fromUi('pax') || 0) + (fromUi('cargo') || 0);
      out('payload').textContent = fmtW(payload);
      const zfw = fromUi('empty') + payload;
      const inp = {
        weightKg: zfw + (fromUi('fuel') || 0), oatC: num(f.oat.value), qnhHpa: fromUi('qnh'),
        cgMac: isTo ? num(f.cg.value) : NaN,
        windDirTrue: num(f.windDir.value) || 0, windKt: num(f.windKt.value) || 0,
        elevFt: airport?.elevFt ?? 0, wet: f.wet.value === '1',
        flapIndex: Number(f.flaps.value || 1), brakeIndex: Number(f.brake.value || 1),
        thrustMode: f.thrust.value, rwy,
      };
      out('zfw').textContent = zfw > 0 ? fmtW(zfw) : '—';
      out('tow').textContent = inp.weightKg > 0 ? fmtW(inp.weightKg) : '—';
      if (!(inp.weightKg > 0)) missing.push('OEW');
      if (!Number.isFinite(inp.oatC)) missing.push('OAT');
      if (!(inp.qnhHpa > 800)) missing.push('QNH');
      if (missing.length) {
        speedsEl.replaceChildren();
        factsEl.replaceChildren();
        warnEl.replaceChildren();
        bar.hidden = true;
        const p = document.createElement('p');
        p.className = 'hint';
        p.textContent = `Missing: ${missing.join(', ')}.`;
        speedsEl.append(p);
        return;
      }

      const m = P.aircraftModel(s.acf, s.aircraft);
      out('acf').textContent = `X-Plane: VS clean ${fmt(s.acf?.vs)} kt, VSO ${fmt(s.acf?.vso)} kt, ` +
        `MTOW ${fmtW(s.acf?.mtowKg)} ${units.w}, ${m.engines} × ${m.cat}.`;

      const r = isTo ? P.computeTakeoff(m, inp) : P.computeLanding(m, inp);
      const speeds = isTo
        ? [['V1', r.v1], ['VR', r.vr], ['V2', r.v2]].filter(([, v]) => v !== null)
        : [['VREF', r.vref], ['VAPP', r.vapp]];
      speedsEl.replaceChildren(...speeds.map(([k, v]) => {
        const d = document.createElement('div');
        d.className = 'speed';
        d.innerHTML = `<span>${k}</span><b>${fmt(v)}</b><small>kt</small>`;
        return d;
      }));

      const wind = r.headKt >= 0 ? `HW ${fmt(r.headKt)} kt` : `TW ${fmt(-r.headKt)} kt`;
      const facts = isTo ? [
        ['FLAPS', r.flaps],
        ['THRUST', r.thrust],
        ...(r.trim ? [[r.trim.name, r.trim.value]] : []),
        ['GROUND ROLL', meters(r.rollM)],
        [m.cat === 'piston' ? 'TOD (50 ft)' : 'TOD (35 ft)', meters(r.todM)],
        ['TODR', meters(r.requiredM)],
        ['TORA', meters(r.availableM)],
      ] : [
        ['FLAPS', r.flaps],
        ['AUTOBRAKE', r.brake],
        ['LD (actual)', meters(r.actualM)],
        ['LDR (+15 %)', meters(r.requiredM)],
        [`DISPATCH LDR (×${inp.wet ? '1.92' : '1.67'})`, meters(r.dispatchM)],
        ['LDA', meters(r.availableM)],
      ];
      facts.push(['WIND', `${wind}, XW ${fmt(Math.abs(r.crossKt))} kt`]);
      facts.push(['PRESS ALT', `${fmt(r.pressureAltFt)} ft`]);
      factsEl.replaceChildren(...facts.flatMap(([k, v]) => {
        const dt = document.createElement('dt'); dt.textContent = k;
        const dd = document.createElement('dd'); dd.textContent = v;
        return [dt, dd];
      }));

      bar.hidden = false;
      bar.dataset.level = r.ratio > 1 ? 'bad' : r.ratio > 0.9 ? 'warn' : 'ok';
      bar.querySelector('.fill').style.width = `${Math.min(100, r.ratio * 100)}%`;
      bar.querySelector('span').textContent = `Runway used: ${fmt(r.ratio * 100)} %`;

      warnEl.replaceChildren(...r.warnings.map((w) => {
        const li = document.createElement('li'); li.textContent = w; return li;
      }));
    }

    form.addEventListener('input', (e) => {
      if (e.target.name === 'icao') return;
      if (['empty', 'pax', 'cargo'].includes(e.target.name)) follow.weight = false;
      if (['windDir', 'windKt', 'oat', 'qnh'].includes(e.target.name)) follow.wx = false;
      showFollow();
      save(true);
      compute();
    });
    form.addEventListener('change', (e) => {
      if (e.target.name === 'icao' && f.icao.value.trim().length >= 3) loadAirport(f.icao.value.trim());
    });
    form.addEventListener('submit', (e) => e.preventDefault());
    root.querySelector('[data-action="nearest"]').addEventListener('click', () => loadAirport(''));
    root.querySelector('[data-action="sim-weather"]').addEventListener('click', () => {
      follow.wx = true;
      showFollow();
      if (latest?.valid) fillWeather(latest);
      save(true);
      compute();
    });
    root.querySelector('[data-action="sim-weight"]').addEventListener('click', () => {
      follow.weight = true;
      showFollow();
      if (latest?.valid) fillWeight(latest);
      save(true);
      compute();
    });

    let lastCompute = 0;
    return {
      kind,
      // Cambio de unidades: se guarda en kg/hPa con las viejas y se vuelve a
      // escribir con las nuevas.
      snapshot: () => collect(),
      restore(v) {
        setQnhLimits();
        for (const k of [...WEIGHTS, 'qnh']) f[k].value = toUi(k, v[k]);
        compute();
      },
      onRemote(msg) { if (msg.from !== clientId) applyRemote(msg.data); },
      // Al conectar: si el plugin no tenía datos de esta pantalla (recién
      // arrancado), le damos los nuestros para que los reparta.
      onConnected() {
        gotRemote = false;
        setTimeout(() => { if (!gotRemote) publishNow(); }, 1000);
      },
      onState(s) {
        if (!s.valid) return;
        onAircraft(s);
        if (!filled) {
          filled = true;
          // Primera conexión: completar lo que esté vacío con datos del simulador.
          if (f.oat.value === '' || f.qnh.value === '') fillWeather(s);
          if (f.empty.value === '') fillWeight(s);
          syncFromSim(s);
          if (f.icao.value) loadAirport(f.icao.value, false);
          else if (isTo || s.onGround) loadAirport('', false);
          save();
        }
        // Recalcular en cuanto cambian el peso o el clima, y cada segundo por
        // si cambia algo más del avión.
        const changed = syncFromSim(s);
        if (changed) save();
        const now = Date.now();
        if (changed || now - lastCompute > 1000) { lastCompute = now; compute(); }
      },
    };
  }

  // Identifica esta tablet para no aplicarnos nuestros propios mensajes.
  const clientId = Math.random().toString(36).slice(2, 10);
  function wsSend(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  let panels = [];
  if (!P) {
    for (const k of ['takeoff', 'landing']) {
      $(`view-${k}`).innerHTML = '<p class="error">Could not load the performance module (perf.js). Reload the page with Ctrl+F5.</p>';
    }
  } else {
    for (const k of ['takeoff', 'landing']) {
      try {
        panels.push(PerfPanel(k));
      } catch (err) {
        $(`view-${k}`).innerHTML = '<p class="error"></p>';
        $(`view-${k}`).firstChild.textContent = `Error setting up the page: ${err.message}`;
      }
    }
  }
  showUnits();
  try { showView(localStorage.getItem('efb.view') || 'live'); } catch { showView('live'); }

  // --- Conexión con reconexión automática --------------------------------
  let ws = null;
  let retryMs = 500;
  let lastMsg = 0;
  let retryTimer = null;

  function connect() {
    clearTimeout(retryTimer);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = new URL('ws', `${proto}//${location.host}/`);
    setStatus('connecting', 'Connecting…');

    try {
      ws = new WebSocket(url);
    } catch {
      scheduleRetry();
      return;
    }

    ws.onopen = () => {
      retryMs = 500;
      for (const p of panels) p.onConnected();
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'inputs') {
        panels.find((p) => p.kind === msg.kind)?.onRemote(msg);
        return;
      }
      if (msg.type !== 'state') return;
      lastMsg = Date.now();
      if (msg.valid) setStatus('live', 'Live');
      render(msg);
    };
    ws.onclose = () => { ws = null; scheduleRetry(); };
    ws.onerror = () => { if (ws) ws.close(); };
  }

  function scheduleRetry() {
    setStatus('offline', `Offline, retrying in ${Math.ceil(retryMs / 1000)} s`);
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
