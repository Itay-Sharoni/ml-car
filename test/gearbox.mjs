// Gearbox, stall, racing line, and the learning-state snapshot.
// usage: node test/gearbox.mjs
import { SCHEMA } from '../src/ui.js';
import { buildTrack, racingLine } from '../src/track.js';
import {
  Sim, defaults, DT, GEARS, GEAR_RATIOS, FINAL_DRIVE, REDLINE, IDLE, STALL_RPM, CRANK_TIME,
  wheelForce, rpmAtSpeed, speedAtRpm, bestGear, bestForce, torqueShape, engineTorque,
} from '../src/sim.js';

let failed = 0;
function check(cond, msg) {
  if (!cond) { failed++; console.error('FAIL:', msg); }
  else console.log('ok', msg);
}

const W = defaults.power * 745.7;

// ---- the car is an MX-5, and the senses default to the panel in the brief ----
check(defaults.power >= 130 && defaults.power <= 180, `power ${defaults.power} hp is in 130–180`);
check(defaults.mass >= 1000 && defaults.mass <= 1100, `mass ${defaults.mass} kg is in 1000–1100`);
check(REDLINE >= 7000 && REDLINE <= 7500, `redline ${REDLINE} rpm is in 7000–7500`);
check(defaults.gearbox === 'Manual' && GEARS === 6, 'manual 6-speed');
for (const key of ['senseG', 'senseEngine', 'senseHills', 'senseBends', 'senseLane', 'senseTyres', 'senseControls']) {
  check(defaults[key] === true, `${key} defaults on`);
}
check(JSON.stringify(GEAR_RATIOS) === JSON.stringify([5.087, 2.991, 2.035, 1.594, 1.286, 1.000]), 'MX-5 ND ratios');
check(FINAL_DRIVE === 2.866, 'MX-5 ND final drive 2.866');

const lane = SCHEMA.flatMap((g) => g.items).find((it) => it.key === 'senseLane');
check(lane && /racing line/i.test(lane.hint) && !/centre line/i.test(lane.hint), 'Place on the road describes the racing line');

// Torque peaks mid-range; power (torque × rpm) peaks higher, near the top.
let peakT = 0, peakTrpm = 0, peakP = 0, peakPrpm = 0;
for (let r = 400; r <= REDLINE; r += 25) {
  const shape = torqueShape(r);
  if (shape > peakT) { peakT = shape; peakTrpm = r; }
  if (shape * r > peakP) { peakP = shape * r; peakPrpm = r; }
}
check(peakTrpm >= 3500 && peakTrpm <= 5000, `peak torque near ${peakTrpm} rpm`);
check(peakPrpm >= 6200 && peakPrpm <= REDLINE, `peak power near ${peakPrpm} rpm`);
const hp = (rpm) => engineTorque(rpm, W) * rpm * (Math.PI / 30) / 745.7;
check(Math.abs(hp(peakPrpm) - defaults.power) < 3, `peak power is ${hp(peakPrpm).toFixed(1)} hp (asked for ${defaults.power})`);

// Road speeds at the redline. 1st is short; 6th is an overdrive the engine cannot pull to the limiter.
const top = GEAR_RATIOS.map((_, g) => speedAtRpm(REDLINE, g));
console.log('redline km/h', top.map((v) => v.toFixed(1)).join(', '));
check(top[0] > 50 && top[0] < 70, `1st tops out at ${top[0].toFixed(1)} km/h`);
check(top[5] > 270 && top[5] < 330, `6th tops out at ${top[5].toFixed(1)} km/h`);
check(top.every((v, i) => i === 0 || v > top[i - 1]), 'each gear is taller than the one below');

// ---- force: 6th at low speed is useless, 1st can launch ----
check(wheelForce(0, 0, W) > 3000, `1st at 0 km/h pushes ${wheelForce(0, 0, W).toFixed(0)} N`);
check(wheelForce(5, 0, W) === 0, '6th at 0 km/h makes no force');
check(wheelForce(5, 15, W) === 0, '6th at 15 km/h is stalled (no force)');
check(rpmAtSpeed(15, 5) < STALL_RPM, `6th at 15 km/h is ${rpmAtSpeed(15, 5).toFixed(0)} rpm, under the stall`);
const f1_10 = wheelForce(0, 10, W), f2_10 = wheelForce(1, 10, W);
check(f2_10 < f1_10 * 0.08, `2nd at 10 km/h is lugging (${f2_10.toFixed(0)} N vs 1st ${f1_10.toFixed(0)} N)`);
const gearOk = (have, bestF) => { const ratio = bestF > 1 ? Math.max(0, Math.min(1, have / bestF)) : 1; return ratio * ratio * 2 - 1; };
for (const kmh of [30, 50, 80, 120]) {
  const best = bestGear(kmh, W), bestF = bestForce(kmh, W), sixth = wheelForce(5, kmh, W);
  const ok6 = gearOk(sixth, bestF);
  check(best !== 5 && ok6 < -0.4, `${kmh} km/h: best is gear ${best + 1}, 6th has ${(100 * sixth / bestF).toFixed(0)}% of the push (score ${ok6.toFixed(2)})`);
}
check(gearOk(bestForce(100, W), bestForce(100, W)) > 0.95, 'the best gear scores essentially +1');
check(bestGear(0, W) === 0, 'the only gear that can launch is 1st');

// A downshift that would pass the redline is refused. A downshift at a crawl is not.
{
  const sim = new Sim({ ...defaults, population: 4 });
  const car = sim.cars[0];
  car.gear = 3;
  car.vx = speedAtRpm(REDLINE + 50, 1) / 3.6; // 2nd would be over the redline
  car.shiftT = 0;
  sim.shift(car, -1);
  check(car.gear === 3, 'downshift that would over-rev is refused');
  car.vx = 5 / 3.6;
  car.shiftT = 0;
  sim.shift(car, -1);
  check(car.gear === 2, 'downshift at a crawl is allowed');
}

// ---- 1st never stalls, even held at a dead stop. 2nd dies immediately. ----
{
  const sim = new Sim({ ...defaults, population: 4, revLimit: 0 });
  const car = sim.cars[0];
  const steps = Math.round(2 / DT);
  for (let i = 0; i < steps; i++) sim.move(car, 0, 0, DT);
  check(!car.engineOut && car.stalls === 0 && car.rpm >= IDLE, `1st at a stop for 2 s stays alive at ${car.rpm.toFixed(0)} rpm`);
  car.gear = 2; car.shiftT = 0; car.engineOut = false; car.vx = 0; car.v = 0;
  sim.move(car, 0, 1, DT);
  check(car.engineOut && car.stalls === 1 && car.rpm === 0, '2nd at a stop stalls on the first step and makes no revs');
  const vStall = car.vx;
  for (let i = 0; i < Math.round(1.5 / DT); i++) sim.move(car, 0, 1, DT);
  check(car.engineOut && car.vx < 1, `full throttle in a stalled 2nd does not pull away (${(car.vx * 3.6).toFixed(1)} km/h, was ${(vStall * 3.6).toFixed(1)})`);
  // Recovery is 1st plus a crank. Sitting in 2nd never clears it.
  car.gear = 1; car.shiftT = 0;
  const half = Math.round((CRANK_TIME * 0.5) / DT);
  for (let i = 0; i < half; i++) sim.move(car, 0, 1, DT);
  check(car.engineOut && car.rpm > 0 && car.rpm < IDLE, `starter is cranking in 1st (${car.rpm.toFixed(0)} rpm) and not driving yet`);
  for (let i = 0; i < Math.round((CRANK_TIME + 1.2) / DT); i++) sim.move(car, 0, 1, DT);
  check(!car.engineOut && car.vx > 3, `after the crank, 1st pulls away (${(car.vx * 3.6).toFixed(1)} km/h)`);
}

// ---- 6th at a crawl stalls and stays stalled; 1st from rest accelerates hard ----
{
  const sim = new Sim({ ...defaults, population: 4, revLimit: 0 });
  const sixth = sim.cars[0];
  sixth.gear = 6; sixth.shiftT = 0; sixth.vx = 10 / 3.6; sixth.v = sixth.vx;
  for (let i = 0; i < Math.round(3 / DT); i++) sim.move(sixth, 0, 1, DT);
  check(sixth.engineOut && sixth.vx * 3.6 < 20, `6th at 10 km/h stalls and does not run away (${(sixth.vx * 3.6).toFixed(1)} km/h)`);
  // gear score while stalled is the bottom of the range
  check(sixth.gearOk < -0.9, `stalled gear score is ${sixth.gearOk.toFixed(2)}`);

  const first = sim.cars[1];
  for (let i = 0; i < Math.round(4 / DT); i++) sim.move(first, 0, 1, DT);
  check(!first.engineOut && first.stalls === 0 && first.v * 3.6 > 55, `1st from rest reaches ${(first.v * 3.6).toFixed(1)} km/h in 4 s without stalling`);
}

// ---- shifting into the best gear pulls away; dumping it in 6th does not ----
function openLoop(mode, seconds) {
  const sim = new Sim({ ...defaults, population: 2, revLimit: 0, minPace: 0 });
  const car = sim.cars[0];
  const n = Math.round(seconds / DT);
  for (let i = 0; i < n; i++) {
    if (mode === 'sixth' && car.gear < 6 && car.shiftT <= 0) sim.shift(car, 1);
    if (mode === 'best' && car.shiftT <= 0) {
      const want = bestGear(Math.max(0, car.vx) * 3.6, W) + 1;
      if (want !== car.gear) sim.shift(car, want > car.gear ? 1 : -1);
    }
    sim.move(car, 0, 1, DT);
  }
  return car;
}
{
  const up = openLoop('best', 8);
  const topGear = openLoop('sixth', 8);
  console.log(`open loop 8 s: best-gear ${(up.v * 3.6).toFixed(0)} km/h in gear ${up.gear}, engine ${up.engineOut ? 'stalled' : 'running'} | always-upshift ${(topGear.v * 3.6).toFixed(0)} km/h gear ${topGear.gear} ${topGear.engineOut ? 'stalled' : 'running'}`);
  check(!up.engineOut && up.v * 3.6 > 90, 'following the best gear is still accelerating after 8 s');
  check(topGear.engineOut || topGear.v < up.v * 0.5, 'walking the shifter straight to 6th is much slower');
}

// ---- racing line: inside the road, shorter than the centre, and what the sense reads ----
{
  const track = buildTrack({ seed: defaults.trackSeed, points: defaults.trackPoints, twist: defaults.trackTwist, width: defaults.trackWidth, radius: defaults.trackSize, hills: defaults.trackHills });
  const line = racingLine(track);
  let maxOff = 0, inside = true;
  for (let i = 0; i < track.n; i++) {
    if (Math.abs(line.off[i]) > line.limit + 1e-6) inside = false;
    maxOff = Math.max(maxOff, Math.abs(line.off[i]));
  }
  check(inside, 'racing line stays inside the road margin');
  check(line.length < track.length * 0.995, `racing line is shorter than the centre (${line.length.toFixed(0)} m vs ${track.length.toFixed(0)} m)`);
  check(maxOff > 1.5, `racing line uses the width (max offset ${maxOff.toFixed(1)} m)`);
  const sim = new Sim({ ...defaults, population: 4 });
  const car = sim.cars[0];
  sim.move(car, 0, 1, DT);
  check(Number.isFinite(car.lineOff) && Number.isFinite(car.lineYaw), 'place-on-the-road reads offset and angle from the line');
  // Park the car on the centreline sample and check the sense is the line's offset, not zero just because the centre is zero.
  const i = car.seg;
  car.side = 0;
  car.lineOff = 0 - sim.line.off[i];
  const sense = sim.inputs.find((s) => s.label === 'line');
  check(sense && Math.abs(sense.read(car, sim) - car.lineOff / sim.track.hw) < 1e-6, 'line input is the offset from the racing line');
}

// ---- snapshot round-trip keeps generation and brains; a wrong shape does not ----
{
  const sim = new Sim({ ...defaults, population: 6 });
  sim.gen = 7;
  sim.records.bestFitness = 1234;
  sim.records.bestLap = 48.5;
  sim.records.lap = true;
  sim.history.push({ gen: 6, best: 100, avg: 50, laps: 0, finished: 0, bestTime: Infinity, par: sim.par.total, gear: 0.2, gears: [1, 0, 0, 0, 0, 0], bestLap: Infinity });
  const snap = JSON.parse(JSON.stringify(sim.snapshot()));
  const sim2 = new Sim({ ...defaults, population: 6 });
  check(sim2.restore(snap) === 'ok', 'restore accepts a matching population');
  check(sim2.gen === 7 && sim2.records.bestFitness === 1234 && sim2.records.bestLap === 48.5, 'generation, fitness and best lap come back');
  check(sim2.records.lap === true, 'lap record comes back');
  check(sim2.cars.length === 6 && sim2.cars[0].brain.w.length === sim.cars[0].brain.w.length, 'population size matches');
  check(sim2.cars[3].brain.w[10] === snap.brains[3][10], 'a saved weight survived the round trip');
  check(!Number.isFinite(sim2.history[0].bestTime), 'a missing race time comes back as "no time yet", not as zero');
  snap.brains[0] = snap.brains[0].slice(0, 4);
  const sim3 = new Sim({ ...defaults, population: 6 });
  check(sim3.restore(snap) === 'mismatch' && sim3.gen === 1, 'a brain from a different input set is refused and the fresh run stays at generation 1');
}

if (failed) { console.error(`${failed} failed`); process.exit(1); }
console.log('gearbox OK');
