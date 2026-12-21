import { City } from './city.js';
import { sunPosition, localToUtc } from '/engine/sun.js';
import { prepare, nearestNode, route, shadeAt } from '/engine/route.js';

const $ = (id) => document.getElementById(id);
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const loadEl = $('load');
const fail = (msg) => { loadEl.className = 'load bad'; $('loadmsg').textContent = msg; };
const busy = (msg) => { loadEl.className = 'load'; $('loadmsg').textContent = msg; };

let city;
try { city = new City($('map')); } catch (e) { fail('Umbra needs WebGL to draw the city. Try another browser, or turn on hardware acceleration.'); throw e; }

const S = { a: 0, b: 0, t: 0, avoid: 3, when: 'summer' }; // t: position within the daylight steps
const clockText = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const minutesNow = () => S.steps[0] + S.t * 15;

async function api(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Something went wrong. Try again.');
  return r;
}

let trip = 0; // guards against a slow city arriving after a newer one
async function go(lat, lon, name) {
  const id = ++trip;
  stop();
  busy(`Raising the buildings of ${name}`);
  try {
    const area = await (await api(`/api/area?lat=${lat}&lon=${lon}`)).json();
    if (id !== trip) return;
    Object.assign(S, { area, g: prepare(area.graph), weather: null });
    const year = area.date.slice(0, 4);
    S.dates = { today: area.date, summer: area.lat >= 0 ? `${year}-06-21` : `${year}-12-21` };
    const k = innerWidth > 860 ? 1 : .5; // keep both pins on a narrow screen
    S.a = nearestNode(S.g, -340 * k, -250 * k);
    S.b = nearestNode(S.g, 360 * k, 300 * k);
    $('place').textContent = name;
    document.title = `${name} in the shade | Umbra`;
    history.replaceState(null, '', `?${new URLSearchParams({ lat, lon, name })}`);
    busy('Working out every shadow of the day');
    await loadShade(id);
    if (id !== trip) return;
    city.load(area);
    setTime((720 - S.steps[0]) / 15);
    $('pin-a').hidden = $('pin-b').hidden = false;
    loadEl.className = 'load done';
    if (!still) city.arrive();
    sweep();
    api(`/api/weather?lat=${lat}&lon=${lon}`).then((r) => r.json()).then((w) => { if (id === trip) { S.weather = w; paint(); } }).catch(() => {});
  } catch (e) {
    if (id === trip) fail(e.message);
  }
}

async function loadShade(id = trip) {
  const { lat, lon } = S.area, when = S.when;
  const r = await api(`/api/shade?lat=${lat}&lon=${lon}&date=${S.dates[when]}`);
  const steps = r.headers.get('X-Steps').split(',').map(Number), bytes = new Uint8Array(await r.arrayBuffer());
  if (id !== trip || when !== S.when) return false;
  Object.assign(S, { steps, bytes });
  $('rise').textContent = clockText(steps[0]);
  $('set').textContent = clockText(steps.at(-1));
  $('sun').max = steps.length - 1;
  return true;
}

// A short sunrise when a city opens, so people see what the sun does before they touch it.
let sweeping = 0;
function sweep() {
  if (still) return;
  const t0 = performance.now(), end = S.t, from = Math.max(0, end - 18), id = ++sweeping;
  const f = (now) => {
    if (id !== sweeping) return;
    const k = Math.min(1, (now - t0) / 2200), e = 1 - (1 - k) ** 3;
    setTime(from + (end - from) * e);
    if (k < 1) requestAnimationFrame(f); else stroll();
  };
  requestAnimationFrame(f);
}
let strolling = 0;
function stroll() {
  if (still) return;
  const t0 = performance.now(), id = ++strolling;
  const f = (now) => { if (id !== strolling) return; const k = (now - t0) / 5000; city.walk(k); if (k < 1) requestAnimationFrame(f); };
  requestAnimationFrame(f);
}

// A walk as a bar: yellow where it is sunny, violet where it is shaded. Both bars share one scale.
function legBar(el, r, longest) {
  const stops = [];
  let at = 0;
  for (const [m, shade] of r.legs) for (const [d, c] of [[m * shade, '#7f69b3'], [m * (1 - shade), '#ffd21f']]) {
    if (d <= 0) continue;
    stops.push(`${c} ${(at / r.metres * 100).toFixed(2)}% ${((at += d) / r.metres * 100).toFixed(2)}%`);
  }
  el.style.width = `${r.metres / longest * 100}%`;
  el.style.background = stops.length ? `linear-gradient(90deg, ${stops.join()})` : 'none';
}

const pts = (r) => r && r.path.map((n) => [S.g.nodes[2 * n], S.g.nodes[2 * n + 1]]);
let queued = false;
function plan() { // at most one route calculation per frame
  if (queued || !S.bytes) return;
  queued = true;
  requestAnimationFrame(() => {
    queued = false;
    const shade = shadeAt(S.bytes, S.g.m, S.t);
    S.fast = route(S.g, S.a, S.b, shade, 0);
    S.cool = route(S.g, S.a, S.b, shade, S.avoid);
    const same = S.fast && S.cool && S.fast.path.join() === S.cool.path.join();
    city.setRoutes(pts(S.cool), same ? null : pts(S.fast));
    paint();
  });
}

function paint() {
  if (!S.cool) return;
  const mins = (v) => (v < .95 ? `${Math.round(v * 60)} sec` : `${v < 10 ? v.toFixed(1) : Math.round(v)} min`);
  $('pct').textContent = Math.round(S.cool.shade * 100);
  const extra = (S.cool.minutes - S.fast.minutes) * 60;
  $('cool').textContent = `${mins(S.cool.minutes)}${extra >= 1 ? ` (+${extra < 90 ? `${Math.round(extra)} sec` : mins(extra / 60)})` : ''}`;
  $('fast').textContent = `${mins(S.fast.minutes)} (${Math.round(S.fast.shade * 100)}% shade)`;
  const longest = Math.max(S.cool.metres, S.fast.metres);
  legBar($('legs-cool'), S.cool, longest);
  legBar($('legs-fast'), S.fast, longest);
  $('sunmin').textContent = mins(S.cool.sunMinutes);
  const m = minutesNow(), feels = S.when === 'today' && S.weather?.feels?.[Math.floor(m / 60)];
  const label = clockText(m) + (Number.isFinite(feels) ? `, feels ${Math.round(feels)}°C` : '');
  $('now').textContent = label;
  $('sun').setAttribute('aria-valuetext', `${label}. ${Math.round(S.cool.shade * 100)}% shade.`);
  drawBars();
}

function setTime(t) {
  S.t = Math.min(S.steps.length - 1, Math.max(0, t));
  $('sun').value = S.t;
  city.setSun(sunPosition(localToUtc(S.dates[S.when], minutesNow(), S.area.tz), S.area.lat, S.area.lon), S.t / (S.steps.length - 1));
  plan();
}

// Play: sunrise to sunset in twelve seconds. Touching the sun stops it.
let playing = 0;
function stop() { if (playing) { cancelAnimationFrame(playing); playing = 0; $('play').textContent = 'Play the day'; } }
$('play').addEventListener('click', () => {
  if (playing) return stop();
  if (!S.bytes) return;
  sweeping++; strolling++;
  city.walk(1);
  $('play').textContent = 'Pause';
  const n = S.steps.length - 1, from = S.t >= n - .5 ? 0 : S.t, t0 = performance.now();
  const f = (now) => {
    const t = from + Math.max(0, now - t0) / 12000 * n;
    playing = requestAnimationFrame(f);
    setTime(t);
    if (t >= n) stop();
  };
  playing = requestAnimationFrame(f);
});

// The bars: how shady the best route is at every step of the day. Recomputed when the walk changes, spread over frames.
let barJob = 0;
function computeBars() {
  if (!S.bytes) return;
  const id = ++barJob, n = S.steps.length;
  S.bars = new Array(n).fill(null);
  let i = 0;
  const chunk = () => {
    if (id !== barJob) return;
    const end = performance.now() + 8;
    while (i < n && performance.now() < end) { S.bars[i] = route(S.g, S.a, S.b, shadeAt(S.bytes, S.g.m, i), S.avoid)?.shade ?? 0; i++; }
    drawBars();
    if (i < n) requestAnimationFrame(chunk);
  };
  chunk();
}
function drawBars() {
  const c = $('bars'), w = c.clientWidth, h = c.clientHeight, dpr = Math.min(devicePixelRatio, 2);
  if (!w || !S.steps) return;
  if (c.width !== Math.round(w * dpr)) { c.width = w * dpr; c.height = h * dpr; }
  const x = c.getContext('2d'), n = S.steps.length, pad = 22, gap = (w - pad * 2) / (n - 1);
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, h);
  const bw = Math.max(2, gap * .56);
  S.bars?.forEach((v, i) => {
    if (v == null) return;
    const bh = 4 + v * (h - 34);
    x.fillStyle = Math.abs(i - S.t) <= .5 ? '#24123f' : '#b9acd8';
    x.beginPath();
    x.roundRect(pad + i * gap - bw / 2, h - bh, bw, bh, [bw / 2, bw / 2, 0, 0]);
    x.fill();
  });
  const u = S.t / (n - 1), px = pad + S.t * gap, py = 22 + (2 * u - 1) ** 2 * (h - 50);
  $('disc').style.transform = `translate(${px}px, ${py}px)`;
  document.querySelector('.dial').style.setProperty('--x', `${px + 26}px`);
}
addEventListener('resize', drawBars);
const walkChanged = () => { strolling++; city.walk(1); plan(); clearTimeout(walkChanged.t); walkChanged.t = setTimeout(computeBars, 120); };

$('sun').addEventListener('input', (e) => { if (!S.steps) return; stop(); sweeping++; strolling++; city.walk(1); setTime(+e.target.value); });
$('avoid').addEventListener('input', (e) => { S.avoid = +e.target.value; walkChanged(); });
document.querySelectorAll('[data-when]').forEach((b) => b.addEventListener('click', async () => {
  if (S.when === b.dataset.when || !S.area) return;
  stop();
  const prev = S.when, clock = minutesNow();
  S.when = b.dataset.when;
  sweeping++;
  const show = () => document.querySelectorAll('[data-when]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.when === S.when));
  show();
  try {
    if (await loadShade()) { setTime((clock - S.steps[0]) / 15); computeBars(); }
  } catch (e) { S.when = prev; show(); $('now').textContent = e.message; }
}));

// Pins are real buttons laid over the canvas: draggable, and movable with arrow keys.
for (const k of ['a', 'b']) {
  const pin = $(`pin-${k}`);
  let grabbed = null;
  const moveTo = (x, y) => {
    const g = city.toGround(x, y);
    if (!g) return;
    const n = nearestNode(S.g, ...g);
    if (n !== S[k]) { S[k] = n; place(); walkChanged(); }
  };
  pin.addEventListener('pointerdown', (e) => {
    const s = city.toScreen([S.g.nodes[2 * S[k]], S.g.nodes[2 * S[k] + 1]]);
    grabbed = { dx: s.x - e.clientX, dy: s.y - e.clientY };
    pin.setPointerCapture(e.pointerId);
    sweeping++;
  });
  pin.addEventListener('pointermove', (e) => { if (grabbed) moveTo(e.clientX + grabbed.dx, e.clientY + grabbed.dy); });
  pin.addEventListener('lostpointercapture', () => { if (grabbed) { grabbed = null; setTimeout(stroll, 200); } });
  pin.addEventListener('keydown', (e) => {
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const x = S.g.nodes[2 * S[k]], y = S.g.nodes[2 * S[k] + 1];
    let best = -1, score = 0; // the nearby corner that lies most in that direction
    for (let n = 0; n < S.g.n; n++) {
      const vx = S.g.nodes[2 * n] - x, vy = S.g.nodes[2 * n + 1] - y, l = Math.hypot(vx, vy);
      if (l < 15 || l > 140) continue;
      const v = (vx * d[0] + vy * d[1]) / l;
      if (v > score) { score = v; best = n; }
    }
    if (best >= 0) { S[k] = best; place(); walkChanged(); }
  });
}
function place() {
  if (!S.g) return;
  for (const k of ['a', 'b']) {
    const s = city.toScreen([S.g.nodes[2 * S[k]], S.g.nodes[2 * S[k] + 1]]);
    $(`pin-${k}`).style.transform = `translate(${s.x}px, ${s.y}px)`;
  }
}
city.onDraw(place);

// Search
const q = $('q'), hits = $('hits');
let results = [], at = -1, timer, asked = 0;
const close = () => { hits.hidden = true; q.setAttribute('aria-expanded', 'false'); at = -1; q.removeAttribute('aria-activedescendant'); };
function show(items, msg) {
  results = items;
  at = -1;
  hits.replaceChildren(...(msg ? [Object.assign(document.createElement('li'), { className: 'msg', textContent: msg })] : items.map((it, i) => {
    const li = document.createElement('li'), small = document.createElement('small');
    li.id = `hit-${i}`;
    li.role = 'option';
    li.append(it.name, small);
    small.textContent = it.area;
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); pick(i); });
    return li;
  })));
  hits.hidden = false;
  q.setAttribute('aria-expanded', 'true');
}
function pick(i) { const r = results[i]; if (!r) return; q.value = ''; close(); q.blur(); go(r.lat, r.lon, r.name); }
async function look(open) {
  const text = q.value.trim(), id = ++asked;
  if (text.length < 2) return close();
  try {
    const r = await (await api(`/api/search?q=${encodeURIComponent(text)}`)).json();
    if (id !== asked) return;
    if (open && r.length) { results = r; return pick(0); }
    show(r, r.length ? '' : 'No place by that name.');
  } catch (e) { if (id === asked) show([], e.message); }
}
q.addEventListener('input', () => { asked++; clearTimeout(timer); timer = setTimeout(look, 350); });
q.addEventListener('blur', close);
// An empty search offers the best-mapped cities.
let presets;
q.addEventListener('focus', async () => {
  if (q.value.trim()) return;
  try { presets ??= await (await api('/api/cities')).json(); } catch { return; }
  if (document.activeElement === q && !q.value.trim()) show(presets);
});
$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return show([], 'This browser cannot share your location.');
  show([], 'Finding you');
  navigator.geolocation.getCurrentPosition(
    ({ coords: c }) => { close(); go(+c.latitude.toFixed(4), +c.longitude.toFixed(4), 'Your spot'); },
    () => show([], 'Your location is not available. Search for a place instead.'),
    { timeout: 10000, maximumAge: 60000 });
});
q.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close();
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && results.length && !hits.hidden) {
    e.preventDefault();
    at = (at + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
    [...hits.children].forEach((li, i) => li.setAttribute('aria-selected', i === at));
    q.setAttribute('aria-activedescendant', `hit-${at}`);
  }
});
$('find').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); if (at >= 0) pick(at); else look(true); });

const url = new URLSearchParams(location.search);
const num = (k) => (url.has(k) && url.get(k) !== '' && Number.isFinite(+url.get(k)) ? +url.get(k) : null);
if (num('lat') !== null && num('lon') !== null) go(num('lat'), num('lon'), (url.get('name') || 'Your spot').slice(0, 60)).then(computeBars);
else go(40.7536, -73.9832, 'New York').then(computeBars);
