import { sunPosition, tzOffset } from '/engine/sun.js';

const $ = (id) => document.getElementById(id), clamp = (v) => Math.min(1, Math.max(0, v));
const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

// Headlines are split into words so each can move or light up on its own. Screen readers still get the sentence.
for (const h of document.querySelectorAll('[data-split]')) {
  const words = h.textContent.trim().split(/\s+/);
  const inner = document.createElement('span'), plain = document.createElement('span');
  inner.ariaHidden = 'true';
  plain.className = 'sr';
  plain.textContent = words.join(' ');
  words.forEach((w, i) => {
    const s = document.createElement('span');
    s.className = 'w';
    s.textContent = w;
    s.style.setProperty('--i', i);
    inner.append(s, ' ');
  });
  h.replaceChildren(plain, inner);
}

// Two real walks from POST /api/route (Midtown, 2026-07-15, 12:00): runs of [metres, 1 = sun | 0 = shade].
const WALKS = [
  [[66,1],[8,0],[14,1],[24.1,0],[62.9,1],[59.1,0],[5.8,1],[65.4,0],[12.6,1],[79,0],[15,1],[72,0],[462,1],[42.2,0],[23.8,1],[8,0],[7,1],[17.3,0],[61.7,1],[23.0,0],[56.0,1],[17.6,0],[62.4,1],[35.8,0],[29.2,1],[15,0],[65,1]],
  [[37,1],[44.4,0],[6.6,1],[308.5,0],[17.5,1],[17,0],[7,1],[57.3,0],[5.7,1],[9,0],[8,1],[70,0],[9,1],[69,0],[9,1],[70,0],[9,1],[70,0],[8,1],[56.7,0],[6.3,1],[3,0],[14,1],[83.5,0],[6.5,1],[60.1,0],[5.9,1],[9,0],[7,1],[72,0],[9,1],[71,0],[7,1],[59.1,0],[21.8,1],[59.1,0],[5.8,1],[85.5,0],[17.5,1]],
];
const METRES_PER_MIN = 78, LONGEST = Math.max(...WALKS.map((w) => w.reduce((s, [m]) => s + m, 0)));
const lanes = [...document.querySelectorAll('.walk')].map((el, i) => ({ runs: WALKS[i], canvas: el.querySelector('canvas'), dot: el.querySelector('i'), tally: el.querySelector('b') }));
function drawWalks(k) {
  const reach = LONGEST * k;
  for (const { runs, canvas, dot, tally } of lanes) {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(devicePixelRatio, 2);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const x = canvas.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, w, h);
    let at = 0, sun = 0;
    for (const [m, lit] of runs) {
      const d = Math.min(m, reach - at);
      if (d <= 0) break;
      x.fillStyle = lit ? '#ffd21f' : '#24123f';
      x.fillRect(at / LONGEST * w, 0, d / LONGEST * w + .6, h);
      if (lit) sun += d;
      at += d;
    }
    dot.style.transform = `translateX(${Math.min(w - 20, Math.max(20, at / LONGEST * w))}px)`;
    tally.textContent = (sun / METRES_PER_MIN).toFixed(1);
  }
}

// The street: two buildings, two people, one sun
const GROUND = 560, L = { x0: 60, x1: 340, top: 150 }, R = { x0: 1100, x1: 1380, top: 270 };
let html = '';
for (const b of [L, R]) {
  html += `<rect x="${b.x0}" y="${b.top}" width="${b.x1 - b.x0}" height="${GROUND - b.top}" fill="#24123f"/><rect x="${b.x0 - 10}" y="${b.top - 12}" width="${b.x1 - b.x0 + 20}" height="14" fill="#3d2668"/>`;
  for (let y = b.top + 34; y < GROUND - 60; y += 62) for (let x = b.x0 + 34; x < b.x1 - 40; x += 58) html += `<rect x="${x}" y="${y}" width="28" height="34" rx="2" fill="#4a3078"/>`;
}
$('s-b').innerHTML = html;
const person = (x) => `<g transform="translate(${x} ${GROUND})"><path d="M-9 0V-34M9 0V-34" stroke="currentColor" stroke-width="13" stroke-linecap="round"/><rect x="-17" y="-84" width="34" height="56" rx="15"/><circle cy="-104" r="16"/></g>`;
$('s-p1').innerHTML = person(440);
$('s-p2').innerHTML = person(1000);

function setSun(x) {
  const u = (x - 720) / 680, y = 80 + 210 * u * u;
  for (const id of ['s-sun', 's-glow']) $(id).setAttribute('transform', `translate(${x} ${y})`);
  $('street').style.setProperty('--air', `color-mix(in srgb, #e6b8c8 ${Math.round(Math.abs(u) ** 3 * 100)}%, #c6bbe0)`);
  // Whichever building stands between the sun and the road throws the shadow.
  const left = x < 720, b = left ? L : R, far = left ? R : L, edge = left ? b.x1 : b.x0, dir = left ? 1 : -1, wall = left ? far.x0 : far.x1;
  const slope = Math.tan(Math.max(.2, (1 - Math.abs(u)) * 1.45)); // sun height as an angle
  const reach = (GROUND - b.top) / slope;
  $('s-shade').setAttribute('points', `${edge},${b.top} ${edge + dir * reach},${GROUND} ${edge},${GROUND}`);
  const climb = Math.max(far.top, b.top + Math.abs(wall - edge) * slope); // where the shadow meets the opposite wall
  $('s-wall').setAttribute('points', climb < GROUND ? `${far.x0},${climb} ${far.x1},${climb} ${far.x1},${GROUND} ${far.x0},${GROUND}` : '');
  const shaded = (px) => { const d = (px - edge) * dir; return d < reach && b.top + d * slope < GROUND - 80; };
  const s = [shaded(440), shaded(1000)];
  s.forEach((on, i) => { const p = $(`s-p${i + 1}`), c = on ? '#f2eef9' : '#ffd21f'; p.setAttribute('fill', c); p.setAttribute('color', c); });
  const text = s[0] && s[1] ? 'Both pavements are in shade.' : s[0] ? 'Walk on the left.' : s[1] ? 'Walk on the right.' : 'No shade on either side. Take another street.';
  if ($('verdict').textContent !== text) $('verdict').textContent = text;
}
const range = $('s-range');
let held = false; // the sun follows the scroll until someone takes hold of it
range.addEventListener('input', () => { held = true; setSun(+range.value); });
setSun(330);

// Everything that follows the scroll
const why = $('why'), litWords = [...why.querySelectorAll('.w')], header = document.querySelector('.top'), dark = [...document.querySelectorAll('[data-dark]')];
const proof = $('proof'), street = $('street');
let queued = false, lastY = scrollY;
function frame() {
  queued = false;
  // The header steps aside while you read down, and returns when you scroll up.
  if (Math.abs(scrollY - lastY) > 6) { header.classList.toggle('away', scrollY > lastY && scrollY > innerHeight * .5); lastY = scrollY; }
  const vh = innerHeight;
  if (!still) {
    const k = clamp((vh * .85 - litWords[0].getBoundingClientRect().top) / (vh * .55));
    litWords.forEach((w, i) => w.style.setProperty('--l', clamp(k * (litWords.length + 2) - i)));
    const r = proof.getBoundingClientRect();
    if (r.top < vh && r.bottom > 0) drawWalks(clamp((-r.top + vh * .25) / (r.height - vh * 1.05)));
    const s = street.getBoundingClientRect();
    if (!held && s.top < vh && s.bottom > 0) { const x = 150 + 1140 * clamp((vh - s.top) / (s.height + vh * .3)); range.value = x; setSun(x); }
  }
  const lineY = 44, w = why.getBoundingClientRect();
  header.classList.toggle('dark', dark.some((el) => { const b = el.getBoundingClientRect(); return b.top <= lineY && b.bottom > lineY; }) || (!still && w.top > 0 && w.top < vh * .92));
}
const ask = () => { if (!queued) { queued = true; requestAnimationFrame(frame); } };
addEventListener('scroll', ask, { passive: true });
addEventListener('resize', () => { if (still) drawWalks(1); ask(); });
if (still) drawWalks(1);
frame();

// Footer: the sun follows the pointer behind the name
const eclipse = $('eclipse');
if (!still) $('foot').addEventListener('pointermove', (e) => eclipse.style.setProperty('--sx', (.14 + .72 * e.clientX / innerWidth).toFixed(3)), { passive: true });

// Cities, with the real sun over each one at this moment
const list = $('cities');
try {
  const res = await fetch('/api/cities');
  if (!res.ok) throw new Error(res.status);
  const rows = (await res.json()).map((c) => {
    const li = document.createElement('li'), a = document.createElement('a'), n = document.createElement('span'), info = document.createElement('span'), time = document.createElement('b'), sun = document.createElement('span');
    a.href = `/map?${new URLSearchParams({ lat: c.lat, lon: c.lon, place: c.name })}`;
    n.className = 'n';
    n.textContent = c.name;
    info.className = 'a';
    info.append(time, sun);
    a.append(n, info);
    li.append(a);
    list.append(li);
    return { c, time, sun };
  });
  const tick = () => {
    const now = Date.now();
    for (const { c, time, sun } of rows) {
      time.textContent = new Date(now + tzOffset(now, c.tz)).toISOString().slice(11, 16);
      const { alt } = sunPosition(now, c.lat, c.lon), ratio = 1 / Math.tan(alt);
      sun.textContent = alt < .035 ? 'Sun is down' : `Your shadow is ${ratio < 10 ? ratio.toFixed(1) : Math.round(ratio)}× your height`;
    }
  };
  tick();
  setInterval(tick, 20_000);
} catch {
  list.innerHTML = '<li><a href="/map"><span class="n">Open the map</span></a></li>';
}
