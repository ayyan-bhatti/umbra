// Handing a walk to Google Maps. Plain links: no key, no account, nothing sent until someone clicks.
const at = ([lat, lon]) => `${lat.toFixed(6)},${lon.toFixed(6)}`;

/** The few points that best hold a line's shape: keep adding whichever point the simplified line misses by most. */
export function keyPoints(line, most) {
  const keep = [0, line.length - 1];
  while (keep.length - 2 < most) {
    let worst = 5, pick = -1, slot = 0; // ignore wobbles under 5 m
    for (let s = 1; s < keep.length; s++) {
      const [ax, ay] = line[keep[s - 1]], [bx, by] = line[keep[s]], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
      for (let i = keep[s - 1] + 1; i < keep[s]; i++) {
        const [x, y] = line[i], t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2)), d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
        if (d > worst) { worst = d; pick = i; slot = s; }
      }
    }
    if (pick < 0) break;
    keep.splice(slot, 0, pick);
  }
  return keep.slice(1, -1).map((i) => line[i]);
}

/** Google picks its own path between stops, so the corners of the shady route go in as waypoints. Phones accept only three. */
export function directionsUrl(line, toGeo, phone) {
  const p = new URLSearchParams({ api: 1, travelmode: 'walking', origin: at(toGeo(line[0])), destination: at(toGeo(line.at(-1))) });
  const via = keyPoints(line, phone ? 3 : 9);
  if (via.length) p.set('waypoints', via.map((v) => at(toGeo(v))).join('|'));
  return `https://www.google.com/maps/dir/?${p}`;
}
export const searchUrl = (text) => `https://www.google.com/maps/search/?${new URLSearchParams({ api: 1, query: text })}`;
