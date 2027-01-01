// The shared look: one sun, one sky and one haze, used by every material so that hills,
// water, sky and the plane belong to the same golden-hour picture. Colours are authored
// directly in display space; nothing is photographic.
import * as THREE from '../vendor/three/three.module.js';

export const SUN = new THREE.Vector3(-0.93, 0.27, 0.25).normalize();  // low in the west-southwest

export const shared = {
  uSun: { value: SUN },
  uTime: { value: 0 },
  uCam: { value: new THREE.Vector3() },
};

export const ATMOSPHERE = /* glsl */`
  uniform vec3 uSun, uCam;
  uniform float uTime;
  vec3 skyColor(vec3 d) {
    float up = clamp(d.y, 0.0, 1.0), s = max(dot(d, uSun), 0.0);
    float west = 0.5 + 0.5 * dot(normalize(d.xz + 1e-5), normalize(uSun.xz));
    vec3 low = mix(vec3(0.86, 0.74, 0.76), vec3(1.0, 0.77, 0.50), west * west);
    vec3 mid = mix(vec3(0.56, 0.70, 0.84), vec3(0.72, 0.76, 0.78), west);
    vec3 c = mix(low, mid, smoothstep(0.0, 0.22, up));
    c = mix(c, vec3(0.20, 0.42, 0.68), smoothstep(0.12, 0.85, up));
    c += vec3(1.0, 0.62, 0.28) * (pow(s, 6.0) * 0.16 + pow(s, 60.0) * 0.30);
    return c;
  }
  vec3 haze(vec3 c, vec3 world) {
    vec3 v = world - uCam;
    float d = length(v);
    float thin = exp(-max(0.5 * (world.y + uCam.y), 0.0) / 2600.0);   // clearer high up
    float f = 1.0 - exp(-pow(d * mix(0.000016, 0.000034, thin), 1.25));
    vec3 dir = v / max(d, 1.0);
    return mix(c, skyColor(normalize(vec3(dir.x, max(dir.y, 0.015), dir.z))), clamp(f, 0.0, 1.0));
  }
  float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }`;

// Flat-shaded, vertex-coloured material for everything that is built rather than grown.
export function solidMaterial(extra = {}) {
  return new THREE.ShaderMaterial({
    uniforms: shared, ...extra,
    vertexShader: /* glsl */`
      attribute vec3 color; varying vec3 vColor, vWorld, vN;
      #ifdef USE_INSTANCING_COLOR
        // three declares instanceColor itself
      #endif
      void main() {
        vec4 p = vec4(position, 1.0); vec3 n = normal; vColor = color;
        #ifdef USE_INSTANCING
          p = instanceMatrix * p; n = mat3(instanceMatrix) * (n / vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz)));
        #endif
        #ifdef USE_INSTANCING_COLOR
          vColor *= instanceColor;
        #endif
        p = modelMatrix * p; vWorld = p.xyz; vN = normalize(mat3(modelMatrix) * n);
        gl_Position = projectionMatrix * viewMatrix * p;
      }`,
    fragmentShader: ATMOSPHERE + /* glsl */`
      varying vec3 vColor, vWorld, vN;
      void main() {
        vec3 n = normalize(vN); if (!gl_FrontFacing) n = -n;
        float sun = max(dot(n, uSun), 0.0);
        vec3 light = vec3(0.50, 0.53, 0.64) + 0.14 * n.y + vec3(0.92, 0.70, 0.42) * sun;
        gl_FragColor = vec4(haze(vColor * light, vWorld), 1.0);
      }`,
  });
}

// Small mesh builder: merges coloured parts into one geometry, one draw call.
export class Parts {
  constructor() { this.pos = []; this.nor = []; this.col = []; }
  add(geometry, color, { at = [0, 0, 0], turn = [0, 0, 0], scale = [1, 1, 1] } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(...at),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(...turn)), new THREE.Vector3(...scale)));
    g.computeVertexNormals();
    const c = new THREE.Color().setStyle(color, THREE.LinearSRGBColorSpace);
    for (let i = 0; i < g.attributes.position.count; i++) this.col.push(c.r, c.g, c.b);
    for (const v of g.attributes.position.array) this.pos.push(v);
    for (const v of g.attributes.normal.array) this.nor.push(v);
    return this;
  }
  box(w, h, d, color, at, turn) { return this.add(new THREE.BoxGeometry(w, h, d), color, { at, turn }); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}
