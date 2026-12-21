// Shade-aware shortest path. Runs unchanged on the server (API) and in the browser (while you drag the sun).
export const WALK_MPS = 1.3;

/** { nodes:[x,y,...], edges:[a,b,...], len:[] } -> the same, plus compressed adjacency lists. */
export function prepare(graph) {
  const n = graph.nodes.length / 2, m = graph.edges.length / 2;
  const head = new Uint32Array(n + 1);
  for (let i = 0; i < graph.edges.length; i++) head[graph.edges[i] + 1]++;
  for (let i = 0; i < n; i++) head[i + 1] += head[i];
  const fill = head.slice(), to = new Uint32Array(m * 2), via = new Uint32Array(m * 2);
  for (let e = 0; e < m; e++) {
    const a = graph.edges[2 * e], b = graph.edges[2 * e + 1];
    to[fill[a]] = b; via[fill[a]++] = e;
    to[fill[b]] = a; via[fill[b]++] = e;
  }
  return { ...graph, n, m, head, to, via };
}

export function nearestNode(g, x, y) {
  let best = 0, bd = Infinity;
  for (let i = 0; i < g.n; i++) {
    const d = (g.nodes[2 * i] - x) ** 2 + (g.nodes[2 * i + 1] - y) ** 2;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

/**
 * Dijkstra with a binary heap. Cost = metres walked + avoid x metres walked in the sun.
 * avoid 0 is the plain shortest path; 3 means "one sunny metre feels like four".
 */
export function route(g, start, goal, shadeOf, avoid) {
  const dist = new Float64Array(g.n).fill(Infinity), prev = new Int32Array(g.n).fill(-1), done = new Uint8Array(g.n);
  const keys = [], vals = [];
  const push = (k, v) => {
    let i = keys.length;
    keys.push(k); vals.push(v);
    while (i) {
      const p = (i - 1) >> 1;
      if (keys[p] <= k) break;
      keys[i] = keys[p]; vals[i] = vals[p]; i = p;
    }
    keys[i] = k; vals[i] = v;
  };
  const pop = () => {
    const top = vals[0], k = keys.pop(), v = vals.pop(), n = keys.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= k) break;
        keys[i] = keys[c]; vals[i] = vals[c]; i = c;
      }
      keys[i] = k; vals[i] = v;
    }
    return top;
  };
  dist[start] = 0;
  push(0, start);
  while (keys.length) {
    const u = pop();
    if (done[u]) continue;
    if (u === goal) break;
    done[u] = 1;
    for (let i = g.head[u]; i < g.head[u + 1]; i++) {
      const v = g.to[i], e = g.via[i];
      if (done[v]) continue;
      const c = dist[u] + g.len[e] * (1 + avoid * (1 - shadeOf(e)));
      if (c < dist[v]) { dist[v] = c; prev[v] = e; push(c, v); }
    }
  }
  if (dist[goal] === Infinity) return null;
  const path = [goal];
  const legs = []; // [metres, shade 0..1] in walking order
  let metres = 0, sun = 0;
  for (let v = goal; v !== start;) {
    const e = prev[v];
    metres += g.len[e];
    sun += g.len[e] * (1 - shadeOf(e));
    legs.push([g.len[e], shadeOf(e)]);
    v = g.edges[2 * e] === v ? g.edges[2 * e + 1] : g.edges[2 * e];
    path.push(v);
  }
  path.reverse();
  legs.reverse();
  return { path, legs, metres, minutes: metres / WALK_MPS / 60, sunMinutes: sun / WALK_MPS / 60, shade: metres ? 1 - sun / metres : 1 };
}

/** Wrap the server's byte matrix (steps x edges, 0-255) as an interpolating lookup. */
export function shadeAt(bytes, m, pos) {
  const last = bytes.length / m - 1;
  const p = Math.min(last, Math.max(0, pos)), i = Math.floor(p), f = p - i, j = Math.min(last, i + 1);
  return (e) => (bytes[i * m + e] * (1 - f) + bytes[j * m + e] * f) / 255;
}
