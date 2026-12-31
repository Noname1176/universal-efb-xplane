#!/usr/bin/env node
// Dos tablets a la vez: comprueba que ninguna pierde lo que escribió el piloto.
// Abre la web del EFB en dos navegadores separados contra el servidor de
// pruebas del repositorio (tools/mock-server.mjs). No necesita X-Plane.
//
//   node tools/test-two-tablets.mjs [texto para elegir casos]
//
// Necesita Playwright con Chromium; si no está en la instalación global de
// Node 22, PLAYWRIGHT_DIR dice en qué carpeta node_modules/ buscarlo.
// Tarda medio minuto y sale con 1 si falla algún caso.

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { connect, createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.PLAYWRIGHT_DIR ?? '/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');
const tools = dirname(fileURLToPath(import.meta.url));
const only = process.argv[2] ?? '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sims = new Set();
process.on('exit', () => { for (const p of sims) p.kill(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
async function freePort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((r) => server.close(r));
  return port;
}

const browser = await chromium.launch({ args: ['--no-proxy-server'] });

// Lo que usa un caso. `end` cierra todo lo que haya abierto.
function bench() {
  const opened = [];

  // X-Plane de pruebas. `stop` y `start` imitan un reinicio: olvida los datos.
  async function sim(...mode) {
    const port = await freePort();
    let proc;
    const s = {
      port,
      async start(env = {}) {
        proc = spawn('node', [join(tools, 'mock-server.mjs'), String(port), ...mode], { stdio: 'ignore', env: { ...process.env, ...env } });
        sims.add(proc);
        for (let i = 0; i < 50; i++) {
          if (await fetch(`http://127.0.0.1:${port}/api/state`).then((r) => r.ok, () => false)) return;
          await sleep(100);
        }
        throw new Error('el servidor de pruebas no arranca');
      },
      async stop() {
        const gone = new Promise((r) => proc.once('exit', r));
        proc.kill();
        sims.delete(proc);
        await gone;
      },
    };
    await s.start();
    opened.push(() => s.stop());
    return s;
  }

  // Wifi de una tablet: un puerto propio hacia el simulador que se puede cortar.
  async function wifi(s) {
    const sockets = new Set();
    let up = true, mute = false;
    const server = createServer((tab) => {
      if (!up) return tab.destroy();
      if (mute) { sockets.add(tab); tab.on('error', () => {}); return; }
      const plugin = connect(s.port, '127.0.0.1');
      for (const x of [tab, plugin]) {
        sockets.add(x);
        x.on('error', () => {});
        x.on('close', () => { sockets.delete(x); tab.destroy(); plugin.destroy(); });
      }
      tab.pipe(plugin);
      plugin.pipe(tab);
    });
    const port = await listen(server);
    const cut = () => { up = false; for (const x of sockets) x.destroy(); };
    opened.push(() => { cut(); server.close(); });
    // Sin cobertura: nada se cierra, pero nada contesta. Lo abierto ya no vuelve.
    const hang = () => { mute = true; for (const x of sockets) { x.unpipe(); x.pause(); } };
    return { port, cut, hang, back() { up = true; mute = false; } };
  }

  // Una tablet en la pestaña `view`.
  //   saved    lo que tenía guardado de otro día; el combustible va en DISPATCH
  //   clockMs  error de su reloj
  //   ofp      OFP que le da SimBrief, con el usuario ya puesto
  //   slowMs   lo que tarda en llegar cada aeropuerto
  //   busyMs   tiempo en que X-Plane aún está cargando los aeropuertos
  async function tablet(view, { saved, clockMs = 0, ofp, slowMs = 0, busyMs = 0 } = {}) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    opened.push(() => ctx.close());
    await ctx.addInitScript(([key, data, offset, user]) => {
      if (offset) { const now = Date.now; Date.now = () => now() + offset; }
      if (sessionStorage.ready) return;
      sessionStorage.ready = 1;
      if (data) {
        localStorage.setItem(key, JSON.stringify(data));
        localStorage.setItem('efb.perf.dispatch', JSON.stringify({ source: 'manual', trip: data.trip, block: data.block, editedAt: data.editedAt ?? 1 }));
      }
      if (user) localStorage.setItem('efb.simbrief.user', user);
    }, [`efb.perf.${view}`, saved, clockMs, ofp && 'piloto']);
    if (ofp) {
      await ctx.route('https://www.simbrief.com/**', async (r) => {
        await sleep(400);
        await r.fulfill({ json: ofp, headers: { 'access-control-allow-origin': '*' } });
      });
    }
    const t0 = Date.now();
    if (slowMs || busyMs) {
      await ctx.route('**/api/airport*', async (r) => {
        if (Date.now() - t0 < busyMs) return r.fulfill({ status: 503, json: { error: 'loading' } });
        await sleep(slowMs);
        return r.continue();
      });
    }
    const page = await ctx.newPage();
    const FUEL = ['trip', 'block', 'wait'];
    const go = (name) => page.click(`.tabs [data-view="${name}"]`);
    // Cada campo está en su pestaña: el combustible, en DISPATCH.
    const field = async (name) => {
      const tab = FUEL.includes(name) ? 'dispatch' : view;
      await go(tab);
      return page.locator(`#view-${tab} [name="${name}"]`);
    };
    return {
      // Una tablet sin datos del plugin manda los suyos un segundo después.
      async open(port) { await page.goto(`http://127.0.0.1:${port}/`); await go(view); await sleep(1900); },
      async leave() { await page.goto('about:blank'); },
      async type(name, value) { const f = await field(name); await f.fill(value); await f.press('Tab'); await sleep(700); },
      async pick(name, value) { await (await field(name)).selectOption(value); await sleep(700); },
      async useManual() { await go('dispatch'); await page.click('[data-load="manual"]'); await sleep(700); },
      async load(k = 'simbrief') { await go('dispatch'); await page.click(`[data-load="${k}"]`); await sleep(3000); },
      // Lo que dice el botón de carga encendido.
      picked: () => page.evaluate(() => [...document.querySelectorAll('[data-load][aria-pressed="true"]')].map((b) => b.textContent).join('+') || 'ninguno'),
      // Le están llegando datos: en LIVE cambia algo.
      async fresh() {
        const live = () => page.textContent('#view-live');
        const was = await live();
        await sleep(600);
        return (await page.textContent('#status')).trim() === 'Live' && await live() !== was;
      },
      // Vuelve de otra aplicación.
      wake: () => page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
      mark: () => page.evaluate(() => { window.old = true; }),
      isOld: () => page.evaluate(() => window.old === true),
      warnings: () => page.textContent('[data-out="ofp-warn"]'),
      origin: () => page.textContent('[data-out="load-origin"]'),
      // Botón marcado en LANDING, MLW y si sobra peso para aterrizar ahora.
      pickLw: (k) => page.evaluate((k) => document.querySelector(`#view-landing [data-lw="${k}"]`).click(), k),
      setMlw: (kg) => page.evaluate((kg) => {
        const el = document.querySelector('[name="mlw"]');
        el.value = kg; el.dispatchEvent(new Event('change', { bubbles: true }));
      }, kg),
      lw: () => page.evaluate(() => [document.querySelector('#view-landing [data-lw][aria-pressed="true"]')?.dataset.lw,
        document.querySelector('[name="mlw"]').value, document.querySelector('#view-landing [data-out="lw-mlw"]').textContent.includes('OVER')].join(' ')),
      taxi: () => page.textContent('[data-out="taxi"]').then(Number),
      // Aeropuerto, pista y combustible en uso, en pantalla y en lo guardado.
      read: () => page.evaluate((v) => {
        const fuel = v === 'landing' ? 'trip' : 'block';
        const text = (icao, rwy, kg) => (icao ? `${icao} ${rwy || '--'} ${kg || '--'}` : 'vacía');
        const f = document.querySelector(`#view-${v} form`).elements;
        const root = document.querySelector('#view-dispatch');
        const load = (k) => JSON.parse(localStorage.getItem(`efb.perf.${k}`) || '{}');
        const s = load(v), d = load('dispatch');
        const label = [...root.querySelectorAll('[data-out="sb-values"] dt')].find((x) => x.textContent === `${fuel.toUpperCase()} FUEL`);
        const used = root.dataset.source === 'simbrief' ? parseInt(label.nextSibling.textContent, 10) : root.querySelector(`[name="${fuel}"]`).value;
        const shown = text(f.icao.value, f.rwy.value, used);
        const kept = text(s.icao, s.rwy, d.source === 'simbrief' ? d.ofp[fuel] : d[fuel]);
        return shown === kept ? shown : `${shown} (guardado: ${kept})`;
      }, view),
    };
  }

  return { sim, wifi, tablet, async end() { for (const close of opened.reverse()) await close(); } };
}

// Datos guardados sin hora, como hasta la b32, y un OFP de hace una hora.
const LDG = { icao: 'LEBL', rwy: '24R', trip: '1800', flaps: '1' };
const TO = { icao: 'LEMD', rwy: '18L', block: '4652', flaps: '1' };
const hoursAgo = (h) => Date.now() - h * 3600e3;
const OFP = {
  fetch: { status: 'Success' },
  params: { units: 'kgs', request_id: 'ofp-1', time_generated: String(Math.round(hoursAgo(1) / 1000)) },
  general: { icao_airline: 'TST', flight_number: '1', route: 'DCT', initial_altitude: '35000', costindex: '30', gc_distance: '261', route_distance: '280' },
  aircraft: { icaocode: 'A332', name: 'A330-200', reg: 'TEST' },
  origin: { icao_code: 'LEMD', plan_rwy: '36L', pos_lat: '40.47', pos_long: '-3.56' },
  destination: { icao_code: 'LEBL', plan_rwy: '24R' },
  alternate: { icao_code: 'LEPA' },
  weights: { oew: '120327', pax_count: '200', payload: '29000', cargo: '9000', est_zfw: '149327', est_tow: '158000', est_ldw: '154000', est_ramp: '158600' },
  fuel: { plan_ramp: '9200', plan_takeoff: '8900', plan_landing: '5000', enroute_burn: '3900', taxi: '300' },
};

// Cada caso devuelve las dos tablets y lo que deben mostrar las dos.
const cases = {
  'LANDING en vuelo, entra primero la vacía': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing'), b = await tablet('landing', { saved: LDG });
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEBL 24R 1800'];
  },
  'LANDING en vuelo, entra primero la que tiene datos': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing'), b = await tablet('landing', { saved: LDG });
    await b.open(s.port); await a.open(s.port);
    return [a, b, 'LEBL 24R 1800'];
  },
  'TAKEOFF en tierra, entra primero la vacía': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff'), b = await tablet('takeoff', { saved: TO });
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEMD 18L 4652'];
  },
  'TAKEOFF en tierra, entra primero la que tiene datos': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff'), b = await tablet('takeoff', { saved: TO });
    await b.open(s.port); await a.open(s.port);
    return [a, b, 'LEMD 18L 4652'];
  },
  'Escrito a mano, X-Plane se reinicia y entra primero la vacía': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing'), b = await tablet('landing');
    await b.open(s.port);
    await b.type('icao', 'LEPA'); await b.pick('rwy', '06L'); await b.type('trip', '2100');
    await b.leave();
    await s.stop(); await s.start();
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEPA 06L 2100'];
  },
  'Las dos con datos, entra primero la más antigua': async ({ sim, tablet }) => {
    const s = await sim('--crucero');
    const a = await tablet('landing', { saved: { ...LDG, icao: 'LEPA', rwy: '06L', trip: '900', editedAt: hoursAgo(48) } });
    const b = await tablet('landing', { saved: { ...LDG, editedAt: hoursAgo(1) } });
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEBL 24R 1800'];
  },
  'Las dos con datos, entra primero la más reciente': async ({ sim, tablet }) => {
    const s = await sim('--crucero');
    const a = await tablet('landing', { saved: { ...LDG, icao: 'LEPA', rwy: '06L', trip: '900', editedAt: hoursAgo(48) } });
    const b = await tablet('landing', { saved: { ...LDG, editedAt: hoursAgo(1) } });
    await b.open(s.port); await a.open(s.port);
    return [a, b, 'LEBL 24R 1800'];
  },
  'Cambios en directo en los dos sentidos, una con el reloj 10 min atrasado': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing'), b = await tablet('landing', { clockMs: -600e3 });
    await a.open(s.port); await b.open(s.port);
    await a.type('icao', 'LEBL'); await a.pick('rwy', '06R'); await a.type('trip', '1500');
    const first = await b.read();
    await b.pick('rwy', '24R'); await b.type('trip', '1800');
    return [a, b, 'LEBL 24R 1800', first === 'LEBL 06R 1500' ? '' : `la atrasada no recibió el primer cambio: ${first}`];
  },
  'X-Plane se reinicia con las dos abiertas': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing'), b = await tablet('landing');
    await a.open(s.port); await b.open(s.port);
    await a.type('icao', 'LEBL'); await a.pick('rwy', '24R'); await a.type('trip', '1800');
    await s.stop(); await s.start();
    return [a, b, 'LEBL 24R 1800'];
  },
  'Una pierde el wifi, el piloto escribe en ella y vuelve': async ({ sim, wifi, tablet }) => {
    const s = await sim('--crucero'), w = await wifi(s), a = await tablet('landing'), b = await tablet('landing');
    await a.open(w.port); await b.open(s.port);
    await b.type('icao', 'LEBL'); await b.pick('rwy', '06R'); await b.type('trip', '1500');
    w.cut();
    await a.pick('rwy', '24R'); await a.type('trip', '1800');
    w.back();
    return [a, b, 'LEBL 24R 1800'];
  },
  'Una pierde el wifi y el piloto cambia de aeropuerto en la otra': async ({ sim, wifi, tablet }) => {
    const s = await sim('--crucero'), w = await wifi(s), a = await tablet('landing'), b = await tablet('landing', { slowMs: 400 });
    await a.open(s.port); await b.open(w.port);
    await a.type('icao', 'LEBL'); await a.pick('rwy', '02'); await a.type('trip', '1800');
    w.cut();
    await a.type('icao', 'LEPA'); await a.pick('rwy', '06R');
    w.back();
    return [a, b, 'LEPA 06R 1800'];
  },
  'OFP nuevo: se aplica solo en las dos': async ({ sim, tablet }) => {
    const s = await sim();
    const a = await tablet('takeoff', { saved: { ...TO, rwy: '14L', editedAt: hoursAgo(24) }, ofp: OFP });
    const b = await tablet('takeoff', { ofp: OFP });
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEMD 36L 9200'];
  },
  'OFP aplicado y cambiado en una, después entra la otra con SimBrief': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { ofp: OFP }), b = await tablet('takeoff', { ofp: OFP });
    await a.open(s.port);
    await a.pick('rwy', '18L'); await a.type('block', '9900'); await a.useManual();
    await b.open(s.port);
    return [a, b, 'LEMD 18L 9900'];
  },
  'OFP en una tablet, la otra sin SimBrief también lo tiene': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { ofp: OFP }), b = await tablet('takeoff');
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEMD 36L 9200'];
  },
  'OFP aplicado mientras X-Plane carga, entra otra con datos viejos': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { ofp: OFP, busyMs: 5000 });
    const b = await tablet('takeoff', { saved: { ...TO, editedAt: hoursAgo(24) } });
    await a.open(s.port); await b.open(s.port);
    return [a, b, 'LEMD 36L 9200'];
  },
  'Quién ha puesto la carga: nadie, el EFB y otro programa': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { ofp: OFP }), b = await tablet('takeoff');
    await a.open(s.port); await b.open(s.port);
    const seen = [];
    const look = async (want) => {
      for (const [name, t] of [['A', a], ['B', b]]) {
        const got = await t.origin();
        if (!got.includes(want)) seen.push(`${name}: «${got}» sin «${want}»`);
      }
    };
    await look('29000 kg, not set by this EFB');
    await a.load();
    await look('29000 kg, set by this EFB');
    await fetch(`http://127.0.0.1:${s.port}/mock/payload?kg=29014`, { method: 'POST' });
    await sleep(2500);
    await look('29014 kg, changed outside this EFB (+14 kg since we loaded 29000 kg)');
    await b.load();
    await look('29000 kg, set by this EFB');
    return [a, b, 'LEMD 36L 9200', seen.join(' | ')];
  },
  'Carga: SIMBRIEF la pone en el avión, X-PLANE se queda con la que hay': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { ofp: OFP }), b = await tablet('takeoff');
    await a.open(s.port); await b.open(s.port);
    const seen = [];
    const look = async (want, origin, warned) => {
      for (const [name, t] of [['A', a], ['B', b]]) {
        const got = [await t.picked(), await t.origin(), (await t.warnings()).includes('Loaded payload differs')];
        if (got[0] !== want || !got[1].includes(origin) || got[2] !== warned) seen.push(`${name}: ${got.join(' / ')} en vez de ${want} / ${origin} / ${warned}`);
      }
    };
    // Con el OFP recién cargado no se enciende nada ni se toca el avión.
    await fetch(`http://127.0.0.1:${s.port}/mock/payload?kg=29293`, { method: 'POST' });
    await sleep(2500);
    await look('ninguno', '29293 kg, not set by this EFB', true);
    await b.load('xplane');
    await look('LOADED X-PLANE AIRCRAFT', '29293 kg, not set by this EFB', false);
    await a.load('simbrief');
    await look('LOADED SIMBRIEF AIRCRAFT', '29000 kg, set by this EFB', false);
    // La tablet del avión pone otra carga: ya no es la de SimBrief.
    await fetch(`http://127.0.0.1:${s.port}/mock/payload?kg=29293`, { method: 'POST' });
    await sleep(2500);
    await look('ninguno', '29293 kg, changed outside this EFB', true);
    // Se puede pasar de una a otra; X-PLANE devuelve la última que puso el avión.
    await b.load('simbrief');
    await look('LOADED SIMBRIEF AIRCRAFT', 'set by this EFB. LOAD X-PLANE puts back 29293 kg', false);
    await a.load('xplane');
    await look('LOADED X-PLANE AIRCRAFT', '29293 kg, not set by this EFB', false);
    await a.load('simbrief');
    await look('LOADED SIMBRIEF AIRCRAFT', 'set by this EFB. LOAD X-PLANE puts back 29293 kg', false);
    return [a, b, 'LEMD 36L 9200', seen.join(' | ')];
  },
  'Plugin nuevo con la página abierta: se recarga sola': async ({ sim, tablet }) => {
    const s = await sim(), a = await tablet('takeoff', { saved: TO });
    await a.open(s.port); await a.mark();
    await s.stop(); await s.start();
    await sleep(4000);
    const same = await a.isOld();
    await s.stop(); await s.start({ EFB_VERSION: '0.1.9' });
    await sleep(6000);
    const note = !same ? 'se recargó sin cambiar de versión' : await a.isOld() ? 'no se recargó' : '';
    return [a, a, 'LEMD 18L 4652', note];
  },
  'LW actual o estimado y MLW, iguales en las dos tablets': async ({ sim, tablet }) => {
    const s = await sim('--crucero'), a = await tablet('landing', { saved: LDG }), b = await tablet('landing');
    await a.open(s.port); await b.open(s.port);
    await sleep(2500);
    let note = '';
    const look = async (want) => {
      await sleep(1500);
      for (const [name, t] of [['A', a], ['B', b]]) {
        const got = await t.lw();
        if (got !== want) note ||= `${name}: «${got}» en vez de «${want}»`;
      }
    };
    await look('act 45800 false');
    await a.pickLw('est'); await b.setMlw('40000');
    await look('est 40000 true');
    await a.setMlw('');
    await look('est 45800 false');
    return [a, b, 'LEBL 24R 1800', note];
  },
  'TAXI FUEL: el WAIT de una tablet cuenta en las dos': async ({ sim, tablet }) => {
    const ofp = { ...OFP, origin: { ...OFP.origin, plan_rwy: '36R' } };
    const s = await sim(), a = await tablet('takeoff', { ofp }), b = await tablet('takeoff');
    await a.open(s.port); await b.open(s.port);
    await sleep(1500);
    const before = [await a.taxi(), await b.taxi()];
    await b.type('wait', '4');
    await sleep(1500);
    const after = [await a.taxi(), await b.taxi()];
    // 300 kg en 20 min son 15 kg/min: 60 más por 4 min parado.
    const good = before[0] > 100 && before[0] === before[1] && after.every((x) => Math.abs(x - before[0] - 60) <= 1);
    return [a, b, 'LEMD 36R 9200', good ? '' : `TAXI ${before} y después ${after}`];
  },
  'Al volver de otra aplicación se reconecta en el momento': async ({ sim, wifi, tablet }) => {
    const s = await sim('--crucero'), w = await wifi(s), a = await tablet('landing', { saved: LDG }), b = await tablet('landing');
    await a.open(w.port); await b.open(s.port);
    let note = '';
    // Poco rato fuera, la conexión parece abierta pero está muerta. Mucho rato, hay
    // además un intento de conexión que nadie ha contestado.
    for (const ms of [1500, 8000]) {
      w.hang(); await sleep(ms); w.back();
      await a.wake(); await sleep(700);
      if (!await a.fresh()) note ||= `sin datos nuevos tras ${ms / 1000} s fuera`;
    }
    return [a, b, 'LEBL 24R 1800', note];
  },
  'Un intento de conexión sin respuesta no se queda atascado': async ({ sim, wifi, tablet }) => {
    const s = await sim('--crucero'), w = await wifi(s), a = await tablet('landing', { saved: LDG }), b = await tablet('landing');
    await a.open(w.port); await b.open(s.port);
    w.hang(); await sleep(8000); w.back(); await sleep(6000);
    return [a, b, 'LEBL 24R 1800', await a.fresh() ? '' : 'sin datos nuevos 6 s después de volver la wifi'];
  },
  'OFP con la red lenta y el avión gastando, una sola tablet': async ({ sim, tablet }) => {
    const s = await sim('--crucero');
    const ofp = { ...OFP, destination: { icao_code: 'LEBL', plan_rwy: '02' } };
    const a = await tablet('landing', { saved: { ...LDG, icao: 'LEPA', rwy: '06L' }, ofp, slowMs: 400 });
    await a.open(s.port);
    return [a, a, 'LEBL 02 3900'];
  },
};

async function check(name) {
  const t = bench();
  try {
    const [a, b, want, note = ''] = await cases[name](t);
    const both = async () => [await a.read(), await b.read()];
    const agree = (got) => got.every((x) => x === want);
    // Hasta 8 s para reconectar y ponerse de acuerdo, y después no debe cambiar.
    for (let i = 0; i < 40 && !agree(await both()); i++) await sleep(200);
    await sleep(1500);
    const got = await both();
    return { ok: agree(got) && !note, lines: [`esperado: ${want}`, `tablet A: ${got[0]}`, `tablet B: ${got[1]}`, note] };
  } catch (err) {
    return { ok: false, lines: [err.message.split('\n')[0]] };
  } finally {
    await t.end();
  }
}

const names = Object.keys(cases).filter((n) => n.includes(only));
const results = {};
const queue = [...names];
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let name; (name = queue.shift());) results[name] = await check(name);
}));
await browser.close();

for (const name of names) {
  const { ok, lines } = results[name];
  console.log(`${ok ? 'ok   ' : 'FALLA'} ${name}`);
  if (!ok) for (const line of lines.filter(Boolean)) console.log(`        ${line}`);
}
const good = names.filter((n) => results[n].ok).length;
console.log(`${good} de ${names.length} casos correctos`);
process.exit(good === names.length ? 0 : 1);
