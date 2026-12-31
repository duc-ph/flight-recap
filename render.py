#!/usr/bin/env python3
"""Render flights.json as a vertical animated flight map (1080x1920, H.264).

  ./fetch_assets.sh && python3 render.py            -> out/flights.mp4
  python3 render.py --still 12.5 --out out/f.png    -> one frame, at 12.5 s
"""
import argparse
import json
import math
import multiprocessing as mp
import os
import subprocess
from pathlib import Path

import cv2
import numpy as np
import skia

import music

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
W, H, MAP_H, FPS = 1080, 1920, 1290, 30
FOCUS_Y = 730            # screen y of the camera centre, below the title
LON0 = -30.0             # longitudes are unwrapped to [LON0, LON0 + 360): the Pacific is unbroken
MAX_LAT = 82.0
EARTH_KM = 40075         # equator
TEX_PPD = 60             # pixels per degree of the largest texture level
LEVELS = 5
BEAT = 60 / 126          # flights start on the beats of the music, at 126 bpm
INTRO, OUTRO, GAP = 3 * BEAT, 4.2, 2 * BEAT
MAX_VIEW = 105.0         # widest view during a flight, in degrees; longer routes are followed
BG = 0xFF020B1C
YELLOW = 0xFFFFD45E
PALETTE = [0xFFFF8A75, 0xFF5FE3F2, 0xFFB79BFF, 0xFFFF9BE8, 0xFFFFB04A, 0xFF6FE8B0]


# ---------- projection ----------

def merc(lat):
    return np.degrees(np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)))


def unmerc(y):
    return np.degrees(2 * np.arctan(np.exp(np.radians(y))) - np.pi / 2)


def miller(lat):
    return np.degrees(1.25 * np.log(np.tan(np.pi / 4 + 0.4 * np.radians(lat))))


def unwrap(lon):
    return (lon - LON0) % 360 + LON0


MAX_Y = float(merc(MAX_LAT))
MINI_X, MINI_Y, MINI_PPD = 40, 1342, 1000 / 360
MINI_TOP = float(miller(80))


def mini_xy(lon, lat):
    return MINI_X + (lon - LON0) * MINI_PPD, MINI_Y + (MINI_TOP - miller(lat)) * MINI_PPD


# ---------- base map ----------

def build_texture():
    """Reproject the Blue Marble image to Mercator and store a resolution pyramid."""
    if (CACHE / f"tex{LEVELS - 1}.npy").exists():
        return
    print("building map texture (first run only)")
    src = cv2.imread(str(CACHE / "bluemarble.jpg"))
    h = int(2 * MAX_Y * TEX_PPD)
    lat = unmerc(MAX_Y - (np.arange(h) + 0.5) / TEX_PPD)
    rows = (90 - lat) * src.shape[0] / 180 - 0.5
    img = np.empty((h, src.shape[1], 3), np.uint8)
    for a in range(0, h, 1000):
        r = rows[a:a + 1000]
        lo = max(int(r[0]) - 1, 0)
        part = src[lo:int(r[-1]) + 3]
        # Remap column blocks: OpenCV limits a side to 32767.
        for c in range(0, src.shape[1], 5400):
            mx, my = np.meshgrid(np.arange(5400, dtype=np.float32), (r - lo).astype(np.float32))
            img[a:a + 1000, c:c + 5400] = cv2.remap(part[:, c:c + 5400], mx, my, cv2.INTER_LINEAR,
                                                    borderMode=cv2.BORDER_REPLICATE)
        img[a:a + 1000] = grade(img[a:a + 1000])
    for lv in range(LEVELS):
        np.save(CACHE / f"tex{lv}.npy", img)
        img = cv2.resize(img, (img.shape[1] // 2, img.shape[0] // 2), interpolation=cv2.INTER_AREA)


def grade(bgr):
    """Lift the oceans to a clear blue and cool the land."""
    f = bgr.astype(np.float32) / 255
    b, g, r = f[..., 0], f[..., 1], f[..., 2]
    sea = np.clip((b - np.maximum(r, g * 0.8) - 0.01) * 25, 0, 1)[..., None]
    water = np.stack([0.38 + 0.62 * b, 0.19 + 0.80 * g, 0.07 + 0.75 * r], -1)
    luma = (0.2 * b + 0.6 * g + 0.2 * r)[..., None]
    land = (0.6 * f + 0.4 * luma) * np.float32([0.88, 0.86, 0.80]) + np.float32([0.18, 0.17, 0.08])
    return (np.clip(water * sea + land * (1 - sea), 0, 1) * 255).astype(np.uint8)


def sample(level, cam):
    tex, ppd = TEX[level], TEX_PPD / 2 ** level
    cx, cy, view = cam
    k = ppd * view / W                                     # texture pixels per screen pixel
    x0 = (cx + 180) * ppd - W / 2 * k
    y0 = (MAX_Y - cy) * ppd - FOCUS_Y * k
    xa, ya = math.floor(x0) - 1, math.floor(y0) - 1
    cols = np.arange(xa, xa + int(W * k) + 4) % tex.shape[1]
    rows = np.clip(np.arange(ya, ya + int(MAP_H * k) + 4), 0, tex.shape[0] - 1)
    crop = tex[rows[0]:rows[-1] + 1]
    if cols[0] < cols[-1]:
        crop = crop[:, cols[0]:cols[-1] + 1]
    else:
        crop = np.concatenate([crop[:, cols[0]:], crop[:, :cols[-1] + 1]], 1)
    m = np.float32([[k, 0, x0 - xa], [0, k, y0 - rows[0]]])
    return cv2.warpAffine(crop, m, (W, MAP_H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP,
                          borderMode=cv2.BORDER_REPLICATE)


def base_map(cam):
    # Blend two pyramid levels, so that zooming never switches sharpness abruptly.
    lod = min(max(math.log2(TEX_PPD * cam[2] / W), 0), LEVELS - 1)
    lo = int(lod)
    img, frac = sample(lo, cam), lod - lo
    if frac > 0.02 and lo + 1 < LEVELS:
        img = cv2.addWeighted(img, 1 - frac, sample(lo + 1, cam), frac, 0)
    return img


# ---------- vector map data ----------

def lines_of(geom):
    t, c = geom["type"], geom["coordinates"]
    if t == "LineString":
        return [c]
    if t in ("MultiLineString", "Polygon"):
        return c
    return [ring for poly in c for ring in poly]


def load_vectors():
    borders = []
    for f in json.loads((CACHE / "borders.geojson").read_text())["features"]:
        for line in lines_of(f["geometry"]):
            a = np.array(line)[:, :2]
            a[:, 1] = merc(np.clip(a[:, 1], -MAX_LAT, MAX_LAT))
            for off in (0, 360):
                b = a + [off, 0]
                borders.append((b.min(0), b.max(0), poly(b)))

    land = skia.Path()
    for f in json.loads((CACHE / "land50.geojson").read_text())["features"]:
        for line in lines_of(f["geometry"]):
            a = np.array(line)[:, :2]
            if np.ptp(a[:, 0]) * np.ptp(a[:, 1]) < 0.3:
                continue
            for off in (0, 360):
                x, y = mini_xy(a[:, 0] + off, np.clip(a[:, 1], -85, 85))
                land.addPath(poly(np.stack([x, y], 1), True))
    land.setFillType(skia.PathFillType.kEvenOdd)

    labels = []
    for f in json.loads((CACHE / "countries.geojson").read_text())["features"]:
        p = f["properties"]
        rings = [np.array(r) for r in lines_of(f["geometry"])]
        big = max(rings, key=lambda r: np.ptp(r[:, 0]) * np.ptp(r[:, 1]))
        size = math.sqrt(np.ptp(big[:, 0]) * np.ptp(big[:, 1]))
        name = p["ADMIN"].replace("United States of America", "United States").upper()
        labels.append((name, float(unwrap(p["LABEL_X"])), float(merc(p["LABEL_Y"])), size))
    return borders, land, labels


def poly(pts, close=False):
    path = skia.Path()
    path.addPoly([skia.Point(float(x), float(y)) for x, y in pts], close)
    return path


# ---------- routes and timeline ----------

def great_circle_km(a, b):
    p1, p2 = math.radians(a["lat"]), math.radians(b["lat"])
    dl = math.radians(b["lon"] - a["lon"])
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0088 * math.asin(math.sqrt(h))


def route(a, b, repeat, n=240):
    """Great circle in (lon, mercator y), bowed to one side so that repeats stay visible."""
    def vec(p):
        la, lo = math.radians(p["lat"]), math.radians(p["lon"])
        return np.array([math.cos(la) * math.cos(lo), math.cos(la) * math.sin(lo), math.sin(la)])
    va, vb = vec(a), vec(b)
    om = math.acos(np.clip(va @ vb, -1, 1))
    t = np.linspace(0, 1, n)[:, None]
    v = (np.sin((1 - t) * om) * va + np.sin(t * om) * vb) / math.sin(om)
    lon = unwrap(np.degrees(np.arctan2(v[:, 1], v[:, 0])))
    pts = np.stack([lon, merc(np.degrees(np.arcsin(v[:, 2])))], 1)
    d = pts[-1] - pts[0]
    length = np.hypot(*d)
    bow = length * (0.13 if length < 40 else 0.05) * (1 + 0.7 * repeat)
    pts += np.array([-d[1], d[0]]) / length * (bow * np.sin(np.pi * t))
    seg = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(pts, axis=0).T))])
    even = np.linspace(0, seg[-1], n)
    return np.stack([np.interp(even, seg, pts[:, 0]), np.interp(even, seg, pts[:, 1])], 1)


def load_flights(path):
    data = json.loads(path.read_text())
    ap = data["airports"]
    for p in ap.values():
        p["xy"] = np.array([unwrap(p["lon"]), merc(p["lat"])])
    flights, seen, total, t = [], {}, 0.0, INTRO
    prev = None
    for i, f in enumerate(data["flights"]):
        a, b = ap[f["from"]], ap[f["to"]]
        key = (f["from"], f["to"])
        pts = route(a, b, seen.get(key, 0))
        seen[key] = seen.get(key, 0) + 1
        km = great_circle_km(a, b)
        span = np.ptp(pts, axis=0)
        fit = max(span[0] * 1.45, span[1] * 1.45 * W / 800, 9)
        gap = GAP if prev and prev != f["from"] else 0     # surface travel: pan, draw no line
        dur = round(4 + 2.5 * min(km / 11000, 1)) * BEAT
        flights.append(dict(a=a, b=b, pts=pts, km=km, before=total, fit=min(fit, MAX_VIEW), gap=gap,
                            t0=t + gap, t1=t + gap + dur, date=f["date"], color=PALETTE[i % len(PALETTE)]))
        t += gap + dur
        total += km
        prev = f["to"]
    for i, f in enumerate(flights):
        before = flights[i - 1]["fit"] if i else f["fit"]
        after = flights[i + 1]["fit"] if i + 1 < len(flights) else f["fit"]
        f["w0"] = min(max(0.55 * math.sqrt(before * f["fit"]), 9), 60)
        f["w1"] = min(max(0.55 * math.sqrt(after * f["fit"]), 9), 60)
    return dict(year=data["year"], flights=flights, km=total, end=t, duration=t + OUTRO,
                cities=len({k for f in data["flights"] for k in (f["from"], f["to"])}))


def short_date(iso):
    """2026-01-04 -> JAN 4; a date without a day, 2026-09 -> SEP."""
    _, month, *day = iso.split("-")
    name = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split()[int(month) - 1]
    return f"{name} {int(day[0])}" if day else name


def ease(u):
    u = min(max(u, 0), 1)
    return u * u * u * (u * (6 * u - 15) + 10)


def mix(a, b, u):
    return a + (b - a) * u


def progress(f, t):
    """Plane position along the route, 0..1, with a short pause at both ends."""
    u = min(max((t - f["t0"] - 0.2) / (f["t1"] - f["t0"] - 0.35), 0), 1)
    return mix(u, ease(u), 0.75)


def at(pts, u):
    x = u * (len(pts) - 1)
    i = min(int(x), len(pts) - 2)
    return mix(pts[i], pts[i + 1], x - i)


WORLD = (np.array([197.0, 24.0]), 205.0)


def blend_cam(a, b, u):
    view = math.exp(mix(math.log(a[1]), math.log(b[1]), u))
    if abs(math.log(b[1] / a[1])) > 0.5:       # zoom around a fixed point, instead of a sideways sweep
        u = (view - a[1]) / (b[1] - a[1])
    return mix(np.asarray(a[0]), np.asarray(b[0]), u), view


def camera(t):
    fl = REC["flights"]
    if t < fl[0]["t0"]:
        c = blend_cam(WORLD, (fl[0]["a"]["xy"], fl[0]["w0"]), ease(t / INTRO))
    elif t >= REC["end"]:
        c = blend_cam((fl[-1]["b"]["xy"], fl[-1]["w1"]), WORLD, ease((t - REC["end"]) / 2))
    else:
        i = next(i for i, f in enumerate(fl) if t < f["t1"])
        f = fl[i]
        if t < f["t0"]:
            p = fl[i - 1]
            c = blend_cam((p["b"]["xy"], p["w1"]), (f["a"]["xy"], f["w0"]),
                          ease((t - f["t0"] + f["gap"]) / f["gap"]))
        else:
            u = progress(f, t)
            bump = math.sin(math.pi * u) ** 2
            mid = (f["pts"].min(0) + f["pts"].max(0)) / 2
            centre = mix(at(f["pts"], u), mid, 0.6 * bump)
            ends = mix(math.log(f["w0"]), math.log(f["w1"]), ease(u))
            c = centre, math.exp(mix(ends, math.log(f["fit"]), bump))
    return float(c[0][0]), float(c[0][1]), c[1]


# ---------- drawing ----------

def paint(color, alpha=1.0, stroke=None, blur=0):
    p = skia.Paint(AntiAlias=True, Color=color)
    p.setAlphaf(p.getAlphaf() * alpha)
    if stroke:
        p.setStyle(skia.Paint.kStroke_Style)
        p.setStrokeWidth(stroke)
        p.setStrokeCap(skia.Paint.kRound_Cap)
        p.setStrokeJoin(skia.Paint.kRound_Join)
    if blur:
        p.setMaskFilter(skia.MaskFilter.MakeBlur(skia.kNormal_BlurStyle, blur))
    return p


def text(c, s, y, font, color, alpha=1.0, x=W / 2, spacing=0, shadow=True, max_w=W - 110):
    """Centred text with a dark halo; shrinks to fit max_w."""
    face, size = font
    font = skia.Font(face, size)
    font.setSubpixel(True)
    width = font.measureText(s) + spacing * (len(s) - 1)
    if width > max_w:
        font.setSize(size * max_w / width)
        width = max_w
    runs, cx = [], x - width / 2
    if spacing:
        for ch in s:
            runs.append((ch, cx))
            cx += font.measureText(ch) + spacing
    else:
        runs = [(s, cx)]
    for ch, px in runs:
        if shadow:
            c.drawString(ch, px, y, font, paint(0xFF00060F, 0.75 * alpha, stroke=5, blur=2.5))
        c.drawString(ch, px, y, font, paint(color, alpha))


def draw_plane(c, x, y, angle, scale):
    """Top view of an airliner, nose along +x."""
    body = skia.Path()
    body.moveTo(66, 0)
    body.cubicTo(60, -8, 48, -9, 36, -9)
    body.lineTo(-44, -7)
    body.quadTo(-62, -3, -64, 0)
    body.quadTo(-62, 3, -44, 7)
    body.lineTo(36, 9)
    body.cubicTo(48, 9, 60, 8, 66, 0)
    body.close()

    def quad(*pts):
        return poly(pts, True)
    wings, tips, engines = [], [], []
    for s in (-1, 1):
        wings += [quad((22, 6 * s), (-22, 62 * s), (-36, 62 * s), (-14, 6 * s)),
                  quad((-44, 4 * s), (-62, 25 * s), (-71, 25 * s), (-60, 3 * s))]
        tips += [quad((-15.5, 54 * s), (-22, 62 * s), (-36, 62 * s), (-32.5, 54 * s)),
                 quad((-57.5, 20 * s), (-62, 25 * s), (-71, 25 * s), (-68.5, 20 * s))]
        engines.append(skia.RRect.MakeRectXY(skia.Rect.MakeXYWH(-4, 27 * s - 4.5, 22, 9), 4.5, 4.5))
    c.save()
    c.translate(x + 9 * scale, y + 15 * scale)
    c.rotate(angle)
    c.scale(scale, scale)
    for p in [body] + wings:
        c.drawPath(p, paint(0xFF000814, 0.38, blur=5))
    c.restore()
    c.save()
    c.translate(x, y)
    c.rotate(angle)
    c.scale(scale, scale)
    for e in engines:
        c.drawRRect(e, paint(0xFFE8552D))
    for p in wings:
        c.drawPath(p, paint(0xFFF1F4F8))
        c.drawPath(p, paint(0xFF7D8CA0, 0.7, stroke=1.2))
    for p in tips:
        c.drawPath(p, paint(0xFFE8552D))
    c.drawPath(body, paint(0xFFFFFFFF))
    c.drawPath(body, paint(0xFF7D8CA0, 0.8, stroke=1.2))
    c.drawPath(quad((-40, -1.6), (-66, -1.6), (-66, 1.6), (-40, 1.6)), paint(0xFFE8552D))
    c.drawPath(quad((50, -5.5), (56, -4), (56, 4), (50, 5.5)), paint(0xFF22344C))
    c.restore()


def trail(c, pts, u, color, width):
    if u <= 0:
        return
    n = int(u * (len(pts) - 1))
    path = poly(np.vstack([pts[:n + 1], at(pts, u)]))
    c.drawPath(path, paint(0xFF07101E, 0.8, stroke=width + 3))
    c.drawPath(path, paint(color, stroke=width))


def gradient(c, y0, y1, a0, a1):
    shader = skia.GradientShader.MakeLinear(
        [skia.Point(0, y0), skia.Point(0, y1)],
        [skia.ColorSetA(BG, int(255 * a0)), skia.ColorSetA(BG, int(255 * a1))])
    c.drawRect(skia.Rect.MakeLTRB(0, y0, W, y1), skia.Paint(Shader=shader))


def frame(t):
    cam = camera(t)
    s = W / cam[2]

    def screen(p):
        p = np.asarray(p)
        return np.stack([(p[..., 0] - cam[0]) * s + W / 2, FOCUS_Y - (p[..., 1] - cam[1]) * s], -1)

    buf = np.zeros((H, W, 4), np.uint8)
    buf[:] = (0x1C, 0x0B, 0x02, 255)
    buf[:MAP_H, :, :3] = base_map(cam)
    surface = skia.Surface(buf, colorType=skia.kBGRA_8888_ColorType)
    c = surface.getCanvas()
    fl = REC["flights"]
    cur = next((i for i, f in enumerate(fl) if t < f["t1"]), len(fl))
    f = fl[cur] if cur < len(fl) and t >= fl[cur]["t0"] else None
    u = progress(f, t) if f else 0

    # Borders and country names
    c.save()
    c.clipRect(skia.Rect.MakeWH(W, MAP_H))
    lo = np.array([cam[0] - W / 2 / s, cam[1] - (MAP_H - FOCUS_Y) / s])
    hi = np.array([cam[0] + W / 2 / s, cam[1] + FOCUS_Y / s])
    c.save()
    c.translate(W / 2, FOCUS_Y)
    c.scale(s, -s)
    c.translate(-cam[0], -cam[1])
    line = paint(0xFFA9DCEC, 0.62, stroke=2.2 / s)
    for bmin, bmax, path in BORDERS:
        if (bmax >= lo).all() and (bmin <= hi).all():
            c.drawPath(path, line)
    c.restore()
    for name, x, y, size in LABELS:
        px, py = screen((x, y))
        a = min(max((size * s - 130) / 60, 0), 1)
        if a and -200 < px < W + 200 and 400 < py < MAP_H - 170:
            text(c, name, float(py), MONO_S, 0xFFE4EEF2, 0.75 * a, x=float(px), spacing=1)

    # Routes
    for g in fl[:cur]:
        trail(c, screen(g["pts"]), 1, g["color"], 4.5)
    if f:
        pts = screen(f["pts"])
        fade = min((t - f["t0"]) / 0.3, 1)
        n = max(int(np.hypot(*np.diff(f["pts"], axis=0).T).sum() * W / f["fit"] / 42), 6)
        for k in range(1, n):
            if k / n > u + 0.02:
                x, y = at(pts, k / n)
                c.drawCircle(x, y, 5.2, paint(0xFFFFFFFF, fade))
        trail(c, pts, u, f["color"], 5.5)
    visited = [g["a"] for g in fl[:cur + (f is not None)]] + [g["b"] for g in fl[:cur]]
    for p in {id(p): p for p in visited}.values():
        x, y = screen(p["xy"])
        c.drawCircle(x, y, 8.5, paint(0xFF07101E))
        c.drawCircle(x, y, 6.5, paint(0xFFFFFFFF))
    if f:
        x, y = screen(f["a"]["xy"])
        c.drawCircle(x, y, 16, paint(0xFF07101E))
        c.drawCircle(x, y, 13, paint(0xFFFFFFFF))
        c.drawCircle(x, y, 10, paint(YELLOW))
        a, b = at(pts, max(u - 0.012, 0)), at(pts, min(u + 0.012, 1))
        x, y = at(pts, u)
        edge = min((t - f["t0"]) / 0.25, 1, (f["t1"] - t) / 0.15)
        size = (0.95 + 0.2 * math.sin(math.pi * u)) * ease(edge)
        if size > 0.02:
            draw_plane(c, x, y, math.degrees(math.atan2(b[1] - a[1], b[0] - a[0])), size)

    # Captions
    gradient(c, 0, 470, 0.92, 0)
    gradient(c, MAP_H - 330, MAP_H, 0, 1)
    c.restore()
    km = REC["km"] if cur == len(fl) else fl[cur]["before"] + fl[cur]["km"] * u
    rounds = f"{km / EARTH_KM:.2f}× around the Earth"
    if f:
        a = min((t - f["t0"]) / 0.2, 1, (f["t1"] - t) / 0.12)
        text(c, f"{short_date(f['date'])}   /   FLIGHT {cur + 1} OF {len(fl)}", 160, MONO, YELLOW, spacing=1)
        text(c, f"{f['a']['city']}  →  {f['b']['city']}", 262, BIG, 0xFFFFFFFF, a)
        text(c, f"{f['km']:,.0f} km", 340, MONO_M, 0xFFE4EEF2, a)
    if t < INTRO:
        a = min(t / 0.25, 1, (INTRO - t) / 0.25)
        text(c, "A YEAR IN FLIGHTS", 160, MONO, YELLOW, a, spacing=1)
        text(c, str(REC["year"]), 290, HUGE, 0xFFFFFFFF, a)
    elif cur < len(fl):
        a = min((t - INTRO) / 0.3, 1)
        text(c, f"{km:,.0f} km flown", 1200, MID, 0xFFFFFFFF, a)
        text(c, rounds, 1258, MONO, YELLOW, a)
    else:
        a = min((t - REC["end"]) / 0.5, 1)
        text(c, f"{REC['year']}   /   A YEAR IN FLIGHTS", 160, MONO, YELLOW, a, spacing=1)
        text(c, rounds, 262, BIG, 0xFFFFFFFF, a)
        text(c, f"{len(fl)} flights, {REC['cities']} cities", 340, MONO_M, 0xFFE4EEF2, a)
        text(c, f"{km:,.0f} km flown", 1200, MID, 0xFFFFFFFF)
        text(c, rounds, 1258, MONO, YELLOW, 1 - a)

    # Overview map
    c.save()
    c.clipRect(skia.Rect.MakeXYWH(MINI_X, MINI_Y, 1000, mini_xy(0, -57)[1] - MINI_Y))
    c.drawPath(LAND, paint(0xFF3A5876))
    c.restore()
    for i, g in enumerate(fl[:cur + (f is not None)]):
        trail(c, MINI[i], u if i == cur else 1, g["color"], 3.2)
    for p in {id(p): p for p in visited}.values():
        c.drawCircle(*mini_xy(p["xy"][0], p["lat"]), 4.5, paint(0xFFFFFFFF))
    if f or cur < len(fl):
        x, y = at(MINI[cur], u)
        c.drawCircle(x, y, 11, paint(0xFF07101E))
        c.drawCircle(x, y, 8.5, paint(YELLOW))
    del c, surface

    fade = min(t / 0.2, 1, (REC["duration"] - t) / 0.4)
    if fade < 1:
        buf[..., :3] = (buf[..., :3] * max(fade, 0)).astype(np.uint8)
    return buf


# ---------- output ----------

def setup(path):
    global REC, TEX, BORDERS, LAND, LABELS, MINI, BIG, HUGE, MID, MONO, MONO_M, MONO_S
    cv2.setNumThreads(1)
    REC = load_flights(path)
    TEX = [np.load(CACHE / f"tex{i}.npy", mmap_mode="r") for i in range(LEVELS)]
    BORDERS, LAND, LABELS = load_vectors()
    MINI = [np.stack(mini_xy(f["pts"][:, 0], unmerc(f["pts"][:, 1])), 1) for f in REC["flights"]]
    fonts = ROOT / "assets/fonts"
    sans = skia.Typeface.MakeFromFile(str(fonts / "DMSans-SemiBold.ttf"))
    mono = skia.Typeface.MakeFromFile(str(fonts / "SpaceMono-Regular.ttf"))
    BIG, HUGE, MID = (sans, 70), (sans, 140), (sans, 60)
    MONO, MONO_M, MONO_S = (mono, 34), (mono, 38), (mono, 24)


def segment(job):
    """Render a run of frames straight into its own video file."""
    path, k, a, b, out, crf = job
    setup(path)
    enc = subprocess.Popen(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "bgra", "-s", f"{W}x{H}",
         "-r", str(FPS), "-i", "-", "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-c:v", "libx264",
         "-threads", "1", "-preset", "medium", "-crf", str(crf), "-pix_fmt", "yuv420p", "-colorspace", "bt709",
         "-color_primaries", "bt709", "-color_trc", "bt709", str(out)], stdin=subprocess.PIPE)
    for i in range(a, b):
        enc.stdin.write(frame(i / FPS).tobytes())
    enc.stdin.close()
    if enc.wait():
        raise RuntimeError(f"ffmpeg failed on segment {k}")
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--flights", type=Path, default=ROOT / "flights.json")
    ap.add_argument("--out", type=Path)
    ap.add_argument("--still", type=float, metavar="SECONDS", help="write one frame as an image")
    ap.add_argument("--crf", type=int, default=19)
    ap.add_argument("--silent", action="store_true", help="leave out the music")
    args = ap.parse_args()
    build_texture()
    out = args.out or ROOT / ("out/frame.png" if args.still is not None else "out/flights.mp4")
    out.parent.mkdir(parents=True, exist_ok=True)
    if args.still is not None:
        setup(args.flights)
        cv2.imwrite(str(out), frame(args.still)[..., :3])
        return
    rec = load_flights(args.flights)
    total = round(rec["duration"] * FPS)
    print(f"{len(rec['flights'])} flights, {rec['km']:,.0f} km, {rec['duration']:.1f} s")
    jobs = os.cpu_count() or 1
    chunk = 90
    work = [(args.flights, k, a, min(a + chunk, total), CACHE / f"seg{k:03}.mp4", args.crf)
            for k, a in enumerate(range(0, total, chunk))]
    with mp.get_context("spawn").Pool(jobs) as pool:
        parts = pool.map(segment, work, chunksize=1)
    listing = CACHE / "segments.txt"
    listing.write_text("".join(f"file '{p}'\n" for p in parts))
    track = CACHE / "music.wav"
    sound = []
    if not args.silent:
        music.write(track, rec, BEAT)
        sound = ["-i", str(track), "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-c:a", "aac", "-b:a", "192k"]
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(listing), *sound,
                    "-c:v", "copy", "-movflags", "+faststart", str(out)], check=True)
    for p in parts + [listing]:
        Path(p).unlink()
    print(out)


if __name__ == "__main__":
    main()
