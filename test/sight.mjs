// Crest sight, pitched rays, the blind-speed score, and the handbrake.
import { buildTrack } from '../src/track.js';
import { roadSight, castPitchRays, sightSpeed } from '../src/sight.js';
import { Sim, defaults, HAND_ON, DT } from '../src/sim.js';

let failed = 0;
const check = (cond, msg) => { console.log(`${cond ? 'ok ' : 'FAIL'}  ${msg}`); if (!cond) failed++; };

// ---- a flat road stays visible; a crest does not --------------------------
{
  const flat = buildTrack({ seed: 1, hills: 0, points: 10, radius: 160, width: 12 });
  let minS = Infinity;
  for (let i = 0; i < flat.n; i++) minS = Math.min(minS, roadSight(flat, i, 200));
  check(minS > 160, `flat road stays in sight (${minS.toFixed(0)} m)`);

  const hilly = buildTrack({ seed: 7, hills: 8, points: 14, radius: 200, width: 12, twist: 0.5 });
  let crestI = 0, crestV = 0, openI = 0, openS = 0, crestS = Infinity;
  for (let i = 0; i < hilly.n; i++) {
    if (hilly.curvV[i] < crestV) { crestV = hilly.curvV[i]; crestI = i; }
    const s = roadSight(hilly, i, 200);
    if (s > openS) { openS = s; openI = i; }
    if (s < crestS) crestS = s;
  }
  const atCrest = roadSight(hilly, crestI, 200);
  check(atCrest < 90 && atCrest < openS * 0.7, `a crest hides the road (${atCrest.toFixed(0)} m, open road ${openS.toFixed(0)} m, shortest ${crestS.toFixed(0)} m)`);

  const head = (T, i) => Math.atan2(T.tx[i], T.tz[i]);
  const openRays = castPitchRays(hilly, openI, hilly.cx[openI], hilly.cz[openI], head(hilly, openI), 200, openS);
  check(openRays[0] < openRays[2] * 0.5, `looking down meets the road (${openRays[0].toFixed(0)} m) before a level gaze (${openRays[2].toFixed(0)} m)`);
  const crestRays = castPitchRays(hilly, crestI, hilly.cx[crestI], hilly.cz[crestI], head(hilly, crestI), 200, atCrest);
  check(crestRays[2] <= atCrest + 4, `level gaze stops where the crest hides the road (${crestRays[2].toFixed(0)} m)`);

  const vNear = sightSpeed(defaults, 18) * 3.6;
  const vFar = sightSpeed(defaults, 120) * 3.6;
  check(vNear < 80 && vFar > 140, `stopping speed follows the view (${vNear.toFixed(0)} km/h at 18 m, ${vFar.toFixed(0)} km/h at 120 m)`);
}

// ---- the sim exposes the same numbers, and the brain can read them --------
{
  const sim = new Sim({ ...defaults, population: 4 });
  check(sim.inputs.some((s) => s.label === 'sight' && s.loud && !s.quiet), 'sight is on by default and at full strength');
  check(sim.inputs.some((s) => s.label === 'pitch') && sim.inputs.some((s) => s.label === 'vertical') && sim.inputs.some((s) => s.label === 'crest ahead'), 'pitch, vertical speed and the crest ahead are inputs');
  const car = sim.cars[0];
  sim.sense(car);
  check(car.sight > 5 && car.sight <= defaults.sensorRange, `the car reads a sight distance (${car.sight.toFixed(0)} m)`);
  check(car.pitchRays.length === 5 && car.pitchRays[0] <= car.pitchRays[2], `down gaze is no longer than level (${car.pitchRays[0].toFixed(0)} vs ${car.pitchRays[2].toFixed(0)} m)`);

  // Park on the shortest horizon and check the sense shrinks.
  let blind = 0, blindS = Infinity;
  for (let i = 0; i < sim.track.n; i++) if (sim.horizon[i] < blindS) { blindS = sim.horizon[i]; blind = i; }
  car.seg = blind; car.x = sim.track.cx[blind]; car.y = sim.track.cy[blind]; car.z = sim.track.cz[blind];
  car.h = Math.atan2(sim.track.tx[blind], sim.track.tz[blind]);
  sim.sense(car);
  check(car.sight < 80, `on a crest the car can see ${car.sight.toFixed(0)} m`);
  const off = new Sim({ ...defaults, population: 2, senseSight: false });
  check(!off.inputs.some((s) => s.label === 'sight'), 'switching the sense off removes it from the brain');
  check(off.cars[0].brain.sizes[0] < sim.cars[0].brain.sizes[0], 'the brain is smaller without the sight inputs');
}

// ---- blind speed and an idle handbrake are worth less ----------------------
{
  const sim = new Sim({ ...defaults, population: 2, sightWeight: 1, handWeight: 0.55 });
  const a = sim.cars[0], b = sim.cars[1];
  a.prog = b.prog = 80;
  a.time = b.time = 20;
  a.gearSum = b.gearSum = 20;
  const full = sim.fitness(a);
  b.blindSum = 10;
  const blind = sim.fitness(b);
  check(blind < full * 0.65, `too fast for the view scores less (${blind.toFixed(0)} vs ${full.toFixed(0)})`);
  b.blindSum = 0;
  b.handIdle = 16;
  const held = sim.fitness(b);
  check(held < full * 0.7, `an idle handbrake scores less (${held.toFixed(0)} vs ${full.toFixed(0)})`);
}

// ---- the lever stays down unless the brain clearly pulls it ----------------
{
  check(HAND_ON >= 0.55, `handbrake threshold is ${HAND_ON}, above a resting output`);
  const sim = new Sim({ ...defaults, population: 2 });
  const released = sim.cars[0], pulled = sim.cars[1];
  released.brain = { forward: () => Float32Array.from([0, 0.95, 0, 0.45]) };
  pulled.brain = { forward: () => Float32Array.from([0, 0.95, 0, 0.95]) };
  for (let n = 0; n < 90; n++) { sim.drive(released); sim.drive(pulled); }
  check(released.hand < 0.02, `output 0.45 leaves the lever down (${released.hand.toFixed(3)})`);
  check(pulled.hand > 0.5, `output 0.95 pulls it (${pulled.hand.toFixed(2)})`);
  check(released.vx > pulled.vx + 3, `a locked rear loses drive (${(released.vx * 3.6).toFixed(0)} vs ${(pulled.vx * 3.6).toFixed(0)} km/h)`);
}

// ---- a saved brain from a different input set is refused, settings stay ----
{
  const sim = new Sim({ ...defaults, population: 4, power: 160 });
  sim.gen = 9;
  const snap = JSON.parse(JSON.stringify(sim.snapshot()));
  const next = new Sim({ ...defaults, population: 4, power: 160, senseSight: false });
  const kept = next.cfg.power;
  check(next.restore(snap) === 'mismatch' && next.gen === 1, 'a brain built with sight inputs does not load into a brain without them');
  check(next.cfg.power === kept && next.cars.length === 4, 'the refusal leaves the settings and the fresh population in place');
  const again = new Sim({ ...defaults, population: 4, power: 160 });
  check(again.restore(snap) === 'ok' && again.gen === 9, 'a matching brain still restores');
}

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('sight OK');
