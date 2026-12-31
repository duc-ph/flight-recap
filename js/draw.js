// Draws one frame of the video on a 2D canvas.
import { W, H, MAP_H, FOCUS_Y, EARTH_KM, merc, unmerc, toVec, at, atArc, projector, camera, currentIndex, progress, ease } from "./timeline.js";
import { shortDate } from "./flights.js";

const BG = "#020b1c", YELLOW = "#ffd45e", SOFT = "#e4eef2";
const SANS = "DM Sans", MONO = "Space Mono";
const RAD = Math.PI / 180;
const miller = (lat) => (1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * lat * RAD))) / RAD;
const MINI_X = 40, MINI_Y = 1342, MINI_K = 1000 / 360, MINI_TOP = miller(80), MINI_BOTTOM = MINI_Y + (MINI_TOP - miller(-57)) * MINI_K;

/** Border lines as points on the globe, with a circle around each line to skip it quickly. */
function line3d(flat, step) {
  const v = [], n = flat.length;
  for (let i = 0, x = NaN, y = NaN; i < n; i += 2) {
    if (i && i < n - 2 && Math.hypot((flat[i] - x) * Math.cos(flat[i + 1] * RAD), flat[i + 1] - y) < step) continue;
    [x, y] = [flat[i], flat[i + 1]];
    v.push(toVec(x, y));
  }
  const sum = v.reduce((a, p) => a.map((c, k) => c + p[k]), [0, 0, 0]), len = Math.hypot(...sum) || 1, mid = sum.map((c) => c / len);
  return { v, mid, reach: Math.max(...v.map((p) => Math.hypot(p[0] - mid[0], p[1] - mid[1], p[2] - mid[2]))) };
}

export function prepareMap(raw) {
  const borders = [0.25, 0].map((step) => raw.borders.map((flat) => line3d(flat, step)));   // for far and near views
  const land = new Path2D();                   // overview map, x in degrees * MINI_K
  for (const flat of raw.land) {
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i] * MINI_K, y = MINI_Y + (MINI_TOP - miller(Math.max(-85, flat[i + 1]))) * MINI_K;
      if (i) land.lineTo(x, y);
      else land.moveTo(x, y);
    }
    land.closePath();
  }
  return { borders, land, labels: raw.labels.map(([name, lon, lat, size]) => ({ name, v: toVec(lon, lat), size })) };
}

let plane;
/** Top view of an airliner with its nose along +x, drawn once, with and without a shadow. */
function planeSprite() {
  if (plane) return plane;
  const S = 3, R = 90;
  const poly = (pts) => {
    const p = new Path2D();
    pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y)));
    p.closePath();
    return p;
  };
  const body = new Path2D("M66 0C60 -8 48 -9 36 -9L-44 -7Q-62 -3 -64 0Q-62 3 -44 7L36 9C48 9 60 8 66 0Z");
  const wings = [], tips = [], engines = [];
  for (const s of [-1, 1]) {
    wings.push(poly([[22, 6 * s], [-22, 62 * s], [-36, 62 * s], [-14, 6 * s]]), poly([[-44, 4 * s], [-62, 25 * s], [-71, 25 * s], [-60, 3 * s]]));
    tips.push(poly([[-15.5, 54 * s], [-22, 62 * s], [-36, 62 * s], [-32.5, 54 * s]]), poly([[-57.5, 20 * s], [-62, 25 * s], [-71, 25 * s], [-68.5, 20 * s]]));
    engines.push([-4, 27 * s - 4.5]);
  }
  const make = (paint) => {
    const c = document.createElement("canvas");
    c.width = c.height = 2 * R * S;
    const g = c.getContext("2d");
    g.scale(S, S);
    g.translate(R, R);
    paint(g);
    return c;
  };
  const top = make((g) => {
    const fill = (p, color, line) => {
      g.fillStyle = color;
      g.fill(p);
      if (line) {
        g.strokeStyle = "rgba(125,140,160,.75)";
        g.lineWidth = 1.2;
        g.stroke(p);
      }
    };
    g.strokeStyle = "#e8552d";
    g.lineWidth = 9;
    g.lineCap = "round";
    for (const [x, y] of engines) {
      g.beginPath();
      g.moveTo(x + 4.5, y + 4.5);
      g.lineTo(x + 17.5, y + 4.5);
      g.stroke();
    }
    wings.forEach((p) => fill(p, "#f1f4f8", true));
    tips.forEach((p) => fill(p, "#e8552d"));
    fill(body, "#fff", true);
    fill(poly([[-40, -1.6], [-66, -1.6], [-66, 1.6], [-40, 1.6]]), "#e8552d");
    fill(poly([[50, -5.5], [56, -4], [56, 4], [50, 5.5]]), "#22344c");
  });
  const shadow = make((g) => {
    g.shadowColor = "rgba(0,8,20,.55)";
    g.shadowBlur = 12 * S;
    g.shadowOffsetX = 1000 * S;                // only the blurred shadow lands on the canvas
    g.translate(-1000, 0);
    g.fillStyle = "#000";
    [body, ...wings].forEach((p) => g.fill(p));
  });
  return (plane = { top, shadow, R });
}

function drawPlane(ctx, x, y, angle, scale) {
  const { top, shadow, R } = planeSprite();
  for (const [img, dx, dy] of [[shadow, 9, 15], [top, 0, 0]]) {
    ctx.save();
    ctx.translate(x + dx * scale, y + dy * scale);
    ctx.rotate(angle);
    ctx.scale(scale, scale);
    ctx.drawImage(img, -R, -R, 2 * R, 2 * R);
    ctx.restore();
  }
}

function text(ctx, s, y, size, family, color, { alpha = 1, x = W / 2, maxWidth = W - 110 } = {}) {
  if (alpha <= 0) return;
  const font = (px) => `${family === SANS ? 600 : 400} ${px}px "${family}"`;
  ctx.font = font(size);
  const width = ctx.measureText(s).width;
  if (width > maxWidth) ctx.font = font((size * maxWidth) / width);
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  for (const [w, a] of [[9, 0.22], [5, 0.4]]) {
    ctx.strokeStyle = `rgba(0,6,15,${a * alpha})`;
    ctx.lineWidth = w;
    ctx.strokeText(s, x, y);
  }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillText(s, x, y);
  ctx.globalAlpha = 1;
}

/** A route up to share u. `place` returns null for points that are hidden behind the globe. */
function trail(ctx, pts, last, u, place, width, color, step = 1) {
  if (u <= 0) return;
  const n = Math.floor(u * (pts.length - 1));
  let down = false;
  const go = (v) => {
    const p = place(v);
    if (p && down) ctx.lineTo(p[0], p[1]);
    else if (p) ctx.moveTo(p[0], p[1]);
    down = !!p;
  };
  ctx.beginPath();
  for (let i = 0; i <= n; i += step) go(pts[i]);
  go(last(pts, u));
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(7,16,30,.8)";
  ctx.lineWidth = width + 3;
  ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function dot(ctx, p, ...rings) {
  if (!p) return;
  const [x, y] = p;
  for (const [r, color] of rings) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

function fade(ctx, y0, y1, a0, a1) {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, `rgba(2,11,28,${a0})`);
  g.addColorStop(1, `rgba(2,11,28,${a1})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, y0, W, y1 - y0);
}

const whole = (n) => Math.round(n).toLocaleString("en-US");

/** Draw the frame at time t. The canvas may be any size with the shape 9:16. */
export function drawFrame(ctx, tl, t, { globe, map, miles }) {
  const pixels = ctx.canvas.width, cam = camera(tl, t), fl = tl.flights;
  const cur = currentIndex(tl, t), f = cur < fl.length && t >= fl[cur].t0 ? fl[cur] : null, u = f ? progress(f, t) : 0;
  const unit = miles ? "mi" : "km", dist = (km) => `${whole(miles ? km / 1.609344 : km)} ${unit}`;
  ctx.setTransform(pixels / W, 0, 0, pixels / W, 0, 0);
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, MAP_H);
  ctx.clip();
  const radius = cam[2], project = projector(cam);
  const glow = ctx.createRadialGradient(W / 2, FOCUS_Y, radius * 0.97, W / 2, FOCUS_Y, radius * 1.16);
  glow.addColorStop(0, "rgba(86,160,255,.55)");
  glow.addColorStop(0.3, "rgba(60,120,230,.2)");
  glow.addColorStop(1, "rgba(40,90,200,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, MAP_H);
  dot(ctx, [W / 2, FOCUS_Y], [radius - 1, "#17396f"]);
  ctx.drawImage(globe.draw(cam, pixels), 0, 0, W, MAP_H);

  // Borders and country names
  ctx.beginPath();
  for (const { v, mid, reach } of map.borders[radius > 1500 ? 1 : 0]) {
    const m = project(mid), far = reach * radius;
    if (m[2] < -reach || m[0] + far < 0 || m[0] - far > W || m[1] + far < 0 || m[1] - far > MAP_H) continue;
    let down = false;
    for (const q of v) {
      const p = project(q);
      if (p[2] <= 0) down = false;
      else if (down) ctx.lineTo(p[0], p[1]);
      else {
        ctx.moveTo(p[0], p[1]);
        down = true;
      }
    }
  }
  ctx.strokeStyle = "rgba(169,220,236,.62)";
  ctx.lineWidth = 2.2;
  ctx.lineJoin = "round";
  ctx.stroke();
  for (const l of map.labels) {
    const [x, y, depth] = project(l.v), a = Math.min(1, (l.size * radius * RAD - 130) / 60, (depth - 0.45) / 0.2);
    if (a > 0 && y > 400 && y < MAP_H - 170 && x > -200 && x < W + 200) text(ctx, l.name, y, 24, MONO, SOFT, { alpha: 0.75 * a, x });
  }

  // Routes. They rise a little off the ground, so they show just past the edge of the globe too.
  const place = (v) => {
    const p = project(v);
    return p[2] > 0 || Math.hypot(p[0] - W / 2, p[1] - FOCUS_Y) > radius ? p : null;
  };
  const old = fl.length > 60 ? 3 : 4.5;
  for (const g of fl.slice(0, cur)) trail(ctx, g.arc, atArc, 1, place, old, g.color, fl.length > 60 ? 4 : 1);
  if (f) {
    const n = Math.max(6, Math.floor((f.length * RAD * f.fit) / 42)), shown = Math.min(1, (t - f.t0) / Math.min(0.3, (f.t1 - f.t0) / 4));
    for (let k = 1; k < n; k++) if (k / n > u + 0.02) dot(ctx, place(atArc(f.arc, k / n)), [5.2, `rgba(255,255,255,${shown})`]);
    trail(ctx, f.arc, atArc, u, place, 5.5, f.color);
  }
  const seen = new Map();
  fl.slice(0, cur + (f ? 1 : 0)).forEach((g, i) => {
    seen.set(g.from, g.a);
    if (i < cur) seen.set(g.to, g.b);
  });
  for (const p of seen.values()) dot(ctx, place(toVec(p.lon, p.lat)), [8.5, "#07101e"], [6.5, "#fff"]);
  if (f) {
    const span = f.t1 - f.t0, a = project(atArc(f.arc, u - 0.012)), b = project(atArc(f.arc, u + 0.012)), p = place(atArc(f.arc, u));
    const edge = Math.min((t - f.t0) / Math.min(0.25, span / 5), 1, (f.t1 - t) / Math.min(0.15, span / 6));
    const size = (0.95 + 0.2 * Math.sin(Math.PI * u)) * ease(edge) * (tl.quick ? 0.8 : 1);
    dot(ctx, place(f.arc[0]), [16, "#07101e"], [13, "#fff"], [10, YELLOW]);
    if (p && size > 0.02) drawPlane(ctx, p[0], p[1], Math.atan2(b[1] - a[1], b[0] - a[0]), size);
  }
  fade(ctx, 0, 470, 0.92, 0);
  fade(ctx, MAP_H - 330, MAP_H, 0, 1);
  ctx.restore();

  // Captions
  const km = cur === fl.length ? tl.km : fl[cur].before + fl[cur].km * u;
  const rounds = `${(km / EARTH_KM).toFixed(2)}× around the Earth`;
  if (f) {
    const a = tl.quick ? 1 : Math.min((t - f.t0) / 0.2, 1, (f.t1 - t) / 0.12);
    text(ctx, `${shortDate(f.date, tl.withYear)}   /   FLIGHT ${cur + 1} OF ${fl.length}`, 160, 34, MONO, YELLOW);
    text(ctx, `${f.a.city}  →  ${f.b.city}`, 262, 70, SANS, "#fff", { alpha: a });
    text(ctx, dist(f.km), 340, 38, MONO, SOFT, { alpha: a });
  }
  const headline = tl.title.includes("–") ? "MY YEARS IN FLIGHTS" : "MY YEAR IN FLIGHTS";
  if (t < tl.intro) {
    const a = Math.min(t / 0.25, 1, (tl.intro - t) / 0.25);
    text(ctx, headline, 160, 34, MONO, YELLOW, { alpha: a });
    text(ctx, tl.title, 290, 140, SANS, "#fff", { alpha: a });
  } else {
    const end = Math.min(1, Math.max(0, (t - tl.end) / 0.5)), a = Math.min((t - tl.intro) / 0.3, 1);
    text(ctx, `${dist(km)} flown`, 1200, 60, SANS, "#fff", { alpha: a });
    text(ctx, rounds, 1258, 34, MONO, YELLOW, { alpha: Math.min(a, 1 - end) });
    if (cur === fl.length) {
      text(ctx, `${tl.title}   /   ${headline}`, 160, 34, MONO, YELLOW, { alpha: end });
      text(ctx, rounds, 262, 70, SANS, "#fff", { alpha: end });
      text(ctx, `${fl.length} ${fl.length === 1 ? "flight" : "flights"}, ${tl.cities} cities`, 340, 38, MONO, SOFT, { alpha: end });
    }
  }

  // Overview map
  const mini = ([x, y]) => [MINI_X + (x - tl.cut) * MINI_K, MINI_Y + (MINI_TOP - miller(unmerc(y))) * MINI_K];
  ctx.save();
  ctx.beginPath();
  ctx.rect(MINI_X, MINI_Y, 1000, MINI_BOTTOM - MINI_Y);
  ctx.clip();
  ctx.fillStyle = "#3a5876";
  for (const off of [-360, 0, 360]) {
    ctx.save();
    ctx.translate(MINI_X + (off - tl.cut) * MINI_K, 0);
    ctx.fill(map.land, "evenodd");
    ctx.restore();
  }
  const minis = (g, each) => {
    for (let off = 360 * Math.ceil((tl.cut - g.box[2]) / 360); g.box[0] + off <= tl.cut + 360; off += 360) each(([x, y]) => mini([x + off, y]));
  };
  fl.slice(0, cur + (f ? 1 : 0)).forEach((g, i) => minis(g, (place) => trail(ctx, g.pts, at, i === cur ? u : 1, place, old > 4 ? 3.2 : 2, g.color, i === cur ? 1 : 4)));
  const wrap = (lon) => lon - 360 * Math.floor((lon - tl.cut) / 360);
  for (const p of seen.values()) dot(ctx, mini([wrap(p.lon), merc(p.lat)]), [old > 4 ? 4.5 : 3.5, "#fff"]);
  if (cur < fl.length) {
    const p = at(fl[cur].pts, u);
    dot(ctx, mini([wrap(p[0]), p[1]]), [11, "#07101e"], [8.5, YELLOW]);
  }
  ctx.restore();

  const dark = 1 - Math.max(0, Math.min(t / 0.2, 1, (tl.duration - t) / 0.4));
  if (dark > 0) {
    ctx.fillStyle = `rgba(0,0,0,${dark})`;
    ctx.fillRect(0, 0, W, H);
  }
}
