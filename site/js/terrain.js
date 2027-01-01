// The baked elevation grid: decoding, height queries and mesh data. No drawing, so the
// same code runs in Node for the tests. Collision and the mesh read the same numbers.
export const EXAGGERATION = 1.25;  // heights are drawn a little taller than life
const FINE = 16;                   // world heights are kept in sixteenths of a metre

export class Terrain {
  constructor(meta, heights, coast) {
    Object.assign(this, meta);
    this.real = heights;   // in `unit` metres above the sea, 0 is water
    this.coast = coast;    // cells to the sea: 0 is water, 255 is far inland
    this.width = this.cols * this.cell;
    this.depth = this.rows * this.cell;
    this.y = shapeShore(this);  // world heights, water below zero
    this.heightAt = this.heightAt.bind(this);
  }

  // Longitude and latitude to world x, z. The origin is the middle of the region.
  toWorld(lon, lat) {
    const n = 2 ** this.zoom, r = lat * Math.PI / 180;
    const tx = (lon + 180) / 360 * n, ty = (1 - Math.asinh(Math.tan(r)) / Math.PI) / 2 * n;
    return { x: ((tx - this.tileX) * 256 - this.cols / 2) * this.cell,
             z: ((ty - this.tileY) * 256 - this.rows / 2) * this.cell };
  }

  sample(grid, x, z) {
    const c = Math.min(Math.max(x / this.cell + this.cols / 2 - 0.5, 0), this.cols - 1.001);
    const r = Math.min(Math.max(z / this.cell + this.rows / 2 - 0.5, 0), this.rows - 1.001);
    const c0 = c | 0, r0 = r | 0, fc = c - c0, fr = r - r0, i = r0 * this.cols + c0;
    return (grid[i] * (1 - fc) + grid[i + 1] * fc) * (1 - fr)
      + (grid[i + this.cols] * (1 - fc) + grid[i + this.cols + 1] * fc) * fr;
  }

  // Real elevation in metres, and the world height of the surface you can hit.
  metresAt(x, z) { return this.sample(this.real, x, z) * this.unit; }
  heightAt(x, z) { return Math.max(0, this.sample(this.y, x, z) / FINE); }

  // Vertices for one square chunk, `cells` wide from grid column c0, row r0, keeping every
  // `stride`-th sample, with a skirt around the edge that hides gaps between detail levels.
  patch(c0, r0, cells, stride) {
    const { cols, rows, cell, y } = this, n = cells / stride + 1;
    const total = n * n + 4 * n;
    const pos = new Float32Array(total * 3), nor = new Int8Array(total * 4), coast = new Uint8Array(total * 4);
    let land = false, lo = Infinity, hi = -Infinity;
    const at = (c, r) => y[Math.min(Math.max(r, 0), rows - 1) * cols + Math.min(Math.max(c, 0), cols - 1)] / FINE;
    const put = (k, c, r, drop) => {
      const h = at(c, r), w = Math.max(1, stride >> 1);
      pos[k * 3] = (c + 0.5 - cols / 2) * cell; pos[k * 3 + 1] = h - drop; pos[k * 3 + 2] = (r + 0.5 - rows / 2) * cell;
      const nx = at(c - w, r) - at(c + w, r), nz = at(c, r - w) - at(c, r + w), ny = 2 * w * cell;
      const l = 127 / Math.hypot(nx, ny, nz);
      nor[k * 4] = nx * l; nor[k * 4 + 1] = ny * l; nor[k * 4 + 2] = nz * l;
      coast[k * 4] = this.coast[Math.min(r, rows - 1) * cols + Math.min(c, cols - 1)];
      if (h > 0) land = true;
      lo = Math.min(lo, h - drop); hi = Math.max(hi, h);
    };
    for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) put(k, c0 + i * stride, r0 + j * stride, 0);
    const drop = 40 + stride * 25, e = cells;
    for (let i = 0, k = n * n; i < n; i++, k++) {
      put(k, c0 + i * stride, r0, drop); put(k + n, c0 + i * stride, r0 + e, drop);
      put(k + 2 * n, c0, r0 + i * stride, drop); put(k + 3 * n, c0 + e, r0 + i * stride, drop);
    }
    return { pos, nor, coast, land, lo, hi };
  }
}

// Triangle order shared by every chunk with the same number of samples per side.
export function chunkIndex(n) {
  const idx = [], q = (a, b, c, d) => idx.push(a, c, b, b, c, d);
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < n - 1; i++) {
    const a = j * n + i;
    q(a, a + 1, a + n, a + n + 1);
  }
  const s = n * n;
  for (let i = 0; i < n - 1; i++) {
    q(s + i, s + i + 1, i, i + 1);                                                    // north
    q((n - 1) * n + i, (n - 1) * n + i + 1, s + n + i, s + n + i + 1);                // south
    q(s + 2 * n + i, i * n, s + 2 * n + i + 1, (i + 1) * n);                          // west
    q(i * n + n - 1, s + 3 * n + i, (i + 1) * n + n - 1, s + 3 * n + i + 1);          // east
  }
  return s + 4 * n > 65535 ? new Uint32Array(idx) : new Uint16Array(idx);
}

// World heights. The grid's shoreline is a staircase of 30 m squares; easing the cells on
// either side of it through zero gives smooth beaches. Inland heights are untouched.
function shapeShore({ cols, rows, real, unit }) {
  // Share of land in the 5x5 cells around each cell, as two quick one-way passes.
  const row = new Uint8Array(real.length), near = new Uint8Array(real.length), y = new Int16Array(real.length);
  const at = (v, max) => Math.min(Math.max(v, 0), max - 1);
  for (let r = 0; r < rows; r++) {
    const o = r * cols;
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += real[o + at(k, cols)] > 0 ? 1 : 0;
    for (let c = 0; c < cols; c++) {
      row[o + c] = sum;
      sum += (real[o + at(c + 3, cols)] > 0 ? 1 : 0) - (real[o + at(c - 2, cols)] > 0 ? 1 : 0);
    }
  }
  for (let c = 0; c < cols; c++) {
    let sum = 0;
    for (let k = -2; k <= 2; k++) sum += row[at(k, rows) * cols + c];
    for (let r = 0; r < rows; r++) {
      near[r * cols + c] = sum;
      sum += row[at(r + 3, rows) * cols + c] - row[at(r - 2, rows) * cols + c];
    }
  }
  for (let i = 0; i < y.length; i++) {
    const h = real[i] * unit, s = near[i] / 25;
    y[i] = FINE * (h <= 0 ? Math.min(-0.5, (s - 0.62) * 45)
      : s === 1 ? h * EXAGGERATION : Math.max(0.4, Math.min(h * EXAGGERATION, (s - 0.36) * 75)));
  }
  return y;
}

export async function decode(meta, bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  const raw = new Uint8Array(await new Response(stream).arrayBuffer());
  const { cols, rows } = meta, n = cols * rows;
  if (raw.length !== n * 3) throw new Error(`terrain file has ${raw.length} bytes, expected ${n * 3}`);
  const h = new Uint16Array(n);
  for (let r = 0, i = 0; r < rows; r++) for (let c = 0, v = 0; c < cols; c++, i++) {
    v = (v + raw[i] + (raw[n + i] << 8)) & 65535;
    h[i] = v;
  }
  return new Terrain(meta, h, raw.slice(2 * n));
}

export async function loadTerrain(region, onProgress = () => {}) {
  const get = async (path) => {
    const res = await fetch(path);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  };
  const meta = await (await get(`world/${region}/region.json`)).json();
  const res = await get(`world/${region}/ground.bin`), total = +res.headers.get('content-length') || 0;
  const parts = [], reader = res.body.getReader();
  for (let got = 0; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    if (total) onProgress(Math.min(1, got / total));
  }
  return decode({ ...meta, region }, await new Blob(parts).arrayBuffer());
}
