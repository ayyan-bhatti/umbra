// Solar position (low-precision NOAA / Meeus). Good to well under a degree, which is plenty for shadows.
const rad = Math.PI / 180;

/** @returns {{ alt:number, az:number }} radians; azimuth is clockwise from north. */
export function sunPosition(ms, lat, lon) {
  const d = ms / 86400000 - 10957.5; // days since J2000
  const M = (357.5291 + 0.98560028 * d) * rad;
  const C = (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) * rad;
  const L = M + C + (102.9372 + 180) * rad;
  const e = 23.4397 * rad;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.sin(L) * Math.cos(e), Math.cos(L));
  const H = (280.16 + 360.9856235 * d) * rad + lon * rad - ra;
  const p = lat * rad;
  const alt = Math.asin(Math.sin(p) * Math.sin(dec) + Math.cos(p) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(p) - Math.tan(dec) * Math.cos(p)) + Math.PI;
  return { alt, az };
}

/** UTC offset of a time zone at an instant, in ms. */
export function tzOffset(ms, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
    .formatToParts(ms).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

/** 'YYYY-MM-DD' + minutes after local midnight -> UTC ms. */
export function localToUtc(date, minutes, tz) {
  const guess = Date.parse(`${date}T00:00:00Z`) + minutes * 60000;
  return guess - tzOffset(guess - tzOffset(guess, tz), tz);
}

/** Local minutes of the 15-minute steps while the sun is more than 2 degrees up. */
export function daylightSteps(date, lat, lon, tz, every = 15) {
  const out = [];
  for (let m = 0; m < 1440; m += every) {
    if (sunPosition(localToUtc(date, m, tz), lat, lon).alt > 2 * rad) out.push(m);
  }
  return out;
}
