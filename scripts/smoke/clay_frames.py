"""Stop-motion style frames for Stopframe's store screenshots: a clay snail crossing a wooden
table towards a flower that opens. Drawn with cairo, then given a photo look (soft background,
warm light, grain). Usage: python3 clay_frames.py OUTDIR [frames]"""
import math, os, random, sys
import cairocffi as cairo
import numpy as np
from PIL import Image, ImageFilter

W, H = 1080, 1920
OUT = sys.argv[1]
N = int(sys.argv[2]) if len(sys.argv) > 2 else 12
SCENE = sys.argv[3] if len(sys.argv) > 3 else "snail"
os.makedirs(OUT, exist_ok=True)
TABLE_Y = 1080  # where the tabletop starts


def rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def background():
    s = cairo.ImageSurface(cairo.FORMAT_RGB24, W, H)
    c = cairo.Context(s)
    g = cairo.LinearGradient(0, 0, 0, TABLE_Y)
    g.add_color_stop_rgb(0, *rgb("#3d5a6b"))
    g.add_color_stop_rgb(1, *rgb("#a7b9ae"))
    c.set_source(g); c.rectangle(0, 0, W, TABLE_Y); c.fill()
    # a soft window light on the wall
    r = cairo.RadialGradient(780, 380, 40, 780, 380, 700)
    r.add_color_stop_rgba(0, 1, 0.93, 0.8, 0.55); r.add_color_stop_rgba(1, 1, 0.93, 0.8, 0)
    c.set_source(r); c.rectangle(0, 0, W, TABLE_Y); c.fill()
    # a plant pot and books out of focus
    c.set_source_rgb(*rgb("#c8643b")); c.rectangle(110, 760, 170, 200); c.fill()
    for i, col in enumerate(["#2f6b4f", "#3f8a5f", "#285c44"]):
        c.set_source_rgb(*rgb(col))
        c.save(); c.translate(195, 760); c.rotate(-0.6 + i * 0.6)
        c.scale(1, 2.4); c.arc(0, -60, 55, 0, 2 * math.pi); c.restore(); c.fill()
    for i, (col, h) in enumerate([("#e8c547", 300), ("#d0543a", 260), ("#4a6fa5", 330), ("#f2efe6", 280)]):
        c.set_source_rgb(*rgb(col)); c.rectangle(700 + i * 62, TABLE_Y - h, 56, h); c.fill()
    # tabletop: planks in perspective
    for y in range(TABLE_Y, H):
        t = (y - TABLE_Y) / (H - TABLE_Y)
        col = np.array(rgb("#b77b47")) * (0.78 + 0.32 * t)
        c.set_source_rgb(*col); c.rectangle(0, y, W, 1); c.fill()
    rnd = random.Random(4)
    for k in range(8):
        y0 = TABLE_Y + (H - TABLE_Y) * (k / 8) ** 1.6
        c.set_source_rgba(0.35, 0.2, 0.1, 0.35); c.set_line_width(2 + k * 0.6)
        c.move_to(0, y0); c.line_to(W, y0); c.stroke()
        for _ in range(14):
            yy = y0 + rnd.uniform(4, 30 + k * 12)
            c.set_source_rgba(0.4, 0.24, 0.12, rnd.uniform(0.08, 0.2)); c.set_line_width(rnd.uniform(1, 3))
            c.move_to(0, yy)
            c.curve_to(W * 0.3, yy + rnd.uniform(-6, 6), W * 0.7, yy + rnd.uniform(-6, 6), W, yy + rnd.uniform(-4, 4))
            c.stroke()
    # light falling on the table
    r = cairo.RadialGradient(700, 1350, 50, 700, 1350, 900)
    r.add_color_stop_rgba(0, 1, 0.92, 0.75, 0.35); r.add_color_stop_rgba(1, 1, 0.92, 0.75, 0)
    c.set_source(r); c.rectangle(0, TABLE_Y, W, H - TABLE_Y); c.fill()
    img = Image.frombuffer("RGBA", (W, H), bytes(s.get_data()), "raw", "BGRA", 0, 1).convert("RGB")
    # the wall is out of focus, the table goes soft towards the back
    wall = img.crop((0, 0, W, TABLE_Y + 40)).filter(ImageFilter.GaussianBlur(14))
    img.paste(wall, (0, 0))
    return img


def blob(c, cx, cy, rx, ry, base, light, dark, wobble=0.0, seed=0):
    rnd = random.Random(seed)
    pts = []
    for i in range(24):
        a = i / 24 * 2 * math.pi
        k = 1 + wobble * rnd.uniform(-1, 1)
        pts.append((cx + math.cos(a) * rx * k, cy + math.sin(a) * ry * k))
    c.move_to(*pts[0])
    for i in range(len(pts)):
        p0, p1 = pts[i], pts[(i + 1) % len(pts)]
        c.curve_to(p0[0] + (p1[0] - p0[0]) * 0.33, p0[1] + (p1[1] - p0[1]) * 0.33,
                   p0[0] + (p1[0] - p0[0]) * 0.66, p0[1] + (p1[1] - p0[1]) * 0.66, *p1)
    c.close_path()
    g = cairo.RadialGradient(cx - rx * 0.35, cy - ry * 0.45, 4, cx, cy, max(rx, ry) * 1.15)
    g.add_color_stop_rgb(0, *rgb(light)); g.add_color_stop_rgb(0.55, *rgb(base)); g.add_color_stop_rgb(1, *rgb(dark))
    c.set_source(g); c.fill()


def snail(c, x, y, t, seed):
    # shadow
    sh = cairo.RadialGradient(x + 20, y + 40, 10, x + 20, y + 40, 230)
    sh.add_color_stop_rgba(0, 0, 0, 0, 0.45); sh.add_color_stop_rgba(1, 0, 0, 0, 0)
    c.save(); c.translate(0, 0); c.scale(1, 0.28); c.set_source(sh)
    c.arc(x + 20, (y + 40) / 0.28, 230, 0, 2 * math.pi); c.fill(); c.restore()
    stretch = 1 + 0.12 * math.sin(t * math.pi * 2)
    # body
    blob(c, x + 40, y, 210 * stretch, 62, "#8fc35a", "#c7ea8e", "#4f8a2b", 0.03, seed)
    # neck and head
    hx = x + 190 * stretch
    blob(c, hx, y - 70, 58, 92, "#8fc35a", "#c7ea8e", "#4f8a2b", 0.04, seed + 1)
    # eye stalks
    for dx, ang in ((-18, -0.25), (22, 0.2)):
        bx, by = hx + dx, y - 150
        tx, ty = bx + math.sin(ang + 0.1 * math.sin(t * 6)) * 60, by - 90
        c.set_source_rgb(*rgb("#7db34a")); c.set_line_width(16); c.set_line_cap(cairo.LINE_CAP_ROUND)
        c.move_to(bx, by); c.line_to(tx, ty); c.stroke()
        blob(c, tx, ty, 24, 24, "#ffffff", "#ffffff", "#d9d9d9", 0.02, seed + 2)
        c.set_source_rgb(0.1, 0.08, 0.08); c.arc(tx + 6, ty + 2, 10, 0, 2 * math.pi); c.fill()
        c.set_source_rgb(1, 1, 1); c.arc(tx + 9, ty - 2, 3.5, 0, 2 * math.pi); c.fill()
    # smile
    c.set_source_rgb(*rgb("#2d4f17")); c.set_line_width(7)
    c.arc(hx + 6, y - 60, 24, 0.25, math.pi - 0.6); c.stroke()
    # shell: rolled clay spiral
    sx, sy = x - 10, y - 150
    blob(c, sx, sy, 150, 140, "#e2733e", "#ffb489", "#a8421c", 0.025, seed + 3)
    c.set_line_cap(cairo.LINE_CAP_ROUND)
    for k in range(3):
        c.set_source_rgba(0.55, 0.2, 0.07, 0.85 - k * 0.15); c.set_line_width(20 - k * 4)
        r0 = 118 - k * 34
        c.arc(sx + 10 + k * 8, sy + 6 - k * 4, r0, math.pi * (0.1 + 0.2 * k), math.pi * (1.9 - 0.1 * k)); c.stroke()
    c.set_source_rgba(1, 0.85, 0.7, 0.5); c.arc(sx - 55, sy - 70, 22, 0, 2 * math.pi); c.fill()


def flower(c, x, y, openness, seed):
    c.set_source_rgb(*rgb("#3f8a3a")); c.set_line_width(22); c.set_line_cap(cairo.LINE_CAP_ROUND)
    c.move_to(x, y + 40); c.curve_to(x - 20, y - 80, x + 25, y - 170, x, y - 260); c.stroke()
    blob(c, x - 60, y - 110, 62, 26, "#4fa046", "#8fd27e", "#2f6e2a", 0.05, seed)
    blob(c, x + 64, y - 160, 58, 24, "#4fa046", "#8fd27e", "#2f6e2a", 0.05, seed + 1)
    fx, fy = x, y - 290
    n = 6
    for i in range(n):
        a = i / n * 2 * math.pi - math.pi / 2
        d = 18 + 62 * openness
        px, py = fx + math.cos(a) * d, fy + math.sin(a) * d * 0.9
        blob(c, px, py, 30 + 26 * openness, 44 + 10 * openness, "#f4a7c3", "#ffd6e5", "#d0628c", 0.06, seed + 2 + i)
    blob(c, fx, fy, 30 + 6 * openness, 30 + 6 * openness, "#f5c542", "#ffe58a", "#c8931c", 0.05, seed + 9)
    # base of clay
    blob(c, x, y + 50, 90, 30, "#7a5b3c", "#a8845e", "#4d3622", 0.04, seed + 11)


bg = background()
rnd = random.Random(7)
for i in range(N):
    t = i / max(1, N - 1)
    s = cairo.ImageSurface(cairo.FORMAT_ARGB32, W, H)
    c = cairo.Context(s)
    if SCENE == "bloom":
        c.save(); c.translate(540, 1700); c.scale(1.7, 1.7); c.translate(-540, -1600)
        flower(c, 540 + rnd.uniform(-2, 2), 1600, t ** 0.9, 60 + (i % 2))
        c.restore()
    else:
        flower(c, 860, 1560, max(0.0, (t - 0.45) / 0.55) ** 0.8, 50)
        snail(c, 120 + 360 * t + rnd.uniform(-4, 4), 1640 + rnd.uniform(-3, 3), t, 10 + (i % 3))
    fg = Image.frombuffer("RGBA", (W, H), bytes(s.get_data()), "raw", "BGRA", 0, 1)
    img = bg.copy(); img.paste(fg, (0, 0), fg)
    a = np.asarray(img).astype(np.float32)
    # stop-motion flicker is what Stopframe prevents; keep exposure steady, add film grain
    a += np.random.default_rng(i).normal(0, 5, a.shape)
    yy, xx = np.mgrid[0:H, 0:W]
    v = 1 - 0.35 * (((xx - W / 2) / (W * 0.75)) ** 2 + ((yy - H * 0.55) / (H * 0.7)) ** 2)
    a *= v[..., None]
    a[..., 0] *= 1.04; a[..., 2] *= 0.94
    Image.fromarray(np.clip(a, 0, 255).astype(np.uint8)).save(f"{OUT}/frame-{i + 1:02d}.jpg", quality=90)
print("wrote", N, "frames to", OUT)
