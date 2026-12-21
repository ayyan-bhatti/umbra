// A tiny HTTP layer: router, static files, gzip, rate limiting, security headers.
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gzip as gzipCb } from 'node:zlib';
import { promisify } from 'node:util';
import path from 'node:path';

const gzip = promisify(gzipCb);
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon' };
const COMPRESSIBLE = /text|json|javascript|svg|octet-stream/;

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function send(req, res, status, body, type, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', ...headers };
  if (buf.length > 1024 && COMPRESSIBLE.test(type) && /\bgzip\b/.test(req.headers['accept-encoding'] || '')) {
    buf = await gzip(buf);
    h['Content-Encoding'] = 'gzip';
    h.Vary = 'Accept-Encoding';
  }
  h['Content-Length'] = buf.length;
  res.writeHead(status, h);
  res.end(req.method === 'HEAD' ? undefined : buf);
}

function csp(html) {
  // Inline scripts (an import map) are allowed by hash, so nothing else inline can run.
  const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
    .map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  return `default-src 'self'; script-src 'self' ${hashes.join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`;
}

async function readBody(req, limit) {
  if (process.env.VERCEL) { // Vercel has already read and parsed the body
    let body;
    try { body = req.body ?? {}; } catch { throw new HttpError(400, 'The request was not valid JSON.'); }
    if (typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
    return body;
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'That is too much text. Trim it and try again.');
    chunks.push(c);
  }
  if (!size) return {};
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'The request was not valid JSON.'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Expected a JSON object.');
  return body;
}

/**
 * routes: { 'GET /api/x': async ({ query, body, req }) => value }
 * A handler returns a plain value (sent as JSON) or { raw, type, headers }.
 * mounts: { '/': dir, '/vendor/': dir }
 */
export function createServer({ routes, mounts, perMinute = 240, bodyLimit = 64 * 1024 }) {
  const hits = new Map();
  setInterval(() => hits.clear(), 60_000).unref();
  const mountList = Object.entries(mounts).sort((a, b) => b[0].length - a[0].length);

  async function serveStatic(req, res, pathname) {
    const [prefix, dir] = mountList.find(([p]) => pathname.startsWith(p));
    const root = path.resolve(dir);
    let file = path.resolve(root, pathname.slice(prefix.length) || 'index.html');
    if (!file.startsWith(root + path.sep)) throw new HttpError(404, 'Not found');
    if (!path.extname(file)) file += '.html';
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw new HttpError(404, 'Not found');
    const etag = `W/"${info.size}-${Math.floor(info.mtimeMs)}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    const buf = await readFile(file);
    const headers = { ETag: etag, 'Cache-Control': type === 'font/woff2' ? 'public, max-age=31536000' : 'no-cache' };
    if (type.startsWith('text/html')) headers['Content-Security-Policy'] = csp(buf.toString('utf8'));
    return send(req, res, 200, buf, type, headers);
  }

  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      let pathname;
      try { pathname = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad path'); }
      if (pathname.includes('\0')) throw new HttpError(400, 'Bad path');
      if (pathname.startsWith('/api/')) {
        const ip = (process.env.VERCEL && req.headers['x-real-ip']) || req.socket.remoteAddress;
        const n = (hits.get(ip) || 0) + 1;
        hits.set(ip, n);
        if (n > perMinute) throw new HttpError(429, 'Too many requests. Wait a minute and try again.');
        const handler = routes[`${req.method} ${pathname}`];
        if (!handler) throw new HttpError(404, 'No such endpoint');
        if (req.method === 'POST' && !/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Send JSON.');
        const body = req.method === 'POST' ? await readBody(req, bodyLimit) : {};
        const out = await handler({ query: url.searchParams, body, req });
        if (out?.raw) return await send(req, res, 200, out.raw, out.type, { 'Cache-Control': 'no-cache', ...out.headers });
        return await send(req, res, 200, JSON.stringify(out), 'application/json', { 'Cache-Control': 'no-store' });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
      await serveStatic(req, res, pathname);
    } catch (err) {
      const status = err.status || 500;
      if (status === 500) console.error(err);
      if (res.headersSent) return res.end();
      await send(req, res, status, JSON.stringify({ error: status === 500 ? 'Something broke on our side.' : err.message }), 'application/json');
    }
  });
}

export function listen(server, name, defaultPort) {
  const port = Number(process.env.PORT) || defaultPort;
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is busy. Set PORT to another number and try again.` : e);
    process.exit(1);
  });
  server.listen(port, () => console.log(`${name} is running at http://localhost:${port}`));
}
