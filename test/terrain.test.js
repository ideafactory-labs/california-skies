import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decode, chunkIndex, EXAGGERATION } from '../site/js/terrain.js';

const dir = new URL('../site/world/bayarea/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('region.json', dir)));
const t = await decode(meta, readFileSync(new URL('ground.bin', dir)));

// The highest sample within `m` metres: a 60 m grid rarely lands exactly on a summit.
const peak = (lon, lat, m = 400) => {
  const p = t.toWorld(lon, lat);
  let top = 0;
  for (let x = -m; x <= m; x += 30) for (let z = -m; z <= m; z += 30) top = Math.max(top, t.metresAt(p.x + x, p.z + z));
  return top;
};

test('known summits are the right height', () => {
  for (const [name, lon, lat, metres] of [['Mount Tamalpais', -122.5965, 37.9238, 784], ['Mount Diablo', -121.9142, 37.8816, 1173]]) {
    assert.ok(Math.abs(peak(lon, lat) - metres) < 60, `${name}: ${peak(lon, lat)} m`);
  }
});

test('water is water and land is land', () => {
  for (const [name, lon, lat, land] of [
    ['the Golden Gate', -122.4785, 37.8195, false], ['the middle of the Bay', -122.33, 37.70, false],
    ['the Pacific', -122.9, 37.6, false], ['Alcatraz', -122.4230, 37.8267, true],
    ['Angel Island', -122.4320, 37.8610, true], ['downtown San Francisco', -122.4050, 37.7900, true]]) {
    const p = t.toWorld(lon, lat);
    assert.equal(t.metresAt(p.x, p.z) > 0.5, land, name);
  }
});

test('the surface you hit is the surface you see', () => {
  const p = t.toWorld(-122.5965, 37.9238);
  assert.ok(Math.abs(t.heightAt(p.x, p.z) - t.metresAt(p.x, p.z) * EXAGGERATION) < 0.5);
});

test('neighbouring chunks share their edge exactly', () => {
  const a = t.patch(2048, 1280, 256, 2), b = t.patch(2304, 1280, 256, 2), n = 129;
  for (let r = 0; r < n; r++) for (let k = 0; k < 3; k++) {
    assert.equal(a.pos[(r * n + n - 1) * 3 + k], b.pos[r * n * 3 + k]);
  }
});

test('chunk triangles stay inside the vertex list', () => {
  for (const n of [17, 33, 65, 129, 257]) assert.ok(Math.max(...[...chunkIndex(n)].slice(-5000)) < n * n + 4 * n);
});
