// Place search: OpenStreetMap through Photon, with Overture's business listings for what it lacks.
import { VectorTile } from '@mapbox/vector-tile';
import * as pbf from 'pbf';
import { overtureTile } from './overture.js';
import { cachedTile } from './tiles.js';

const Reader = pbf.PbfReader || pbf.default;
const Z = 14, N = 2 ** Z;
const plain = (s) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.3, (a.lon - b.lon) * 111.3 * Math.cos(a.lat * Math.PI / 180));

/** "31.48, 73.10", or a full Google Maps link, as { lat, lon }. */
export function parseCoords(text) {
  const n = '(-?\\d{1,3}\\.\\d+)';
  const m = text.match(new RegExp(`!3d${n}!4d${n}`)) || text.match(new RegExp(`@${n},${n}`)) || text.match(new RegExp(`^\\(?\\s*${n}\\s*,\\s*${n}\\s*\\)?$`));
  if (!m) return null;
  const lat = +m[1], lon = +m[2];
  return Math.abs(lat) <= 80 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

async function photon(q, near) {
  const p = new URLSearchParams({ q, limit: 6, lang: 'en', ...(near && { lat: near.lat.toFixed(1), lon: near.lon.toFixed(1) }) });
  const ask = () => fetch(`https://photon.komoot.io/api/?${p}`, { headers: { 'User-Agent': 'umbra-shade-router' }, signal: AbortSignal.timeout(8000) });
  let r = await ask();
  if (r.status >= 500 || r.status === 429) { await new Promise((ok) => { setTimeout(ok, 500); }); r = await ask(); } // it is a shared free service, and sometimes busy
  if (!r.ok) throw new Error(`photon ${r.status}`);
  return (await r.json()).features.map(({ properties: p, geometry: { coordinates: [lon, lat] } }) => ({
    name: p.name || p.street || p.city, area: [...new Set([p.city, p.state, p.country])].filter((x) => x && x !== p.name).join(', '), lat, lon, spot: p.type === 'house',
  })).filter((x) => x.name);
}

/** Businesses within about 3 km whose name contains every word. */
async function listings(words, near) {
  const r = near.lat * Math.PI / 180, cx = Math.floor((near.lon + 180) / 360 * N), cy = Math.floor((1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * N);
  const want = plain(words).split(' ').filter(Boolean), found = new Map();
  if (!want.length) return [];
  await Promise.all([-1, 0, 1].flatMap((dx) => [-1, 0, 1].map(async (dy) => {
    const buf = await cachedTile(`p-${Z}-${cx + dx}-${cy + dy}.pbf`, () => overtureTile('places', Z, cx + dx, cy + dy));
    if (!buf.length) return;
    const layer = new VectorTile(new Reader(buf)).layers.place;
    for (let i = 0; i < (layer?.length || 0); i++) {
      const f = layer.feature(i), name = String(f.properties['@name'] || ''), key = ` ${plain(name)}`;
      if (!(f.properties.confidence > .3) || !want.every((w) => key.includes(` ${w}`))) continue;
      const [lon, lat] = f.toGeoJSON(cx + dx, cy + dy, Z).geometry.coordinates;
      found.set(key, { name: name.slice(0, 80), area: '', lat, lon, spot: true });
    }
  })));
  return [...found.values()].sort((a, b) => km(near, a) - km(near, b)).slice(0, 4);
}

const PATIENCE = 6000; // ms: a slow second source must not hold up the first
const inTime = (p) => Promise.race([p, new Promise((_, no) => { setTimeout(() => no(new Error('too slow')), PATIENCE).unref(); })]);

/** Returns { items, missing, far }. `far` means nothing was found in the searcher's own area. `missing` is the part of the query no source knows, when only the neighbourhood was found. */
export async function search(q, near, { geocode = photon, business = listings } = {}) {
  const at = parseCoords(q);
  if (at) return { items: [{ name: 'Dropped pin', area: `${at.lat.toFixed(4)}, ${at.lon.toFixed(4)}`, ...at, spot: true }], missing: '' };
  const local = (words, where) => inTime(business(words, where)).catch((e) => { console.error('listings:', e.message); return []; });
  const items = await geocode(q, near);
  if (items.length) {
    const far = near && items.every((x) => km(near, x) > 40);
    const shops = far ? await local(q, near) : [];
    return { items: [...shops, ...items], missing: '', far: !!far && !shops.length };
  }
  // "urban spice millat town faisalabad": nothing has that whole name, so find the area, then look for the shop inside it.
  const words = q.split(/[\s,]+/).filter(Boolean);
  // The search is fuzzy, so prefer the first split where a result really contains every word of the area.
  let best = null;
  for (let cut = 1; cut < Math.min(words.length, 5); cut++) {
    const areas = await geocode(words.slice(cut).join(' '), near), want = plain(words.slice(cut).join(' ')).split(' ');
    const exact = areas.filter((a) => want.every((w) => ` ${plain(`${a.name} ${a.area || ''}`)} `.includes(` ${w} `)));
    if (areas.length) best ??= { cut, areas };
    if (exact.length) { best = { cut, areas: [...exact, ...areas.filter((a) => !exact.includes(a))] }; break; }
  }
  if (best) {
    const { cut, areas } = best, name = words.slice(0, cut).join(' '), shops = await local(name, areas[0]);
    return { items: [...shops, ...areas].slice(0, 7), missing: shops.length ? '' : name };
  }
  return { items: near ? await local(q, near) : [], missing: '' };
}
