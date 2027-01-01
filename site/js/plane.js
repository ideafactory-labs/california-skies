// An original little touring plane: cream and poppy orange, high wing, big friendly nose.
import * as THREE from '../vendor/three/three.module.js';
import { solidMaterial, Parts } from './look.js';

export function buildPlane() {
  const cream = '#f6ead2', poppy = '#ee6a2c', navy = '#27435a', glass = '#7fb2c4', p = new Parts();
  const body = [[0, -5.6], [0.45, -5.4], [0.98, -4.5], [1.18, -3.0], [1.22, -1.0], [1.05, 1.0], [0.62, 3.6], [0.28, 5.9], [0, 6.1]]
    .map(([r, z]) => new THREE.Vector2(r, z));
  p.add(new THREE.LatheGeometry(body, 10), cream, { turn: [Math.PI / 2, 0, 0], scale: [1, 1, 1.12] });
  p.add(new THREE.CylinderGeometry(1.02, 1.21, 1.0, 10), poppy, { at: [0, 0, -4.15], turn: [-Math.PI / 2, 0, 0], scale: [1, 1, 1.14] });
  p.add(new THREE.ConeGeometry(0.42, 0.9, 8), navy, { at: [0, 0, -5.95], turn: [-Math.PI / 2, 0, 0] });
  p.box(1.72, 1.0, 2.7, glass, [0, 1.25, -1.2], [-0.06, 0, 0]);                       // cabin
  p.box(1.8, 0.16, 2.9, cream, [0, 1.80, -1.1]);
  for (const s of [-1, 1]) {
    p.box(6.9, 0.24, 2.0, poppy, [s * 3.5, 2.02 + 0.14, -1.25], [0, 0, s * 0.045]);    // wings
    p.box(1.5, 0.26, 1.9, cream, [s * 7.45, 2.35, -1.25], [0, 0, s * 0.045]);
    p.box(0.14, 2.9, 0.34, navy, [s * 2.2, 0.85, -1.3], [0, 0, -s * 1.02]);            // struts
    p.box(2.5, 0.16, 1.25, poppy, [s * 1.35, 0.35, 5.2]);                              // tail
    p.box(0.16, 1.1, 0.3, navy, [s * 0.95, -1.35, -2.1], [0, 0, s * 0.45]);            // wheels
    p.add(new THREE.CylinderGeometry(0.46, 0.46, 0.34, 10), navy, { at: [s * 1.25, -1.9, -2.1], turn: [0, 0, Math.PI / 2] });
  }
  p.box(0.18, 2.1, 1.35, poppy, [0, 1.35, 5.35], [-0.22, 0, 0]);
  p.box(0.2, 0.5, 1.2, cream, [0, 2.3, 5.55], [-0.22, 0, 0]);
  const craft = new THREE.Group();
  craft.add(new THREE.Mesh(p.build(), solidMaterial({ side: THREE.DoubleSide })));
  const blades = new THREE.Mesh(new Parts().box(0.3, 4.4, 0.08, navy, [0, 0, 0]).build(), solidMaterial({ side: THREE.DoubleSide }));
  blades.position.z = -5.75;
  const disc = new THREE.Mesh(new THREE.CircleGeometry(2.25, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff2dd, transparent: true, opacity: 0.13, side: THREE.DoubleSide, depthWrite: false }));
  disc.position.z = -5.78;
  craft.add(blades, disc);
  craft.rotation.order = 'YXZ';
  craft.spin = (a) => { blades.rotation.z = a; };
  return craft;
}
