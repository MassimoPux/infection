"""Makes the Malignant artwork: public/cells.js (cell shapes) and public/icon.svg.
Needs numpy and scipy. Only run it to change the art: python3 tools/make_art.py"""
import json, math, os
import numpy as np
from scipy.spatial import Voronoi
OUT = os.path.join(os.path.dirname(__file__), '..', 'public')
FAR = [[-4000, -4000], [6000, -4000], [-4000, 6000], [6000, 6000]]

def tissue(seed, w, h, n):
    r = np.random.default_rng(seed)
    pts = r.random((n, 2)) * [w + 80, h + 80] - 40
    for _ in range(3):
        v = Voronoi(np.vstack([pts, FAR]))
        for i in range(n): pts[i] = np.clip(v.vertices[v.regions[v.point_region[i]]].mean(0), -60, [w + 60, h + 60])
    v = Voronoi(np.vstack([pts, FAR]))
    return r, pts, [v.vertices[v.regions[v.point_region[i]]] for i in range(n)]

def shrink(p, k): m = p.mean(0); return m + (p - m) * k
def fmt(p, d=0): return ' '.join(f'{x:.{d}f},{y:.{d}f}' for x, y in p)

def slide(seed, w, h, n, dist):
    """Each cell: x, y, order it turns bad (0 first), nucleus size, tilt, healthy outline, bad outline."""
    r, pts, polys = tissue(seed, w, h, n)
    keep = [i for i in range(n) if -25 < pts[i][0] < w + 25 and -25 < pts[i][1] < h + 25]
    order = {i: k for k, i in enumerate(sorted(keep, key=lambda i: dist(*pts[i])))}
    cells = []
    for i in keep:
        m = polys[i].mean(0)
        bad = m + (polys[i] - m) * (.88 + r.random((len(polys[i]), 1)) * .26)
        cells.append([round(m[0]), round(m[1]), order[i], int(r.integers(4, 8)), int(r.integers(180)), fmt(shrink(polys[i], .82)), fmt(bad)])
    return {'w': w, 'h': h, 'cells': cells}

def lump(cx, cy):
    def d(x, y):
        a = math.atan2(y - cy, x - cx)
        return math.hypot((x - cx) / 1.35, y - cy) / (1 + .26 * math.sin(3 * a + 1) + .14 * math.sin(7 * a))
    return d
def rim(w, h):
    return lambda x, y: -math.hypot((x - w / 2) / (w / 2), (y - h / 2) / (h / 2)) + .1 * math.sin(6 * math.atan2(y - h / 2, x - w / 2))

def icon():
    r = np.random.default_rng(7)
    p = [[256, 262]]
    for rad, k, off in ((146, 6, .25), (276, 12, .1), (400, 18, 0)):
        for j in range(k):
            a = off + j * 2 * math.pi / k
            p.append([256 + rad * math.cos(a) + r.normal(0, 12), 262 + rad * math.sin(a) + r.normal(0, 12)])
    pts = np.array(p); v = Voronoi(np.vstack([pts, FAR])); bad = {0, 1, 3, 4, 6}
    a = b = ''
    for i in range(len(pts)):
        q = v.vertices[v.regions[v.point_region[i]]]; m = q.mean(0)
        if i in bad:
            c = '#3a0f63' if i == 0 else ['#54157c', '#2a0a4d'][i % 2]
            b += f'<polygon points="{fmt(shrink(q, .97))}" fill="{c}" stroke="{c}" stroke-width="22"/>'
            if i: b += f'<ellipse cx="{m[0]:.0f}" cy="{m[1]:.0f}" rx="31" ry="23" transform="rotate({r.integers(180)} {m[0]:.0f} {m[1]:.0f})" fill="#ff3f86"/>'
        else:
            c = ['#ffc2d8', '#ffd0e1', '#fbb3cf'][i % 3]
            a += f'<polygon points="{fmt(shrink(q, .8))}" fill="{c}" stroke="{c}" stroke-width="20"/><circle cx="{m[0]:.0f}" cy="{m[1]:.0f}" r="17" fill="#b05fb8"/>'
    eyes = ''.join(f'<ellipse cx="{x}" cy="258" rx="34" ry="43" fill="#fff"/><circle cx="{x + 7}" cy="270" r="17" fill="#1b0633"/>' for x in (215, 297))
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#fff0f6"/><g stroke-linejoin="round">{a}{b}</g>{eyes}</svg>\n'

art = {'band': slide(8, 520, 300, 215, lump(330, 160)), 'rim': slide(17, 520, 400, 270, rim(520, 400))}
with open(os.path.join(OUT, 'cells.js'), 'w') as f:
    f.write('// Made by tools/make_art.py. Each cell: x, y, order it turns bad, nucleus size, tilt, healthy outline, bad outline.\nconst SLIDES = ' + json.dumps(art, separators=(',', ':')) + ';\n')
with open(os.path.join(OUT, 'icon.svg'), 'w') as f: f.write(icon())
