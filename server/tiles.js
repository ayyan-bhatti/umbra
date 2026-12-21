// Turns OpenFreeMap vector tiles (OpenStreetMap data) into buildings, greenery, water and street lines, in metres around a point.
import { VectorTile } from '@mapbox/vector-tile';
import * as pbf from 'pbf';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const Reader = pbf.PbfReader || pbf.default;
const Z = 14, N = 2 ** Z, EXTENT = 4096;
// Serverless hosts only allow writes to the temp folder.
const CACHE = process.env.VERCEL ? path.join(os.tmpdir(), 'umbra-tiles') : path.resolve(import.meta.dirname, '../data/tiles');
const WALKABLE = new Set(['trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service', 'path', 'track']);
const NOT_WALKABLE = new Set(['platform', 'corridor', 'cycleway']);
let template;

async function tileTemplate() {
  if (!template) {
    template = fetch('https://tiles.openfreemap.org/planet', { signal: AbortSignal.timeout(15000) })
      .then(async (r) => { if (!r.ok) throw new Error(`map index ${r.status}`); return (await r.json()).tiles[0]; });
    template.catch(() => { template = null; });
  }
  return template;
}

async function tile(x, y) {
  const file = path.join(CACHE, `${Z}-${x}-${y}.pbf`);
  const cached = await readFile(file).catch(() => null);
  if (cached) return cached;
  const url = (await tileTemplate()).replace('{z}', Z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404 || res.status === 204) return Buffer.alloc(0);
  if (!res.ok) throw new Error(`map tile ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(CACHE, { recursive: true });
  await writeFile(file, buf);
  return buf;
}

// Liang-Barsky clip of one segment to the tile square, so neighbouring tiles meet exactly at the seam.
function clip(a, b) {
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x], [dx, EXTENT - a.x], [-dy, a.y], [dy, EXTENT - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return [{ x: a.x + t0 * dx, y: a.y + t0 * dy }, { x: a.x + t1 * dx, y: a.y + t1 * dy }];
}

const area = (r) => { let s = 0; for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]); return s / 2; };

/** Vector-tile rings: an exterior and its holes wind in opposite directions. */
function polygons(rings) {
  const out = [];
  let sign = 0;
  for (const r of rings) {
    const a = area(r);
    if (Math.abs(a) < 1) continue;
    if (!sign) sign = Math.sign(a);
    if (Math.sign(a) === sign) out.push([r]); else out.at(-1)?.push(r);
  }
  return out;
}

export async function loadArea(lat, lon, radius) {
  const r = lat * Math.PI / 180;
  const fx = (lon + 180) / 360 * N, fy = (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * N;
  const metresPerTile = 40075016.686 * Math.cos(r) / N, span = radius / metresPerTile;
  const jobs = [];
  for (let x = Math.floor(fx - span); x <= Math.floor(fx + span); x++) for (let y = Math.floor(fy - span); y <= Math.floor(fy + span); y++) jobs.push([x, y]);
  const out = { buildings: [], green: [], wood: [], water: [], segments: [] };

  await Promise.all(jobs.map(async ([tx, ty]) => {
    const buf = await tile(((tx % N) + N) % N, ty);
    if (!buf.length) return;
    const t = new VectorTile(new Reader(buf));
    const m = (p) => [Math.round((tx + p.x / EXTENT - fx) * metresPerTile * 10) / 10, Math.round(-(ty + p.y / EXTENT - fy) * metresPerTile * 10) / 10];
    const near = (ring, pad) => ring.some(([x, y]) => Math.abs(x) < pad && Math.abs(y) < pad);
    const each = (name, fn) => { const l = t.layers[name]; if (l) for (let i = 0; i < l.length; i++) fn(l.feature(i)); };
    const polys = (f) => (f.type === 3 ? polygons(f.loadGeometry().map((ring) => ring.map(m))) : []);

    each('building', (f) => {
      const { render_height: h = 5, render_min_height: lo = 0, hide_3d } = f.properties;
      if (hide_3d) return;
      for (const rings of polys(f)) if (near(rings[0], radius)) out.buildings.push({ h: Math.max(3, Number(h) || 5), lo: Number(lo) || 0, rings });
    });
    each('landcover', (f) => {
      const c = f.properties.class;
      if (c === 'wood' || c === 'grass') out[c === 'wood' ? 'wood' : 'green'].push(...polys(f));
    });
    each('park', (f) => out.green.push(...polys(f)));
    each('water', (f) => out.water.push(...polys(f)));
    each('transportation', (f) => {
      const p = f.properties;
      if (f.type !== 2 || !WALKABLE.has(p.class) || NOT_WALKABLE.has(p.subclass) || p.ramp || p.brunnel === 'tunnel' || p.foot === 'no' || p.access === 'no') return;
      const bridge = p.brunnel === 'bridge', narrow = p.class === 'path' || p.class === 'track';
      for (const line of f.loadGeometry()) for (let i = 1; i < line.length; i++) {
        const c = clip(line[i - 1], line[i]);
        if (!c) continue;
        const [a, b] = c.map(m);
        if (near([a, b], radius)) out.segments.push({ a, b, bridge, narrow });
      }
    });
  }));
  return out;
}
