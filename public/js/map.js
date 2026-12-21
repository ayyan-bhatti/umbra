import { City } from './city.js';
import { sunPosition, localToUtc, tzOffset } from '/engine/sun.js';
import { directionsUrl, searchUrl } from './handoff.js';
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
const minutesNow = () => (S.night ? S.clock : S.steps[0] + S.t * 15);

// Metres east and north of the loaded map's centre, and back.
const K = 111320, kx = () => K * Math.cos(S.area.lat * Math.PI / 180);
const toLocal = (lat, lon) => [(lon - S.area.lon) * kx(), (lat - S.area.lat) * K];
const toGeo = ([x, y]) => [S.area.lat + y / K, S.area.lon + x / kx()];
const nodeAt = (n) => [S.g.nodes[2 * n], S.g.nodes[2 * n + 1]];
const inside = ([x, y], pad = 0) => Math.max(Math.abs(x), Math.abs(y)) <= S.area.radius + pad;
const wallClock = (tz) => new Date(Date.now() + tzOffset(Date.now(), tz)).toISOString(); // local time, dressed as ISO

let noteTimer;
function note(text) {
  $('note').textContent = text;
  $('note').hidden = !text;
  clearTimeout(noteTimer);
  if (text) noteTimer = setTimeout(() => { $('note').hidden = true; }, 6000);
}

async function api(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Something went wrong. Try again.');
  return r;
}

let trip = 0; // guards against a slow city arriving after a newer one
/** opts.me: exact [lat, lon] to start from. opts.goal: { geo, name } to walk to. opts.quiet: swap the map without a loading screen. */
async function go(lat, lon, name, opts = {}) {
  const id = ++trip, before = S.area;
  stop();
  if (!opts.quiet) busy(name ? `Raising the buildings of ${name}` : 'Raising the buildings');
  try {
    const area = await (await api(`/api/area?lat=${lat}&lon=${lon}`)).json();
    if (id !== trip) return;
    const date = wallClock(area.tz).slice(0, 10), year = date.slice(0, 4);
    const dates = { today: date, live: date, summer: area.lat >= 0 ? `${year}-06-21` : `${year}-12-21` };
    if (!opts.quiet) busy('Working out every shadow of the day');
    const day = await getShade(area, dates[S.when]);
    if (id !== trip) return;
    const shift = opts.quiet && before ? toLocal(area.lat, area.lon) : null;
    const clock = S.steps ? minutesNow() : 720;
    Object.assign(S, { area, g: prepare(area.graph), dates, weather: null, night: false, bars: null });
    useDay(day);
    const k = innerWidth > 860 ? 1 : .5; // keep both pins on a narrow screen
    S.a = opts.me ? nearestNode(S.g, ...toLocal(...opts.me)) : nearestNode(S.g, -340 * k, -250 * k);
    if (opts.goal) { S.b = nearestNode(S.g, ...toLocal(...opts.goal.geo)); S.goal = opts.goal.name; }
    else { S.b = nearestNode(S.g, 360 * k, 300 * k); S.goal = ''; }
    S.goalGeo = opts.goal?.geo || null; // the true spot, which may lie beyond this piece of map
    const title = name || area.name || 'This area';
    $('place').textContent = title;
    $('est').hidden = area.guessed < .5;
    document.title = `${title} in the shade | Umbra`;
    // Your own position never goes into the address bar, where it could be shared by accident.
    history.replaceState(null, '', S.follow || opts.rough ? location.pathname : `?${new URLSearchParams({ lat, lon, place: title })}`);
    city.load(area, shift);
    makeLabels();
    $('area').hidden = true;
    if (S.when === 'live') liveTime(); else setTime((clock - S.steps[0]) / 15);
    if (opts.me) S.me = toLocal(...opts.me);
    $('pin-a').hidden = !!S.follow;
    $('pin-b').hidden = false;
    loadEl.className = 'load done';
    if (!opts.quiet && !still) city.arrive();
    if (!opts.quiet && S.when !== 'live') sweep();
    computeBars();
    api(`/api/weather?lat=${lat}&lon=${lon}`).then((r) => r.json()).then((w) => { if (id === trip) { S.weather = w; paint(); } }).catch(() => {});
  } catch (e) {
    if (id !== trip) return;
    // If there is already a map to look at, keep it and say what went wrong.
    if (before) { loadEl.className = 'load done'; note(e.message); } else fail(e.message);
    throw e;
  }
}
const visit = (...a) => go(...a).catch(() => {});

async function getShade({ lat, lon }, date) {
  const r = await api(`/api/shade?lat=${lat}&lon=${lon}&date=${date}`);
  return { steps: r.headers.get('X-Steps').split(',').map(Number), bytes: new Uint8Array(await r.arrayBuffer()) };
}
function useDay({ steps, bytes }) {
  Object.assign(S, { steps, bytes });
  $('rise').textContent = clockText(steps[0]);
  $('set').textContent = clockText(steps.at(-1));
  $('sun').max = steps.length - 1;
}
async function loadShade() {
  const id = trip, when = S.when, day = await getShade(S.area, S.dates[when]);
  if (id !== trip || when !== S.when) return false;
  useDay(day);
  return true;
}

// Live: the sun where it really is, checked twice a minute.
function liveTime() {
  const now = wallClock(S.area.tz), m = +now.slice(11, 13) * 60 + +now.slice(14, 16);
  if (now.slice(0, 10) !== S.dates.live) { // past midnight: tomorrow has its own shadows
    S.dates.live = S.dates.today = now.slice(0, 10);
    loadShade().then((ok) => { if (ok) { liveTime(); computeBars(); } }).catch(() => {});
    return;
  }
  if (m < S.steps[0] || m > S.steps.at(-1)) {
    S.night = true;
    S.clock = m;
    S.t = m < S.steps[0] ? 0 : S.steps.length - 1;
    $('sun').value = S.t;
    city.setNight();
    plan();
  } else setTime((m - S.steps[0]) / 15);
}
setInterval(() => { if (S.when === 'live' && S.area && !playing) liveTime(); }, 30_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.when === 'live' && S.area && !playing) liveTime(); });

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
    const shade = S.night ? () => 1 : shadeAt(S.bytes, S.g.m, S.t);
    S.fast = route(S.g, S.a, S.b, shade, 0);
    S.cool = route(S.g, S.a, S.b, shade, S.avoid);
    const same = S.same = S.fast && S.cool && S.fast.path.join() === S.cool.path.join();
    city.setRoutes(pts(S.cool), same ? null : pts(S.fast));
    paint();
  });
}

function paint() {
  if (!S.cool) return;
  const mins = (v) => (v < .95 ? `${Math.round(v * 60)} sec` : `${v < 10 ? v.toFixed(1) : Math.round(v)} min`);
  $('pct').textContent = Math.round(S.cool.shade * 100);
  $('of').innerHTML = S.night ? '% shade. The<br>sun is down' : '% of your walk<br>in the shade';
  $('to').textContent = S.goal ? `To ${S.goal}` : '';
  $('to').hidden = !S.goal;
  const extra = (S.cool.minutes - S.fast.minutes) * 60;
  $('cool').textContent = `${mins(S.cool.minutes)}${extra >= 1 ? ` (+${extra < 90 ? `${Math.round(extra)} sec` : mins(extra / 60)})` : ''}`;
  $('fast').textContent = S.same ? 'Same route' : `${mins(S.fast.minutes)} (${Math.round(S.fast.shade * 100)}% shade)`;
  const longest = Math.max(S.cool.metres, S.fast.metres);
  legBar($('legs-cool'), S.cool, longest);
  legBar($('legs-fast'), S.fast, longest);
  $('sunmin').textContent = mins(S.cool.sunMinutes);
  const m = minutesNow(), feels = S.when !== 'summer' && S.weather?.feels?.[Math.floor(m / 60)];
  const label = (S.when === 'live' ? 'Live ' : '') + clockText(m) + (Number.isFinite(feels) ? `, feels ${Math.round(feels)}°C` : '');
  $('now').textContent = label;
  $('sun').setAttribute('aria-valuetext', `${label}. ${Math.round(S.cool.shade * 100)}% shade.`);
  drawBars();
}

function setTime(t) {
  S.night = false;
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
  offLive();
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
  const half = $('now').offsetWidth / 2, dial = document.querySelector('.dial'); // keep the label on screen at sunrise and sunset
  dial.style.setProperty('--x', `${Math.min(dial.clientWidth - half, Math.max(half, px + 26))}px`);
}
addEventListener('resize', drawBars);
const walkChanged = () => { strolling++; city.walk(1); plan(); clearTimeout(walkChanged.t); walkChanged.t = setTimeout(computeBars, 120); };

$('sun').addEventListener('input', (e) => { if (!S.steps) return; stop(); offLive(); sweeping++; strolling++; city.walk(1); setTime(+e.target.value); });
$('avoid').addEventListener('input', (e) => { S.avoid = +e.target.value; walkChanged(); });
const showWhen = () => document.querySelectorAll('[data-when]').forEach((x) => x.setAttribute('aria-pressed', x.dataset.when === S.when));
/** Moving the sun by hand means you are no longer looking at right now. Same day, so nothing to load. */
function offLive() { if (S.when === 'live') { S.when = 'today'; showWhen(); } }
document.querySelectorAll('[data-when]').forEach((b) => b.addEventListener('click', async () => {
  if (S.when === b.dataset.when || !S.area) return;
  stop();
  const prev = S.when, clock = minutesNow();
  S.when = b.dataset.when;
  sweeping++;
  showWhen();
  try {
    if (S.dates[prev] === S.dates[S.when] || await loadShade()) {
      if (S.when === 'live') liveTime(); else setTime((clock - S.steps[0]) / 15);
      computeBars();
    }
  } catch (e) { S.when = prev; showWhen(); note(e.message); }
}));

// Pins are real buttons laid over the canvas: draggable, and movable with arrow keys.
for (const k of ['a', 'b']) {
  const pin = $(`pin-${k}`);
  let grabbed = null;
  const moveTo = (x, y) => {
    const g = city.toGround(x, y);
    if (!g) return;
    const n = nearestNode(S.g, ...g);
    if (n !== S[k]) { S[k] = n; if (k === 'b') { S.goal = ''; S.goalGeo = toGeo(nodeAt(S.b)); } place(); walkChanged(); }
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
    if (best >= 0) { S[k] = best; if (k === 'b') { S.goal = ''; S.goalGeo = toGeo(nodeAt(S.b)); } place(); walkChanged(); }
  });
}
function place() {
  if (!S.g) return;
  for (const k of ['a', 'b']) {
    const s = city.toScreen([S.g.nodes[2 * S[k]], S.g.nodes[2 * S[k] + 1]]);
    $(`pin-${k}`).style.transform = `translate(${s.x}px, ${s.y}px)`;
  }
  if (S.me) { const s = city.toScreen(S.me); $('me').style.transform = `translate(${s.x}px, ${s.y}px)`; }
  placeLabels();
  const [x, y] = city.looking;
  $('area').hidden = Math.hypot(x, y) < 520 || !!S.follow;
}
city.onDraw(place);
$('area').addEventListener('click', () => {
  const [lat, lon] = toGeo(city.looking);
  visit(+lat.toFixed(4), +lon.toFixed(4), '');
});

// Landmarks and street names. Nearest to the front wins; anything that would overlap is left out.
let labels = [];
function makeLabels() {
  labels = [
    ...S.area.places.map((p) => {
      const el = document.createElement('button');
      el.type = 'button';
      el.className = 'spot';
      el.textContent = p.name.length > 28 ? `${p.name.slice(0, 26).trim()}…` : p.name;
      el.title = p.name;
      el.tabIndex = -1; // the same places are in the search list, which is easier by keyboard
      el.addEventListener('click', () => walkTo([p.x, p.y], p.name));
      return { el, at: [p.x, p.y], up: 22 };
    }),
    ...S.area.streets.map((r) => {
      const el = document.createElement('span');
      el.className = 'road';
      el.textContent = r.name;
      return { el, at: [(r.a[0] + r.b[0]) / 2, (r.a[1] + r.b[1]) / 2], ends: [r.a, r.b], up: 0 };
    }),
  ];
  $('labels').replaceChildren(...labels.map((l) => l.el));
  for (const l of labels) l.w = l.el.offsetWidth;
}
function placeLabels() {
  const wide = innerWidth > 860, taken = [], most = wide ? 9 : 5;
  let spots = 0;
  for (const k of ['a', 'b']) { const s = city.toScreen(nodeAt(S[k])); taken.push([s.x - 30, s.y - 62, s.x + 30, s.y + 6]); }
  if (S.me) { const s = city.toScreen(S.me); taken.push([s.x - 20, s.y - 20, s.x + 20, s.y + 20]); }
  // Keep the route itself readable: no label may sit on it.
  const way = pts(S.cool) || [];
  for (let i = 1; i < way.length; i++) {
    const p = city.toScreen(way[i - 1]), q = city.toScreen(way[i]), n = Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / 16) || 1;
    for (let j = 0; j <= n; j++) { const x = p.x + (q.x - p.x) * j / n, y = p.y + (q.y - p.y) * j / n; taken.push([x - 6, y - 6, x + 6, y + 6]); }
  }
  const left = wide ? 380 : 0, bottom = innerHeight - (wide ? 200 : 390);
  for (const l of labels) {
    const s = city.toScreen(l.at), x = s.x - l.w / 2, y = s.y - l.up - 14;
    const box = [x - 6, y - 4, x + l.w + 6, y + 32];
    const ok = s.ok && x > left && x + l.w < innerWidth - 8 && y > (wide ? 84 : 92) && s.y < bottom && !(l.ends ? false : spots >= most) && !taken.some((t) => box[0] < t[2] && box[2] > t[0] && box[1] < t[3] && box[3] > t[1]);
    l.el.hidden = !ok;
    if (!ok) continue;
    taken.push(box);
    if (!l.ends) { spots++; l.el.style.transform = `translate(${x}px, ${y}px)`; continue; }
    const [p, q] = l.ends.map((e) => city.toScreen(e));
    let turn = Math.atan2(q.y - p.y, q.x - p.x);
    if (Math.abs(turn) > Math.PI / 2) turn += Math.PI;
    l.el.style.transform = `translate(${x}px, ${y + 4}px) rotate(${turn}rad)`;
  }
}

$('gmaps').addEventListener('click', (e) => {
  const line = pts(S.cool);
  if (!line || line.length < 2) { e.preventDefault(); return note('Pick a destination first.'); }
  e.currentTarget.href = directionsUrl(line, toGeo, matchMedia('(pointer: coarse)').matches);
});

/** Set the destination to a point on the loaded map. */
function walkTo(at, name = '') {
  S.b = nearestNode(S.g, ...at);
  S.goal = name;
  S.goalGeo = toGeo(at);
  place();
  walkChanged();
  setTimeout(stroll, 200);
}
// A tap on the map, as opposed to a drag, also sets the destination.
let press = null;
$('map').addEventListener('pointerdown', (e) => { press = e.isPrimary ? [e.clientX, e.clientY, e.timeStamp] : null; });
$('map').addEventListener('pointerup', (e) => {
  if (!press || !S.g) return;
  if (Math.hypot(e.clientX - press[0], e.clientY - press[1]) > 6) { S.panned = true; return; } // looking around: stop steering the view
  if (e.timeStamp - press[2] > 500) return;
  const g = city.toGround(e.clientX, e.clientY);
  if (g && inside(g, 60)) walkTo(g);
});

// Follow me: the start of the walk is wherever you are.
const SPAN = 1080; // metres: the furthest apart two points can be, on either axis, and still share one map
/** Where to centre a map holding you and, if it is near enough, your destination. Rounded to about 100 m, so the
    server learns the neighbourhood and your exact position stays in this browser. */
function centreFor([lat, lon], goal) {
  if (goal) {
    const dy = (goal.geo[0] - lat) * K, dx = (goal.geo[1] - lon) * K * Math.cos(lat * Math.PI / 180);
    if (Math.max(Math.abs(dx), Math.abs(dy)) <= SPAN) { lat = (lat + goal.geo[0]) / 2; lon = (lon + goal.geo[1]) / 2; }
  }
  return [+lat.toFixed(3), +lon.toFixed(3)];
}
let watch = null, moving = false;
function unfollow() {
  if (watch !== null) navigator.geolocation.clearWatch(watch);
  watch = null;
  S.follow = false;
  document.body.classList.remove('following');
  if (S.g) $('pin-a').hidden = false;
}
function follow() {
  if (!navigator.geolocation) return lost('This browser cannot share your location.');
  unfollow();
  S.follow = true;
  S.panned = false;
  document.body.classList.add('following');
  if (S.area) note('Finding you'); else { busy('Finding you'); loadEl.className = 'load ask'; }
  let first = true;
  watch = navigator.geolocation.watchPosition(async ({ coords: c }) => {
    if (!S.follow || moving) return;
    const me = [c.latitude, c.longitude], fresh = first || !S.area;
    S.geo = me;
    clearTimeout(waiting);
    const far = fresh || !inside(toLocal(...me), -30);
    if (far) {
      moving = true;
      first = false;
      if (fresh) { S.when = 'live'; showWhen(); }
      const goal = !fresh && S.goalGeo ? { geo: S.goalGeo, name: S.goal } : null;
      try { await go(...centreFor(me, goal), '', { me, goal, quiet: !fresh }); note(''); } catch { if (fresh) { unfollow(); return; } } finally { moving = false; }
    }
    if (!S.follow) return;
    S.me = toLocal(...me);
    $('me').hidden = false;
    const n = nearestNode(S.g, ...S.me);
    if (!S.panned) city.lookAt(S.me);
    if (n !== S.a) { S.a = n; walkChanged(); }
    city.draw();
  }, (e) => {
    if (e.code !== 1 && S.me && !first) return; // the signal drops now and then: keep the last position and wait
    lost(e.code === 1 ? 'Location is turned off for this site. Allow it in your browser, or search for a place.' : 'Your location is not available right now. Search for a place instead.');
  }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 20000 });
}
/** No position yet: open the visitor's city, or New York if even that is unknown. */
async function openRoughly(text) {
  const w = await api('/api/where').then((r) => r.json()).catch(() => ({}));
  if (S.area || S.geo) return;
  S.when = 'live';
  showWhen();
  if (w.lat != null) await visit(w.lat, w.lon, w.city || '', { rough: true });
  if (!S.area && !S.geo) await visit(40.7536, -73.9832, 'New York', { rough: true });
  if (text && !S.geo) note(text);
}
function lost(text) {
  unfollow();
  clearTimeout(waiting);
  if (S.area) note(text); else openRoughly(text);
}
// People often miss the permission question, so do not leave them on a loading screen. A late answer still works.
let waiting;
function start() {
  waiting = setTimeout(() => { if (!S.area && !S.geo) openRoughly('Allow location in your browser to start from where you are.'); }, 7000);
  follow();
}
$('locate').addEventListener('click', follow);

// Search
const q = $('q'), hits = $('hits');
let results = [], at = -1, timer, asked = 0;
const close = () => { hits.hidden = true; q.setAttribute('aria-expanded', 'false'); at = -1; q.removeAttribute('aria-activedescendant'); };
hits.addEventListener('mousedown', (e) => e.preventDefault()); // keep the list open while something in it is clicked
function show(items, msg, lookup) {
  results = items;
  at = -1;
  hits.replaceChildren(...(msg ? [Object.assign(document.createElement('li'), { className: 'msg', textContent: msg })] : []), ...(items.map((it, i) => {
    const li = document.createElement('li'), small = document.createElement('small');
    li.id = `hit-${i}`;
    li.role = 'option';
    li.append(it.name, small);
    small.textContent = it.area;
    li.addEventListener('pointerdown', (e) => { e.preventDefault(); pick(i); });
    return li;
  })));
  if (lookup) {
    const a = Object.assign(document.createElement('a'), { href: searchUrl(lookup), target: '_blank', rel: 'noopener', textContent: 'Find it on Google Maps' });
    hits.firstChild.append(a, 'Right-click the place there, copy its coordinates and paste them here.');
  }
  hits.hidden = false;
  q.setAttribute('aria-expanded', 'true');
}
function pick(i) {
  const r = results[i];
  if (!r) return;
  q.value = '';
  close();
  q.blur();
  const at = r.at || (S.area && toLocal(r.lat, r.lon));
  if (at && inside(at)) return walkTo(at, r.name);
  const goal = r.spot ? { geo: [r.lat, r.lon], name: r.name } : null;
  if (goal && S.follow && S.geo) {
    const reach = Math.max(Math.abs(r.lat - S.geo[0]) * K, Math.abs(r.lon - S.geo[1]) * K * Math.cos(r.lat * Math.PI / 180));
    if (reach <= SPAN) return visit(...centreFor(S.geo, goal), '', { me: S.geo, goal }); // walkable from here, on a map that holds both ends
    note(`${r.name} is ${Math.round(reach / 1000) || 1} km away, too far for one walk. This is the area around it.`);
  }
  unfollow();
  S.me = null;
  $('me').hidden = true;
  visit(r.lat, r.lon, goal ? '' : r.name, { goal });
}
/** Landmarks on the loaded map, nearest to the start first. */
function nearby(text = '') {
  if (!S.area) return [];
  const [x, y] = S.follow && S.me ? S.me : nodeAt(S.a), t = text.toLowerCase();
  return S.area.places.filter((p) => p.name.toLowerCase().includes(t))
    .map((p) => ({ name: p.name, at: [p.x, p.y], d: Math.hypot(p.x - x, p.y - y) })).sort((a, b) => a.d - b.d).slice(0, 6)
    .map((p) => ({ ...p, area: `${Math.max(10, Math.round(p.d / 10) * 10)} m away` }));
}
async function look(open) {
  const text = q.value.trim(), id = ++asked;
  if (text.length < 2) return close();
  try {
    // About 10 km of precision is enough to prefer places in your city.
    const c = S.geo || (S.area && [S.area.lat, S.area.lon]), bias = c ? { lat: c[0].toFixed(1), lon: c[1].toFixed(1) } : {};
    const { items: r, missing, far } = await (await api(`/api/search?${new URLSearchParams({ q: text, ...bias })}`)).json();
    if (id !== asked) return;
    r.unshift(...nearby(text));
    if (open && r.length) { results = r; return pick(0); }
    const msg = missing && r.length ? `“${missing}” isn’t on the free map. The closest matches are below.` : far && r.length && !r[0].at ? 'Nothing by that name near you.' : r.length ? '' : 'Not on the free map.';
    show(r, msg, msg && text);
  } catch (e) { if (id === asked) { const near = nearby(text); show(near, near.length ? '' : e.message); } }
}
q.addEventListener('input', () => { asked++; clearTimeout(timer); timer = setTimeout(look, 350); });
q.addEventListener('blur', close);
// An empty search offers what is around you, then the best-mapped cities.
let presets;
q.addEventListener('focus', async () => {
  if (q.value.trim()) return;
  try { presets ??= await (await api('/api/cities')).json(); } catch { return; }
  if (document.activeElement === q && !q.value.trim()) show([...nearby(), ...presets]);
});
q.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') close();
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && results.length && !hits.hidden) {
    e.preventDefault();
    at = (at + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length;
    [...hits.querySelectorAll('[role=option]')].forEach((li, i) => li.setAttribute('aria-selected', i === at));
    q.setAttribute('aria-activedescendant', `hit-${at}`);
  }
});
$('find').addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); if (at >= 0) pick(at); else look(true); });

const url = new URLSearchParams(location.search);
const num = (k) => (url.has(k) && url.get(k) !== '' && Number.isFinite(+url.get(k)) ? +url.get(k) : null);
// Older versions wrote the New York default into the address by themselves, so that exact one is not a choice.
const oldDefault = url.get('name') === 'New York' && num('lat') === 40.7536;
if (num('lat') !== null && num('lon') !== null && !oldDefault) visit(num('lat'), num('lon'), (url.get('place') || url.get('name') || '').slice(0, 60));
else start();
