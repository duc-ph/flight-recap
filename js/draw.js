// Draws one frame of the video on a 2D canvas.
import { W, H, MAP_H, FOCUS_Y, EARTH_KM, merc, unmerc, near, at, camera, currentIndex, progress, ease } from "./timeline.js";
import { shortDate } from "./flights.js";

const TILE = 512, MAX_ZOOM = 5;
const BG = "#020b1c", YELLOW = "#ffd45e", SOFT = "#e4eef2";
const SANS = "DM Sans", MONO = "Space Mono";
const RAD = Math.PI / 180;
const miller = (lat) => (1.25 * Math.log(Math.tan(Math.PI / 4 + 0.4 * lat * RAD))) / RAD;
const MINI_X = 40, MINI_Y = 1342, MINI_K = 1000 / 360, MINI_TOP = miller(80), MINI_BOTTOM = MINI_Y + (MINI_TOP - miller(-57)) * MINI_K;

/** Loads map tiles and keeps the recently used ones decoded. */
export class Tiles {
  constructor(base) {
    this.base = base;
    this.files = new Map();
    this.images = new Map();
    this.sheets = [];
  }

  level(cam, pixels) {
    const lod = Math.log2(((pixels / cam[2]) * 360) / TILE);   // screen pixels per tile pixel, as a level
    return Math.max(0, Math.min(MAX_ZOOM, lod));
  }

  /** Tiles that a view needs on level z: [z, x, y], where x may run past the edge of the world. */
  cover(cam, z) {
    const n = 2 ** z, k = n / 360, w = cam[2], x0 = Math.floor((cam[0] - w / 2 + 180) * k), x1 = Math.floor((cam[0] + w / 2 + 180) * k);
    const y0 = Math.floor((180 - cam[1] - (FOCUS_Y / W) * w) * k), y1 = Math.floor((180 - cam[1] + ((MAP_H - FOCUS_Y) / W) * w) * k);
    return { z, n, x0, x1, y0: Math.max(0, y0), y1: Math.min(n - 1, y1) };
  }

  list(cam, pixels) {
    const lod = this.level(cam, pixels), out = [];
    for (const z of new Set([Math.floor(lod), Math.ceil(lod)])) {
      const c = this.cover(cam, z);
      for (let y = c.y0; y <= c.y1; y++) for (let x = c.x0; x <= c.x1; x++) out.push(`${z}/${((x % c.n) + c.n) % c.n}-${y}`);
    }
    return out;
  }

  file(key) {
    if (!this.files.has(key)) {
      const get = async (tries) => {
        try {
          const r = await fetch(`${this.base}/${key}.webp`);
          if (!r.ok) throw new Error(`map tile ${key}: ${r.status}`);
          return await r.blob();
        } catch (e) {
          if (!tries) throw e;
          await new Promise((ok) => setTimeout(ok, 500));
          return get(tries - 1);
        }
      };
      const p = get(2);
      p.catch(() => this.files.delete(key));
      this.files.set(key, p);
    }
    return this.files.get(key);
  }

  async image(key) {
    let e = this.images.get(key);
    if (e) {
      this.images.delete(key);                 // move to the end: least recently used first
      this.images.set(key, e);
      return e.promise;
    }
    e = { bitmap: null };
    e.promise = this.file(key).then((b) => createImageBitmap(b)).then((bmp) => (e.bitmap = bmp));
    e.promise.catch(() => this.images.delete(key));
    this.images.set(key, e);
    for (const [k, old] of this.images) {
      if (this.images.size <= 160) break;
      if (!old.bitmap || k === key) continue;
      old.bitmap.close();
      this.images.delete(k);
    }
    return e.promise;
  }

  /** Wait until every tile of a view is decoded. */
  ready(cam, pixels) {
    return Promise.all(this.list(cam, pixels).map((k) => this.image(k)));
  }

  /** Fetch every tile of a whole timeline ahead of time. */
  async preload(tl, pixels, onProgress) {
    const keys = new Set(["0/0-0"]);
    for (let t = 0; t < tl.duration; t += 0.05) for (const k of this.list(camera(tl, t), pixels)) keys.add(k);
    const queue = [...keys];
    let done = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (queue.length) {
        await this.file(queue.shift());
        onProgress?.(++done / keys.size);
      }
    }));
  }

  /** Compose the visible tiles of a level 1:1 on a sheet, so that no seams show when it is scaled. */
  sheet(cam, z) {
    const c = this.cover(cam, z), id = `${z} ${c.x0} ${c.x1} ${c.y0} ${c.y1}`;
    let s = this.sheets[z];
    if (!s) {
      const canvas = document.createElement("canvas");
      s = this.sheets[z] = { canvas, ctx: canvas.getContext("2d"), id: "", whole: false };
    }
    if (s.id === id && s.whole) return { s, c };
    const w = (c.x1 - c.x0 + 1) * TILE, h = (c.y1 - c.y0 + 1) * TILE;
    if (s.canvas.width !== w || s.canvas.height !== h) [s.canvas.width, s.canvas.height] = [w, h];
    s.id = id;
    s.whole = true;
    for (let y = c.y0; y <= c.y1; y++) {
      for (let x = c.x0; x <= c.x1; x++) {
        const dx = (x - c.x0) * TILE, dy = (y - c.y0) * TILE, tx = ((x % c.n) + c.n) % c.n;
        const key = `${z}/${tx}-${y}`, e = this.images.get(key);
        if (e?.bitmap) {
          s.ctx.drawImage(e.bitmap, dx, dy);
          continue;
        }
        s.whole = false;
        this.image(key).catch(() => {});
        s.ctx.fillStyle = "#17396f";
        s.ctx.fillRect(dx, dy, TILE, TILE);
        for (let up = 1; up <= z; up++) {      // a coarser tile stands in until this one arrives
          const f = 2 ** up, p = this.images.get(`${z - up}/${Math.floor(tx / f)}-${Math.floor(y / f)}`);
          if (!p?.bitmap) continue;
          const q = TILE / f;
          s.ctx.drawImage(p.bitmap, (tx % f) * q, (y % f) * q, q, q, dx, dy, TILE, TILE);
          break;
        }
      }
    }
    return { s, c };
  }

  draw(ctx, cam, pixels) {
    const lod = this.level(cam, pixels), lo = Math.floor(lod), frac = lod - lo, px = W / cam[2];
    const layer = (z, alpha) => {
      const { s, c } = this.sheet(cam, z), deg = 360 / c.n;
      ctx.globalAlpha = alpha;
      ctx.drawImage(s.canvas, (c.x0 * deg - 180 - cam[0]) * px + W / 2, (c.y0 * deg - 180 + cam[1]) * px + FOCUS_Y,
        (c.x1 - c.x0 + 1) * deg * px, (c.y1 - c.y0 + 1) * deg * px);
      ctx.globalAlpha = 1;
    };
    layer(lo, 1);
    if (frac > 0.02) layer(lo + 1, frac);      // blend levels, so that sharpness never jumps
  }
}

export function prepareMap(raw) {
  const borders = raw.borders.map((flat) => {
    const path = new Path2D(), b = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i], y = merc(flat[i + 1]);
      if (i) path.lineTo(x, y);
      else path.moveTo(x, y);
      b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y);
    }
    return { path, b };
  });
  const land = new Path2D();                   // overview map, x in degrees * MINI_K
  for (const flat of raw.land) {
    for (let i = 0; i < flat.length; i += 2) {
      const x = flat[i] * MINI_K, y = MINI_Y + (MINI_TOP - miller(Math.max(-85, flat[i + 1]))) * MINI_K;
      if (i) land.lineTo(x, y);
      else land.moveTo(x, y);
    }
    land.closePath();
  }
  return { borders, land, labels: raw.labels.map(([name, x, lat, size]) => ({ name, x, y: merc(lat), size })) };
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

function trail(ctx, f, u, place, width) {
  if (u <= 0) return;
  const n = Math.floor(u * (f.pts.length - 1));
  ctx.beginPath();
  for (let i = 0; i <= n; i++) ctx.lineTo(...place(f.pts[i]));
  ctx.lineTo(...place(at(f.pts, u)));
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.strokeStyle = "rgba(7,16,30,.8)";
  ctx.lineWidth = width + 3;
  ctx.stroke();
  ctx.strokeStyle = f.color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function dot(ctx, [x, y], ...rings) {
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
export function drawFrame(ctx, tl, t, { tiles, map, miles }) {
  const pixels = ctx.canvas.width, cam = camera(tl, t), s = W / cam[2], fl = tl.flights;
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
  tiles.draw(ctx, cam, pixels);

  // Borders and country names
  const lo = [cam[0] - cam[2] / 2, cam[1] - (MAP_H - FOCUS_Y) / s], hi = [cam[0] + cam[2] / 2, cam[1] + FOCUS_Y / s];
  ctx.save();
  ctx.translate(W / 2, FOCUS_Y);
  ctx.scale(s, -s);
  ctx.translate(-cam[0], -cam[1]);
  ctx.strokeStyle = "rgba(169,220,236,.62)";
  ctx.lineWidth = 2.2 / s;
  ctx.lineJoin = "round";
  const first = 360 * Math.floor((lo[0] + 180) / 360), copies = [];
  for (let off = first; off - 180 < hi[0]; off += 360) copies.push(off);
  for (const off of copies) {
    ctx.save();
    ctx.translate(off, 0);
    for (const { path, b } of map.borders) {
      if (b[2] + off >= lo[0] && b[0] + off <= hi[0] && b[3] >= lo[1] && b[1] <= hi[1]) ctx.stroke(path);
    }
    ctx.restore();
  }
  ctx.restore();
  for (const l of map.labels) {
    const a = Math.min(1, (l.size * s - 130) / 60), y = FOCUS_Y - (l.y - cam[1]) * s;
    if (a <= 0 || y < 400 || y > MAP_H - 170) continue;
    for (const off of copies) {
      const x = (l.x + off - cam[0]) * s + W / 2;
      if (x > -200 && x < W + 200) text(ctx, l.name, y, 24, MONO, SOFT, { alpha: 0.75 * a, x });
    }
  }

  // Routes. Each is drawn in every copy of the world that is in view.
  const placer = (off) => ([x, y]) => [(x + off - cam[0]) * s + W / 2, FOCUS_Y - (y - cam[1]) * s];
  const inView = (g, each) => {
    for (let off = 360 * Math.ceil((lo[0] - g.box[2]) / 360); g.box[0] + off <= hi[0]; off += 360) each(placer(off));
  };
  const old = tl.flights.length > 60 ? 3 : 4.5;
  for (const g of fl.slice(0, cur)) inView(g, (place) => trail(ctx, g, 1, place, old));
  if (f) {
    const n = Math.max(6, Math.floor((f.length * W) / f.fit / 42)), shown = Math.min(1, (t - f.t0) / Math.min(0.3, (f.t1 - f.t0) / 4));
    inView(f, (place) => {
      for (let k = 1; k < n; k++) if (k / n > u + 0.02) dot(ctx, place(at(f.pts, k / n)), [5.2, `rgba(255,255,255,${shown})`]);
      trail(ctx, f, u, place, 5.5);
    });
  }
  const seen = new Map();
  fl.slice(0, cur + (f ? 1 : 0)).forEach((g, i) => {
    seen.set(g.from, g.a);
    if (i < cur) seen.set(g.to, g.b);
  });
  for (const p of seen.values()) {
    const at0 = placer(0)([near(p.lon, cam[0]), merc(p.lat)]);
    dot(ctx, at0, [8.5, "#07101e"], [6.5, "#fff"]);
  }
  if (f) {
    const span = f.t1 - f.t0, a = placer(0)(at(f.pts, u - 0.012)), b = placer(0)(at(f.pts, u + 0.012));
    const edge = Math.min((t - f.t0) / Math.min(0.25, span / 5), 1, (f.t1 - t) / Math.min(0.15, span / 6));
    const size = (0.95 + 0.2 * Math.sin(Math.PI * u)) * ease(edge) * (tl.quick ? 0.8 : 1);
    inView(f, (place) => {
      dot(ctx, place(f.start), [16, "#07101e"], [13, "#fff"], [10, YELLOW]);
      if (size > 0.02) drawPlane(ctx, ...place(at(f.pts, u)), Math.atan2(b[1] - a[1], b[0] - a[0]), size);
    });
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
  fl.slice(0, cur + (f ? 1 : 0)).forEach((g, i) => minis(g, (place) => trail(ctx, g, i === cur ? u : 1, place, old > 4 ? 3.2 : 2)));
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
