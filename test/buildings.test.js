import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { unpack } from '../site/js/buildings.js';

const dir = new URL('../site/world/bayarea/', import.meta.url);
const meta = JSON.parse(readFileSync(new URL('region.json', dir))), size = meta.chunk * meta.cell;

test('every building file reads back, with sensible sizes inside its chunk', () => {
  let total = 0;
  for (const f of readdirSync(new URL('b/', dir))) {
    const b = unpack(new Uint8Array(gunzipSync(readFileSync(new URL(`b/${f}`, dir)))), size, meta.blocks);
    total += b.count;
    assert.equal(b.count, b.large + b.counts.reduce((x, y) => x + y, 0), f);
    for (let i = 0; i < b.count; i += 97) {
      assert.ok(b.x[i] >= 0 && b.x[i] <= size && b.z[i] >= 0 && b.z[i] <= size, f);
      assert.ok(b.w[i] > 2 && b.w[i] < 335 && b.d[i] > 2 && b.d[i] < 335 && b.h[i] > 2.5 && b.h[i] < 60, f);
    }
  }
  assert.ok(total > 1.5e6, `${total} buildings`);
});

test('the tallest tower is the real one', () => {
  const tall = JSON.parse(readFileSync(new URL('towers.json', dir)));
  assert.equal(Math.max(...tall.map((t) => t[0])), 326);  // Salesforce Tower
});
