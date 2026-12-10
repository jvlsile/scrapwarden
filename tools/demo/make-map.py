# Genera la isla de la demo (tools/demo/map.jpg + map.json) con coordenadas de Rust.
# Solo hace falta volver a ejecutarlo si se quiere otro mapa: python3 tools/demo/make-map.py
import json, math, os
import numpy as np
from PIL import Image, ImageDraw, ImageFilter
HERE = os.path.dirname(os.path.abspath(__file__))
WS, MARGIN, SCALE = 3500, 500, 0.3
W = int((WS + 2 * MARGIN) * SCALE)
rng = np.random.default_rng(1832)
def noise(n, octaves=5):
    out = np.zeros((n, n))
    for o in range(octaves):
        f = 2 ** (o + 2)
        g = rng.random((f + 1, f + 1))
        x = np.linspace(0, f, n, endpoint=False)
        xi = x.astype(int); xf = x - xi; xf = xf * xf * (3 - 2 * xf)
        a = g[xi][:, xi]; b = g[xi + 1][:, xi]; c = g[xi][:, xi + 1]; d = g[xi + 1][:, xi + 1]
        top = a * (1 - xf[:, None]) + b * xf[:, None]; bot = c * (1 - xf[:, None]) + d * xf[:, None]
        out += (top * (1 - xf[None, :]) + bot * xf[None, :]) / (2 ** o)
    return out / out.max()
yy, xx = np.mgrid[0:W, 0:W] / W
r = np.hypot(xx - 0.5, (yy - 0.5) * 1.08)
h = (noise(W) - 0.5) * 0.45 + (0.31 - r) * 1.6
m2 = noise(W, 4)
by = yy + (m2 - 0.5) * 0.18          # límites de bioma irregulares
img = np.zeros((W, W, 3))
def put(mask, col): img[mask] = np.array(col) / 255
put(h < 99, (44, 78, 99))
put(h >= -0.10, (60, 98, 117))
put(h >= -0.03, (79, 123, 138))
land = h >= 0.0
put(land, (196, 182, 141))
put(h >= 0.035, (128, 136, 80))
put((h >= 0.07) & (m2 > 0.52), (78, 104, 58))
put((h >= 0.03) & (by < 0.34), (178, 176, 152))
put((h >= 0.06) & (by < 0.28), (232, 236, 238))
put((h >= 0.03) & (by > 0.68) & (m2 < 0.55), (206, 175, 112))
put((h >= 0.40) & (m2 > 0.35), (128, 124, 118))
im = Image.fromarray((img * 255).astype('uint8')).filter(ImageFilter.SMOOTH)
d = ImageDraw.Draw(im)
def w2p(x, z): return ((x + WS / 2 + MARGIN) * SCALE, (WS / 2 - z + MARGIN) * SCALE)
def is_land(x, z):
    px, py = w2p(x, z); return 0 <= int(px) < W and 0 <= int(py) < W and h[int(py), int(px)] >= 0.02
road = [(-1250, -300), (-700, -650), (-150, -520), (400, -760), (950, -350), (1180, 250), (760, 780), (120, 930), (-520, 760), (-1050, 380), (-1250, -300)]
d.line([w2p(*p) for p in road], fill=(156, 141, 112), width=5)
d.line([w2p(-700, -650), w2p(-300, 40), w2p(120, 930)], fill=(156, 141, 112), width=4)
d.line([w2p(-1100, 120), w2p(-200, 220), w2p(700, 120), w2p(1180, 250)], fill=(92, 88, 86), width=3)
mons = [('Launch Site', 'launch_site', -520, 520), ('Airfield', 'airfield', 640, -480), ('Military Tunnel', 'military_tunnel', -40, 40),
        ('Outpost', 'compound', 900, 520), ('Bandit Camp', 'bandit_town', -980, -120), ('Power Plant', 'powerplant', 320, 700),
        ('Train Yard', 'trainyard', -700, -660), ('Water Treatment Plant', 'water_treatment_plant', 180, -720),
        ('Gas Station', 'gas_station', 520, 160), ('Supermarket', 'supermarket', -360, -260), ('Lighthouse', 'lighthouse', 1280, -60),
        ('Satellite Dish', 'radtown_small', -880, 600), ('Oil Rig', 'oilrig_2', 1580, 980), ('Large Oil Rig', 'oilrig_1', -1600, -1150),
        ('Harbor', 'harbor_1', -40, -1010), ('Excavator', 'excavator', 880, -260)]
monuments = []
for name, prefab, x, z in mons:
    px, py = w2p(x, z)
    s = 13 if 'Oil' not in name else 9
    d.rectangle([px - s, py - s, px + s, py + s], fill=(116, 112, 104), outline=(70, 68, 64), width=2)
    monuments.append({'name': name, 'prefab': f'assets/bundled/prefabs/autospawn/monument/{prefab}.prefab', 'x': x, 'z': z})
im.save(os.path.join(HERE, 'map.jpg'), quality=86)
json.dump({'width': W, 'height': W, 'worldSize': WS, 'seed': 1832, 'scale': SCALE, 'oceanMargin': MARGIN * SCALE and MARGIN * SCALE, 'monuments': monuments}, open(os.path.join(HERE, 'map.json'), 'w'), indent=1)
print('map', W, 'px', len(monuments), 'monuments')
