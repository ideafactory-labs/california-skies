// Deterministic, assisted flight model. Pure functions: no DOM, no randomness, no drawing.
// World: x east, y up, z south (metres, seconds). Angles in radians; heading 0 is north,
// growing clockwise. Arcade-fast on purpose: the next place should be under a minute away.
export const P = {
  idleSpeed: 130, cruise: 250, maxSpeed: 340, boostSpeed: 500, topSpeed: 560, stallSpeed: 110,
  maxBank: 1.1, maxPitch: 0.62, rollRate: 2.8, pitchRate: 2.2, turnRate: 0.62,
  slopeAccel: 62, throttleRate: 0.6, boostRate: 1.5,
  crashRadius: 3, ceiling: 4600, lookAhead: 1.7, clearance: 55, lift: 16,
};
// Throttle that holds cruise speed.
export const CRUISE_THROTTLE = (P.cruise - P.idleSpeed) / (P.maxSpeed - P.idleSpeed);

export function newPlane(x = 0, y = 900, z = 0, heading = 0) {
  return { x, y, z, heading, pitch: 0, bank: 0, speed: P.cruise, crashed: false, stalled: false };
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (rate, dt) => 1 - Math.exp(-rate * dt);

// input: { roll -1..1, pitch -1..1 (up is +), throttle 0..1, boost bool, assist bool }.
// terrain: (x, z) => height of the surface, water included.
export function step(s, input, dt, terrain = () => 0) {
  if (s.crashed) return s;
  const roll = clamp(input.roll || 0, -1, 1);
  const pull = clamp(input.pitch || 0, -1, 1);
  const throttle = clamp(input.throttle ?? CRUISE_THROTTLE, 0, 1);

  // With no input, bank and pitch ease back to level; input sets what they ease toward.
  let pitchGoal = pull * P.maxPitch;
  if (input.assist !== false && pull > -0.5) {
    // Helping hand: if the ground ahead is about to be too close, raise the nose.
    const d = s.speed * P.lookAhead, sx = Math.sin(s.heading), cz = -Math.cos(s.heading);
    let need = -Infinity;
    for (const f of [0.35, 0.7, 1]) {
      const rise = terrain(s.x + sx * d * f, s.z + cz * d * f) + P.clearance - s.y;
      need = Math.max(need, Math.atan2(rise, d * f));
    }
    if (need > pitchGoal) pitchGoal = Math.min(need, P.maxPitch);
  }
  if (s.y > P.ceiling) pitchGoal = Math.min(pitchGoal, -0.08);
  s.stalled = s.speed < P.stallSpeed;
  if (s.stalled) pitchGoal = -0.35;  // the nose drops by itself until speed returns
  s.bank += (roll * P.maxBank - s.bank) * ease(P.rollRate, dt);
  s.pitch += (pitchGoal - s.pitch) * ease(P.pitchRate, dt);

  // Speed eases toward the throttle setting; diving gains it and climbing costs it.
  const goal = input.boost ? P.boostSpeed : P.idleSpeed + throttle * (P.maxSpeed - P.idleSpeed);
  s.speed += (goal - s.speed) * ease(input.boost ? P.boostRate : P.throttleRate, dt)
    - Math.sin(s.pitch) * P.slopeAccel * dt;
  s.speed = clamp(s.speed, 60, P.topSpeed);

  s.heading += Math.sin(s.bank) * P.turnRate * Math.pow(P.cruise / Math.max(s.speed, 160), 0.35) * dt;
  s.heading = Math.atan2(Math.sin(s.heading), Math.cos(s.heading));

  // Ridge lift: the sea breeze blows from the west and is pushed up by windward slopes.
  let up = 0;
  const above = s.y - terrain(s.x, s.z);
  if (above < 380) {
    const rise = (terrain(s.x + 90, s.z) - terrain(s.x - 90, s.z)) / 180;
    up = clamp(rise, 0, 0.6) * P.lift * (1 - Math.max(above, 0) / 380);
  }

  // Move in short hops so that nothing thin can be skipped over at any speed.
  const cp = Math.cos(s.pitch), dist = s.speed * dt;
  const n = Math.max(1, Math.ceil(dist / 2));
  const dx = Math.sin(s.heading) * cp * dist / n, dz = -Math.cos(s.heading) * cp * dist / n;
  const dy = (Math.sin(s.pitch) * dist + up * dt) / n;
  for (let i = 0; i < n; i++) {
    s.x += dx; s.y += dy; s.z += dz;
    if (s.y <= terrain(s.x, s.z) + P.crashRadius) { s.crashed = true; break; }
  }
  return s;
}

// A state to resume from after a crash: back along the path, level, and high enough to
// clear everything in the next few seconds of straight flight.
export function respawn(from, terrain) {
  const s = newPlane(from.x, from.y, from.z, from.heading);
  let top = terrain(s.x, s.z);
  for (let d = 0; d <= 5000; d += 100) {
    top = Math.max(top, terrain(s.x + Math.sin(s.heading) * d, s.z - Math.cos(s.heading) * d));
  }
  s.y = Math.min(Math.max(from.y, top + 180), P.ceiling);
  return s;
}
