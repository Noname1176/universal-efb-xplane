// Comprueba que las cinco pestañas llenan la pantalla de la tablet sin
// desplazarse ni cortar nada, y que se amplían con dos dedos.
//
//   node tools/test-layout.mjs
//
// Necesita Playwright con Chromium. Si no está en la ruta de siempre, se indica
// con PLAYWRIGHT_DIR=/ruta/a/node_modules/

import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(process.env.PLAYWRIGHT_DIR ?? '/opt/node22/lib/node_modules/');
const { chromium } = require('playwright');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mock = join(dirname(fileURLToPath(import.meta.url)), 'mock-server.mjs');

// Tablet de 10" con la barra de Chrome y a pantalla completa.
const SIZES = { 'vertical': [753, 964], 'vertical completa': [753, 1110], 'apaisado': [1129, 588], 'apaisado completa': [1129, 740] };
const TABS = ['live', 'dispatch', 'takeoff', 'landing', 'fms'];
const OFP = {
  fetch: { status: 'Success' }, params: { units: 'kgs', time_generated: '1766500000' }, general: { icao_airline: 'IBE', flight_number: '1176', route: 'PINAR DCT SEGRE DCT BRITO DCT PISUS DCT PONEN T600 CASPE' },
  origin: { icao_code: 'LEMD', plan_rwy: '36L' }, destination: { icao_code: 'LEBL', plan_rwy: '24R' }, aircraft: { icaocode: 'E195' },
  weights: { pax_count: '100', oew: '28835', payload: '7852', est_zfw: '36687', est_tow: '40600', est_ldw: '38700', est_ramp: '40787', cargo: '300' }, fuel: { plan_ramp: '4100', enroute_burn: '1989', taxi: '100' },
};

let failed = 0;
const check = (ok, name, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok   ' : 'FALLA'} ${name}${ok ? '' : ` ${detail}`}`);
};

const sims = [['A330', 8391, []], ['E195', 8392, ['--crucero']]].map(([name, port, mode]) =>
  ({ name, port, proc: spawn('node', [mock, String(port), ...mode], { stdio: 'ignore' }) }));
process.on('exit', () => { for (const s of sims) s.proc.kill(); });
const browser = await chromium.launch({ args: ['--no-proxy-server'] });

async function open(port, [width, height]) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true });
  await ctx.route('https://www.simbrief.com/**', (r) => r.fulfill({ json: OFP, headers: { 'access-control-allow-origin': '*' } }));
  await ctx.addInitScript(() => localStorage.setItem('efb.simbrief.user', 'piloto'));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, 'error en la página', e.message));
  for (let i = 0; i < 50 && !(await fetch(`http://127.0.0.1:${port}/api/state`).then((r) => r.ok, () => false)); i++) await sleep(100);
  await page.goto(`http://127.0.0.1:${port}/`);
  await sleep(1500);
  return page;
}
const go = async (page, tab) => { await page.tap(`.tabs [data-view="${tab}"]`); await sleep(900); };

async function layout(sim, name) {
  const page = await open(sim.port, SIZES[name]);
  for (const units of ['kg, hPa', 'lb, inHg']) {
    if (units !== 'kg, hPa') { await page.tap('#unit-w'); await page.tap('#unit-p'); }
    const bad = [];
    for (const tab of TABS) {
      await go(page, tab);
      const measure = () => page.evaluate(() => {
        const d = document.documentElement, view = document.querySelector('.view:not([hidden])');
        const cut = [...document.querySelectorAll('header *'), ...view.querySelectorAll('input, select, output, button, label, .tile p, .speed, .speed b, .state, .fms-row, .facts')]
          .filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.name || e.dataset.out || e.textContent.slice(0, 20));
        return { k: Number(view.style.getPropertyValue('--k')), over: d.scrollHeight - innerHeight, wide: d.scrollWidth - innerWidth, cut };
      });
      const wrong = (r) => r.over > 0 || r.wide > 0 || r.cut.length || r.k < 1.1;
      let r = await measure();
      // Si justo ha cambiado un texto (en vuelo, al medir el consumo), la página
      // ajusta la letra en menos de 0,4 s.
      if (wrong(r)) { await sleep(600); r = await measure(); }
      if (wrong(r)) bad.push(`${tab} ${JSON.stringify(r)}`);
    }
    check(!bad.length, `${sim.name}, ${name}, ${units}`, bad.join('; '));
  }
  await page.context().close();
}

async function zoom(sim, full) {
  const page = await open(sim.port, SIZES.apaisado);
  if (full) await page.tap('#fullscreen');
  await go(page, 'takeoff');
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const pinch = async (from, to) => {
    await touch('touchStart', [600 - from, 300], [600 + from, 300]);
    for (let i = 1; i <= 6; i++) { const d = from + (to - from) * i / 6; await touch('touchMove', [600 - d, 300], [600 + d, 300]); await sleep(16); }
    await touch('touchEnd');
    await sleep(100);
  };
  // Ampliación y punto de la página que hay bajo (600, 300).
  const at = () => page.evaluate(() => {
    const v = document.querySelector('.view:not([hidden])'), r = v.getBoundingClientRect(), z = r.width / v.offsetWidth;
    return { z: Math.round(z * 100) / 100, x: Math.round((600 - r.left) / z), y: Math.round((300 - r.top) / z), full: !!document.fullscreenElement };
  });
  const where = full ? ' a pantalla completa' : '';
  const before = await at();
  await pinch(60, 120);
  const big = await at();
  check(big.z === 2 && Math.abs(big.x - before.x) < 3 && Math.abs(big.y - before.y) < 3 && big.full === full, `ampliar con dos dedos${where}`, JSON.stringify([before, big]));
  await sleep(600);
  check((await at()).z === 2, `sigue ampliado${where}`);
  await page.tap('#zoom-reset');
  check((await at()).z === 1, `volver al tamaño normal${where}`);
  await pinch(60, 120); await pinch(150, 60);
  check((await at()).z === 1 && await page.isHidden('#zoom-reset'), `juntar los dedos${where}`);
  await pinch(60, 120); await go(page, 'landing');
  check((await at()).z === 1, `cambiar de pestaña${where}`);
  // Los resultados se vuelven a dibujar cada segundo con los dedos encima.
  await go(page, 'takeoff');
  const [vx, vy] = await page.evaluate(() => { const r = document.querySelector('#view-takeoff .speed b').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  const onSpeeds = async (steps) => {
    await touch('touchStart', [vx - 20, vy], [vx + 20, vy]);
    for (const d of steps) { await touch('touchMove', [vx - d, vy], [vx + d, vy]); await sleep(1300); }
    const z = (await at()).z;
    await touch('touchEnd');
    await sleep(100);
    return z;
  };
  await onSpeeds([20.2, 20.4]);
  check((await at()).z === 1 && await page.isHidden('#zoom-reset'), `apoyar dos dedos sin ampliar${where}`);
  await onSpeeds([24, 20.4]);
  check((await at()).z === 1 && await page.isHidden('#zoom-reset'), `volver casi a 100 %${where}`);
  check(await onSpeeds([30, 40]) === 2, `ampliar mientras se dibujan los resultados${where}`);
  await page.context().close();
}

await Promise.all([
  ...sims.map(async (sim) => { for (const name of Object.keys(SIZES)) await layout(sim, name); }),
  (async () => { await zoom(sims[0], false); await zoom(sims[0], true); })(),
]);
await browser.close();
console.log(failed ? `${failed} fallos` : 'todo correcto');
process.exit(failed ? 1 : 0);
