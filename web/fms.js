// EFB Universal - datos para teclear en el FMS/MCDU/CDU, en orden.
//
// Función pura: recibe lo ya calculado en TAKEOFF y LANDING y el OFP, y
// devuelve las páginas con sus filas. Los nombres de página son los de cada
// familia; en un avión que no conocemos se usan unos genéricos.

(function (root) {
  'use strict';

  const PAGES = {
    airbus: { route: 'INIT A · F-PLN', perf: 'INIT B', to: 'PERF TAKE OFF', ldg: 'PERF APPR' },
    b737: { route: 'RTE', perf: 'PERF INIT', to: 'N1 LIMIT · TAKEOFF REF', ldg: 'APPROACH REF' },
    boeing: { route: 'RTE', perf: 'PERF INIT', to: 'THRUST LIM · TAKEOFF REF', ldg: 'APPROACH REF' },
    ejet: { route: 'RTE', perf: 'PERF INIT', to: 'TAKEOFF', ldg: 'LANDING' },
    generic: { route: 'ROUTE', perf: 'WEIGHTS', to: 'TAKEOFF', ldg: 'APPROACH' },
  };

  // Nombre de la temperatura supuesta (despegue con FLEX/ATM) en cada familia.
  const TEMP_NAME = { airbus: 'FLEX TO TEMP', b737: 'SEL TEMP', boeing: 'SEL TEMP' };

  // x: { fam, ofp, to, ldg, unit: 'kg'|'lb', qnh(hPa) -> texto }
  // to y ldg: { icao, rwy, zfwKg, fuelKg, weightKg, qnhHpa, oatC, windDir, windKt, cg, r }
  // o null si falta algún dato en esa pestaña.
  function sections(x) {
    const { fam, ofp: o, to, ldg, unit, qnh } = x;
    const names = PAGES[fam] || PAGES.generic;
    // Airbus y Boeing piden los pesos en miles, con un decimal.
    const thousands = ['airbus', 'b737', 'boeing'].includes(fam);
    const wUnit = thousands ? (unit === 'lb' ? '×1000 lb' : 't') : unit;

    const out = [];
    const page = (id, title, rows, missing) => {
      const list = rows.filter((r) => r && r.value !== '' && r.value !== null && r.value !== undefined);
      out.push({ id, title, rows: list.map((r) => ({ ...r, key: `${id}.${r.label}` })), missing: missing || '' });
    };
    const text = (label, value, u = '') => ({ label, value: value ? String(value) : '', unit: u });
    const int = (label, v, u = '', tol = 0) => ({ label, value: Number.isFinite(v) ? String(Math.round(v)) : '', unit: u, num: v, tol });
    // tol: cuánto puede moverse el peso sin pedir que se vuelva a teclear.
    const weight = (label, kg) => {
      if (!Number.isFinite(kg)) return null;
      const v = unit === 'lb' ? kg * 2.20462 : kg;
      return { label, value: thousands ? (v / 1000).toFixed(1) : String(Math.round(v)), unit: wUnit, num: kg, tol: 100 };
    };
    const qnhRow = (d) => ({ ...text('QNH', qnh(d.qnhHpa)), num: d.qnhHpa, tol: 0.6 });
    const wind = (d) => ({
      label: 'WIND', value: `${String(Math.round(d.windDir) % 360 || 360).padStart(3, '0')}/${String(Math.round(d.windKt)).padStart(2, '0')}`, unit: '°T/kt',
    });

    page('route', names.route, o ? [
      text('FROM / TO', o.orig && o.dest ? `${o.orig} / ${o.dest}` : ''),
      text('ALTN', o.altn),
      text('FLT NBR', o.flight),
      text('COST INDEX', o.ci),
      text('CRZ FL', o.crzFt >= 1000 ? `FL${String(Math.round(o.crzFt / 100)).padStart(3, '0')}` : ''),
      { ...text('ROUTE', o.route), wide: true },
    ] : [], o ? '' : 'Load the SimBrief OFP on the DISPATCH page.');

    page('perf', names.perf, to ? [
      weight('ZFW', to.zfwKg),
      weight(fam === 'airbus' ? 'BLOCK' : 'FUEL', to.fuelKg),
      weight('GW', to.weightKg),
    ] : [], to ? '' : 'Complete the TAKEOFF page.');

    const r = to?.r;
    page('to', names.to, to ? [
      text('RWY', `${to.icao} ${to.rwy}`),
      wind(to),
      int('OAT', to.oatC, '°C', 1),
      qnhRow(to),
      text('FLAPS', r.flaps),
      text('THRUST', r.thrustName),
      r.flexTempC === null ? null : int(TEMP_NAME[fam] || 'TEMP SELECT', r.flexTempC, '°C'),
      r.v1 === null ? null : int('V1', r.v1, 'kt'),
      int('VR', r.vr, 'kt'),
      r.v2 === null ? null : int('V2', r.v2, 'kt'),
      r.vfs === null ? null : int('VFS', r.vfs, 'kt'),
      Number.isFinite(to.cg) ? { label: 'C.G.', value: to.cg.toFixed(1), unit: '% MAC', num: to.cg, tol: 0.5 } : null,
      r.trim ? text(r.trim.name, r.trim.value) : null,
    ] : [], to ? '' : 'Complete the TAKEOFF page.');

    page('ldg', names.ldg, ldg ? [
      text('RWY', `${ldg.icao} ${ldg.rwy}`),
      qnhRow(ldg),
      int('OAT', ldg.oatC, '°C', 1),
      wind(ldg),
      text('FLAPS', ldg.r.flaps),
      text('G/A FLAPS', ldg.r.gaFlaps),
      weight(ldg.lwMode === 'est' ? 'EST LW' : ldg.lwMode === 'act' ? 'ACTUAL LW' : 'LW', ldg.weightKg),
      int('VREF', ldg.r.vref, 'kt'),
      int('VAPP', ldg.r.vapp, 'kt'),
      ldg.r.vac === null ? null : int('VAC', ldg.r.vac, 'kt'),
      ldg.r.vfs === null ? null : int('VFS', ldg.r.vfs, 'kt'),
    ] : [], ldg ? '' : 'Complete the LANDING page.');
    return out;
  }

  // Estado de una fila ya marcada como tecleada: 'done' o 'changed'.
  function markState(mark, row) {
    if (!mark) return '';
    if (mark.unit !== row.unit) return 'changed';
    if (Number.isFinite(row.num) && Number.isFinite(mark.num)) return Math.abs(row.num - mark.num) > (row.tol || 0) + 1e-9 ? 'changed' : 'done';
    return mark.value === row.value ? 'done' : 'changed';
  }

  const api = { sections, markState };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EFBFms = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
