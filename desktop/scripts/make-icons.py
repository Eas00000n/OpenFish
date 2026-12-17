# Makes the app and tray icons from web/public/art/icons/icon-512.png. Run: python3 scripts/make-icons.py (needs Pillow, macOS for .icns)
import os, subprocess, shutil, tempfile
from PIL import Image, ImageDraw, ImageFilter

here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src = os.path.join(here, '..', 'web', 'public', 'art', 'icons', 'icon-512.png')
out = os.path.join(here, 'assets')
os.makedirs(out, exist_ok=True)
art = Image.open(src).convert('RGBA')

def rounded(img, size, radius):
    img = img.resize((size, size), Image.LANCZOS)
    mask = Image.new('L', (size * 4, size * 4), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, size * 4 - 1, size * 4 - 1), radius * 4, fill=255)
    img.putalpha(mask.resize((size, size), Image.LANCZOS))
    return img

# macOS: 1024 canvas, 824 rounded square in the middle, soft shadow (Apple's icon grid)
canvas = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
body = rounded(art, 824, 185)
shadow = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
shadow.paste((0, 0, 0, 90), (100, 112, 924, 936), body.split()[3])
canvas.alpha_composite(shadow.filter(ImageFilter.GaussianBlur(14)))
canvas.alpha_composite(body, (100, 100))
canvas.save(os.path.join(out, 'icon.png'))

tmp = tempfile.mkdtemp()
iconset = os.path.join(tmp, 'icon.iconset')
os.makedirs(iconset)
for s in (16, 32, 128, 256, 512):
    canvas.resize((s, s), Image.LANCZOS).save(os.path.join(iconset, f'icon_{s}x{s}.png'))
    canvas.resize((s * 2, s * 2), Image.LANCZOS).save(os.path.join(iconset, f'icon_{s}x{s}@2x.png'))
if shutil.which('iconutil'):
    subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', os.path.join(out, 'icon.icns')], check=True)
shutil.rmtree(tmp)

# Windows: nearly full-bleed rounded square
win = Image.new('RGBA', (256, 256), (0, 0, 0, 0))
win.alpha_composite(rounded(art, 240, 48), (8, 8))
win.save(os.path.join(out, 'icon.ico'), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
win.resize((64, 64), Image.LANCZOS).save(os.path.join(out, 'tray.png'))

# Tray (macOS template image): a black whale silhouette on transparent, drawn big and scaled down
def bez(pts, n=24):
    out = []
    for i in range(0, len(pts) - 2, 2):
        (x0, y0), (cx, cy), (x1, y1) = pts[i], pts[i + 1], pts[i + 2]
        for j in range(n + 1):
            t = j / n
            out.append(((1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * x1, (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * y1))
    return out

def whale(px):
    k = 8
    im = Image.new('L', (64 * k, 64 * k), 0)
    d = ImageDraw.Draw(im)
    P = lambda pts: [(x * k, y * k) for x, y in pts]
    # body: round head on the left, narrowing to the tail on the right, flat-ish belly
    body = bez([(3, 42), (3, 24), (22, 24), (38, 24), (50, 33), (53, 36), (51, 40), (44, 54), (24, 55), (3, 56), (3, 42)])
    d.polygon(P(body), fill=255)
    # tail flukes
    d.polygon(P(bez([(49, 35), (50, 26), (58, 20), (56, 30), (52, 37)])), fill=255)
    d.polygon(P(bez([(50, 36), (55, 28), (63, 30), (57, 36), (51, 39)])), fill=255)
    # eye and smile cut out
    d.ellipse(P([(11, 38), (16, 43)]), fill=0)
    # spout: three drops in a fan above the head
    d.line(P(bez([(18, 22), (18, 14), (14, 9)])), fill=255, width=3 * k, joint='curve')
    d.line(P(bez([(18, 22), (18, 13), (22, 9)])), fill=255, width=3 * k, joint='curve')
    for cx, cy in ((14, 9), (22, 9)):
        d.ellipse(P([(cx - 2.2, cy - 2.2), (cx + 2.2, cy + 2.2)]), fill=255)
    a = im.resize((px, px), Image.LANCZOS)
    img = Image.new('RGBA', (px, px), (0, 0, 0, 0))
    img.putalpha(a)
    return img
whale(16).save(os.path.join(out, 'trayTemplate.png'))
whale(32).save(os.path.join(out, 'trayTemplate@2x.png'))
if os.environ.get('PREVIEW'):
    whale(256).save(os.environ['PREVIEW'])
print('ok', out)
