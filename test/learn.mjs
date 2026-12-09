// Headless training from the command line. Prints generation, best fitness,
// best lap and how the best car used the gearbox.
// usage: node test/learn.mjs [generations] ['{"population":80}']
import { Sim, defaults } from '../src/sim.js';

const gens = Number(process.argv[2] || 40);
const over = JSON.parse(process.argv[3] || '{}');
const sim = new Sim({ ...defaults, ...over });
const t0 = Date.now();

const clock = (t) => (Number.isFinite(t) ? t.toFixed(1) : '—');
sim.on('generation', (s) => {
  const gears = (s.gears || []).map((x) => String(Math.round(x * 100)).padStart(2, ' ')).join(' ');
  console.log(
    `gen ${String(s.gen).padStart(3)}  fitness ${s.best.toFixed(0).padStart(8)}  best lap ${clock(s.bestLap).padStart(6)}s` +
    `  race ${clock(s.bestTime).padStart(6)}s  gear ${s.gear.toFixed(2)}  gears% [${gears}]` +
    `  laps ${s.laps}  finished ${s.finished}  top ${s.topKmh.toFixed(0)} km/h` +
    `  hand ${(100 * (s.hand || 0)).toFixed(0)}% idle ${(100 * (s.handIdle || 0)).toFixed(0)}%` +
    `  blind ${(s.blind || 0).toFixed(2)} crest ${s.crest || 0}/${s.crashes || 0}` +
    `  ${s.why}  (${((Date.now() - t0) / 1000).toFixed(0)}s)`
  );
});

console.log(`track ${sim.track.length.toFixed(0)} m  par ${sim.par.total.toFixed(1)} s  pop ${sim.cfg.population}  power ${sim.cfg.power} hp  mass ${sim.cfg.mass} kg`);
while (sim.gen <= gens) sim.step();
console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
