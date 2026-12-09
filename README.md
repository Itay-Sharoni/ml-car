# ML Car

Watch 3D sports cars teach themselves to drive in the browser. Each car has a small neural network for a brain; a genetic algorithm evolves the weights until the cars can finish 3 laps of a procedurally generated, hilly circuit, shifting gears themselves. Every part of the learning, the car and the road is tunable live from the UI.

The car is a Mazda MX-5 class roadster: 155 hp, 1050 kg, a 7500 rpm redline and a real 6-speed manual. A high gear at low speed lugs, and in anything but 1st the engine stalls.

## Run

Needs Node.js 18 or newer.

```bash
npm install
npm run dev
```

Then open the URL it prints (normally http://localhost:5173).

`npm test` checks the gearbox and stall behaviour, then runs the learning loop without graphics and checks that the default settings learn to finish the laps.

`npm run learn` is the same loop with a progress line per generation (generation, best fitness, best lap, and which gears the best car used). Pass a generation count and a JSON override if you want a different setup:

```bash
npm run learn -- 40
npm run learn -- 20 '{"population":80}'
```

## What you can do

- **Train** – watch a population learn, speed time up to 40×, and tune evolution, brain, car and road settings live.
- **Headless** – "Learn without rendering" (also the Headless button) runs the simulation as fast as the tab allows. The 3D view only refreshes a couple of times a second. The lap bar shows the generation, the best fitness and the best lap.
- **Run champion** – pause training and send out the best car so far for a timed run, with lap times, top speed and peak g. Set "Cars in the champion run" above 1 and it becomes a race against the next-best brains, from a starting grid. "Test on a new road" shows whether it learned to drive or just memorised the track.
- **Drive it yourself** – take the blue car with the arrow keys or WASD, E/Q to shift up/down, X for the handbrake. If you stall it, get back into 1st and wait for it to crank.
- **It remembers** – settings, sense toggles, the population, the generation and the records are saved in this browser. A reload continues where you left off (from the start of the current generation, with the same brains). **Reset brains** throws the brains away and keeps your settings. **Reset all** clears the save and restores every default.

## How it works

1. **Sense** – each car casts distance rays to the road edges and feels what a driver feels: speed, g-forces, gear and revs, the hills and bends ahead, and where it sits relative to the racing line (see below). Every sense is an input of the network.
2. **Think** – the network outputs the driver's moves: steering wheel, gas/brake pedal, gear shifts and handbrake.
3. **Try** – a whole population drives at once, each with a different brain.
4. **Score** – a time attack: distance earns points, pace multiplies them, finishing adds a bonus, the right gear multiplies the score up, and cars that are too slow are eliminated (see below).
5. **Evolve** – the best brains are kept, crossed over and mutated into the next generation.

## The model

The brain is a small feed-forward neural network (a multilayer perceptron with tanh neurons): by default 28 inputs, one hidden layer of 10 neurons and 4 outputs, about 330 weights. It is trained by neuroevolution, not by gradient descent: a genetic algorithm keeps the best brains of each generation, crosses them over and randomly mutates their weights. Nothing is ever told the right answer; brains that score better simply have more children.

Switching a sense on or off changes the shape of the brain, so that restarts learning. Your other settings stay as you left them.

## What the driver controls

| Control | How it works |
| --- | --- |
| Steering wheel | 1.5 turns from centre to full lock, and hands can only turn it so fast (900°/s). Both are tunable. |
| Pedal | One right foot: on the gas, on the brake, or lifted in between (coasting, with engine braking). |
| Gear shift | Manual 6-speed: shift up or down one gear, like paddles. A shift briefly cuts the drive, and the gearbox refuses a downshift that would over-rev. Switch to Auto to take it away from the brain. |

### The gearbox

Ratios and final drive are the Mazda MX-5 ND 6-speed (5.087, 2.991, 2.035, 1.594, 1.286, 1.000, final drive 2.866) with a 205/45R17 tyre. There is no clutch model.

| Gear | km/h at 7500 rpm | Stalls below |
| --- | --- | --- |
| 1st | 60 | never — the clutch is assumed to slip, so 1st launches from a standstill |
| 2nd | 102 | 9 km/h |
| 3rd | 149 | 13 km/h |
| 4th | 191 | 17 km/h |
| 5th | 236 | 21 km/h |
| 6th | 304 | 26 km/h |

Engine rpm in 2nd and above is locked to road speed. Below about 2100 rpm the engine is lugging and most of the torque is gone; below 650 rpm it stalls. A stall latches: the car freewheels with no drive, and rolling back up to speed does not restart it. The driver has to come back to 1st and wait about 0.8 s for the starter. That is the cost that was missing before — with a 420 hp engine and a score that treated every traction-limited gear as equal, 6th was as good as any other gear at any speed.

The engine is a 2.0-litre shape scaled to 155 hp. Torque peaks near 4200 rpm, power near 6800 rpm, and the redline is 7500 rpm. Hold it on the limiter for more than 2.5 s and it blows up. 6th is an overdrive: the engine runs out of power long before 304 km/h, and at 120 km/h it makes about half the push of 3rd.

| | |
| --- | --- |
| Handbrake | Locks the rear brakes and kills rear drive. ABS does not release it, so the wheels lock, the tail can step out, and the car slows down. The brain's output has to clearly ask (above 0.62); a resting output leaves the lever down. Holding it while the car is not sliding costs fitness. |

## What the driver senses

Each sense can be switched on or off under "Driver's senses". The "What the driver feels" panel shows every input live, in real units, for the car being watched.

| Sense | Inputs |
| --- | --- |
| Eyes | 3 to 15 distance rays to the road edges |
| Speed & balance | speed, sideways slide, spin |
| G-forces | accelerating/braking g, cornering g, vertical g (light over crests, heavy in dips) |
| Gear & revs | gear, engine rpm (full strength — the tachometer is not quieted) |
| Depth: hills | slope under the car, rise or fall of the road over the next 40 m and 100 m |
| Sight: crests | how far the road surface stays visible, the car's pitch, vertical speed, whether a crest is coming, and five rays pitched up and down from the nose |
| Depth: bends ahead | which way the road points 40 m and 100 m ahead of the nose |
| Place on the road | distance left or right of the fastest-lap racing line, and the angle to that line |
| Tyre feel | front and rear tyre slip angle |
| Hands & feet | current steering wheel and pedal position |

On by default: all of them. The racing line is computed when the road is built (a line pulled tight inside the tarmac, so it enters a corner from the outside, clips the apex and exits wide). The gold line on the track map is that path. "Place on the road" is the car's offset and heading relative to it, not relative to the centre of the road.

The flat edge rays look through a hill. Sight is separate: from hood height, how far the road stays in view before the slope falls away over a brow or a nearer crest blocks the line of sight. On the default road that distance drops to about 30 m on a blind crest and stays the full sensor range on an open straight. Five pitched rays are drawn with the edge rays, in a cooler colour. A short one has met the road, or stopped where the crest hides the rest. The brain reads the distance, its own pitch, its vertical speed and whether a crest is coming — the rays are the picture of that, not nine extra neurons. Feeding every ray in as its own input made the brain large enough that learning often failed to finish a lap.

Speed, the tachometer and the sight distance are fed in at full strength. Every other sense is quieter (the "Sense strength" slider, 35% by default), because each extra input is a connection a mutation can break.

## Scoring: racing the clock

Every circuit has a **par time**: what an ideal driver would do following the centre line at the limit of the current car's grip, power and brakes, in the best gear. Par is the yardstick for "fast" and "slow". The racing line is shorter than the centre, so a good lap can beat par.

- **Distance is the base.** A car must stay on the road to score at all.
- **Pace multiplies it.** Faster than half of par pace earns a bonus, slower costs points. The "Speed reward" slider sets how strongly.
- **Finishing adds a full extra race distance**, so finishers always outrank non-finishers, and among finishers the quickest time wins.
- **Too slow means out.** Cars that fall behind the "Minimum pace" (65% of par by default) are eliminated. 1st gear tops out near 60 km/h, which is only about 62% of par on the default road, so a car that never shifts cannot survive the pace check.
- **The right gear counts** (manual gearbox). The score compares the push of the chosen gear with the push of the best gear at this speed, and squares it: +1 in the best gear, about −0.5 at half the push, −1 when the engine is lugging, stalled, or on the rev limiter. Only a gear close to the best one scores above zero. The average multiplies the whole score ("Gear reward", 0.5 by default). This is what stops evolution parking in 6th: at 80 km/h 6th has about a quarter of 2nd's push, and the score is about −0.9.
- **Blind speed counts.** The brakes and the tyres set a speed that can still stop inside the visible distance (about 70 km/h when 18 m of road is in view, about 170 km/h when 120 m is). Faster than that, the excess multiplies the score down ("Crest caution", 0.9 by default). The brain is not told to lift; a flat-out crest is simply worth less than the same distance driven at a speed that could stop.
- **An idle handbrake counts.** Time spent with the lever pulled while the car is not actually rotating multiplies the score down ("Handbrake penalty", 0.85 by default). A short pull that steps the tail out is not charged. A modest pull locks the rear axle, so leaving it on also costs speed.
- **Drifting can count** if you turn "Drift reward" up. It is off by default.

The UI shows par, the best time, the gap between them, the leader's live pace as a percentage of par, and a chart of the best race time per generation.

## Collisions and racing

"Car collisions" makes the cars solid to each other. They then start from a staggered grid instead of on top of one another (everyone still drives the same distance), and their distance rays see other cars as well as the road edges. It applies to training too, and it has to: a brain trained with collisions off has never seen another car and will drive straight into one.

## The car

The physics is a dynamic bicycle model, the standard simplified model of a real car:

- tyres generate cornering force from slip angle and lose grip past the limit
- each tyre has one grip budget shared between cornering and accelerating/braking
- weight shifts forward under braking and backward under power
- the engine is power-limited, with aero drag and downforce
- a six-speed gearbox: engine torque times gear ratio times final drive, divided by the tyre radius. Wrong gear, real acceleration
- a stall below 650 rpm in 2nd or higher, cleared only by a restart in 1st
- a handbrake that locks the rear axle: drive is lost, the wheels lock, sideways grip collapses
- gravity pulls the car back on climbs and lightens it over crests
- rear-, front- or all-wheel drive, with optional ABS and traction control

Grip (1.3) and downforce (1.0) are a little friendlier than a stock MX-5. With the stock-tyre numbers the population often never learned the road; these values are what made the default setup finish laps in the headless runs, while the engine and the gearbox stayed the MX-5.

## Defaults, and why

Tuned by headless runs on the default road (about 1.3 km, par about 2:29 for 3 laps). The thing that mattered most was the minimum pace. At 40% of par a car can finish the whole race in 1st, just under the redline, and the gear score calls that perfect — so the population locks onto it and never shifts. 1st tops out near 60 km/h, about 62% of par here, so 65% is just out of its reach and a finisher has to upshift.

With these defaults, three headless runs of 50 generations all finished, and each champion finished the solo run with the handbrake at 0%. Best laps were 42.8 s, 49.9 s and 44.4 s. Three seeds on the previous code, stopped at generation 40, had best laps of 55.0 s, 56.4 s and 45.5 s, and the handbrake was on for 38–58% of all driving time and still climbing. The winning cars' blind-speed score was about 0: they stayed inside the speed they could stop from. Cars that did not are the ones still crashing, and a large share of those crashes happen where the road has just dropped out of sight.

The gearbox behaviour from the previous version is unchanged. 6th at a crawl still stalls, and an open-loop car that shifts straight to 6th never gets moving.

| Setting | Default | Why |
| --- | --- | --- |
| Population | 120 | Enough tries per generation to find a car that both steers and shifts. 80 was stingier and slower to finish. |
| Elites / selection | 4 / 4 | Keeps the best brains, without the very greedy selection that froze a slow strategy in place. |
| Mutation | 7% of weights, strength 0.22 | High enough to break a plateau of "just drive in 1st", small enough not to wreck a car that already finishes. |
| Gear reward | 0.5 | With the squared gear score, half the engine's push is a real penalty. Higher than this and a slow car in the "perfect" low gear can outscore a faster car that is still learning the top of the box. |
| Crest caution | 0.9 | Speed the car could not stop from, inside the distance of road it can see, multiplies the score down. On this road a blind crest is about 30 m of view, which is about 85 km/h. An open straight stays at the full sensor range, so the same car is free to go fast there. |
| Handbrake penalty | 0.85 | Time with the lever pulled and the car not rotating. A brief flick that steps the tail out is not charged. Higher, and a population that learns to leave the lever up cannot outscore one that lets go. |
| Minimum pace | 65% | See above. This is the setting that stops 1st-gear cruise. |
| Sense strength | 35% | The extra senses (hills, the racing line, tyres, the wheel) are quiet. Gear and rpm are not — a driver who can't read the tachometer can't shift. |
| Hidden neurons | 10 | One layer of 10. 12 learned no faster and added weights. |
| Power / weight / redline | 155 hp / 1050 kg / 7500 rpm | The MX-5. This is what makes 6th useless at low speed. |
| Grip / downforce | 1.3 / 1.0 | The values at which the runs above actually finished. Lower, and cars fell off before they learned to shift. |

## Code

| File | What it does |
| --- | --- |
| `src/sim.js` | Car physics, gearbox and stall, senses, fitness, genetic algorithm, champion run (no rendering, runs in Node) |
| `src/sight.js` | How far the road surface stays visible, and the pitched gaze rays |
| `src/brain.js` | The neural network |
| `src/track.js` | Procedural road, hills, and the racing line |
| `src/world.js` | Three.js scene, terrain, cars, cameras |
| `src/ui.js` | Control panel, dashboard, telemetry, charts |
| `src/main.js` | Wiring, the main loop, headless mode, and the browser save |
| `test/gearbox.mjs` | Gear ratios, lug, stall, restart-in-1st, racing line |
| `test/sight.mjs` | Crest sight, pitched rays, blind-speed score, handbrake threshold |
| `test/learn.mjs` | Headless training with a progress line |
