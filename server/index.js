import path from 'node:path';
import { pathToFileURL } from 'node:url';
import tzLookup from 'tz-lookup';
import { createServer, listen, HttpError } from './http.js';
import { loadArea } from './tiles.js';
import { search } from './search.js';
import { buildGraph } from './graph.js';
import { heightMap, shadeDay } from './shade.js';
import { daylightSteps, tzOffset } from '../engine/sun.js';
import { prepare, nearestNode, route, shadeAt } from '../engine/route.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const RADIUS = 620, CAST = 900; // walkable half-width, and how far out a building may throw shade from
export const CITIES = [
  { id: 'new-york', name: 'New York', area: 'Midtown', lat: 40.7536, lon: -73.9832 },
  { id: 'seville', name: 'Seville', area: 'Casco Antiguo', lat: 37.3905, lon: -5.9930 },
  { id: 'dubai', name: 'Dubai', area: 'Downtown', lat: 25.1935, lon: 55.2760 },
  { id: 'barcelona', name: 'Barcelona', area: 'Eixample', lat: 41.3915, lon: 2.1649 },
  { id: 'tokyo', name: 'Tokyo', area: 'Shinjuku', lat: 35.6917, lon: 139.6970 },
  { id: 'phoenix', name: 'Phoenix', area: 'Downtown', lat: 33.4500, lon: -112.0730 },
];

// Small LRU of promises: concurrent requests share one computation, and failures are not kept.
function lru(max) {
  const m = new Map();
  return (key, make) => {
    if (m.has(key)) { const v = m.get(key); m.delete(key); m.set(key, v); return v; }
    const v = make();
    m.set(key, v);
    v.catch(() => m.delete(key));
    if (m.size > max) m.delete(m.keys().next().value);
    return v;
  };
}
// The same for everyone, so a CDN can keep it. Browsers still ask each time.
const SHARED = { 'Cache-Control': 'public, max-age=0, s-maxage=86400' };
const areas = lru(12), days = lru(24), searches = lru(200), forecasts = lru(50);

function coords(get) {
  const lat = Number(get('lat')), lon = Number(get('lon'));
  if (get('lat') == null || get('lon') == null || !(Math.abs(lat) <= 80) || !(Math.abs(lon) <= 180)) throw new HttpError(400, 'lat and lon must be valid coordinates.');
  return { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4 };
}
// Vercel adds these headers. They are city level at best.
function roughly(req) {
  const h = req?.headers || {}, lat = Number(h['x-vercel-ip-latitude'] || NaN), lon = Number(h['x-vercel-ip-longitude'] || NaN);
  if (!(Math.abs(lat) <= 80) || !(Math.abs(lon) <= 180)) return null;
  let city = '';
  try { city = decodeURIComponent(h['x-vercel-ip-city'] || '').slice(0, 60); } catch { /* leave it blank */ }
  return { lat: Math.round(lat * 1e3) / 1e3, lon: Math.round(lon * 1e3) / 1e3, city };
}
const today = (tz) => new Date(Date.now() + tzOffset(Date.now(), tz)).toISOString().slice(0, 10);
function dateOf(value, tz) {
  if (!value) return today(tz);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new HttpError(400, 'date must be YYYY-MM-DD.');
  return value;
}

function getArea({ lat, lon }) {
  return areas(`${lat},${lon}`, async () => {
    const raw = await loadArea(lat, lon, CAST).catch((e) => { console.error(e.message); throw new HttpError(502, 'The map source is not answering. Try again in a moment.'); });
    const graph = buildGraph(raw.segments, RADIUS);
    if (graph.len.length < 20) throw new HttpError(404, 'There are not enough mapped streets here to plan a walk.');
    return { lat, lon, tz: tzLookup(lat, lon), raw, graph, map: heightMap(raw, CAST) };
  });
}

function getDay(area, date) {
  return days(`${area.lat},${area.lon},${date}`, async () => {
    const steps = daylightSteps(date, area.lat, area.lon, area.tz);
    if (!steps.length) throw new HttpError(422, 'The sun does not rise here on that date.');
    return { steps, bytes: await shadeDay(area.map, area.graph, { date, steps, lat: area.lat, lon: area.lon, tz: area.tz }) };
  });
}

const json = async (url) => {
  const r = await fetch(url, { headers: { 'User-Agent': 'umbra-shade-router' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new HttpError(502, 'An outside service is not answering.');
  return r.json();
};

export const routes = {
  'GET /api/cities': () => CITIES.map((c) => ({ ...c, tz: tzLookup(c.lat, c.lon) })),

  'GET /api/search': async ({ query, req }) => {
    const q = (query.get('q') || '').trim().slice(0, 500);
    if (q.length < 2) return { items: [], missing: '' };
    const near = query.get('lat') ? coords((k) => query.get(k)) : roughly(req);
    return searches(`${q.toLowerCase()}|${near ? `${near.lat.toFixed(1)},${near.lon.toFixed(1)}` : ''}`, () => search(q, near).catch((e) => {
      console.error('search:', e.message);
      throw new HttpError(502, 'Place search is not answering. Pick a city from the list.');
    }));
  },

  // The visitor's city, going by their network address. Used only when they have not shared a location.
  'GET /api/where': ({ req }) => roughly(req) || {},

  'GET /api/area': async ({ query }) => {
    const { raw, graph, ...a } = await getArea(coords((k) => query.get(k)));
    const inner = (r) => r.some(([x, y]) => Math.abs(x) < RADIUS + 120 && Math.abs(y) < RADIUS + 120);
    const value = { lat: a.lat, lon: a.lon, tz: a.tz, name: raw.name, guessed: raw.guessed, radius: RADIUS, places: raw.places, streets: raw.streets, buildings: raw.buildings.filter((b) => inner(b.rings[0])), green: raw.green, wood: raw.wood, water: raw.water, graph };
    return { raw: Buffer.from(JSON.stringify(value)), type: 'application/json', headers: SHARED };
  },

  // Binary: one byte of shade per street segment per 15-minute step. The step times travel in a header.
  'GET /api/shade': async ({ query }) => {
    const area = await getArea(coords((k) => query.get(k)));
    const { steps, bytes } = await getDay(area, dateOf(query.get('date'), area.tz));
    return { raw: Buffer.from(bytes.buffer), type: 'application/octet-stream', headers: { 'X-Steps': steps.join(','), ...(query.get('date') ? SHARED : {}) } };
  },

  'GET /api/weather': async ({ query }) => {
    const { lat, lon } = coords((k) => query.get(k));
    return forecasts(`${lat.toFixed(2)},${lon.toFixed(2)},${new Date().toISOString().slice(0, 13)}`, async () => {
      const r = await json(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lon.toFixed(2)}&hourly=apparent_temperature,uv_index&timezone=auto&forecast_days=1`);
      return { feels: r.hourly.apparent_temperature, uv: r.hourly.uv_index };
    });
  },

  // For other developers: the whole calculation in one call. from/to are [lat, lon]; time is local "HH:MM".
  'POST /api/route': async ({ body }) => {
    const area = await getArea(coords((k) => body[k]));
    const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(body.time || '');
    if (!t) throw new HttpError(400, 'time must be HH:MM.');
    const k = 111320, kx = k * Math.cos(area.lat * Math.PI / 180);
    const local = (p) => {
      if (!Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)) throw new HttpError(400, 'from and to must be [lat, lon].');
      const q = [(p[1] - area.lon) * kx, (p[0] - area.lat) * k];
      if (Math.max(...q.map(Math.abs)) > RADIUS) throw new HttpError(400, `from and to must be within ${RADIUS} m of lat, lon.`);
      return q;
    };
    const from = local(body.from), to = local(body.to);
    const { steps, bytes } = await getDay(area, dateOf(body.date, area.tz));
    const g = prepare(area.graph), a = nearestNode(g, ...from), b = nearestNode(g, ...to);
    const shade = shadeAt(bytes, g.m, (t[1] * 60 + +t[2] - steps[0]) / 15);
    const avoid = Math.min(10, Math.max(0, Number(body.avoid ?? 3) || 0));
    const pack = (r) => r && { ...r, path: r.path.map((n) => [area.lat + g.nodes[2 * n + 1] / k, area.lon + g.nodes[2 * n] / kx]) };
    return { fastest: pack(route(g, a, b, shade, 0)), coolest: pack(route(g, a, b, shade, avoid)) };
  },
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  listen(createServer({ routes, mounts: { '/': path.join(ROOT, 'public'), '/engine/': path.join(ROOT, 'engine'), '/vendor/three/': path.join(ROOT, 'node_modules/three') } }), 'Umbra', 4101);
}
