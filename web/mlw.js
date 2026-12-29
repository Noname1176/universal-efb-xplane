// EFB Universal - peso máximo al aterrizaje (MLW) por tipo de avión.
//
// X-Plane no lo da de forma fiable y el de SimBrief depende de lo que haya
// escrito cada usuario en su estructura. Los datos oficiales están en mlw.csv, y
// los que añade el piloto en Output/UniversalEFB/mlw.csv, con el mismo formato.
//
// Si con un MTOW hay varios MLW certificados, en la lista va el más alto que sea
// habitual; y si el código OACI es el mismo para el de pasajeros y el carguero, el
// de pasajeros, que es el más bajo. El piloto lo puede corregir en DISPATCH.

(function (root) {
  'use strict';

  // «45800», «45.800», «45 800» o «45800 kg» -> 45800. NaN si no se entiende.
  function weight(text) {
    const t = String(text ?? '').replace(/kg/i, '').trim();
    if (/^\d{1,3}([.,\s]\d{3})+$/.test(t)) return Number(t.replace(/\D/g, ''));
    return /^\d+([.,]\d+)?$/.test(t) ? Math.round(Number(t.replace(',', '.'))) : NaN;
  }

  // Lee la lista: { types: { E195: [{ model, mtow, mlw, source }] }, bad: [líneas] }.
  // Vale con ; o con tabuladores, y lo que guarda Excel (comillas y ; de más).
  function parse(text) {
    const types = {}, bad = [];
    String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).forEach((line, i) => {
      const cells = line.split(/[;\t]/).map((c) => c.trim().replace(/^"|"$/g, '').trim());
      if (cells[0].startsWith('#') || cells.every((c) => !c) || /^icao$/i.test(cells[0])) return;
      const [icao, model, mtowText, mlwText, source] = cells;
      const mlw = weight(mlwText), mtow = mtowText ? weight(mtowText) : 0;
      if (!/^[A-Z0-9]{2,8}$/i.test(icao) || !(mlw > 0) || !(mtow >= 0) || (mtow > 0 && mlw > mtow)) { bad.push(i + 1); return; }
      (types[icao.toUpperCase()] ||= []).push({ model: model || icao.toUpperCase(), mtow, mlw, source: source || '' });
    });
    return { types, bad };
  }

  // { kg, model, source, own } del avión cargado, o null si no está. Los del piloto
  // (own) mandan sobre los oficiales. En la lista oficial, un MTOW que no se parece
  // a ninguna variante (más de un 15 %) es de otro avión con el mismo código.
  function find(icao, mtowKg, official, own) {
    const type = String(icao || '').trim().toUpperCase();
    const mine = own?.types[type], variants = mine || official?.types[type];
    if (!variants) return null;
    const gap = ({ mtow }) => (mtow > 0 && mtowKg > 0 ? Math.abs(mtowKg - mtow) / mtow : 0);
    const best = variants.reduce((a, b) => (gap(b) < gap(a) ? b : a));
    if (!mine && gap(best) > 0.15) return null;
    return { kg: mtowKg > 0 ? Math.min(best.mlw, Math.round(mtowKg)) : best.mlw, model: best.model, source: best.source, own: !!mine };
  }

  const api = { parse, find };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.EFBMlw = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
