# Blue Burst — Room 01

A 2D Sonic-style platformer for the browser built with three.js. One hand-made room plus an endless scrolling mode, designed to run well on low-end PCs.

## Run it

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # outputs dist/
npm run preview  # serves dist/
```

## Controls

- `Enter`: start / retry.
- `Esc`: pause / resume. In the pause modal, use `↑`/`↓` (or `←`/`→`) to choose between **RESUME** and **QUIT GAME**, then `Enter` to confirm. Quitting returns to the main menu.
- `←` / `→` (or `A` / `D`): move with momentum. Keep running to enter boost.
- `Space` / `W` / `↑`: jump. Press twice in mid-air for a double jump.

## Characters

Pick one in the menu before starting:

| Character | Ability |
|---|---|
| **SONIC** | Highest top speed and fastest boost (660 px/s). Uses the user-supplied Sonic sprite sheet. |
| **VERDA** | Higher jump and **triple jump** (two extra mid-air boosts). |
| **RUBI** | **Starting shield**: absorbs the first hit without losing rings. |
| **AURA** | **Flight**: hold `Space` in the air (fuel refills on the ground). |

Every character has its own pixel-art design and silhouette. All of them keep the double jump and the inertial movement. Press `Enter` to start endless mode with the selected character.

## Power-ups and lives

Placed along the room (and duplicated in endless mode): **shield** (5 s immunity), **1UP** (extra life), **wings** (7 s flight), **magnet** (attracts rings for 7 s), and **speed** (5 s speed boost). Each is worth 250 points.

You start with **3 lives**. Dying costs one life and restarts the current mode with the same character and score. When all lives are gone, a red **GAME OVER** screen appears.

## Game modes

- **ROOM 01**: reach the blue goal post before the 60-second timer runs out. Click `ROOM 01`.
- **ENDLESS** (`Enter` from the menu): no goal; the level scrolls faster and faster. Survive to earn points from distance, rings and enemies.

In both modes, jump on enemies to defeat them (spin attack), avoid side collisions that cost rings, and stay away from spikes. Running out of time in ROOM 01 shows a red **TIME UP** screen.

## Performance

- Fixed orthographic camera, `MeshBasicMaterial`, no lights, shadows or post-processing.
- Four-layer parallax background (hills, clouds, trees and bushes) using `InstancedMesh`.
- Fixed 960×540 drawing buffer, DPR capped at 1.25, `antialias: false`.
- A single sprite atlas (416×308 px, 56 frames) shared by every sprite.
- Terrain rendered in **1 draw call** (merged geometry with vertex colors); rings and particles use `InstancedMesh`; about 8 draw calls in total.
- Pool of 48 particles, fixed 60 Hz timestep, no per-frame allocations in the hot loops.
- Simulation and rendering pause automatically when the tab is hidden.

## Assets

Rings and enemies: **"8 Color Full Game Sprite & Tiles"** by **Amaweks** (OpenGameArt, CC-BY 4.0). Sonic sprites by **Akitsumi & Cestar**. Verda, Rubi, Aura and the power-up icons are original procedural pixel art. See `CREDITS.md`. Regenerate the atlas with `python tools/build_atlas.py`.

Not affiliated with Sega. Unofficial, non-commercial tech demo.
