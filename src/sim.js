// The simulation: sports-car physics, distance sensors, fitness scoring and the
// genetic algorithm. No rendering in here, so it also runs headless in Node.
import { Brain } from './brain.js';
import { buildTrack, racingLine } from './track.js';
import { EYE, PITCH_RAYS, horizonMap, crestMap, castPitchRays, sightSpeed } from './sight.js';

export { PITCH_RAYS, EYE, sightSpeed };

export const DT = 1 / 60;
const SUBSTEPS = 2;

// Car geometry (metres). Mass, power, grip etc. are tunable in cfg.
const WB = 2.6, CG_A = 1.3, CG_B = 1.3, CG_H = 0.46; // wheelbase, CG->front axle, CG->rear axle, CG height
const TIRE_B = 12;        // tyre stiffness: grip peaks at roughly 8 degrees of slip
const PEDAL_RATE = 8;     // how fast the pedals can move
export const SPEED_REF = 70; // m/s used to normalise the speed input
const G0 = 9.81;              // one "g"
const SLIP_PEAK = 0.144;      // slip angle (rad) where a tyre grips best
const LOOK_NEAR = 40, LOOK_FAR = 100; // how far ahead (m) the driver reads the road
// Handbrake output is tanh, so 0 is "do nothing". Below this the lever stays down.
export const HAND_ON = 0.62;

// Mazda MX-5 (ND) class drivetrain. A light car and a real 6-speed, not a
// supercar that can pull in top gear from a crawl.
//
// Gearbox: 2016+ SKYACTIV-MT ratios and final drive, 205/45R17 tyre.
//   1st 5.087, 2nd 2.991, 3rd 2.035, 4th 1.594, 5th 1.286, 6th 1.000, final 2.866.
// There is no clutch. 1st gear is the exception: below idle the clutch is
// assumed to slip, so 1st can launch from a standstill and never stalls.
// In every other gear, engine rpm is locked to road speed. Below STALL_RPM the
// engine dies, drive disappears, and it stays dead until the driver is back in
// 1st and the starter has cranked (CRANK_TIME). A high gear at low speed therefore
// has almost no push (it lugs) and then stalls outright.
//
// Torque shape follows the 2.0 SKYACTIV: peak torque in the mid range, power
// peak near 6800 rpm, falling to the 7500 rpm redline. `cfg.power` scales it,
// so "horsepower" really is peak horsepower.
export const GEAR_RATIOS = [5.087, 2.991, 2.035, 1.594, 1.286, 1.000];
export const FINAL_DRIVE = 2.866;
export const WHEEL_RADIUS = 0.308; // m, 205/45R17
export const GEARS = GEAR_RATIOS.length;
export const REDLINE = 7500, IDLE = 900, STALL_RPM = 650;
export const LUG_RPM = 2100; // below this in 2nd+, torque collapses
export const CRANK_TIME = 0.8; // seconds in 1st before a stalled engine fires
export const POWER_BAND = [3800, 7100]; // rpm where this curve is actually pulling
const DRIVE_EFF = 0.92;
const SHIFT_TIME = 0.25, SHIFT_CUT = 0.1; // a shift takes this long; drive is cut for the first part
const OVERALL = GEAR_RATIOS.map((r) => r * FINAL_DRIVE);
const CIRC = 2 * Math.PI * WHEEL_RADIUS;
const RAD_PER_RPM = Math.PI / 30;

// Relative torque. 1.0 is peak torque (~4200 rpm). Power (shape × rpm) peaks ~6800.
const TQ_RPM = [800, 1500, 2500, 3500, 4200, 5000, 6000, 6800, 7200, 7500];
const TQ_REL = [0.52, 0.70, 0.86, 0.96, 1.00, 0.97, 0.90, 0.83, 0.76, 0.68];
export function torqueShape(rpm) {
  if (!(rpm > 0)) return 0;
  if (rpm < TQ_RPM[0]) return TQ_REL[0] * (rpm / TQ_RPM[0]);
  if (rpm >= TQ_RPM[TQ_RPM.length - 1]) return TQ_REL[TQ_REL.length - 1];
  let i = 1;
  while (TQ_RPM[i] < rpm) i++;
  const t = (rpm - TQ_RPM[i - 1]) / (TQ_RPM[i] - TQ_RPM[i - 1]);
  return TQ_REL[i - 1] + (TQ_REL[i] - TQ_REL[i - 1]) * t;
}
let SHAPE_PEAK = 0; // max of shape(rpm) * rpm, so engineTorque * rpm * RAD_PER_RPM peaks at `watts`
for (let r = 250; r <= REDLINE; r += 25) SHAPE_PEAK = Math.max(SHAPE_PEAK, torqueShape(r) * r);

export function engineTorque(rpm, watts) {
  return (watts * torqueShape(rpm)) / (SHAPE_PEAK * RAD_PER_RPM);
}

// Engine rpm locked to road speed. 0 at a standstill in every gear (1st then
// reports idle to the driver — the clutch is slipping — but the raw value is 0).
export function rpmAtSpeed(kmh, gearIndex) {
  if (!(kmh > 0) || gearIndex < 0 || gearIndex >= GEARS) return 0;
  return (kmh * OVERALL[gearIndex]) / (CIRC * 0.06);
}
export function speedAtRpm(rpm, gearIndex) {
  return (rpm * CIRC * 0.06) / OVERALL[gearIndex];
}

// 1.0 in the power band. In 2nd and above, torque falls to nothing as rpm
// sinks from LUG_RPM toward the stall. 1st never lugs: the clutch keeps the
// engine at idle while the car is slower than idle speed.
export function lugFactor(gearIndex, rpm) {
  if (gearIndex <= 0) return 1;
  if (rpm >= LUG_RPM) return 1;
  if (rpm <= STALL_RPM) return 0;
  const t = (rpm - STALL_RPM) / (LUG_RPM - STALL_RPM);
  return t * t;
}

// Longitudinal push at the wheels (N) at full throttle. 0 on the rev limiter,
// 0 when this gear would be stalled, and only a trickle while lugging.
// Not clamped to the tyres: a gear that makes twice the force is twice as good,
// even if both would spin the wheels. Clamping here is what used to make 6th
// look as good as 2nd whenever the engine was strong enough to break traction.
export function wheelForce(gearIndex, kmh, watts) {
  if (gearIndex < 0 || gearIndex >= GEARS || !(watts > 0)) return 0;
  const raw = rpmAtSpeed(kmh, gearIndex);
  if (gearIndex > 0 && raw < STALL_RPM) return 0;
  if (raw > REDLINE) return 0;
  const rpm = gearIndex === 0 ? Math.max(IDLE, raw) : raw;
  const T = engineTorque(rpm, watts) * lugFactor(gearIndex, rpm);
  return (T * OVERALL[gearIndex] * DRIVE_EFF) / WHEEL_RADIUS;
}

// Compression braking (N). Strongest in a low gear near the redline. Nothing
// in 1st below idle (clutch slipping) and nothing once the engine has stalled.
export function engineBrakeForce(gearIndex, kmh, watts) {
  const raw = rpmAtSpeed(kmh, gearIndex);
  if (gearIndex <= 0 && raw < IDLE) return 0;
  if (raw <= STALL_RPM) return 0;
  const rpm = Math.min(raw, REDLINE);
  const T = engineTorque(rpm, watts) * 0.28 * (rpm / REDLINE);
  return (T * OVERALL[gearIndex] * DRIVE_EFF) / WHEEL_RADIUS;
}

// Gear index (0-based) with the most wheel force. A slightly weaker lower gear
// still wins, so "best" doesn't flicker between two near-equal ratios.
export function bestGear(kmh, watts) {
  let best = 0, bestF = -1;
  for (let g = 0; g < GEARS; g++) {
    const f = wheelForce(g, kmh, watts);
    if (f > bestF * 1.03) { bestF = f; best = g; }
  }
  return best;
}
export function bestForce(kmh, watts) {
  let bestF = 0;
  for (let g = 0; g < GEARS; g++) bestF = Math.max(bestF, wheelForce(g, kmh, watts));
  return bestF;
}

// Fraction of a run spent in each gear (index 0 = 1st). Stalled time is separate.
export function gearMix(car) {
  let sum = car.stallTime || 0;
  for (let g = 0; g < car.gearTime.length; g++) sum += car.gearTime[g];
  return Array.from(car.gearTime, (t) => (sum > 0 ? t / sum : 0));
}
const CAR_R = 1.25; // cars are discs of this radius for car-to-car contact

// Everything the driver can sense besides the distance rays. Each group can be
// switched on or off in the UI, and each input is one neuron of the brain.
//   read(car, sim) -> the number fed to the network (roughly -1..1)
//   show(car, sim) -> the same thing in human units, for the telemetry panel
//   dir            -> a left/right quantity (the panel draws left to the left)
// Sign convention everywhere: positive = left.
const deg = (rad) => { const d = Math.round(rad * 57.3); return d === 0 ? 'straight' : (d > 0 ? 'left ' : 'right ') + Math.abs(d) + '°'; };
const gs = (a) => (a / G0).toFixed(2) + ' g';
const rise = (grade, dist) => { const m = grade * dist; return (m >= 0 ? '+' : '−') + Math.abs(m).toFixed(1) + ' m'; };
export const SENSES = [
  { key: 'senseMotion', title: 'Speed & balance', inputs: [
    { label: 'speed', read: (c) => c.v / SPEED_REF, show: (c) => Math.round(c.v * 3.6) + ' km/h' },
    { label: 'slide', dir: true, read: (c) => c.vy / 8, show: (c) => (c.v > 2 ? Math.abs(Math.round(Math.atan2(c.vy, c.vx) * 57.3)) : 0) + '° drift' },
    { label: 'spin', dir: true, read: (c) => c.r / 1.5, show: (c) => Math.abs(Math.round(c.r * 57.3)) + ' °/s' },
  ] },
  { key: 'senseG', title: 'G-forces', inputs: [
    { label: 'accel g', read: (c) => c.ax / 15, show: (c) => gs(c.ax) },
    { label: 'corner g', dir: true, read: (c) => c.ay / 15, show: (c) => gs(Math.abs(c.ay)) },
    { label: 'vertical g', read: (c) => (c.gz - 1) * 2, show: (c) => c.gz.toFixed(2) + ' g' },
  ] },
  { key: 'senseEngine', title: 'Gear & revs', inputs: [
    { label: 'gear', read: (c) => c.gear / GEARS, show: (c) => (c.engineOut ? c.gear + ' stalled' : String(c.gear)) },
    { label: 'revs', read: (c) => c.rpm / REDLINE, show: (c) => Math.round(Math.min(c.rpm, REDLINE) / 100) * 100 + ' rpm' },
  ] },
  { key: 'senseHills', title: 'Depth: hills', inputs: [
    { label: 'slope', read: (c) => c.grade * 8, show: (c) => (c.grade >= 0 ? '+' : '−') + Math.abs(c.grade * 100).toFixed(0) + '%' },
    { label: `hill ${LOOK_NEAR}m`, read: (c, s) => s.look.hillN[c.seg] * 8, show: (c, s) => rise(s.look.hillN[c.seg], LOOK_NEAR) },
    { label: `hill ${LOOK_FAR}m`, read: (c, s) => s.look.hillF[c.seg] * 8, show: (c, s) => rise(s.look.hillF[c.seg], LOOK_FAR) },
  ] },
  { key: 'senseSight', title: 'Sight: crests', inputs: [
    // Full strength, like the eyes: a quiet "you are blind" is too easy to ignore.
    // The five pitched rays are drawn in the world; these four numbers are what
    // they add up to. Feeding each ray in as well made the brain large enough
    // that learning often never finished a lap.
    { label: 'sight', loud: true, read: (c, s) => c.sight / s.cfg.sensorRange, show: (c) => Math.round(c.sight) + ' m visible' },
    { label: 'pitch', read: (c) => c.pitch / 0.12, show: (c) => (c.pitch >= 0 ? '+' : '−') + Math.abs(c.pitch * 57.3).toFixed(1) + '°' },
    { label: 'vertical', read: (c) => c.vyUp / 6, show: (c) => (c.vyUp >= 0 ? '+' : '−') + Math.abs(c.vyUp).toFixed(1) + ' m/s' },
    { label: 'crest ahead', read: (c) => c.crest / 0.08, show: (c) => (c.crest > 0.04 ? 'crest' : 'level') },
  ] },
  { key: 'senseBends', title: 'Depth: bends', inputs: [
    { label: `bend ${LOOK_NEAR}m`, dir: true, read: (c, s) => (s.look.bendN[c.seg] + c.yawErr) / 0.8, show: (c, s) => deg(s.look.bendN[c.seg] + c.yawErr) },
    { label: `bend ${LOOK_FAR}m`, dir: true, read: (c, s) => (s.look.bendF[c.seg] + c.yawErr) / 1.2, show: (c, s) => deg(s.look.bendF[c.seg] + c.yawErr) },
  ] },
  { key: 'senseLane', title: 'Place on the road', inputs: [
    { label: 'line', dir: true, read: (c, s) => c.lineOff / s.track.hw, show: (c) => (Math.abs(c.lineOff) < 0.3 ? 'on the line' : Math.abs(c.lineOff).toFixed(1) + ' m ' + (c.lineOff > 0 ? 'left' : 'right')) },
    { label: 'to line', dir: true, read: (c) => c.lineYaw / 0.6, show: (c) => deg(c.lineYaw) },
  ] },
  { key: 'senseTyres', title: 'Tyre feel', inputs: [
    { label: 'front slip', dir: true, read: (c) => c.af / SLIP_PEAK, show: (c) => Math.abs(c.af * 57.3).toFixed(1) + '°' },
    { label: 'rear slip', dir: true, read: (c) => c.ar / SLIP_PEAK, show: (c) => Math.abs(c.ar * 57.3).toFixed(1) + '°' },
  ] },
  { key: 'senseControls', title: 'Hands & feet', inputs: [
    { label: 'wheel', dir: true, read: (c) => c.steer, show: (c, s) => Math.round(Math.abs(c.steer) * s.cfg.wheelTurns * 360) + '°' },
    { label: 'pedal', read: (c) => c.thr, show: (c) => (c.thr === 0 ? 'coasting' : (c.thr > 0 ? 'gas ' : 'brake ') + Math.round(Math.abs(c.thr) * 100) + '%') },
  ] },
];
export const SENSE_KEYS = SENSES.map((g) => g.key);

// The non-ray inputs that are switched on, in network order. "quiet" inputs are
// fed to the brain at reduced strength (cfg.senseGain): every extra input adds
// connections a mutation can break, and a quiet input makes those breaks small,
// so evolution can lean on the new senses gradually instead of being thrown by them.
export function senseInputs(cfg) {
  const list = [];
  // Speed and the tachometer are read at full strength: you cannot choose a gear
  // from a whisper of rpm. Every other sense is quieter (cfg.senseGain) so a
  // mutation of those extra connections is a small shove, not a new car.
  for (const g of SENSES) if (cfg[g.key]) for (const inp of g.inputs) list.push({ ...inp, group: g.title, quiet: !inp.loud && g.key !== 'senseMotion' && g.key !== 'senseEngine' });
  return list;
}

export const defaults = {
  // evolution — tuned so a manual MX-5 with every sense on still finishes laps
  // (see README). Gear reward is high enough that "6th everywhere" loses.
  population: 120,
  elites: 4,
  tournament: 4,
  mutationRate: 0.07,
  mutationStrength: 0.22,
  crossover: true,
  speedWeight: 1, // how much pace counts in the score (0 = only distance matters)
  gearWeight: 0.5, // manual gearbox: right gear multiplies the score up, a lug or a stall multiplies it down
  sightWeight: 0.9, // speed the car could not stop from, inside the distance it can see, multiplies the score down
  handWeight: 0.85, // holding the handbrake while the car is not rotating multiplies the score down
  driftWeight: 0,   // points for sliding sideways at speed (0 = drifting is not rewarded)
  minPace: 0.65,    // above what 1st gear can sustain, so cruising the whole lap in 1st is too slow
  timeLimit: 300,
  lapsTarget: 3,
  // racing
  collide: false,   // cars bump into each other, start from a grid, and see each other
  raceCars: 1,      // how many of the best brains take part in the champion run
  // driver's controls
  gearbox: 'Manual', // 'Manual': the brain shifts gears itself. 'Auto': the car does it.
  handbrake: true,   // the brain can pull the handbrake, as hard as it likes
  revLimit: 2.5,     // seconds the engine survives on the rev limiter before it blows (0 = unbreakable)
  wheelTurns: 1.5,   // steering wheel turns from centre to full lock
  handSpeed: 900,    // how fast the driver can turn the wheel, degrees per second
  // brain
  sensors: 9,
  sensorRange: 120,
  sensorFov: 140,
  sensorFocus: 1,   // >1 packs more rays toward straight ahead
  senseGain: 0.35,     // how loudly the senses below speed and the tachometer speak to the brain
  senseMotion: true,   // speed, sideways slide, spin
  senseG: true,        // g-forces: accelerating/braking, cornering, light or heavy over hills
  senseEngine: true,   // gear and revs
  senseHills: true,    // slope here and the rise or fall of the road ahead
  senseSight: true,    // how far the road surface is visible, pitch, vertical speed, pitched gaze rays
  senseBends: true,    // which way the road goes ahead
  senseLane: true,     // offset and angle from the fastest-lap racing line
  senseTyres: true,    // front and rear tyre slip
  senseControls: true, // where the steering wheel and pedals are right now
  hiddenLayers: 1,
  hiddenSize: 10,
  // car — Mazda MX-5 class. Power, weight and the rev limit are what make the
  // gearbox matter; grip and downforce stay a little friendly so learning finishes laps.
  power: 155,      // hp, peak. A 2016 MX-5 2.0; the curve's power peak is near 6800 rpm
  mass: 1050,      // kg
  grip: 1.3,       // a bit above a stock MX-5 summer tyre, so the population can learn the road
  downforce: 1.0,  // enough aero to make fast corners learnable; the engine is still a road car
  brake: 1.3,      // max brake force in g
  gravity: 9.81,
  steerLock: 0.55, // rad
  drive: 'RWD',
  aids: true,      // ABS + traction control
  steerAssist: true,
  // track
  trackSeed: 7,
  trackSize: 200,
  trackPoints: 14,
  trackTwist: 0.5,
  trackWidth: 12,
  trackHills: 8,
  trackEvery: 0,
};

export function sensorAngle(cfg, k, n = cfg.sensors) {
  if (n <= 1) return 0;
  const f = (cfg.sensorFov * Math.PI) / 180;
  const t = (2 * k) / (n - 1) - 1; // -1 (right) .. 1 (left)
  return (t < 0 ? -1 : 1) * Math.pow(Math.abs(t), cfg.sensorFocus) * (f / 2);
}

export function brainSizes(cfg) {
  const s = [cfg.sensors + senseInputs(cfg).length];
  for (let i = 0; i < cfg.hiddenLayers; i++) s.push(cfg.hiddenSize);
  s.push(controlNames(cfg).length);
  return s;
}

// What the brain controls: one output neuron each.
export function controlNames(cfg) {
  const out = ['steer', 'pedal'];
  if (cfg.gearbox === 'Manual') out.push('shift');
  if (cfg.handbrake) out.push('handbrake');
  return out;
}

export class Sim {
  constructor(cfg) {
    this.cfg = cfg;
    this.handlers = {};
    this.human = null;
    this.solo = null;
    this.buildTrack();
    this.reset();
  }

  on(ev, fn) { (this.handlers[ev] ||= []).push(fn); }
  emit(ev, ...a) { for (const fn of this.handlers[ev] || []) fn(...a); }

  buildTrack() {
    const c = this.cfg;
    this.track = buildTrack({ seed: c.trackSeed, points: c.trackPoints, twist: c.trackTwist, width: c.trackWidth, radius: c.trackSize, hills: c.trackHills });
    this.line = racingLine(this.track);
    // what a driver sees looking down the road: how much it turns and climbs
    // over the next LOOK_NEAR and LOOK_FAR metres, for every point of the track
    const T = this.track, N = T.n;
    const head = new Float64Array(N + 1);
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      head[i + 1] = head[i] + Math.atan2(T.tx[i] * T.tz[j] - T.tz[i] * T.tx[j], T.tx[i] * T.tx[j] + T.tz[i] * T.tz[j]);
    }
    const look = (dist) => {
      const k = Math.min(N - 1, Math.max(1, Math.round(dist / T.segLen)));
      const bend = new Float32Array(N), hill = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const j = i + k;
        bend[i] = j < N ? head[j] - head[i] : head[N] + head[j - N] - head[i];
        hill[i] = (T.cy[j % N] - T.cy[i]) / (k * T.segLen);
      }
      return { bend, hill };
    };
    const near = look(LOOK_NEAR), far = look(LOOK_FAR);
    this.look = { bendN: near.bend, hillN: near.hill, bendF: far.bend, hillF: far.hill };
    // How far the road surface stays visible, and whether a crest is coming.
    // Built out to the longest sensor range the slider allows, then clipped per car.
    this.horizon = horizonMap(this.track, 250);
    this.crestAhead = crestMap(this.track, 45);
    if (this.human) this.human = this.makeCar(null, -1);
    this.updatePar();
  }

  // "Par": the lap time of an ideal driver who follows the centre line at the
  // limit of grip, power and brakes of the current car. It is the yardstick the
  // score uses to decide whether a car is fast or slow. (Cars can beat it by
  // cutting corners on a proper racing line.)
  updatePar() {
    const c = this.cfg, T = this.track, N = T.n, ds = T.segLen, m = c.mass, g = c.gravity, mu = c.grip;
    const v = new Float64Array(N), aero = (mu * 0.6 * c.downforce) / m, VMAX = 95;
    for (let i = 0; i < N; i++) {
      const den = Math.abs(T.curv[i]) - aero;
      v[i] = den > 1e-4 ? Math.min(VMAX, Math.sqrt((mu * g) / den)) : VMAX; // cornering limit
    }
    const traction = mu * g * (c.drive === 'AWD' ? 1 : 0.55), watts = c.power * 745.7;
    const braking = Math.min(c.brake * 9.81, mu * g);
    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < N; i++) { // accelerate out of corners
        const j = (i + 1) % N;
        const kmh = v[i] * 3.6;
        const a = Math.min(traction, wheelForce(bestGear(kmh, watts), kmh, watts) / m) - (0.372 * v[i] * v[i]) / m - g * T.slope[i];
        v[j] = Math.min(v[j], Math.sqrt(Math.max(9, v[i] * v[i] + 2 * a * ds)));
      }
      for (let i = N - 1; i >= 0; i--) { // brake in time for the next one
        const j = (i + 1) % N;
        const b = braking + (0.372 * v[j] * v[j]) / m + g * T.slope[i];
        v[i] = Math.min(v[i], Math.sqrt(v[j] * v[j] + 2 * Math.max(1, b) * ds));
      }
    }
    let t = 0;
    for (let i = 0; i < N; i++) t += ds / v[i];
    this.par = { lap: t, total: t * c.lapsTarget, pace: T.length / t };
  }

  // Throw away all learning and start from random brains (or from a seed brain).
  reset(seed) {
    const c = this.cfg;
    const sizes = brainSizes(c);
    this.inputs = senseInputs(c);
    this.controls = controlNames(c);
    this.top = []; // best brains of the last generation, for the champion run
    this.gen = 1;
    this.history = [];
    this.champion = seed || null;
    this.records = { lap: false, finish: false, bestTime: Infinity, bestFitness: 0, bestLap: Infinity };
    const brains = [];
    for (let i = 0; i < c.population; i++) {
      if (!seed) brains.push(new Brain(sizes));
      else brains.push(i === 0 ? seed.clone() : Brain.breed(seed, null, c.mutationRate, c.mutationStrength));
    }
    this.spawn(brains);
  }

  // Same brains, fresh attempt (used when the track changes).
  restartGeneration() {
    this.spawn(this.cars.map((c) => c.brain));
  }

  // A lap split, for the "best lap" progress readout.
  noteLap(car) {
    const crossed = Math.floor(Math.max(0, car.prog) / this.track.n);
    if (crossed <= car.lapsDone) return;
    const lapT = car.time - car.lapAt;
    car.lapAt = car.time;
    car.lapsDone = crossed;
    if (lapT > 1 && lapT < this.records.bestLap) this.records.bestLap = lapT;
  }

  // Learning state for localStorage. Infinity doesn't survive JSON, so empty
  // records become null and restore() puts Infinity back.
  snapshot() {
    const pack = (b) => (b ? Array.from(b.w) : null);
    const fin = (n) => (typeof n === 'number' && Number.isFinite(n) ? n : null);
    return {
      gen: this.gen,
      records: {
        lap: !!this.records.lap,
        finish: !!this.records.finish,
        bestTime: fin(this.records.bestTime),
        bestFitness: this.records.bestFitness || 0,
        bestLap: fin(this.records.bestLap),
      },
      history: this.history.slice(-400).map((s) => ({ ...s, bestTime: fin(s.bestTime), bestLap: fin(s.bestLap) })),
      brains: this.cars.map((c) => pack(c.brain)),
      champion: pack(this.champion),
      top: (this.top || []).map(pack),
    };
  }

  // 'ok' if the population was put back, 'mismatch' if the saved brains don't
  // fit this brain shape (caller keeps the fresh brains and the current settings).
  restore(data) {
    if (!data || !data.brains || !data.brains.length) return 'empty';
    const sizes = brainSizes(this.cfg);
    const need = Brain.count(sizes);
    if (data.brains.some((w) => !w || w.length !== need)) return 'mismatch';
    const brainOf = (w) => new Brain(sizes, Float32Array.from(w));
    this.gen = data.gen > 0 ? data.gen | 0 : 1;
    const rec = data.records || {};
    this.records = {
      lap: !!rec.lap,
      finish: !!rec.finish,
      bestTime: typeof rec.bestTime === 'number' ? rec.bestTime : Infinity,
      bestFitness: rec.bestFitness || 0,
      bestLap: typeof rec.bestLap === 'number' ? rec.bestLap : Infinity,
    };
    this.history = (data.history || []).map((s) => ({
      ...s,
      bestTime: typeof s.bestTime === 'number' ? s.bestTime : Infinity,
      bestLap: typeof s.bestLap === 'number' ? s.bestLap : Infinity,
    }));
    this.champion = data.champion && data.champion.length === need ? brainOf(data.champion) : null;
    this.top = (data.top || []).filter((w) => w && w.length === need).map(brainOf);
    this.inputs = senseInputs(this.cfg);
    this.controls = controlNames(this.cfg);
    this.spawn(data.brains.map(brainOf));
    return 'ok';
  }

  spawn(brains) {
    this.updatePar(); // car settings may have changed since the last generation
    // with collisions on, cars line up on a grid instead of starting on top of each other
    this.cars = brains.map((b, i) => this.makeCar(b, i, this.cfg.collide ? i : -1));
    this.time = 0;
    this.alive = this.cars.length;
  }

  // slot >= 0 puts the car on the starting grid: two columns, rows 8 m apart,
  // behind the line. Everyone still drives the same distance: laps are counted
  // from the car's own grid slot.
  makeCar(brain, id, slot = -1) {
    const T = this.track, N = T.n;
    let i = 0, off = 0;
    if (slot >= 0) {
      i = (((-2 - (slot >> 1) * 4 - (slot & 1) * 2) % N) + N) % N;
      off = (slot & 1 ? -1 : 1) * Math.min(T.hw - 2, Math.max(1.6, T.hw * 0.4));
    }
    const extra = this.inputs.length;
    const n = brain ? brain.sizes[0] - extra : this.cfg.sensors;
    return {
      id, brain, gen: this.gen,
      x: T.cx[i] + T.nx[i] * off, y: T.cy[i], z: T.cz[i] + T.nz[i] * off, h: Math.atan2(T.tx[i], T.tz[i]), pitch: 0,
      vx: 0, vy: 0, r: 0, v: 0, ax: 0, ay: 0,   // body-frame velocity, yaw rate, speed, accelerations
      gz: this.cfg.gravity / G0, af: 0, ar: 0,  // vertical g, front and rear tyre slip angles
      gear: 1, rpm: IDLE, shiftT: 0, grade: 0,  // gearbox, slope under the car
      engineOut: false, crankT: 0, stalls: 0,   // stalled engine: no drive until 1st and a crank
      gearTime: new Float64Array(GEARS), stallTime: 0,
      heat: 0,                                  // seconds of engine abuse on the rev limiter
      gearOk: 1, gearSum: 0, drift: 0, hits: 0, // right-gear score (now and summed), drift points, contacts
      steer: 0, thr: 0, hand: 0, slip: false,   // steering wheel, pedal (+gas / -brake), handbrake
      handSum: 0, handIdle: 0,                  // time the lever is pulled, and pulled without a real slide
      seg: i, segAbs: 0, prog: 0, bestProg: 0, stall: 0, lat: 0, side: 0, yawErr: 0,
      lineOff: 0, lineYaw: 0, lapsDone: 0, lapAt: 0, off: false,
      sight: this.cfg.sensorRange, crest: 0, vyUp: 0, blindTime: 0, blindSum: 0, blindHold: 0,
      alive: true, finished: false, why: '', time: 0, fitness: 0, topSpeed: 0,
      rays: new Float32Array(n),
      pitchRays: new Float32Array(this.cfg.senseSight ? PITCH_RAYS.length : 0),
      inp: new Float32Array(n + extra),
    };
  }

  // How far the road surface is actually visible from here, plus the pitched
  // gazes. The flat edge rays below still measure the kerbs; they cannot see
  // a crest. These can.
  readSight(car) {
    const cfg = this.cfg;
    const raw = this.horizon ? this.horizon[car.seg] : cfg.sensorRange;
    car.sight = Math.min(cfg.sensorRange, raw || cfg.sensorRange);
    car.crest = this.crestAhead ? this.crestAhead[car.seg] : 0;
    if (!cfg.senseSight) return;
    if (car.pitchRays.length !== PITCH_RAYS.length) car.pitchRays = new Float32Array(PITCH_RAYS.length);
    car.pitchRays.set(castPitchRays(this.track, car.seg, car.x, car.z, car.h, cfg.sensorRange, car.sight));
  }

  // Cast distance rays from the car to the road edges -> network inputs
  sense(car) {
    const cfg = this.cfg, T = this.track, N = T.n;
    this.readSight(car);
    const n = car.rays.length, range = cfg.sensorRange;
    const half = (N >> 1) - 1;
    const fwd = Math.min(half, Math.ceil(range / T.segLen) + 4);
    const back = Math.min(half, cfg.sensorFov > 180 ? fwd : 12);
    const ox = car.x, oz = car.z;
    const near = this.near || (this.near = []);
    let seen = 0;
    if (cfg.collide && car.id >= 0) {
      const lim = (range + CAR_R) * (range + CAR_R);
      for (const o of this.field()) {
        if (o === car || !o.alive) continue;
        const ex = o.x - ox, ez = o.z - oz;
        if (ex * ex + ez * ez < lim) near[seen++] = o;
      }
    }
    for (let k = 0; k < n; k++) {
      const a = car.h + sensorAngle(cfg, k, n);
      const dx = Math.sin(a), dz = Math.cos(a);
      let best = range;
      for (let j = -back; j <= fwd; j++) {
        const i = (((car.seg + j) % N) + N) % N, i2 = (i + 1) % N;
        for (let e = 0; e < 2; e++) {
          const ax = e ? T.rx[i] : T.lx[i], az = e ? T.rz[i] : T.lz[i];
          const bx = e ? T.rx[i2] : T.lx[i2], bz = e ? T.rz[i2] : T.lz[i2];
          const v1x = ox - ax, v1z = oz - az, v2x = bx - ax, v2z = bz - az;
          const den = v2x * dz - v2z * dx;
          if (den > -1e-9 && den < 1e-9) continue;
          const t = (v1x * v2z - v1z * v2x) / den;
          if (t < 0 || t >= best) continue;
          const u = (v1x * dz - v1z * dx) / den;
          if (u >= 0 && u <= 1) best = t;
        }
      }
      // eyes also see other cars when collisions are on
      for (let q = 0; q < seen; q++) {
        const o = near[q], cx = ox - o.x, cz = oz - o.z;
        const b = cx * dx + cz * dz, disc = b * b - (cx * cx + cz * cz - CAR_R * CAR_R);
        if (disc <= 0) continue;
        const t = -b - Math.sqrt(disc);
        if (t > 0 && t < best) best = t;
      }
      car.rays[k] = best;
      car.inp[k] = best / range;
    }
    // everything else the driver feels: speed, g-forces, revs, the road ahead...
    const S = this.inputs;
    for (let j = 0; j < S.length; j++) {
      const x = S[j].read(car, this);
      car.inp[n + j] = (x > 2 ? 2 : x < -2 ? -2 : x) * (S[j].quiet ? cfg.senseGain : 1);
    }
  }

  // One physics sub-step: a "dynamic bicycle" model, the standard simplified
  // model of a real car. Tyres make sideways force from slip angle, load shifts
  // between axles under braking/acceleration, and each tyre has a grip budget
  // shared between turning and accelerating/braking (the friction circle).
  physics(car, dt) {
    const c = this.cfg, T = this.track, i = car.seg;
    const m = c.mass, Iz = m * 1.55, g = c.gravity;
    const sh = Math.sin(car.h), ch = Math.cos(car.h); // forward = (sh, ch), left = (ch, -sh)

    // gravity on the slope + load change over crests and through dips
    const along = T.tx[i] * sh + T.tz[i] * ch, side = T.tx[i] * ch - T.tz[i] * sh;
    const sl = T.slope[i], cosS = 1 / Math.sqrt(1 + sl * sl);
    const va = car.vx * along;
    const gN = Math.max(0.15 * g, g * cosS + va * va * T.curvV[i]);
    const gx = -g * sl * cosS * along, gy = -g * sl * cosS * side;
    car.gz = gN / G0;

    // vertical load on each axle: static weight + weight transfer + aero downforce
    const v2 = car.vx * car.vx + car.vy * car.vy, v = Math.sqrt(v2);
    const down = 0.6 * c.downforce * v2;
    const shift = (m * car.ax * CG_H) / WB;
    const Wf = Math.max(150, (m * gN * CG_B) / WB - shift + 0.4 * down);
    const Wr = Math.max(150, (m * gN * CG_A) / WB + shift + 0.6 * down);

    // engine through the gearbox, engine braking when off the gas, brakes.
    // rpm is locked to forward speed. 2nd and above stall below STALL_RPM and
    // stay dead (no clutch to bump-start). 1st never stalls.
    let Fxf = 0, Fxr = 0, Fd = 0;
    this.noteStall(car);
    const gi = car.gear - 1, kmh = Math.max(0, car.vx) * 3.6, watts = c.power * 745.7;
    const raw = rpmAtSpeed(kmh, gi);
    if (car.engineOut) {
      Fd = 0;
    } else if (raw > REDLINE) {
      // Past the red line the wheels are driving the engine. Fuel is cut, and
      // the engine holds the car back harder the further over it is, so no gear
      // can run faster than its top speed whatever the pedal is doing.
      const over = raw - REDLINE;
      Fd = -engineBrakeForce(gi, kmh, watts) - m * 9.81 * Math.min(1.1, over / 250);
    } else if (car.thr > 0) {
      if (car.shiftT <= SHIFT_TIME - SHIFT_CUT) Fd = car.thr * Math.min(1.15 * m * 9.81, wheelForce(gi, kmh, watts));
    } else if (car.vx > 1.5) {
      Fd = -engineBrakeForce(gi, kmh, watts);
    }
    if (c.drive === 'RWD') Fxr = Fd; else if (c.drive === 'FWD') Fxf = Fd; else { Fxf = 0.4 * Fd; Fxr = 0.6 * Fd; }
    if (car.thr < 0 && car.vx > 0.2) {
      const F = car.thr * c.brake * m * 9.81;
      Fxf += 0.62 * F; Fxr += 0.38 * F;
    }

    // friction circle: what is spent on drive/brake is not available for cornering
    const capF = c.grip * Wf, capR = c.grip * 1.06 * Wr;
    // Handbrake: locks the rear brakes. Drive through that axle is wasted against
    // the brake, the rears stop pushing, and once they lock they lose sideways
    // grip. ABS does not release a handbrake. Holding it on is just dragging a
    // locked rear down the road.
    let yank = false;
    if (car.hand > 0.12 && car.vx > 0.3) {
      // Even a modest pull is enough to lock the axle. A light drag used to be
      // free stability — the rear still pushed, so evolution just left it on.
      const lock = car.hand > 1 ? 1 : car.hand;
      Fxr = Math.min(0, Fxr) * (1 - lock) - (0.9 + 0.45 * lock) * capR;
      yank = true;
    }
    let latF, latR, lim = capF * 0.96;
    car.slip = false;
    if (Fxf > lim || Fxf < -lim) {
      const s = Fxf > 0 ? 1 : -1; car.slip = true;
      if (c.aids) { Fxf = s * lim; latF = capF * 0.28; } else { Fxf = s * capF * 0.78; latF = capF * 0.1; } // locked/spinning wheels barely steer
    } else latF = Math.sqrt(capF * capF - Fxf * Fxf);
    lim = capR * 0.96;
    if (Fxr > lim || Fxr < -lim) {
      const s = Fxr > 0 ? 1 : -1; car.slip = true;
      if (c.aids && !yank) { Fxr = s * lim; latR = capR * 0.28; } else { Fxr = s * capR * 0.78; latR = capR * 0.1; }
    } else latR = Math.sqrt(capR * capR - Fxr * Fxr);

    // tyre slip angles -> sideways forces (simplified Pacejka "magic formula")
    const vxs = Math.max(car.vx, 3);
    const delta = car.steer * c.steerLock;
    const af = Math.atan2(car.vy + CG_A * car.r, vxs) - delta;
    const ar = Math.atan2(car.vy - CG_B * car.r, vxs);
    const Fyf = -latF * Math.sin(1.5 * Math.atan(TIRE_B * af));
    const Fyr = -latR * Math.sin(1.5 * Math.atan(TIRE_B * ar));
    if (af > 0.16 || af < -0.16 || ar > 0.16 || ar < -0.16) car.slip = true;
    car.af = af; car.ar = ar;

    // Newton: forces -> accelerations in the car's own frame
    const cd = Math.cos(delta), sd = Math.sin(delta);
    const fx = (Fxf * cd - Fyf * sd + Fxr - 0.372 * v * car.vx - (car.vx > 0.1 ? 0.015 * m * gN : 0)) / m;
    const fy = (Fyf * cd + Fxf * sd + Fyr - 0.372 * v * car.vy) / m;
    const rd = (CG_A * (Fyf * cd + Fxf * sd) - CG_B * Fyr) / Iz;
    const vx0 = car.vx;
    car.vx += (fx + gx + car.vy * car.r) * dt;
    car.vy += (fy + gy - vx0 * car.r) * dt;
    car.r += rd * dt;
    if (car.vx < 0) car.vx = 0;
    // at parking speeds tyres simply roll where they point
    const s = car.vx <= 1 ? 0 : car.vx >= 5 ? 1 : (car.vx - 1) / 4;
    if (s < 1) { car.r = car.r * s + ((1 - s) * car.vx * Math.tan(delta)) / WB; car.vy *= s; }

    car.h += car.r * dt;
    car.x += (sh * car.vx + ch * car.vy) * dt;
    car.z += (ch * car.vx - sh * car.vy) * dt;
    car.ax += (fx - car.ax) * 0.25;
    car.ay += (fy - car.ay) * 0.25;
  }

  // Sequential shift, like paddles: one gear up or down. The gearbox refuses a
  // downshift that would send the engine past the red line.
  shift(car, dir) {
    const g = car.gear + dir;
    if (car.shiftT > 0 || g < 1 || g > GEARS) return;
    if (dir < 0 && rpmAtSpeed(Math.max(0, car.vx) * 3.6, g - 1) > REDLINE) return;
    car.gear = g; car.shiftT = SHIFT_TIME;
  }

  // 2nd gear and above: engine rpm below the stall threshold kills it. The
  // stall latches — rolling back up above that rpm does not restart it, because
  // there is no clutch to bump-start. 1st never stalls, even at a full stop.
  noteStall(car) {
    if (car.engineOut || car.gear <= 1) return;
    if (rpmAtSpeed(Math.max(0, car.vx) * 3.6, car.gear - 1) < STALL_RPM) {
      car.engineOut = true;
      car.crankT = 0;
      car.stalls++;
      car.rpm = 0;
    }
  }

  // Automatic gearbox: one ratio at a time, toward whatever gear actually pushes
  // hardest. A stall walks it back to 1st, which is the only gear that restarts.
  autoShift(car) {
    if (car.shiftT > 0) return;
    if (car.engineOut) { if (car.gear > 1) this.shift(car, -1); return; }
    const want = bestGear(Math.max(0, car.vx) * 3.6, this.cfg.power * 745.7) + 1;
    if (want !== car.gear) this.shift(car, want > car.gear ? 1 : -1);
  }

  // Rpm the driver sees, and the starter. Cranking only advances in 1st with
  // the shift finished. Any other gear aborts the crank and leaves the engine dead.
  settleEngine(car, dt) {
    const raw = rpmAtSpeed(Math.max(0, car.vx) * 3.6, car.gear - 1);
    if (car.engineOut) {
      if (car.gear === 1 && car.shiftT <= 0) {
        car.crankT += dt;
        car.rpm = 380;
        if (car.crankT >= CRANK_TIME) {
          car.engineOut = false;
          car.crankT = 0;
          car.rpm = Math.max(IDLE, raw);
        }
      } else { car.crankT = 0; car.rpm = 0; }
    } else if (car.gear === 1) {
      car.rpm = Math.min(REDLINE + 400, Math.max(IDLE, raw)); // clutch slip below idle
    } else {
      car.rpm = Math.min(REDLINE + 400, Math.max(0, raw));
    }
    if (car.engineOut) car.stallTime += dt;
    else car.gearTime[car.gear - 1] += dt;
  }

  // steerCmd in -1..1 (positive = left), thrCmd in -1..1 (negative = brake, 0 = coast), handCmd 0..1
  move(car, steerCmd, thrCmd, dt, handCmd = 0) {
    const cfg = this.cfg, T = this.track, N = T.n;
    // The steering wheel turns wheelTurns each way and hands are only so fast,
    // so more turns means finer control but slower lock to lock. Pedals and the
    // handbrake lever take time to move too.
    let d = steerCmd - car.steer, mx = (cfg.handSpeed / (cfg.wheelTurns * 360)) * dt;
    car.steer += d > mx ? mx : d < -mx ? -mx : d;
    d = thrCmd - car.thr; mx = PEDAL_RATE * dt;
    car.thr += d > mx ? mx : d < -mx ? -mx : d;
    d = handCmd - car.hand; mx = 5 * dt;
    car.hand += d > mx ? mx : d < -mx ? -mx : d;
    if (car.shiftT > 0) car.shiftT -= dt;
    if (cfg.gearbox !== 'Manual') this.autoShift(car);

    for (let k = 0; k < SUBSTEPS; k++) this.physics(car, dt / SUBSTEPS);
    car.v = Math.hypot(car.vx, car.vy);
    if (car.v > car.topSpeed) car.topSpeed = car.v;
    this.settleEngine(car, dt);
    // bouncing off the rev limiter cooks the engine; it recovers at half the rate.
    // A stalled engine is not on the limiter, so the damage fades while it is dead.
    car.heat = !car.engineOut && car.rpm >= REDLINE - 150 ? car.heat + dt : Math.max(0, car.heat - dt / 2);
    // Right gear? +1 = all the push the engine could give at this speed, 0 = half
    // of it, -1 = none (lugging, stalled, or sitting on the rev limiter). Scored
    // from uncapped engine force, so a tall gear cannot tie a short one just
    // because both would overwhelm the tyres.
    const kmh = Math.max(0, car.vx) * 3.6, watts = cfg.power * 745.7;
    const bestF = bestForce(kmh, watts);
    const have = car.engineOut ? 0 : wheelForce(car.gear - 1, kmh, watts);
    // Squared, not linear. Half the push used to score 0, so a tall gear that
    // could merely keep up looked as good as the gear that actually accelerates,
    // and evolution parked in 6th. Half the push is now about -0.5; only a gear
    // close to the best one scores above zero. Stalled or on the limiter is -1.
    const ratio = bestF > 1 ? Math.max(0, Math.min(1, have / bestF)) : (car.engineOut ? 0 : 1);
    car.gearOk = ratio * ratio * 2 - 1;
    car.gearSum += car.gearOk * dt;
    // drift points: metres travelled sideways-ish, weighted by the slide angle
    if (car.v > 8) { const beta = Math.abs(Math.atan2(car.vy, car.vx)); if (beta > 0.17) car.drift += Math.min(beta, 0.8) * car.v * dt; }

    // where are we along the track?
    let bestD = Infinity, bestJ = 0, bestU = 0, offX = 0, offZ = 0;
    for (let j = -4; j <= 8; j++) {
      const i = (((car.seg + j) % N) + N) % N, i2 = (i + 1) % N;
      const sx = T.cx[i2] - T.cx[i], sz = T.cz[i2] - T.cz[i];
      let u = ((car.x - T.cx[i]) * sx + (car.z - T.cz[i]) * sz) / (sx * sx + sz * sz);
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const ex = car.x - (T.cx[i] + sx * u), ez = car.z - (T.cz[i] + sz * u);
      const dd = ex * ex + ez * ez;
      if (dd < bestD) { bestD = dd; bestJ = j; bestU = u; offX = ex; offZ = ez; }
    }
    car.segAbs += bestJ;
    car.seg = (((car.seg + bestJ) % N) + N) % N;
    car.prog = car.segAbs + bestU;
    car.lat = Math.sqrt(bestD);
    car.off = car.lat > T.hw - 0.5;
    const i = car.seg, i2 = (i + 1) % N;
    car.y = T.cy[i] + (T.cy[i2] - T.cy[i]) * bestU;
    // where the road points relative to the nose, and where we sit across it (positive = left)
    const sh = Math.sin(car.h), ch = Math.cos(car.h);
    const along = T.tx[i] * sh + T.tz[i] * ch;
    car.yawErr = Math.atan2(T.tx[i] * ch - T.tz[i] * sh, along);
    car.side = offX * T.nx[i] + offZ * T.nz[i];
    car.grade = T.slope[i] * along;
    car.pitch = Math.atan(car.grade);
    car.vyUp = dt > 0 ? (car.y - (car._y ?? car.y)) / dt : 0;
    car._y = car.y;
    // Speed the brakes could still erase inside the visible road. Above that,
    // the metres are blind: the driver is going faster than the road they can see.
    const vSafe = sightSpeed(cfg, car.sight);
    car.vSafe = vSafe;
    if (car.time > 1.2 && car.v > vSafe * 1.05) car.blindSum += Math.min(1.5, (car.v - vSafe) / vSafe) * dt;
    if (car.sight < 34) car.blindHold = 1.2;
    else car.blindHold = Math.max(0, car.blindHold - dt);
    // A pulled lever while the car is hardly rotating is unused. A real flick
    // shows up as yaw, and that part is not charged.
    if (car.hand > 0.12) {
      car.handSum += car.hand * dt;
      if (Math.abs(car.r) < 0.5 && Math.abs(car.ar) < 0.2) car.handIdle += car.hand * dt;
    }
    // Place on the road is measured from the fastest-lap racing line, not the
    // centreline. Positive lineOff = left of that line. lineYaw = how far the
    // line's direction sits to the left of the nose.
    const L = this.line;
    if (L) {
      const offL = L.off[i] * (1 - bestU) + L.off[i2] * bestU;
      car.lineOff = car.side - offL;
      let ltx = L.tx[i] * (1 - bestU) + L.tx[i2] * bestU;
      let ltz = L.tz[i] * (1 - bestU) + L.tz[i2] * bestU;
      const ll = Math.hypot(ltx, ltz) || 1;
      ltx /= ll; ltz /= ll;
      const alongL = ltx * sh + ltz * ch;
      car.lineYaw = Math.atan2(ltx * ch - ltz * sh, alongL);
    }
  }

  drive(car) {
    this.sense(car);
    const o = car.brain.forward(car.inp), cfg = this.cfg;
    // one right foot: on the gas, on the brake, or lifted (coasting) in between
    const p = o[1], pedal = p > 0.1 ? (p - 0.1) / 0.9 : p < -0.1 ? (p + 0.1) / 0.9 : 0;
    let k = 2, hand = 0;
    if (cfg.gearbox === 'Manual' && k < o.length) { const g = o[k++]; if (g > 0.5) this.shift(car, 1); else if (g < -0.5) this.shift(car, -1); }
    // tanh(0) is the resting output. 0.62 keeps that, and ordinary noise, released.
    // The lever only moves when the brain clearly asks for it.
    if (cfg.handbrake && k < o.length) { const h = o[k++]; if (h > HAND_ON) hand = (h - HAND_ON) / (1 - HAND_ON); }
    // speed-sensitive steering: the same wheel input turns the tyres less at speed
    this.move(car, cfg.steerAssist ? o[0] / (1 + car.v / 16) : o[0], pedal, DT, hand);
    car.time += DT;
  }

  kill(car, why) {
    car.alive = false; car.why = why; car.vx = car.vy = car.r = car.v = 0;
    car.fitness = this.fitness(car);
    this.alive--;
  }

  // How fast a car is going compared with par: 1 = ideal centre-line pace.
  pace(car) {
    return car.time > 0 ? (Math.max(0, car.prog) * this.track.segLen) / car.time / this.par.pace : 0;
  }

  // The score evolution tries to maximise. It is a time attack:
  //  - distance is the base (you have to stay on the road to score at all)
  //  - pace multiplies it: faster than half of par pace earns a bonus, slower costs points
  //  - finishing adds a full extra race distance, so finishers always beat non-finishers
  //    and among finishers the quickest time wins
  //  - manual gearbox: time in the right gear multiplies the score up, the wrong gear down
  //  - going faster than the visible road allows multiplies the score down
  //  - holding the handbrake while not actually sliding multiplies it down a little
  //  - optional: points for drifting
  fitness(car) {
    const cfg = this.cfg, dist = Math.max(0, car.prog) * this.track.segLen;
    const speed = Math.max(0.2, 1 + cfg.speedWeight * (Math.min(1.6, this.pace(car)) - 0.5));
    const gear = cfg.gearbox === 'Manual' ? Math.max(0.1, 1 + cfg.gearWeight * this.gearScore(car)) : 1;
    const t = Math.max(car.time, 0.01);
    // The penalty is part of the sense: with the view switched off there is nothing
    // to be careful about, and the old score comes back.
    const sight = cfg.senseSight ? Math.max(0.4, 1 - cfg.sightWeight * (car.blindSum / t)) : 1;
    const hand = cfg.handbrake ? Math.max(0.45, 1 - cfg.handWeight * (car.handIdle / t)) : 1;
    return (dist * speed + (car.finished ? dist : 0)) * gear * sight * hand + cfg.driftWeight * car.drift;
  }

  // Average right-gear score over the run so far: +1 always in the best gear, -1 always useless.
  gearScore(car) { return car.time > 0 ? car.gearSum / car.time : 1; }

  // The cars that can touch and see each other right now.
  field() { return this.solo ? this.solo.all : this.cars; }

  // Car-to-car contact: push overlapping cars apart and bounce their velocities
  // along the line between them. Wrecks and finishers are ghosts.
  collide(cars) {
    const D = 2 * CAR_R;
    for (let a = 0; a < cars.length; a++) {
      const A = cars[a];
      if (!A.alive) continue;
      for (let b = a + 1; b < cars.length; b++) {
        const B = cars[b];
        if (!B.alive) continue;
        const dx = B.x - A.x, dz = B.z - A.z;
        if (dx > D || dx < -D || dz > D || dz < -D) continue;
        const d2 = dx * dx + dz * dz;
        if (d2 >= D * D || d2 < 1e-6) continue;
        const d = Math.sqrt(d2), nx = dx / d, nz = dz / d, push = (D - d) / 2;
        A.x -= nx * push; A.z -= nz * push; B.x += nx * push; B.z += nz * push;
        const sa = Math.sin(A.h), ca = Math.cos(A.h), sb = Math.sin(B.h), cb = Math.cos(B.h);
        let ax = sa * A.vx + ca * A.vy, az = ca * A.vx - sa * A.vy; // world velocities
        let bx = sb * B.vx + cb * B.vy, bz = cb * B.vx - sb * B.vy;
        const rel = (bx - ax) * nx + (bz - az) * nz;
        if (rel >= 0) continue; // already separating
        const j = (-1.3 * rel) / 2;
        ax -= j * nx; az -= j * nz; bx += j * nx; bz += j * nz;
        A.vx = Math.max(0, ax * sa + az * ca); A.vy = ax * ca - az * sa;
        B.vx = Math.max(0, bx * sb + bz * cb); B.vy = bx * cb - bz * sb;
        A.hits++; B.hits++;
      }
    }
  }

  step() {
    if (this.solo) return this.stepSolo();
    const cfg = this.cfg, N = this.track.n, segLen = this.track.segLen;
    const minSpeed = cfg.minPace * this.par.pace;
    for (const car of this.cars) {
      if (!car.alive) continue;
      this.drive(car);
      this.noteLap(car);
      if (car.off) { this.kill(car, 'crashed'); continue; }
      if (cfg.revLimit > 0 && car.heat > cfg.revLimit) { this.kill(car, 'blew its engine'); continue; }
      if (car.prog > car.bestProg + 0.25) { car.bestProg = car.prog; car.stall = 0; }
      else if ((car.stall += DT) > 3) { this.kill(car, 'stalled'); continue; }
      // the clock is running: fall too far behind the minimum pace and you are out
      if (car.time > 8 && car.prog * segLen < minSpeed * (car.time - 8)) { this.kill(car, 'too slow'); continue; }
      if (!this.records.lap && car.prog >= N) { this.records.lap = true; this.emit('milestone', 'lap', car); }
      if (car.prog >= cfg.lapsTarget * N) {
        car.finished = true;
        const t = car.time;
        this.kill(car, 'finished');
        const first = !this.records.finish, record = t < this.records.bestTime;
        this.records.finish = true;
        if (record) this.records.bestTime = t;
        if (first || record) this.emit('milestone', first ? 'finish' : 'record', car);
      }
    }
    if (cfg.collide) this.collide(this.cars);
    this.time += DT;
    if (this.alive === 0 || this.time >= cfg.timeLimit) this.evolve();
  }

  // Selection -> crossover -> mutation. This is where the learning happens.
  evolve() {
    if (this.solo) return;
    const cfg = this.cfg, N = this.track.n;
    for (const c of this.cars) if (c.alive) c.fitness = this.fitness(c);
    const ranked = [...this.cars].sort((a, b) => b.fitness - a.fitness);
    const sum = ranked.reduce((s, c) => s + c.fitness, 0);
    const stats = {
      gen: this.gen,
      best: ranked[0].fitness,
      avg: sum / ranked.length,
      laps: Math.min(cfg.lapsTarget, Math.max(0, Math.floor(ranked.reduce((m, c) => Math.max(m, c.prog), 0) / N))),
      finished: ranked.filter((c) => c.finished).length,
      bestTime: ranked.reduce((m, c) => (c.finished ? Math.min(m, c.time) : m), Infinity),
      par: this.par.total,
      gear: this.gearScore(ranked[0]),
      gears: gearMix(ranked[0]),
      bestLap: this.records.bestLap,
      why: ranked[0].why,
      topKmh: ranked.reduce((m, c) => Math.max(m, c.topSpeed || 0), 0) * 3.6,
      hand: ranked[0].time > 0 ? ranked[0].handSum / ranked[0].time : 0,
      handIdle: ranked[0].time > 0 ? ranked[0].handIdle / ranked[0].time : 0,
      blind: ranked[0].time > 0 ? ranked[0].blindSum / ranked[0].time : 0,
      crashes: ranked.filter((c) => c.why === 'crashed').length,
      crest: ranked.filter((c) => c.why === 'crashed' && c.blindHold > 0).length,
    };
    this.history.push(stats);
    this.records.bestFitness = Math.max(this.records.bestFitness, stats.best);
    this.champion = ranked[0].brain;
    this.top = ranked.slice(0, 20).map((c) => c.brain);

    const P = cfg.population, E = Math.min(cfg.elites, P, ranked.length);
    const pick = () => {
      let best = null;
      for (let k = 0; k < cfg.tournament; k++) {
        const c = ranked[(Math.random() * ranked.length) | 0];
        if (!best || c.fitness > best.fitness) best = c;
      }
      return best.brain;
    };
    const next = [];
    for (let i = 0; i < E; i++) next.push(ranked[i].brain.clone());
    while (next.length < P) next.push(Brain.breed(pick(), cfg.crossover ? pick() : null, cfg.mutationRate, cfg.mutationStrength));

    this.gen++;
    if (cfg.trackEvery > 0 && (this.gen - 1) % cfg.trackEvery === 0) {
      cfg.trackSeed = (Math.random() * 1e9) | 0;
      this.buildTrack();
      this.emit('track');
    }
    this.spawn(next);
    this.emit('generation', stats);
  }

  // ---- champion solo run: one car, the best brain so far, timed ---------------
  bestBrain() {
    if (this.champion) return this.champion;
    let best = this.cars[0];
    for (const c of this.cars) if (c.prog > best.prog) best = c;
    return best.brain;
  }

  // The champion (on pole) plus, if "raceCars" > 1, the next-best brains of the
  // last generation as rivals. With collisions on they can hit each other.
  startSolo() {
    const n = Math.max(1, this.cfg.raceCars | 0);
    let pool = this.top;
    if (!pool.length) pool = [...this.cars].sort((a, b) => b.prog - a.prog).map((c) => c.brain);
    const brains = [this.bestBrain(), ...pool.filter((b) => b !== this.bestBrain())].slice(0, n);
    const grid = brains.length > 1 || this.cfg.collide;
    const all = brains.map((b, i) => this.makeCar(b.clone(), i, grid ? i : -1));
    this.solo = { car: all[0], all, laps: [], lapStart: 0, top: 0, maxG: 0, done: false, ok: false, pos: 0 };
  }

  stopSolo() { this.solo = null; }

  stepSolo() {
    const s = this.solo, car = s.car, N = this.track.n, laps = this.cfg.lapsTarget;
    if (s.done) return;
    // rivals first: same rules as in training, nobody is scored
    for (let i = 1; i < s.all.length; i++) {
      const r = s.all[i];
      if (!r.alive) continue;
      this.drive(r);
      this.noteLap(r);
      const out = (why) => { r.alive = false; r.why = why; r.vx = r.vy = r.r = r.v = 0; };
      if (r.off) out('crashed');
      else if (this.cfg.revLimit > 0 && r.heat > this.cfg.revLimit) out('blew its engine');
      else if (r.prog > r.bestProg + 0.25) { r.bestProg = r.prog; r.stall = 0; }
      else if ((r.stall += DT) > 3) out('stalled');
      if (r.alive && r.prog >= laps * N) { r.finished = true; out('finished'); }
    }
    this.drive(car);
    this.noteLap(car);
    if (this.cfg.collide) this.collide(s.all);
    s.top = Math.max(s.top, car.v);
    s.maxG = Math.max(s.maxG, Math.hypot(car.ax, car.ay) / 9.81);
    const end = (why, ok) => {
      car.alive = false; car.why = why; car.finished = ok; car.vx = car.vy = car.r = car.v = 0;
      s.done = true; s.ok = ok;
      s.pos = 1 + s.all.filter((r) => r !== car && r.finished).length; // rivals that got home first
      this.emit('soloEnd', s);
    };
    if (car.off) return end('crashed', false);
    if (this.cfg.revLimit > 0 && car.heat > this.cfg.revLimit) return end('blew its engine', false);
    if (car.prog > car.bestProg + 0.25) { car.bestProg = car.prog; car.stall = 0; }
    else if ((car.stall += DT) > 3) return end('stalled', false);
    if (Math.floor(car.prog / N) > s.laps.length) {
      s.laps.push(car.time - s.lapStart);
      s.lapStart = car.time;
      this.emit('soloLap', s);
      if (s.laps.length >= laps) end('finished', true);
    }
  }

  // ---- drive-it-yourself car -------------------------------------------
  setHuman(on) { this.human = on ? this.makeCar(null, -1) : null; }

  stepHuman(steer, thr, shift = 0, hand = 0) {
    const h = this.human;
    if (!h) return;
    this.sense(h);
    if (shift && this.cfg.gearbox === 'Manual') this.shift(h, shift);
    const wasOut = h.engineOut;
    this.move(h, steer / (1 + h.v / 16), thr, DT, hand); // keyboard steering gets gentler with speed
    h.time += DT;
    this.noteLap(h);
    if (h.engineOut && !wasOut) this.emit('humanStall');
    const blown = this.cfg.revLimit > 0 && h.heat > this.cfg.revLimit;
    if (h.off || blown) { this.human = this.makeCar(null, -1); this.emit('humanCrash', blown ? 'engine' : 'road'); }
  }
}
