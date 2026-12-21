// Turns OpenFreeMap vector tiles (OpenStreetMap data) into buildings, greenery, water and street lines, in metres around a point.
import { VectorTile } from '@mapbox/vector-tile';
import * as pbf from 'pbf';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { overtureTile } from './overture.js';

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

export async function cachedTile(name, load) {
  const file = path.join(CACHE, name);
  const cached = await readFile(file).catch(() => null);
  if (cached) return cached;
  const buf = await load();
  if (buf.length) {
    await mkdir(CACHE, { recursive: true });
    await writeFile(file, buf);
  }
  return buf;
}
const tile = (x, y) => cachedTile(`${Z}-${x}-${y}.pbf`, async () => {
  const url = (await tileTemplate()).replace('{z}', Z).replace('{x}', x).replace('{y}', y);
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (res.status === 404 || res.status === 204) return Buffer.alloc(0);
  if (!res.ok) throw new Error(`map tile ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
});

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

const SPARSE = 800; // fewer buildings than this in 3 square km usually means an unfinished map, so see if Overture knows more
const GUESS = 6;    // metres, for a traced building nobody has measured: about two storeys
// Places worth walking to, most useful as landmarks first.
const KINDS = ['railway', 'hospital', 'park', 'attraction', 'museum', 'college', 'school', 'place_of_worship', 'town_hall', 'library', 'stadium', 'shop', 'grocery', 'lodging', 'cafe', 'restaurant', 'fast_food', 'bakery', 'pharmacy', 'bank'];
const nameOf = (p) => String(p['name:en'] || p.name_en || p.name || '').slice(0, 60);

/** Up to three landmarks per 150 m square, so one busy block cannot crowd out the rest. */
export function pickPlaces(all, max = 140) {
  const cells = new Map(), seen = new Set(), out = [];
  for (const p of all.sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.rank - b.rank)) {
    const cell = `${Math.floor(p.x / 150)},${Math.floor(p.y / 150)}`, n = cells.get(cell) || 0;
    if (n >= 3 || seen.has(p.name)) continue;
    seen.add(p.name);
    cells.set(cell, n + 1);
    out.push({ name: p.name, kind: p.kind, x: p.x, y: p.y });
    if (out.length === max) break;
  }
  return out;
}

export async function loadArea(lat, lon, radius) {
  const r = lat * Math.PI / 180;
  const fx = (lon + 180) / 360 * N, fy = (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * N;
  const metresPerTile = 40075016.686 * Math.cos(r) / N, span = radius / metresPerTile;
  const jobs = [];
  for (let x = Math.floor(fx - span); x <= Math.floor(fx + span); x++) for (let y = Math.floor(fy - span); y <= Math.floor(fy + span); y++) jobs.push([x, y]);
  const out = { buildings: [], green: [], wood: [], water: [], segments: [], places: [], streets: [], name: '', guessed: 0 };
  const spots = [], roads = new Map(), quarters = [];
  let unmeasured = 0;

  const open = async (source, [tx, ty], read) => {
    const buf = await source(((tx % N) + N) % N, ty);
    if (!buf.length) return;
    const t = new VectorTile(new Reader(buf));
    const m = (p) => [Math.round((tx + p.x / EXTENT - fx) * metresPerTile * 10) / 10, Math.round(-(ty + p.y / EXTENT - fy) * metresPerTile * 10) / 10];
    const near = (ring, pad) => ring.some(([x, y]) => Math.abs(x) < pad && Math.abs(y) < pad);
    const each = (name, fn) => { const l = t.layers[name]; if (l) for (let i = 0; i < l.length; i++) fn(l.feature(i)); };
    const polys = (f) => (f.type === 3 ? polygons(f.loadGeometry().map((ring) => ring.map(m))) : []);
    read({ m, near, each, polys });
  };

  await Promise.all(jobs.map((job) => open(tile, job, ({ m, near, each, polys }) => {

    each('building', (f) => {
      const { render_height: h = 5, render_min_height: lo = 0, hide_3d } = f.properties;
      if (hide_3d) return;
      if (h === 5) unmeasured++;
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
    each('poi', (f) => {
      const p = f.properties, name = nameOf(p);
      if (f.type !== 1 || !name || !KINDS.includes(p.class) || (p.class === 'hospital' && p.subclass !== 'hospital')) return;
      const [x, y] = m(f.loadGeometry()[0][0]);
      if (near([[x, y]], radius * .68)) spots.push({ name, kind: p.class, rank: p.rank || 99, x, y });
    });
    each('transportation_name', (f) => {
      const p = f.properties, name = nameOf(p);
      if (f.type !== 2 || !name || !WALKABLE.has(p.class) || p.subclass === 'steps') return;
      for (const line of f.loadGeometry()) for (let i = 1; i < line.length; i++) {
        const c = clip(line[i - 1], line[i]);
        if (!c) continue;
        const [a, b] = c.map(m), len = Math.hypot(b[0] - a[0], b[1] - a[1]), mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        if (near([mid], radius * .68) && len > (roads.get(name)?.len || 25)) roads.set(name, { name, a, b, len });
      }
    });
    each('place', (f) => {
      if (f.type !== 1) return;
      const [x, y] = m(f.loadGeometry()[0][0]), kind = f.properties.class, local = ['neighbourhood', 'quarter', 'suburb'].includes(kind);
      if (local || ['village', 'town', 'city'].includes(kind)) quarters.push({ name: nameOf(f.properties), d: Math.hypot(x, y) + (local ? 0 : 1500) });
    });
  })));

  if (out.buildings.length < SPARSE) {
    const extra = [];
    let guessed = 0;
    await Promise.all(jobs.map((job) => open((x, y) => cachedTile(`o-${Z}-${x}-${y}.pbf`, () => overtureTile('buildings', Z, x, y)), job, ({ near, each, polys }) => {
      each('building', (f) => {
        const { height, num_floors, min_height, is_underground } = f.properties;
        if (is_underground) return;
        const h = Number(height) || Number(num_floors) * 3.2 || 0;
        for (const rings of polys(f)) if (near(rings[0], radius)) { if (!h) guessed++; extra.push({ h: Math.max(3, h || GUESS), lo: Number(min_height) || 0, rings }); }
      });
    }))).then(() => {
      if (extra.length > out.buildings.length * 1.3) { out.buildings = extra; unmeasured = guessed; }
    }, (e) => console.error('Overture:', e.message)); // the plain map still works without it
  }

  // Few landmarks: add businesses from Overture that it is reasonably sure still exist.
  if (spots.length < 60) {
    await Promise.all(jobs.map((job) => open((x, y) => cachedTile(`p-${Z}-${x}-${y}.pbf`, () => overtureTile('places', Z, x, y)), job, ({ m, near, each }) => {
      each('place', (f) => {
        const name = String(f.properties['@name'] || '').slice(0, 60);
        if (f.type !== 1 || !name || !(f.properties.confidence >= .7)) return;
        const [x, y] = m(f.loadGeometry()[0][0]);
        if (near([[x, y]], radius * .68)) spots.push({ name, kind: 'shop', rank: 100, x, y });
      });
    }))).catch((e) => console.error('Overture:', e.message));
  }

  out.guessed = out.buildings.length ? Math.round(unmeasured / out.buildings.length * 100) / 100 : 1;
  out.places = pickPlaces(spots);
  out.streets = [...roads.values()].sort((a, b) => b.len - a.len).slice(0, 60).map(({ name, a, b }) => ({ name, a, b }));
  out.name = quarters.filter((q) => q.name).sort((a, b) => a.d - b.d)[0]?.name || out.streets[0]?.name || '';
  return out;
}
