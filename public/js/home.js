// Cities list
const list = document.getElementById('cities');
try {
  const cities = await (await fetch('/api/cities')).json();
  for (const c of cities) {
    const li = document.createElement('li'), a = document.createElement('a');
    a.href = `/map?${new URLSearchParams({ lat: c.lat, lon: c.lon, name: c.name })}`;
    for (const [cls, text] of [['n', c.name], ['a', c.area]]) { const s = document.createElement('span'); s.className = cls; s.textContent = text; a.append(s); }
    li.append(a);
    list.append(li);
  }
} catch {
  list.innerHTML = '<li><a href="/map"><span class="n">Open the map</span></a></li>';
}

// Proof strips fill when you reach them
const proof = document.getElementById('proof');
new IntersectionObserver(([e], o) => { if (e.isIntersecting) { proof.classList.add('seen'); o.disconnect(); } }, { threshold: .35 }).observe(proof);

// The street: two buildings, two people, one sun
const svg = document.querySelector('.street svg'), $ = (id) => document.getElementById(id);
const GROUND = 560, L = { x0: 60, x1: 340, top: 150 }, R = { x0: 1100, x1: 1380, top: 270 };
let html = '';
for (const b of [L, R]) {
  html += `<rect x="${b.x0}" y="${b.top}" width="${b.x1 - b.x0}" height="${GROUND - b.top}" fill="#24123f"/>`;
  for (let y = b.top + 34; y < GROUND - 60; y += 62) for (let x = b.x0 + 34; x < b.x1 - 40; x += 58) html += `<rect x="${x}" y="${y}" width="28" height="34" fill="#3d2668"/>`;
}
$('s-b').innerHTML = html;
const person = (x) => `<g transform="translate(${x} ${GROUND})"><rect x="-15" y="-74" width="30" height="74" rx="15"/><circle cy="-94" r="17"/></g>`;
$('s-p1').innerHTML = person(440);
$('s-p2').innerHTML = person(1000);

function setSun(x) {
  x = Math.min(1400, Math.max(40, x));
  const u = (x - 720) / 680, y = 70 + 210 * u * u;
  $('s-sun').setAttribute('transform', `translate(${x} ${y})`);
  // Whichever building stands between the sun and the road throws the shadow.
  const fromLeft = x < 720, b = fromLeft ? L : R, edge = fromLeft ? b.x1 : b.x0, dir = fromLeft ? 1 : -1;
  const slope = Math.tan(Math.max(.2, (1 - Math.abs(u)) * 1.45)); // sun height as an angle
  const reach = (GROUND - b.top) / slope;
  $('s-shade').setAttribute('points', `${edge},${b.top} ${edge + dir * reach},${GROUND} ${edge},${GROUND}`);
  const shaded = (px) => { const d = (px - edge) * dir; return d < reach && b.top + d * slope < GROUND - 80; };
  $('s-p1').setAttribute('fill', shaded(440) ? '#f2eef9' : '#ffd21f');
  $('s-p2').setAttribute('fill', shaded(1000) ? '#f2eef9' : '#ffd21f');
}
setSun(330);
svg.addEventListener('pointermove', (e) => {
  const r = svg.getBoundingClientRect();
  setSun((e.clientX - r.left) / r.width * 1440);
});

// The header flips to light ink over dark sections
const top_ = document.querySelector('.top'), under = new Set();
new IntersectionObserver((es) => {
  es.forEach((e) => (e.isIntersecting ? under.add(e.target) : under.delete(e.target)));
  top_.classList.toggle('dark', under.size > 0);
}, { rootMargin: '-44px 0px -92% 0px' }).observe(document.querySelector('.why'));
new IntersectionObserver(([e]) => { if (e.isIntersecting) top_.classList.add('dark'); else if (!under.size) top_.classList.remove('dark'); }, { rootMargin: '-44px 0px -92% 0px' }).observe(document.querySelector('footer'));
