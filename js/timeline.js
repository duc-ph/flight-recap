// Turns flights into routes, timing and camera moves. No DOM here.
// Map coordinates: x = longitude, y = Web Mercator latitude, both in degrees (y is +-180 at the edges).

export const W = 1080, H = 1920, MAP_H = 1290, FOCUS_Y = 730, FPS = 30;
export const BEAT = 60 / 126;                 // flights start on the beats of the music
const INTRO = 3 * BEAT, OUTRO = 4.2, GAP = 2 * BEAT;
const MAX_VIEW = 105;                         // widest view during a flight; longer routes are followed
const PALETTE = ["#ff8a75", "#5fe3f2", "#b79bff", "#ff9be8", "#ffb04a", "#6fe8b0"];
export const EARTH_KM = 40075;
const RAD = Math.PI / 180;

export const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * RAD) / 2)) / RAD;
export const unmerc = (y) => (2 * Math.atan(Math.exp(y * RAD)) - Math.PI / 2) / RAD;
export const mix = (a, b, u) => a + (b - a) * u;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const ease = (u) => ((u = clamp(u, 0, 1)), u * u * u * (u * (6 * u - 15) + 10));
/** The copy of longitude x that is nearest to ref. */
export const near = (x, ref) => x + 360 * Math.round((ref - x) / 360);

export function distanceKm(a, b) {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Great circle, bowed a little to one side so that repeated routes stay visible. */
function route(a, b, x0, repeat, n = 160) {
  const vec = (p) => [Math.cos(p.lat * RAD) * Math.cos(p.lon * RAD), Math.cos(p.lat * RAD) * Math.sin(p.lon * RAD), Math.sin(p.lat * RAD)];
  const va = vec(a), vb = vec(b);
  const om = clamp(Math.acos(clamp(va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2], -1, 1)), 1e-6, Math.PI - 1e-3);
  const pts = [];
  let x = x0;
  for (let i = 0; i <= n; i++) {
    const t = i / n, p = Math.sin((1 - t) * om), q = Math.sin(t * om);
    const v = va.map((c, k) => (p * c + q * vb[k]) / Math.sin(om));
    x = near(Math.atan2(v[1], v[0]) / RAD, x);
    pts.push([x, merc(Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD)]);
  }
  const dx = pts[n][0] - pts[0][0], dy = pts[n][1] - pts[0][1], len = Math.hypot(dx, dy) || 1;
  const bow = (len < 40 ? 0.13 : 0.05) * (1 + 0.6 * (repeat % 4));
  pts.forEach((p, i) => {
    const s = bow * Math.sin((Math.PI * i) / n);
    p[0] -= dy * s;
    p[1] += dx * s;
  });
  return even(pts, n);
}

/** Resample to equal steps, so that the plane moves at a steady speed. */
function even(pts, n) {
  const run = [0];
  for (let i = 1; i < pts.length; i++) run.push(run[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const out = [];
  for (let i = 0, k = 1; i <= n; i++) {
    const s = (run[run.length - 1] * i) / n;
    while (k < run.length - 1 && run[k] < s) k++;
    const u = (s - run[k - 1]) / (run[k] - run[k - 1] || 1);
    out.push([mix(pts[k - 1][0], pts[k][0], u), mix(pts[k - 1][1], pts[k][1], u)]);
  }
  out.length_ = run[run.length - 1];
  return out;
}

export function at(pts, u) {
  const x = clamp(u, 0, 1) * (pts.length - 1), i = Math.min(Math.floor(x), pts.length - 2);
  return [mix(pts[i][0], pts[i + 1][0], x - i), mix(pts[i][1], pts[i + 1][1], x - i)];
}

export function bounds(pts) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
  }
  return b;
}

/** Longitude where the overview map is cut: where the fewest routes cross, by default the Bering Strait. */
function bestCut(flights) {
  let best = -170, score = Infinity;
  for (let c = -170; c < 190; c += 10) {
    const crossed = flights.filter((f) => Math.floor((f.box[0] - c) / 360) !== Math.floor((f.box[2] - c) / 360)).length;
    const s = crossed + (c === -170 ? 0 : c === -30 ? 0.4 : 0.6 + Math.abs(near(c, -30) + 30) / 1000);
    if (s < score) [best, score] = [c, s];
  }
  return best;
}

/** Length of every flight in beats. Without a `speed`, the video plays at normal speed but lasts at most `target` seconds. */
export function planTiming(list, airports, { speed = null, target = 60 } = {}) {
  const natural = list.map((f) => 4 + 2.5 * Math.min(distanceKm(airports.get(f.from), airports.get(f.to)) / 11000, 1));
  const sum = natural.reduce((a, b) => a + b, 0), room = (target - INTRO - OUTRO) / BEAT;
  const isGap = list.map((f, i) => i > 0 && list[i - 1].to !== f.from);
  const scale = speed ? 1 / speed : Math.min(1, (room - 2 * isGap.filter(Boolean).length) / sum);
  const quick = scale < 0.6;                  // too fast for a zoom on each flight: keep the camera calm
  const packed = speed ? scale : Math.min(1, room / sum);
  const beats = natural.map((n) => (quick ? Math.max(0.25, Math.round(n * packed * 4) / 4) : Math.max(2, Math.round(n * scale))));
  const gaps = isGap.map((g) => (g && !quick ? GAP : 0));
  const end = Math.round((INTRO + gaps.reduce((a, b) => a + b, 0)) / BEAT + beats.reduce((a, b) => a + b, 0)) * BEAT;
  return { beats, gaps, quick, end, duration: end + OUTRO };
}

export function buildTimeline(list, airports, { title = "", withYear = false, speed = null, target = 60 } = {}) {
  const { beats, gaps, quick, end, duration } = planTiming(list, airports, { speed, target });
  const flights = [], repeats = new Map(), places = new Map();
  let t = INTRO, total = 0, x = null;
  list.forEach((f, i) => {
    const a = airports.get(f.from), b = airports.get(f.to), key = f.from + f.to;
    const x0 = x === null ? a.lon : near(a.lon, x);
    const pts = route(a, b, x0, repeats.get(key) || 0);
    repeats.set(key, (repeats.get(key) || 0) + 1);
    const box = bounds(pts), km = distanceKm(a, b);
    const gap = gaps[i];
    const fit = Math.min(MAX_VIEW, Math.max((box[2] - box[0]) * 1.45, ((box[3] - box[1]) * 1.45 * W) / 800, 9));
    flights.push({ a, b, from: f.from, to: f.to, date: f.date, pts, box, km, before: total, fit, gap, length: pts.length_,
      start: pts[0], end: pts[pts.length - 1], t0: t + gap, t1: t + gap + beats[i] * BEAT, color: PALETTE[i % PALETTE.length] });
    for (const [code, p] of [[f.from, a], [f.to, b]]) if (!places.has(code)) places.set(code, p);
    t += gap + beats[i] * BEAT;
    total += km;
    x = pts[pts.length - 1][0];
  });
  flights.forEach((f, i) => {
    const w = (g) => clamp(0.55 * Math.sqrt(g.fit * f.fit), 9, 60);
    f.w0 = w(flights[i - 1] || f);
    f.w1 = w(flights[i + 1] || f);
  });
  // The jump between two copies of the map must not show: move the camera to the nearest copy.
  const cut = bestCut(flights);
  const tl = { flights, end, duration, intro: INTRO, km: total, quick, cut, title, withYear,
    cities: new Set([...places.values()].map((p) => p.city + p.country)).size };
  tl.world = worldView(tl);
  // Follow quick flights only as closely as keeps the plane in view; failing that, show the whole map.
  if (quick) for (const zoom of [1, 1.4, 1.9]) if ((tl.path = smoothPath(tl, zoom))) break;
  return tl;
}

function limit(c) {
  const [x, y, w] = c, s = w / W;
  return [x, clamp(y, -180 + (MAP_H - FOCUS_Y) * s, Math.max(180 - FOCUS_Y * s, -180 + (MAP_H - FOCUS_Y) * s)), w];
}

/** A view of every route, in the copy of the world that the overview map shows. */
function worldView(tl) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  for (const f of tl.flights) {
    const shift = 360 * Math.floor((f.start[0] - tl.cut) / 360);
    b[0] = Math.min(b[0], f.box[0] - shift); b[2] = Math.max(b[2], f.box[2] - shift);
    b[1] = Math.min(b[1], f.box[1]); b[3] = Math.max(b[3], f.box[3]);
  }
  const w = clamp(Math.max((b[2] - b[0]) * 1.13, ((b[3] - b[1]) * 1.3 * W) / 800), 30, 250);
  const south = -125 + ((MAP_H - FOCUS_Y) / W) * w;    // keep Antarctica out of the picture
  return [(b[0] + b[2]) / 2, Math.max((b[1] + b[3]) / 2, south), w];
}

/** Camera path for many short flights: frame each one loosely, then smooth over time.
    Returns null if the plane would often be out of view. */
function smoothPath(tl, zoom) {
  const step = 0.1, n = Math.ceil(tl.end / step) + 1, raw = [];
  for (let i = 0, k = 0; i < n; i++) {
    while (k < tl.flights.length - 1 && i * step >= tl.flights[k].t1) k++;
    const f = tl.flights[k];
    raw.push([(f.box[0] + f.box[2]) / 2, (f.box[1] + f.box[3]) / 2, Math.log(clamp(f.fit * 1.25, 38, 130) * zoom)]);
  }
  const r = 14;
  const path = raw.map((_, i) => {
    const sum = [0, 0, 0];
    let weight = 0;
    for (let d = -r; d <= r; d++) {
      const g = Math.exp(-((d / 6.5) ** 2) / 2), p = raw[clamp(i + d, 0, n - 1)];
      weight += g;
      for (let c = 0; c < 3; c++) sum[c] += g * p[c];
    }
    return sum.map((s) => s / weight);
  });
  const lost = path.filter(([x, y, w], i) => {
    const f = tl.flights[Math.min(currentIndex(tl, i * step), tl.flights.length - 1)], p = at(f.pts, progress(f, i * step)), s = W / Math.exp(w);
    return Math.abs(p[0] - x) * s > W * 0.47 || (p[1] - y) * s > FOCUS_Y - 370 || (y - p[1]) * s > MAP_H - FOCUS_Y - 130;
  }).length;
  return lost / n < 0.04 ? path : null;
}

function blend(a, b, u) {
  const w = Math.exp(mix(Math.log(a[2]), Math.log(b[2]), u));
  if (Math.abs(Math.log(b[2] / a[2])) > 0.5) u = (w - a[2]) / (b[2] - a[2]);   // zoom around a fixed point
  return [mix(a[0], b[0], u), mix(a[1], b[1], u), w];
}

export function progress(f, t) {
  const span = f.t1 - f.t0, pad = Math.min(0.2, span * 0.1);
  const u = clamp((t - f.t0 - pad) / (span - 1.75 * pad), 0, 1);
  return mix(u, ease(u), 0.75);
}

export function currentIndex(tl, t) {
  const i = tl.flights.findIndex((f) => t < f.t1);
  return i < 0 ? tl.flights.length : i;
}

function during(tl, t) {
  if (tl.quick && !tl.path) {
    const f = tl.flights[Math.min(currentIndex(tl, t), tl.flights.length - 1)];
    return [near(tl.world[0], (f.box[0] + f.box[2]) / 2), tl.world[1], tl.world[2]];
  }
  if (tl.quick) {
    const x = clamp(t / 0.1, 0, tl.path.length - 1.001), i = Math.floor(x), p = tl.path[i], q = tl.path[i + 1];
    return [mix(p[0], q[0], x - i), mix(p[1], q[1], x - i), Math.exp(mix(p[2], q[2], x - i))];
  }
  const i = Math.min(currentIndex(tl, t), tl.flights.length - 1), f = tl.flights[i];
  if (t < f.t0 && i > 0) {
    const p = tl.flights[i - 1];
    return blend([...p.end, p.w1], [...f.start, f.w0], ease((t - f.t0 + f.gap) / f.gap));
  }
  const u = progress(f, t), bump = Math.sin(Math.PI * u) ** 2, p = at(f.pts, u);
  return [mix(p[0], (f.box[0] + f.box[2]) / 2, 0.6 * bump), mix(p[1], (f.box[1] + f.box[3]) / 2, 0.6 * bump),
    Math.exp(mix(mix(Math.log(f.w0), Math.log(f.w1), ease(u)), Math.log(f.fit), bump))];
}

/** [x, y, view width in degrees] at time t. */
export function camera(tl, t) {
  const world = (ref) => [near(tl.world[0], ref), tl.world[1], tl.world[2]];
  if (t < tl.intro) {
    const to = during(tl, tl.intro);
    return limit(blend(world(to[0]), to, ease(t / tl.intro)));
  }
  if (t >= tl.end) {
    const from = during(tl, tl.end);
    return limit(blend(from, world(from[0]), ease((t - tl.end) / 2)));
  }
  return limit(during(tl, t));
}
