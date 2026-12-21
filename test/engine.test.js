import test from 'node:test';
import assert from 'node:assert/strict';
import { sunPosition, localToUtc, daylightSteps } from '../engine/sun.js';
import { prepare, route, nearestNode, shadeAt } from '../engine/route.js';
import { buildGraph } from '../server/graph.js';
import { pickPlaces } from '../server/tiles.js';
import { search, parseCoords } from '../server/search.js';
import { keyPoints, directionsUrl } from '../public/js/handoff.js';
import { heightMap, isShaded } from '../server/shade.js';

const deg = 180 / Math.PI;

test('sun: London midsummer noon is high and south', () => {
  const s = sunPosition(Date.UTC(2026, 5, 21, 12, 2), 51.5, 0);
  assert.ok(Math.abs(s.alt * deg - 61.9) < 0.5);
  assert.ok(Math.abs(s.az * deg - 180) < 2);
});
test('sun: rises in the east', () => {
  const s = sunPosition(Date.UTC(2026, 2, 20, 7), 51.5, 0);
  assert.ok(s.az * deg > 80 && s.az * deg < 110);
});
test('local time respects daylight saving', () => {
  assert.equal(localToUtc('2026-07-01', 720, 'America/New_York'), Date.UTC(2026, 6, 1, 16));
  assert.equal(localToUtc('2026-01-01', 720, 'America/New_York'), Date.UTC(2026, 0, 1, 17));
});
test('polar night has no daylight steps', () => assert.equal(daylightSteps('2026-12-21', 78, 15, 'Arctic/Longyearbyen').length, 0));

const seg = (a, b, bridge = false) => ({ a, b, bridge, narrow: false });
test('graph: a crossing becomes a junction, a bridge does not', () => {
  assert.equal(buildGraph([seg([-50, 0], [50, 0]), seg([0, -50], [0, 50])], 100).len.length, 4);
  assert.equal(buildGraph([seg([-50, 0], [50, 0]), seg([0, -50], [0, 50], true)], 100).len.length, 1);
});
test('graph: near-miss T-junctions weld', () => {
  assert.equal(buildGraph([seg([-50, 0], [50, 0]), seg([0, 1], [0, 50])], 100).len.length, 3);
});

test('shade: a 20 m tower under a 45 degree southern sun shades only its north side', () => {
  const map = heightMap({ wood: [], buildings: [{ h: 20, lo: 0, rings: [[[-10, -10], [10, -10], [10, 10], [-10, 10]]] }] }, 100);
  const sun = { alt: Math.PI / 4, az: Math.PI };
  assert.equal(isShaded(map, 0, 20, sun), true);
  assert.equal(isShaded(map, 0, 40, sun), false);
  assert.equal(isShaded(map, 0, -20, sun), false);
});

test('places: a crowded square keeps its three best landmarks, without repeats', () => {
  const at = (name, kind, x = 10) => ({ name, kind, rank: 1, x, y: 10 });
  const got = pickPlaces([at('Cafe', 'cafe'), at('Station', 'railway'), at('Station', 'railway'), at('Clinic', 'hospital'), at('Garden', 'park'), at('Far bank', 'bank', 500)]);
  assert.deepEqual(got.map((p) => p.name), ['Station', 'Clinic', 'Garden', 'Far bank']);
});

test('routing: takes the shady detour only when asked', () => {
  // 0-1 direct and sunny (100 m); 0-2-1 shady (140 m)
  const g = prepare({ nodes: [0, 0, 100, 0, 50, 50], edges: [0, 1, 0, 2, 2, 1], len: [100, 70, 70] });
  const shade = (e) => (e === 0 ? 0 : 1);
  assert.deepEqual(route(g, 0, 1, shade, 0).path, [0, 1]);
  const cool = route(g, 0, 1, shade, 3);
  assert.deepEqual(cool.path, [0, 2, 1]);
  assert.equal(cool.shade, 1);
  assert.deepEqual(cool.legs, [[70, 1], [70, 1]]);
  assert.equal(nearestNode(g, 90, 5), 1);
});
test('routing: unreachable gives null', () => {
  assert.equal(route(prepare({ nodes: [0, 0, 1, 1], edges: [], len: [] }), 0, 1, () => 1, 0), null);
});
test('shade matrix interpolates and clamps', () => {
  const b = Uint8Array.from([0, 255]);
  assert.equal(shadeAt(b, 1, 0.5)(0), 0.5);
  assert.equal(shadeAt(b, 1, 9)(0), 1);
});

test('search: finds the area when the shop itself is unknown', async () => {
  const area = { name: 'Millat Town', lat: 31.49, lon: 73.1 };
  const geocode = async (q) => (q === 'millat town' ? [area] : []);
  assert.deepEqual(await search('urban spice millat town', null, { geocode, business: async () => [] }), { items: [area], missing: 'urban spice' });
  const shop = { name: 'Urban Spice', lat: 31.491, lon: 73.1 };
  assert.deepEqual(await search('urban spice millat town', null, { geocode, business: async (w) => (w === 'urban spice' ? [shop] : []) }), { items: [shop, area], missing: '' });
});
test('search: reads coordinates and Google Maps links', () => {
  assert.deepEqual(parseCoords('31.4843, 73.1064'), { lat: 31.4843, lon: 73.1064 });
  assert.deepEqual(parseCoords('https://www.google.com/maps/place/X/@31.1,73.1,17z/data=!3d31.4843!4d73.1064'), { lat: 31.4843, lon: 73.1064 });
  assert.equal(parseCoords('221 Baker Street, London'), null);
});

test('handoff: keeps the corners of a route, within the limit', () => {
  const line = [[0, 0], [50, 0], [100, 0], [100, 50], [100, 100], [200, 100]];
  assert.deepEqual(keyPoints(line, 9), [[100, 0], [100, 100]]);
  assert.equal(keyPoints(line, 1).length, 1);
  assert.equal(new URL(directionsUrl(line, (p) => p, true)).searchParams.get('waypoints'), '100.000000,0.000000|100.000000,100.000000');
});
