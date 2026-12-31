#!/usr/bin/env node
// Servidor de pruebas sin X-Plane: sirve web/ y envía datos simulados por
// WebSocket con el mismo formato que el plugin.
//
//   node tools/mock-server.mjs [puerto]           A330 parado en LEMD (por defecto)
//   node tools/mock-server.mjs [puerto] --vuelo   C172 volando un circuito
//   node tools/mock-server.mjs [puerto] --crucero E195 de LEMD a LEBL, a 20x
//
// EFB_VUELOS=<carpeta> sirve los flight_*.csv que haya en ella como grabados.
// EFB_MLW=<fichero> hace de mlw.csv del piloto.
//
// Sin dependencias: implementa solo lo mínimo de WebSocket (RFC 6455) para
// enviar mensajes de texto al navegador.

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const args = process.argv.slice(2);
const flying = args.includes('--vuelo');
const cruising = args.includes('--crucero');
const port = Number(args.find((a) => /^\d+$/.test(a)) ?? 8320);
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const types = { '.html': 'text/html', '.csv': 'text/csv', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// Aeropuertos de prueba, con el mismo formato que GET /api/airport del plugin.
const rw = (name, headingTrue, toraM, ldaM = toraM, widthM = 60) => ({ name, headingTrue, toraM, ldaM, widthM, surface: 1 });
const airports = {
  LEMD: { icao: 'LEMD', name: 'Adolfo Suarez Madrid Barajas', elevFt: 1998, lat: 40.4936, lon: -3.5668,
    runways: [rw('18L', 181.2, 3500), { ...rw('36R', 1.2, 3500, 3100), lat: 40.4905, lon: -3.5592 }, rw('18R', 181.0, 4349, 3949), rw('36L', 1.0, 4349),
      rw('14L', 142.8, 3500), rw('32R', 322.8, 3500), rw('14R', 142.9, 4100, 3700), rw('32L', 322.9, 4100)] },
  LEBL: { icao: 'LEBL', name: 'Barcelona El Prat', elevFt: 13, lat: 41.2971, lon: 2.0785,
    runways: [rw('06L', 65.6, 3352), rw('24R', 245.6, 3352, 2900), rw('06R', 65.6, 2660, 2440, 45), rw('24L', 245.6, 2660, 2540, 45),
      rw('02', 21.6, 2528, 2528, 45), rw('20', 201.6, 2528, 2528, 45)] },
  LEPA: { icao: 'LEPA', name: 'Palma de Mallorca', elevFt: 27, lat: 39.5517, lon: 2.7388,
    runways: [rw('06L', 59.7, 3270, 3000, 45), rw('24R', 239.7, 3270, 3270, 45), rw('06R', 59.7, 3000, 3000, 45), rw('24L', 239.7, 3000, 2700, 45)] },
};

// A330-200 parado en LEMD, con viento del norte.
// Lo que carga «LOAD AIRCRAFT». EFB_TERCO=1 imita un avión que lo ignora.
const load = { payloadKg: 29000, fuelKg: 60000 };
let ownPayloadKg = null;  // la última carga puesta por el EFB
let kept = null;          // la que llevaba el avión antes

function parked() {
  const t = (Date.now() - t0) / 1000;
  return {
    type: 'state', valid: true, version: process.env.EFB_VERSION ?? '0.1.0', simTime: t, aircraft: 'A332',
    lat: 40.4719, lon: -3.5626, elevFt: 1998, altFt: 1862, baroHpa: 1013.2, iasKt: 0, gsKt: 0, hdgMag: 359, hdgTrue: 358,
    vsFpm: 0, weightKg: 120327 + load.payloadKg + load.fuelKg, ...load, ownPayloadKg, keptPayloadKg: kept?.payloadKg ?? null, keptFuelKg: kept?.fuelKg ?? null, cgMac: 27.4, onGround: true,
    oatC: 18, qnhHpa: 1018, windDirTrue: 340, windKt: 12,
    acf: { vso: 108, vs: 135, mtowKg: 242000, emptyKg: 120000, engines: 2, engineType: 5, maxThrust: 316000, maxPower: 0 },
  };
}

// Vuelo simulado: un circuito alrededor de LEMD.
const t0 = Date.now();
// E195 en crucero hacia LEBL, 20 veces más rápido para ver bajar el combustible.
function cruise() {
  const t = (Date.now() - t0) / 1000 * 20;  // simTime no se acelera, como en X-Plane
  const k = Math.min(1, 0.3 + t * 420 / 3600 / 260);
  const fuelKg = 3900 - t * 2100 / 3600;
  return {
    ...parked(), aircraft: 'E195', simTime: t / 20, onGround: false, flownNm: k * 320, takeoffFuelKg: 4600, iasKt: 290, gsKt: 420, hdgMag: 78, hdgTrue: 78,
    lat: 40.4936 + k * 0.8035, lon: -3.5668 + k * 5.6453, elevFt: 25000, altFt: 25000,
    fuelKg, payloadKg: 10502, weightKg: 28835 + 10502 + fuelKg,
    acf: { vso: 105, vs: 135, mtowKg: 52290, emptyKg: 28835, engines: 2, engineType: 5, maxThrust: 82000, maxPower: 0 },
  };
}

function state() {
  if (cruising) return cruise();
  if (!flying) return parked();
  const t = (Date.now() - t0) / 1000;
  const angle = t / 120 * 2 * Math.PI;
  return {
    type: 'state', valid: true, simTime: t, aircraft: 'C172',
    lat: 40.4719 + 0.05 * Math.sin(angle), lon: -3.5626 + 0.07 * Math.cos(angle),
    altFt: 4500 + 300 * Math.sin(angle * 2), iasKt: 105 + 5 * Math.sin(t / 7),
    gsKt: 112 + 6 * Math.sin(t / 9), hdgMag: ((angle * 180 / Math.PI) + 90) % 360,
    vsFpm: 300 * 2 * Math.cos(angle * 2) * (2 * Math.PI / 120) * 60, weightKg: 1050 - t * 0.01,
    onGround: false, hdgTrue: ((angle * 180 / Math.PI) + 90) % 360, elevFt: 4500,
    oatC: 6, qnhHpa: 1013, windDirTrue: 270, windKt: 8,
    acf: { vso: 40, vs: 48, mtowKg: 1111, emptyKg: 767, engines: 1, engineType: 0, maxThrust: 0, maxPower: 119000 },
  };
}

function frame(text) {
  const payload = Buffer.from(text);
  const len = payload.length;
  const header = len < 126 ? Buffer.from([0x81, len])
    : len < 65536 ? Buffer.from([0x81, 126, len >> 8, len & 255])
    : (() => { const h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(len), 2); return h; })();
  return Buffer.concat([header, payload]);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/api/state') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(state()));
  }
  if (url.pathname === '/api/load' && req.method === 'POST') {
    const payloadKg = Number(url.searchParams.get('payloadKg')), fuelKg = Number(url.searchParams.get('fuelKg'));
    let error = '', limitKg = 0;
    const ours = ownPayloadKg !== null && Math.abs(load.payloadKg - ownPayloadKg) < 2;
    if (flying || cruising) error = 'not_stopped';
    else if (url.searchParams.get('restore') === '1') {
      if (ours && kept) { Object.assign(load, kept); ownPayloadKg = kept = null; }
    }
    else if (120327 + payloadKg + fuelKg > 242000) { error = 'over_mtow'; limitKg = 242000; }
    else {
      if (!ours) kept = { ...load };
      ownPayloadKg = payloadKg;
      if (!process.env.EFB_TERCO) Object.assign(load, { payloadKg, fuelKg });
    }
    await new Promise((r) => setTimeout(r, 1000));
    res.writeHead(error ? 409 : 200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error, limitKg, ...load }));
  }
  // Ruta del FMS en crucero a LEBL, con llegada, aproximación y frustrada.
  if (url.pathname === '/api/route') {
    const legs = cruising ? [['LEMD', 40.4936, -3.5668], ['PINAR', 40.63, -2.6], ['SEGRE', 41.02, -1.0], ['CASPE', 41.27, 0.2], ['', null, null],
      ['SLL', 41.52, 2.11], ['TEBLA', 41.42, 2.42], ['RW24R', 41.306, 2.094], ['VIBOK', 41.12, 1.75]] : [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ next: cruising ? 3 : -1, legs: legs.map(([id, lat, lon]) => ({ id, lat, lon })) }));
  }
  // Solo aquí: imita la tablet propia del avión cambiando la carga.
  if (url.pathname === '/mock/payload' && req.method === 'POST') {
    load.payloadKg = Number(url.searchParams.get('kg'));
    res.writeHead(204);
    return res.end();
  }
  if (url.pathname === '/api/airport') {
    const icao = url.searchParams.get('icao')?.toUpperCase();
    const a = icao ? airports[icao] : airports.LEMD;
    res.writeHead(a ? 200 : 404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(a ? { ...a, distanceNm: icao ? null : 0.8 } : { error: 'not_found' }));
  }
  // Vuelos grabados, como los da el plugin.
  if (url.pathname === '/api/flights') {
    const dir = process.env.EFB_VUELOS, end = `_${url.searchParams.get('aircraft')}.csv`;
    const names = dir ? (await readdir(dir)).filter((n) => n.startsWith('flight_') && n.endsWith(end)).sort().reverse() : [];
    const files = await Promise.all(names.map(async (name) => ({ name, bytes: (await stat(join(dir, name))).size })));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ files }));
  }
  if (url.pathname === '/api/flight') {
    const name = url.searchParams.get('name') ?? '';
    const ok = process.env.EFB_VUELOS && /^flight_[\w-]+\.csv$/.test(name);
    res.writeHead(ok ? 200 : 404, { 'Content-Type': 'text/csv' });
    return res.end(ok ? await readFile(join(process.env.EFB_VUELOS, name)) : '');
  }
  if (url.pathname === '/api/mlw') {
    const csv = process.env.EFB_MLW ? await readFile(process.env.EFB_MLW, 'utf8').catch(() => null) : null;
    res.writeHead(csv === null ? 404 : 200, { 'Content-Type': 'text/csv' });
    return res.end(csv ?? '');
  }
  const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
  if (rel.includes('..')) { res.writeHead(400); return res.end(); }
  try {
    const body = await readFile(join(webRoot, rel));
    res.writeHead(200, { 'Content-Type': types[extname(rel)] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404); res.end('Not found');
  }
});

server.on('upgrade', (req, socket) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws') return socket.destroy();
  const accept = createHash('sha1')
    .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
    .digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const timer = setInterval(() => socket.write(frame(JSON.stringify(state()))), 100);
  clients.add(socket);
  for (const m of sharedInputs.values()) socket.write(frame(m));
  const stop = () => { clearInterval(timer); clients.delete(socket); socket.destroy(); };
  let pending = Buffer.alloc(0);
  socket.on('data', (buf) => {
    pending = Buffer.concat([pending, buf]);
    for (;;) {
      const f = readFrame(pending);
      if (!f) break;
      pending = pending.subarray(f.size);
      if (f.opcode === 0x8) return stop();
      if (f.opcode === 0x1) onText(f.payload.toString('utf8'));
    }
  });
  socket.on('close', stop);
  socket.on('error', stop);
});

// Datos de DISPATCH, TAKEOFF y LANDING, como hace el plugin:
// guarda el último mensaje de cada tipo y lo reenvía a todas las tablets.
const clients = new Set();
const sharedInputs = new Map();
function onText(text) {
  let msg;
  try { msg = JSON.parse(text); } catch { return; }
  if (msg.type !== 'inputs' || !['dispatch', 'takeoff', 'landing'].includes(msg.kind)) return;
  if (process.env.EFB_DEBUG) console.log(text);
  sharedInputs.set(msg.kind, text);
  for (const c of clients) c.write(frame(text));
}

// Lee una trama WebSocket del cliente (siempre enmascarada). null si está incompleta.
function readFrame(buf) {
  if (buf.length < 2) return null;
  const opcode = buf[0] & 0x0f;
  let len = buf[1] & 0x7f;
  let off = 2;
  if (len === 126) { if (buf.length < 4) return null; len = buf.readUInt16BE(2); off = 4; }
  else if (len === 127) { if (buf.length < 10) return null; len = Number(buf.readBigUInt64BE(2)); off = 10; }
  const masked = buf[1] & 0x80;
  const maskOff = off;
  if (masked) off += 4;
  if (buf.length < off + len) return null;
  const payload = Buffer.from(buf.subarray(off, off + len));
  if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskOff + (i & 3)];
  return { opcode, payload, size: off + len };
}

server.listen(port, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Servidor de pruebas en http://localhost:${port}`);
  for (const ip of ips) console.log(`  desde la tablet: http://${ip}:${port}`);
});
