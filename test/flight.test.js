import test from 'node:test';
import assert from 'node:assert/strict';
import { newPlane, step, P } from '../site/js/flight.js';

const run = (s, input, secs, terrain, dt = 1 / 60) => {
  for (let i = 0; i < Math.round(secs / dt); i++) step(s, input, dt, terrain);
  return s;
};

test('level recovery after a bank', () => {
  const s = newPlane(); s.bank = 0.8; s.pitch = 0.4;
  run(s, {}, 3);
  assert.ok(Math.abs(s.bank) < 0.01 && Math.abs(s.pitch) < 0.01);
});

test('stall recovery without input', () => {
  const s = newPlane(); s.speed = 15; s.pitch = 0.5;
  run(s, { throttle: 0.5 }, 8);
  assert.ok(s.speed >= P.stallSpeed, 'speed ' + s.speed);
  assert.ok(!s.crashed);
});

test('finite values over long pseudo-random runs', () => {
  let seed = 1;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const s = newPlane(0, 5000, 0);
  for (let i = 0; i < 100000; i++) {
    step(s, { roll: rnd() * 2 - 1, pitch: rnd() * 2 - 1, throttle: rnd() }, 1 / 60, () => 0);
    for (const k of ['x', 'y', 'z', 'heading', 'pitch', 'bank', 'speed']) assert.ok(Number.isFinite(s[k]), k);
    if (s.crashed) { s.crashed = false; s.y = 5000; }
  }
});

test('collision without tunneling through a thin ridge', () => {
  const ridge = (x) => (Math.abs(x - 500) < 3 ? 400 : 0);
  const s = newPlane(0, 100, 0); s.heading = Math.PI / 2; s.speed = P.maxSpeed;
  run(s, { throttle: 1 }, 15, ridge, 0.25);
  assert.ok(s.crashed);
  assert.ok(s.x < 504);
});

test('determinism', () => {
  const a = run(newPlane(), { roll: 0.3, pitch: 0.1 }, 10);
  const b = run(newPlane(), { roll: 0.3, pitch: 0.1 }, 10);
  assert.deepEqual(a, b);
});
