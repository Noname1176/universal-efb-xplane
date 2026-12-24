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
    renderFms();
  }
  $('unit-w').addEventListener('click', () => changeUnits({ w: units.w === 'kg' ? 'lb' : 'kg' }));
  $('unit-p').addEventListener('click', () => changeUnits({ p: units.p === 'hpa' ? 'inhg' : 'hpa' }));

  function render(s) {
    latest = s;
    if (s.valid && burn) burn.add(s);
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
    document.body.dataset.view = name;
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
    try { localStorage.setItem('efb.view', name); } catch {}
    renderFms();
  }
  for (const t of tabs) t.addEventListener('click', () => showView(t.dataset.view));

  // --- Despegue y aterrizaje -------------------------------------------------

  const P = window.EFBPerf;
  const burn = P?.burnMeter();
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
    const WEIGHTS = ['empty', 'pax', 'cargo', 'fuel', 'trip', 'block'];
    function toUi(k, v) {
      const n = num(v);
      if (WEIGHTS.includes(k)) return Number.isFinite(n) ? String(Math.round(wOut(n))) : '';
      if (k === 'qnh') return Number.isFinite(n) ? (units.p === 'inhg' ? String(Math.round(pOut(n) * 100)) : String(Math.round(n))) : '';
      return v === undefined || v === null ? '' : String(v);
    }
    function fromUi(k) {
      const n = num(f[k].value);
      if (!Number.isFinite(n)) return NaN;
      if (WEIGHTS.includes(k)) return wIn(n);
      // En inHg se escribe sin punto (2992), pero 29.92 también vale.
      if (k === 'qnh') return pIn(units.p === 'inhg' && n >= 100 ? n / 100 : n);
      return n;
    }
    function setQnhLimits() {
      const inHg = units.p === 'inhg';
      f.qnh.min = inHg ? '2650' : '900';
      f.qnh.max = inHg ? '3250' : '1100';
      f.qnh.placeholder = inHg ? '2992' : '1013';
    }
    setQnhLimits();

    // Restaurar lo que el usuario escribió la última vez.
    const saved = store.get(saveKey);
    // Versiones anteriores guardaban solo «payload»: pasa entero a PAX.
    if (saved.pax === undefined && saved.payload !== undefined) { saved.pax = saved.payload; saved.cargo = '0'; }
    for (const k of ['icao', 'wet', 'windDir', 'windKt', 'oat', 'qnh', 'empty', 'pax', 'cargo', 'fuel', 'trip', 'block', 'cg']) {
      if (saved[k] !== undefined && f[k]) f[k].value = toUi(k, saved[k]);
    }
    // Peso y clima siguen al simulador hasta que el usuario los cambia a mano;
    // los botones «Peso actual» y «Leer clima del simulador» vuelven a enlazarlos.
    const follow = { weight: saved.followWeight ?? true, wx: saved.followWx ?? true, cg: saved.followCg ?? true };
    // Cuándo tocó un piloto unos datos por última vez, en cualquier tablet; 0 si
    // solo los ha rellenado la página. Entre dos tablets se quedan los más
    // recientes, así que una sin tocar no borra los de la otra. Hasta la b32 no
    // se guardaba la hora: 1 si hay algo que solo puede haber puesto el piloto.
    const editTime = (d) => d.editedAt ?? Number(!!(d.trip || d.block ||
      [d.followWeight, d.followWx, d.followCg].includes(false)));
    let editedAt = editTime(saved);

    const FIELDS = ['icao', 'rwy', 'wet', 'windDir', 'windKt', 'oat', 'qnh', 'empty', 'pax', 'cargo', 'fuel', 'trip', 'block', 'cg', 'flaps', 'thrust', 'brake'];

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
      v.followCg = follow.cg;
      v.editedAt = editedAt;
      v.ofp = appliedOfp.get();
      return v;
    }

    // Guarda en la tablet y, si lo ha cambiado el piloto (publish), lo manda
    // al plugin para que la otra tablet se ponga igual.
    let publishTimer = null;
    function save(publish = false) {
      // Siempre después de lo último visto, aunque el reloj de la tablet atrase.
      if (publish) editedAt = Math.max(Date.now(), editedAt + 1);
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
      // Lo de esta tablet es más reciente: se manda en vez de perderlo.
      if (editTime(data) < editedAt) { publishNow(); return; }
      editedAt = editTime(data);
      if (data.ofp) appliedOfp.set(data.ofp);
      const icaoChanged = (data.icao || '') !== (airport?.icao || f.icao.value);
      for (const k of FIELDS) {
        if (data[k] === undefined || !f[k]) continue;
        if (k === 'rwy' && icaoChanged) continue;  // se elige al cargar el aeropuerto
        f[k].value = toUi(k, data[k]);
      }
      if (typeof data.followWeight === 'boolean') follow.weight = data.followWeight;
      if (typeof data.followWx === 'boolean') follow.wx = data.followWx;
      if (typeof data.followCg === 'boolean') follow.cg = data.followCg;
      showFollow();
      store.set(saveKey, { ...collect(), ...data });
      if (icaoChanged && data.icao) {
        f.rwy.replaceChildren();  // sin lista, collect conserva la pista recibida
        loadAirport(data.icao, false);
      }
      compute();
    }

    function fillWeather(s) {
      if (Number.isFinite(s.windDirTrue)) f.windDir.value = Math.round(s.windDirTrue) % 360;
      if (Number.isFinite(s.windKt)) f.windKt.value = Math.round(s.windKt);
      if (Number.isFinite(s.oatC)) f.oat.value = Math.round(s.oatC);
      if (Number.isFinite(s.qnhHpa)) f.qnh.value = toUi('qnh', s.qnhHpa);
    }

    function showFollow() {
      out('weight-src').textContent = follow.weight ? 'Following the aircraft weights.' : 'OEW and payload entered manually.';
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
    // X-Plane 12 da el CG en % MAC; si no llega, se queda lo que haya escrito.
    function fillCg(s) {
      if (Number.isFinite(s.cgMac)) f.cg.value = s.cgMac.toFixed(1);
    }
    out('tow-label').textContent = isTo ? 'TOW' : 'LW';

    // Copia del simulador lo que siga enlazado. Devuelve true si cambió algo.
    function syncFromSim(s) {
      const fields = () => [f.empty.value, f.pax.value, f.cargo.value, f.fuel.value, f.cg.value, f.windDir.value, f.windKt.value, f.oat.value, f.qnh.value].join();
      const before = fields();
      fillFuel(s);
      if (follow.weight) fillWeight(s);
      if (follow.wx) fillWeather(s);
      if (follow.cg) fillCg(s);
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

    let loadSeq = 0;
    async function loadAirport(icao, publish = true) {
      clearTimeout(retryTimer);
      const seq = ++loadSeq;
      const q = icao ? `?icao=${encodeURIComponent(icao)}` : '';
      out('airport').textContent = 'Searching…';
      let res;
      try {
        res = await fetch(`api/airport${q}`, { cache: 'no-store' });
      } catch {
        out('airport').textContent = 'No connection to the simulator.';
        return;
      }
      if (seq !== loadSeq) return;  // mientras tanto se ha pedido otro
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
      const found = await res.json();
      if (seq !== loadSeq) return;
      airport = found;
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

    // Combustible previsto al aterrizar en el aeropuerto elegido.
    function landingFuelKg(s) {
      if (!s?.valid || !Number.isFinite(s.fuelKg)) {
        out('ldg-fuel').textContent = '—';
        out('ldg-src').textContent = '';
        return fromUi('fuel') || 0;
      }
      const o = sb.ofp && sb.ofp.dest === airport?.icao ? sb.ofp : null;
      const r = P.landingFuel({
        fuelKg: s.fuelKg, onGround: s.onGround, elevFt: s.elevFt,
        destElevFt: airport?.elevFt,
        distNm: airport ? P.distanceNm(s.lat, s.lon, airport.lat, airport.lon) : NaN,
        cruise: burn.cruise(), tripKg: fromUi('trip'), taxiKg: o?.taxi, gcNm: o?.gcNm, routeNm: o?.routeNm,
        flownNm: num(s.flownNm), takeoffFuelKg: num(s.takeoffFuelKg),
      });
      out('ldg-fuel').textContent = fmtW(r.kg);
      out('ldg-src').textContent = r.short ? 'NOT ENOUGH FUEL to reach this airport with these figures.' : {
        arrived: 'At this airport: using the fuel on board.',
        plan: 'Estimated from the trip fuel.',
        measured: `Estimated from the measured cruise burn, ${fmt(wOut(burn.cruise()?.kgNm), 1)} ${units.w}/NM.`,
        none: 'No estimate yet: enter TRIP FUEL or load the OFP. LW uses the fuel on board.',
      }[r.source];
      out('ldg-src').classList.toggle('bad', r.short);
      return r.kg;
    }

    // Tabla OFP frente a simulador y avisos.
    function renderOfp() {
      const o = sb.ofp, s = latest;
      const tbl = out('ofp-cmp'), warn = out('ofp-warn');
      const warnings = [];
      if (!o) {
        out('ofp-info').textContent = sb.status || 'Enter your SimBrief user name or pilot ID.';
        tbl.hidden = true;
        warn.replaceChildren();
        return;
      }
      const when = Number.isFinite(o.generated) ? new Date(o.generated).toISOString().slice(5, 16).replace('T', ' ') + 'Z' : '';
      out('ofp-info').textContent = sb.status ||
        `${o.flight} · ${o.orig} → ${o.dest} · ${o.paxCount} pax · ${when}`;
      const simType = (s?.aircraft || '').trim().toUpperCase();
      const have = s?.valid && Number.isFinite(s.weightKg);
      const gw = have ? s.weightKg : NaN;
      const fuel = have ? (s.fuelKg || 0) : NaN, payload = have ? (s.payloadKg || 0) : NaN;
      // El OEW bueno es el de X-Plane; el de SimBrief es el de su estructura y
      // no se puede cambiar, así que esa diferencia no se marca.
      // El combustible del plan solo se compara antes de salir. Sin la posición
      // del origen, en cualquier sitio en tierra.
      const fromOrig = have ? P.distanceNm(s.lat, s.lon, o.origLat, o.origLon) : NaN;
      const atOrig = !!s?.onGround && !(fromOrig > 5);
      const oewGap = have ? Math.abs(gw - fuel - payload - o.oew) : 0;
      const rows = [
        ['OEW', o.oew, gw - fuel - payload, Infinity],
        ['PAYLOAD', o.payload, payload, 100],
        ['ZFW', o.zfw, gw - fuel, oewGap + 100],
        ['BLOCK FUEL / FOB', o.block, fuel, atOrig ? 100 : Infinity],
        ['RAMP WT / GW', o.ramp, gw, atOrig ? oewGap + 150 : Infinity],
      ];
      const tr = (cells, cls = '') => `<tr class="${cls}">${cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`;
      const sign = (d) => (d > 0 ? '+' : d < 0 ? '−' : '') + fmtW(Math.abs(d));
      let html = `<tr><th></th><th>OFP</th><th>SIM</th><th>Δ</th></tr>`;
      const typeOk = !simType || !o.type || simType === o.type;
      html += tr(['TYPE', o.type || '—', simType || '—', typeOk ? '✓' : '✗'], typeOk ? '' : 'bad');
      for (const [name, plan, sim, tol] of rows) {
        const d = sim - plan;
        const ok = !Number.isFinite(d) || Math.abs(d) <= tol;
        html += tr([name, fmtW(plan), fmtW(sim), Number.isFinite(d) ? sign(d) : '—'], ok ? '' : 'warn');
      }
      html += `<tr class="info"><td>EST TOW / LW</td><td colspan="3">${fmtW(o.tow)} / ${fmtW(o.ldw)}</td></tr>`;
      tbl.innerHTML = html;
      tbl.hidden = false;

      if (!typeOk) warnings.push(`AIRCRAFT TYPE MISMATCH: OFP is ${o.type}, the sim has ${simType}.`);
      if (have) {
        if (Math.abs(payload - o.payload) > 100) warnings.push(`Loaded payload differs from the OFP by ${sign(payload - o.payload)} ${units.w}.`);
        if (atOrig && fuel + 100 < o.block) warnings.push(`FOB is ${fmtW(o.block - fuel)} ${units.w} below the planned block fuel.`);
      }
      warn.replaceChildren(...warnings.map((w) => { const li = document.createElement('li'); li.textContent = w; return li; }));
    }

    function applyOfp(o) {
      const icao = isTo ? o.orig : o.dest;
      const rwy = isTo ? o.origRwy : o.destRwy;
      // SimBrief sí sabe cuánto es carga: CARGO del OFP y PAX el resto de lo
      // cargado en X-Plane (o el del OFP si los pesos van a mano).
      f.cargo.value = toUi('cargo', o.cargo);
      if (isTo) f.block.value = toUi('block', o.block);
      else f.trip.value = toUi('trip', o.trip);
      if (follow.weight && latest?.valid) fillWeight(latest);
      else f.pax.value = toUi('pax', o.pax);
      if (icao) {
        f.icao.value = icao;
        f.rwy.replaceChildren();  // sin lista, collect conserva la pista del OFP
        store.set(saveKey, { ...collect(), rwy });
        loadAirport(icao, false);
      }
      save(true);  // ya, sin esperar al aeropuerto: X-Plane puede estar cargándolos
    }

    // --- Cargar el avión ---
    // Manda a X-Plane PAX + CARGO y el combustible, y luego enseña lo que ha
    // quedado cargado de verdad: el avión puede tener su propia lógica.
    let loading = false;
    function showLoad(text, cls = '') {
      out('load-info').textContent = text;
      out('load-info').className = `hint ${cls}`;
    }
    function loadButtons() {
      const s = latest;
      root.querySelector('[data-action="load"]').disabled =
        loading || !s?.valid || !s.onGround || s.gsKt > 1 || f.block.value === '';
      root.querySelector('[data-action="ofp-weights"]').disabled = loading || !sb.ofp;
    }
    async function loadAircraft() {
      const payload = Math.round((fromUi('pax') || 0) + (fromUi('cargo') || 0));
      const cargo = fromUi('cargo') || 0;
      const fuel = Math.round(fromUi('block'));
      const w = (kg) => `${fmtW(kg)} ${units.w}`;
      loading = true;
      loadButtons();
      showLoad('Loading…');
      try {
        const res = await fetch(`api/load?payloadKg=${payload}&fuelKg=${fuel}`, { method: 'POST', headers: { 'X-EFB': '1' } });
        const r = await res.json();
        if (r.error) {
          showLoad({
            not_stopped: 'The aircraft must be stopped on the ground.',
            over_mtow: `Not loaded: over the MTOW of ${w(r.limitKg)}.`,
            over_payload: `Not loaded: the maximum payload is ${w(r.limitKg)}.`,
            over_fuel: `Not loaded: the tanks hold ${w(r.limitKg)}.`,
            unsupported: 'This aircraft does not accept weights from the EFB.',
            busy: 'The other tablet is loading the aircraft.',
            timeout: 'X-Plane did not answer. Close its menus and try again.',
          }[r.error] || 'Not loaded: check the figures.', 'bad');
          return;
        }
        const ok = Math.abs(r.payloadKg - payload) <= 20 && Math.abs(r.fuelKg - fuel) <= 20;
        if (ok) showLoad(`Loaded: payload ${w(r.payloadKg)}, fuel ${w(r.fuelKg)}.`, 'good');
        else showLoad(`The aircraft changed the load: it has payload ${w(r.payloadKg)} and fuel ${w(r.fuelKg)}. Use its own loading page.`, 'bad');
        // A partir de aquí manda otra vez lo que hay en el avión.
        for (const p of panels) p.onLoaded(cargo);
      } catch {
        showLoad('No connection to the simulator.', 'bad');
      } finally {
        loading = false;
        loadButtons();
      }
    }

    function compute() {
      result = null;
      renderOfp();
      loadButtons();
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
        weightKg: zfw + (isTo ? fromUi('fuel') || 0 : landingFuelKg(s)), oatC: num(f.oat.value), qnhHpa: fromUi('qnh'),
        cgMac: isTo ? num(f.cg.value) : NaN,
        windDirTrue: num(f.windDir.value) || 0, windKt: num(f.windKt.value) || 0,
        elevFt: airport?.elevFt ?? 0, wet: f.wet.value === '1',
        flapIndex: Number(f.flaps.value || 1), brakeIndex: Number(f.brake.value || 1),
        thrustMode: f.thrust.value, rwy,
      };
      // Pesos a mano que ya no son los del avión: que se vea.
      const zfwDiff = zfw - (s?.valid ? s.weightKg - (s.fuelKg || 0) : NaN);
      const warnZfw = !follow.weight && Math.abs(zfwDiff) > 50;
      out('zfw-diff').hidden = !warnZfw;
      if (warnZfw) out('zfw-diff').textContent = `ZFW entered manually: ${zfwDiff > 0 ? '+' : ''}${fmtW(zfwDiff)} ${units.w} vs the aircraft. Press Get sim weights to match it.`;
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
      result = {
        r, fam: m.fam, icao: airport.icao, rwy: rwy.name, zfwKg: zfw, fuelKg: inp.weightKg - zfw, weightKg: inp.weightKg,
        qnhHpa: inp.qnhHpa, oatC: inp.oatC, windDir: inp.windDirTrue, windKt: inp.windKt, cg: inp.cgMac,
      };
      const speeds = isTo
        ? [['V1', r.v1], ['VR', r.vr], ['V2', r.v2], ['VFS', r.vfs]].filter(([, v]) => v !== null)
        : [['VREF', r.vref], ['VAPP', r.vapp], ['VAC', r.vac], ['VFS', r.vfs]].filter(([, v]) => v !== null);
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
        ...(r.gaFlaps ? [['G/A FLAPS', r.gaFlaps]] : []),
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

    try { f.sbuser.value = localStorage.getItem(SB_USER) || ''; } catch {}
    root.querySelector('[data-action="ofp"]').addEventListener('click', () => loadOfp(f.sbuser.value, true));
    form.addEventListener('input', (e) => {
      if (e.target.name === 'icao' || e.target.name === 'sbuser') return;
      if (['empty', 'pax', 'cargo'].includes(e.target.name)) follow.weight = false;
      if (['windDir', 'windKt', 'oat', 'qnh'].includes(e.target.name)) follow.wx = false;
      if (e.target.name === 'cg') follow.cg = false;
      showFollow();
      save(true);
      compute();
    });
    form.addEventListener('change', (e) => {
      // Dejar el CG vacío vuelve a enlazarlo con el simulador.
      if (e.target.name === 'cg' && f.cg.value === '') {
        follow.cg = true;
        if (latest?.valid) fillCg(latest);
        save(true);
        compute();
      }
      if (e.target.name === 'icao' && f.icao.value.trim().length >= 3) loadAirport(f.icao.value.trim());
    });
    root.querySelector('[data-action="load"]').addEventListener('click', loadAircraft);
    root.querySelector('[data-action="ofp-weights"]').addEventListener('click', () => {
      const o = sb.ofp;
      f.pax.value = toUi('pax', o.pax);
      f.cargo.value = toUi('cargo', o.cargo);
      f.block.value = toUi('block', o.block);
      follow.weight = false;  // aún no está cargado
      showFollow();
      showLoad('OFP weights ready. Press LOAD AIRCRAFT to send them to X-Plane.');
      save(true);
      compute();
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
      follow.cg = true;
      showFollow();
      if (latest?.valid) { fillWeight(latest); fillCg(latest); }
      save(true);
      compute();
    });

    let lastCompute = 0;
    let result = null;  // último cálculo, para la página FMS
    return {
      kind,
      // Cambio de unidades: se guarda en kg/hPa con las viejas y se vuelve a
      // escribir con las nuevas.
      snapshot: () => collect(),
      result: () => result,
      setSbUser(u) { if (f.sbuser.value !== u) f.sbuser.value = u; },
      onLoaded(cargo) {
        follow.weight = true;
        f.cargo.value = toUi('cargo', cargo);
        if (latest?.valid) fillWeight(latest);
        showFollow();
        save(true);
        compute();
      },
      onOfp(o, apply) {
        if (o && apply) applyOfp(o);
        renderOfp();
      },
      restore(v) {
        setQnhLimits();
        for (const k of [...WEIGHTS, 'qnh']) f[k].value = toUi(k, v[k]);
        compute();
      },
      onRemote(msg) { if (msg.from !== clientId) applyRemote(msg.data); },
      // Al conectar: si el plugin no tenía datos de esta pantalla (recién
      // arrancado), le damos los nuestros para que los reparta, si los ha
      // tocado un piloto.
      onConnected() {
        gotRemote = false;
        setTimeout(() => { if (!gotRemote && editedAt) publishNow(); }, 1000);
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

  // --- FMS ---------------------------------------------------------------------
  // Lo que el piloto teclea en el FMS, en orden. Al tocar una línea se marca
  // como tecleada; si el valor cambia después, sale en ámbar.
  let marks = {};
  let fmsHtml = '';
  function renderFms() {
    if (!window.EFBFms || $('view-fms').hidden) return;
    const of = (kind) => panels.find((p) => p.kind === kind)?.result() || null;
    const to = of('takeoff'), ldg = of('landing');
    const fam = latest?.aircraft ? P.family(latest.aircraft) : 'generic';
    const list = EFBFms.sections({ fam, ofp: sb.ofp, to, ldg, unit: units.w, qnh: fmtP });
    const page = (s) => `<section class="fms-page"><h2>${esc(s.title)}</h2>${s.missing ? `<p class="hint">${esc(s.missing)}</p>` : ''}${
      s.rows.map((r) => {
        const state = EFBFms.markState(marks[r.key], r);
        return `<button type="button" class="fms-row ${state} ${r.wide ? 'wide' : ''}" data-key="${esc(r.key)}" aria-pressed="${state === 'done'}">` +
          `<span class="k">${esc(r.label)}</span><span class="v">${esc(r.value)}<small>${esc(r.unit)}</small></span>` +
          `<span class="m">${state === 'done' ? '✓' : state === 'changed' ? 'CHANGED' : ''}</span></button>`;
      }).join('')}</section>`;
    // Columnas: ruta y pesos, despegue, aproximación.
    const col = (...ids) => `<div class="fms-col">${list.filter((s) => ids.includes(s.id)).map(page).join('')}</div>`;
    const html = col('route', 'perf') + col('to') + col('ldg');
    if (html === fmsHtml) return;
    fmsHtml = html;
    $('fms').innerHTML = html;
    for (const s of list) for (const r of s.rows) {
      $('fms').querySelector(`[data-key="${CSS.escape(r.key)}"]`).onclick = () => {
        if (EFBFms.markState(marks[r.key], r) === 'done') delete marks[r.key];
        else marks[r.key] = { value: r.value, num: r.num, unit: r.unit };
        renderFms();
      };
    }
  }
  $('fms-clear').addEventListener('click', () => { marks = {}; renderFms(); });
  setInterval(renderFms, 1000);

  // Identifica esta tablet para no aplicarnos nuestros propios mensajes.
  const clientId = Math.random().toString(36).slice(2, 10);
  function wsSend(obj) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }

  // --- SimBrief ----------------------------------------------------------------
  // La tablet descarga el último OFP directamente de SimBrief (permite CORS).
  // Solo hace falta el usuario o el ID de SimBrief; se guarda en la tablet.
  const SB_USER = 'efb.simbrief.user';
  const SB_APPLIED = 'efb.simbrief.applied';
  // Último OFP aplicado. Va con los datos compartidos: si no, la segunda tablet
  // lo aplicaría otra vez encima de lo que el piloto ya ha cambiado.
  const appliedOfp = {
    get() { try { return localStorage.getItem(SB_APPLIED) || ''; } catch { return ''; } },
    set(id) { try { localStorage.setItem(SB_APPLIED, id); } catch {} },
  };
  const sb = { ofp: null, status: '' };
  const str = (v) => (typeof v === 'string' ? v : '');
  const esc = (v) => String(v).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

  function parseOfp(d) {
    if (str(d?.fetch?.status) !== 'Success') throw new Error(str(d?.fetch?.status).replace(/^Error:\s*/, '') || 'No OFP found');
    const k = str(d.params?.units).toLowerCase().startsWith('lb') ? 0.45359237 : 1;
    const w = d.weights || {}, fu = d.fuel || {};
    const kg = (v) => Number(v) * k;
    const payload = kg(w.payload), cargo = kg(w.cargo);
    return {
      id: str(d.params?.request_id),
      generated: Number(d.params?.time_generated) * 1000,
      flight: `${str(d.general?.icao_airline)}${str(d.general?.flight_number)}`,
      type: str(d.aircraft?.icaocode || d.aircraft?.icao_code).toUpperCase(),
      name: str(d.aircraft?.name), reg: str(d.aircraft?.reg),
      orig: str(d.origin?.icao_code), origRwy: str(d.origin?.plan_rwy),
      dest: str(d.destination?.icao_code), destRwy: str(d.destination?.plan_rwy),
      oew: kg(w.oew), paxCount: Number(w.pax_count), payload, cargo, pax: payload - cargo,
      zfw: kg(w.est_zfw), tow: kg(w.est_tow), ldw: kg(w.est_ldw), ramp: kg(w.est_ramp),
      block: kg(fu.plan_ramp), toFuel: kg(fu.plan_takeoff), ldgFuel: kg(fu.plan_landing),
      route: str(d.general?.route), crzFt: Number(d.general?.initial_altitude), ci: str(d.general?.costindex),
      altn: str((Array.isArray(d.alternate) ? d.alternate[0] : d.alternate)?.icao_code),
      trip: kg(fu.enroute_burn), taxi: kg(fu.taxi),
      origLat: Number(d.origin?.pos_lat), origLon: Number(d.origin?.pos_long),
      gcNm: Number(d.general?.gc_distance), routeNm: Number(d.general?.route_distance),
    };
  }

  // apply: rellena aeropuertos, pistas y el reparto PAX/CARGO. Al arrancar
  // solo se aplica un OFP nuevo, para no pisar lo que el piloto cambió.
  async function loadOfp(user, apply) {
    user = (user || '').trim();
    try { localStorage.setItem(SB_USER, user); } catch {}
    for (const p of panels) p.setSbUser(user);
    if (!user) { sb.ofp = null; sb.status = ''; panels.forEach((p) => p.onOfp(null, false)); return; }
    sb.status = 'Loading OFP…';
    panels.forEach((p) => p.onOfp(sb.ofp, false));
    const q = /^\d+$/.test(user) ? `userid=${user}` : `username=${encodeURIComponent(user)}`;
    try {
      const res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${q}&json=1`, { cache: 'no-store' });
      const o = parseOfp(await res.json());
      if (apply === undefined) apply = o.id !== appliedOfp.get();
      sb.ofp = o;
      sb.status = '';
      if (apply) appliedOfp.set(o.id);
      panels.forEach((p) => p.onOfp(o, apply));
    } catch (err) {
      sb.status = `SimBrief: ${err.message === 'Failed to fetch' ? 'no internet connection on this tablet' : err.message}.`;
      panels.forEach((p) => p.onOfp(sb.ofp, false));
    }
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
  try { const u = localStorage.getItem(SB_USER); if (u) loadOfp(u); } catch {}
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
