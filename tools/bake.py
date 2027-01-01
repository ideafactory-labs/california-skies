#!/usr/bin/env python3
"""Bake the real world into files the game loads. Nothing is fetched from elsewhere at play time.

Everything comes from open data in public storage, no keys:
  ground     AWS Terrain Tiles: elevation, one sample per 30 m
  photo      Copernicus Sentinel-2, true colour, 10 m, one cloud-free day
  buildings  Overture Maps: footprint, height, angle

Output in site/world/<region>/, on one grid split into square chunks of CHUNK samples:
  ground.bin      gzip: low bytes, high bytes (uint16, half metres, rows delta-coded), then
                  one byte per sample: distance to the sea in cells (0 water, 255 far)
  photo.webp      the whole region, one pixel per 2 samples
  p/<c>_<r>.webp  one chunk, 4 pixels per sample, overlapping the next chunk by one sample
  b/<c>_<r>.bin   one chunk's buildings: see pack()
  towers.json     real outlines of everything tall

Needs numpy, pillow, rasterio, pyarrow, shapely (to bake only, never to play or test):
  python3 tools/bake.py bayarea [ground] [photo] [buildings]
"""
import concurrent.futures as cf
import gzip
import io
import json
import math
import os
import pathlib
import sys
import urllib.request

import numpy as np
from PIL import Image

ZOOM, CHUNK, BLOCKS = 12, 256, 8
REGIONS = {"bayarea": {
    "name": "San Francisco Bay Area and Marin",
    "west": -123.05, "east": -121.66, "north": 38.24, "south": 37.26,
    "seas": [(-122.33, 37.70), (-122.42, 38.05)],  # points in the Bay and San Pablo Bay
    "scenes": ["S2B_10SDH_20261015_0", "S2B_10SEG_20261015_0", "S2B_10SEH_20261015_0", "S2B_10SFG_20261015_0", "S2B_10SFH_20261015_0"],
}}
OVERTURE = "overturemaps-us-west-2/release/2026-12-16.0/theme=buildings/type=building/"
SENTINEL = "https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs"
ELEVATION = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
SEA = 0.6        # metres: at or below this and joined to the sea or the Bay is water
TOWER = 38       # metres: buildings at least this tall keep their real outline
CA = os.environ.get("SSL_CERT_FILE") or next((p for p in ("/root/.ccr/ca-bundle.crt", "/etc/ssl/certs/ca-certificates.crt") if os.path.exists(p)), None)
ROOT = pathlib.Path(__file__).resolve().parent.parent / "site" / "world"


class Grid:
    def __init__(self, key):
        self.cfg, self.out = REGIONS[key], ROOT / key
        # Whole zoom-11 tiles, so that chunks line up whatever the elevation zoom is.
        f = 2 ** (ZOOM - 11)
        (x0, y0), (x1, y1) = self.tile(self.cfg["west"], self.cfg["north"]), self.tile(self.cfg["east"], self.cfg["south"])
        self.x0, self.y0 = math.floor(x0 / f) * f, math.floor(y0 / f) * f
        self.nx, self.ny = (math.floor(x1 / f) + 1) * f - self.x0, (math.floor(y1 / f) + 1) * f - self.y0
        self.cols, self.rows = self.nx * 256, self.ny * 256
        mid = math.radians((self.cfg["north"] + self.cfg["south"]) / 2)
        self.cell = round(40075016.686 / 2 ** ZOOM / 256 * math.cos(mid), 4)
        self.out.mkdir(parents=True, exist_ok=True)

    @staticmethod
    def tile(lon, lat):
        n = 2 ** ZOOM
        return (lon + 180) / 360 * n, (1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n

    def sample(self, lon, lat):
        x, y = self.tile(lon, lat)
        return (x - self.x0) * 256, (y - self.y0) * 256


def spread(a):
    g = a.copy()
    g[1:] |= a[:-1]; g[:-1] |= a[1:]; g[:, 1:] |= a[:, :-1]; g[:, :-1] |= a[:, 1:]
    return g


def ground(g):
    def fetch(xy):
        with urllib.request.urlopen(ELEVATION.format(z=ZOOM, x=xy[0] + g.x0, y=xy[1] + g.y0), timeout=40) as r:
            a = np.asarray(Image.open(io.BytesIO(r.read())).convert("RGB"), dtype=np.float32)
        return xy, a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
    h = np.zeros((g.rows, g.cols), np.float32)
    with cf.ThreadPoolExecutor(24) as ex:
        for (x, y), a in ex.map(fetch, [(x, y) for x in range(g.nx) for y in range(g.ny)]):
            h[y * 256:y * 256 + 256, x * 256:x * 256 + 256] = a
    # Water is what joins up with the sea, so ponds and dry land below sea level stay land.
    # Flood at quarter scale first: fast, and the full-size pass then only fills in edges.
    low, seeds = h <= SEA, np.zeros(h.shape, bool)
    seeds[:, 0] = True
    for lon, lat in g.cfg["seas"]:
        c, r = g.sample(lon, lat)
        seeds[int(r), int(c)] = True
    small = low.reshape(g.rows // 4, 4, g.cols // 4, 4).all((1, 3))
    water = seeds.reshape(g.rows // 4, 4, g.cols // 4, 4).any((1, 3)) & small
    for full, mask in ((False, small), (True, low)):
        if full:
            water = np.kron(water, np.ones((4, 4), bool)) & low
        for _ in range(4000 if not full else 60):
            grown = spread(water) & mask
            if (grown == water).all():
                break
            water = grown
    h = np.where(water, 0, np.maximum(h, 1))
    dist, edge = np.where(water, 0, 255).astype(np.uint8), water
    for d in range(1, 64):
        grown = spread(edge)
        dist[grown & ~edge] = d
        edge = grown
    q = np.round(h * 2).astype(np.uint16)
    delta = np.diff(q, axis=1, prepend=np.uint16(0)).astype(np.uint16)
    raw = (delta & 255).astype(np.uint8).tobytes() + (delta >> 8).astype(np.uint8).tobytes() + dist.tobytes()
    (g.out / "ground.bin").write_bytes(gzip.compress(raw, 9, mtime=0))
    (g.out / "region.json").write_text(json.dumps({
        "name": g.cfg["name"], "cols": g.cols, "rows": g.rows, "zoom": ZOOM, "tileX": g.x0, "tileY": g.y0,
        "unit": 0.5, "cell": g.cell, "chunk": CHUNK, "blocks": BLOCKS}, indent=2) + "\n")
    print(f"ground: {g.cols}x{g.rows}, cell {g.cell} m, max {h.max():.0f} m, {(g.out / 'ground.bin').stat().st_size / 1e6:.1f} MB", flush=True)


def grade(a):
    """Lift a midday satellite image toward what the eye sees: open shadows, warm hills."""
    f = (a.astype(np.float32) / 255) ** 0.72
    grey = f.mean(-1, keepdims=True)
    f = grey + (f - grey) * 1.12
    f = f * np.array([1.0, 1.02, 0.93], np.float32) + np.array([0.01, 0.015, 0.0], np.float32)
    return (np.clip(f, 0, 1) * 255).astype(np.uint8)


def photo(g):
    os.environ.update(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_CHUNK_SIZE="2097152", CPL_LOG="/dev/null")
    if CA:
        os.environ["CURL_CA_BUNDLE"] = CA
    import rasterio
    from rasterio.transform import from_bounds
    from rasterio.warp import Resampling, reproject
    size, k = 40075016.686 / 2 ** ZOOM, 4
    west, north = g.x0 * size - 20037508.343, 20037508.343 - g.y0 * size
    w, h = g.cols * k, g.rows * k
    to = from_bounds(west, north - g.ny * size, west + g.nx * size, north, w, h)
    out = np.zeros((3, h, w), np.uint8)
    for s in g.cfg["scenes"]:
        zone, day = s.split("_")[1], s.split("_")[2]
        url = f"/vsicurl/{SENTINEL}/{zone[:2]}/{zone[2]}/{zone[3:]}/{day[:4]}/{int(day[4:6])}/{s}_L2A/TCI.tif"
        with rasterio.open(url) as d:
            reproject(d.read(), out, src_transform=d.transform, src_crs=d.crs, dst_transform=to, dst_crs="EPSG:3857",
                      resampling=Resampling.cubic, src_nodata=0, dst_nodata=0, init_dest_nodata=False, num_threads=8)
    out = np.moveaxis(out, 0, -1)
    Image.fromarray(grade(out)).resize((g.cols // 2, g.rows // 2), Image.BOX).save(g.out / "photo.webp", quality=80, method=6)
    raw = gzip.decompress((g.out / "ground.bin").read_bytes())
    dist = np.frombuffer(raw, np.uint8, g.cols * g.rows, 2 * g.cols * g.rows).reshape(g.rows, g.cols)
    (g.out / "p").mkdir(exist_ok=True)

    def one(cr):
        c, r = cr
        if not dist[r * CHUNK:(r + 1) * CHUNK + 1, c * CHUNK:(c + 1) * CHUNK + 1].any():
            return 0
        a = out[r * CHUNK * k:((r + 1) * CHUNK + 1) * k, c * CHUNK * k:((c + 1) * CHUNK + 1) * k]
        full = (CHUNK + 1) * k
        a = np.pad(a, ((0, full - a.shape[0]), (0, full - a.shape[1]), (0, 0)), mode="edge")
        f = g.out / "p" / f"{c}_{r}.webp"
        Image.fromarray(grade(a)).save(f, quality=72, method=4)
        return f.stat().st_size
    with cf.ThreadPoolExecutor(8) as ex:
        sizes = [s for s in ex.map(one, [(c, r) for r in range(g.rows // CHUNK) for c in range(g.cols // CHUNK)]) if s]
    print(f"photo: {len(sizes)} chunks, {sum(sizes) / 1e6:.1f} MB, overview {(g.out / 'photo.webp').stat().st_size / 1e6:.1f} MB", flush=True)


def pack(b, size):
    """One chunk's buildings, gzip: uint32 count of large ones, then BLOCKS*BLOCKS uint32 counts of
    small ones by block (row by row), then 8 bytes each, as planes: x, z (uint16, 1/65535 of a
    chunk), then width, depth, height (uint8, metres = (v/14)^2) and angle (uint8, 1/256 of pi)."""
    large = (b["h"] >= 17) | (b["w"] * b["d"] >= 1100)
    block = np.minimum((b["z"] / size * BLOCKS).astype(int), BLOCKS - 1) * BLOCKS + np.minimum((b["x"] / size * BLOCKS).astype(int), BLOCKS - 1)
    order = np.lexsort((block, ~large))
    b, block, large = b[order], block[order], large[order]
    head = np.concatenate([[large.sum()], np.bincount(block[~large], minlength=BLOCKS * BLOCKS)]).astype("<u4").tobytes()
    root = lambda v: np.clip(np.round(np.sqrt(v) * 14), 1, 255).astype(np.uint8).tobytes()
    place = lambda v: np.clip(np.round(v / size * 65535), 0, 65535).astype("<u2").tobytes()
    return gzip.compress(head + place(b["x"]) + place(b["z"]) + root(b["w"]) + root(b["d"]) + root(b["h"])
                         + (np.round(b["a"] / math.pi * 256).astype(int) % 256).astype(np.uint8).tobytes(), 9, mtime=0)


def buildings(g):
    import pyarrow as pa
    import pyarrow.compute as pc
    import pyarrow.fs as fs
    import pyarrow.parquet as pq
    import shapely
    extra = {"tls_ca_file_path": CA} if CA else {}
    s3 = fs.S3FileSystem(anonymous=True, region="us-west-2", proxy_options=os.environ.get("HTTPS_PROXY"), **extra)
    lon = lambda x: (g.x0 + x / 256) / 2 ** ZOOM * 360 - 180
    lat = lambda y: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (g.y0 + y / 256) / 2 ** ZOOM))))
    W, E, N, S = lon(0), lon(g.cols), lat(0), lat(g.rows)

    def groups(path):
        md = pq.ParquetFile(s3.open_input_file(path)).metadata
        at = {md.schema.column(i).path: i for i in range(md.num_columns)}
        v = lambda i, c, k: getattr(md.row_group(i).column(at[c]).statistics, k)
        return [(path, i) for i in range(md.num_row_groups) if v(i, "bbox.xmin", "min") < E and v(i, "bbox.xmax", "max") > W
                and v(i, "bbox.ymin", "min") < N and v(i, "bbox.ymax", "max") > S]

    def read(a):
        t = pq.ParquetFile(s3.open_input_file(a[0])).read_row_group(a[1], columns=["geometry", "height", "num_floors", "bbox"])
        box = t["bbox"].combine_chunks()
        x, y = pc.struct_field(box, "xmin"), pc.struct_field(box, "ymin")
        return t.filter(pc.and_(pc.and_(pc.greater(x, W), pc.less(x, E)), pc.and_(pc.greater(y, S), pc.less(y, N)))).drop(["bbox"])
    with cf.ThreadPoolExecutor(24) as ex:
        found = [a for l in ex.map(groups, [f.path for f in s3.get_file_info(fs.FileSelector(OVERTURE))]) for a in l]
        t = pa.concat_tables(list(ex.map(read, found)))

    size = CHUNK * g.cell

    def project(c):
        x, y = g.sample(c[:, 0], c[:, 1])
        return np.stack([x * g.cell, y * g.cell], 1)
    shape = shapely.transform(shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False)), project)
    area, box = shapely.area(shape), shapely.oriented_envelope(shape)
    ok = (shapely.get_type_id(box) == 3) & (area > 35)
    num = lambda c: t[c].to_numpy(zero_copy_only=False).astype(float)
    h, floors = num("height"), num("num_floors")
    h = np.where(np.isnan(h), np.where(np.isnan(floors), np.where(area > 1500, 8, 5.5), floors * 3.4), h).clip(3, 330)
    c = shapely.get_coordinates(box[ok]).reshape(-1, 5, 2)
    e, f = c[:, 1] - c[:, 0], c[:, 2] - c[:, 1]
    b = np.zeros(len(c), [(k, "f8") for k in "xzwdha"])
    b["x"], b["z"] = c[:, :4].mean(1).T
    b["w"], b["d"], b["h"], b["a"] = np.hypot(*e.T), np.hypot(*f.T), h[ok], np.arctan2(e[:, 1], e[:, 0]) % math.pi
    shrink = np.sqrt((area[ok] / (b["w"] * b["d"])).clip(0.5, 1))   # keep the true footprint area
    b["w"] *= shrink; b["d"] *= shrink
    tall = b["h"] >= TOWER
    towers = []
    for p, height in zip(shape[ok][tall], b["h"][tall]):
        p = max(shapely.get_parts(p), key=shapely.area)
        ring = shapely.get_coordinates(shapely.simplify(shapely.get_exterior_ring(p), 1.2))[:-1]
        if len(ring) > 2:
            towers.append([round(float(height), 1), *(round(float(v), 1) for v in ring.ravel())])
    (g.out / "towers.json").write_text(json.dumps(towers, separators=(",", ":")))
    b = b[~tall & (b["w"] > 2.5) & (b["d"] > 2.5)]
    (g.out / "b").mkdir(exist_ok=True)
    cx, cz, total, files = (b["x"] // size).astype(int), (b["z"] // size).astype(int), 0, 0
    for k in np.unique(cz * 1000 + cx):
        m = b[(cz * 1000 + cx) == k]
        m["x"] -= k % 1000 * size; m["z"] -= k // 1000 * size
        data = pack(m, size)
        (g.out / "b" / f"{k % 1000}_{k // 1000}.bin").write_bytes(data)
        total += len(data); files += 1
    print(f"buildings: {len(b)} in {files} chunks, {total / 1e6:.1f} MB; {len(towers)} towers", flush=True)


if __name__ == "__main__":
    grid, parts = Grid(sys.argv[1]), sys.argv[2:] or ["ground", "photo", "buildings"]
    for part in parts:
        {"ground": ground, "photo": photo, "buildings": buildings}[part](grid)
