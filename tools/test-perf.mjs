#!/usr/bin/env node
// Comprobaciones básicas del cálculo de performance (web/perf.js).
//   node tools/test-perf.mjs

import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const P = createRequire(import.meta.url)('../web/perf.js');

const a332 = { vso: 108, vs: 135, mtowKg: 242000, engines: 2, engineType: 5, maxThrust: 316000 };
const c172 = { vso: 40, vs: 48, mtowKg: 1111, engines: 1, engineType: 0, maxPower: 119000 };
const env = { elevFt: 0, qnhHpa: 1013.25, oatC: 15, windDirTrue: 0, windKt: 0, wet: false };
const rwy = (len) => ({ headingTrue: 0, toraM: len, ldaM: len, surface: 1 });

const F = createRequire(import.meta.url)('../web/fms.js');
const V = createRequire(import.meta.url)('../web/flights.js');
const M = createRequire(import.meta.url)('../web/mlw.js');

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok - ${name}`); };

test('altitud de presión y atmósfera ISA', () => {
  assert.equal(P.pressureAltitudeFt(0, 1013.25), 0);
  assert.ok(Math.abs(P.pressureAltitudeFt(0, 1003.25) - 270) < 1);
  assert.ok(Math.abs(P.atmosphere(0, 15).sigma - 1) < 1e-9);
  assert.ok(P.atmosphere(5000, 5).sigma < 0.9);
});

test('componentes de viento', () => {
  const w = P.windComponents(90, 20, 0);
  assert.ok(Math.abs(w.head) < 1e-9 && Math.abs(w.cross - 20) < 1e-9);
  assert.ok(P.windComponents(180, 10, 0).head < -9.99);
});

test('categoría y familia', () => {
  assert.equal(P.category(5, 200000), 'jet');
  assert.equal(P.category(0, 1000), 'piston');
  assert.equal(P.family('A332'), 'airbus');
  assert.equal(P.family('B738'), 'b737');
  assert.equal(P.family('C172'), 'generic');
  assert.equal(P.family('E195'), 'ejet');
  assert.equal(P.family('E75L'), 'ejet');
});

test('despegue A330: V1 ≤ VR ≤ V2 y FLEX en pista larga', () => {
  const m = P.aircraftModel(a332, 'A332');
  const r = P.computeTakeoff(m, { ...env, weightKg: 209000, rwy: rwy(4000), flapIndex: 1, thrustMode: 'auto' });
  assert.ok(r.v1 <= r.vr && r.vr <= r.v2, JSON.stringify(r));
  assert.ok(r.flexTempC > 30, `FLEX ${r.flexTempC}`);
  assert.ok(r.requiredM <= 4000);
});

test('despegue: más peso, más pista; más altitud, más pista', () => {
  const m = P.aircraftModel(a332, 'A332');
  const base = { ...env, rwy: rwy(5000), flapIndex: 1, thrustMode: 'toga' };
  const light = P.computeTakeoff(m, { ...base, weightKg: 180000 });
  const heavy = P.computeTakeoff(m, { ...base, weightKg: 240000 });
  const high = P.computeTakeoff(m, { ...base, weightKg: 180000, elevFt: 6000 });
  assert.ok(heavy.requiredM > light.requiredM);
  assert.ok(heavy.vr > light.vr);
  assert.ok(high.requiredM > light.requiredM);
});

test('despegue: pista corta avisa y no da FLEX', () => {
  const m = P.aircraftModel(a332, 'A332');
  const r = P.computeTakeoff(m, { ...env, weightKg: 240000, rwy: rwy(1500), flapIndex: 1, thrustMode: 'auto' });
  assert.equal(r.flexTempC, null);
  assert.ok(r.ratio > 1 && r.warnings.some((w) => w.startsWith('RUNWAY TOO SHORT')));
});

test('aterrizaje: VAPP ≥ VREF + 5 y la pista mojada alarga', () => {
  const m = P.aircraftModel(a332, 'A332');
  const base = { ...env, weightKg: 180000, rwy: rwy(3000), flapIndex: 1, brakeIndex: 2 };
  const dry = P.computeLanding(m, base);
  const wet = P.computeLanding(m, { ...base, wet: true });
  assert.ok(dry.vapp >= dry.vref + 5);
  assert.ok(wet.actualM > dry.actualM);
});

test('avioneta: sin V1/V2 y distancias del orden del manual', () => {
  const m = P.aircraftModel(c172, 'C172');
  const t = P.computeTakeoff(m, { ...env, weightKg: 1111, rwy: rwy(800), flapIndex: 0, thrustMode: 'auto' });
  assert.equal(t.v1, null);
  assert.equal(t.v2, null);
  assert.ok(t.rollM > 150 && t.rollM < 400, `carrera ${t.rollM}`);
  const l = P.computeLanding(m, { ...env, weightKg: 1111, rwy: rwy(800), flapIndex: 1, brakeIndex: 2 });
  assert.ok(l.actualM > 250 && l.actualM < 600, `aterrizaje ${l.actualM}`);
});

test('empuje con nombres de cabina', () => {
  const a = P.aircraftModel(a332, 'A332');
  assert.deepEqual(P.thrustOptions(a).map((o) => o.label), ['FLEX', 'TOGA']);
  const b = P.aircraftModel({ ...a332, mtowKg: 79000, maxThrust: 121000 }, 'B738');
  assert.deepEqual(P.thrustOptions(b).map((o) => o.label), ['TO + ATM', 'TO-1 + ATM', 'TO-2 + ATM', 'TO', 'TO-1', 'TO-2']);
  assert.deepEqual(P.thrustOptions(P.aircraftModel(c172, 'C172')).map((o) => o.label), ['MAX PWR']);
  assert.deepEqual(P.parseThrust('auto'), { rating: 0, flex: true });
  assert.deepEqual(P.parseThrust('toga'), { rating: 0, flex: false });
  assert.deepEqual(P.parseThrust('2f'), { rating: 2, flex: true });
  const base = { ...env, weightKg: 70000, rwy: rwy(3500), flapIndex: 1 };
  const to = P.computeTakeoff(b, { ...base, thrustMode: '0' });
  const to2 = P.computeTakeoff(b, { ...base, thrustMode: '2' });
  assert.equal(to.thrust, 'TO');
  assert.equal(to2.thrust, 'TO-2');
  assert.ok(to2.requiredM > to.requiredM);
  assert.match(P.computeTakeoff(b, { ...base, thrustMode: '1f' }).thrust, /^TO-1 \+ ATM \d+ °C$/);
  assert.match(P.computeTakeoff(a, { ...env, weightKg: 200000, rwy: rwy(4000), flapIndex: 1, thrustMode: '0f' }).thrust, /^FLEX \d+ °C$/);
});

test('centro de gravedad: trim y velocidades', () => {
  const a = P.aircraftModel(a332, 'A332');
  const base = { ...env, weightKg: 200000, rwy: rwy(4000), flapIndex: 1, thrustMode: '0' };
  const fwd = P.computeTakeoff(a, { ...base, cgMac: 15 });
  const aft = P.computeTakeoff(a, { ...base, cgMac: 35 });
  assert.equal(fwd.trim.name, 'THS');
  assert.match(fwd.trim.value, /UP$/);
  assert.match(aft.trim.value, /DN$/);
  assert.ok(fwd.v2 >= aft.v2);
  assert.equal(P.computeTakeoff(a, base).trim, null);
  const b = P.aircraftModel({ ...a332, mtowKg: 79000, maxThrust: 121000 }, 'B738');
  const t = P.takeoffTrim(b, 20);
  assert.equal(t.name, 'STAB TRIM');
  assert.ok(Number(t.value) > 4 && Number(t.value) < 7);
  assert.ok(P.computeTakeoff(a, { ...base, cgMac: 50 }).warnings.some((w) => w.startsWith('CG')));
});

test('VFS: por encima de V2 y sube con el peso', () => {
  const at = (acf, icao, kg) => P.computeTakeoff(P.aircraftModel(acf, icao), { ...env, weightKg: kg, rwy: rwy(4000), flapIndex: 1, thrustMode: '0' });
  // E195 a 43,1 t: 195 kt.
  const e = at({ ...a332, vs: 150, vso: 120, mtowKg: 52290, maxThrust: 82000 }, 'E195', 43090);
  assert.ok(Math.abs(e.vfs - 195) <= 2, String(e.vfs));
  assert.ok(at(a332, 'A332', 230000).vfs > at(a332, 'A332', 180000).vfs);
  assert.ok(e.vfs > e.v2);
  assert.equal(at(c172, 'C172', 1000).vfs, null);
  const l = P.computeLanding(P.aircraftModel(a332, 'A332'), { ...env, weightKg: 170000, rwy: rwy(4000), flapIndex: 1, brakeIndex: 1 });
  assert.ok(l.vac >= l.vref && l.vfs > l.vac);
});

test('E195: V de aterrizaje a menos de 2 kt de los datos de referencia', () => {
  const m = P.aircraftModel({ ...a332, vs: 160, vso: 110, mtowKg: 52290, maxThrust: 82000 }, 'E195');
  for (const [flapIndex, ga, want] of [[0, '2', [127, 132, 155, 186]], [1, '4', [119, 124, 137, 186]]]) {
    const r = P.computeLanding(m, { oatC: 15, qnhHpa: 1026, windDirTrue: 290, windKt: 4, elevFt: 13, wet: false,
      weightKg: 39303, flapIndex, brakeIndex: 1, rwy: rwy(3353) });
    const got = [r.vref, r.vapp, r.vac, r.vfs];
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 2, `${got} / ${want}`));
    assert.equal(r.gaFlaps, ga);
  }
});

test('E195: V de despegue a menos de 2 kt de los datos de referencia', () => {
  const m = P.aircraftModel({ ...a332, vs: 160, vso: 110, mtowKg: 52290, maxThrust: 82000 }, 'E195');
  const near = (kg, flapIndex, cgMac, want, windDirTrue = 180, windKt = 3) => {
    const r = P.computeTakeoff(m, { oatC: 11, qnhHpa: 1030, windDirTrue, windKt, elevFt: 1998, wet: false,
      weightKg: kg, cgMac, flapIndex, thrustMode: '0', rwy: rwy(3497) });
    const got = [r.v1, r.vr, r.v2, r.vfs];
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) <= 2, `${got} / ${want}`));
  };
  near(43090, 0, 24.9, [135, 140, 144, 195]);
  near(41339, 1, 25.5, [127, 132, 137, 190]);
  near(41339, 2, 25.5, [114, 117, 123, 190]);
  // El mismo despegue con 10 kt de cara (V1 = VR) y con 3 de cola.
  near(45160, 1, 25.0, [140, 140, 143, 199], 0, 10);
  near(45160, 1, 25.0, [136, 140, 143, 199]);
  near(45137, 1, 24.6, [138, 140, 143, 199], 40, 2);
  const flex = P.computeTakeoff(m, { oatC: 11, qnhHpa: 1026, windDirTrue: 40, windKt: 2, elevFt: 1998, wet: false,
    weightKg: 44956, cgMac: 25, flapIndex: 1, thrustMode: '0f', rwy: rwy(3500) });
  assert.equal(flex.flexTempC, 41);
});

test('combustible al aterrizar', () => {
  // El vuelo grabado el 23/12/2026: E195 LEMD-LEBL. Despegó con 4564 kg y tocó con 2820.
  const ofp = { tripKg: 1989, taxiKg: 181, gcNm: 261, routeNm: 321 };
  const ground = { ...ofp, fuelKg: 4652, onGround: true, elevFt: 1998, distNm: 261, cruise: null };
  assert.equal(P.landingFuel(ground).kg, 2482);
  assert.equal(P.landingFuel({ ...ground, distNm: 1 }).kg, 4652);      // ya ha llegado
  assert.equal(P.landingFuel({ ...ground, tripKg: NaN }).source, 'none');
  const air = { ...ofp, onGround: false, takeoffFuelKg: 4564 };
  const near = (q, want) => {
    const r = P.landingFuel({ ...air, ...q });
    assert.equal(r.source, 'measured');
    assert.ok(Math.abs(r.kg - want) < 150, `${r.kg} / ${want}`);
  };
  near({ fuelKg: 3498, elevFt: 29735, distNm: 175, flownNm: 106, cruise: { kgNm: 4.33, gsKt: 440, elevFt: 29700, nowKgNm: 4.3 } }, 2820);
  near({ fuelKg: 3034, elevFt: 15609, distNm: 36, flownNm: 261, cruise: { kgNm: 4.32, gsKt: 440, elevFt: 29700, nowKgNm: 0.4 } }, 2820);
  // El del 24/12/2026: llegada larga, a 150 kt y casi nivelada desde 55 NM. Tocó
  // con 1910 kg. En crucero no se puede saber, pero bajando se tiene que acercar.
  const long = (q, cruise) => P.landingFuel({ ...ofp, onGround: false, takeoffFuelKg: 4575, ...q,
    cruise: { kgNm: 4.78, gsKt: 390, elevFt: 25600, ...cruise } }).kg;
  assert.ok(long({ fuelKg: 3043, elevFt: 25501, distNm: 77, flownNm: 199 }, { nowKgNm: 4.8 }) > 2500);
  assert.ok(long({ fuelKg: 2873, elevFt: 15269, distNm: 42, flownNm: 244 }, { nowKgNm: 7.1 }) < 2300);
  assert.ok(long({ fuelKg: 2318, elevFt: 3168, distNm: 23, flownNm: 320 }, { nowKgNm: 13.5 }) < 2060);
  // Alto y casi encima del aeropuerto: falta lo que cuesta bajar.
  assert.ok(long({ fuelKg: 2873, elevFt: 15269, distNm: 6, flownNm: 330 }, { nowKgNm: 1 }) < 2873 - 200);
  // Subiendo, aún sin medir: lo que queda del TRIP FUEL, no una parte por distancia.
  const climb = P.landingFuel({ ...air, fuelKg: 4090, elevFt: 16718, distNm: 250, flownNm: 20, cruise: null });
  assert.equal(climb.source, 'plan');
  assert.equal(climb.kg, 2575);
  // Sin OFP ni TRIP FUEL también vale en cuanto hay medida.
  const free = { onGround: false, fuelKg: 3498, elevFt: 29735, distNm: 175, tripKg: NaN };
  assert.equal(P.landingFuel({ ...free, cruise: null }).source, 'none');
  assert.ok(Math.abs(P.landingFuel({ ...free, cruise: { kgNm: 4.33, gsKt: 440, elevFt: 29700 } }).kg - 2820) < 150);
  assert.ok(P.landingFuel({ ...free, fuelKg: 300, cruise: { kgNm: 4.33, gsKt: 440, elevFt: 29700 } }).short);
  assert.ok(Math.abs(P.distanceNm(40.4936, -3.5668, 41.2971, 2.0785) - 260) < 5);
});

test('medidor de consumo: kg por NM en crucero, también con el tiempo acelerado', () => {
  const b = P.burnMeter();
  let t = 0, fuel = 5000, lat = 40, elev = 2000;
  // `accel`: X-Plane acelera el vuelo, pero simTime sigue el tiempo real.
  const run = (secs, kgNm, o = {}) => {
    const { vs = 0, gs = 440, accel = 1, paused = false, ground = false } = o;
    for (let i = 0; i < secs; i++) {
      t++;
      if (!paused) {
        const nm = gs * accel / 3600;
        fuel -= kgNm * nm; lat += nm / 60.04; elev += vs * accel / 60;
      }
      b.add({ aircraft: 'E195', simTime: t, fuelKg: fuel, lat, lon: 0, vsFpm: vs, elevFt: elev, gsKt: gs, onGround: ground });
    }
  };
  const near = (want) => assert.ok(Math.abs(b.cruise()?.kgNm - want) < 0.05, `${b.cruise()?.kgNm} / ${want}`);
  run(60, 13, { vs: 2000 });
  assert.equal(b.cruise(), null);
  run(120, 9);                          // nivelado a mitad de la subida
  near(9);
  run(720, 13, { vs: 2200 });
  assert.equal(b.cruise(), null);
  for (let gs = 340; gs < 440; gs++) run(1, 8, { gs });  // recién nivelado, acelerando
  assert.equal(b.cruise(), null);
  run(120, 4.3);
  near(4.3);
  run(120, 4.3, { accel: 16 });
  near(4.3);
  run(400, 0, { paused: true });
  run(300, 2, { vs: -1800 });           // el descenso y la aproximación no cuentan
  run(200, 9, { gs: 200 });
  near(4.3);
  assert.ok(Math.abs(b.cruise().nowKgNm - 9) < 0.1, String(b.cruise().nowKgNm));
  fuel += 1000; run(10, 0);             // repostaje
  assert.equal(b.cruise(), null);
});

// Un vuelo grabado hacia el norte: subida de 40 NM, crucero de 100 y llegada de
// 100, con una fila cada 5 s. `accel` acelera el tiempo desde la NM `from`.
function flightCsv({ accel = 1, from = 0, cut = 0, crlf = false } = {}) {
  const rows = ['time_s,lat,lon,elev_ft,ias_kt,gs_kt,vs_fpm,fuel_kg,weight_kg,on_ground,flaps,gear'];
  const row = (t, nm, elev, gs, fuel, ground) => rows.push([t, 40 + nm / 60.04, 0, elev, gs, gs, 0, fuel, 40000, ground, '', ''].join());
  let t = 0, nm = 0, fuel = 5000;
  for (; t < 50; t += 5) row(t, 0, 0, 0, fuel, 1);
  while (nm < 240) {
    const gs = nm < 200 ? 400 : 150, step = gs * 5 / 3600 * (nm >= from ? accel : 1);
    const elev = nm < 40 ? nm * 750 : nm < 140 ? 30000 : (240 - nm) * 300;
    row(t, nm, Math.round(elev), gs, fuel.toFixed(1), 0);
    fuel -= step * (nm < 40 ? 20 : nm < 140 ? 5 : nm < 200 ? 2 : 12);
    nm += step; t += 5;
  }
  for (let i = 0; i < 10; i++, t += 5) row(t, 240, 0, 0, fuel.toFixed(1), 1);
  return rows.slice(0, cut ? -cut : undefined).join(crlf ? '\r\n' : '\n') + '\n';
}

test('vuelos grabados: subida, crucero y llegada', () => {
  const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} / ${b}`);
  const f = V.summary(flightCsv({ crlf: true }));
  near(f.cruiseKgNm, 5, 0.2);
  near(f.arrival.nm, 95, 2);             // desde 1500 ft por debajo del crucero
  near(f.arrival.kg, 40 * 12 + 55 * 2, 15);
  near(f.toGo[4], 20 * 12, 15);          // a 20 NM
  assert.equal(f.fastArrival, false);
  // Antes de rodar se quita combustible: no cuenta como gastado.
  const [head, ...rows] = flightCsv().split('\n');
  const parked = rows.slice(0, 5).map((r) => r.replace(',5000,', ',6550,'));
  const taxi = V.summary([head, ...rows].join('\n')).taxiKg;
  assert.ok(parked[0].includes(',6550,'), parked[0]);
  assert.equal(V.summary([head, ...parked, ...rows.slice(5)].join('\n')).taxiKg, taxi);
  assert.equal(V.summary(flightCsv({ cut: 20 })), null);    // sin aterrizar
  assert.equal(V.summary('time_s,lat\n'), null);
  // El crucero acelerado vale; la llegada acelerada no.
  assert.equal(V.summary(flightCsv({ accel: 8, from: 60 })).fastArrival, true);
  assert.equal(V.learn([V.summary(flightCsv({ accel: 8, from: 60 })), null]), null);
  const l = V.learn([f, null, V.summary(flightCsv())]);
  assert.equal(l.count, 2);
  near(P.tripFromFlights(l, 240), 40 * 20 + 100 * 5 + 60 * 2 + 40 * 12, 40);
  near(P.tripFromFlights(l, 340) - P.tripFromFlights(l, 240), 500, 25);
  // Vuelos que dan 90 NM de rodeo: cuentan aunque la ruta del OFP no los tenga.
  near(l.extraNm, 0, 1);
  const wide = { ...l, extraNm: 90 };
  near(P.tripFromFlights(wide, 280, 250) - P.tripFromFlights(l, 280, 250), 60 * 5, 25);
  assert.equal(P.tripFromFlights(wide, 900, 800), P.tripFromFlights(l, 900, 800));
});

test('rodaje: lo que falta hasta la cabecera, sin contar la carrera', () => {
  const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} / ${b}`);
  // Delante del vuelo: 4 min rodando a 10 kg/min, 2 parado a 6, y la carrera.
  const [head, ...rows] = flightCsv().trimEnd().split('\n');
  const pre = [];
  let fuel = 5120;
  const row = (t, gs) => pre.push([t, 40, 0, 0, gs, gs, 0, fuel.toFixed(1), 40000, 1, '', ''].join());
  for (let t = -400; t < -160; t += 5) { row(t, 15); fuel -= 10 / 12; }
  for (let t = -160; t < -40; t += 5) { row(t, 0); fuel -= 6 / 12; }
  for (let t = -40; t < 0; t += 5) { row(t, (t + 40) * 3); fuel -= 60 / 8; }
  const f = V.summary([head, ...pre, ...rows.slice(10)].join('\n'));
  near(f.taxiKg, 52, 2);
  near(f.rollKg, 68, 3);
  const learned = V.learn([f]);
  near(learned.moveKgMin, 10, 0.5);
  near(learned.idleKgMin, 6, 0.5);

  const thr = { lat: 40.5, lon: -3.56 }, at = (km) => ({ lat: 40.5 - km / 111.2, lon: -3.56, thr });
  // 2 km en línea recta son 2.8 (1.5 NM) rodando, a 12 kt: 7.6 min.
  near(P.taxiFuel({ ...at(2), learned }).kg, 76, 4);
  near(P.taxiFuel({ ...at(2), learned, waitMin: 5 }).kg - P.taxiFuel({ ...at(2), learned }).kg, 30, 3);
  assert.deepEqual([P.taxiFuel({ ...at(0.05), learned }).kg, P.taxiFuel({ ...at(0.05), learned }).nm], [0, 0]);
  // Sin vuelos, el consumo por minuto del OFP; lejos o sin cabecera, su rodaje.
  near(P.taxiFuel({ ...at(2), ofpKg: 181 }).kg, 68, 2);
  assert.deepEqual([P.taxiFuel({ ...at(200), learned, ofpKg: 181 }).kg, P.taxiFuel({ lat: 40, lon: 0, ofpKg: 181 }).source], [181, 'ofp']);
  assert.equal(P.taxiFuel({ lat: 40, lon: 0, thr: { name: '36R' }, learned }), null);

  // La carrera se suma a lo volado, que empieza en el aire.
  const q = { fuelKg: 5000, onGround: true, distNm: 235, routeNm: 240, gcNm: 235, learned, taxiKg: 40, cruise: null };
  near(P.landingFuel(q).kg, 5000 - 40 - learned.rollKg - P.tripFromFlights(learned, 240, 235), 0.01);
});

test('combustible al aterrizar con vuelos grabados', () => {
  const learned = V.learn([V.summary(flightCsv())]);
  const trip = P.tripFromFlights(learned, 240);
  const q = { fuelKg: 5000, onGround: true, elevFt: 0, distNm: 235, routeNm: 240, gcNm: 235, tripKg: 1200, taxiKg: 0, learned, cruise: null };
  // En tierra manda el plan, y sin plan los vuelos. En el aire, al revés.
  assert.deepEqual([P.landingFuel(q).source, P.landingFuel(q).kg], ['plan', 3800]);
  assert.deepEqual([P.landingFuel({ ...q, tripKg: NaN }).source, Math.round(P.landingFuel({ ...q, tripKg: NaN }).kg)], ['flown', Math.round(5000 - trip)]);
  assert.equal(P.landingFuel({ ...q, onGround: false, elevFt: 9000, flownNm: 15, takeoffFuelKg: 5000, fuelKg: 4700 }).source, 'flown');
  // El TRIP FUEL escrito a mano manda siempre.
  assert.equal(P.landingFuel({ ...q, tripByPilot: true }).kg, 3800);
  assert.equal(P.landingFuel({ ...q, tripKg: NaN, tripByPilot: true }).source, 'flown');
  // En crucero y bajando, el mismo vuelo se predice a sí mismo.
  const end = 5000 - (40 * 20 + 100 * 5 + 60 * 2 + 40 * 12);
  const air = { ...q, onGround: false, takeoffFuelKg: 5000, cruise: { kgNm: 5, gsKt: 400, elevFt: 30000, nowKgNm: 5 } };
  const at = (o) => P.landingFuel({ ...air, ...o }).kg;
  assert.ok(Math.abs(at({ fuelKg: 5000 - 800 - 250, elevFt: 30000, distNm: 150, flownNm: 90 }) - end) < 60);
  assert.ok(Math.abs(at({ fuelKg: end + 480 + 40, elevFt: 18000, distNm: 60, flownNm: 180, cruise: { ...air.cruise, nowKgNm: 2 } }) - end) < 120);
});

test('millas que quedan por la ruta del FMS', () => {
  const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} / ${b}`);
  const leg = (id, nmN, nmE) => ({ id, lat: 40 + nmN / 60.04, lon: nmE / (60.04 * Math.cos(40 * Math.PI / 180)) });
  const dest = { lat: 40, lon: 0 };
  // Llega por el oeste, da la vuelta por el este y aterriza; detrás, la frustrada.
  const legs = [leg('ORIG', 0, -200), leg('FIX', 0, -100), { id: 'VECT', lat: null, lon: null }, leg('ABEAM', 8, 0), leg('BASE', 8, 12), leg('RW', 0, 1), leg('MISS', 0, -20)];
  const left = (next, o) => P.fmsLeftNm({ next, legs }, 40, -150 / (60.04 * Math.cos(40 * Math.PI / 180)), { ...dest, ...o });
  near(left(1), 50 + Math.hypot(100, 8) + 12 + Math.hypot(8, 11), 1);
  assert.equal(left(1, { lat: 45 }), null);               // otro aeropuerto
  assert.equal(left(-1), null);
  assert.equal(P.fmsLeftNm(null, 40, 0, dest), null);
  assert.equal(P.fmsLeftNm({ next: 1, legs: [legs[0], legs[1], leg('DEST', 0, 0)] }, 40, -2, dest), null);  // sin la llegada
  // Con la ruta del FMS manda esa distancia, más corta o más larga que la media.
  const learned = V.learn([V.summary(flightCsv())]);
  const q = { fuelKg: 5000, onGround: true, elevFt: 0, distNm: 235, routeNm: 240, gcNm: 235, tripKg: NaN, learned, cruise: null };
  const base = P.landingFuel(q).kg;
  near(base - P.landingFuel({ ...q, fmsNm: 270 }).kg, 150, 10);
  const air = { ...q, onGround: false, fuelKg: 4000, elevFt: 30000, distNm: 135, flownNm: 100, takeoffFuelKg: 5000, cruise: { kgNm: 5, gsKt: 400, elevFt: 30000, nowKgNm: 5 } };
  near(P.landingFuel({ ...air, fmsNm: 140 }).kg - P.landingFuel({ ...air, fmsNm: 190 }).kg, 250, 10);
});

test('MLW: lista oficial y la del piloto', () => {
  const list = M.parse(readFileSync(new URL('../web/mlw.csv', import.meta.url), 'utf8'));
  assert.deepEqual(list.bad, []);
  assert.ok(Object.keys(list.types).length > 150);
  for (const [icao, variants] of Object.entries(list.types)) for (const v of variants) {
    assert.ok(v.model && v.source && (v.mtow === 0 || v.mlw > 0.6 * v.mtow), icao);
  }
  const kg = (icao, mtow, own) => M.find(icao, mtow, list, own)?.kg;
  assert.equal(kg('E195', 52290), 45800);               // AR
  assert.equal(kg('E195', 50790), 45000);               // LR
  assert.equal(kg('A333', 233000), 187000);
  assert.equal(kg('B739', 85139), 71350);
  assert.equal(kg('b738 ', 79016), 66361);
  assert.equal(kg('C172', 1156.6), 1157);               // igual que el MTOW
  assert.equal(kg('E195', 80000), undefined);           // otro avión con ese código
  assert.equal(kg('ZZZZ', 50000), undefined);
  // Lo que añade el piloto, tal como lo dejan el Bloc de notas y Excel.
  const own = M.parse('\uFEFF# notas;;;;\r\nICAO;MODELO;MTOW;MLW;FUENTE\r\nzzzz;Mi avión;;45.800;\r\n"E195";"E195 propio";52290;45000 kg;Manual;\r\n;;;;\r\nMALA;x;1000;2000;\r\nMALA;x;1000;;');
  assert.deepEqual(own.bad, [6, 7]);
  assert.equal(kg('ZZZZ', 50000, own), 45800);
  assert.deepEqual(M.find('E195', 52290, list, own), { kg: 45000, model: 'E195 propio', source: 'Manual', own: true });
  assert.equal(kg('A333', 233000, own), 187000);
});

test('aterrizar ahora: lo que sobra para el MLW', () => {
  const over = P.landNow({ zfwKg: 42000, fuelKg: 6000, mlwKg: 45800, kgPerHour: 2200 });
  assert.deepEqual([over.overKg, over.maxFuelKg, Math.round(over.minutes)], [2200, 3800, 60]);
  assert.ok(Number.isNaN(P.landNow({ zfwKg: 40000, fuelKg: 2000, mlwKg: 45800, kgPerHour: 2200 }).minutes));
  assert.equal(P.landNow({ zfwKg: 40000, fuelKg: 2000, mlwKg: NaN }), null);
});

test('FMS: páginas por familia, pesos y marcas', () => {
  const to = { icao: 'LEMD', rwy: '36R', zfwKg: 39337, fuelKg: 4880, weightKg: 44217, qnhHpa: 1020, oatC: 8, windDir: 0, windKt: 2, cg: NaN,
    r: { flaps: '2', thrustName: 'TO-1 + FLEX', flexTempC: 57, v1: 138, vr: 143, v2: 147, vfs: 197, trim: null } };
  const x = { fam: 'ejet', ofp: null, to, ldg: null, unit: 'kg', qnh: (v) => `${v} hPa` };
  const s = F.sections(x);
  assert.deepEqual(s.map((p) => p.title), ['RTE', 'PERF INIT', 'TAKEOFF', 'LANDING']);
  assert.equal(s[0].rows.length, 0);
  assert.ok(s[0].missing && s[3].missing);
  assert.equal(s[1].rows[0].value, '39337');
  assert.deepEqual(s[2].rows.map((r) => r.label), ['RWY', 'WIND', 'OAT', 'QNH', 'FLAPS', 'THRUST', 'TEMP SELECT', 'V1', 'VR', 'V2', 'VFS']);
  assert.equal(s[2].rows[1].value, '360/02');
  assert.equal(s[2].rows[3].value, '1020 hPa');
  const rated = F.sections({ ...x, fam: 'airbus', to: { ...to, cg: 24.9, r: { ...to.r, flexTempC: null } } })[2].rows.map((r) => r.label);
  assert.ok(rated.includes('C.G.') && !rated.some((l) => l.includes('TEMP')));
  assert.ok(F.sections({ ...x, fam: 'airbus' })[2].rows.some((r) => r.label === 'FLEX TO TEMP'));
  assert.equal(F.sections({ ...x, fam: 'airbus' })[1].rows[0].value, '39.3');
  const fuel = s[1].rows[1];
  assert.equal(F.markState(undefined, fuel), '');
  assert.equal(F.markState(fuel, { ...fuel, num: 4850, value: '4850' }), 'done');
  assert.equal(F.markState(fuel, { ...fuel, num: 4500, value: '4500' }), 'changed');
  const v1 = s[2].rows.find((r) => r.label === 'V1');
  assert.equal(F.markState(v1, { ...v1, num: 139, value: '139' }), 'changed');
});

console.log(`${n} pruebas correctas`);
