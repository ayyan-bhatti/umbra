// The 3D neighbourhood: buildings, streets, sun and route ribbons. Renders only when something changes.
import * as THREE from 'three';
import { MapControls } from '/vendor/three/examples/jsm/controls/MapControls.js';
import { mergeGeometries } from '/vendor/three/examples/jsm/utils/BufferGeometryUtils.js';

const flat = (rings, y) => new THREE.ShapeGeometry(toShape(rings)).rotateX(-Math.PI / 2).translate(0, y, 0);
function toShape(rings) {
  const v = (r) => r.map(([x, y]) => new THREE.Vector2(x, y));
  const s = new THREE.Shape(v(rings[0]));
  s.holes = rings.slice(1).map((r) => new THREE.Path(v(r)));
  return s;
}

export class City {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.scene = new THREE.Scene();
    this.bg = this.scene.background = new THREE.Color('#dad3ec');
    this.camera = new THREE.PerspectiveCamera(30, 1, 10, 6000);
    this.controls = new MapControls(this.camera, canvas);
    Object.assign(this.controls, { enableDamping: true, dampingFactor: .09, maxPolarAngle: 1.2, minDistance: 250, maxDistance: 2600, zoomToCursor: true });
    this.listeners = [];
    this.controls.addEventListener('change', () => this.draw());
    this.controls.addEventListener('start', () => { this.flying = null; });

    this.sun = new THREE.DirectionalLight('#fff', 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(4096, 4096);
    this.sun.shadow.normalBias = .6;
    Object.assign(this.sun.shadow.camera, { left: -900, right: 900, top: 900, bottom: -900, near: 100, far: 4200 });
    this.sky = new THREE.HemisphereLight('#c3aef5', '#8a6bd0', 1.7);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(4000, 64).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#ddd6ee' }));
    ground.receiveShadow = true;
    this.scene.add(this.sun, this.sun.target, this.sky, ground);
    this.world = new THREE.Group();
    this.routes = new THREE.Group();
    this.scene.add(this.world, this.routes);
    this.walker = new THREE.Mesh(new THREE.SphereGeometry(9, 24, 16), new THREE.MeshBasicMaterial({ color: '#24123f', depthTest: false, transparent: true }));
    this.walker.renderOrder = 12;
    this.walker.visible = false;
    this.scene.add(this.walker);

    addEventListener('resize', () => this.resize());
    this.resize();
    const tick = () => { requestAnimationFrame(tick); this.fly(); this.controls.update(); if (this.dirty) { this.dirty = false; this.renderer.render(this.scene, this.camera); this.listeners.forEach((f) => f()); } };
    tick();
  }

  draw() { this.dirty = true; }

  /** Opening move: the buildings grow out of the ground while the camera settles. Grabbing the map ends the camera part. */
  arrive() {
    this.growing = performance.now();
    this.flying = this.camera.position.clone();
    this.world.scale.y = .01;
  }
  fly() {
    if (!this.growing) return;
    const k = Math.min(1, (performance.now() - this.growing) / 2000), e = 1 - (1 - k) ** 4;
    this.world.scale.y = Math.max(.01, e);
    if (this.flying) this.camera.position.copy(this.flying).multiplyScalar(1 + .45 * (1 - e));
    if (k === 1) this.growing = this.flying = null;
    this.draw();
  }
  onDraw(f) { this.listeners.push(f); }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    // Nudge the picture clear of the panels.
    const wide = w > 860;
    this.camera.setViewOffset(w, h, wide ? -165 : 0, wide ? 85 : h * .24, w, h);
    this.camera.updateProjectionMatrix();
    this.draw();
  }

  /** shift: [x, y] metres from the old centre to the new one, to keep the view still when the map moves under it. */
  load(area, shift) {
    this.world.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.world.clear();
    const add = (geos, material, cast) => {
      if (!geos.length) return;
      const merged = mergeGeometries(geos);
      geos.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(merged, material);
      mesh.castShadow = !!cast;
      mesh.receiveShadow = true;
      this.world.add(mesh);
    };
    const lambert = (color, extra) => new THREE.MeshLambertMaterial({ color, ...extra });
    const tidy = (g) => { g.deleteAttribute('uv'); return g; };

    const low = new THREE.Color('#e4ddf2'), high = new THREE.Color('#fbf9ff'), c = new THREE.Color();
    add(area.buildings.map((b) => {
      const g = tidy(new THREE.ExtrudeGeometry(toShape(b.rings), { depth: Math.max(1, b.h - b.lo), bevelEnabled: false }));
      g.rotateX(-Math.PI / 2).translate(0, b.lo, 0);
      c.lerpColors(low, high, Math.min(1, b.h / 90));
      const n = g.attributes.position.count, col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) col.set([c.r, c.g, c.b], i * 3);
      g.setAttribute('color', new THREE.BufferAttribute(col, 3));
      return g;
    }), lambert('#fff', { vertexColors: true }), true);
    add(area.water.map((r) => tidy(flat(r, .1))), lambert('#b3a8dd'));
    add(area.green.map((r) => tidy(flat(r, .15))), lambert('#cdd0de'));
    add(area.wood.map((r) => tidy(flat(r, .2))), lambert('#b9bdd0'));

    const { nodes, edges, narrow } = area.graph, pos = [];
    narrow.forEach((n, e) => {
      const a = edges[2 * e] * 2, b = edges[2 * e + 1] * 2;
      const ax = nodes[a], ay = nodes[a + 1], bx = nodes[b], by = nodes[b + 1], l = Math.hypot(bx - ax, by - ay) || 1, w = n ? 1.2 : 4;
      const ox = -(by - ay) / l * w, oy = (bx - ax) / l * w;
      const P = [[ax + ox, ay + oy], [ax - ox, ay - oy], [bx + ox, by + oy], [bx - ox, by - oy]];
      for (const k of [0, 1, 2, 2, 1, 3]) pos.push(P[k][0], .3, -P[k][1]);
    });
    const roads = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    roads.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(pos.length).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    add([roads], lambert('#cabfe4', { side: THREE.DoubleSide }));

    this.growing = this.flying = null;
    this.world.scale.y = 1;
    if (shift) {
      for (const v of [this.controls.target, this.camera.position]) { v.x -= shift[0]; v.z += shift[1]; }
      return this.draw();
    }
    this.controls.target.set(0, 0, 0);
    const k = innerWidth > 860 ? 1 : 2.1;
    this.camera.position.set(-230 * k, 1330 * k, 1130 * k);
    this.draw();
  }

  setSun({ alt, az }, t) {
    const a = Math.max(alt, .03), d = 2000;
    this.sun.position.set(Math.sin(az) * Math.cos(a) * d, Math.sin(a) * d, -Math.cos(az) * Math.cos(a) * d);
    const low = Math.min(1, Math.max(0, 1 - a / .5)); // 1 near the horizon
    this.sun.color.set('#fff6dc').lerp(new THREE.Color(t < .5 ? '#ffc09a' : '#ff9d84'), low);
    this.sun.intensity = 2.7 - low * .7;
    this.bg.set('#dad3ec').lerp(new THREE.Color(t < .5 ? '#d0bbe0' : '#bda6d6'), low);
    this.draw();
  }

  /** After sunset: one even, dim light and no shadows. */
  setNight() {
    this.sun.position.set(0, 2000, 0);
    this.sun.color.set('#8f7fd6');
    this.sun.intensity = .5;
    this.bg.set('#54427f');
    this.draw();
  }

  /** Where the middle of the view is, in metres from the centre of the loaded map. */
  get looking() { return [this.controls.target.x, -this.controls.target.z]; }

  lookAt([x, y]) {
    const t = this.controls.target, dx = x - t.x, dz = -y - t.z;
    t.x += dx; t.z += dz;
    this.camera.position.x += dx; this.camera.position.z += dz;
    this.flying = null;
    this.draw();
  }

  ribbon(points, width, color, order, dashed) {
    const pos = [], idx = [];
    let run = 0, base = 0;
    for (let i = 0; i < points.length; i++) {
      const [x, y] = points[i], p = points[Math.max(0, i - 1)], n = points[Math.min(points.length - 1, i + 1)];
      const d1 = norm(x - p[0], y - p[1]), d2 = norm(n[0] - x, n[1] - y);
      const a = i ? d1 : d2, b = i < points.length - 1 ? d2 : d1;
      let m = norm(-(a[1] + b[1]), a[0] + b[0]);
      if (!m[0] && !m[1]) m = [-a[1], a[0]];
      const s = width / 2 / Math.max(.5, m[0] * -a[1] + m[1] * a[0]);
      pos.push(x + m[0] * s, 1.2, -(y + m[1] * s), x - m[0] * s, 1.2, -(y - m[1] * s));
      if (i) {
        run += Math.hypot(x - p[0], y - p[1]);
        if (!dashed || Math.floor(run / 14) % 2 === 0) idx.push(base - 2, base - 1, base, base, base - 1, base + 1);
      }
      base += 2;
    }
    const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, depthTest: false, transparent: true }));
    mesh.renderOrder = order;
    this.routes.add(mesh);
    return mesh;
  }

  setRoutes(cool, fast) {
    this.routes.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
    this.routes.clear();
    if (fast) this.ribbon(resample(fast, 7), 5, '#7a5fb5', 8, true);
    if (cool) {
      this.ribbon(cool, 17, '#24123f', 9);
      this.ribbon(cool, 10, '#ffd21f', 10);
    }
    this.coolPath = cool;
    this.draw();
  }

  /** Send the walker along the cool route, 0..1. */
  walk(t) {
    const p = this.coolPath;
    this.walker.visible = !!p && t < 1;
    if (this.walker.visible) {
      let total = 0;
      for (let i = 1; i < p.length; i++) total += Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      let left = total * t;
      for (let i = 1; i < p.length; i++) {
        const d = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
        if (left <= d) { const f = left / (d || 1); this.walker.position.set(p[i - 1][0] + (p[i][0] - p[i - 1][0]) * f, 6, -(p[i - 1][1] + (p[i][1] - p[i - 1][1]) * f)); break; }
        left -= d;
      }
    }
    this.draw();
  }

  toScreen([x, y]) {
    const v = new THREE.Vector3(x, 0, -y).project(this.camera);
    return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight, ok: v.z < 1 };
  }

  toGround(px, py) {
    const ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(px / innerWidth * 2 - 1, 1 - py / innerHeight * 2), this.camera);
    const hit = ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    return hit && [hit.x, -hit.z];
  }
}

const norm = (x, y) => { const l = Math.hypot(x, y); return l ? [x / l, y / l] : [0, 0]; };
function resample(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const [a, b] = [pts[i - 1], pts[i]], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}
