// EFB Universal - cálculo aproximado de despegue y aterrizaje.
//
// No hay tablas del fabricante: el modelo parte de lo que da X-Plane (peso,
// velocidades de pérdida y empuje de Plane Maker, clima y pista) y aplica
// física sencilla con márgenes habituales. Sirve para simulación, no para
// volar de verdad. Todas las funciones son puras para poder probarlas en Node.

(function (root) {
  'use strict';

  const G = 9.80665;
  const KT = 0.514444;          // m/s por nudo
  const FT = 0.3048;            // m por pie

  // --- Atmósfera -----------------------------------------------------------

  function pressureAltitudeFt(elevFt, qnhHpa) {
    return elevFt + (1013.25 - qnhHpa) * 27;
  }

  function isaTempC(paFt) {
    return 15 - 1.98 * paFt / 1000;
  }

  // delta: presión relativa, sigma: densidad relativa.
  function atmosphere(paFt, oatC) {
    const delta = Math.pow(1 - 6.8756e-6 * paFt, 5.2559);
    const theta = (oatC + 273.15) / 288.15;
    return { delta, theta, sigma: delta / theta };
  }

  function windComponents(windDirTrue, windKt, rwyHeadingTrue) {
    const a = (windDirTrue - rwyHeadingTrue) * Math.PI / 180;
    return { head: windKt * Math.cos(a), cross: windKt * Math.sin(a) };
  }

  // Normas habituales: solo cuenta la mitad del viento de cara y 1,5 veces
  // el de cola.
  const factoredWind = (head) => (head >= 0 ? 0.5 * head : 1.5 * head);

  // --- Avión ---------------------------------------------------------------

  // acf_en_type de X-Plane: 0-1 pistón, 2 turbohélice, 3 eléctrico,
  // 4 reactor de bajo bypass, 5 de alto bypass, 8 turbina de eje fijo.
  function category(engineType, mtowKg) {
    if (engineType === 4 || engineType === 5) return 'jet';
    if (engineType === 2 || engineType === 8) return 'turboprop';
    if (engineType === 0 || engineType === 1 || engineType === 3) return 'piston';
    return mtowKg > 20000 ? 'jet' : 'piston';
  }

  // Nombres de flaps y frenos según la familia, para que coincidan con la cabina.
  function family(icao) {
    const s = String(icao || '').toUpperCase();
    if (/^A3[0-5]\d|^A2\d\d|^BCS/.test(s)) return 'airbus';
    if (/^B73|^B3\dM|^B37/.test(s)) return 'b737';
    if (/^B7[4-8]|^B77|^B78/.test(s)) return 'boeing';
    if (/^E(17|19|29)\d|^E75/.test(s)) return 'ejet';  // Embraer E170 a E195-E2
    return 'generic';
  }

  // ratings: regímenes de empuje de despegue de la cabina y cuánto reducen
  // (aproximado). flex: nombre del empuje reducido por temperatura supuesta.
  const LABELS = {
    airbus: { to: ['1+F', '2', '3'], ldg: ['3', 'FULL'], brake: ['LO', 'MED', 'MAX'], flex: 'FLEX',
      ratings: ['TOGA'], derates: [0] },
    b737: { to: ['1', '5', '15'], ldg: ['30', '40'], brake: ['2', '3', 'MAX'], flex: 'ATM',
      ratings: ['TO', 'TO-1', 'TO-2'], derates: [0, 0.10, 0.20] },
    boeing: { to: ['5', '15', '20'], ldg: ['25', '30'], brake: ['2', '3', 'MAX'], flex: 'ATM',
      ratings: ['TO', 'TO-1', 'TO-2'], derates: [0, 0.10, 0.20] },
    ejet: { to: ['1', '2', '4'], ldg: ['5', 'FULL'], brake: ['LO', 'MED', 'HI'], flex: 'FLEX',
      ratings: ['TO-1', 'TO-2', 'TO-3'], derates: [0, 0.06, 0.12] },
    generic: { to: ['Min', 'Intermediate', 'Max T/O'], ldg: ['Intermediate', 'Full'], brake: ['LOW', 'MED', 'MAX'], flex: 'FLEX',
      ratings: ['TOGA'], derates: [0] },
  };
  const PROP_THRUST = { ratings: ['MAX PWR'], derates: [0], flex: null };

  // Opciones del desplegable de empuje: "<régimen>" o "<régimen>f" (con
  // temperatura supuesta). Las de reactor empiezan por las reducidas.
  function thrustOptions(m) {
    const t = m.thrust;
    const opts = [];
    if (t.flex) t.ratings.forEach((r, i) => opts.push({ value: `${i}f`, label: r === 'TOGA' ? t.flex : `${r} + ${t.flex}` }));
    t.ratings.forEach((r, i) => opts.push({ value: String(i), label: r }));
    return opts;
  }

  // Valores antiguos: 'auto' (reducido si cabe) y 'toga' (máximo).
  function parseThrust(mode) {
    if (mode === 'toga') return { rating: 0, flex: false };
    const r = /^(\d)(f?)$/.exec(String(mode ?? ''));
    return r ? { rating: Number(r[1]), flex: r[2] === 'f' } : { rating: 0, flex: true };
  }

  const DEFAULT_STALL = { piston: [48, 40], turboprop: [110, 90], jet: [140, 110] };

  // Junta los datos de X-Plane con los que el usuario haya corregido.
  function aircraftModel(acf, icao, overrides = {}) {
    acf = acf || {};
    const mtow = overrides.mtowKg || acf.mtowKg || 0;
    const cat = category(acf.engineType, mtow);
    const warnings = [];
    let vs = overrides.vs || acf.vs || 0;
    let vso = overrides.vso || acf.vso || 0;
    if (!(vs > 20)) {
      vs = DEFAULT_STALL[cat][0];
      warnings.push('Aircraft has no stall speed in Plane Maker: using a typical value, speeds may be unreliable.');
    }
    if (!(vso > 20) || vso > vs) vso = Math.min(vs, vso > 20 ? vso : vs * 0.8);

    // Empuje estático por peso al MTOW. X-Plane no deja claro si acf_tmax va
    // en N o en lbf, así que nos quedamos con la lectura que sea creíble.
    const engines = acf.engines > 0 ? acf.engines : (cat === 'piston' ? 1 : 2);
    let tw = 0;
    let pw = 0;
    if (cat === 'jet') {
      const n = (engines * (acf.maxThrust || 0)) / ((mtow || 1) * G);
      if (n > 0.12 && n < 0.8) tw = n;
      else if (n * 4.448 > 0.12 && n * 4.448 < 0.8) tw = n * 4.448;
      else tw = acf.engineType === 4 ? 0.35 : 0.28;
    } else {
      const p = (engines * (acf.maxPower || 0)) / (mtow || 1); // W/kg
      if (p > 30 && p < 400) pw = p;
      else if (p * 745.7 > 30 && p * 745.7 < 400) pw = p * 745.7;
      else pw = cat === 'turboprop' ? 170 : 100;
    }
    if (overrides.tw) tw = overrides.tw;

    const fam = family(icao);
    const L = LABELS[fam];
    const thrust = cat === 'jet' ? { ratings: L.ratings, derates: L.derates, flex: L.flex } : PROP_THRUST;
    return { cat, fam, labels: L, thrust, vs, vso, mtow, engines, tw, pw, warnings };
  }

  // --- Despegue --------------------------------------------------------------

  // Cuánto baja la pérdida con flaps de despegue: 0 = limpia, 1 = aterrizaje.
  // E-Jets: ajustado con un E195 en flaps 1 (43,1 t, V2 144), flaps 2
  // (41,3 t, V2 137) y flaps 4 (41,3 t, V2 123).
  const TO_FLAP_FRACTION = { ejet: [0.56, 0.63, 0.89], default: [0.3, 0.5, 0.7] };
  // Lo máximo que baja V1 respecto a VR con pista de sobra (kt). En un E195, a
  // 45,1 t y flaps 2: 4 kt con 3 de cola, 2 con 1,5 de cara y nada con 10 de cara.
  const V1_CUT = { ejet: (headKt) => Math.min(5, Math.max(0, 2.7 - 0.44 * headKt)), default: () => 8 };

  // Hasta cuántos °C por encima del régimen plano (ISA+15) llega la temperatura
  // supuesta. E-Jets: SimBrief da 41 °C en LEMD, con cualquier peso y pista.
  const FLEX_SPAN = { ejet: 14.5, default: 31 };

  // Centro de gravedad: adelantado, más carga en la cola y algo más de
  // velocidad de pérdida (~1 % cada 10 % MAC respecto al 25 %).
  const CG_REF = 25;
  const cgFactor = (cg) => (Number.isFinite(cg) ? 1 + 0.001 * (CG_REF - Math.min(45, Math.max(0, cg))) : 1);

  // Compensador de despegue aproximado según el CG (sin tablas del fabricante).
  function takeoffTrim(m, cg) {
    if (!Number.isFinite(cg) || m.cat !== 'jet') return null;
    if (m.fam === 'airbus') {
      // THS: unos 2,5° UP con el CG al 17 % y 0 hacia el 31 %.
      const ths = Math.min(4.5, Math.max(-2.5, (31 - cg) * 0.18));
      const v = Math.abs(ths).toFixed(1);
      return { name: 'THS', value: ths >= 0.05 ? `${v} UP` : ths <= -0.05 ? `${v} DN` : '0.0' };
    }
    if (m.fam === 'b737') {
      // Unidades de STAB TRIM: unas 7,5 con el CG al 10 % y 3 al 30 %.
      return { name: 'STAB TRIM', value: Math.min(8.5, Math.max(1, 9.75 - 0.225 * cg)).toFixed(1) };
    }
    return null;
  }

  // Pérdida al MTOW con cada posición de flaps de despegue.
  function stallWithFlaps(m, flapIndex) {
    const k = (TO_FLAP_FRACTION[m.fam] || TO_FLAP_FRACTION.default)[flapIndex] ?? 0.5;
    return m.vs - k * (m.vs - m.vso);
  }

  function takeoffSpeeds(m, weightKg, flapIndex, cg) {
    const vsTo = stallWithFlaps(m, flapIndex) * Math.sqrt(weightKg / (m.mtow || weightKg)) * cgFactor(cg);
    if (m.cat === 'piston') {
      const vr = 1.15 * vsTo;
      return { vsTo, vr, vlof: vr, v2: null };
    }
    const v2 = 1.2 * vsTo;
    const vr = Math.max(1.08 * vsTo, v2 - (m.cat === 'jet' ? 4 : 3));
    return { vsTo, vr, vlof: vr + 3, v2 };
  }

  // VFS: velocidad de segmento final, con flaps arriba. Se toma sobre la
  // pérdida media entre limpio y aterrizaje, con el factor que da los 195 kt
  // de un E195 a 43,1 t; nunca por debajo de 1,25 veces la pérdida limpia.
  function finalSegmentSpeed(m, weightKg) {
    if (m.cat === 'piston') return null;
    const w = Math.sqrt(weightKg / (m.mtow || weightKg));
    const floor = 1.25 * m.vs * w;
    return m.cat === 'jet' ? Math.max(floor, 1.59 * (m.vs + m.vso) / 2 * w) : floor;
  }

  // Aceleración media en la carrera (m/s²). Calibrada a ojo con A330, B737,
  // ATR 72 y C172 en sus manuales: no es exacta, pero da el orden correcto.
  function meanAccel(m, weightKg, atm, tempC, isaC, vlofTasMs, derate = 0) {
    const wRatio = (m.mtow || weightKg) / weightKg;
    if (m.cat === 'jet') {
      // Motores con régimen plano hasta ISA+15; por encima pierden ~0,8 %/°C.
      const tref = isaC + 15;
      const fTemp = tempC > tref ? 1 - 0.008 * (tempC - tref) : 1;
      const thrust = m.tw * (1 - derate) * wRatio * fTemp * Math.pow(atm.delta, 0.8);
      return { a: G * (0.6 * thrust - 0.02), fTemp };
    }
    const power = m.pw * wRatio * (m.cat === 'turboprop' ? Math.pow(atm.sigma, 0.7) : atm.sigma);
    const thrust = (0.55 * power) / (0.7 * vlofTasMs) / G;  // T/W medio con hélice
    return { a: G * (0.55 * thrust - 0.02), fTemp: 1 };
  }

  function takeoffRun(m, inp, sp, tempC) {
    const pa = pressureAltitudeFt(inp.elevFt, inp.qnhHpa);
    const atm = atmosphere(pa, tempC);
    const isaC = isaTempC(pa);
    const wind = windComponents(inp.windDirTrue, inp.windKt, inp.rwy.headingTrue);
    const vlofTas = (sp.vlof * KT) / Math.sqrt(atm.sigma);
    const gs = Math.max(1, vlofTas - factoredWind(wind.head) * KT);
    const { a, fTemp } = meanAccel(m, inp.weightKg, atm, tempC, isaC, vlofTas, inp.derate || 0);
    const roll = a > 0.05 ? (gs * gs) / (2 * a) : Infinity;
    const tod = roll * (m.cat === 'jet' ? 1.15 : m.cat === 'turboprop' ? 1.2 : 1.75);
    // Aviones de transporte: 115 % de la distancia con todos los motores.
    const todr = m.cat === 'piston' ? tod : tod * 1.15;
    return { pa, isaC, atm, wind, roll, tod, todr, fTemp };
  }

  function computeTakeoff(m, inp) {
    const warnings = [...m.warnings];
    const sp = takeoffSpeeds(m, inp.weightKg, inp.flapIndex, inp.cgMac);
    const tora = inp.rwy.toraM;
    const sel = parseThrust(inp.thrustMode);
    const t = m.thrust;
    const rating = Math.min(sel.rating, t.ratings.length - 1);
    inp = { ...inp, derate: t.derates[rating] };
    let run = takeoffRun(m, inp, sp, inp.oatC);
    let thrust = { mode: 'RATED', tempC: null };

    // Empuje reducido: la temperatura supuesta más alta con la que todavía
    // cabe en la pista, sin reducir más del 25 % del régimen elegido.
    const wantFlex = m.cat === 'jet' && sel.flex && t.flex;
    if (wantFlex && run.todr <= tora) {
      const tmin = Math.max(Math.ceil(inp.oatC) + 1, Math.ceil(run.isaC + 15));
      let best = null;
      for (let t = tmin; t <= run.isaC + 15 + (FLEX_SPAN[m.fam] || FLEX_SPAN.default); t++) {
        const r = takeoffRun(m, inp, sp, t);
        if (r.todr > tora || r.fTemp < 0.75) break;
        best = { t, r };
      }
      if (best) {
        thrust = { mode: 'FLEX', tempC: best.t };
        run = best.r;
      }
    }
    if (wantFlex && thrust.mode !== 'FLEX') warnings.push(`No margin for ${t.flex}: use full ${t.ratings[rating]} thrust.`);
    const ratingName = t.ratings[rating];
    const thrustName = thrust.mode === 'FLEX'
      ? `${ratingName === 'TOGA' ? '' : `${ratingName} + `}${t.flex}`
      : ratingName;
    const thrustText = thrust.mode === 'FLEX' ? `${thrustName} ${thrust.tempC} °C` : thrustName;
    const vfs = finalSegmentSpeed(m, inp.weightKg);

    const ratio = run.todr / tora;
    let v1 = null;
    if (sp.v2 !== null) {
      // Con pista de sobra V1 baja hacia la mitad del margen; en el límite, V1 = VR.
      let cut = ratio >= 1 ? 0 : Math.min((V1_CUT[m.fam] || V1_CUT.default)(run.wind.head), (1 - ratio) * 20);
      if (inp.wet) cut += 5;
      v1 = Math.max(0.9 * sp.vr, sp.vr - cut);
    }

    if (inp.weightKg > m.mtow && m.mtow > 0) warnings.push('TOW exceeds the aircraft MTOW.');
    if (ratio > 1) warnings.push('RUNWAY TOO SHORT: required distance exceeds TORA.');
    else if (ratio > 0.9) warnings.push('Runway margin is very tight.');
    windWarnings(m, run.wind, warnings);
    if (inp.rwy.surface && ![1, 2].includes(inp.rwy.surface)) warnings.push('Unpaved runway: actual distance will be longer.');
    if (Number.isFinite(inp.cgMac) && (inp.cgMac < 8 || inp.cgMac > 42)) warnings.push(`CG ${inp.cgMac} % MAC is outside the usual range: check the load sheet.`);

    return {
      v1: v1 === null ? null : Math.round(v1),
      vr: Math.round(sp.vr),
      v2: sp.v2 === null ? null : Math.round(sp.v2),
      vfs: vfs === null ? null : Math.round(vfs),
      flaps: m.labels.to[inp.flapIndex],
      thrust: thrustText,
      thrustName,
      flexTempC: thrust.tempC,
      trim: takeoffTrim(m, inp.cgMac),
      rollM: run.roll,
      todM: run.tod,
      requiredM: run.todr,
      availableM: tora,
      ratio,
      headKt: run.wind.head,
      crossKt: run.wind.cross,
      pressureAltFt: run.pa,
      warnings,
    };
  }

  // --- Aterrizaje ------------------------------------------------------------

  const DECEL = {                 // m/s² por nivel de frenada (baja, media, máxima)
    jet: [1.7, 3.0, 4.5],
    turboprop: [1.5, 2.5, 3.5],
    piston: [1.0, 1.5, 2.2],
  };
  const WET_DECEL_MAX = 2.4;

  // Aterrizaje por familia. flaps: pérdida con cada posición de aterrizaje, 0 =
  // la VSO de Plane Maker, 1 = limpia (en el E195 la de FULL es algo menor). ga: posición
  // de flaps de despegue que se usa en la frustrada con cada una. vac: veces la
  // pérdida en esa posición. E-Jets: ajustado con un E195 a 39,3 t.
  const LANDING = {
    ejet: { flaps: [0.05, -0.09], ga: [1, 2], vac: 1.38 },
    default: { flaps: [0.15, 0], ga: [1, 1], vac: 1.2 },
  };

  function computeLanding(m, inp) {
    const warnings = [...m.warnings];
    const w = Math.sqrt(inp.weightKg / (m.mtow || inp.weightKg));
    const L = LANDING[m.fam] || LANDING.default;
    const vsLd = (m.vso + L.flaps[inp.flapIndex === 1 ? 1 : 0] * (m.vs - m.vso)) * w;
    const vref = 1.3 * vsLd;
    const wind = windComponents(inp.windDirTrue, inp.windKt, inp.rwy.headingTrue);
    // Ligeros: VREF + 10 kt, como en los manuales; transporte: +1/3 del viento de cara (5 a 15 kt).
    const add = m.cat === 'piston' ? 10 : Math.min(15, Math.max(5, wind.head / 3));
    const vapp = vref + add;

    // VAC: subida de aproximación (frustrada) con los flaps recogidos a la
    // posición de go-around; nunca por debajo de VREF.
    const gaIndex = L.ga[inp.flapIndex === 1 ? 1 : 0];
    const vac = m.cat === 'piston' ? null : Math.max(vref, L.vac * stallWithFlaps(m, gaIndex) * w);
    const vfs = finalSegmentSpeed(m, inp.weightKg);

    const pa = pressureAltitudeFt(inp.elevFt, inp.qnhHpa);
    const atm = atmosphere(pa, inp.oatC);
    const hw = factoredWind(wind.head) * KT;
    const appGs = Math.max(1, (vapp * KT) / Math.sqrt(atm.sigma) - hw);
    const tdGs = Math.max(1, ((vref - 3) * KT) / Math.sqrt(atm.sigma) - hw);

    // Desde 50 ft: tramo en el aire (senda de 3° y recogida), 2 s hasta frenar
    // del todo y la carrera frenando.
    const air = (15.24 / Math.tan(3 * Math.PI / 180)) * 0.75 + 1.5 * appGs;
    let decel = DECEL[m.cat][inp.brakeIndex ?? 1];
    if (inp.wet) decel = Math.min(decel, WET_DECEL_MAX * (m.cat === 'piston' ? 0.7 : 1));
    const roll = 2 * tdGs + (tdGs * tdGs) / (2 * decel);
    const actual = air + roll;
    const withMargin = actual * 1.15;
    const dispatch = actual * (inp.wet ? 1.92 : 1.67);
    const lda = inp.rwy.ldaM;
    const ratio = withMargin / lda;

    if (ratio > 1) warnings.push('RUNWAY TOO SHORT: factored landing distance exceeds LDA.');
    else if (ratio > 0.9) warnings.push('Runway margin is very tight.');
    windWarnings(m, wind, warnings);

    return {
      vref: Math.round(vref),
      vapp: Math.round(vapp),
      vac: vac === null ? null : Math.round(vac),
      vfs: vfs === null ? null : Math.round(vfs),
      flaps: m.labels.ldg[inp.flapIndex],
      gaFlaps: m.fam === 'ejet' ? m.labels.to[gaIndex] : null,
      brake: m.labels.brake[inp.brakeIndex ?? 1],
      actualM: actual,
      requiredM: withMargin,
      dispatchM: dispatch,
      availableM: lda,
      ratio,
      headKt: wind.head,
      crossKt: wind.cross,
      pressureAltFt: pa,
      warnings,
    };
  }

  function windWarnings(m, wind, out) {
    if (wind.head < -10) out.push(`Tailwind ${Math.round(-wind.head)} kt exceeds the usual 10 kt limit.`);
    const maxCross = { jet: 35, turboprop: 30, piston: 15 }[m.cat];
    if (Math.abs(wind.cross) > maxCross) out.push(`Crosswind ${Math.round(Math.abs(wind.cross))} kt exceeds the typical ${maxCross} kt limit.`);
  }

  // --- Combustible al aterrizar ----------------------------------------------

  function distanceNm(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
      Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
    return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  // Mide el consumo en crucero (kg por NM recorrida) por lo que baja el
  // combustible, así vale para cualquier avión. Se mide por distancia y no por
  // tiempo porque con el tiempo acelerado de X-Plane los kg/h salen hasta 16
  // veces más altos. Solo cuenta nivelado y cerca de la altitud más alta del
  // vuelo: subiendo, bajando o en la aproximación el gasto es muy distinto.
  function burnMeter() {
    const WINDOW_NM = 40, NOW_NM = 10, MIN_NM = 5;
    let last = null, steps = [], recent = [], aircraft = null, top = 0, level = 0, value = null, gs = 0;
    const reset = () => { steps = []; recent = []; value = null; top = 0; };
    const sum = (list, k) => list.reduce((t, x) => t + x[k], 0);
    // Se queda con los últimos `nm` recorridos.
    const push = (list, step, nm) => {
      list.push(step);
      while (list.length > 1 && sum(list, 'nm') - list[0].nm >= nm) list.shift();
    };
    return {
      add(s) {
        if (s.aircraft !== aircraft) { aircraft = s.aircraft; last = null; reset(); }
        if (!Number.isFinite(s.fuelKg) || !Number.isFinite(s.simTime)) return;
        if (!last) { last = s; return; }
        const dt = s.simTime - last.simTime;
        if (dt >= 0 && dt < 5) return;
        gs = s.gsKt;
        const used = last.fuelKg - s.fuelKg;
        const nm = distanceNm(last.lat, last.lon, s.lat, s.lon);
        if (s.onGround || dt < 0 || used < 0) reset();
        else if (dt < 30 && nm > 0) push(recent, { nm, used }, NOW_NM);
        if (!s.onGround && dt > 0 && dt < 30 && used >= 0 && nm > 0 && Math.abs(s.vsFpm) < 500 && Math.abs(last.vsFpm) < 500 &&
          Math.abs(s.elevFt - last.elevFt) < 500 && s.elevFt > 0.8 * top &&
          // Recién nivelado aún acelera, con mucho más empuje que en crucero.
          Math.abs(s.gsKt - last.gsKt) < 0.4 * dt) {
          // Otro nivel de crucero: se empieza a medir de nuevo.
          if (Math.abs(s.elevFt - level) > 1500) { steps = []; level = s.elevFt; }
          push(steps, { nm, used, gs: s.gsKt }, WINDOW_NM);
          if (sum(steps, 'nm') >= MIN_NM) {
            value = { kgNm: sum(steps, 'used') / sum(steps, 'nm'), gsKt: sum(steps, 'gs') / steps.length, elevFt: level };
          }
        }
        if (!s.onGround) top = Math.max(top, s.elevFt);
        // Solo era un tramo nivelado de la subida, no el crucero.
        if (value && s.elevFt > level + 3000) { steps = []; value = null; }
        last = s;
      },
      // { kgNm, gsKt, elevFt } en crucero y nowKgNm, el consumo de las últimas
      // 10 NM; null si aún no hay medida de crucero.
      cruise: () => value && { ...value, nowKgNm: sum(recent, 'used') / sum(recent, 'nm') },
      // kg por hora en vuelo nivelado y, mientras no se haya medido, el de ahora.
      // Sale de los kg por NM para que no lo multiplique el tiempo acelerado.
      kgPerHour() {
        if (value) return value.kgNm * value.gsKt;
        const nm = sum(recent, 'nm');
        return nm >= 2 ? sum(recent, 'used') / nm * gs : NaN;
      },
    };
  }

  // Lo que se gasta hasta el aeropuerto. Los últimos 20 NM van bajos, lentos y
  // con flaps: se cuentan a 150 kt con el consumo por hora del crucero. Antes, el
  // descenso va casi al ralentí; pero si ya se está bajando manda el consumo
  // reciente, porque una llegada larga y nivelada puede gastar como el crucero.
  // Comprobado con dos vuelos LEMD-LEBL de un E195.
  const ARRIVAL = { nm: 20, kt: 150 };
  const DESCENT = { nmPer1000ft: 3.5, toFt: 3000, share: 0.25 };
  // learned: lo que gastó este avión en sus vuelos grabados (flights.js). Si lo
  // hay, sustituye a la llegada supuesta; bajando, va dejando paso al consumo de
  // este vuelo según se acerca a la pista.
  function toGoKg(leftNm, elevFt, cruise, learned) {
    const idle = DESCENT.share * cruise.kgNm;
    const arrival = Math.min(leftNm, ARRIVAL.nm), before = leftNm - arrival;
    const arrivalKg = learned ? learnedToGo(learned, arrival) : arrival / ARRIVAL.kt * cruise.kgNm * cruise.gsKt;
    if (elevFt < 0.8 * cruise.elevFt) {
      const now = arrivalKg + before * Math.max(idle, cruise.nowKgNm || 0);
      const w = learned ? Math.min(1, leftNm / learned.arrival.nm) : 0;
      return w ? w * learnedToGo(learned, leftNm) + (1 - w) * now : now;
    }
    if (learned) return learnedToGo(learned, Math.min(leftNm, learned.arrival.nm)) + Math.max(0, leftNm - learned.arrival.nm) * cruise.kgNm;
    const descent = Math.min(before, Math.max(0, (elevFt - DESCENT.toFt) / 1000 * DESCENT.nmPer1000ft));
    return arrivalKg + descent * idle + (before - descent) * cruise.kgNm;
  }

  // Kg que faltaban por gastar a `nm` de la pista en los vuelos grabados.
  function learnedToGo(l, nm) {
    const i = Math.min(nm / l.stepNm, l.toGo.length - 1), n = Math.floor(i);
    return l.toGo[n] + (i - n) * ((l.toGo[n + 1] ?? l.toGo[n]) - l.toGo[n]);
  }

  // NM que se vuelan de verdad: la ruta del OFP no cuenta el rodeo de la llegada,
  // y los vuelos grabados sí. En LEMD-LEBL son 353 NM y la ruta dice 299.
  function flownRouteNm(l, routeNm, directNm) {
    return l && directNm > 0 ? Math.max(routeNm || 0, directNm + (l.extraNm || 0)) : routeNm;
  }

  // Combustible de despegue a toma en una ruta, según los vuelos grabados.
  function tripFromFlights(l, routeNm, directNm) {
    routeNm = flownRouteNm(l, routeNm, directNm);
    const ends = l.climb.nm + l.arrival.nm, endsKg = l.climb.kg + l.arrival.kg;
    return routeNm < ends ? endsKg * routeNm / ends : endsKg + (routeNm - ends) * l.cruiseKgNm;
  }

  // NM que quedan por la ruta del FMS (GET /api/route) hasta `dest`, o null si no
  // sirve: sin ruta, a otro aeropuerto o todavía sin la llegada metida, que en
  // vuelos cortos son muchas millas.
  function fmsLeftNm(route, lat, lon, dest) {
    const NEAR_NM = 3, ARRIVAL_NM = 15;
    if (!route || !dest || !(route.next >= 0)) return null;
    const away = route.legs.map((l) => (Number.isFinite(l.lat) && Number.isFinite(l.lon)
      ? distanceNm(l.lat, l.lon, dest.lat, dest.lon) : NaN));
    // Se cuenta hasta la pista: detrás van los puntos de la frustrada.
    let end = away.findIndex((d, i) => i >= route.next && d < NEAR_NM);
    if (end < 0) end = away.length - 1;
    if (!(away[end] < NEAR_NM)) return null;
    if (!away.some((d, i) => i > 0 && i < end && d < ARRIVAL_NM && d >= NEAR_NM)) return null;
    let nm = 0, at = { lat, lon };
    for (const l of route.legs.slice(route.next, end + 1)) {
      if (!Number.isFinite(l.lat) || !Number.isFinite(l.lon)) continue;
      nm += distanceNm(at.lat, at.lon, l.lat, l.lon);
      at = l;
    }
    return nm;
  }

  // Lo que falta por gastar hasta la cabecera: la distancia que queda, a 12 kt
  // constantes, más los minutos al ralentí de espera que escriba el piloto. `thr` es la
  // cabecera elegida; en línea recta se queda corto, y se añade un 40 %.
  // El consumo por minuto sale de los vuelos grabados o, sin ellos, del rodaje del
  // OFP. Sin cabecera cerca vale el rodaje del OFP tal cual. null si no se sabe.
  const TAXI = { kt: 12, detour: 1.4, onRunwayNm: 0.08, maxNm: 8, ofpMin: 20 };
  function taxiFuel({ lat, lon, thr, waitMin, learned, ofpKg, ofpMin }) {
    const rate = (...v) => v.find((x) => x > 0);
    const byOfp = ofpKg / (ofpMin > 0 ? ofpMin : TAXI.ofpMin);
    const move = rate(learned?.moveKgMin, learned?.idleKgMin, byOfp);
    const idle = rate(learned?.idleKgMin, move);
    const waitKg = Math.max(0, waitMin || 0) * (idle || 0);
    const direct = thr ? distanceNm(lat, lon, thr.lat, thr.lon) : NaN;
    if (!move || !(direct < TAXI.maxNm)) return ofpKg >= 0 ? { kg: ofpKg + waitKg, nm: NaN, source: 'ofp' } : null;
    const nm = direct < TAXI.onRunwayNm ? 0 : direct * TAXI.detour;
    const min = nm / TAXI.kt * 60;
    return { kg: min * move + waitKg, nm, min, kt: TAXI.kt, move, idle, source: move === byOfp ? 'ofpRate' : 'flown' };
  }

  // Combustible que quedará al aterrizar y de dónde sale el dato.
  // q: fuelKg, onGround, elevFt, destElevFt, distNm (en línea recta al destino),
  // cruise (de burnMeter), learned (de flights.js), tripKg y tripByPilot (si lo
  // ha escrito el piloto), taxiKg (de taxiFuel), gcNm y routeNm (del OFP: línea recta y ruta) y
  // flownNm y takeoffFuelKg (del plugin, desde el despegue). Con fmsNm (lo que
  // queda por la ruta del FMS) no hacen falta ni la ruta del OFP ni el rodeo medio.
  function landingFuel(q) {
    const at = (kg, source) => ({ kg: Math.max(0, kg), source, short: kg < 0 });
    // El TRIP FUEL que escribe el piloto manda. Antes de salir vale luego el del
    // plan, que es con lo que se decide el combustible; en el aire, primero lo que
    // gastó este avión en sus vuelos.
    const byFms = q.fmsNm > 0;
    const planNm = byFms ? q.fmsNm + (q.onGround ? 0 : q.flownNm || 0) : q.routeNm;
    const trip = (directNm) => {
      const routeNm = planNm > 0 ? planNm : directNm;
      if (q.learned && routeNm > 0 && !(q.tripKg > 0 && (q.tripByPilot || q.onGround))) return [tripFromFlights(q.learned, routeNm, byFms ? NaN : q.gcNm > 0 ? q.gcNm : q.onGround ? q.distNm : NaN), 'flown'];
      return [q.tripKg, 'plan'];
    };
    if (q.onGround) {
      if (q.distNm < 5) return at(q.fuelKg, 'arrived');
      let [tripKg, source] = trip(q.distNm * 1.1);
      if (source === 'flown') tripKg += q.learned.rollKg || 0;  // lo grabado empieza en el aire
      const taxiKg = [q.taxiKg, q.learned?.taxiKg].find((x) => Number.isFinite(x)) ?? 0;
      return tripKg > 0 ? at(q.fuelKg - taxiKg - tripKg, source) : at(q.fuelKg, 'none');
    }
    if (!Number.isFinite(q.distNm)) return at(q.fuelKg, 'none');
    // Lo que queda de ruta. En línea recta se queda corto: no cuenta el rodeo de
    // la llegada, que en LEMD-LEBL son más de 50 NM.
    const factor = q.gcNm > 0 && q.routeNm > q.gcNm ? q.routeNm / q.gcNm : q.gcNm > 0 ? 1 : 1.1;
    // Y si se va alto cerca del aeropuerto, falta al menos lo que cuesta bajar.
    const leftNm = Math.max(byFms ? Math.max(q.distNm, q.fmsNm) : q.routeNm > 0 && Number.isFinite(q.flownNm)
      ? Math.max(q.distNm, flownRouteNm(q.learned, q.routeNm, q.gcNm) - q.flownNm)
      : q.distNm * factor, (q.elevFt - (q.destElevFt || 0)) / 1000 * 3);
    if (q.cruise) return at(q.fuelKg - toGoKg(leftNm, q.elevFt, q.cruise, q.learned), 'measured');
    const [tripKg, source] = trip((q.flownNm || 0) + leftNm);
    if (tripKg > 0) {
      const byDistance = planNm > 0 ? tripKg * Math.min(1, leftNm / planNm) : NaN;
      // Subiendo se gasta mucho más por NM: mejor restar lo ya gastado.
      const burned = q.takeoffFuelKg - q.fuelKg;
      if (burned >= 0) return at(q.fuelKg - Math.max(tripKg - burned, (byDistance || 0) / 2), source);
      if (Number.isFinite(byDistance)) return at(q.fuelKg - byDistance, source);
    }
    return at(q.fuelKg, 'none');
  }

  // Aterrizar ahora mismo: cuánto pesa de más para el MLW, con cuánto combustible
  // ya se puede y cuánto se tarda en gastar lo que sobra.
  function landNow({ zfwKg, fuelKg, mlwKg, kgPerHour }) {
    if (!(mlwKg > 0) || !Number.isFinite(zfwKg + fuelKg)) return null;
    const overKg = zfwKg + fuelKg - mlwKg;
    return {
      overKg,
      maxFuelKg: mlwKg - zfwKg,  // negativo: ni con los depósitos vacíos
      minutes: overKg > 0 && kgPerHour > 100 ? overKg / kgPerHour * 60 : NaN,
    };
  }

  const api = {
    distanceNm, burnMeter, taxiFuel, landingFuel, landNow, tripFromFlights, fmsLeftNm,
    pressureAltitudeFt, isaTempC, atmosphere, windComponents, category, family,
    aircraftModel, computeTakeoff, computeLanding, thrustOptions, parseThrust, takeoffTrim,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EFBPerf = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
