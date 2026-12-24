# Stopframe's icon: three film frames, each a step further along, on deep purple.
import cairosvg

BG = "#18122a"

def art(scale=1.0, mono=False):
    s = scale
    X = lambda v: 512 + (v - 512) * s
    W = lambda v: v * s
    lime = "#ffffff" if mono else "#c6ff3d"
    parts = []
    for i, op in enumerate([0.35, 0.65, 1.0]):
        x = 172 + i * 236
        parts.append(f'<rect x="{X(x)}" y="{X(322)}" width="{W(208)}" height="{W(380)}" rx="{W(40)}" fill="{lime}" opacity="{op}"/>')
        ball = "#ffffff" if mono else "#18122a"
        if not mono:
            parts.append(f'<circle cx="{X(x + 104)}" cy="{X(630 - i * 110)}" r="{W(44)}" fill="{ball}" opacity="{0.55 + 0.45 * (i == 2)}"/>')
    return "".join(parts)

def svg(body, bg=None):
    b = f'<rect width="1024" height="1024" fill="{bg}"/>' if bg else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">{b}{body}</svg>'

files = {
    "icon.svg": svg(art(1.0), BG),
    "icon-fg.svg": svg(art(0.72)),
    "icon-bg.svg": svg("", BG),
    "icon-mono.svg": svg(art(0.72, mono=True)),
}
for name, content in files.items():
    open(name, "w").write(content)
    cairosvg.svg2png(bytestring=content.encode(), write_to=name.replace(".svg", ".png"), output_width=1024, output_height=1024)
cairosvg.svg2png(bytestring=files["icon.svg"].encode(), write_to="play-icon-512.png", output_width=512, output_height=512)
print("ok")
