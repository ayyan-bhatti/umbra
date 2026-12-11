// Shade, by ray-marching a height map of the neighbourhood toward the sun.
import { sunPosition, localToUtc } from '../engine/sun.js';

const RES = 2; // metres per cell
const CANOPY = 8; // assumed height of mapped woodland, metres

export function heightMap(area, half) {
  const size = Math.ceil((half * 2) / RES), h = new Float32Array(size * size);
  const paint = (rings, height) => {
    // Even-odd scanline fill, so courtyards stay open to the sky.
    let lo = Infinity, hi = -Infinity;
    for (const [, y] of rings[0]) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    const r0 = Math.max(0, Math.floor((lo + half) / RES)), r1 = Math.min(size - 1, Math.ceil((hi + half) / RES));
    for (let r = r0; r <= r1; r++) {
      const y = (r + 0.5) * RES - half, xs = [];
      for (const ring of rings) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[j], [x2, y2] = ring[i];
        if ((y1 > y) !== (y2 > y)) xs.push(x1 + (y - y1) / (y2 - y1) * (x2 - x1));
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil((xs[k] + half) / RES - 0.5)), c1 = Math.min(size - 1, Math.floor((xs[k + 1] + half) / RES - 0.5));
        for (let c = c0; c <= c1; c++) if (h[r * size + c] < height) h[r * size + c] = height;
      }
    }
  };
  for (const p of area.wood) paint(p, CANOPY);
  let max = area.wood.length ? CANOPY : 0;
  // Parts that start above head height (arches, overhangs) still throw shade; treat them as solid.
  for (const b of area.buildings) { paint(b.rings, b.h); max = Math.max(max, b.h); }
  return { h, size, half, max };
}

export function isShaded(map, x, y, sun) {
  const { h, size, half, max } = map;
  if (sun.alt <= 0) return true;
  const dx = Math.sin(sun.az), dy = Math.cos(sun.az), rise = Math.tan(sun.alt);
  const reach = Math.min(500, max / rise);
  for (let d = 0; d <= reach; d += RES) {
    const c = Math.floor((x + dx * d + half) / RES), r = Math.floor((y + dy * d + half) / RES);
    if (c < 0 || r < 0 || c >= size || r >= size) return false;
    if (h[r * size + c] > d * rise + 1.5) return true; // 1.5 m up: your head, not your shoes
  }
  return false;
}

/** Shade fraction per street segment for one sun position. Walkers can pick either pavement, so each takes its shadier side. */
export function shadeEdges(map, g, sun, out, offset = 0) {
  const inside = (x, y) => {
    const c = Math.floor((x + map.half) / RES), r = Math.floor((y + map.half) / RES);
    return c >= 0 && r >= 0 && c < map.size && r < map.size && map.h[r * map.size + c] > 0;
  };
  for (let e = 0; e < g.len.length; e++) {
    const a = g.edges[2 * e] * 2, b = g.edges[2 * e + 1] * 2;
    const ax = g.nodes[a], ay = g.nodes[a + 1], vx = g.nodes[b] - ax, vy = g.nodes[b + 1] - ay;
    const len = g.len[e] || 1, side = g.narrow[e] ? 1 : 4, nx = -vy / len * side, ny = vx / len * side;
    const n = Math.max(1, Math.round(len / 6));
    let left = 0, right = 0;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n, x = ax + vx * t, y = ay + vy * t;
      // If the pavement offset lands inside a footprint, fall back to the centre line.
      if (inside(x + nx, y + ny) ? isShaded(map, x, y, sun) : isShaded(map, x + nx, y + ny, sun)) left++;
      if (inside(x - nx, y - ny) ? isShaded(map, x, y, sun) : isShaded(map, x - nx, y - ny, sun)) right++;
    }
    out[offset + e] = Math.round(Math.max(left, right) / n * 255);
  }
}

/** The whole day as steps x segments bytes. Yields between steps so one request never blocks the server. */
export async function shadeDay(map, g, { date, steps, lat, lon, tz }) {
  const m = g.len.length, bytes = new Uint8Array(steps.length * m);
  for (let s = 0; s < steps.length; s++) {
    shadeEdges(map, g, sunPosition(localToUtc(date, steps[s], tz), lat, lon), bytes, s * m);
    await new Promise(setImmediate);
  }
  return bytes;
}
