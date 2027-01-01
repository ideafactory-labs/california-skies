// Everything around the plane: land, sea, sky, clouds, the bridge and the skyline.
import * as THREE from '../vendor/three/three.module.js';
import { chunkIndex, EXAGGERATION } from './terrain.js';
import { unpack } from './buildings.js';
import { shared, ATMOSPHERE, SUN, solidMaterial, Parts } from './look.js';

// Distance from the camera to the nearest edge of a chunk, and how finely to draw it.
const DETAIL = [[900, 1], [7000, 2], [20000, 4], [45000, 8], [Infinity, 16]];

export class World {
  constructor(scene, terrain, overview, { light = false } = {}) {
    Object.assign(this, { scene, terrain, overview, light });
    // How far out to fetch sharp photos and buildings, and to draw houses and trees.
    this.reach = light ? { photo: 9000, buildings: 5000, houses: 1700, large: 7000, trees: 1100 }
      : { photo: 20000, buildings: 9000, houses: 3000, large: 13000, trees: 1900 };
    const { cols, rows, cell, chunk } = terrain;
    this.size = chunk * cell;
    this.index = {};
    for (const [, stride] of DETAIL) this.index[stride] = new THREE.BufferAttribute(chunkIndex(chunk / stride + 1), 1);
    this.whole = new THREE.Vector4(-terrain.width / 2, -terrain.depth / 2, 1 / terrain.width, 1 / terrain.depth);
    this.chunks = [];
    for (let r = 0; r < rows / chunk; r++) for (let c = 0; c < cols / chunk; c++) {
      const x = c * this.size - terrain.width / 2, z = r * this.size - terrain.depth / 2;  // north-west corner
      this.chunks.push({ c, r, x, z, stride: 0, mesh: null, water: false, photo: null, built: null, busy: 0 });
    }
    this.loading = 0; this.idle = false;
    this.sky = sky(); this.sea = sea(terrain); this.clouds = clouds(terrain);
    scene.add(this.sky, this.sea, this.clouds, bridges(terrain));
    this.towers = fetch(`world/${terrain.region}/towers.json`).then((r) => r.json()).then((list) => scene.add(towers(terrain, list)));
  }

  away(ch, p) {
    return Math.hypot(Math.max(ch.x - p.x, 0, p.x - ch.x - this.size), Math.max(ch.z - p.z, 0, p.z - ch.z - this.size));
  }

  // Building a chunk takes a few milliseconds, so outside the loading screen only the most
  // urgent one is rebuilt per frame, and a few files are fetched at a time.
  update(camera, time, all = false) {
    const p = camera.position, { reach } = this;
    shared.uCam.value.copy(p);
    shared.uTime.value = time;
    this.sky.position.copy(p);
    this.sea.position.set(p.x, 0, p.z);
    let due = null, next = null;
    for (const ch of this.chunks) {
      if (ch.water) continue;
      const d = this.away(ch, p), pick = (v) => { const s = DETAIL.find(([far]) => v < far)[1]; return this.light ? Math.max(2, s) : s; };
      let want = pick(d);
      if (ch.stride && want > ch.stride && pick(d * 0.85) === ch.stride) want = ch.stride;  // no flicker at the boundaries
      if (want !== ch.stride) { if (all) this.build(ch, want); else if (!due || d < due[0]) due = [d, ch, want]; }
      if (ch.water) continue;
      const need = d < reach.photo && !ch.photo || d < reach.buildings && !ch.built;
      if (need && !ch.busy && (!next || d < next[0])) next = [d, ch];
      if (ch.photo && d > reach.photo * 1.5) this.dropPhoto(ch);
      if (ch.built && d > reach.buildings * 1.6) this.dropBuilt(ch);
      if (ch.built) this.showBuilt(ch, p);
    }
    if (due) this.build(due[1], due[2]);
    this.idle = !next;
    if (next && this.loading < 4) this.fetch(next[1], next[0]);
  }

  // True once everything close by has arrived; used by the loading screen and the tests.
  get settled() { return this.idle && this.loading === 0; }

  build(ch, stride) {
    const { chunk } = this.terrain, d = this.terrain.patch(ch.c * chunk, ch.r * chunk, chunk, stride);
    ch.stride = stride;
    if (!d.land) { ch.water = true; return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(d.nor, 4, true));
    g.setIndex(this.index[stride]);
    const half = this.size / 2;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(ch.x + half, (d.lo + d.hi) / 2, ch.z + half), Math.hypot(half, half, (d.hi - d.lo) / 2) + 80);
    if (ch.mesh) { ch.mesh.geometry.dispose(); ch.mesh.geometry = g; return; }
    // Until its own photo arrives, a chunk shows its part of the overview.
    ch.view = { uMap: { value: this.overview }, uRect: { value: this.whole } };
    ch.mesh = new THREE.Mesh(g, landMaterial(ch.view));
    ch.mesh.matrixAutoUpdate = false;
    this.scene.add(ch.mesh);
  }

  async fetch(ch, d) {
    const { terrain, reach } = this, path = `world/${terrain.region}`, name = `${ch.c}_${ch.r}`;
    ch.busy = 1; this.loading++;
    try {
      if (!ch.photo) {
        const res = await fetch(`${path}/p/${name}.webp`);
        if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
        const image = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none' });
        const t = new THREE.Texture(image);
        t.flipY = false; t.anisotropy = this.light ? 4 : 8; t.needsUpdate = true;
        ch.photo = t; ch.view.uMap.value = t;
        const span = this.size + terrain.cell;  // each photo overlaps the next by one sample
        ch.view.uRect.value = new THREE.Vector4(ch.x, ch.z, 1 / span, 1 / span);
      }
      if (!ch.built && d < reach.buildings) {
        const res = await fetch(`${path}/b/${name}.bin`);
        // Wild places have no building file; that is fine.
        const data = res.ok ? unpack(await inflate(await res.arrayBuffer()), this.size, terrain.blocks) : null;
        ch.built = this.raise(ch, data);
      }
    } catch (e) {
      console.warn(`scenery: ${e.message}`);
      ch.busy = 2;  // leave this one as it is
    }
    if (ch.busy === 1) ch.busy = 0;
    this.loading--;
  }

  raise(ch, data) {
    const { terrain, reach } = this, built = { group: new THREE.Group(), blocks: [], trees: [] }, n = terrain.blocks;
    const house = boxMaterial(ch.view, reach.houses), big = boxMaterial(ch.view, reach.large);
    const batch = (from, to, material) => {
      if (to <= from) return null;
      const at = new Float32Array((to - from) * 4), size = new Float32Array((to - from) * 3);
      for (let i = from, k = 0; i < to; i++, k++) {
        const x = ch.x + data.x[i], z = ch.z + data.z[i], h = data.h[i] * EXAGGERATION;
        at.set([x, terrain.heightAt(x, z) - 3, z, data.a[i]], k * 4); size.set([data.w[i], h + 3, data.d[i]], k * 3);
      }
      const g = new THREE.InstancedBufferGeometry();
      g.index = BOX.index; g.setAttribute('position', BOX.attributes.position); g.setAttribute('normal', BOX.attributes.normal);
      g.setAttribute('at', new THREE.InstancedBufferAttribute(at, 4)); g.setAttribute('size', new THREE.InstancedBufferAttribute(size, 3));
      g.instanceCount = to - from;
      const m = new THREE.Mesh(g, material);
      m.matrixAutoUpdate = false;
      built.group.add(m);
      return m;
    };
    const ball = (m, x, z, r) => { m.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, terrain.heightAt(x, z), z), r); };
    const half = this.size / 2, step = this.size / n;
    if (data) { const m = batch(0, data.large, big); if (m) ball(m, ch.x + half, ch.z + half, half * 1.5 + 200); }
    for (let b = 0, from = data ? data.large : 0; b < n * n; b++) {
      const x = ch.x + (b % n + 0.5) * step, z = ch.z + (Math.floor(b / n) + 0.5) * step;
      const m = data && batch(from, from + data.counts[b], house);
      if (m) ball(m, x, z, step * 0.75 + 120);
      if (data) from += data.counts[b];
      built.blocks.push({ x, z, houses: m, trees: undefined });
    }
    // A small readable copy of the photo says where the woods are.
    const px = built.px = n * 64, canvas = new OffscreenCanvas(px, px), ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(ch.photo.image, 0, 0, ch.photo.image.width * 256 / 257, ch.photo.image.height * 256 / 257, 0, 0, px, px);
    built.pixels = ctx.getImageData(0, 0, px, px).data;
    built.treeMaterial = treeMaterial(ch.view, reach.trees);
    this.scene.add(built.group);
    return built;
  }

  showBuilt(ch, p) {
    const { reach, size, terrain } = this, r = size / terrain.blocks * 0.71;
    for (let i = 0; i < ch.built.blocks.length; i++) {
      const b = ch.built.blocks[i], d = Math.hypot(b.x - p.x, b.z - p.z) - r;
      if (b.houses) b.houses.visible = d < reach.houses;
      const woods = d < reach.trees;
      if (woods && b.trees === undefined) b.trees = this.plant(ch, i);
      if (b.trees) b.trees.visible = woods;
    }
  }

  // Trees stand where the satellite photo is dark and green.
  plant(ch, i) {
    const { terrain, size } = this, n = terrain.blocks, { px, pixels, group } = ch.built, w = px / n, unit = size / px, list = [];
    const bx = (i % n) * w, bz = Math.floor(i / n) * w;
    for (let r = 0; r < w; r++) for (let c = 0; c < w; c++) {
      const k = ((bz + r) * px + bx + c) * 4, R = pixels[k], G = pixels[k + 1], B = pixels[k + 2];
      if (R + G + B > 285 || G < R * 0.96 || G < B * 1.04) continue;
      const a = Math.abs(Math.sin((bx + c) * 127.1 + (bz + r) * 311.7) * 43758.5) % 1, b = a * 97.3 % 1;
      const x = ch.x + (bx + c + a) * unit, z = ch.z + (bz + r + b) * unit, y = terrain.heightAt(x, z);
      if (y < 2) continue;
      list.push(x, y - 1, z, (7 + 11 * (a * 31.7 % 1)) * (R + G + B < 200 ? 1.25 : 1));
    }
    if (!list.length) return null;
    const g = new THREE.InstancedBufferGeometry();
    g.index = TREE.index; g.setAttribute('position', TREE.attributes.position); g.setAttribute('normal', TREE.attributes.normal);
    g.setAttribute('at', new THREE.InstancedBufferAttribute(new Float32Array(list), 4));
    g.instanceCount = list.length / 4;
    const b = ch.built.blocks[i], m = new THREE.Mesh(g, ch.built.treeMaterial);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(b.x, terrain.heightAt(b.x, b.z), b.z), size / n * 0.75 + 150);
    m.matrixAutoUpdate = false; group.add(m);
    return m;
  }

  dropPhoto(ch) { ch.view.uMap.value = this.overview; ch.view.uRect.value = this.whole; ch.photo.dispose(); ch.photo.image.close?.(); ch.photo = null; }
  dropBuilt(ch) { this.scene.remove(ch.built.group); ch.built.group.traverse((m) => m.geometry?.dispose()); ch.built = null; }
}

async function inflate(buffer) {
  return new Uint8Array(await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}

// A box without a floor, and a five-sided tree.
const BOX = (() => {
  const b = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), keep = [];
  for (let i = 0; i < b.index.count; i++) if (b.attributes.normal.getY(b.index.getX(i)) > -0.5) keep.push(b.index.getX(i));
  b.setIndex(keep);
  return b;
})();
const TREE = new THREE.ConeGeometry(0.34, 1, 5, 1, true).translate(0, 0.5, 0);

// The ground is the real satellite photo, lit again by our own low sun.
function landMaterial(view) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, ...view },
    vertexShader: /* glsl */`
      varying vec3 vWorld, vN;
      void main() { vWorld = position; vN = normal.xyz; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
    fragmentShader: ATMOSPHERE + /* glsl */`
      uniform sampler2D uMap; uniform vec4 uRect;
      varying vec3 vWorld, vN;
      void main() {
        vec3 n = normalize(vN); vec2 p = vWorld.xz;
        vec3 c = texture2D(uMap, (p - uRect.xy) * uRect.zw).rgb;
        // The photo has a pixel every 8 to 10 m. Close up, grain takes over where it runs out.
        float near = 1.0 - smoothstep(500.0, 3200.0, length(vWorld - uCam));
        if (near > 0.0) c *= 1.0 + near * (0.34 * (noise(p / 2.3) - 0.5) + 0.26 * (noise(p / 7.0) - 0.5));
        float sun = max(dot(n, uSun) * 1.15 + 0.14, 0.0);
        vec3 light = vec3(0.60, 0.64, 0.76) + 0.10 * n.y + vec3(0.86, 0.62, 0.32) * sun;
        gl_FragColor = vec4(haze(c * light, vWorld), 1.0);
      }`,
  });
}

// Rows of windows, floor by floor. u runs along the wall and v up it, both in metres.
const FACADE = /* glsl */`
  vec3 facade(vec3 wall, float u, float v, float seed, float dist, float glass) {
    float show = 1.0 - smoothstep(700.0, 2600.0, dist);
    vec2 g = abs(fract(vec2(u / mix(3.4, 2.2, glass), v / ${(3.5 * EXAGGERATION).toFixed(3)})) - 0.5);
    float pane = smoothstep(0.36, 0.30, g.x) * smoothstep(0.36, 0.28, g.y) * step(1.5, v);
    vec3 window = mix(vec3(0.24, 0.29, 0.35), vec3(0.95, 0.72, 0.42), step(0.93, hash(floor(vec2(u / 3.4, v / 4.4)) + seed)) * 0.7);
    return mix(wall, window, mix(0.20, pane, show) * mix(0.55, 0.78, glass));
  }`;

// Every ordinary building: a box at its real place, size, angle and height. Roofs take their
// colour from the photo, so white warehouses are white and tiled roofs are red.
function boxMaterial(view, reach) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, ...view, uReach: { value: reach } },
    vertexShader: /* glsl */`
      attribute vec4 at; attribute vec3 size;
      uniform vec3 uCam; uniform float uReach;
      varying vec3 vWorld, vN; varying vec4 vWall; varying vec2 vAt;
      void main() {
        float s = sin(at.w), c = cos(at.w), grow = smoothstep(uReach, uReach * 0.82, distance(uCam.xz, at.xz));
        vec3 l = position * size; l.y *= grow;
        vWorld = vec3(at.x + c * l.x - s * l.z, at.y + l.y, at.z + s * l.x + c * l.z);
        vN = vec3(c * normal.x - s * normal.z, normal.y, s * normal.x + c * normal.z);
        vWall = vec4(abs(normal.x) > 0.5 ? l.z : l.x, l.y - 3.0, fract(at.x * 0.137 + at.z * 0.071), size.y);
        vAt = at.xz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
        if (grow <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: ATMOSPHERE + FACADE + /* glsl */`
      uniform sampler2D uMap; uniform vec4 uRect;
      varying vec3 vWorld, vN; varying vec4 vWall; varying vec2 vAt;
      void main() {
        vec3 n = normalize(vN), c = texture2D(uMap, (vAt - uRect.xy) * uRect.zw).rgb;
        float dist = length(vWorld - uCam);
        if (n.y < 0.5) {
          vec3 paint = mix(vec3(0.90, 0.85, 0.77), mix(vec3(0.80, 0.72, 0.64), vec3(0.74, 0.78, 0.80), step(0.5, fract(vWall.z * 7.0))), fract(vWall.z * 13.0));
          c = facade(mix(c * 1.1, paint, 0.62), vWall.x, vWall.y, vWall.z, dist, smoothstep(22.0, 40.0, vWall.w) * 0.5);
          c *= 0.80 + 0.20 * smoothstep(-2.0, 7.0, vWall.y);
        } else c *= 0.97 + 0.16 * vWall.z;
        vec3 light = vec3(0.58, 0.61, 0.72) + 0.12 * n.y + vec3(0.88, 0.64, 0.35) * max(dot(n, uSun), 0.0);
        gl_FragColor = vec4(haze(c * light, vWorld), 1.0);
      }`,
  });
}

function treeMaterial(view, reach) {
  return new THREE.ShaderMaterial({
    uniforms: { ...shared, ...view, uReach: { value: reach } },
    vertexShader: /* glsl */`
      attribute vec4 at; uniform vec3 uCam; uniform float uReach;
      varying vec3 vWorld, vN; varying vec2 vAt; varying float vUp;
      void main() {
        float grow = smoothstep(uReach, uReach * 0.7, distance(uCam.xz, at.xz));
        float wide = 0.9 + 0.7 * fract(at.x * 0.31);
        vWorld = at.xyz + position * vec3(wide, 1.0, wide) * at.w * grow; vN = normal; vAt = at.xz; vUp = position.y;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
        if (grow <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      }`,
    fragmentShader: ATMOSPHERE + /* glsl */`
      uniform sampler2D uMap; uniform vec4 uRect;
      varying vec3 vWorld, vN; varying vec2 vAt; varying float vUp;
      void main() {
        vec3 c = mix(texture2D(uMap, (vAt - uRect.xy) * uRect.zw).rgb, vec3(0.24, 0.33, 0.20), 0.35) * (0.62 + 0.62 * vUp);
        vec3 light = vec3(0.60, 0.64, 0.74) + vec3(0.95, 0.68, 0.34) * max(dot(normalize(vN), uSun), 0.0);
        gl_FragColor = vec4(haze(c * light, vWorld), 1.0);
      }`,
  });
}

// Tall buildings keep their real outline, drawn as one mesh.
function towers(terrain, list) {
  const pos = [], nor = [], wall = [];
  const skip = terrain.toWorld(-122.4028, 37.7952);  // the pyramid is modelled by hand
  const put = (x, y, z, n, u, v, seed, tall) => { pos.push(x, y, z); nor.push(...n); wall.push(u, v, seed, tall); };
  for (const [metres, ...flat] of list) {
    let ring = [];
    for (let i = 0; i < flat.length; i += 2) ring.push(new THREE.Vector2(flat[i] - terrain.width / 2, flat[i + 1] - terrain.depth / 2));
    if (THREE.ShapeUtils.isClockWise(ring)) ring = ring.reverse();
    const cx = ring.reduce((a, p) => a + p.x, 0) / ring.length, cz = ring.reduce((a, p) => a + p.y, 0) / ring.length;
    if (Math.hypot(cx - skip.x, cz - skip.z) < 55 && metres > 150) continue;
    if (terrain.metresAt(cx, cz) < 0.5) continue;  // bridge towers standing in the water: see bridges()
    const base = Math.min(...ring.map((p) => terrain.heightAt(p.x, p.y))) - 3, tall = metres * EXAGGERATION, top = base + 3 + tall, seed = Math.abs(cx * 0.137 + cz * 0.071) % 1;
    let u = 0;
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length], len = a.distanceTo(b), n = [(b.y - a.y) / len, 0, -(b.x - a.x) / len];
      const A = [a.x, a.y, u], B = [b.x, b.y, u + len];
      for (const [q, y] of [[A, base], [A, top], [B, base], [B, base], [A, top], [B, top]]) put(q[0], y, q[1], n, q[2], y - base - 3, seed, tall);
      u += len;
    });
    for (const f of THREE.ShapeUtils.triangulateShape(ring, [])) for (const k of [...f].reverse()) put(ring[k].x, top, ring[k].y, [0, 1, 0], 0, tall, seed, tall);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('wall', new THREE.Float32BufferAttribute(wall, 4));
  const group = new THREE.Group(), p = new Parts(), y = terrain.heightAt(skip.x, skip.z);
  p.add(new THREE.ConeGeometry(37, 260 * EXAGGERATION, 4), '#f0eadf', { at: [skip.x, y + 130 * EXAGGERATION, skip.z], turn: [0, 0.95, 0] });
  group.add(new THREE.Mesh(p.build(), solidMaterial()), new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: shared, side: THREE.DoubleSide,
    vertexShader: /* glsl */`
      attribute vec4 wall; varying vec3 vWorld, vN; varying vec4 vWall;
      void main() { vWorld = position; vN = normal; vWall = wall; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
    fragmentShader: ATMOSPHERE + FACADE + /* glsl */`
      varying vec3 vWorld, vN; varying vec4 vWall;
      void main() {
        vec3 n = normalize(vN), v = vWorld - uCam; float dist = length(v), k = vWall.z;
        vec3 stone = mix(vec3(0.86, 0.80, 0.72), mix(vec3(0.68, 0.60, 0.54), vec3(0.78, 0.80, 0.82), step(0.55, fract(k * 5.0))), fract(k * 11.0));
        float glass = step(0.5, fract(k * 3.0)) * 0.9;
        vec3 c = n.y > 0.5 ? stone * 0.72 : facade(stone, vWall.x, vWall.y, k, dist, glass);
        if (n.y < 0.5) c = mix(c, skyColor(reflect(v / dist, n)), glass * 0.34);
        vec3 light = vec3(0.56, 0.59, 0.70) + 0.10 * n.y + vec3(0.92, 0.66, 0.36) * max(dot(n, uSun), 0.0);
        gl_FragColor = vec4(haze(c * light, vWorld), 1.0);
      }`,
  })));
  return group;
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
  const f = 8, w = terrain.cols / f, h = terrain.rows / f, land = new Float32Array(w * h);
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
        vec3 deep = mix(vec3(0.07, 0.25, 0.35), vec3(0.10, 0.32, 0.38), noise(p / 3800.0));
        vec3 c = mix(deep, vec3(0.22, 0.48, 0.47), smoothstep(0.02, 0.48, shore) * 0.8);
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

// The bridges, on the real positions of their towers.
function bridges(terrain) {
  const at = (lon, lat) => terrain.toWorld(lon, lat), p = new Parts(), k = EXAGGERATION;
  // Golden Gate.
  suspension(p, at(-122.4778, 37.8141), at(-122.4795, 37.8254), { side: 343, deck: 70 * k, top: 227 * k, run: 250, color: '#d2492f', dark: '#a83a28', braces: 4 });
  // Bay Bridge: two suspension spans back to back, then the single white tower and the long low road.
  const grey = { side: 354, deck: 62 * k, top: 160 * k, color: '#c3c8ca', dark: '#949ca1', braces: 3 };
  suspension(p, at(-122.3858, 37.7908), at(-122.3806, 37.7956), { ...grey, run: 420 });
  suspension(p, at(-122.3751, 37.8008), at(-122.3699, 37.8056), { ...grey, run: 60 });
  const mid = at(-122.3779, 37.7982), t = at(-122.3585, 37.8153);
  p.box(48, 72 * k, 30, '#b9b3aa', [mid.x, 34 * k, mid.z], [0, 0.72, 0]);
  p.box(9, 160 * k, 9, '#eef0ee', [t.x, 80 * k, t.z]);
  const road = [at(-122.3650, 37.8108), t, at(-122.3450, 37.8194), at(-122.3270, 37.8236)], high = [52, 50, 34, 8].map((h) => h * k);
  for (let i = 0; i + 1 < road.length; i++) {
    const a = road[i], b = road[i + 1], len = Math.hypot(b.x - a.x, b.z - a.z), turn = Math.atan2(a.x - b.x, a.z - b.z);
    p.box(50, 5, Math.hypot(len, high[i + 1] - high[i]) + 6, '#c9cccb', [(a.x + b.x) / 2, (high[i] + high[i + 1]) / 2, (a.z + b.z) / 2], [Math.atan2(high[i + 1] - high[i], len), turn, 0]);
    for (let d = 80; d < len; d += 160) {
      const f = d / len, h = high[i] + (high[i + 1] - high[i]) * f;
      if (h > 8) p.box(34, h, 7, '#aeb2b1', [a.x + (b.x - a.x) * f, h / 2 - 3, a.z + (b.z - a.z) * f], [0, turn, 0]);
    }
  }
  for (const [x, z] of [[-122.3585, 37.8153]].map(([a, b]) => { const q = at(a, b); return [q.x, q.z]; })) {
    const next = road[2], dir = Math.hypot(next.x - x, next.z - z);
    for (const s of [-1, 1]) for (let d = 60; d <= 360; d += 50) {   // fan of cables
      const X = s * (next.x - x) / dir * d * (s < 0 ? 0.5 : 1), Z = s * (next.z - z) / dir * d * (s < 0 ? 0.5 : 1), y0 = 50 * k, y1 = 150 * k, L = Math.hypot(X, Z, y1 - y0);
      p.add(new THREE.BoxGeometry(1.1, 1.1, L).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(X, y0 - y1, Z).normalize())),
        '#f4f5f2', { at: [x + X / 2, (y0 + y1) / 2, z + Z / 2] });
    }
  }
  return new THREE.Mesh(p.build(), solidMaterial());
}

// One suspension span from tower a to tower b, with side spans and a stretch of road beyond.
function suspension(out, a, b, { side, deck, top, run, color, dark, braces }) {
  const span = Math.hypot(b.x - a.x, b.z - a.z), p = new Parts(), z = (t) => -t;  // built along -z, then turned
  for (const t of [0, span]) {
    for (const x of [-15, 15]) p.box(9, top, 13, color, [x, top / 2, z(t)]);
    for (let i = 0; i < braces; i++) p.box(30, top * 0.05, 9, color, [0, top * (0.975 - i * 0.16), z(t)]);
    p.box(56, 16, 38, '#b9ada0', [0, 5, z(t)]);
  }
  const length = span + side * 2 + run * 2;
  p.box(28, 9, length, dark, [0, deck - 4, z(span / 2)]);
  p.box(23, 1.5, length, '#6a5f5e', [0, deck + 1.2, z(span / 2)]);
  const cable = (t) => t < 0 ? deck + (top - deck) * (1 + t / side) ** 1.15
    : t > span ? deck + (top - deck) * (1 - (t - span) / side) ** 1.15 : deck + 6 + (top - deck - 6) * (2 * t / span - 1) ** 2;
  const marks = [];
  for (let i = 0; i < 8; i++) marks.push(-side + side * i / 8);
  for (let i = 0; i <= 36; i++) marks.push(span * i / 36);
  for (let i = 1; i <= 8; i++) marks.push(span + side * i / 8);
  for (const x of [-15, 15]) for (let i = 0; i + 1 < marks.length; i++) {
    const t0 = marks[i], t1 = marks[i + 1], y0 = cable(t0), y1 = cable(t1);
    p.box(3.2, 3.2, Math.hypot(t1 - t0, y1 - y0), color, [x, (y0 + y1) / 2, z((t0 + t1) / 2)], [Math.atan2(y1 - y0, t1 - t0), 0, 0]);
    if (y1 - deck > 12) p.box(0.9, y1 - deck, 0.9, dark, [x, (y1 + deck) / 2, z(t1)]);
  }
  const m = new THREE.Matrix4().makeRotationY(Math.atan2(a.x - b.x, a.z - b.z)).setPosition(a.x, 0, a.z), v = new THREE.Vector3();
  for (let i = 0; i < p.pos.length; i += 3) {
    v.fromArray(p.pos, i).applyMatrix4(m).toArray(p.pos, i);
    v.fromArray(p.nor, i).transformDirection(m).toArray(p.nor, i);
  }
  for (const k of ['pos', 'nor', 'col']) for (const q of p[k]) out[k].push(q);
}

export { SUN };
