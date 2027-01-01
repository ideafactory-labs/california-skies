#!/usr/bin/env python3
"""Bake real elevation into one compact file the game loads; nothing is streamed at play time.

Source: AWS Terrain Tiles ("terrarium" PNGs; metres = R*256 + G + B/256 - 32768), no key.
Output, per region: site/terrain/<region>.bin and .json. The .bin is gzip of two planes,
low bytes then high bytes, of uint16 samples in quarter metres, each row delta-coded
(mod 65536), followed by one byte per sample of distance to the sea in cells (0 = water,
255 = far). Water samples are height 0.

Needs numpy and Pillow (only to bake, never to play or test):
  python3 tools/bake_terrain.py bayarea
"""
import concurrent.futures as cf
import gzip
import io
import json
import math
import pathlib
import sys
import urllib.request

import numpy as np
from PIL import Image

ZOOM = 11
REGIONS = {"bayarea": {"name": "San Francisco Bay Area and Marin",
                       "west": -123.05, "east": -121.66, "north": 38.24, "south": 37.26}}
URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
SEA = 0.6  # metres: at or below this, connected to the sea or the Bay, is water
OUT = pathlib.Path(__file__).resolve().parent.parent / "site" / "terrain"


def tile_xy(lon, lat):
    n = 2 ** ZOOM
    r = math.radians(lat)
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(r)) / math.pi) / 2 * n


def fetch(xy):
    x, y = xy
    with urllib.request.urlopen(URL.format(z=ZOOM, x=x, y=y), timeout=30) as r:
        a = np.asarray(Image.open(io.BytesIO(r.read())).convert("RGB"), dtype=np.float64)
    return xy, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def flood(low, seeds):
    """Cells of `low` connected to `seeds`: ponds and dry land below sea level stay land."""
    water = low & seeds
    while True:
        g = water.copy()
        g[1:] |= water[:-1]; g[:-1] |= water[1:]; g[:, 1:] |= water[:, :-1]; g[:, :-1] |= water[:, 1:]
        g &= low
        if (g == water).all():
            return water
        water = g


def main(region):
    cfg = REGIONS[region]
    x0, y0 = (math.floor(v) for v in tile_xy(cfg["west"], cfg["north"]))
    x1, y1 = (math.floor(v) for v in tile_xy(cfg["east"], cfg["south"]))
    tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    h = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256))
    with cf.ThreadPoolExecutor(8) as ex:
        for (x, y), a in ex.map(fetch, tiles):
            h[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256] = a
    low = h <= SEA
    seeds = np.zeros_like(low)
    seeds[:, 0] = True                                        # the Pacific
    for lon, lat in ((-122.33, 37.70), (-122.42, 38.05)):     # the Bay, San Pablo Bay
        tx, ty = tile_xy(lon, lat)
        seeds[int((ty - y0) * 256), int((tx - x0) * 256)] = True
    water = flood(low, seeds)
    h = np.where(water, 0, np.maximum(h, 1.0))
    dist, edge = np.where(water, 0, 255).astype(np.uint8), water
    for d in range(1, 255):
        g = edge.copy()
        g[1:] |= edge[:-1]; g[:-1] |= edge[1:]; g[:, 1:] |= edge[:, :-1]; g[:, :-1] |= edge[:, 1:]
        dist[g & ~edge] = d
        edge = g
    q = np.round(h * 4).astype(np.uint16)
    delta = np.diff(q, axis=1, prepend=np.uint16(0)).astype(np.uint16)
    raw = (delta & 255).astype(np.uint8).tobytes() + (delta >> 8).astype(np.uint8).tobytes() + dist.tobytes()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / f"{region}.bin").write_bytes(gzip.compress(raw, 9, mtime=0))
    mid = (cfg["north"] + cfg["south"]) / 2
    meta = {"name": cfg["name"], "cols": h.shape[1], "rows": h.shape[0], "zoom": ZOOM,
            "tileX": x0, "tileY": y0, "unit": 0.25,
            "cell": round(40075016.686 / 2 ** ZOOM / 256 * math.cos(math.radians(mid)), 4),
            "source": "AWS Terrain Tiles (Mapzen, Tilezen): USGS 3DEP, SRTM, GMTED, ETOPO1"}
    (OUT / f"{region}.json").write_text(json.dumps(meta, indent=2) + "\n")
    print(f"{region}: {len(tiles)} tiles, {h.shape[1]}x{h.shape[0]}, cell {meta['cell']} m, "
          f"max {h.max():.0f} m, water {water.mean():.0%}, {(OUT / f'{region}.bin').stat().st_size / 1e6:.1f} MB")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "bayarea")
