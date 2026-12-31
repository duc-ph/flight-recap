// Draws the satellite map on a globe with WebGL. Each Web Mercator map tile is a curved patch of the sphere.
import { W, MAP_H, FOCUS_Y, projector, toVec, unmerc } from "./timeline.js";

const TILE = 512, MAX_ZOOM = 5, GRID = 32, KEEP = 120;
const RAD = Math.PI / 180;

const VERTEX = `
attribute vec2 grid;
uniform vec3 tile;      // x, y, tiles per side
uniform vec3 uv;        // part of the texture: offset, scale
uniform mat3 view;      // east, north and depth axes of the camera
uniform vec2 scale, centre;
varying vec2 at;
varying float depth, lat;
void main() {
  vec2 g = clamp(grid, 0., 1.), m = (tile.xy + g) / tile.z;
  float lon = (m.x * 2. - 1.) * 3.14159265358979, y = (1. - 2. * m.y) * 3.14159265358979;
  lat = 2. * atan(exp(y)) - 1.5707963267949;
  if (grid.y < 0. && tile.y == 0.) lat = 1.5707963267949;                  // close the caps at the poles
  if (grid.y > 1. && tile.y == tile.z - 1.) lat = -1.5707963267949;
  vec3 p = vec3(cos(lat) * cos(lon), cos(lat) * sin(lon), sin(lat)) * view;
  at = uv.xy + g * uv.z;
  depth = p.z;
  gl_Position = vec4(centre + p.xy * scale, 0., 1.);
}`;
const FRAGMENT = `
precision highp float;
uniform sampler2D map;
uniform float radius;   // in canvas pixels
varying vec2 at;
varying float depth, lat;
void main() {
  if (depth <= 0.) discard;
  float edge = clamp(radius * (1. - sqrt(max(0., 1. - depth * depth))), 0., 1.), rim = 1. - depth;
  vec3 c = texture2D(map, at).rgb;
  vec3 ice = lat > 0. ? vec3(.10, .25, .49) : vec3(.80, .83, .84);
  c = mix(c, ice, smoothstep(lat > 0. ? 1.40 : 1.25, lat > 0. ? 1.484 : 1.45, abs(lat)));                     // the tiles end at 85 degrees
  c = mix(c * (1. - .35 * rim * rim), vec3(.42, .70, 1.), .55 * rim * rim * rim * rim);
  gl_FragColor = vec4(c, 1.) * edge;
}`;

/** Points spread over a tile, to find out whether it is in the picture. */
const samples = new Map();
function samplesOf(z, x, y) {
  const key = `${z}/${x}-${y}`;
  let s = samples.get(key);
  if (!s) {
    const n = 2 ** z, k = 8;
    s = { key, pts: [], density: 0 };
    const lats = Array.from({ length: k + 1 }, (_, j) => unmerc(180 - (360 * (y + j / k)) / n));
    const widest = lats[0] * lats[k] < 0 ? 0 : Math.min(Math.abs(lats[0]), Math.abs(lats[k]));
    s.density = (TILE * n) / (2 * Math.PI * Math.cos(widest * RAD));      // texture pixels per radian on the ground
    if (y === 0) lats[0] = 90;
    if (y === n - 1) lats[k] = -90;
    for (const lat of lats) for (let i = 0; i <= k; i++) s.pts.push(toVec((360 * (x + i / k)) / n - 180, lat));
    s.reach = Math.sin(Math.min(1.5, (2 * Math.PI) / n / k));
    samples.set(key, s);
  }
  return s;
}

export class Globe {
  constructor(base) {
    this.base = base;
    this.files = new Map();
    this.images = new Map();
    this.canvas = document.createElement("canvas");
    this.canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => {
      this.images.clear();
      this.setup();
    });
    this.gl = this.canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false, depth: false });
    if (!this.gl) throw new Error("This browser cannot draw the globe, because WebGL is switched off or missing.");
    this.setup();
  }

  setup() {
    const gl = this.gl, program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`globe: ${gl.getProgramInfoLog(program)}`);
    gl.useProgram(program);
    this.at = Object.fromEntries(["tile", "uv", "view", "scale", "centre", "radius"].map((n) => [n, gl.getUniformLocation(program, n)]));
    const rows = [-1, ...Array.from({ length: GRID + 1 }, (_, j) => j / GRID), 2], pts = [], index = [], w = GRID + 1;
    rows.forEach((y, j) => {
      for (let i = 0; i <= GRID; i++) {
        pts.push(i / GRID, y);
        if (i && j) index.push(j * w + i, j * w + i - 1, (j - 1) * w + i, (j - 1) * w + i, j * w + i - 1, (j - 1) * w + i - 1);
      }
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
    this.count = index.length;
    const grid = gl.getAttribLocation(program, "grid");
    gl.enableVertexAttribArray(grid);
    gl.vertexAttribPointer(grid, 2, gl.FLOAT, false, 0, 0);
    this.sharp = gl.getExtension("EXT_texture_filter_anisotropic");
  }

  /** The tiles that a view needs, as [z, x, y]: detailed enough for the picture, and no more. */
  cover(cam, pixels) {
    const place = projector(cam), wanted = (cam[2] * pixels) / W, out = [];
    const visit = (z, x, y) => {
      const s = samplesOf(z, x, y);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const v of s.pts) {
        const p = place(v);
        if (p[2] < -s.reach) continue;
        x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
      }
      const mx = (x1 - x0) / 7 + 2, my = (y1 - y0) / 7 + 2;
      if (z > 1 && !(x0 - mx < W && x1 + mx > 0 && y0 - my < MAP_H && y1 + my > 0)) return;
      if (z === MAX_ZOOM || s.density >= wanted) return void out.push([z, x, y]);
      for (let k = 0; k < 4; k++) visit(z + 1, 2 * x + (k & 1), 2 * y + (k >> 1));
    };
    visit(0, 0, 0);
    return out;
  }

  list(cam, pixels) {
    return this.cover(cam, pixels).map(([z, x, y]) => `${z}/${x}-${y}`);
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

  /** Load a tile onto the graphics card. The least recently used ones make room. */
  image(key) {
    let e = this.images.get(key);
    if (e) {
      this.images.delete(key);
      this.images.set(key, e);
      return e.promise;
    }
    e = { texture: null };
    e.promise = this.file(key).then((b) => createImageBitmap(b)).then((bmp) => {
      if (this.images.get(key) === e) e.texture = this.upload(bmp);
      bmp.close();
    });
    e.promise.catch(() => this.images.get(key) === e && this.images.delete(key));
    this.images.set(key, e);
    for (const [k, old] of this.images) {
      if (this.images.size <= KEEP) break;
      if (!old.texture || k === "0/0-0" || this.needed?.has(k)) continue;
      this.gl.deleteTexture(old.texture);
      this.images.delete(k);
    }
    return e.promise;
  }

  upload(bitmap) {
    const gl = this.gl, texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, bitmap);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (this.sharp) gl.texParameterf(gl.TEXTURE_2D, this.sharp.TEXTURE_MAX_ANISOTROPY_EXT, 2);
    return texture;
  }

  /** Wait until every tile of a view is loaded. */
  ready(cam, pixels) {
    const keys = ["0/0-0", ...this.list(cam, pixels)];   // the first one can stand in for any other
    this.needed = new Set(keys);
    return Promise.all(keys.map((k) => this.image(k)));
  }

  /** Fetch every tile that a list of views needs ahead of time. */
  async preload(cams, pixels, onProgress) {
    const keys = new Set(["0/0-0"]);
    for (const cam of cams) for (const k of this.list(cam, pixels)) keys.add(k);
    const queue = [...keys];
    let done = 0;
    await Promise.all(Array.from({ length: 12 }, async () => {
      while (queue.length) {
        await this.file(queue.shift());
        onProgress?.(++done / keys.size);
      }
    }));
  }

  /** Paint the globe for a view and return the canvas that holds it. */
  draw(cam, pixels) {
    const gl = this.gl, k = pixels / W, h = Math.round(MAP_H * k), tiles = this.cover(cam, pixels);
    if (this.canvas.width !== pixels || this.canvas.height !== h) [this.canvas.width, this.canvas.height] = [pixels, h];
    gl.viewport(0, 0, pixels, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const [lon, lat, radius] = cam;
    gl.uniformMatrix3fv(this.at.view, false, [...toVec(lon + 90, 0), ...toVec(lon, lat + 90), ...toVec(lon, lat)]);
    gl.uniform2f(this.at.scale, (2 * radius) / W, (2 * radius) / MAP_H);
    gl.uniform2f(this.at.centre, 0, 1 - (2 * FOCUS_Y) / MAP_H);
    gl.uniform1f(this.at.radius, radius * k);
    this.needed = new Set(tiles.map(([z, x, y]) => `${z}/${x}-${y}`));
    for (const [z, x, y] of tiles) {
      this.image(`${z}/${x}-${y}`).catch(() => {});
      for (let up = 0; up <= z; up++) {        // a coarser tile stands in until this one arrives
        const f = 2 ** up, e = this.images.get(`${z - up}/${Math.floor(x / f)}-${Math.floor(y / f)}`);
        if (!e?.texture) continue;
        gl.bindTexture(gl.TEXTURE_2D, e.texture);
        gl.uniform3f(this.at.uv, (x % f) / f, (y % f) / f, 1 / f);
        gl.uniform3f(this.at.tile, x, y, 2 ** z);
        gl.drawElements(gl.TRIANGLES, this.count, gl.UNSIGNED_SHORT, 0);
        break;
      }
    }
    return this.canvas;
  }
}
