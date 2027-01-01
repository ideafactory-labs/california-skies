import * as THREE from '../vendor/three/three.module.js';
import { loadTerrain, EXAGGERATION } from './terrain.js';
import { newPlane, step, respawn } from './flight.js';
import { World } from './world.js';
import { buildPlane } from './plane.js';
import { Input } from './input.js';

const $ = (id) => document.getElementById(id);
const TICK = 1 / 120;
const photo = async (path) => {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const t = new THREE.Texture(await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' }));
  t.flipY = false; t.anisotropy = 8; t.needsUpdate = true;
  return t;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const store = {  // remembered per device; the game works without it
  get(k) { try { return localStorage.getItem(`california-skies.${k}`); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(`california-skies.${k}`, v); } catch { /* private window */ } },
};

async function boot() {
  const renderer = new THREE.WebGLRenderer({ canvas: $('view'), antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;  // colours are authored in display space
  const terrain = await loadTerrain('bayarea', (f) => { $('bar').style.width = `${f * 90}%`; });
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1, 2, 100000);
  const overview = await photo('world/bayarea/photo.webp');
  const light = matchMedia('(pointer: coarse)').matches;  // phones and tablets get a shorter view
  const world = new World(scene, terrain, overview, { light }), craft = buildPlane();
  const shadow = makeShadow(), streaks = makeStreaks(), puff = makePuff();
  scene.add(craft, shadow, streaks, puff);
  const input = new Input({ stick: $('stick'), knob: $('knob'), boost: $('boost'), throttle: $('throttle'), fill: $('fill') });

  // Out over the Pacific, late afternoon, the bridge dead ahead.
  const gate = terrain.toWorld(-122.4786, 37.8198), from = terrain.toWorld(-122.576, 37.829);
  const start = () => newPlane(from.x, 620, from.z, Math.atan2(gate.x - from.x, -(gate.z - from.z)));
  let plane = start(), mode = 'title', time = 0, left = 0, spin = 0, crashedAt = 0, trail = [], trailAt = 0, hintUntil = 0;
  const look = { dir: new THREE.Vector3(), lean: 0, fov: 60, back: 1 };

  const resize = () => {
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
  };
  let ratio = Math.min(devicePixelRatio || 1, 2);
  renderer.setPixelRatio(ratio); resize();
  addEventListener('resize', resize);

  const show = (next) => {
    mode = next; document.body.dataset.mode = next;
    if (next !== 'flying') input.release();
  };
  const fly = () => {
    if (mode === 'title') { plane = start(); trail = []; hintUntil = time + 9; $('hint').classList.add('on'); snapCamera(); }
    show('flying'); $('view').focus();
  };
  const pause = () => { if (mode === 'flying') { show('paused'); $('resume').focus(); } };
  const reset = () => { plane = respawn(trail[0] || plane, terrain.heightAt); trail = []; $('flash').classList.remove('on'); snapCamera(); };
  $('fly').onclick = fly; $('resume').onclick = fly; $('pause').onclick = pause;
  $('restart').onclick = () => { mode = 'title'; $('flash').classList.remove('on'); fly(); };
  input.invert = store.get('invert') === '1'; $('invert').checked = input.invert;
  $('invert').onchange = (e) => { input.invert = e.target.checked; store.set('invert', input.invert ? '1' : '0'); };
  addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'Escape' || e.code === 'KeyP') mode === 'paused' ? fly() : pause();
    else if (mode === 'title' && (e.code === 'Enter' || e.code === 'Space')) { e.preventDefault(); fly(); }
  });
  addEventListener('blur', pause);
  document.addEventListener('visibilitychange', () => document.hidden && pause());

  function facing(out) {
    const c = Math.cos(plane.pitch);
    return out.set(Math.sin(plane.heading) * c, Math.sin(plane.pitch), -Math.cos(plane.heading) * c);
  }
  function snapCamera() { facing(look.dir); look.lean = 0; }

  function simulate(dt) {
    const controls = mode === 'title' ? { roll: Math.sin(time * 0.25) * 0.10 } : input.read(dt);
    // Turn gently back before the edge of the baked map.
    const ex = plane.x / (terrain.width / 2 - 5000), ez = plane.z / (terrain.depth / 2 - 5000), out = Math.max(Math.abs(ex), Math.abs(ez));
    $('edge').classList.toggle('on', out > 1 && mode === 'flying');
    if (out > 1) {
      const turn = Math.atan2(-plane.x, plane.z) - plane.heading;
      controls.roll = clamp(Math.atan2(Math.sin(turn), Math.cos(turn)) * 2, -1, 1);
    }
    left = Math.min(left + dt, 0.1);
    for (; left >= TICK; left -= TICK) step(plane, controls, TICK, terrain.heightAt);
    if (time - trailAt > 0.5 && !plane.crashed) {
      trailAt = time; trail.push({ x: plane.x, y: plane.y, z: plane.z, heading: plane.heading });
      if (trail.length > 9) trail.shift();
    }
    if (plane.crashed && !crashedAt) {
      crashedAt = time;
      puff.begin(plane, terrain.heightAt(plane.x, plane.z) < 1);
      $('flash').classList.add('on');
    }
    if (crashedAt && time - crashedAt > 1.3) { crashedAt = 0; reset(); }
    return controls;
  }

  const dir = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), aim = new THREE.Vector3();
  function follow(dt, boosting) {
    const k = (r) => 1 - Math.exp(-r * dt);
    look.dir.lerp(facing(dir), k(3.4)).normalize();
    look.lean += (plane.bank - look.lean) * k(3);
    const fast = clamp((plane.speed - 250) / 250, 0, 1);
    look.back += ((boosting ? 1.18 : 1) - look.back) * k(2);
    // Tall phone screens need a wider lens to keep the same view to the sides.
    const base = camera.aspect < 1 ? 78 : 58;
    look.fov += (base + fast * 16 - look.fov) * k(2.5);
    camera.fov = look.fov; camera.updateProjectionMatrix();
    const dist = (camera.aspect < 1 ? 33 : 27) * look.back;
    camera.position.set(plane.x, plane.y, plane.z).addScaledVector(look.dir, -dist);
    camera.position.y += 7.5;
    camera.position.y = Math.max(camera.position.y, terrain.heightAt(camera.position.x, camera.position.z) + 4);
    side.crossVectors(look.dir, up).normalize();
    aim.set(plane.x, plane.y + 3.5, plane.z).addScaledVector(look.dir, 60);
    camera.up.copy(up).addScaledVector(side, Math.sin(look.lean) * 0.36).normalize();
    camera.lookAt(aim);
  }

  function hud() {
    $('speed').textContent = Math.round(plane.speed * 2.237);
    $('height').textContent = Math.max(0, Math.round(plane.y / EXAGGERATION * 3.281 / 10) * 10).toLocaleString('en-US');
    const deg = (plane.heading * 180 / Math.PI + 360) % 360;
    $('compass').textContent = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(deg / 45) % 8];
    if (hintUntil && time > hintUntil) { hintUntil = 0; $('hint').classList.remove('on'); }
  }

  // If frames are slow, draw fewer pixels rather than lose smoothness.
  let slow = 0, seen = 0;
  const adapt = (dt) => {
    if (dt > 0.2) return;
    seen += 1; slow += dt;
    if (seen < 90) return;
    const fps = seen / slow; seen = slow = 0;
    const next = fps < 42 ? Math.max(0.6, ratio * 0.82) : ratio;
    if (next !== ratio) { ratio = next; renderer.setPixelRatio(ratio); resize(); }
  };

  const draw = (dt) => {
    let controls = {};
    if (mode !== 'paused') {
      time += dt;
      controls = simulate(dt);
      if (!crashedAt) follow(dt, controls.boost);
      spin += dt * (18 + plane.speed * 0.06);
    }
    craft.visible = !crashedAt;
    craft.position.set(plane.x, plane.y, plane.z);
    craft.rotation.set(plane.pitch, -plane.heading, -plane.bank);
    craft.spin(spin);
    shadow.place(plane, terrain, craft.visible);
    streaks.move(camera, plane, mode === 'flying' && !crashedAt);
    puff.grow(time - crashedAt, crashedAt > 0);
    world.update(camera, time);
    renderer.render(scene, camera);
    hud();
  };

  snapCamera(); follow(1, false); world.update(camera, 0, true);
  await world.towers;
  renderer.compile(scene, camera);
  $('bar').style.width = '100%';
  show('title');
  let last = performance.now();
  renderer.setAnimationLoop((now) => {
    const dt = clamp((now - last) / 1000, 0, 0.1); last = now;
    draw(dt); adapt(dt);
  });

  // For the tests: read the state, jump somewhere, and count what a frame costs.
  window.game = {
    get state() { return { mode, time, ...plane, edge: $('edge').classList.contains('on') }; },
    get cost() { return { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles }; },
    put(lon, lat, height, heading, pitch = 0) {
      const p = terrain.toWorld(lon, lat);
      plane = Object.assign(newPlane(p.x, height, p.z, heading), { pitch }); trail = []; crashedAt = 0;
      snapCamera(); follow(1, false); world.update(camera, time, true);
    },
    get settled() { return world.settled; },
    freeze() { renderer.setAnimationLoop(null); }, draw,
  };
}

// A soft dark patch on the ground below: the easiest way to judge how low you are.
function makeShadow() {
  const m = new THREE.Mesh(new THREE.CircleGeometry(9, 20).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0x14202c, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -40 }));
  m.place = (s, t, visible) => {
    const g = t.heightAt(s.x, s.z), above = s.y - g;
    m.visible = visible && above < 420;
    m.material.opacity = 0.42 * (1 - above / 420);
    m.position.set(s.x, g + 1.2, s.z);
    const e = 12;
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(t.heightAt(s.x - e, s.z) - t.heightAt(s.x + e, s.z), 2 * e, t.heightAt(s.x, s.z - e) - t.heightAt(s.x, s.z + e)).normalize());
  };
  return m;
}

// Specks of air rushing past: speed you can see even high above the sea.
function makeStreaks() {
  const N = 70, R = 150, seeds = Array.from({ length: N * 3 }, (_, i) => ((Math.sin(i * 91.7) * 43758.5) % 1 + 1) % 1);
  const pos = new Float32Array(N * 6), g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, depthWrite: false }));
  m.frustumCulled = false;
  m.move = (camera, s, on) => {
    const strength = clamp((s.speed - 230) / 270, 0, 1);
    m.visible = on && strength > 0.02;
    if (!m.visible) return;
    m.material.opacity = strength * 0.34;
    const c = camera.position, len = 0.012 * s.speed * (1 + strength), cp = Math.cos(s.pitch);
    const d = [Math.sin(s.heading) * cp * len, Math.sin(s.pitch) * len, -Math.cos(s.heading) * cp * len];
    for (let i = 0; i < N; i++) for (let a = 0; a < 3; a++) {
      const o = c.getComponent(a), w = ((seeds[i * 3 + a] * 2 * R - o) % (2 * R) + 2 * R) % (2 * R) - R + o;
      pos[i * 6 + a] = w; pos[i * 6 + 3 + a] = w + d[a];
    }
    g.attributes.position.needsUpdate = true;
  };
  return m;
}

// A crash is a splash or a puff of dust, never a wreck.
function makePuff() {
  const g = new THREE.Group(), parts = [];
  for (let i = 0; i < 14; i++) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
    const a = i * 2.4, r = 0.3 + (i % 5) * 0.18;
    parts.push([m, Math.cos(a) * r, 0.35 + (i % 4) * 0.28, Math.sin(a) * r]); g.add(m);
  }
  g.visible = false;
  g.begin = (s, wet) => { g.position.set(s.x, s.y, s.z); for (const [m] of parts) m.material.color.set(wet ? 0xeaf7f8 : 0xe2c59a); };
  g.grow = (t, on) => {
    g.visible = on;
    if (!on) return;
    const e = 1 - Math.exp(-t * 4);
    for (const [m, x, y, z] of parts) {
      m.position.set(x * 26 * e, y * 26 * e - t * t * 5, z * 26 * e); m.scale.setScalar(2 + 7 * e);
      m.material.opacity = clamp(0.9 - t * 0.75, 0, 1);
    }
  };
  return g;
}

boot().catch((e) => {
  console.error(e);
  document.body.dataset.mode = 'error';
  $('why').textContent = /webgl/i.test(e.message) ? 'This browser could not start 3D graphics (WebGL).' : `The scenery could not be loaded: ${e.message}`;
});
