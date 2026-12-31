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
  const narrow = window.matchMedia('(max-width: 1000px)');  // tablet en vertical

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
    const snaps = inputPages().map((p) => p.snapshot());
    Object.assign(units, change);
    try { localStorage.setItem('efb.units', JSON.stringify(units)); } catch {}
    showUnits();
    inputPages().forEach((p, i) => p.restore(snaps[i]));
    if (latest) render(latest);
    renderFms();
  }
  $('unit-w').addEventListener('click', () => changeUnits({ w: units.w === 'kg' ? 'lb' : 'kg' }));
  $('unit-p').addEventListener('click', () => changeUnits({ p: units.p === 'hpa' ? 'inhg' : 'hpa' }));

  let pageVersion = '';
  function render(s) {
    latest = s;
    if (s.valid && burn) burn.add(s);
    if (!s.valid) {
      setStatus('connecting', 'Waiting for simulator…');
      return;
    }
    $('aircraft').textContent = s.aircraft || '—';
    // Plugin nuevo con la página de antes aún abierta: hay que traer la suya.
    if (s.version) {
      if (pageVersion && pageVersion !== s.version) { location.reload(); return; }
      pageVersion = s.version;
      $('version').textContent = s.version;
    }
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
    flights.onState(s);
    fmsRoute.onState(s);
    for (const p of inputPages()) {
      try { p.onState(s); } catch (err) { console.error(err); }
    }
  }

  // --- Pestañas --------------------------------------------------------------

  let zoom = 1;  // ampliación con dos dedos
  const tabs = document.querySelectorAll('.tabs [data-view]');
  function showView(name) {
    for (const t of tabs) t.setAttribute('aria-selected', String(t.dataset.view === name));
    document.body.dataset.view = name;
    resetZoom();
    for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== `view-${name}`;
    try { localStorage.setItem('efb.view', name); } catch {}
    renderFms();
    fitView();
  }
  for (const t of tabs) {
    t.addEventListener('click', () => {
      showView(t.dataset.view);
      if (t.dataset.view === 'dispatch') mlwLists.load();
    });
  }

  // Agranda la letra de la pestaña abierta (--k en style.css) hasta llenar la
  // pantalla sin desplazarse ni cortar nada. En un móvil no: ahí se desplaza.
  const MAX_K = { live: 2.4 };
  const phone = window.matchMedia('(max-width: 600px)');
  let fitted = null;  // { view, height, cut, w, h } de la última vez
  const openView = () => document.querySelector('.view:not([hidden])');
  const contentHeight = (view) => Math.max(0, ...[...view.children].map((el) => el.getBoundingClientRect().bottom + scrollY));
  const isCut = (view) => [...view.querySelectorAll('label, button, output, fieldset, .tile, .tile p, .speed, .speed b, .facts, .state, .fms-row, .results')]
    .some((el) => el.scrollWidth > el.clientWidth + 1) ||
    [...view.querySelectorAll('.cmp')].some((t) => t.offsetWidth > t.parentElement.clientWidth - 20);
  function fitView() {
    const view = openView();
    if (!view || zoom > 1) return;
    const set = (k) => view.style.setProperty('--k', k.toFixed(3));
    const doc = document.documentElement;
    const fits = () => doc.scrollHeight <= innerHeight && doc.scrollWidth <= innerWidth && !isCut(view);
    // Mitades sucesivas: 7 pasos dejan menos de un 1 % sin aprovechar.
    const largest = (tall) => {
      view.classList.toggle('tall', tall);
      let lo = 1, hi = MAX_K[document.body.dataset.view] || 1.8;
      for (let i = 0; i < 7; i++) {
        const k = (lo + hi) / 2;
        set(k);
        if (fits()) lo = k; else hi = k;
      }
      return lo;
    };
    const tall = phone.matches ? 1 : largest(true), wide = phone.matches ? 1 : largest(false);
    view.classList.toggle('tall', tall > wide);
    set(Math.max(tall, wide));
    fitted = { view, height: contentHeight(view), cut: isCut(view), w: innerWidth, h: innerHeight };
  }
  // Solo se repite si cambia lo que ocupa (un aviso más) o la pantalla, y nunca
  // mientras se escribe: el teclado de la tablet encoge la pantalla.
  let lastKey = -Infinity;
  for (const ev of ['input', 'focusin']) document.addEventListener(ev, () => { lastKey = performance.now(); });
  setInterval(() => {
    const view = openView();
    if (!view || !fitted) return;
    const turned = innerWidth !== fitted.w;
    const typing = document.activeElement?.tagName === 'INPUT' &&
      (innerHeight < fitted.h - 120 || performance.now() - lastKey < 2000);
    if (typing && !turned) return;
    const resized = turned || innerHeight !== fitted.h;
    if (resized) resetZoom();
    if (zoom > 1) return;
    if (resized || Math.abs(contentHeight(view) - fitted.height) > 6 || (!fitted.cut && isCut(view))) fitView();
  }, 400);

  // --- Ampliar con dos dedos ---------------------------------------------------
  // Lo hacemos aquí y no el navegador para que vaya igual a pantalla completa y
  // las pestañas sigan a mano. Con un dedo se mueve la página ampliada.

  const stage = $('stage'), zoomReset = $('zoom-reset');
  const MAX_ZOOM = 4;
  // { dist, zoom, x, y, moving }: x, y es el punto de la página entre los dedos.
  let pinch = null;
  const zoomed = () => document.body.classList.contains('zoomed');
  function setZoom(z) {
    const view = openView();
    if (!zoomed()) {
      stage.style.height = `${innerHeight - stage.getBoundingClientRect().top - scrollY}px`;
      document.body.classList.add('zoomed');
      scrollTo(0, 0);
    }
    zoom = z;
    view.style.transform = `scale(${z})`;
    zoomReset.hidden = false;
    zoomReset.textContent = `${Math.round(z * 100)} % ✕`;
  }
  function resetZoom() {
    if (!zoomed()) return;
    const top = stage.scrollTop / zoom;
    zoom = 1;
    pinch = null;
    for (const v of document.querySelectorAll('.view')) v.style.transform = '';
    document.body.classList.remove('zoomed');
    stage.style.height = '';
    zoomReset.hidden = true;
    scrollTo(0, top);  // en un móvil, la página sigue por donde estaba
  }
  zoomReset.addEventListener('click', resetZoom);
  const fingers = ([a, b]) => ({
    dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2,
  });
  function onPinch(e) {
    if (!pinch || e.touches.length !== 2) return;
    if (e.cancelable) e.preventDefault();
    const f = fingers(e.touches);
    // Dos dedos apoyados sin separarlos no amplían.
    if (!pinch.moving && Math.abs(f.dist / pinch.dist - 1) < 0.05) return;
    pinch.moving = true;
    const z = Math.min(MAX_ZOOM, Math.max(1, pinch.zoom * f.dist / pinch.dist));
    if (z === 1 && !zoomed()) return;
    setZoom(z);
    // El punto que se agarró sigue entre los dedos.
    const r = openView().getBoundingClientRect();
    stage.scrollLeft += r.left + pinch.x * z - f.x;
    stage.scrollTop += r.top + pinch.y * z - f.y;
  }
  function endPinch() {
    pinch = null;
    if (zoom < 1.08) resetZoom();
  }
  // Los eventos de un dedo van siempre a lo que tocó al apoyarse. Los resultados se
  // vuelven a dibujar cada segundo, y lo que ya no está en la página no avisa al
  // documento: por eso se escucha también en cada elemento tocado.
  const PINCH = [['touchmove', onPinch], ['touchend', endPinch], ['touchcancel', endPinch]];
  for (const [ev, fn] of PINCH) document.addEventListener(ev, fn, { passive: false });
  document.addEventListener('touchstart', (e) => {
    pinch = null;
    if (e.touches.length !== 2) return;
    const f = fingers(e.touches);
    const r = openView().getBoundingClientRect();
    pinch = { dist: f.dist, zoom, x: (f.x - r.left) / zoom, y: (f.y - r.top) / zoom, moving: false };
    for (const t of e.touches) for (const [ev, fn] of PINCH) t.target.addEventListener(ev, fn, { passive: false });
  }, { passive: true });

  // --- Despegue y aterrizaje -------------------------------------------------

  const P = window.EFBPerf;
  const burn = P?.burnMeter();
  const store = {
    get(key) { try { return JSON.parse(localStorage.getItem(key)) || {}; } catch { return {}; } },
    set(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch {} },
  };
  const num = (v) => (v === '' || v === null || v === undefined ? NaN : Number(v));
  const meters = (v) => (Number.isFinite(v) ? `${fmt(Math.round(v / 10) * 10)} m` : '—');

  // Lo que escribe el piloto en una pantalla. Se guarda en la tablet y, si lo ha
  // cambiado él, se manda al plugin para que la otra tablet se ponga igual.
  // Entre dos tablets se quedan los datos tocados más tarde, así que una sin
  // tocar no borra los de la otra.
  //   collect() da los datos de la pantalla; apply(data) pone los de la otra.
  const saveKey = (kind) => `efb.perf.${kind}`;
  // Hasta la b32 no se guardaba la hora: 1 si hay algo que solo puede haber
  // puesto el piloto, 0 si solo lo ha rellenado la página.
  const editTime = (d) => d.editedAt ?? Number(!!(d.trip || d.block ||
    [d.followWeight, d.followWx, d.followCg].includes(false)));
  function sharedInputs(kind, { collect, apply }) {
    let editedAt = editTime(store.get(saveKey(kind)));
    let timer = null, gotRemote = false;
    const all = () => ({ ...collect(), editedAt });
    function publish() {
      clearTimeout(timer);
      wsSend({ type: 'inputs', kind, from: clientId, data: all() });
    }
    return {
      save(byPilot = false) {
        // Siempre después de lo último visto, aunque el reloj de la tablet atrase.
        if (byPilot) editedAt = Math.max(Date.now(), editedAt + 1);
        store.set(saveKey(kind), all());
        if (byPilot) {
          clearTimeout(timer);
          timer = setTimeout(publish, 250);
        }
      },
      onRemote({ from, data }) {
        if (from === clientId) return;
        gotRemote = true;
        if (!data || typeof data !== 'object') return;
        // Lo de esta tablet es más reciente: se manda en vez de perderlo.
        if (editTime(data) < editedAt) { publish(); return; }
        editedAt = editTime(data);
        apply(data);
      },
      // Al conectar: si el plugin no tenía datos de esta pantalla (recién
      // arrancado), le damos los nuestros para que los reparta, si los ha
      // tocado un piloto.
      onConnected() {
        gotRemote = false;
        setTimeout(() => { if (!gotRemote && editedAt) publish(); }, 1000);
      },
    };
  }

  function PerfPanel(kind) {
    const isTo = kind === 'takeoff';
    const root = $(`view-${kind}`);
    root.append($('perf-template').content.cloneNode(true));
    const form = root.querySelector('form');
    const f = form.elements;
    const out = (name) => root.querySelector(`[data-out="${name}"]`);
    for (const el of root.querySelectorAll('[data-only]')) el.hidden = el.dataset.only !== kind;

    let airport = null;
    let filled = false;
    let lastIcaoAcf = null;
    let retryTimer = null;

    // El QNH se guarda en hPa y se enseña en la unidad elegida.
    function toUi(k, v) {
      const n = num(v);
      if (k === 'qnh') return Number.isFinite(n) ? (units.p === 'inhg' ? String(Math.round(pOut(n) * 100)) : String(Math.round(n))) : '';
      return v === undefined || v === null ? '' : String(v);
    }
    function readQnh() {
      const n = num(f.qnh.value);
      // En inHg se escribe sin punto (2992), pero 29.92 también vale.
      return Number.isFinite(n) ? pIn(units.p === 'inhg' && n >= 100 ? n / 100 : n) : NaN;
    }
    function setQnhLimits() {
      const inHg = units.p === 'inhg';
      f.qnh.min = inHg ? '2650' : '900';
      f.qnh.max = inHg ? '3250' : '1100';
      f.qnh.placeholder = inHg ? '2992' : '1013';
    }
    setQnhLimits();

    // Restaurar lo que el usuario escribió la última vez.
    const saved = store.get(saveKey(kind));
    for (const k of ['icao', 'wet', 'windDir', 'windKt', 'oat', 'qnh']) {
      if (saved[k] !== undefined && f[k]) f[k].value = toUi(k, saved[k]);
    }
    // El clima sigue al simulador hasta que el piloto lo cambia a mano.
    const follow = { wx: saved.followWx ?? true };
    // LANDING: con qué peso se calcula, si el piloto lo ha elegido: 'act' o 'est'.
    // Solo vale para ese vuelo; si no, lo decide la fase (landingWeights).
    let lwPick = saved.lwPick ?? null;
    let lw = null;

    const FIELDS = ['icao', 'rwy', 'wet', 'windDir', 'windKt', 'oat', 'qnh', 'flaps', 'thrust', 'brake'];

    function collect() {
      const v = {};
      const prev = store.get(saveKey(kind));
      for (const k of FIELDS) {
        if (!f[k]) continue;
        // Un desplegable aún sin opciones (avión o aeropuerto sin cargar)
        // conserva lo guardado en vez de perderlo.
        const empty = f[k].tagName === 'SELECT' && !f[k].options.length;
        if (empty) v[k] = prev[k] ?? '';
        else if (k === 'qnh') v[k] = Number.isFinite(readQnh()) ? String(Math.round(readQnh() * 10) / 10) : '';
        else v[k] = f[k].value;
      }
      v.followWx = follow.wx;
      if (!isTo) v.lwPick = lwPick;
      return v;
    }

    // Datos que llegan de la otra tablet.
    const shared = sharedInputs(kind, { collect, apply(data) {
      const icaoChanged = (data.icao || '') !== (airport?.icao || f.icao.value);
      for (const k of FIELDS) {
        if (data[k] === undefined || !f[k]) continue;
        if (k === 'rwy' && icaoChanged) continue;  // se elige al cargar el aeropuerto
        f[k].value = toUi(k, data[k]);
      }
      if (typeof data.followWx === 'boolean') follow.wx = data.followWx;
      if (data.lwPick !== undefined) lwPick = data.lwPick;
      showFollow();
      store.set(saveKey(kind), { ...collect(), ...data });
      if (icaoChanged && data.icao) {
        f.rwy.replaceChildren();  // sin lista, collect conserva la pista recibida
        loadAirport(data.icao, false);
      }
      compute();
    } });
    const save = shared.save;

    function fillWeather(s) {
      if (Number.isFinite(s.windDirTrue)) f.windDir.value = Math.round(s.windDirTrue) % 360;
      if (Number.isFinite(s.windKt)) f.windKt.value = Math.round(s.windKt);
      if (Number.isFinite(s.oatC)) f.oat.value = Math.round(s.oatC);
      if (Number.isFinite(s.qnhHpa)) f.qnh.value = toUi('qnh', s.qnhHpa);
    }

    function showFollow() {
      out('wx-src').textContent = follow.wx ? 'Following sim weather.' : 'Weather entered manually.';
    }
    showFollow();

    // Copia del simulador lo que siga enlazado. Devuelve true si cambió algo.
    function syncFromSim(s) {
      const fields = () => [f.windDir.value, f.windKt.value, f.oat.value, f.qnh.value].join();
      const before = fields();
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
      const sv = store.get(saveKey(kind));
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
      out('airport').textContent = `${airport.name} · ${fmt(airport.elevFt)}\u00a0ft${dist}`;
      const prev = store.get(saveKey(kind)).rwy;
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

    // ACTUAL LW es lo que pesa ahora: con lo que se aterrizaría en este momento.
    // ESTIMATED LW es lo previsto al llegar al aeropuerto elegido. En tierra se
    // calcula con el previsto; desde el despegue, con el de ahora, si el piloto no
    // elige otra cosa.
    function landingWeights(s, zfw) {
      const { r, flown, fmsNm } = landingFuel(s);
      const estFuelKg = r.source === 'none' ? NaN : r.kg;
      const key = s.onGround ? `gnd/${airport?.icao}` : `air/${Math.round(s.takeoffFuelKg)}`;
      const picked = lwPick?.key === key ? lwPick.mode : '';
      const mode = !Number.isFinite(estFuelKg) ? 'act' : picked || (s.onGround ? 'est' : 'act');
      const mlwKg = dispatch.mlw(s);
      const now = P.landNow({ zfwKg: zfw, fuelKg: s.fuelKg || 0, mlwKg, kgPerHour: burn.kgPerHour() });
      return { key, mode, estFuelKg, estKg: zfw + estFuelKg, short: r.short, arrived: r.source === 'arrived', flown, fmsNm, mlwKg, now, icao: airport?.icao, onGround: s.onGround };
    }

    function showLandingWeights(zfw) {
      const s = latest;
      out('lw-act').textContent = fmtW(s?.valid ? zfw + (s.fuelKg || 0) : NaN);
      out('lw-est').textContent = fmtW(lw?.estKg);
      for (const k of ['act', 'est']) {
        const b = root.querySelector(`[data-lw="${k}"]`);
        b.setAttribute('aria-pressed', String(lw?.mode === k));
        b.disabled = k === 'est' && !Number.isFinite(lw?.estKg);
        out(`lw-${k}`).classList.toggle('off', !!lw && lw.mode !== k);
      }
      const el = out('lw-mlw');
      const [text, cls] = !lw ? ['', ''] : mlwText(lw);
      el.textContent = text;
      el.className = `hint ${cls}`;
    }

    // Lo que sobra o falta para el peso máximo al aterrizaje.
    function mlwText({ now, mlwKg, estKg, onGround }) {
      const kg = (v) => `${fmtW(v)} ${units.w}`;
      if (!now) return ['No MLW for this aircraft: enter it on DISPATCH.', 'warn'];
      const estOver = estKg - mlwKg;
      if (onGround) {
        if (!Number.isFinite(estOver)) return [`MLW ${kg(mlwKg)}.`, ''];
        return estOver > 0 ? [`ESTIMATED LW is ${kg(estOver)} OVER the MLW (${kg(mlwKg)}).`, 'bad'] : [`ESTIMATED LW is ${kg(-estOver)} below the MLW (${kg(mlwKg)}).`, 'good'];
      }
      if (now.overKg <= 0) return [`LANDING NOW: OK, ${kg(-now.overKg)} below the MLW (${kg(mlwKg)}).`, 'good'];
      if (now.maxFuelKg < 0) return [`LANDING NOW: ${kg(now.overKg)} OVER the MLW, even with no fuel.`, 'bad'];
      const time = Number.isFinite(now.minutes) ? `, about ${fmt(Math.max(1, now.minutes))} min of level flight` : '';
      return [`LANDING NOW: ${kg(now.overKg)} OVER the MLW (${kg(mlwKg)}). Burn or dump down to FOB ${kg(now.maxFuelKg)}${time}.${
        estOver > 0 ? ` ESTIMATED LW is also ${kg(estOver)} over.` : ''}`, 'bad'];
    }

    // Combustible previsto al aterrizar en el aeropuerto elegido.
    function landingFuel(s) {
      const o = sb.ofp && sb.ofp.dest === airport?.icao ? sb.ofp : null;
      const v = dispatch.values();
      const fmsNm = airport ? P.fmsLeftNm(fmsRoute.data, s.lat, s.lon, airport) : null;
      const q = {
        fuelKg: s.fuelKg, onGround: s.onGround, elevFt: s.elevFt,
        destElevFt: airport?.elevFt,
        distNm: airport ? P.distanceNm(s.lat, s.lon, airport.lat, airport.lon) : NaN,
        cruise: burn.cruise(), learned: flights.profile, tripKg: v.tripByPilot || o ? v.trip : NaN, tripByPilot: v.tripByPilot,
        taxiKg: taxiNow(s)?.kg, gcNm: o?.gcNm, routeNm: o?.routeNm, fmsNm,
        flownNm: num(s.flownNm), takeoffFuelKg: num(s.takeoffFuelKg),
      };
      const r = P.landingFuel(q);
      // Antes de salir, lo que quedaría si se gasta como en los vuelos grabados.
      const flown = s.onGround && r.source === 'plan' && !v.tripByPilot && q.learned ? P.landingFuel({ ...q, tripKg: NaN }) : null;
      const left = `Est. landing fuel ${fmtW(r.kg)} ${units.w}, `;
      const acf = s.aircraft || 'aircraft';
      out('ldg-src').textContent = r.short ? 'NOT ENOUGH FUEL to reach this airport with these figures.' : {
        arrived: 'At this airport: using the fuel on board.',
        plan: `${left}from the ${v.tripByPilot ? 'MANUAL' : 'SIMBRIEF'} trip fuel.`,
        flown: `${left}from your recorded ${acf} flights.`,
        measured: `${left}from the measured cruise burn, ${fmt(wOut(burn.cruise()?.kgNm), 1)} ${units.w}/NM${
          flights.profile ? `, and your recorded ${acf} arrivals` : ''}.`,
        none: 'No estimate yet: load the OFP or enter TRIP FUEL on DISPATCH.',
      }[r.source];
      if (fmsNm && ['flown', 'measured'].includes(r.source)) out('ldg-src').textContent += ` ${fmt(fmsNm)} NM to go on the FMS route.`;
      out('ldg-src').classList.toggle('bad', r.short);
      return { r, flown: flown?.source === 'flown' ? flown : null, fmsNm };
    }

    function applyOfp(o) {
      const icao = isTo ? o.orig : o.dest;
      if (!icao) return;
      f.icao.value = icao;
      f.rwy.replaceChildren();  // sin lista, collect conserva la pista del OFP
      store.set(saveKey(kind), { ...collect(), rwy: isTo ? o.origRwy : o.destRwy });
      loadAirport(icao, false);
      save(true);  // ya, sin esperar al aeropuerto: X-Plane puede estar cargándolos
    }

    function compute() {
      result = null;
      const s = latest;
      const speedsEl = out('speeds'), factsEl = out('facts'), warnEl = out('warnings'), bar = out('bar');
      const rwy = airport?.runways.find((r) => r.name === f.rwy.value);
      const missing = [];
      if (!s?.valid) missing.push('sim data');
      if (!rwy) missing.push('airport and runway');
      // Los pesos y el CG son siempre los del avión: lo que se carga se decide en DISPATCH.
      const zfw = s?.valid ? s.weightKg - (s.fuelKg || 0) : NaN;
      const fob = s?.valid ? s.fuelKg || 0 : NaN;
      lw = isTo || !s?.valid ? null : landingWeights(s, zfw);
      const fuel = lw?.mode === 'est' ? lw.estFuelKg : fob;
      const inp = {
        weightKg: zfw + fuel, oatC: num(f.oat.value), qnhHpa: readQnh(),
        cgMac: isTo && s?.valid ? s.cgMac ?? NaN : NaN,
        windDirTrue: num(f.windDir.value) || 0, windKt: num(f.windKt.value) || 0,
        elevFt: airport?.elevFt ?? 0, wet: f.wet.value === '1',
        flapIndex: Number(f.flaps.value || 1), brakeIndex: Number(f.brake.value || 1),
        thrustMode: f.thrust.value, rwy,
      };
      out('zfw').textContent = fmtW(zfw);
      out('fuel').textContent = fmtW(fob);
      out('tow').textContent = fmtW(inp.weightKg);
      if (!isTo) showLandingWeights(zfw);
      out('cg').textContent = Number.isFinite(inp.cgMac) ? inp.cgMac.toFixed(1) : '—';
      if (s?.valid && !(inp.weightKg > 0)) missing.push('aircraft weight');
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
        lwMode: lw?.mode,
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
      facts.push(['WIND', `${wind.replace(' kt', '')} / XW ${fmt(Math.abs(r.crossKt))} kt`]);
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
      if (['windDir', 'windKt', 'oat', 'qnh'].includes(e.target.name)) follow.wx = false;
      showFollow();
      save(true);
      compute();
    });
    form.addEventListener('change', (e) => {
      if (e.target.name === 'icao' && f.icao.value.trim().length >= 3) loadAirport(f.icao.value.trim());
    });
    form.addEventListener('submit', (e) => e.preventDefault());
    for (const b of root.querySelectorAll('[data-lw]')) {
      b.addEventListener('click', () => {
        if (!lw) return;
        lwPick = { key: lw.key, mode: b.dataset.lw };
        save(true);
        compute();
      });
    }
    root.querySelector('[data-action="nearest"]').addEventListener('click', () => loadAirport(''));
    root.querySelector('[data-action="sim-weather"]').addEventListener('click', () => {
      follow.wx = true;
      showFollow();
      if (latest?.valid) fillWeather(latest);
      save(true);
      compute();
    });
    let lastCompute = 0;
    let result = null;  // último cálculo, para la página FMS
    return {
      kind,
      compute,
      applyOfp,
      onRemote: shared.onRemote,
      onConnected: shared.onConnected,
      // Cambio de unidades: se guarda en hPa con la vieja y se vuelve a
      // escribir con la nueva.
      snapshot: collect,
      result: () => result,
      lw: () => lw,
      // Cabecera elegida, para medir lo que falta de rodaje.
      runway: () => airport?.runways.find((r) => r.name === f.rwy.value),
      restore(v) {
        setQnhLimits();
        f.qnh.value = toUi('qnh', v.qnh);
        compute();
      },
      onState(s) {
        if (!s.valid) return;
        onAircraft(s);
        if (!filled) {
          filled = true;
          // Primera conexión: completar lo que esté vacío con datos del simulador.
          if (f.oat.value === '' || f.qnh.value === '') fillWeather(s);
          syncFromSim(s);
          if (f.icao.value) loadAirport(f.icao.value, false);
          else if (isTo || s.onGround) loadAirport('', false);
          save();
        }
        // Recalcular en cuanto cambia el clima, y cada segundo por si cambia algo
        // del avión.
        const changed = syncFromSim(s);
        if (changed) save();
        const now = Date.now();
        if (changed || now - lastCompute > 1000) { lastCompute = now; compute(); }
      },
    };
  }

  // --- DISPATCH ----------------------------------------------------------------
  // Carga y combustible. Lo de SimBrief y lo escrito a mano van en apartados
  // distintos y no se mezclan. Un solo botón elige qué está en uso: SIMBRIEF y
  // MANUAL lo cargan en el avión; X-PLANE deja o vuelve a poner la carga que puso
  // el propio avión, que el plugin guarda antes de cambiarla.
  function DispatchPanel() {
    const kind = 'dispatch';
    const root = $('view-dispatch');
    const form = root.querySelector('form');
    const f = form.elements;
    const out = (name) => root.querySelector(`[data-out="${name}"]`);
    const button = (name) => root.querySelector(`[data-action="${name}"]`);
    const FIELDS = ['pax', 'cargo', 'block', 'trip'];
    const NAMES = { simbrief: 'SIMBRIEF', xplane: 'X-PLANE', manual: 'MANUAL' };
    const picks = [...root.querySelectorAll('[data-load]')];
    const read = (k) => (f[k].value === '' ? NaN : wIn(num(f[k].value)));
    const show = (k, kg) => { f[k].value = Number.isFinite(num(kg)) ? String(Math.round(wOut(num(kg)))) : ''; };

    let source = 'xplane';
    let picked = false;  // el piloto ha pulsado su botón
    let mlwSet = {};  // MLW escrito por el piloto, en kg, por tipo de avión
    function collect() {
      const v = { source, picked, ofp: sb.ofp, mlw: mlwSet, wait: f.wait.value };
      for (const k of FIELDS) v[k] = Number.isFinite(read(k)) ? String(Math.round(read(k))) : '';
      return v;
    }
    function put(data) {
      for (const k of FIELDS) show(k, data[k]);
      f.wait.value = data.wait ?? '';
      sb.ofp = reviveOfp(data.ofp);
      mlwSet = data.mlw && typeof data.mlw === 'object' ? { ...data.mlw } : {};
      source = data.source === 'manual' || (data.source === 'simbrief' && sb.ofp) ? data.source : 'xplane';
      picked = data.picked === true && data.source === source;
    }
    put(store.get(saveKey(kind)));
    const shared = sharedInputs(kind, { collect, apply(data) {
      put(data);
      store.set(saveKey(kind), data);
      refresh();
    } });

    // Peso máximo al aterrizaje: el que haya escrito el piloto para este avión o,
    // si no, el de las listas (mlw.js). NaN si no se sabe.
    const officialMlw = (s) => window.EFBMlw?.find(s?.aircraft, s?.acf?.mtowKg, mlwLists.official, mlwLists.own) || null;
    const mlw = (s) => (mlwSet[s?.aircraft] > 0 ? Number(mlwSet[s.aircraft]) : officialMlw(s)?.kg ?? NaN);

    // Lo que está en uso, en kg; NaN en lo que falte. El TRIP FUEL a mano vale con
    // MANUAL, o con X-PLANE si no hay OFP; si no, el de SimBrief, pero sin mandar
    // sobre lo que gastaron los vuelos grabados.
    function values() {
      const typed = source === 'manual' || (source === 'xplane' && !sb.ofp) ? read('trip') : NaN;
      const tripByPilot = typed > 0;
      const trip = tripByPilot ? typed : sb.ofp ? sb.ofp.trip : NaN;
      const s = latest?.valid ? latest : null;
      const [payload, block] = {
        simbrief: () => [sum(sb.ofp.pax, sb.ofp.cargo), sb.ofp.block],
        manual: () => [sum(read('pax'), read('cargo')), read('block')],
        xplane: () => [num(s?.payloadKg), num(s?.fuelKg)],
      }[source]();
      return { payload, block, trip, source, tripByPilot };
    }
    const sum = (pax, cargo) => (Number.isFinite(pax) || Number.isFinite(cargo) ? (pax || 0) + (cargo || 0) : NaN);

    // Repinta esta pestaña y recalcula las que usan estos datos.
    function refresh() {
      for (const p of panels) p.compute();
      render();
    }
    function changed() { showLoad(''); shared.save(true); refresh(); }
    // Si la carga que lleva el avión la ha puesto este EFB.
    const isOurs = (s) => !!s && Math.abs(s.payloadKg - (s.ownPayloadKg ?? NaN)) <= 2;

    // Lo elegido queda en uso y, si se puede, se carga.
    function use(name) {
      source = name;
      picked = true;
      changed();
      const s = latest, v = values();
      if (name === 'xplane' && s?.valid && !isOurs(s)) showLoad('Aircraft load kept.', 'good');
      else if (name !== 'xplane' && !Number.isFinite(v.payload + v.block)) showLoad('In use, but nothing loaded: enter PAX, CARGO and FUEL TO LOAD.', 'warn');
      else if (!s?.valid) showLoad('In use, but not loaded: no connection to the simulator.', 'warn');
      else if (!s.onGround || s.gsKt > 1) showLoad('In use, but not loaded: the aircraft must be stopped on the ground.', 'warn');
      else loadAircraft();
    }

    let loading = false;
    function showLoad(text, cls = '') {
      out('load-info').textContent = text;
      out('load-info').className = `hint ${cls}`;
    }
    const withUnit = (kg) => `${fmtW(kg)} ${units.w}`;
    const sign = (d) => (Math.abs(wOut(d)) < 0.5 ? '' : d > 0 ? '+' : '−') + fmtW(Math.abs(d));

    // Quién ha puesto la carga que tiene el avión. La tablet propia de algunos
    // aviones escribe en el mismo sitio que LOAD AIRCRAFT, y manda la última.
    function renderOrigin(s) {
      const el = out('load-origin');
      const now = s?.valid ? s.payloadKg : NaN, own = s?.ownPayloadKg;
      let text = '', cls = '';
      if (Number.isFinite(now) && own !== undefined) {
        text = `Payload in X-Plane: ${withUnit(now)}, `;
        if (own === null) text += 'not set by this EFB.';
        else if (isOurs(s)) {
          text += `set by this EFB.${Number.isFinite(s.keptPayloadKg) ? ` LOAD X-PLANE puts back ${withUnit(s.keptPayloadKg)}.` : ''}`;
          cls = 'good';
        }
        else {
          text += `changed outside this EFB (${sign(now - own)} ${units.w} since we loaded ${withUnit(own)}).`;
          cls = 'warn';
          if (out('load-info').classList.contains('good')) showLoad('');
        }
      }
      el.textContent = text;
      el.className = `hint ${cls}`;
    }

    function render() {
      const o = sb.ofp, s = latest, v = values();
      root.dataset.source = source;
      const trip = v.tripByPilot ? 'manual' : o ? 'simbrief' : '';
      const state = (name) => (source === name ? 'IN USE' : trip === name ? 'ONLY TRIP FUEL IN USE' : 'NOT IN USE');
      out('sb-state').textContent = state('simbrief');
      out('manual-state').textContent = state('manual');

      const when = o && Number.isFinite(o.generated) ? new Date(o.generated).toISOString().slice(5, 16).replace('T', ' ') + 'Z' : '';
      out('ofp-info').textContent = sb.status ||
        (o ? `${o.flight} · ${o.orig} → ${o.dest} · ${o.paxCount} pax · ${when}` : 'Enter your SimBrief user name or pilot ID.');
      out('sb-values').innerHTML = !o ? '' : [
        ['PAX', o.pax], ['CARGO', o.cargo], ['PAYLOAD', o.payload], ['BLOCK FUEL', o.block], ['TRIP FUEL', o.trip],
        ['EST ZFW', o.zfw], ['EST TOW', o.tow], ['EST LW', o.ldw],
      ].map(([k, kg]) => `<dt>${k}</dt><dd>${esc(withUnit(kg))}</dd>`).join('');

      out('payload').textContent = fmtW(sum(read('pax'), read('cargo')));

      const ready = Number.isFinite(v.payload) && Number.isFinite(v.block);
      // En uso, pero el avión lleva otra carga. Si la hemos puesto nosotros, el
      // combustible no cuenta, porque baja solo. En vuelo ya no se puede cargar.
      const near = (a, b, tol) => Math.abs(a - b) <= tol;
      const ours = isOurs(s);
      const inAircraft = !!s && near(s.payloadKg, v.payload, 20) && (ours || near(s.fuelKg, v.block, 100));
      const pending = !loading && !!s?.valid && s.onGround && source !== 'xplane' && !inAircraft;
      out('load-values').textContent = ready
        ? `${NAMES[source]}: payload ${withUnit(v.payload)}, fuel ${withUnit(v.block)}${pending && s.gsKt <= 1 ? '. NOT LOADED YET' : ''}`
        : source === 'manual' ? 'MANUAL: enter PAX, CARGO and FUEL TO LOAD' : 'X-PLANE: no connection';
      // Todos en reposo hasta que se pulsa uno. LOADED solo mientras sea verdad: si
      // otro programa cambia la carga, o se vuelve a cargar el avión, vuelve a LOAD.
      const lit = picked && (loading || !s?.valid || (source === 'xplane' ? !ours : ours && inAircraft));
      for (const b of picks) {
        const on = lit && b.dataset.load === source;
        b.setAttribute('aria-pressed', on);
        b.querySelector('.verb').textContent = !on ? 'LOAD' : loading ? 'LOADING' : 'LOADED';
        b.disabled = loading || (b.dataset.load === 'simbrief' && !o);
      }
      renderOrigin(s);
      renderComparison(o, s, v);
      renderTaxi(s);
      renderLanding(o, s);
      renderFlights(o, s);
    }

    const taxiDistance = (nm) => (nm >= 0.54 ? `${fmt(nm * 1.852, 1)} km / ${fmt(nm, 1)} NM` : `${fmt(Math.round(nm * 185.2) * 10)} m / ${fmt(Math.round(nm * 60.76) * 100)} ft`);

    // Lo que falta por gastar hasta despegar. Baja solo mientras se rueda.
    function renderTaxi(s) {
      const t = taxiNow(s), rwy = panels.find((p) => p.kind === 'takeoff')?.runway()?.name;
      out('taxi').textContent = fmtW(t?.kg);
      const rate = (kg) => `${fmt(wOut(kg), 1)} ${units.w}/min`;
      const from = t?.source === 'flown' ? `your recorded ${s.aircraft} flights` : 'the SimBrief taxi fuel';
      out('taxi-src').textContent = !s?.valid || !s.onGround ? 'Only before takeoff.'
        : !t ? 'Choose the runway on TAKEOFF, near the aircraft, and load the OFP or fly once.'
          : t.source === 'ofp' ? 'From the SimBrief plan: the TAKEOFF runway is not near the aircraft.'
            : `${t.nm ? `${taxiDistance(t.nm)} to runway ${rwy}: ${fmt(t.min)} min at ${t.kt} kt, ${rate(t.move)}` : `At runway ${rwy}`}. Waiting: ${rate(t.idle)}. From ${from}.`;
    }

    // MLW del avión y si el combustible alcanza hasta el aeropuerto de LANDING.
    function renderLanding(o, s) {
      const acf = s?.valid ? s.aircraft : '', off = officialMlw(s), typed = mlwSet[acf] > 0;
      if (document.activeElement !== f.mlw) show('mlw', acf ? mlw(s) : NaN);
      f.mlw.disabled = !acf;
      out('mlw-src').textContent = !acf ? '' : typed
        ? `Entered by the pilot for the ${acf}.${off ? ` Clear it to use the ${off.own ? 'mlw.csv' : 'official'} value, ${withUnit(off.kg)}.` : ''}`
        : off ? `${off.model}, ${[off.own ? 'your mlw.csv' : '', off.source].filter(Boolean).join(': ')}.` : `The ${acf} is not in the list: enter its MLW.`;
      const bad = mlwLists.own?.bad || [];
      if (bad.length) out('mlw-src').textContent += ` Your mlw.csv: line ${bad.slice(0, 3).join(', ')} not understood.`;
      out('mlw-src').className = `hint ${bad.length || (acf && !typed && !off) ? 'warn' : ''}`;

      const lw = panels.find((p) => p.kind === 'landing')?.lw();
      const est = lw?.estKg;
      out('est-lw').textContent = fmtW(est);
      const [text, cls] = fuelCheck(lw, o, acf);
      out('fuel-check').textContent = text;
      out('fuel-check').className = `hint ${cls}`;
    }

    function fuelCheck(lw, o, acf) {
      if (!lw || !lw.icao || lw.arrived) return ['', ''];
      if (!Number.isFinite(lw.estKg)) return ['Fuel check: load the OFP or enter TRIP FUEL.', ''];
      if (lw.short) return [`NOT ENOUGH FUEL to reach ${lw.icao}.`, 'bad'];
      if (lw.estKg > lw.mlwKg) return [`ESTIMATED LW is ${withUnit(lw.estKg - lw.mlwKg)} OVER the MLW.`, 'bad'];
      const reserve = o && o.dest === lw.icao && o.reserve > 0 ? o.reserve : 0;
      const versus = reserve ? `, OFP alternate + reserve ${withUnit(reserve)}` : '';
      if (lw.flown && lw.flown.kg < lw.estFuelKg - 100) {
        const low = lw.flown.short || lw.flown.kg < reserve;
        return [`${withUnit(lw.estFuelKg)} left at ${lw.icao} with the SIMBRIEF trip fuel, but ${
          lw.flown.short ? 'NOT ENOUGH' : `only ${withUnit(lw.flown.kg)}`} if you burn the same as in your ${acf} flights${versus}.`, low ? 'bad' : 'warn'];
      }
      if (lw.estFuelKg < reserve) return [`LOW FUEL: ${withUnit(lw.estFuelKg)} left at ${lw.icao}${versus}.`, 'bad'];
      return [`Fuel OK: ${withUnit(lw.estFuelKg)} left at ${lw.icao}${versus}.`, 'good'];
    }

    // Tabla SimBrief frente a X-Plane y avisos.
    function renderComparison(o, s, v) {
      const tbl = out('ofp-cmp'), warn = out('ofp-warn');
      tbl.hidden = !o;
      out('cmp-empty').hidden = !!o;
      const warnings = [];
      const have = !!s?.valid && Number.isFinite(s.weightKg);
      const gw = have ? s.weightKg : NaN;
      const fuel = have ? (s.fuelKg || 0) : NaN, payload = have ? (s.payloadKg || 0) : NaN;
      if (o) {
        const simType = (s?.aircraft || '').trim().toUpperCase();
        // El OEW bueno es el de X-Plane; el de SimBrief es el de su estructura y
        // no se puede cambiar, así que esa diferencia no se marca.
        // El combustible del plan solo se compara antes de salir. Sin la posición
        // del origen, en cualquier sitio en tierra.
        const fromOrig = have ? P.distanceNm(s.lat, s.lon, o.origLat, o.origLon) : NaN;
        const atOrig = !!s?.onGround && !(fromOrig > 5);
        // Con X-PLANE en uso, el piloto ha aceptado la carga que lleva el avión.
        const oewGap = source === 'xplane' ? Infinity : have ? Math.abs(gw - fuel - payload - o.oew) : 0;
        const rows = [
          ['OEW', o.oew, gw - fuel - payload, Infinity],
          ['PAYLOAD', o.payload, payload, source === 'xplane' ? Infinity : 100],
          ['ZFW', o.zfw, gw - fuel, oewGap + 100],
          ['BLOCK / FOB', o.block, fuel, atOrig ? 100 : Infinity],
          ['RAMP / GW', o.ramp, gw, atOrig ? oewGap + 150 : Infinity],
        ];
        const tr = (cells, cls = '') => `<tr class="${cls}">${cells.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`;
        let html = '<tr><th></th><th>SIMBRIEF</th><th>X-PLANE</th><th>Δ</th></tr>';
        const typeOk = !simType || !o.type || simType === o.type;
        html += tr(['TYPE', o.type || '—', simType || '—', typeOk ? '✓' : '✗'], typeOk ? '' : 'bad');
        for (const [name, plan, sim, tol] of rows) {
          const d = sim - plan;
          const ok = !Number.isFinite(d) || Math.abs(d) <= tol;
          html += tr([name, fmtW(plan), fmtW(sim), Number.isFinite(d) ? sign(d) : '—'], ok ? '' : 'warn');
        }
        tbl.innerHTML = html;
        if (!typeOk) warnings.push(`AIRCRAFT TYPE MISMATCH: OFP is ${o.type}, the sim has ${simType}.`);
        if (have && atOrig && fuel + 100 < o.block) warnings.push(`FOB is ${fmtW(o.block - fuel)} ${units.w} below the planned block fuel.`);
      }
      // Lo cargado se compara con lo que está en uso, venga de donde venga.
      if (have && Number.isFinite(v.payload) && Math.abs(payload - v.payload) > 100) {
        warnings.push(`Loaded payload differs from the ${NAMES[source]} value by ${sign(payload - v.payload)} ${units.w}.`);
      }
      warn.replaceChildren(...warnings.map((w) => { const li = document.createElement('li'); li.textContent = w; return li; }));
    }

    function renderFlights(o, s) {
      const p = flights.profile, acf = s?.aircraft || 'aircraft';
      const el = out('flights');
      el.classList.remove('warn');
      if (!p) {
        el.textContent = `No complete ${acf} flight recorded yet. Fly one without time acceleration in the descent and LANDING will use its fuel figures.`;
        return;
      }
      const parts = [`${acf}, ${p.count} flight${p.count > 1 ? 's' : ''}: descent and arrival burn ${withUnit(p.arrival.kg)} in ${fmt(p.arrival.nm)} NM.`];
      if (o && o.routeNm > 0) {
        // Antes de salir, con las millas del FMS si las hay, como LANDING CHECK.
        const lw = panels.find((x) => x.kind === 'landing')?.lw();
        const byFms = lw?.onGround && lw.icao === o.dest && lw.fmsNm > 0;
        const trip = (byFms ? P.tripFromFlights(p, lw.fmsNm, NaN) : P.tripFromFlights(p, o.routeNm, o.gcNm)) + (p.rollKg || 0);
        parts.push(`Trip fuel for this route: ${withUnit(trip)}. SimBrief: ${withUnit(o.trip)}.`);
        el.classList.toggle('warn', trip > 1.1 * o.trip);
      }
      el.textContent = parts.join(' ');
    }

    // Manda a X-Plane la carga y el combustible en uso, y luego enseña lo que ha
    // quedado cargado de verdad: el avión puede tener su propia lógica.
    async function loadAircraft() {
      const v = values(), restore = source === 'xplane';
      const payload = Math.round(restore ? latest.keptPayloadKg : v.payload), fuel = Math.round(restore ? latest.keptFuelKg : v.block);
      loading = true;
      render();
      showLoad('Loading…');
      try {
        const res = await fetch(`api/load?${restore ? 'restore=1' : `payloadKg=${payload}&fuelKg=${fuel}`}`, { method: 'POST', headers: { 'X-EFB': '1' } });
        const r = await res.json();
        if (r.error) {
          showLoad({
            not_stopped: 'The aircraft must be stopped on the ground.',
            over_mtow: `Not loaded: over the MTOW of ${withUnit(r.limitKg)}.`,
            over_payload: `Not loaded: the maximum payload is ${withUnit(r.limitKg)}.`,
            over_fuel: `Not loaded: the tanks hold ${withUnit(r.limitKg)}.`,
            unsupported: 'This aircraft does not accept weights from the EFB.',
            busy: 'The other tablet is loading the aircraft.',
            timeout: 'X-Plane did not answer. Close its menus and try again.',
          }[r.error] || 'Not loaded: check the figures.', 'bad');
          return;
        }
        const ok = Math.abs(r.payloadKg - payload) <= 20 && Math.abs(r.fuelKg - fuel) <= 20;
        if (ok) showLoad(`Loaded: payload ${withUnit(r.payloadKg)}, fuel ${withUnit(r.fuelKg)}.`, 'good');
        else showLoad(`The aircraft changed the load: it has payload ${withUnit(r.payloadKg)} and fuel ${withUnit(r.fuelKg)}. Use its own loading page.`, 'bad');
      } catch {
        showLoad('No connection to the simulator.', 'bad');
      } finally {
        loading = false;
        render();
      }
    }

    try { f.sbuser.value = localStorage.getItem(SB_USER) || ''; } catch {}
    form.addEventListener('submit', (e) => e.preventDefault());
    form.addEventListener('input', (e) => { if (FIELDS.includes(e.target.name) || e.target.name === 'wait') changed(); });
    // Al salir de la casilla, no a cada cifra: a medio escribir no es un peso.
    f.mlw.addEventListener('change', () => {
      const acf = latest?.aircraft, kg = read('mlw');
      if (!acf) return;
      mlwSet = { ...mlwSet };
      // Vacía, o con el valor oficial, vuelve a mandar el oficial.
      if (kg > 0 && Math.abs(kg - (officialMlw(latest)?.kg ?? 0)) > 1) mlwSet[acf] = Math.round(kg);
      else delete mlwSet[acf];
      f.mlw.blur();
      changed();
    });
    button('ofp').addEventListener('click', () => loadOfp(f.sbuser.value, true));
    for (const b of picks) b.addEventListener('click', () => use(b.dataset.load));

    let lastRender = 0;
    return {
      kind,
      values,
      waitMin: () => num(f.wait.value) || 0,
      mlw,
      render,
      snapshot: collect,
      restore(v) { for (const k of FIELDS) show(k, v[k]); render(); },
      onRemote: shared.onRemote,
      onConnected: shared.onConnected,
      // OFP recién descargado y aplicado, o borrado: pasa a estar en uso.
      setOfp(o) {
        sb.ofp = o;
        source = o ? 'simbrief' : 'xplane';
        picked = false;
        changed();
      },
      onState() {
        if (Date.now() - lastRender < 1000) return;
        lastRender = Date.now();
        render();
      },
    };
  }

  // --- MLW --------------------------------------------------------------------
  // La lista oficial va con la web; la del piloto la lee el plugin de la carpeta
  // Output/UniversalEFB, y se vuelve a pedir al abrir DISPATCH por si la ha cambiado.
  const mlwLists = {
    official: null,
    own: null,
    async load() {
      const get = async (url) => {
        const res = await fetch(url, { cache: 'no-store' });
        return res.ok ? EFBMlw.parse(await res.text()) : null;
      };
      if (!window.EFBMlw) return;
      try {
        this.official ||= await get('mlw.csv');
        this.own = await get('api/mlw');
      } catch { return; }  // sin conexión: se vuelve a pedir al reconectar
      for (const p of panels) p.compute();
      dispatch?.render();
    },
  };

  // --- Vuelos grabados -----------------------------------------------------------
  // El plugin guarda cada vuelo en un CSV. De los del avión cargado se saca lo que
  // gasta de verdad, sobre todo en el descenso y la llegada (flights.js).
  // La ruta que hay en el FMS de X-Plane, para contar las millas que quedan.
  const fmsRoute = {
    data: null,
    at: 0,
    async onState(s) {
      if (!s.valid || Date.now() - this.at < 5000) return;
      this.at = Date.now();
      try {
        const res = await fetch('api/route', { cache: 'no-store' });
        this.data = res.ok ? await res.json() : null;
      } catch { this.data = null; }
    },
  };

  const flights = {
    profile: null,
    aircraft: '',
    seen: new Map(),  // nombre del fichero -> resumen, o null si no sirve
    async load(aircraft) {
      try {
        const res = await fetch(`api/flights?aircraft=${encodeURIComponent(aircraft)}`, { cache: 'no-store' });
        const { files } = await res.json();
        const list = [];
        for (const { name, bytes } of files) {
          const id = `${name}:${bytes}`;
          if (!this.seen.has(id)) {
            const csv = await fetch(`api/flight?name=${encodeURIComponent(name)}`, { cache: 'no-store' });
            this.seen.set(id, csv.ok ? EFBFlights.summary(await csv.text()) : null);
          }
          list.push(this.seen.get(id));
        }
        if (aircraft === this.aircraft) this.profile = EFBFlights.learn(list);
      } catch { /* sin conexión: se vuelve a pedir al reconectar */ }
    },
    // Al cambiar de avión, y al despegar, tocar tierra o parar por si hay uno nuevo.
    onState(s) {
      if (!s.valid || !s.aircraft || !window.EFBFlights) return;
      const key = `${s.aircraft}/${s.onGround}/${s.onGround && s.gsKt < 1}`;
      if (key === this.key) return;
      this.key = key;
      if (s.aircraft !== this.aircraft) { this.aircraft = s.aircraft; this.profile = null; }
      this.load(s.aircraft);
    },
  };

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
    const page = (s) => `<section class="fms-page" data-page="${s.id}"><h2>${esc(s.title)}</h2>${s.missing ? `<p class="hint">${esc(s.missing)}</p>` : ''}${
      s.rows.map((r) => {
        const state = EFBFms.markState(marks[r.key], r);
        return `<button type="button" class="fms-row ${state} ${r.wide ? 'wide' : ''}" data-key="${esc(r.key)}" aria-pressed="${state === 'done'}">` +
          `<span class="k">${esc(r.label)}</span><span class="v">${esc(r.value)}<small>${esc(r.unit)}</small></span>` +
          `<span class="m">${state === 'done' ? '✓' : state === 'changed' ? 'CHANGED' : ''}</span></button>`;
      }).join('')}</section>`;
    // Tres columnas en apaisado y dos en vertical, repartidas para que ocupen
    // parecido y la letra pueda ser más grande.
    const col = (...ids) => `<div class="fms-col">${list.filter((s) => ids.includes(s.id)).map(page).join('')}</div>`;
    const html = narrow.matches
      ? col('route', 'ldg') + col('perf', 'to')
      : col('route', 'perf') + col('to') + col('ldg');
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
  // Solo hace falta el usuario o el ID de SimBrief; se guarda en la tablet. El
  // OFP va con los datos compartidos de DISPATCH: la otra tablet lo tiene sin
  // descargarlo, y no lo aplica otra vez encima de lo que el piloto ha cambiado.
  const SB_USER = 'efb.simbrief.user';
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
      trip: kg(fu.enroute_burn), taxi: kg(fu.taxi), taxiMin: Number(d.times?.taxi_out) >= 60 ? Number(d.times.taxi_out) / 60 : NaN, reserve: kg(fu.alternate_burn || 0) + kg(fu.reserve),
      origLat: Number(d.origin?.pos_lat), origLon: Number(d.origin?.pos_long),
      gcNm: Number(d.general?.gc_distance), routeNm: Number(d.general?.route_distance),
    };
  }

  // JSON convierte los NaN en null, que al calcular valdría 0.
  function reviveOfp(o) {
    if (!o || typeof o !== 'object') return null;
    return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === null ? NaN : v]));
  }

  // apply: pone en uso los datos del OFP y rellena aeropuertos y pistas. Al
  // arrancar solo se aplica un OFP nuevo, para no pisar lo que el piloto cambió.
  async function loadOfp(user, apply) {
    user = (user || '').trim();
    try { localStorage.setItem(SB_USER, user); } catch {}
    if (!user) { sb.status = ''; dispatch.setOfp(null); return; }
    sb.status = 'Loading OFP…';
    dispatch.render();
    const q = /^\d+$/.test(user) ? `userid=${user}` : `username=${encodeURIComponent(user)}`;
    try {
      const res = await fetch(`https://www.simbrief.com/api/xml.fetcher.php?${q}&json=1`, { cache: 'no-store' });
      const o = parseOfp(await res.json());
      sb.status = '';
      if (apply ?? o.id !== sb.ofp?.id) {
        dispatch.setOfp(o);
        for (const p of panels) p.applyOfp(o);
      } else dispatch.render();
    } catch (err) {
      sb.status = `SimBrief: ${err.message === 'Failed to fetch' ? 'no internet connection on this tablet' : err.message}.`;
      dispatch.render();
    }
  }

  // Combustible hasta la cabecera elegida en TAKEOFF. El del OFP solo vale en el
  // aeropuerto de salida.
  function taxiNow(s) {
    if (!s?.valid || !s.onGround) return null;
    const o = sb.ofp, away = o ? P.distanceNm(s.lat, s.lon, o.origLat, o.origLon) > 8 : true;
    return P.taxiFuel({
      lat: s.lat, lon: s.lon, thr: panels.find((p) => p.kind === 'takeoff')?.runway(),
      waitMin: dispatch.waitMin(), learned: flights.profile,
      ofpKg: away ? NaN : o.taxi, ofpMin: o?.taxiMin,
    });
  }

  let panels = [];      // TAKEOFF y LANDING
  let dispatch = null;
  const inputPages = () => [dispatch, ...panels].filter(Boolean);
  const failed = (kind, text) => {
    $(`view-${kind}`).innerHTML = '<p class="error"></p>';
    $(`view-${kind}`).firstChild.textContent = text;
  };
  if (!P) {
    for (const k of ['dispatch', 'takeoff', 'landing']) failed(k, 'Could not load the performance module (perf.js). Reload the page with Ctrl+F5.');
  } else {
    dispatch = DispatchPanel();
    for (const k of ['takeoff', 'landing']) {
      try {
        panels.push(PerfPanel(k));
      } catch (err) {
        failed(k, `Error setting up the page: ${err.message}`);
      }
    }
    dispatch.render();
  }
  showUnits();
  // Un segundo después, para que antes lleguen los datos de la otra tablet.
  setTimeout(() => {
    try { const u = localStorage.getItem(SB_USER); if (u && dispatch) loadOfp(u); } catch {}
  }, 1000);
  try { showView(localStorage.getItem('efb.view') || 'live'); } catch { showView('live'); }

  // --- Conexión con reconexión automática --------------------------------
  const CONNECT_MS = 5000, SILENT_MS = 3000;
  let ws = null;
  let retryMs = 500;
  let lastMsg = 0;  // último dato, o cuándo se empezó a conectar
  let retryTimer = null;

  // Suelta la conexión sin esperar al otro lado: con la wifi caída, el cierre y
  // los intentos a medias pueden tardar minutos.
  function drop() {
    if (!ws) return;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    ws.close();
    ws = null;
  }

  function connect() {
    drop();
    lastMsg = Date.now();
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
      flights.key = '';
      mlwLists.load();
      for (const p of inputPages()) p.onConnected();
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'inputs') {
        inputPages().find((p) => p.kind === msg.kind)?.onRemote(msg);
        return;
      }
      if (msg.type !== 'state') return;
      lastMsg = Date.now();
      if (msg.valid) setStatus('live', 'Live');
      render(msg);
    };
    ws.onclose = () => { ws = null; scheduleRetry(); };
  }

  function scheduleRetry() {
    setStatus('offline', `Offline, retrying in ${Math.ceil(retryMs / 1000)} s`);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 5000);
  }

  // Si dejan de llegar datos (wifi caído sin cierre limpio) o la conexión no
  // llega a abrirse, empezar otra.
  setInterval(() => {
    if (ws && Date.now() - lastMsg > (ws.readyState === WebSocket.OPEN ? SILENT_MS : CONNECT_MS)) {
      drop();
      scheduleRetry();
    }
  }, 1000);

  // Al volver de otra aplicación, Android ha podido congelar la página y la
  // conexión ya no sirve aunque parezca abierta. Llegan 10 datos por segundo.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && (!ws || Date.now() - lastMsg > 1000)) {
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
