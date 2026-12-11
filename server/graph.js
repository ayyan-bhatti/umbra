// Street lines -> a connected walking graph. Tiles carry no topology, so we rebuild it:
// split lines where they cross, weld ends that nearly touch, keep the biggest connected piece.
const CELL = 30, WELD = 1.6;

export function buildGraph(segments, radius) {
  const grid = new Map(), cuts = segments.map(() => [0, 1]);
  segments.forEach((s, i) => {
    const x0 = Math.min(s.a[0], s.b[0]), x1 = Math.max(s.a[0], s.b[0]), y0 = Math.min(s.a[1], s.b[1]), y1 = Math.max(s.a[1], s.b[1]);
    for (let cx = Math.floor((x0 - 2) / CELL); cx <= Math.floor((x1 + 2) / CELL); cx++) for (let cy = Math.floor((y0 - 2) / CELL); cy <= Math.floor((y1 + 2) / CELL); cy++) {
      const k = `${cx},${cy}`;
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push(i);
    }
  });
  const seen = new Set();
  for (const list of grid.values()) for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
    const i = list[p], j = list[q], key = i * segments.length + j;
    if (seen.has(key)) continue;
    seen.add(key);
    const A = segments[i], B = segments[j];
    if (A.bridge !== B.bridge) continue; // a bridge passes over; it joins only at its ends, by welding
    const rx = A.b[0] - A.a[0], ry = A.b[1] - A.a[1], sx = B.b[0] - B.a[0], sy = B.b[1] - B.a[1];
    const den = rx * sy - ry * sx, la = Math.hypot(rx, ry), lb = Math.hypot(sx, sy);
    if (!la || !lb || Math.abs(den) < 1e-6 * la * lb) continue;
    const wx = B.a[0] - A.a[0], wy = B.a[1] - A.a[1];
    const t = (wx * sy - wy * sx) / den, u = (wx * ry - wy * rx) / den;
    const ea = WELD / la, eb = WELD / lb;
    if (t < -ea || t > 1 + ea || u < -eb || u > 1 + eb) continue;
    cuts[i].push(Math.min(1, Math.max(0, t)));
    cuts[j].push(Math.min(1, Math.max(0, u)));
  }

  const nodes = [], hash = new Map();
  const weld = (x, y) => {
    const cx = Math.floor(x / WELD), cy = Math.floor(y / WELD);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const n of hash.get(`${cx + i},${cy + j}`) || []) {
      if (Math.hypot(nodes[n][0] - x, nodes[n][1] - y) <= WELD) return n;
    }
    const k = `${cx},${cy}`;
    if (!hash.has(k)) hash.set(k, []);
    hash.get(k).push(nodes.length);
    return nodes.push([x, y]) - 1;
  };
  const edges = new Map();
  segments.forEach((s, i) => {
    let prev = -1;
    for (const t of [...new Set(cuts[i])].sort((a, b) => a - b)) {
      const x = s.a[0] + t * (s.b[0] - s.a[0]), y = s.a[1] + t * (s.b[1] - s.a[1]);
      if (Math.abs(x) > radius || Math.abs(y) > radius) { prev = -1; continue; }
      const n = weld(x, y);
      if (prev >= 0 && prev !== n) edges.set(prev < n ? `${prev},${n}` : `${n},${prev}`, s.narrow);
      prev = n;
    }
  });

  const parent = nodes.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  const list = [...edges].map(([k, narrow]) => [...k.split(',').map(Number), narrow]);
  for (const [a, b] of list) parent[find(a)] = find(b);
  const size = new Map();
  for (let i = 0; i < nodes.length; i++) { const r = find(i); size.set(r, (size.get(r) || 0) + 1); }
  const main = [...size].sort((a, b) => b[1] - a[1])[0]?.[0];
  const id = new Map(), out = { nodes: [], edges: [], len: [], narrow: [] };
  const r1 = (v) => Math.round(v * 10) / 10;
  const take = (i) => {
    if (!id.has(i)) { id.set(i, out.nodes.length / 2); out.nodes.push(r1(nodes[i][0]), r1(nodes[i][1])); }
    return id.get(i);
  };
  for (const [a, b, narrow] of list) {
    if (find(a) !== main) continue;
    out.edges.push(take(a), take(b));
    out.len.push(Math.round(Math.hypot(nodes[a][0] - nodes[b][0], nodes[a][1] - nodes[b][1]) * 100) / 100);
    out.narrow.push(narrow ? 1 : 0);
  }
  return out;
}
