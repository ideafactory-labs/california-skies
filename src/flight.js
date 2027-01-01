// Deterministic, assisted flight model. Pure functions, no DOM, no randomness.
// World: x east, y up, z south (metres). Angles in radians.
export const P = {
  gravity: 9.81, minSpeed: 22, maxSpeed: 70, cruise: 40,
  stallSpeed: 26, maxBank: 0.9, maxPitch: 0.6,
  levelRate: 1.2, turnGain: 0.9, crashRadius: 1,
};

export function newPlane(x = 0, y = 600, z = 0) {
  return { x, y, z, heading: 0, pitch: 0, bank: 0, speed: P.cruise, crashed: false };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// input: { roll: -1..1, pitch: -1..1, throttle: 0..1 }. terrain: (x,z)=>height.
export function step(s, input, dt, terrain = () => 0) {
  if (s.crashed) return s;
  const roll = clamp(input.roll || 0, -1, 1);
  const pitchIn = clamp(input.pitch || 0, -1, 1);
  const thr = clamp(input.throttle ?? 0.5, 0, 1);

  // Assist: bank and pitch relax toward level when no input; input sets a target.
  s.bank += clamp(roll * P.maxBank - s.bank, -P.levelRate * dt, P.levelRate * dt);
  s.pitch += clamp(pitchIn * P.maxPitch - s.pitch, -P.levelRate * dt, P.levelRate * dt);

  // Speed: throttle vs. drag; climbing costs speed, diving gains it.
  const target = P.minSpeed + thr * (P.maxSpeed - P.minSpeed);
  s.speed += (target - s.speed) * 0.5 * dt - Math.sin(s.pitch) * P.gravity * dt;

  // Stall: below stall speed the nose drops regardless of input (auto-recovery).
  if (s.speed < P.stallSpeed) {
    s.pitch = Math.max(s.pitch - 1.5 * dt, -0.5);
    s.speed += -Math.sin(s.pitch) * P.gravity * dt * 2;
  }
  s.speed = clamp(s.speed, 0, P.maxSpeed);

  s.heading += Math.tan(s.bank) * P.turnGain * P.gravity / Math.max(s.speed, P.minSpeed) * dt;
  const cp = Math.cos(s.pitch);
  const dx = Math.sin(s.heading) * cp, dz = -Math.cos(s.heading) * cp, dy = Math.sin(s.pitch);
  // Sub-step so fast movement cannot tunnel through terrain.
  const dist = s.speed * dt;
  const n = Math.max(1, Math.ceil(dist / 2));
  for (let i = 0; i < n; i++) {
    s.x += dx * dist / n; s.y += dy * dist / n; s.z += dz * dist / n;
    if (s.y <= terrain(s.x, s.z) + P.crashRadius) { s.crashed = true; break; }
  }
  return s;
}
