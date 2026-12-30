// EFB Universal - lo que gasta de verdad un avión, sacado de sus vuelos grabados.
//
// El plugin guarda cada vuelo en un CSV (flight_log.cpp). Funciones puras:
// summary() resume uno y learn() junta los del mismo avión.

(function (root) {
  'use strict';

  const distanceNm = (root.EFBPerf || (typeof require === 'function' ? require('./perf.js') : null)).distanceNm;

  const STEP_NM = 5;       // resolución de la curva de llegada
  const MAX_FLIGHTS = 5;   // solo los últimos, por si el avión cambia
  const TAXI_KT = 35;      // más rápido en tierra es la carrera, no el rodaje

  function parse(csv) {
    const lines = csv.trim().split(/\r?\n/);
    const keys = lines[0].split(',');
    return lines.slice(1).map((l) => {
      const v = l.split(',');
      return Object.fromEntries(keys.map((k, i) => [k, v[i] === '' || v[i] === undefined ? NaN : Number(v[i])]));
    });
  }

  // Resumen de un vuelo completo, o null si no sirve: sin terminar, muy corto,
  // con repostaje en el aire o con el avión movido a otro sitio.
  function summary(csv) {
    const rows = parse(csv);
    const first = rows.findIndex((r) => r.on_ground === 0);
    let last = rows.length - 1;
    while (last > first && rows[last].on_ground !== 0) last--;
    if (first < 0 || last === rows.length - 1 || last - first < 10) return null;
    const air = rows.slice(first, last + 2);  // hasta la primera fila en tierra
    const end = air[air.length - 1];

    // Rodaje: lo gastado en tierra desde la última carga de combustible. Cargar
    // también puede ser quitar: ningún motor gasta un 3 % entre dos filas.
    const burned = (a, b) => b.fuel_kg <= a.fuel_kg && a.fuel_kg - b.fuel_kg < 0.03 * a.fuel_kg;
    let start = first;
    while (start > 0 && burned(rows[start - 1], rows[start])) start--;
    // La carrera, a plena potencia, gasta como siete minutos de rodaje: va aparte.
    // Empieza en la última parada (o fila lenta) antes de despegar.
    let roll = first;
    while (roll > start && rows[roll].gs_kt > TAXI_KT) roll--;
    for (let i = roll; i > start && rows[roll].time_s - rows[i].time_s < 30; i--) if (rows[i].gs_kt <= 1) { roll = i; break; }
    let off = last + 1;
    while (off < rows.length - 1 && rows[off].gs_kt > TAXI_KT) off++;
    // Kg y minutos rodando y parado con los motores en marcha. En la llegada, solo
    // los primeros 15 minutos: después el avión puede seguir encendido para nada.
    const ground = { move: { kg: 0, min: 0 }, idle: { kg: 0, min: 0 } };
    const add = (from, to) => {
      for (let i = from + 1; i <= to; i++) {
        const a = rows[i - 1], b = rows[i], min = (b.time_s - a.time_s) / 60;
        if (!burned(a, b) || a.fuel_kg - b.fuel_kg <= 0 || !(min > 0 && min < 1)) continue;
        const g = b.gs_kt > 1 ? ground.move : ground.idle;
        g.kg += a.fuel_kg - b.fuel_kg;
        g.min += min;
      }
    };
    add(start, roll);
    let stop = off;
    while (stop < rows.length - 1 && rows[stop + 1].time_s - rows[off].time_s < 900) stop++;
    add(off, stop);

    let flown = 0;
    air[0].nm = 0;
    for (let i = 1; i < air.length; i++) {
      const a = air[i - 1], b = air[i];
      const step = distanceNm(a.lat, a.lon, b.lat, b.lon);
      if (!(step < 30) || b.fuel_kg > a.fuel_kg + 20) return null;
      flown += step;
      b.nm = flown;
      // Tiempo acelerado: recorre más de lo que da su velocidad.
      b.fast = step > 1.5 * (a.gs_kt + b.gs_kt) / 2 * (b.time_s - a.time_s) / 3600 && step > 0.2;
    }
    if (flown < 50) return null;

    const top = Math.max(...air.map((r) => r.elev_ft));
    const high = air.map((r) => r.elev_ft > top - 1500);
    const toc = high.indexOf(true), tod = high.lastIndexOf(true);
    const between = (i, j) => ({ nm: air[j].nm - air[i].nm, kg: air[i].fuel_kg - air[j].fuel_kg });
    const cruise = between(toc, tod);

    // Lo que queda por gastar a cada distancia de la pista: 0, 5, 10… NM.
    const toGo = [];
    for (let i = air.length - 1, n = 0; i >= tod; i--) {
      while (flown - air[i].nm >= n * STEP_NM) { toGo.push(air[i].fuel_kg - end.fuel_kg); n++; }
    }
    return {
      // Lo que se vuela de más sobre la línea recta: salida, ruta y llegada.
      extraNm: flown - distanceNm(air[0].lat, air[0].lon, end.lat, end.lon),
      taxiKg: rows[start].fuel_kg - rows[roll].fuel_kg,
      rollKg: rows[roll].fuel_kg - rows[first].fuel_kg,
      ground,
      climb: between(0, toc),
      cruiseKgNm: cruise.nm >= 10 ? cruise.kg / cruise.nm : NaN,
      arrival: between(tod, air.length - 1),
      toGo,
      // Con el descenso acelerado el piloto automático no vuela la llegada igual.
      fastArrival: air.slice(tod + 1).some((r) => r.fast),
    };
  }

  // Junta resúmenes, del más nuevo al más viejo. null si ninguno sirve.
  function learn(list) {
    const used = list.filter((f) => f && !f.fastArrival && Number.isFinite(f.cruiseKgNm)).slice(0, MAX_FLIGHTS);
    if (!used.length) return null;
    const mean = (get) => used.reduce((t, f) => t + get(f), 0) / used.length;
    // Un vuelo con la llegada más corta aún iba en crucero a esa distancia.
    const at = (f, n) => (n < f.toGo.length ? f.toGo[n] : f.arrival.kg + Math.max(0, n * STEP_NM - f.arrival.nm) * f.cruiseKgNm);
    const steps = Math.max(...used.map((f) => f.toGo.length));
    // Kg por minuto entre todos: hay vuelos que casi no ruedan.
    const rate = (k) => {
      const min = used.reduce((t, f) => t + f.ground[k].min, 0);
      return min >= 1 ? used.reduce((t, f) => t + f.ground[k].kg, 0) / min : NaN;
    };
    return {
      count: used.length,
      climb: { nm: mean((f) => f.climb.nm), kg: mean((f) => f.climb.kg) },
      extraNm: mean((f) => f.extraNm),
      taxiKg: mean((f) => f.taxiKg),
      rollKg: mean((f) => f.rollKg),
      moveKgMin: rate('move'),
      idleKgMin: rate('idle'),
      cruiseKgNm: mean((f) => f.cruiseKgNm),
      arrival: { nm: mean((f) => f.arrival.nm), kg: mean((f) => f.arrival.kg) },
      stepNm: STEP_NM,
      toGo: Array.from({ length: steps }, (_, n) => mean((f) => at(f, n))),
    };
  }

  const api = { summary, learn };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EFBFlights = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
