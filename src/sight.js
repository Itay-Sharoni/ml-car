// What a driver can actually see of a hilly road.
// The edge rays in sim.js are flat: they look through crests. These helpers
// measure the road surface itself — how far it stays in sight, and where a
// pitched gaze from the nose meets it.

export const EYE = 1.15; // metres above the road, about a hood-view eye line
// Negative looks down at the road, positive looks up. Radians.
export const PITCH_RAYS = [-0.22, -0.11, 0, 0.09, 0.18];

// How far the slope can fall from the brow ahead before the road has left the
// view. These hills are legal (about 11% at most), so a pure line-of-sight test
// still shows ~100 m over a crest — a driver looking along the nose loses the
// road much sooner, as it drops away over the brow and into the next dip.
const BROW = 0.04;

// Metres of road surface still in view from this segment. The shorter of:
//  - the brow, where the slope ahead has fallen away from the steepest bit between here and there
//  - a true occlusion, where a nearer point sits above the line of sight
export function roadSight(track, seg, range) {
  const T = track, N = T.n, ds = T.segLen;
  const steps = Math.min(N - 3, Math.ceil(range / ds));
  const eyeY = T.cy[seg] + EYE;
  let maxAng = -Infinity, peak = T.slope[seg];
  for (let s = 1; s <= steps; s++) {
    const i = (seg + s) % N;
    const dist = s * ds;
    const sl = T.slope[i];
    if (sl > peak) peak = sl;
    if (s > 4 && sl < peak - BROW) return dist;
    const ang = Math.atan2(T.cy[i] - eyeY, dist);
    if (s > 2 && ang < maxAng - 0.02) return Math.max(ds, (s - 1) * ds);
    if (ang > maxAng) maxAng = ang;
  }
  return range;
}

// How far the slope falls over the next `dist` metres, from its high point to
// the end of the window. Positive means the road drops away: a crest, or the
// entry to a dip. Zero means it is still climbing or holding its grade.
export function crestAhead(track, seg, dist) {
  const T = track, N = T.n;
  const steps = Math.min(N - 1, Math.max(1, Math.round(dist / T.segLen)));
  let peak = T.slope[seg], end = peak;
  for (let s = 1; s <= steps; s++) {
    const sl = T.slope[(seg + s) % N];
    if (sl > peak) peak = sl;
    end = sl;
  }
  return Math.max(0, peak - end);
}

export function horizonMap(track, range) {
  const out = new Float32Array(track.n);
  for (let i = 0; i < track.n; i++) out[i] = roadSight(track, i, range);
  return out;
}

export function crestMap(track, dist) {
  const out = new Float32Array(track.n);
  for (let i = 0; i < track.n; i++) out[i] = crestAhead(track, i, dist);
  return out;
}

// Distance along each pitched gaze until it meets the road, leaves the road,
// or reaches the sight horizon — whichever comes first.
export function castPitchRays(track, seg, x, z, heading, range, sight) {
  const T = track, N = T.n;
  const step = Math.max(T.segLen * 2, 3);
  const eyeY = T.cy[seg] + EYE;
  const sinH = Math.sin(heading), cosH = Math.cos(heading);
  const cap = Math.min(range, sight);
  const out = new Float32Array(PITCH_RAYS.length);
  const side = (T.hw + 6) * (T.hw + 6);
  for (let k = 0; k < PITCH_RAYS.length; k++) {
    const pitch = PITCH_RAYS[k];
    const cosp = Math.cos(pitch), sinp = Math.sin(pitch);
    let hint = seg, hit = cap;
    for (let dist = step; dist <= cap; dist += step) {
      const px = x + sinH * cosp * dist;
      const pz = z + cosH * cosp * dist;
      const py = eyeY + sinp * dist;
      let best = hint, bestD = Infinity;
      for (let j = -4; j <= 8; j++) {
        const i = (hint + j + N) % N;
        const dx = px - T.cx[i], dz = pz - T.cz[i];
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
      hint = best;
      if (bestD > side || py <= T.cy[best] + 0.08) { hit = dist; break; }
    }
    out[k] = hit;
  }
  return out;
}

// Fastest speed (m/s) that can still stop inside the visible distance.
// Uses the weaker of the brakes and the tyres, with a margin so "just barely"
// is already too fast.
export function sightSpeed(cfg, sight) {
  const a = Math.min(cfg.brake, cfg.grip) * cfg.gravity * 0.75;
  return Math.sqrt(2 * a * Math.max(6, sight));
}
