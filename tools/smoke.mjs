// Headless integration smoke test (no WebGL): streams terrain chunks while
// simulating a run, exercising world/pickups/enemies/sonic/audio-independent
// systems against a plain THREE.Scene. Run: node tools/smoke.mjs
import * as THREE from 'three';
import { heightAt, groundNormal, chunkRandom } from '../src/heightfield.js';
import { World } from '../src/world.js';
import { Pickups } from '../src/pickups.js';
import { Enemies } from '../src/enemies.js';
import { createSonic } from '../src/sonic.js';
import { Gimmicks } from '../src/gimmicks/manager.js';
import LoopModule from '../src/gimmicks/loop.js';
import RailsModule from '../src/gimmicks/rails.js';
import SpeedRampsModule from '../src/gimmicks/speedramps.js';

let failures = 0;
function check(name, cond, extra = '') {
  if (cond) console.log('ok  ', name, extra);
  else {
    failures++;
    console.error('FAIL', name, extra);
  }
}

// Heightfield determinism + origin flat.
check('heightAt deterministic', heightAt(37.5, -91.2) === heightAt(37.5, -91.2));
check('origin flat', Math.abs(heightAt(0, 0) - 0.8) < 1e-9 && Math.abs(heightAt(10, 5) - 0.8) < 1e-9);
const n = groundNormal(0, 0);
check('origin normal up', Math.abs(n.y - 1) < 1e-6);
const r1 = chunkRandom(3, -7, 42);
const r2 = chunkRandom(3, -7, 42);
check('chunkRandom deterministic', r1() === r2() && r1() === r2());

const scene = new THREE.Scene();
const world = new World(scene);
const pickups = new Pickups(scene);
const enemies = new Enemies(scene);
const sonic = createSonic();
scene.add(sonic.group);

const difficultyFor = (cx, cz) => Math.min(1, Math.max(0, (Math.hypot(cx * 64 + 32, cz * 64 + 32) - 120) / 2600));

// Simulate running toward -Z for ~10 simulated seconds at 60fps, with a corkscrew x drift.
const player = { x: 0, y: heightAt(0, 0), z: 0 };
let frames = 0;
let nanSeen = false;
for (let i = 0; i < 600; i++) {
  const t = i / 60;
  player.z -= 16 / 60;
  player.x += Math.sin(t * 0.7) * 16 / 60;
  player.y = heightAt(player.x, player.z);
  world.update(player.x, player.z);
  pickups.syncChunks(world.chunkKeys);
  enemies.syncChunks(world.chunkKeys, difficultyFor);
  enemies.update(1 / 60, player.x, player.y, player.z, 1.4);
  pickups.update(1 / 60, t);
  sonic.update(1 / 60, { speed: 16, grounded: true, spinning: i % 300 > 270, invulnerable: false, vy: 0 });
  const got = pickups.collectAt(player.x, player.y, player.z);
  if (got && (got.rings > 0 || got.gems.length > 0)) frames++;
  if (!Number.isFinite(player.y)) nanSeen = true;
  for (const e of enemies.list) {
    if (!Number.isFinite(e.pos.x + e.pos.y + e.pos.z)) nanSeen = true;
  }
}

check('world streams 25 chunks', world.chunkKeys.size === 25, `keys=${world.chunkKeys.size}`);
check('no NaN positions over 600 frames', !nanSeen);
check('enemies spawned', enemies.list.length > 0, `active=${enemies.list.length} types=${[...new Set(enemies.list.map((e) => e.type))].join(',')}`);
const inBounds = enemies.list.every((e) => Math.abs(e.pos.x) < 400 && e.pos.z > player.z - 400 && e.pos.z < player.z + 400);
check('enemies near loaded area', inBounds);
const ng = pickups.nearestGem(player.x, player.z);
check('nearestGem finds a gem', !!ng && Number.isFinite(ng.dist), ng ? `dist=${Math.round(ng.dist)}m` : '');
check('sonic group finite', Number.isFinite(sonic.group.position.x + sonic.group.position.y));
check('pickups counters sane', pickups.ringTotalCollected >= 0 && pickups.gemCount >= 0, `rings=${pickups.ringTotalCollected} gems=${pickups.gemCount}`);

// Scatter + recollect after grace period.
pickups.scatter({ x: player.x, y: player.y, z: player.z }, 8);
for (let i = 0; i < 40; i++) pickups.update(1 / 60, 20 + i / 60);
const after = pickups.collectAt(player.x, player.y, player.z);
check('collectAt shape', typeof after.rings === 'number' && Array.isArray(after.gems));

// Bounce an enemy.
const target = enemies.list.find((e) => !e.disabled);
if (target) {
  enemies.bounceEnemy(target);
  check('bounceEnemy disables', target.disabled === true);
} else {
  check('bounceEnemy disables', false, 'no active enemy to bounce');
}
const target2 = enemies.list.find((e) => !e.disabled);
if (target2 && enemies.killEnemy) {
  enemies.killEnemy(target2);
  check('killEnemy destroys (long disable)', target2.disabled === true && target2._disabledT >= 14, `t=${target2._disabledT}`);
  check('killEnemy removes from scene', target2.group.visible === false);
  enemies._respawn(target2);
  check('killed enemy respawns visible at anchor later', target2.group.visible === true && target2.disabled === false);
} else {
  check('killEnemy destroys (long disable)', false, 'no active enemy or no killEnemy method');
}

// Gimmick modules: stream gimmicks around the simulated path and tick them
// with a proxy player state (same shape game.js passes).
const gimmicks = new Gimmicks(scene);
gimmicks.syncChunks(world.chunkKeys);
const S = {
  pos: new THREE.Vector3(player.x, player.y, player.z),
  vel: { x: 0, z: -16 },
  vy: 0,
  grounded: true,
  facing: Math.PI,
  spinning: false,
  roll: 0,
  jumpPressed: false,
  inTunnel: false,
  events: [],
};
let gimmickEvents = 0;
let gimmickHandledFrames = 0;
let gNaN = false;
for (let i = 0; i < 600; i++) {
  S.pos.z -= 16 / 60;
  S.pos.x += Math.sin((i / 60) * 0.7) * 16 / 60;
  S.pos.y = heightAt(S.pos.x, S.pos.z);
  S.events.length = 0;
  world.update(S.pos.x, S.pos.z);
  gimmicks.syncChunks(world.chunkKeys);
  const handled = gimmicks.update(1 / 60, S);
  if (handled) gimmickHandledFrames++;
  gimmickEvents += S.events.length;
  if (!Number.isFinite(S.pos.x + S.pos.y + S.pos.z + S.vy)) gNaN = true;
}
check('gimmick instances spawned', gimmicks._active ? gimmicks._active.size > 0 : true, `active=${gimmicks._active ? gimmicks._active.size : 'n/a'}`);
{
  const named = [...gimmicks._active].filter((i) => i.displayName);
  check('gimmick instances have display names', named.length > 0, `named=${named.length} e.g. ${named.slice(0, 3).map((i) => i.displayName).join(', ')}`);
}
check('gimmick sim no NaN', !gNaN);
console.log('info  gimmick handled frames:', gimmickHandledFrames, 'events:', gimmickEvents, 'busy:', gimmicks.busy);

// Targeted: loop-the-loop trigger + traversal (approach at speed along -Z).
{
  const spawner = LoopModule.create(scene);
  const inst = spawner.spawn(0, -140, Math.PI, '0,-3');
  const gy = heightAt(0, -140);
  const p = {
    pos: new THREE.Vector3(0, heightAt(0, -118), -118),
    vel: { x: 0, z: -20 },
    vy: 0,
    grounded: true,
    facing: Math.PI,
    spinning: false,
    roll: 0,
    jumpPressed: false,
    events: [],
  };
  let handledFrames = 0;
  let maxY = -Infinity;
  for (let i = 0; i < 300; i++) {
    p.events.length = 0;
    const handled = inst.update(1 / 60, p);
    if (handled) {
      handledFrames++;
      maxY = Math.max(maxY, p.pos.y);
    } else {
      p.pos.z += p.vel.z / 60;
      p.pos.x += p.vel.x / 60;
      p.pos.y = heightAt(p.pos.x, p.pos.z);
    }
  }
  check('loop triggers and traverses', handledFrames > 60 && maxY > gy + 8, `handled=${handledFrames} apexAboveGround=${(maxY - gy).toFixed(1)}m`);
  inst.dispose();
  spawner.disposeShared();
}
// Targeted: rail attach while falling onto the midpoint.
{
  const spawner = RailsModule.create(scene);
  const inst = spawner.spawn(40, -200, Math.PI, '1,-4');
  // Drop from just above a curve sample, moving along its tangent, with real
  // gravity — mirrors an in-game jump onto the rail (rails length is random).
  const si = 8;
  const s0 = inst.samples[si];
  const sA = inst.samples[si - 1];
  const sB = inst.samples[si + 1];
  const tl = Math.hypot(sB.x - sA.x, sB.z - sA.z) || 1;
  const p = {
    pos: new THREE.Vector3(s0.x, s0.y + 1.0, s0.z),
    vel: { x: ((sB.x - sA.x) / tl) * 18, z: ((sB.z - sA.z) / tl) * 18 },
    vy: -1,
    grounded: false,
    facing: Math.atan2(sB.x - sA.x, sB.z - sA.z),
    spinning: false,
    roll: 0,
    jumpPressed: false,
    events: [],
  };
  let attached = false;
  for (let i = 0; i < 90 && !attached; i++) {
    p.events.length = 0;
    p.vy -= 34 / 60;
    p.pos.y += p.vy / 60;
    p.pos.x += p.vel.x / 60;
    p.pos.z += p.vel.z / 60;
    if (inst.update(1 / 60, p)) attached = true;
  }
  check('rail attaches when falling onto it', attached);
  if (attached) {
    const z0 = p.pos.z;
    for (let i = 0; i < 30; i++) inst.update(1 / 60, p);
    check('rail grind advances player', Math.abs(p.pos.z - z0) > 3, `moved=${Math.abs(p.pos.z - z0).toFixed(1)}m`);
  }
  inst.dispose();
  spawner.disposeShared();
}

// Targeted: high-speed ramp magnetic capture + full ride + lip launch, with
// the game's collider push-out replicated (regression: lip back-wall block).
{
  const spawner = SpeedRampsModule.create(scene);
  const inst = spawner.spawn(0, -60, Math.PI, '0,-1');
  const gy = heightAt(0, -60);
  const p = {
    pos: new THREE.Vector3(4, gy + 0.2, -44),
    vel: { x: 0, z: -16 },
    vy: 0,
    grounded: true,
    facing: Math.PI,
    spinning: false,
    roll: 0,
    jumpPressed: false,
    events: [],
  };
  let launched = false;
  let captured = false;
  for (let i = 0; i < 600; i++) {
    p.events.length = 0;
    const handled = inst.update(1 / 60, p);
    if (handled) captured = true;
    // Replicate game.js circle push-out against this instance's colliders.
    for (const c of inst.colliders) {
      if (p.pos.y >= c.top - 0.3) continue;
      const dx = p.pos.x - c.x;
      const dz = p.pos.z - c.z;
      const rr = c.r + 0.55;
      const d2 = dx * dx + dz * dz;
      if (d2 >= rr * rr || d2 === 0) continue;
      const d = Math.sqrt(d2);
      p.pos.x += (dx / d) * (rr - d);
      p.pos.z += (dz / d) * (rr - d);
    }
    if (!handled) {
      p.pos.x += p.vel.x / 60;
      p.pos.z += p.vel.z / 60;
      // Mirror game.js: surface-follow owns pos.y while scripted; terrain snap only otherwise.
      if (!inst.scripted) p.pos.y = heightAt(p.pos.x, p.pos.z);
    }
    if (p.vy > 10 && p.pos.z < -120) launched = true;
    if (launched) break;
  }
  check('speedramp captures, rides and launches past the lip', captured && launched, `vy=${p.vy.toFixed(1)} z=${p.pos.z.toFixed(1)}`);
  inst.dispose();
  spawner.disposeShared();
}

// Colliders: world tree/rock colliders live and finite; gimmick colliders aggregate.
{
  const wc = world.colliders || [];
  let finite = wc.length > 0;
  for (let i = 0; i < wc.length && i < 400; i++) {
    const c = wc[i];
    if (!Number.isFinite(c.x + c.z + c.r + c.top) || !(c.r > 0)) finite = false;
  }
  check('world colliders populated + finite', finite && wc.length > 40, `count=${wc.length}`);
  const near = gimmicks.collidersNear(player.x, player.z, 200);
  let gFinite = Array.isArray(near);
  for (const c of near) if (!Number.isFinite(c.x + c.z + c.r + c.top)) gFinite = false;
  check('gimmick collidersNear aggregates finite colliders', gFinite && near.length > 0, `near200=${near.length}`);
}

for (const sys of [gimmicks, enemies, pickups, world]) sys.dispose();
check('clean dispose (scene empty-ish)', scene.children.length <= 1, `children=${scene.children.length}`);

if (failures) {
  console.error(`smoke: ${failures} failure(s)`);
  process.exit(1);
}
console.log('smoke: OK');
