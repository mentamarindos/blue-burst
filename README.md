# Blue Burst 3D — Emerald Run

An infinite 3D Sonic endless runner built with three.js. Sprint through an endless Green-Hill-style world, chain **rings**, hunt rare **gems**, ride named gimmick structures (loops, grind rails, mega ramps, water slides, speed ramps, springs & bumpers), and *ditch* the robots chasing you — outrun them, sidestep chargers, spin-dash through them to destroy them, or homing-bounce off them to escape. Getting caught scatters your rings; getting caught empty-handed costs a life.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run preview    # serves dist/ after a build
npm run build      # outputs dist/
node tools/smoke.mjs   # headless integration smoke test (terrain/pickups/enemies/gimmicks/sonic)
```

## Controls

One merged steering scheme — move and camera are a single control:

| Input | Action |
|---|---|
| **W / ↑** | Run (accelerates toward where Sonic faces) |
| **A / D or ← / →** | Steer / turn |
| **S / ↓** | Brake, then reverse |
| **Space** | Jump — press again mid-air near a robot to **homing-bounce** off it |
| **Shift** | **Boost** (drains the boost meter; rings and gems refill it) |
| **F** | **Spin dash** — destroys robots on contact |
| **Q / E** or mouse drag | Temporary camera orbit (the camera auto-trails behind Sonic and eases back) |
| Mouse wheel | Camera zoom |
| **Enter** | Start / retry / resume — fully click-less flow |
| **M** | Mute · **Esc** pause |

Touch devices get on-screen buttons while playing.

Top speeds: **27 m/s** running, **52 m/s** boosting (≈167 km/h on the HUD). Downhill runs faster, uphill drags, deep water wades and slows you down.

## The run

- **Rings** spin in trails and arcs everywhere (+10 pts each × streak multiplier). Quick successive pickups build a streak up to **×8**.
- **Gems** — rare crystals in five colors, marked by a ring circle — are worth **1000 × multiplier**. The HUD compass arrow always points to the nearest gem. Each gem sets your respawn checkpoint.
- **Robots chase, you ditch them:**
  - **Egg Pawns** chase and lunge.
  - **Crab bots** telegraph, then charge in a straight line — sidestep them.
  - **Bee bots** hover, then dive-bomb your position.
  - Contact with rings carried: they **scatter as physical rings** you can re-collect. Contact with zero rings: lose a life, respawn at your last gem.
  - **Spin dash kills**: dashing through a robot destroys it in an explosion (200 pts × multiplier, with sound). A **homing bounce** only knocks it spinning out briefly — it's an escape tool, not a weapon.
- Distance milestones every 500 m toast and raise enemy aggression. Best score/distance/gems persist in `localStorage`.

## Gimmicks

Named structures spawn procedurally into the infinite world (floating name signs + a name toast when you use one). They are **code modules** — developers add/remove features by editing one list, `src/gimmicks/index.js`; there is deliberately no in-game settings toggle.

| Gimmick | What it does |
|---|---|
| **LOOP-THE-LOOP** | Full 360° loop. Needs speed (>11 m/s); press jump mid-loop to bail out with tangent velocity. |
| **GRIND RAILS** | ~200 m rails at jumping height with an entry wedge — jump on, grind at up to 40 m/s, jump off anytime. |
| **MEGA RAMP** | 32 m quarter-pipe that launches you off the lip. |
| **WATER SLIDE** | 48 m S-curve slide. Once you're on, lateral containment keeps you on the ribbon — you can't fall off the sides. |
| **SPEED RAMP** | 64 m boost ramp: accelerates you to 42 m/s on the way up and launches you on a long flight over a ring arc. |
| **SPRINGS & BUMPERS** | Spring pads, pinball bumpers (+50 pts) and a dash panel that rockets you forward. |

Ramp/slide/speed-ramp entrances are **magnetic**: approach roughly aligned near an entrance and the structure pulls you to its centerline and aligns your velocity — no pixel-perfect entries. Structures never overlap each other (placement spacing is enforced). Every gimmick has a jump-out failsafe, and a central anti-stuck system pops Sonic free if he ever gets wedged.

## World & tech

- **Infinite terrain**: deterministic heightfield (`src/heightfield.js`, pure JS, no three.js) streamed in 64 m chunks (5×5 around the player), vertex-colored low-poly geometry, instanced palms/rocks/flowers, lakes, drifting clouds. Chunk generation is budgeted to at most one chunk per frame, so crossing chunk borders never freezes the game.
- **Sonic**: fully procedural low-poly model (`src/sonic.js`) — stride-derived run cycle (feet don't slide at top speed), spin-ball form for spin dash/homing/loops.
- **Physics**: slope-aware momentum steering with grip, jump-cut variable height, homing attacks, and spin dash. Sparse, forgiving colliders on trees/rocks and all structures: most scenery is pass-through, big obstacles are jumpable.
- **Performance for low-end PCs**: Lambert materials, adaptive pixel ratio (auto-tunes resolution between 1.5× and 0.85× to hold ~60 fps), spatial-hashed pickups, distance-gated enemy/gimmick updates, capped spawn budgets, pooled particles. Target ≥60 fps on modest hardware.
- **Audio**: procedural WebAudio SFX and a chiptune music loop (`src/audio.js`) — no audio assets.
- **Modules**: `src/game.js` (core loop/camera), `src/world.js` + `heightfield.js` (terrain), `src/sonic.js`, `src/enemies.js` (robot AI), `src/pickups.js` (rings/gems/scatter), `src/gimmicks/` (one file per feature + streaming manager), `src/input.js`, `src/audio.js`.
