# Blue Burst 3D — Emerald Run

A brand-new 3D Sonic endless runner built with three.js (this branch is a from-scratch game; the previous 2D platformer is on `master`). Sprint through an infinite Green-Hill world, chain **rings** and hunt rare **gems**, and *ditch* the robots chasing you — outrun them, sidestep chargers, spin-dash through packs, or homing-bounce off them to escape. Getting caught scatters your rings; getting caught empty-handed costs a life.

## Run it

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # outputs dist/
npm run preview    # serves dist/
node tools/smoke.mjs   # headless integration smoke test (terrain/pickups/enemies/sonic)
```

## Controls

- **WASD / arrows**: run (camera-relative) · **Space**: jump (press again mid-air near a robot to **homing-bounce** off it) · **Shift**: boost (drains the boost meter; rings refill it) · **F**: spin dash · **←/→**: orbit camera (or drag mouse; wheel zooms) · **M**: mute · **Esc**: pause
- Touch devices get on-screen buttons while playing.

## The run

- **Rings** spin in trails and arcs everywhere (+10 pts each). Collecting in quick succession builds a streak multiplier up to ×8.
- **Gems** (rare crystals in five colors) are worth 1000×multiplier, marked by a ring circle — and the HUD compass arrow always points to the nearest one. Each gem sets your respawn checkpoint.
- **Robots**: Egg Pawns chase and lunge, Crab bots telegraph then charge, Bee bots dive-bomb from above. They're faster and more numerous the farther you run. You don't fight them — you *ditch* them. Spin-dashing through or homing off one knocks it spinning out for a few seconds.
- **Getting hit** with rings: they scatter as physical rings you can re-collect. Getting hit with zero rings: lose a life and respawn at your last gem.
- Distance milestones every 500 m raise enemy aggression.
- Best score/distance/gems persist in `localStorage`.

## World & tech

- Deterministic heightfield terrain (`src/heightfield.js`, pure/no-three) streamed in 64 m chunks (5×5 around the player) with vertex-colored low-poly geometry, instanced palms/rocks/flowers, water, and drifting clouds.
- Sonic is a fully procedural low-poly model (`src/sonic.js`) with run-cycle/spin-ball animation; momentum running with slope physics (downhill = faster).
- Procedural WebAudio SFX + chiptune music loop (`src/audio.js`), no assets.
- Modules: `world.js` (terrain streaming), `pickups.js` (rings/gems/scatter), `enemies.js` (robot AI), `sonic.js`, `input.js`, `audio.js`, `game.js` (core loop).
