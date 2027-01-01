import test from 'node:test';
import assert from 'node:assert/strict';
import { newPlane, step, respawn, P } from '../site/js/flight.js';

const run = (s, input, secs, terrain, dt = 1 / 60) => {
  for (let i = 0; i < Math.round(secs / dt); i++) step(s, input, dt, terrain);
  return s;
};
const deg = (r) => r * 180 / Math.PI;

test('hands off from a 45 degree bank ends level', () => {
  const s = newPlane(); s.bank = Math.PI / 4; s.pitch = 0.4;
  run(s, {}, 10);
  assert.ok(Math.abs(deg(s.bank)) < 3 && Math.abs(deg(s.pitch)) < 3);
});

test('a dive gains speed and a climb loses it', () => {
  assert.ok(run(newPlane(0, 4000), { pitch: -1 }, 4).speed > P.cruise + 25);
  assert.ok(run(newPlane(0, 900), { pitch: 1 }, 4).speed < P.cruise - 25);
});

test('a stall recovers without input', () => {
  const s = newPlane(0, 2500); s.speed = 70; s.pitch = 0.5;
  run(s, { throttle: 0 }, 10);
  assert.ok(s.speed >= P.stallSpeed && !s.stalled && !s.crashed, `speed ${s.speed}`);
});

test('boost is fast enough to cross 15 km in under 40 seconds', () => {
  const s = run(newPlane(0, 2000), { boost: true }, 40);
  assert.ok(-s.z > 15000, `${-s.z} m`);
});

test('ten minutes of random input stays finite', () => {
  let seed = 1;
  const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const s = newPlane(0, 2000);
  for (let i = 0; i < 36000; i++) {
    step(s, { roll: rnd() * 2 - 1, pitch: rnd() * 2 - 1, throttle: rnd(), boost: rnd() > 0.7 }, 1 / 60);
    for (const k of ['x', 'y', 'z', 'heading', 'pitch', 'bank', 'speed']) assert.ok(Number.isFinite(s[k]), k);
    if (s.crashed) Object.assign(s, newPlane(0, 2000));
  }
});

test('no speed can tunnel through a thin ridge', () => {
  const ridge = (x) => (Math.abs(x - 900) < 3 ? 2000 : 0);
  for (const speed of [80, 250, 500, P.topSpeed]) {
    const s = newPlane(0, 800, 0, Math.PI / 2); s.speed = speed;
    run(s, { boost: speed > 300, assist: false }, 20, ridge, 0.1);
    assert.ok(s.crashed && s.x > 890 && s.x < 905, `speed ${speed}: x ${s.x}`);
  }
});

test('the assist climbs over a gentle hill, and diving on purpose still crashes', () => {
  const hill = (x, z) => 700 * Math.exp(-(((z + 6000) / 2500) ** 2));
  assert.ok(!run(newPlane(0, 300), {}, 40, hill).crashed);
  assert.ok(run(newPlane(0, 600), { pitch: -1 }, 20, hill).crashed);
});

test('windward slopes lift the plane', () => {
  const slope = (x) => x * 0.3;
  const wind = newPlane(0, 150), calm = newPlane(0, 150);
  run(wind, { assist: false }, 3, slope); run(calm, { assist: false }, 3);
  assert.ok(wind.y > calm.y + 3);
});

test('respawn clears the terrain ahead', () => {
  const wall = (x, z) => (z < -3000 ? 1500 : 0);
  const s = respawn({ x: 0, y: 100, z: 0, heading: 0 }, wall);
  assert.ok(!run(s, { assist: false }, 15, wall).crashed);
});

test('the same inputs always give the same path', () => {
  const fly = () => run(newPlane(), { roll: 0.3, pitch: 0.1, boost: true }, 10);
  assert.deepEqual(fly(), fly());
});
