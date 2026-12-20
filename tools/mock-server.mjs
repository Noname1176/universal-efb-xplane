#!/usr/bin/env node
// Servidor de pruebas sin X-Plane: sirve web/ y envía datos simulados por
// WebSocket con el mismo formato que el plugin.
//
//   node tools/mock-server.mjs [puerto]     (por defecto 8320)
//
// Sin dependencias: implementa solo lo mínimo de WebSocket (RFC 6455) para
// enviar mensajes de texto al navegador.

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { networkInterfaces } from 'node:os';

const port = Number(process.argv[2] ?? 8320);
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

// Vuelo simulado: un circuito alrededor de LEMD.
const t0 = Date.now();
function state() {
  const t = (Date.now() - t0) / 1000;
  const angle = t / 120 * 2 * Math.PI;
  return {
    type: 'state', valid: true, simTime: t, aircraft: 'C172',
    lat: 40.4719 + 0.05 * Math.sin(angle), lon: -3.5626 + 0.07 * Math.cos(angle),
    altFt: 4500 + 300 * Math.sin(angle * 2), iasKt: 105 + 5 * Math.sin(t / 7),
    gsKt: 112 + 6 * Math.sin(t / 9), hdgMag: ((angle * 180 / Math.PI) + 90) % 360,
    vsFpm: 300 * 2 * Math.cos(angle * 2) * (2 * Math.PI / 120) * 60, weightKg: 1050 - t * 0.01,
    onGround: false,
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
  const rel = normalize(url.pathname === '/' ? '/index.html' : url.pathname);
  if (rel.includes('..')) { res.writeHead(400); return res.end(); }
  try {
    const body = await readFile(join(webRoot, rel));
    res.writeHead(200, { 'Content-Type': types[extname(rel)] ?? 'application/octet-stream' });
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
  const stop = () => { clearInterval(timer); socket.destroy(); };
  socket.on('data', (buf) => { if ((buf[0] & 0x0f) === 0x8) stop(); }); // close frame
  socket.on('close', stop);
  socket.on('error', stop);
});

server.listen(port, '0.0.0.0', () => {
  const ips = Object.values(networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
  console.log(`Servidor de pruebas en http://localhost:${port}`);
  for (const ip of ips) console.log(`  desde la tablet: http://${ip}:${port}`);
});
