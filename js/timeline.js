// Turns flights into routes, timing and camera moves. No DOM here.
// The main map is a globe with north up. A camera is [longitude, latitude, radius]: the place in the middle of
// the picture, and the radius of the globe in video pixels.
// The overview map is flat: x = longitude, y = Web Mercator latitude, both in degrees.

export const W = 1080, H = 1920, MAP_H = 1290, FOCUS_Y = 730, FPS = 30;
export const BEAT = 60 / 126;                 // flights start on the beats of the music
const INTRO = 3 * BEAT, OUTRO = 4.2, GAP = 2 * BEAT;
const WHOLE = 490, FAR = 600, NEAR = 6900;   // globe radius that shows all of it, on long flights, and on short hops
const PALETTE = ["#ff8a75", "#5fe3f2", "#b79bff", "#ff9be8", "#ffb04a", "#6fe8b0"];
export const EARTH_KM = 40075;
const RAD = Math.PI / 180;

export const merc = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * RAD) / 2)) / RAD;
export const unmerc = (y) => (2 * Math.atan(Math.exp(y * RAD)) - Math.PI / 2) / RAD;
export const mix = (a, b, u) => a + (b - a) * u;
export const toVec = (lon, lat) => [Math.cos(lat * RAD) * Math.cos(lon * RAD), Math.cos(lat * RAD) * Math.sin(lon * RAD), Math.sin(lat * RAD)];
const toLonLat = (v) => [Math.atan2(v[1], v[0]) / RAD, Math.atan2(v[2], Math.hypot(v[0], v[1])) / RAD];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (v) => v.map((c) => c / (Math.hypot(...v) || 1));
const mixVec = (a, b, u) => [mix(a[0], b[0], u), mix(a[1], b[1], u), mix(a[2], b[2], u)];
const angle = (a, b) => Math.acos(clamp(dot(a, b), -1, 1)) / RAD;
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const ease = (u) => ((u = clamp(u, 0, 1)), u * u * u * (u * (6 * u - 15) + 10));
/** The copy of longitude x that is nearest to ref. */
export const near = (x, ref) => x + 360 * Math.round((ref - x) / 360);

export function distanceKm(a, b) {
  const h = Math.sin(((b.lat - a.lat) * RAD) / 2) ** 2
    + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(((b.lon - a.lon) * RAD) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Great circle, bowed a little to one side so that repeated routes stay visible, and lifted off the ground.
    Returns the points on the globe (`arc`) and the same points on the flat overview map (`pts`). */
function route(a, b, x0, repeat, n = 160) {
  const va = toVec(a.lon, a.lat), vb = toVec(b.lon, b.lat);
  const om = clamp(angle(va, vb) * RAD, 1e-6, Math.PI - 1e-3), length = om / RAD;
  let side = unit([va[1] * vb[2] - va[2] * vb[1], va[2] * vb[0] - va[0] * vb[2], va[0] * vb[1] - va[1] * vb[0]]);
  const straight = Array.from({ length: n + 1 }, (_, i) => {
    const p = Math.sin((1 - i / n) * om) / Math.sin(om), q = Math.sin((i / n) * om) / Math.sin(om);
    return [0, 1, 2].map((k) => p * va[k] + q * vb[k]);
  });
  const top = straight.reduce((m, v) => (Math.abs(v[2]) > Math.abs(m) ? v[2] : m), 0);
  if (Math.abs(top) > 0.9) {                  // bow away from the pole, never across it to its other side
    if (side[2] * top > 0) side = side.map((c) => -c);
    repeat = 2 * repeat + (a.lon > b.lon ? 1 : 0);
  }
  const bow = om * (length < 40 ? 0.13 : 0.05) * (1 + 0.6 * (repeat % 4)), lift = Math.min(0.06, length / 1500);
  let x = x0;
  const pts = [], arc = straight.map((c, i) => {
    const h = Math.sin((Math.PI * i) / n), v = unit(mixVec(c, [c[0] + side[0], c[1] + side[1], c[2] + side[2]], Math.tan(bow * h)));
    const [lon, lat] = toLonLat(v);
    x = near(lon, x);
    pts.push([x, merc(lat)]);
    return v.map((k) => k * (1 + lift * h));
  });
  return { arc, pts, length };
}

/** The point at share u of a route on the globe. */
export function atArc(arc, u) {
  const x = clamp(u, 0, 1) * (arc.length - 1), i = Math.min(Math.floor(x), arc.length - 2);
  return mixVec(arc[i], arc[i + 1], x - i);
}

/** Projects points of the globe into the picture: [x, y, depth]. Ground with a depth below 0 is on the far side. */
export function projector([lon, lat, radius]) {
  const e = toVec(lon + 90, 0), n = toVec(lon, lat + 90), c = toVec(lon, lat);
  return (v) => [W / 2 + radius * dot(v, e), FOCUS_Y - radius * dot(v, n), dot(v, c)];
}

/** How a route is best seen: its middle, the radius at which it fills the picture, and how close it goes to a pole. */
function frameRoute(arc, pts, length) {
  const mid = atArc(arc, 0.5), [lon, lat] = toLonLat(mid), b = bounds(arc.map(projector([lon, lat, 1])));
  const top = Math.max(...pts.map((p) => Math.abs(unmerc(p[1]))));
  return { mid, midLat: lat, fit: clamp(Math.min(745 / (b[2] - b[0] || 1e-6), 550 / (b[3] - b[1] || 1e-6)), FAR, NEAR), polar: clamp((top - 55) / 15, 0, 1) * clamp((length - 20) / 25, 0, 1) };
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
    const { arc, pts, length } = route(a, b, x0, repeats.get(key) || 0);
    repeats.set(key, (repeats.get(key) || 0) + 1);
    const box = bounds(pts), km = distanceKm(a, b);
    const gap = gaps[i];
    flights.push({ a, b, from: f.from, to: f.to, date: f.date, arc, pts, box, km, before: total, gap, length, ...frameRoute(arc, pts, length),
      t0: t + gap, t1: t + gap + beats[i] * BEAT, color: PALETTE[i % PALETTE.length] });
    for (const [code, p] of [[f.from, a], [f.to, b]]) if (!places.has(code)) places.set(code, p);
    t += gap + beats[i] * BEAT;
    total += km;
    x = pts[pts.length - 1][0];
  });
  flights.forEach((f, i) => {
    // Near a pole the globe turns under the plane, so stay further out there.
    const r = (g) => Math.min(clamp(Math.sqrt(g.fit * f.fit) / 0.55, 1100, NEAR), NEAR * (750 / NEAR) ** Math.max(f.polar, g.polar));
    f.r0 = r(flights[i - 1] || f);
    f.r1 = r(flights[i + 1] || f);
  });
  const cut = bestCut(flights);
  const tl = { flights, end, duration, intro: INTRO, km: total, quick, cut, title, withYear,
    cities: new Set([...places.values()].map((p) => p.city + p.country)).size };
  Object.assign(tl, worldView([...places.values()], flights));
  // Follow quick flights only as closely as keeps the plane in view; failing that, turn the whole globe calmly.
  if (quick) tl.path = smoothPath(tl, 1, 0.65) || smoothPath(tl, 1.5, 0.65) || smoothPath(tl, 0, 0.9);
  return tl;
}

/** Keep the middle of a wide view away from the poles, where "north is up" would make the globe spin. */
function limit([x, lat, r]) {
  const most = mix(66, 82, clamp(Math.log(r / 1100) / Math.log(4), 0, 1));
  return [x, clamp(lat, -most, most), r];
}

/** The opening and closing view. `around` means that no single view of the globe shows every airport. */
function worldView(places, flights) {
  const all = places.map((p) => toVec(p.lon, p.lat));
  let middle = null, widest = Infinity;
  for (let lat = -50; lat <= 50; lat += 2.5) for (let lon = -180; lon < 180; lon += 2.5) {
    const c = toVec(lon, lat), far = Math.max(...all.map((v) => angle(v, c)));
    if (far < widest) [middle, widest] = [[lon, lat], far];
  }
  const around = widest > 78;
  if (around) return { world: [flights[0].a.lon, clamp(flights[0].a.lat, -25, 25), WHOLE], around };
  return { world: [...middle, clamp(400 / Math.sin(clamp(widest, 1, 90) * RAD), WHOLE, 2400)], around };
}

/** Camera path for many short flights: frame each one loosely, then smooth over `wide` seconds.
    `zoom` 0 shows the whole globe. Returns null if the plane would often be out of view. */
function smoothPath(tl, zoom, wide) {
  const step = 0.1, n = Math.ceil(tl.end / step) + 1, raw = [];
  for (let i = 0, k = 0; i < n; i++) {
    while (k < tl.flights.length - 1 && i * step >= tl.flights[k].t1) k++;
    const f = tl.flights[k];
    raw.push([mix(f.pts[0][0], f.pts[f.pts.length - 1][0], 0.5), f.midLat, Math.log(zoom ? clamp(f.fit / 1.25, FAR, 1600) / zoom : WHOLE)]);
  }
  const sigma = wide / step, r = Math.ceil(2.2 * sigma);
  const path = raw.map((_, i) => {
    const sum = [0, 0, 0];
    let weight = 0;
    for (let d = -r; d <= r; d++) {
      const g = Math.exp(-((d / sigma) ** 2) / 2), p = raw[clamp(i + d, 0, n - 1)];
      weight += g;
      for (let c = 0; c < 3; c++) sum[c] += g * p[c];
    }
    return sum.map((s) => s / weight);
  });
  if (!zoom) return path;
  const lost = path.filter(([x, y, l], i) => {
    const f = tl.flights[Math.min(currentIndex(tl, i * step), tl.flights.length - 1)];
    return !inPicture(projector(limit([x, y, Math.exp(l)]))(atArc(f.arc, progress(f, i * step))));
  }).length;
  return lost / n < 0.04 ? path : null;
}

/** Whether a projected point is on the near side and clear of the captions. */
export const inPicture = ([x, y, depth]) => depth > 0.05 && x > 30 && x < W - 30 && y > 365 && y < MAP_H - 125;

function blend(a, b, u) {
  const r = Math.exp(mix(Math.log(a[2]), Math.log(b[2]), u));
  if (Math.abs(Math.log(b[2] / a[2])) > 0.5) u = (1 / r - 1 / a[2]) / (1 / b[2] - 1 / a[2]);   // zoom around a fixed point
  return [mix(a[0], b[0], u), mix(a[1], b[1], u), r];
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
  if (tl.quick) {
    const x = clamp(t / 0.1, 0, tl.path.length - 1.001), i = Math.floor(x), p = tl.path[i], q = tl.path[i + 1];
    return [mix(p[0], q[0], x - i), mix(p[1], q[1], x - i), Math.exp(mix(p[2], q[2], x - i))];
  }
  const i = Math.min(currentIndex(tl, t), tl.flights.length - 1), f = tl.flights[i], from = f.pts[0][0], to = f.pts[f.pts.length - 1][0];
  if (t < f.t0 && i > 0) {
    const p = tl.flights[i - 1];
    return blend([p.pts[p.pts.length - 1][0], p.b.lat, p.r1], [from, f.a.lat, f.r0], ease((t - f.t0 + f.gap) / f.gap));
  }
  const u = progress(f, t), bump = Math.sin(Math.PI * u) ** 2;
  const [lon, lat] = toLonLat(mixVec(atArc(f.arc, u), f.mid, 0.6 * bump));
  // Longitudes race past near a pole: turn the globe evenly there instead.
  const turn = mix(from, to, u);
  return [mix(near(lon, at(f.pts, u)[0]), turn, f.polar), lat,
    Math.exp(mix(mix(Math.log(f.r0), Math.log(f.r1), ease(u)), Math.log(f.fit), bump))];
}

/** [longitude, latitude, globe radius] at time t. */
export function camera(tl, t) {
  if (t < tl.intro) {
    const to = during(tl, tl.intro);
    return limit(blend([near(tl.world[0], to[0]), tl.world[1], tl.world[2]], to, ease(t / tl.intro)));
  }
  if (t < tl.end) return limit(during(tl, t));
  const from = limit(during(tl, tl.end)), [x, lat, r] = tl.world;
  if (!tl.around) return limit(blend(from, [near(x, from[0]), lat, r], ease((t - tl.end) / 2)));
  // Once around, on in the direction of the journey, so that every route shows.
  const first = tl.flights[0].pts[0][0], last = tl.flights.at(-1).pts.at(-1)[0], way = last < first - 1 ? -1 : 1;
  const u = clamp((t - tl.end) / (OUTRO - 0.3), 0, 1), out = blend(from, [0, lat, r], ease((t - tl.end) / 1.6));
  return limit([mix(from[0], near(x, from[0] + 270 * way), u * u * (3 - 2 * u)), out[1], out[2]]);
}
