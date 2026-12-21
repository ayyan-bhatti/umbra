// The hero: a district whose towers spell UMBRA. Scrolling moves the sun from dawn to dusk.
import * as THREE from 'three';

const GLYPHS = {
  U: ['1...1', '1...1', '1...1', '1...1', '1...1', '1...1', '11111'],
  M: ['1...1', '11.11', '1.1.1', '1.1.1', '1...1', '1...1', '1...1'],
  B: ['1111.', '1...1', '1...1', '1111.', '1...1', '1...1', '1111.'],
  R: ['1111.', '1...1', '1...1', '1111.', '1.1..', '1..1.', '1...1'],
  A: ['.111.', '1...1', '1...1', '11111', '1...1', '1...1', '1...1'],
};
const WORD = 'UMBRA', COLS = WORD.length * 6 - 1, ROWS = 7;
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const stage = document.getElementById('stage'), day = document.getElementById('day'), canvas = document.getElementById('hero');
const beats = [...document.querySelectorAll('.beat')], clock = document.getElementById('time');

let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch { canvas.remove(); }

const lerp = (a, b, t) => a + (b - a) * t, clamp = (v) => Math.min(1, Math.max(0, v));
const SKY = [[0, '#e0cfe6'], [.45, '#dad3ec'], [.55, '#dad3ec'], [1, '#cdb5de']].map(([t, c]) => [t, new THREE.Color(c)]);
const LIGHT = [[0, '#ffe0bf'], [.4, '#fff4d6'], [.6, '#fff4d6'], [1, '#ffcfb0']].map(([t, c]) => [t, new THREE.Color(c)]);
const ramp = (stops, t, out) => { let i = 0; while (i < stops.length - 2 && t > stops[i + 1][0]) i++; return out.lerpColors(stops[i][1], stops[i + 1][1], clamp((t - stops[i][0]) / (stops[i + 1][0] - stops[i][0]))); };

let p = 0, smooth = 0, pointer = { x: 0, y: 0 }, visible = true;
const readScroll = () => { const r = day.getBoundingClientRect(); p = still ? 0 : clamp(-r.top / (r.height - innerHeight)); };
addEventListener('scroll', readScroll, { passive: true });
readScroll();
addEventListener('pointermove', (e) => { pointer = { x: e.clientX / innerWidth - .5, y: e.clientY / innerHeight - .5 }; }, { passive: true });

const DUSK = .78; // the day ends here; after it, the shadow covers the page
function overlay(q) {
  const t = clamp(q / DUSK), e = clamp((q - DUSK) / .1);
  stage.style.setProperty('--e', e * e);
  const mins = Math.round((6.5 + t * 13) * 60), noonness = Math.sin(Math.PI * t);
  clock.textContent = `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  stage.style.setProperty('--p', t);
  // Type stretches like a shadow: wide at dawn and dusk, narrow at noon.
  stage.style.setProperty('--stretch', `${lerp(106, 70, noonness)}%`);
  const at = t < .24 ? 0 : t < .62 ? 1 : t < .84 ? 2 : 3;
  beats.forEach((b, i) => b.classList.toggle('on', i === at));
}

if (renderer) {
  renderer.shadowMap.enabled = true;
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(28, 1, 1, 200);
  const rand = ((s) => () => ((s = Math.imul(s ^ (s >>> 15), 2246822507) + 0x6d2b79f5 | 0) >>> 0) / 4294967296)(7);

  // Every cell is a building. Letter cells are towers, the rest is low-rise cut by streets.
  const cells = [];
  for (let c = -26; c < COLS + 26; c++) for (let r = -16; r < ROWS + 22; r++) {
    const gi = Math.floor(c / 6), gx = ((c % 6) + 6) % 6;
    const inWord = r >= 0 && r < ROWS && c >= 0 && c < COLS;
    const letter = inWord && gx < 5 && GLYPHS[WORD[gi]][r][gx] === '1';
    const margin = r >= -1 && r <= ROWS && c >= -1 && c <= COLS;
    // A clear plaza under the word, where the copy sits.
    const plaza = r > ROWS && r < ROWS + 18 && c > -8 && c < 19;
    if (!letter && (plaza || margin || gx === 5 || (((r % 5) + 5) % 5) === 4 || rand() < .12)) continue;
    cells.push({ x: c - (COLS - 1) / 2, z: r - (ROWS - 1) / 2, h: letter ? 1.5 + rand() * 1.5 : .12 + rand() ** 3 * .75, letter });
  }
  const box = new THREE.BoxGeometry(1, 1, 1).translate(0, .5, 0);
  const mesh = new THREE.InstancedMesh(box, new THREE.MeshLambertMaterial(), cells.length);
  mesh.castShadow = mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  const tower = new THREE.Color('#3a1f66'), low = new THREE.Color('#e9e3f5'), tint = new THREE.Color();
  cells.forEach((c, i) => mesh.setColorAt(i, c.letter ? tower : tint.copy(low).multiplyScalar(.92 + rand() * .1)));
  scene.add(mesh);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(300, 300).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: '#d3cae9' }));
  ground.receiveShadow = true;
  scene.add(ground);

  // One person, taking the shady way round the word.
  const pts = [[-15.4, -4.4], [-9.45, -4.4], [-9.45, 4.4], [-3.45, 4.4], [-3.45, -4.4], [2.55, -4.4], [2.55, 4.4], [8.55, 4.4], [8.55, -4.4], [15.4, -4.4], [15.4, 9.4]];
  const curve = new THREE.CurvePath();
  for (let i = 1; i < pts.length; i++) curve.add(new THREE.LineCurve3(new THREE.Vector3(pts[i - 1][0], .06, pts[i - 1][1]), new THREE.Vector3(pts[i][0], .06, pts[i][1])));
  const sunMat = new THREE.MeshBasicMaterial({ color: '#ffd21f' });
  const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 400, .085, 6), sunMat);
  const walker = new THREE.Mesh(new THREE.SphereGeometry(.26, 24, 16), sunMat);
  scene.add(tube, walker);
  const tubeCount = tube.geometry.index.count;

  const sun = new THREE.DirectionalLight('#fff', 2.7), sky = new THREE.HemisphereLight('#bfb2fa', '#8f74d0', 2.1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -34, right: 34, top: 24, bottom: -24, near: 1, far: 140 });
  sun.shadow.normalBias = .03;
  scene.add(sun, sun.target, sky);

  const M = new THREE.Matrix4();
  const rise = (t) => {
    cells.forEach((c, i) => {
      const k = clamp(t * 1.9 - (Math.hypot(c.x, c.z) / 44)), e = 1 - (1 - k) ** 4;
      M.makeScale(.93, Math.max(.001, c.h * e), .93).setPosition(c.x, 0, c.z);
      mesh.setMatrixAt(i, M);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };

  const resize = () => {
    const w = stage.clientWidth, h = stage.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  addEventListener('resize', () => { resize(); readScroll(); });
  resize();
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(stage);

  const skyC = new THREE.Color(), t0 = performance.now();
  let risen = false;
  if (still) { rise(2); risen = true; }
  renderer.setAnimationLoop((now) => {
    if (!visible) return;
    const age = (now - t0) / 1600;
    if (!risen) { rise(Math.min(age, 1.2)); risen = age > 1.2; }
    smooth = lerp(smooth, p, .09);
    const t = clamp(smooth / DUSK), a = lerp(-1.18, 1.18, t); // the sun's path, tilted so midday light still comes from the front
    sun.position.set(Math.sin(a) * 54, Math.cos(a) * 46 + 14, 20 + 10 * Math.cos(a));
    ramp(LIGHT, t, sun.color);
    sun.intensity = lerp(3.2, 2.9, Math.sin(Math.PI * t));
    stage.style.setProperty('--sky', `#${ramp(SKY, t, skyC).getHexString()}`);

    // Fit the word across the screen whatever its shape.
    const fit = Math.max(1, 1.62 / camera.aspect), zoom = lerp(1, .97, Math.sin(Math.PI * t));
    const dist = 46 * fit * zoom;
    const tilt = lerp(.98, 1.22, Math.sin(Math.PI * t));
    const yaw = lerp(-.05, .05, t) + (still ? 0 : pointer.x * .07);
    const low = lerp(6, 5, Math.sin(Math.PI * t)) * Math.min(fit, 1.5);
    camera.position.set(Math.sin(yaw) * dist, Math.sin(tilt) * dist, Math.cos(tilt) * dist + low);
    camera.lookAt(0, 0, low - pointer.y * .4);

    const w = still ? .5 : (now / 26000) % 1;
    curve.getPointAt(w, walker.position);
    walker.position.y = .26;
    tube.geometry.setDrawRange(0, Math.floor(tubeCount * w / 18) * 18);
    overlay(smooth);
    renderer.render(scene, camera);
  });
} else {
  addEventListener('scroll', () => overlay(p), { passive: true });
}
overlay(0);
