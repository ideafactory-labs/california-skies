// Everything around the plane: land, sea, sky, clouds, the bridge and the skyline.
import * as THREE from '../vendor/three/three.module.js';
import { chunkIndex, EXAGGERATION } from './terrain.js';
import { shared, ATMOSPHERE, SUN, solidMaterial, Parts } from './look.js';

const CELLS = 128;                                    // one chunk is 128 samples, 7.7 km
const DETAIL = [[9000, 1], [19000, 2], [42000, 4], [Infinity, 8]];  // distance, stride
// Built-up areas, as lon, lat, radius in km: paints streets where there really are some.
const TOWNS = [[-122.44, 37.765, 7.5], [-122.27, 37.85, 7], [-122.22, 37.77, 7], [-122.14, 37.69, 7], [-122.02, 37.56, 8],
  [-121.93, 37.36, 13], [-122.07, 37.40, 8], [-122.20, 37.47, 7], [-122.33, 37.57, 6], [-122.44, 37.66, 5],
  [-122.52, 37.97, 4], [-122.34, 37.94, 5], [-122.05, 37.95, 8], [-122.24, 38.10, 5], [-121.95, 37.69, 7], [-121.78, 37.68, 6]];

export class World {
  constructor(scene, terrain) {
    this.terrain = terrain;
    this.scene = scene;
    this.chunks = [];
    this.index = {};
    for (const [, stride] of DETAIL) {
      this.index[stride] = new THREE.BufferAttribute(chunkIndex(CELLS / stride + 1), 1);
    }
    this.landMaterial = landMaterial(terrain);
    for (let r = 0; r < terrain.rows; r += CELLS) for (let c = 0; c < terrain.cols; c += CELLS) {
      const x = (c + CELLS / 2 - terrain.cols / 2) * terrain.cell, z = (r + CELLS / 2 - terrain.rows / 2) * terrain.cell;
      this.chunks.push({ c, r, x, z, stride: 0, mesh: null, water: false });
    }
    this.sky = sky(); this.sea = sea(terrain); this.clouds = clouds(terrain);
    scene.add(this.sky, this.sea, this.clouds, goldenGate(terrain), skyline(terrain));
  }

  // Pick a detail level per chunk. Building a chunk takes a few milliseconds, so outside
  // the loading screen only the most urgent one is rebuilt per frame.
  update(camera, time, all = false) {
    shared.uCam.value.copy(camera.position);
    shared.uTime.value = time;
    this.sky.position.copy(camera.position);
    this.sea.position.set(camera.position.x, 0, camera.position.z);
    const due = [];
    for (const ch of this.chunks) {
      if (ch.water) continue;
      const d = Math.hypot(ch.x - camera.position.x, ch.z - camera.position.z);
      let want = DETAIL.find(([far]) => d < far)[1];
      // A little reluctance to drop detail avoids flicker at the boundaries.
      if (ch.stride && want > ch.stride && DETAIL.find(([far]) => d * 0.9 < far)[1] === ch.stride) want = ch.stride;
      if (want !== ch.stride) due.push([d, ch, want]);
    }
    due.sort((a, b) => a[0] - b[0]);
    for (const [, ch, want] of all ? due : due.slice(0, 1)) this.build(ch, want);
  }

  build(ch, stride) {
    const d = this.terrain.chunk(ch.c, ch.r, CELLS, stride);
    ch.stride = stride;
    if (!d.land) { ch.water = true; return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nor, 4, true));
    g.setAttribute('coast', new THREE.BufferAttribute(d.coast, 4, true));
    g.setIndex(this.index[stride]);
    const half = CELLS / 2 * this.terrain.cell;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(ch.x, (d.lo + d.hi) / 2, ch.z), Math.hypot(half, half, (d.hi - d.lo) / 2) + 80);
    if (ch.mesh) { ch.mesh.geometry.dispose(); ch.mesh.geometry = g; } else {
      ch.mesh = new THREE.Mesh(g, this.landMaterial);
      ch.mesh.matrixAutoUpdate = false;
      this.scene.add(ch.mesh);
    }
  }
}

function landMaterial(terrain) {
  const towns = TOWNS.map(([lon, lat, km]) => { const p = terrain.toWorld(lon, lat); return new THREE.Vector3(p.x, p.z, km * 1000); });
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, uTowns: { value: towns } },
    vertexShader: /* glsl */`
      attribute vec4 coast; varying vec3 vWorld, vN; varying float vCoast;
      void main() {
        vWorld = position; vN = normal.xyz; vCoast = coast.x * 255.0;
        gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: ATMOSPHERE + /* glsl */`
      uniform vec3 uTowns[${towns.length}];
      varying vec3 vWorld, vN; varying float vCoast;
      void main() {
        vec3 n = normalize(vN);
        vec2 p = vWorld.xz;
        float h = vWorld.y / ${EXAGGERATION.toFixed(1)}, slope = 1.0 - n.y, dist = length(vWorld - uCam);
        float big = noise(p / 2600.0), mid = noise(p / 620.0), small = noise(p / 130.0), fine = noise(p / 28.0);
        float near = 1.0 - smoothstep(2500.0, 9000.0, dist);

        // Golden grass, greener in the folds.
        vec3 grass = mix(vec3(0.80, 0.69, 0.43), vec3(0.68, 0.62, 0.38), mid);
        grass = mix(grass, vec3(0.50, 0.55, 0.32), smoothstep(0.35, 0.8, big * 0.7 + mid * 0.3) * 0.75);
        grass *= 0.91 + 0.12 * small + (0.14 * fine - 0.05) * near;
        // Woods like shade, damp air off the sea, and height.
        float km = vCoast * ${(terrain.cell / 1000).toFixed(5)};
        float damp = 0.47 * (1.0 - smoothstep(5.0, 17.0, km)) - 0.20 * (1.0 - smoothstep(0.1, 1.1, km));
        float shade = clamp(-n.z * 1.1 + n.x * 0.5, -0.5, 0.7);
        float woods = damp + shade * 0.62 + (big - 0.5) * 0.75 + (mid - 0.5) * 0.55 + smoothstep(120.0, 480.0, h) * 0.16 + slope * 0.7;
        float edge = (small - 0.5) * 0.42 + (fine - 0.5) * 0.55 * near;
        woods = smoothstep(0.26, 0.36, woods + edge) * smoothstep(4.0, 14.0, h);
        vec3 forest = mix(vec3(0.18, 0.31, 0.22), vec3(0.29, 0.39, 0.23), small) * (1.0 - 0.35 * near * smoothstep(0.45, 0.2, fine));
        vec3 c = mix(grass, forest, woods);
        // Rock and cliffs, then sand at the waterline.
        c = mix(c, vec3(0.60, 0.49, 0.38) * (0.85 + 0.3 * small), smoothstep(0.26, 0.42, slope + (small - 0.5) * 0.1) * (1.0 - 0.6 * woods));
        c = mix(c, vec3(0.93, 0.83, 0.64), smoothstep(7.0, 1.5, h + (mid - 0.5) * 4.0) * smoothstep(3.2, 1.2, vCoast) * smoothstep(0.35, 0.15, slope));

        // Towns: pale blocks, darker streets, a few parks.
        float town = 0.0;
        for (int i = 0; i < ${towns.length}; i++) town = max(town, 1.0 - smoothstep(0.72, 1.0, length(p - uTowns[i].xy) / uTowns[i].z + (big - 0.5) * 0.35));
        town *= smoothstep(0.045, 0.015, slope) * smoothstep(150.0, 90.0, h) * smoothstep(0.8, 1.6, vCoast);
        town *= smoothstep(0.24, 0.30, mid);
        vec2 q = mat2(0.96, 0.28, -0.28, 0.96) * p / vec2(118.0, 84.0), cellId = floor(q), g = abs(fract(q) - 0.5);
        float block = hash(cellId), street = smoothstep(0.40, 0.46, max(g.x, g.y)) * (1.0 - smoothstep(2500.0, 7000.0, dist));
        vec3 roofs = mix(vec3(0.84, 0.77, 0.69), mix(vec3(0.72, 0.60, 0.53), vec3(0.93, 0.88, 0.80), block), 1.0 - smoothstep(4000.0, 14000.0, dist));
        roofs = mix(roofs, vec3(0.47, 0.51, 0.33), step(0.86, block) * 0.8);
        c = mix(c, mix(roofs, vec3(0.53, 0.50, 0.49), street * 0.7), town * 0.9);

        // Warm low sun, cool shade. Slopes facing the sun glow; the far side goes blue.
        float sun = max(dot(n, uSun) * 1.25 + 0.12, 0.0);
        vec3 light = vec3(0.45, 0.50, 0.64) + 0.10 * n.y + vec3(0.92, 0.71, 0.43) * sun;
        gl_FragColor = vec4(haze(c * light, vWorld), 1.0);
      }`,
  });
}

function sky() {
  const m = new THREE.Mesh(new THREE.SphereGeometry(90000, 32, 20), new THREE.ShaderMaterial({
    uniforms: shared, side: THREE.BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: ATMOSPHERE + /* glsl */`
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir), c = skyColor(d);
        float s = dot(d, uSun);
        c = mix(c, vec3(1.0, 0.95, 0.80), smoothstep(0.99925, 0.99955, s));
        // High, thin streaks of cloud.
        vec2 p = d.xz / max(d.y + 0.10, 0.05);
        float w = noise(p * vec2(1.3, 4.2) + 3.0) * 0.6 + noise(p * vec2(3.1, 9.0)) * 0.4;
        c = mix(c, vec3(1.0, 0.90, 0.80), smoothstep(0.52, 0.85, w) * smoothstep(0.05, 0.25, d.y) * 0.38);
        gl_FragColor = vec4(c, 1.0);
      }`,
  }));
  m.renderOrder = -2; m.frustumCulled = false;
  return m;
}

// The sea: one large sheet that follows the camera. A small blurred map of the land tells
// it where the shallows and the surf are.
function sea(terrain) {
  const f = 4, w = terrain.cols / f, h = terrain.rows / f, land = new Float32Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    let n = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) n += terrain.coast[(r * f + j) * terrain.cols + c * f + i] > 0 ? 1 : 0;
    land[r * w + c] = n / (f * f);
  }
  const tex = new Uint8Array(w * h);
  for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
    let sum = 0, k = 0;
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) {
      const rr = Math.min(Math.max(r + j, 0), h - 1), cc = Math.min(Math.max(c + i, 0), w - 1), g = 3 - Math.max(Math.abs(i), Math.abs(j));
      sum += land[rr * w + cc] * g; k += g;
    }
    tex[r * w + c] = sum / k * 255;
  }
  const map = new THREE.DataTexture(tex, w, h, THREE.RedFormat);
  map.minFilter = map.magFilter = THREE.LinearFilter; map.unpackAlignment = 1; map.needsUpdate = true;
  const g = new THREE.CircleGeometry(95000, 64); g.rotateX(-Math.PI / 2);
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: { ...shared, uLand: { value: map }, uSize: { value: new THREE.Vector2(terrain.width, terrain.depth) } },
    vertexShader: 'varying vec3 vWorld; void main() { vec4 p = modelMatrix * vec4(position, 1.0); vWorld = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
    fragmentShader: ATMOSPHERE + /* glsl */`
      uniform sampler2D uLand; uniform vec2 uSize; varying vec3 vWorld;
      float swell(vec2 p) { return noise(p / 46.0 + vec2(uTime * 0.55, uTime * 0.2)) + 0.6 * noise(p / 19.0 - vec2(uTime * 0.4, -uTime * 0.7)) + 0.4 * noise(p / 230.0 + uTime * 0.05); }
      void main() {
        vec2 p = vWorld.xz; vec3 v = vWorld - uCam; float dist = length(v); v /= dist;
        float shore = texture2D(uLand, p / uSize + 0.5).r;
        float rough = mix(1.0, 0.35, smoothstep(1500.0, 20000.0, dist));
        float s0 = swell(p), sx = swell(p + vec2(7.0, 0.0)) - s0, sz = swell(p + vec2(0.0, 7.0)) - s0;
        vec3 n = normalize(vec3(-sx * 0.45 * rough, 1.0, -sz * 0.45 * rough));
        vec3 deep = mix(vec3(0.07, 0.29, 0.42), vec3(0.10, 0.37, 0.47), noise(p / 3800.0));
        vec3 c = mix(deep, vec3(0.28, 0.62, 0.62), smoothstep(0.02, 0.48, shore) * 0.85);
        float fres = pow(1.0 - max(dot(-v, n), 0.0), 4.0);
        vec3 r = reflect(v, n); r.y = abs(r.y);
        c = mix(c, skyColor(r), clamp(0.06 + fres * 0.72, 0.0, 0.85));
        // The path of light toward the sun, broken into glints close by.
        float spec = pow(max(dot(r, uSun), 0.0), mix(90.0, 26.0, smoothstep(500.0, 15000.0, dist)));
        c += vec3(1.0, 0.74, 0.42) * spec * mix(1.1, 0.55, smoothstep(500.0, 15000.0, dist));
        // Surf: slow lines rolling in.
        float band = sin(shore * 46.0 - uTime * 0.9 + noise(p / 90.0) * 5.0);
        float surf = smoothstep(0.24, 0.50, shore) * smoothstep(0.35, 0.95, band + noise(p / 34.0) * 0.6 - 0.2);
        c = mix(c, vec3(1.0, 0.96, 0.90), surf * 0.7 * (1.0 - smoothstep(6000.0, 16000.0, dist)));
        gl_FragColor = vec4(haze(c, vWorld), 1.0);
      }`,
  }));
  m.frustumCulled = false; m.renderOrder = -1;
  return m;
}

// Seeded, so the sky and the city are the same on every visit.
function random(seed) { return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296); }

function clouds(terrain) {
  const rnd = random(7), puffs = [];
  for (let i = 0; i < 46; i++) {
    const x = (rnd() - 0.5) * terrain.width * 0.95, z = (rnd() - 0.5) * terrain.depth * 0.95;
    const y = 2300 + rnd() * 1100, size = 700 + rnd() * 1100, n = 7 + (rnd() * 5 | 0);
    for (let k = 0; k < n; k++) {
      const a = (k / (n - 1) - 0.5) * 2, r = size * (1 - 0.55 * a * a) * (0.45 + rnd() * 0.25);
      puffs.push([x + a * size * 1.25, y + r * 0.42 + (rnd() - 0.5) * 70, z + (rnd() - 0.5) * size * 0.9, r]);
    }
  }
  const g = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(2, 2);
  g.index = q.index; g.setAttribute('position', q.attributes.position);
  g.setAttribute('puff', new THREE.InstancedBufferAttribute(new Float32Array(puffs.flat()), 4));
  g.instanceCount = puffs.length;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: shared, transparent: true, depthWrite: false,
    vertexShader: /* glsl */`
      attribute vec4 puff; varying vec2 vP; varying vec3 vWorld;
      void main() {
        vP = position.xy; vWorld = puff.xyz;
        vec4 p = viewMatrix * vec4(puff.xyz, 1.0);
        p.xy += position.xy * puff.w * vec2(1.25, 0.8);
        gl_Position = projectionMatrix * p;
      }`,
    fragmentShader: ATMOSPHERE + /* glsl */`
      varying vec2 vP; varying vec3 vWorld;
      void main() {
        float r = length(vP) + (noise(vP * 2.6 + vWorld.xz * 0.01) - 0.5) * 0.45;
        float a = smoothstep(0.95, 0.35, r) * smoothstep(300.0, 1500.0, length(vWorld - uCam));
        if (a < 0.01) discard;
        vec3 c = mix(vec3(0.78, 0.70, 0.76), vec3(1.0, 0.93, 0.82), smoothstep(-0.6, 0.5, vP.y));
        gl_FragColor = vec4(haze(c, vWorld), a * 0.62);
      }`,
  }));
  m.frustumCulled = false; m.renderOrder = 2;
  return m;
}

// The Golden Gate Bridge, at its real place, length and (stretched like the hills) height.
function goldenGate(terrain) {
  const a = terrain.toWorld(-122.4778, 37.8141), b = terrain.toWorld(-122.4795, 37.8254);  // south, north towers
  const span = Math.hypot(b.x - a.x, b.z - a.z), k = EXAGGERATION, red = '#d2492f', dark = '#a83a28', p = new Parts();
  const deck = 70 * k, top = 227 * k, side = 343, z = (t) => -t;  // built along -z, then turned
  for (const t of [0, span]) {
    for (const x of [-15, 15]) p.box(9, top, 13, red, [x, top / 2, z(t)]);
    for (const f of [0.50, 0.66, 0.82, 0.975]) p.box(30, 11 * k, 9, red, [0, top * f, z(t)]);
    p.box(56, 16, 38, '#b9ada0', [0, 5, z(t)]);
  }
  p.box(28, 7 * k, span + side * 2 + 500, dark, [0, deck - 4, z(span / 2)]);
  p.box(23, 1.5, span + side * 2 + 500, '#6a5f5e', [0, deck + 4, z(span / 2)]);
  const cable = (t) => t < 0 ? deck + (top - deck) * (1 + t / side) ** 1.15
    : t > span ? deck + (top - deck) * (1 - (t - span) / side) ** 1.15 : deck + 6 + (top - deck - 6) * (2 * t / span - 1) ** 2;
  const STEP = span / 36;
  for (const x of [-15, 15]) {
    const marks = [];
    for (let t = -side; t < 0; t += side / 8) marks.push(t);
    for (let i = 0; i <= 36; i++) marks.push(i * STEP);
    for (let i = 1; i <= 8; i++) marks.push(span + side * i / 8);
    for (let i = 0; i + 1 < marks.length; i++) {
      const t0 = marks[i], t1 = marks[i + 1], y0 = cable(t0 + 1e-6 * (t0 < 0 ? 0 : 1)), y1 = cable(t1), len = Math.hypot(t1 - t0, y1 - y0);
      p.box(3.2, 3.2, len, red, [x, (y0 + y1) / 2, z((t0 + t1) / 2)], [Math.atan2(y1 - y0, t1 - t0), 0, 0]);
      if (y1 - deck > 12) p.box(0.9, y1 - deck, 0.9, dark, [x, (y1 + deck) / 2, z(t1)]);
    }
  }
  const m = new THREE.Mesh(p.build(), solidMaterial());
  m.position.set(a.x, 0, a.z);
  m.rotation.y = Math.atan2(-(b.x - a.x), -(b.z - a.z));
  return m;
}

// San Francisco: low pale houses over the hills, rising to towers downtown.
function skyline(terrain) {
  const rnd = random(21), core = terrain.toWorld(-122.3990, 37.7915), list = [];
  const unit = new Parts().box(1, 1, 1, '#ffffff', [0, 0.5, 0]).build();
  const turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.16), mat = new THREE.Matrix4();
  const warm = ['#e9ddcc', '#d9c8b4', '#f3ebdd', '#cdb9a5', '#dfc9b8', '#c9c6c2', '#b9c2c8'];
  for (let i = 0; i < 7200; i++) {
    const near = i < 750, a = rnd() * 6.283, d = near ? Math.pow(rnd(), 0.75) * 1500 : Math.sqrt(rnd()) * 5400;
    const gx = Math.round((core.x + Math.cos(a) * d - (near ? 0 : 3900)) / 56) * 56, gz = Math.round((core.z + Math.sin(a) * d + (near ? 0 : 2600)) / 56) * 56;
    const ground = terrain.metresAt(gx, gz);
    if (ground < 2 || ground > 170 || terrain.sample(terrain.coast, gx, gz) < 1.5) continue;
    const c = Math.hypot(gx - core.x, gz - core.z);
    const tall = near ? 30 + 190 * Math.exp(-((c / 620) ** 2)) * (0.3 + 0.9 * rnd() * rnd()) + rnd() * 25 : 7 + rnd() * 9;
    const w = near ? 30 + rnd() * 16 : 26 + rnd() * 16;
    list.push([gx, terrain.heightAt(gx, gz) - 8, gz, w, tall * EXAGGERATION + 8, w * (0.7 + rnd() * 0.5), warm[(rnd() * warm.length) | 0]]);
  }
  const m = new THREE.InstancedMesh(unit, solidMaterial(), list.length), col = new THREE.Color();
  list.forEach(([x, y, z, w, h, d, c], i) => {
    m.setMatrixAt(i, mat.compose(new THREE.Vector3(x, y, z), turn, new THREE.Vector3(w, h, d)));
    m.setColorAt(i, col.setStyle(c, THREE.LinearSRGBColorSpace));
  });
  m.computeBoundingSphere();
  // Two landmarks you can steer by: the pyramid and the tall rounded tower.
  const g = new THREE.Group(), p = new Parts(), k = EXAGGERATION;
  const put = (lon, lat) => { const q = terrain.toWorld(lon, lat); return [q.x, terrain.heightAt(q.x, q.z), q.z]; };
  const [px, py, pz] = put(-122.4028, 37.7952), [sx, sy, sz] = put(-122.3970, 37.7898);
  p.add(new THREE.ConeGeometry(38, 260 * k, 4), '#f2ece2', { at: [px, py + 130 * k, pz], turn: [0, 0.95, 0] });
  p.add(new THREE.CylinderGeometry(20, 27, 318 * k, 12), '#c3d0d6', { at: [sx, sy + 159 * k, sz] });
  g.add(m, new THREE.Mesh(p.build(), solidMaterial()));
  return g;
}

export { SUN };
