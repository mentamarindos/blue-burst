// Blue Burst 3D — Emerald Run. Core loop: third-person momentum running in an
// infinite Green-Hill world. Collect rings & gems, DITCH the robots (outrun,
// sidestep chargers, spin-dash through, homing-bounce off them to escape).
// Enemy contact scatters your rings; hit with zero rings costs a life.
import * as THREE from 'three';
import { heightAt, groundNormal } from './heightfield.js';
import { World } from './world.js';
import { createSonic } from './sonic.js';
import { Enemies } from './enemies.js';
import { Pickups, GEM_NAMES } from './pickups.js';
import { createAudio } from './audio.js';
import { createInput } from './input.js';
import { Gimmicks } from './gimmicks/manager.js';

const SAVE_KEY = 'blue-burst-3d-best-v1';
const GRAVITY = 34;
const JUMP_V = 13.5;
const MAX_RUN = 27;
const MAX_BOOST = 52;
const REVERSE_MAX = 7;
const BASE_FOV = 70;
const BOOST_FOV = 96;

function loadBest() {
  try {
    return JSON.parse(localStorage.getItem(SAVE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}
function saveBest(b) {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(b));
  } catch {}
}
function clamp(v, a, b) {
  return v < a ? a : v > b ? b : v;
}
function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export async function startGame() {
  const canvas = document.getElementById('game');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  // Adaptive resolution: start at a modest cap, auto-tune to hold ~60fps.
  const DPR_STEPS = [1.5, 1.25, 1.0, 0.85];
  let dprIdx = 0;
  const startDpr = Math.min(window.devicePixelRatio || 1, DPR_STEPS[0]);
  renderer.setPixelRatio(startDpr);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8fd8ff);
  scene.fog = new THREE.Fog(0x8fd8ff, 90, 215);

  const camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.1, 600);

  const audio = createAudio();
  const input = createInput(canvas);
  const world = new World(scene);
  const sonic = createSonic();
  scene.add(sonic.group);
  const enemies = new Enemies(scene);
  const pickups = new Pickups(scene);
  const gimmicks = new Gimmicks(scene);
  const tunnelLight = new THREE.PointLight(0xffa040, 0, 20, 1.6);
  scene.add(tunnelLight);
  let scriptedSpinning = false;
  let scriptedRoll = 0;
  let inTunnelNow = false;

  // --- burst particles (simple instanced tetra pool) ---
  const BURST_MAX = 240;
  const burstMesh = new THREE.InstancedMesh(
    new THREE.TetrahedronGeometry(0.16),
    new THREE.MeshBasicMaterial({ color: 0xffffff }),
    BURST_MAX,
  );
  burstMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  burstMesh.frustumCulled = false;
  burstMesh.count = BURST_MAX;
  scene.add(burstMesh);
  const bursts = Array.from({ length: BURST_MAX }, () => ({ life: 0, x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, s: 1 }));
  let burstCursor = 0;
  const bd = new THREE.Object3D();
  const bcol = new THREE.Color();
  function spawnBurst(x, y, z, colorHex, n = 10, power = 5) {
    bcol.setHex(colorHex);
    for (let i = 0; i < n; i++) {
      const p = bursts[burstCursor];
      const ci = burstCursor;
      burstCursor = (burstCursor + 1) % BURST_MAX;
      p.life = 0.45 + Math.random() * 0.25;
      p.x = x; p.y = y; p.z = z; p.s = 0.7 + Math.random() * 0.8;
      const a = Math.random() * Math.PI * 2;
      const e = Math.random() * Math.PI - Math.PI / 2;
      const sp = power * (0.4 + Math.random() * 0.8);
      p.vx = Math.cos(a) * Math.cos(e) * sp;
      p.vy = Math.abs(Math.sin(e)) * sp + 2;
      p.vz = Math.sin(a) * Math.cos(e) * sp;
      burstMesh.setColorAt(ci, bcol);
    }
    if (burstMesh.instanceColor) burstMesh.instanceColor.needsUpdate = true;
  }
  function updateBursts(dt) {
    for (let i = 0; i < BURST_MAX; i++) {
      const p = bursts[i];
      if (p.life > 0) {
        p.life -= dt;
        p.vy -= 18 * dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        const gh = heightAt(p.x, p.z) + 0.15;
        if (p.y < gh) p.y = gh;
      }
      const s = p.life > 0 ? p.s * Math.min(1, p.life * 3) : 0;
      bd.position.set(p.x, p.y, p.z);
      bd.rotation.set(p.x * 3 + i, p.y * 2, i);
      bd.scale.setScalar(Math.max(0.0001, s));
      bd.updateMatrix();
      burstMesh.setMatrixAt(i, bd.matrix);
    }
    burstMesh.instanceMatrix.needsUpdate = true;
  }

  // --- DOM ---
  const $ = (id) => document.getElementById(id);
  const el = {
    hud: $('hud'), rings: $('rings-count'), gems: $('gems-count'), lives: $('lives-count'),
    score: $('score-val'), mult: $('mult-val'), boostFill: $('boost-fill'), speed: $('speed-val'),
    dist: $('dist-val'), gemArrow: $('gem-arrow'), gemDist: $('gem-dist'), toast: $('toast'),
    menu: $('menu'), bestLine: $('best-line'), gameover: $('gameover'), finalStats: $('final-stats'),
    pause: $('pause'), touch: $('touch'),
  };
  let toastTimer = 0;
  function toast(text, dur = 1400) {
    if (!el.toast) return;
    el.toast.textContent = text;
    el.toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add('hidden'), dur);
  }

  let best = loadBest();
  function refreshBestLine() {
    if (!el.bestLine) return;
    el.bestLine.textContent =
      best.score != null
        ? `RÉCORD — Puntos: ${best.score} · Distancia: ${Math.floor(best.dist || 0)}m · Gemas: ${best.gems || 0}`
        : 'Sin récords todavía. ¡A correr!';
  }
  refreshBestLine();

  // --- run state ---
  let state = 'menu'; // menu | playing | paused | over
  const pos = new THREE.Vector3(0, 0, 0);
  pos.y = heightAt(0, 0);
  const vel = { x: 0, z: 0 };
  let vy = 0;
  let grounded = true;
  let facing = Math.PI; // heading angle, forward = (sin, cos) → -Z
  let camYaw = 0;
  let camPitch = 0.34;
  let camDist = 9;
  let jumpCutUsed = false;

  let rings = 0;
  let gemsGot = 0;
  let score = 0;
  let lives = 3;
  let boostMeter = 50;
  let streak = 0;
  let streakT = 0;
  let odometer = 0;
  let milestone = 0;
  let invulnT = 0;
  let spinT = 0;
  let dashCd = 0;
  let homing = null; // {enemy, t}
  let homingCd = 0;
  let airChain = 0;
  let shakeT = 0;
  let checkpoint = { x: 0, z: 0 };
  let elapsed = 0;
  let chunkKeyStr = '';
  // Anti-stuck safety net state (see the detector in step() and
  // guardFinitePlayer() below).
  let lastGood = { x: 0, y: 0, z: 0, vx: 0, vz: 0, vy: 0 }; // last finite grounded snapshot
  const stuckSamples = []; // {t, x, z} XZ history over the trailing 0.6s
  let stuckIntentT = 0; // seconds of continuous move intent (input or scripted-busy)
  let stuckLatched = false; // recovery already fired for this episode
  let stuckLatchT = 0; // elapsed time the latch was set (re-arms after 1.2s)
  let lastRecoveryT = -100; // elapsed time of the last stuck recovery
  let lastRecoveryX = 0;
  let lastRecoveryZ = 0;
  let normalMoveT = 0; // seconds sustained above 2 u/s (resets the escalation)
  let gimmickSuppressT = 0; // seconds to keep gimmicks.update from re-owning the player after a busy-stuck recovery

  const difficultyFor = (cx, cz) => {
    const wx = cx * 64 + 32;
    const wz = cz * 64 + 32;
    return clamp((Math.hypot(wx, wz) - 120) / 2600, 0, 1);
  };
  const aggression = () => 1 + Math.min(1, odometer / 6000);

  function syncWorldChunks() {
    const keys = world.chunkKeys;
    const str = [...keys].sort().join('|');
    if (str === chunkKeyStr) return;
    chunkKeyStr = str;
    pickups.syncChunks(keys);
    enemies.syncChunks(keys, difficultyFor);
    gimmicks.syncChunks(keys);
  }

  function resetRun() {
    pos.set(0, heightAt(0, 0), 0);
    vel.x = 0; vel.z = 0; vy = 0;
    grounded = true;
    facing = Math.PI;
    camYaw = 0; camPitch = 0.34; camDist = 9;
    rings = 0; gemsGot = 0; score = 0; lives = 3;
    boostMeter = 50; streak = 0; streakT = 0;
    odometer = 0; milestone = 0; invulnT = 0; spinT = 0; dashCd = 0;
    homing = null; homingCd = 0; airChain = 0; shakeT = 0;
    scriptedSpinning = false; scriptedRoll = 0; inTunnelNow = false;
    checkpoint = { x: 0, z: 0 };
    elapsed = 0;
    chunkKeyStr = '';
    lastGood = { x: pos.x, y: pos.y, z: pos.z, vx: 0, vz: 0, vy: 0 };
    clearStuckHistory();
    lastRecoveryT = -100;
    lastRecoveryX = 0;
    lastRecoveryZ = 0;
    gimmickSuppressT = 0;
    world.update(pos.x, pos.z);
    syncWorldChunks();
  }

  function startRun() {
    audio.init();
    audio.setMuted(best.muted === true);
    resetRun();
    state = 'playing';
    el.menu.classList.add('hidden');
    el.gameover.classList.add('hidden');
    el.pause.classList.add('hidden');
    el.hud.classList.remove('hidden');
    if ('ontouchstart' in window && el.touch) el.touch.classList.remove('hidden');
    audio.startMusic();
    toast('¡A POR LAS GEMAS!', 1600);
  }

  function gameOver() {
    state = 'over';
    audio.stopMusic();
    audio.gameOver();
    const isBest = !best.score || score > best.score;
    if (isBest || (best.dist || 0) < odometer) {
      best = {
        score: Math.max(best.score || 0, Math.floor(score)),
        dist: Math.max(best.dist || 0, Math.floor(odometer)),
        gems: Math.max(best.gems || 0, gemsGot),
        muted: best.muted === true,
      };
      saveBest(best);
    }
    refreshBestLine();
    if (el.finalStats) {
      el.finalStats.textContent =
        `PUNTOS ${Math.floor(score)} · DISTANCIA ${Math.floor(odometer)}m · GEMAS ${gemsGot}` +
        (isBest ? ' · ¡RÉCORD!' : '');
    }
    el.hud.classList.add('hidden');
    if (el.touch) el.touch.classList.add('hidden');
    el.gameover.classList.remove('hidden');
  }

  function toMenu() {
    state = 'menu';
    audio.stopMusic();
    el.pause.classList.add('hidden');
    el.gameover.classList.add('hidden');
    el.hud.classList.add('hidden');
    if (el.touch) el.touch.classList.add('hidden');
    el.menu.classList.remove('hidden');
    resetRun();
  }

  function togglePause() {
    if (state === 'playing') {
      state = 'paused';
      audio.stopMusic();
      el.pause.classList.remove('hidden');
    } else if (state === 'paused') {
      state = 'playing';
      el.pause.classList.add('hidden');
      audio.startMusic();
    }
  }

  // --- buttons ---
  const onClick = (id, fn) => {
    const b = $(id);
    if (b) b.addEventListener('click', fn);
  };
  onClick('start-btn', startRun);
  onClick('retry-btn', startRun);
  onClick('menu-btn', toMenu);
  onClick('resume-btn', togglePause);
  onClick('quit-btn', toMenu);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  });

  // --- physics helpers ---
  function hurt(fromX, fromZ) {
    if (invulnT > 0 || state !== 'playing') return;
    audio.hurt();
    shakeT = 0.35;
    streak = 0;
    if (rings > 0) {
      const n = Math.min(rings, 16);
      pickups.scatter({ x: pos.x, y: pos.y, z: pos.z }, n);
      rings = 0;
      invulnT = 2;
      const dx = pos.x - fromX;
      const dz = pos.z - fromZ;
      const d = Math.hypot(dx, dz) || 1;
      vel.x = (dx / d) * 11;
      vel.z = (dz / d) * 11;
      vy = 7;
      grounded = false;
      spinT = 0;
      toast('¡ANILLOS PERDIDOS!', 1200);
      spawnBurst(pos.x, pos.y + 1, pos.z, 0xff4060, 10, 6);
    } else {
      lives--;
      if (lives <= 0) {
        gameOver();
        return;
      }
      toast('¡SIN ANILLOS! -1 VIDA', 1500);
      pos.set(checkpoint.x, heightAt(checkpoint.x, checkpoint.z), checkpoint.z);
      vel.x = 0; vel.z = 0; vy = 0;
      invulnT = 3;
      spinT = 0;
      homing = null;
      clearStuckHistory();
      gimmickSuppressT = Math.max(gimmickSuppressT, 0.5);
      lastGood = { x: pos.x, y: pos.y, z: pos.z, vx: 0, vz: 0, vy: 0 };
      world.update(pos.x, pos.z);
      syncWorldChunks();
    }
  }

  function doJump() {
    vy = JUMP_V;
    grounded = false;
    jumpCutUsed = false;
    airChain = 0;
    audio.jump();
  }

  // Solid-object collision: push Sonic out of obstacle circles (tree trunks,
  // rocks, pillars, tunnel/ramp walls) and cancel velocity into them.
  const PLAYER_R = 0.55;
  function collideCircle(c) {
    if (pos.y >= c.top - 0.3) return;
    let dx = pos.x - c.x;
    let dz = pos.z - c.z;
    const rr = c.r + PLAYER_R;
    let d2 = dx * dx + dz * dz;
    if (d2 >= rr * rr) return;
    let d = Math.sqrt(d2);
    let nx;
    let nz;
    if (d < 1e-4) {
      nx = -Math.sin(facing);
      nz = -Math.cos(facing);
      d = 0;
    } else {
      nx = dx / d;
      nz = dz / d;
    }
    const push = rr - d;
    pos.x += nx * push;
    pos.z += nz * push;
    const vn = vel.x * nx + vel.z * nz;
    if (vn < 0) {
      vel.x -= nx * vn;
      vel.z -= nz * vn;
    }
  }
  function resolveColliders() {
    const near = gimmicks.collidersNear ? gimmicks.collidersNear(pos.x, pos.z, 34) : [];
    const worldCols = world.colliders || [];
    for (let pass = 0; pass < 2; pass++) {
      for (const c of worldCols) collideCircle(c);
      for (const c of near) collideCircle(c);
    }
  }

  function clearStuckHistory() {
    stuckSamples.length = 0;
    stuckIntentT = 0;
    stuckLatched = false;
    stuckLatchT = 0;
    normalMoveT = 0;
  }

  // NaN belt-and-braces: a gimmick module writing garbage into S.pos/S.vel
  // must never strand the player. Restore the last finite grounded
  // snapshot and zero velocity. Called at the end of every step, and on
  // the homing early-return path (which bypasses the end of step()).
  function guardFinitePlayer() {
    const finite =
      Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(pos.z) &&
      Number.isFinite(vel.x) && Number.isFinite(vel.z) && Number.isFinite(vy);
    if (!finite) {
      if (Number.isFinite(lastGood.x) && Number.isFinite(lastGood.y) && Number.isFinite(lastGood.z)) {
        pos.set(lastGood.x, lastGood.y, lastGood.z);
      } else {
        pos.set(0, heightAt(0, 0), 0);
      }
      vel.x = 0; vel.z = 0; vy = 0;
      grounded = true;
      spinT = 0;
      homing = null;
      jumpCutUsed = true;
      scriptedSpinning = false;
      scriptedRoll = 0;
      inTunnelNow = false;
      gimmickSuppressT = Math.max(gimmickSuppressT, 0.5);
      clearStuckHistory();
    }
    if (!Number.isFinite(facing)) facing = Math.PI;
  }

  // Shared ring/gem credit (pickups + gimmick modules emit the same rewards).
  function ringCredit(n) {
    if (n <= 0) return;
    rings += n;
    streak += n;
    streakT = 2.5;
    boostMeter = Math.min(100, boostMeter + n * 3);
    const mult = 1 + Math.min(7, Math.floor(streak / 10));
    score += n * 10 * mult;
  }

  function handleGem(g) {
    gemsGot++;
    streak += 5;
    streakT = 2.5;
    const mult = 1 + Math.min(7, Math.floor(streak / 10));
    score += 1000 * mult;
    const name = GEM_NAMES[g.colorIdx] || '';
    toast(`¡GEMA ${name}! +${1000 * mult}`, 1600);
    audio.gem();
    spawnBurst(g.x, g.y, g.z, [0x35e0ff, 0xff5fa2, 0x57ff8a, 0xb47aff, 0xffd23f][g.colorIdx] || 0xffffff, 18, 8);
    checkpoint = { x: Math.round(g.x), z: Math.round(g.z) };
    boostMeter = Math.min(100, boostMeter + 40);
  }

  function drainEvents(evts) {
    let ringN = 0;
    for (const ev of evts) {
      if (ev.type === 'sound') {
        if (audio[ev.name]) audio[ev.name]();
      } else if (ev.type === 'burst') {
        spawnBurst(ev.x, ev.y, ev.z, ev.color || 0xffffff, ev.n || 8, ev.power || 5);
      } else if (ev.type === 'ring') {
        ringN++;
      } else if (ev.type === 'gem') {
        handleGem(ev);
      } else if (ev.type === 'score') {
        score += ev.amount || 0;
      } else if (ev.type === 'toast') {
        toast(ev.text, ev.dur || 1200);
      }
    }
    if (ringN > 0) {
      ringCredit(ringN);
      audio.ring();
    }
    evts.length = 0;
  }

  function step(dt) {
    elapsed += dt;
    if (invulnT > 0) invulnT -= dt;
    if (dashCd > 0) dashCd -= dt;
    if (homingCd > 0) homingCd -= dt;
    if (spinT > 0) spinT -= dt;
    if (streakT > 0) {
      streakT -= dt;
      if (streakT <= 0) streak = 0;
    }
    if (gimmickSuppressT > 0) gimmickSuppressT -= dt;
    if (gimmickSuppressT > 0) {
      scriptedSpinning = false;
      scriptedRoll = 0;
      inTunnelNow = false;
    }
    // Move intent snapshot for the anti-stuck detector (normal physics
    // reads moveX/moveZ again under `if (!handled)`; scripted-busy frames
    // never reach that code, so capture it here where all paths converge).
    const inputIntentNow = input.moveX !== 0 || input.moveZ !== 0 || input.boostHeld;

    // Camera orbit input (drag/Q/E temporarily offset the yaw).
    const drag = input.consumeDrag();
    if (drag.dx || drag.dy) {
      camYaw -= drag.dx * 0.005;
      camPitch = clamp(camPitch + drag.dy * 0.003, 0.08, 1.2);
    }
    const wheel = input.consumeWheel();
    if (wheel) camDist = clamp(camDist + wheel * 0.01, 6, 18);
    if (input.camLeft) camYaw += 2.4 * dt;
    if (input.camRight) camYaw -= 2.4 * dt;

    // Camera trail: always ease back behind the heading of travel. Prefer the
    // velocity heading while it roughly agrees with facing (< 90° away); when
    // reversing or knocked sideways fall back to facing so the camera never
    // swings around in front of the character.
    const trailSpeed = Math.hypot(vel.x, vel.z);
    let trailHeading = facing;
    if (trailSpeed > 2) {
      const velHeading = Math.atan2(vel.x, vel.z);
      let diff = (velHeading - facing) % (Math.PI * 2);
      if (diff > Math.PI) diff -= Math.PI * 2;
      if (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) < Math.PI / 2) trailHeading = velHeading;
    }
    camYaw = lerpAngle(camYaw, trailHeading + Math.PI, Math.min(1, (trailSpeed > 2 ? 3.0 : 0.8) * dt));

    // Homing dash in progress.
    if (homing) {
      const e = homing.enemy;
      homing.t -= dt;
      const tx = e.pos.x, ty = e.pos.y + 0.9, tz = e.pos.z;
      const k = Math.min(1, dt * 14);
      pos.x += (tx - pos.x) * k;
      pos.y += (ty - pos.y) * k;
      pos.z += (tz - pos.z) * k;
      vel.x = 0; vel.z = 0; vy = 0;
      if (homing.t <= 0 || enemies.list.indexOf(e) === -1 || e.disabled) {
        enemies.bounceEnemy(e);
        spawnBurst(tx, ty, tz, 0xffd23f, 12, 7);
        airChain++;
        score += 50 * airChain * (1 + Math.min(7, Math.floor(streak / 10)));
        vy = 15;
        grounded = false;
        jumpCutUsed = true;
        homing = null;
        homingCd = 0.3;
        audio.homing();
        facing = Math.atan2(vel.x || Math.sin(facing), vel.z || Math.cos(facing));
      }
      guardFinitePlayer();
      return;
    }

    // Gimmick modules: while a scripted feature (loop/rail/speedramp) owns the
    // player, it drives pos/vel directly and normal physics is skipped.
    const jumpPressed = input.consumeJumpPressed();
    const evts = [];
    const S = {
      pos,
      vel,
      get vy() { return vy; },
      set vy(v) { vy = v; },
      get grounded() { return grounded; },
      set grounded(v) { grounded = !!v; },
      get facing() { return facing; },
      set facing(v) { facing = v; },
      spinning: false,
      roll: 0,
      jumpPressed: false,
      inTunnel: false,
      events: evts,
    };
    let handled = false;
    let gimmickCalled = false;
    // Suppressed briefly after a busy-stuck recovery: a wedged scripted
    // instance would otherwise re-own pos next substep and overwrite the pop.
    if (gimmicks.busy && gimmickSuppressT <= 0) {
      const preGX = pos.x;
      const preGZ = pos.z;
      S.jumpPressed = jumpPressed;
      handled = gimmicks.update(dt, S);
      gimmickCalled = true;
      drainEvents(evts);
      scriptedSpinning = !!S.spinning;
      scriptedRoll = S.roll || 0;
      inTunnelNow = !!S.inTunnel;
      if (handled) {
        // Facing follow for scripted rides (e.g. slide): steering/grip are
        // skipped while handled, so ease facing toward the module-set
        // velocity heading (the slide tangent). Modules that set S.facing
        // themselves already point along travel, making this a near no-op;
        // the <90° gate mirrors the camera trail and never fights a
        // deliberate facing.
        const hs = Math.hypot(vel.x, vel.z);
        if (hs > 2) {
          const vh = Math.atan2(vel.x, vel.z);
          let hd = (vh - facing) % (Math.PI * 2);
          if (hd > Math.PI) hd -= Math.PI * 2;
          if (hd < -Math.PI) hd += Math.PI * 2;
          if (Math.abs(hd) < Math.PI / 2) facing = lerpAngle(facing, vh, Math.min(1, 10 * dt));
        }
        odometer += Math.hypot(pos.x - preGX, pos.z - preGZ);
        const ms = Math.floor(odometer / 500);
        if (ms > milestone) {
          milestone = ms;
          toast(`¡${ms * 500}m! ¡MÁS RÁPIDO!`, 1200);
          audio.milestone();
          spawnBurst(pos.x, pos.y + 1.4, pos.z, 0xffd23f, 14, 7);
        }
      }
    }

    if (!handled) {
    // Jump (ground, or air-triggered homing).
    if (jumpPressed) {
      if (grounded) {
        doJump();
      } else if (homingCd <= 0) {
        // Find nearest active enemy in range.
        let bestE = null;
        let bestD = 8.5;
        for (const e of enemies.list) {
          if (e.disabled) continue;
          const dx = e.pos.x - pos.x;
          const dy = e.pos.y + 0.8 - (pos.y + 0.9);
          const dz = e.pos.z - pos.z;
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (d < bestD) {
            bestD = d;
            bestE = e;
          }
        }
        if (bestE) {
          homing = { enemy: bestE, t: 0.22 };
          audio.homing();
          return;
        }
      }
    }
    if (grounded) jumpCutUsed = false;
    if (!input.jumpHeld && !grounded && vy > 4 && !jumpCutUsed) {
      vy *= 0.45;
      jumpCutUsed = true;
    }

    // Steering (merged controls): A/D steer facing, W/S run/brake along it.
    // Sign check: forward = (sinθ, cosθ), so at θ=π d(forward)/dθ = (-1, 0).
    // Increasing θ therefore turns toward screen-left; left (moveX<0) adds,
    // right (moveX>0) subtracts — pressing right rotates forward toward +X,
    // the trailing camera's right.
    const mx = input.moveX;
    const mz = input.moveZ;
    const steerSpeed = Math.hypot(vel.x, vel.z);
    const turnRate = grounded
      ? 3.6 + (3.0 - 3.6) * clamp((steerSpeed - 5) / (52 - 5), 0, 1)
      : 1.3;
    if (mx < 0) facing += turnRate * dt;
    else if (mx > 0) facing -= turnRate * dt;

    // Spin dash launch.
    if (input.consumeDashPressed() && grounded && dashCd <= 0) {
      const fx = Math.sin(facing);
      const fz = Math.cos(facing);
      vel.x = fx * 42;
      vel.z = fz * 42;
      spinT = 0.7;
      dashCd = 1.1;
      audio.dash();
      spawnBurst(pos.x, pos.y + 0.4, pos.z, 0x5aa7ff, 8, 4);
    }

    const boosting = input.boostHeld && boostMeter > 0 && mz > 0;
    if (boosting) boostMeter = Math.max(0, boostMeter - 26 * dt);
    const maxSpeed = boosting ? MAX_BOOST : MAX_RUN;
    const faceX = Math.sin(facing);
    const faceZ = Math.cos(facing);
    let fwdSpeed = vel.x * faceX + vel.z * faceZ;

    // Accelerate / brake / friction along facing. Forward (and reverse)
    // accel is gated at its cap so the soft-cap decay below (22/s grounded)
    // is not out-run by the 130/s² throttle; slope/spin-dash overspeed above
    // a cap still bleeds off through the cap instead.
    if (mz > 0) {
      if (fwdSpeed < maxSpeed) {
        const accel = grounded ? (spinT > 0 ? 6 : 180) : 32;
        vel.x += faceX * accel * dt;
        vel.z += faceZ * accel * dt;
      }
    } else if (mz < 0) {
      if (fwdSpeed > 0.5) {
        // Brake: strong exponential decay of the whole velocity.
        const br = Math.exp(-8 * dt);
        vel.x *= br; vel.z *= br;
      } else if (fwdSpeed > -REVERSE_MAX) {
        const accel = grounded ? 180 : 32;
        vel.x -= faceX * accel * dt;
        vel.z -= faceZ * accel * dt;
      }
    } else if (grounded) {
      const fr = Math.exp(-6 * dt);
      vel.x *= fr; vel.z *= fr;
    } else {
      const fr = Math.exp(-0.12 * dt);
      vel.x *= fr; vel.z *= fr;
    }

    // Soft caps on the forward/reverse speed components: scale the whole
    // velocity (direction preserved for the grip below) so the component
    // walks toward its cap at 22/s grounded / 3/s airborne.
    let sp = Math.hypot(vel.x, vel.z);
    fwdSpeed = vel.x * faceX + vel.z * faceZ;
    const capDec = (grounded ? 22 : 3) * dt;
    if (fwdSpeed > maxSpeed) {
      const targetFwd = Math.max(maxSpeed, fwdSpeed - capDec);
      const s = targetFwd / fwdSpeed;
      vel.x *= s; vel.z *= s;
    } else if (fwdSpeed < -REVERSE_MAX) {
      const targetFwd = Math.min(-REVERSE_MAX, fwdSpeed + capDec);
      const s = targetFwd / fwdSpeed;
      vel.x *= s; vel.z *= s;
    }
    sp = Math.hypot(vel.x, vel.z);

    // Slope force (downhill accelerates, uphill drags).
    if (grounded && sp > 0.5) {
      const e = 1.2;
      const gx = (heightAt(pos.x + e, pos.z) - heightAt(pos.x - e, pos.z)) / (2 * e);
      const gz = (heightAt(pos.x, pos.z + e) - heightAt(pos.x, pos.z - e)) / (2 * e);
      const dxn = vel.x / sp;
      const dzn = vel.z / sp;
      const grade = gx * dxn + gz * dzn; // >0 uphill ahead
      vel.x -= dxn * grade * 30 * dt;
      vel.z -= dzn * grade * 30 * dt;
    }

    // Wading: deep water (terrain below y=-1.2) drags and splashes.
    if (grounded) {
      const depth = -1.2 - heightAt(pos.x, pos.z);
      if (depth > 0.25) {
        const dragF = Math.exp(-1.6 * dt);
        vel.x *= dragF;
        vel.z *= dragF;
        if (Math.random() < dt * 7) {
          spawnBurst(pos.x, -1.0, pos.z, 0x7fd4ff, 3, 2.5);
        }
      }
    }

    // Grip: rotate the planar velocity toward facing (or facing+π while
    // reversing), preserving speed. Recomputed after accel/caps/slope/wading
    // so the surviving direction is what gets aligned; skipped below 0.5 m/s
    // so the character can turn in place freely.
    {
      const gripSpeed = Math.hypot(vel.x, vel.z);
      if (gripSpeed >= 0.5) {
        const gripFwd = vel.x * faceX + vel.z * faceZ;
        const reversing = mz < 0 && gripFwd < 0;
        const targetAng = reversing ? facing + Math.PI : facing;
        const curAng = Math.atan2(vel.x, vel.z);
        const newAng = lerpAngle(curAng, targetAng, Math.min(1, (grounded ? 14 : 1.6) * dt));
        vel.x = Math.sin(newAng) * gripSpeed;
        vel.z = Math.cos(newAng) * gripSpeed;
      }
    }

    const prevX = pos.x;
    const prevZ = pos.z;
    pos.x += vel.x * dt;
    pos.z += vel.z * dt;
    odometer += Math.hypot(pos.x - prevX, pos.z - prevZ);

    // Milestones.
    const ms = Math.floor(odometer / 500);
    if (ms > milestone) {
      milestone = ms;
      toast(`¡${ms * 500}m! ¡MÁS RÁPIDO!`, 1200);
      audio.milestone();
      spawnBurst(pos.x, pos.y + 1.4, pos.z, 0xffd23f, 14, 7);
    }

    // Vertical.
    vy -= GRAVITY * dt;
    if (vy < -42) vy = -42;
    pos.y += vy * dt;
    const gh = heightAt(pos.x, pos.z);
    const wasGrounded = grounded;
    if (pos.y <= gh) {
      if (!wasGrounded && vy < -3) {
        airChain = 0;
        spawnBurst(pos.x, gh + 0.2, pos.z, 0xd8c9a3, 6, 3);
      }
      pos.y = gh;
      vy = 0;
      grounded = true;
    } else if (grounded && pos.y - gh < 1.0 && vy <= 0.5) {
      pos.y = gh; // stick to downhill slopes
      vy = 0;
      grounded = true;
    } else {
      grounded = false;
    }
    if (spinT > 0 && !grounded) spinT = 0;

    // Gimmick triggers/path-follows evaluated after normal physics this frame.
    if (!gimmickCalled && gimmickSuppressT <= 0) {
      S.jumpPressed = false;
      gimmicks.update(dt, S);
      drainEvents(evts);
      scriptedSpinning = !!S.spinning;
      scriptedRoll = S.roll || 0;
      inTunnelNow = !!S.inTunnel;
    }
    } // end if (!handled)

    resolveColliders();

    // Anti-stuck safety net: every non-homing path converges here (homing
    // returns early above). If the player has move intent (move/boost keys,
    // or a scripted gimmick currently owns them) but barely moved in XZ
    // over the last 0.6s, opposing colliders — or a wedged scripted
    // instance — are pinching them stationary: pop free. A re-stick within
    // 3s at ~the same spot escalates to a forward teleport-pop. Latched to
    // at most one recovery per episode, until displacement resumes.
    if (state === 'playing') {
      const intentNow = inputIntentNow || handled;
      if (intentNow) stuckIntentT += dt;
      else { stuckIntentT = 0; stuckLatched = false; }

      if (Number.isFinite(pos.x) && Number.isFinite(pos.z)) {
        stuckSamples.push({ t: elapsed, x: pos.x, z: pos.z });
        while (stuckSamples.length > 1 && stuckSamples[0].t < elapsed - 0.6) stuckSamples.shift();
        while (stuckSamples.length > 240) stuckSamples.shift();
      } else {
        stuckSamples.length = 0;
      }
      const oldest = stuckSamples[0];
      const span = oldest ? elapsed - oldest.t : 0;
      const dispRaw = oldest ? Math.hypot(pos.x - oldest.x, pos.z - oldest.z) : 0;
      const disp = span >= 0.55 ? dispRaw : Infinity;
      if (span >= 0.55 && disp >= 0.35) stuckLatched = false;
      // A pop that fails to move the player (tall colliders) would otherwise
      // latch forever: re-arm after 1.2s so a still-stuck player escalates.
      if (stuckLatched && elapsed - stuckLatchT >= 1.2) stuckLatched = false;

      // Sustained normal movement (>2 u/s for 3s) resets the escalation.
      const speedNow = Math.max(Math.hypot(vel.x, vel.z) || 0, span >= 0.3 ? dispRaw / span : 0);
      if (speedNow > 2) normalMoveT += dt;
      else normalMoveT = 0;
      if (normalMoveT >= 3) lastRecoveryT = -100;

      if (!stuckLatched && intentNow && stuckIntentT >= 0.55 && disp < 0.35) {
        stuckLatched = true;
        stuckLatchT = elapsed;
        const reStuck = elapsed - lastRecoveryT < 3 &&
          Math.hypot(pos.x - lastRecoveryX, pos.z - lastRecoveryZ) < 2.5;
        lastRecoveryT = elapsed;
        lastRecoveryX = pos.x;
        lastRecoveryZ = pos.z;
        spinT = 0;
        homing = null;
        jumpCutUsed = true; // keep the pop's full height (no jump-cut)
        grounded = false;
        // A scripted instance that owns pos (loop/rail/...) overwrites vy
        // next substep: keep gimmicks.update out briefly so normal physics
        // can actually carry the player clear of the wedge.
        if (handled) gimmickSuppressT = Math.max(gimmickSuppressT, 0.5);
        spawnBurst(pos.x, pos.y + 0.2, pos.z, 0xd8f4ff, reStuck ? 12 : 10, reStuck ? 6 : 5);
        if (reStuck) {
          pos.x += Math.sin(facing) * 3;
          pos.z += Math.cos(facing) * 3;
          const ghN = heightAt(pos.x, pos.z);
          if (pos.y < ghN) pos.y = ghN;
          vy = 9;
          resolveColliders();
          lastRecoveryX = pos.x;
          lastRecoveryZ = pos.z;
          stuckSamples.length = 0; // teleport discontinuity: restart the window
        } else {
          vy = 11;
        }
      }
    }

    // Enemy contact (ditch, don't fight — unless spinning through at speed).
    if (state === 'playing' && invulnT <= 0) {
      for (const e of enemies.list) {
        if (e.disabled) continue;
        const dx = pos.x - e.pos.x;
        const dz = pos.z - e.pos.z;
        const dy = pos.y + 0.9 - e.pos.y;
        const rr = (e.radius || 0.9) + 0.55;
        if (dx * dx + dz * dz < rr * rr && Math.abs(dy) < 1.7) {
          if (spinT > 0) {
            // Spin dash DESTROYS the robot (homing bounce only disables).
            if (enemies.killEnemy) enemies.killEnemy(e);
            else enemies.bounceEnemy(e);
            spawnBurst(e.pos.x, e.pos.y + 1, e.pos.z, 0xff6a3c, 22, 9);
            streak += 2;
            streakT = 2.5;
            const kmult = 1 + Math.min(7, Math.floor(streak / 10));
            score += 200 * kmult;
            if (audio.explosion) audio.explosion();
            else audio.homing();
            invulnT = Math.max(invulnT, 0.6);
          } else {
            hurt(e.pos.x, e.pos.z);
          }
          break;
        }
      }
    }

    // Pickups.
    const got = pickups.collectAt(pos.x, pos.y, pos.z);
    const ringGain = got.rings + got.scattered;
    if (ringGain > 0) {
      ringCredit(ringGain);
      audio.ring();
    }
    for (const g of got.gems) handleGem(g);

    guardFinitePlayer();
    if (grounded && Number.isFinite(pos.x + pos.y + pos.z + vel.x + vel.z + vy)) {
      lastGood.x = pos.x; lastGood.y = pos.y; lastGood.z = pos.z;
      lastGood.vx = vel.x; lastGood.vz = vel.z; lastGood.vy = vy;
    }
  }

  // --- HUD ---
  const hudCache = {};
  function setText(elm, key, val) {
    if (!elm || hudCache[key] === val) return;
    hudCache[key] = val;
    elm.textContent = val;
  }
  function updateHUD() {
    setText(el.rings, 'rings', '' + rings);
    setText(el.gems, 'gems', '' + gemsGot);
    setText(el.lives, 'lives', '♥'.repeat(Math.max(0, lives)));
    setText(el.score, 'score', '' + Math.floor(score));
    const mult = 1 + Math.min(7, Math.floor(streak / 10));
    setText(el.mult, 'mult', mult > 1 ? '×' + mult : '');
    const sp = Math.hypot(vel.x, vel.z);
    setText(el.speed, 'speed', Math.round(sp * 3.2) + ' km/h');
    setText(el.dist, 'dist', Math.floor(odometer) + 'm');
    if (el.boostFill) {
      const bw = boostMeter.toFixed(0) + '%';
      if (hudCache.boostW !== bw) {
        hudCache.boostW = bw;
        el.boostFill.style.width = bw;
      }
    }
    // Gem compass: arrow points toward nearest gem relative to camera yaw.
    const ng = pickups.nearestGem(pos.x, pos.z);
    if (ng && el.gemArrow) {
      const worldAng = Math.atan2(ng.x - pos.x, ng.z - pos.z); // heading-to-gem (forward=(sin,cos))
      const camFwdAng = Math.atan2(-Math.sin(camYaw), -Math.cos(camYaw));
      let rel = camFwdAng - worldAng;
      // Screen arrow: 0deg = up (ahead). Convert: arrow rotation = -rel? tune sign by geometry below.
      const deg = (-rel * 180) / Math.PI;
      el.gemArrow.style.transform = `rotate(${deg.toFixed(1)}deg)`;
      setText(el.gemDist, 'gemdist', Math.round(ng.dist) + 'm');
    } else {
      setText(el.gemDist, 'gemdist', '--m');
    }
  }

  // --- main loop ---
  resetRun();
  let last = performance.now();
  let raf = 0;
  let disposed = false;
  let perfAcc = 0;
  let perfFrames = 0;
  function frame(now) {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const dtRaw = Math.max(0, (now - last) / 1000);
    let dt = Math.min(dtRaw, 0.05);
    last = now;
    if (dt <= 0) dt = 0.001;

    if (input.consumeEscapePressed()) {
      if (state === 'playing' || state === 'paused') togglePause();
    }
    if (input.consumeMutePressed()) {
      best.muted = !(best.muted === true);
      audio.setMuted(best.muted);
      saveBest(best);
      toast(best.muted ? 'SONIDO OFF' : 'SONIDO ON', 700);
    }
    // Click-less flow: Enter starts from the menu, retries from game over,
    // and resumes from pause (togglePause is the existing resume path).
    if (input.consumeEnterPressed()) {
      if (state === 'menu' || state === 'over') startRun();
      else if (state === 'paused') togglePause();
    }

    // Adaptive resolution: measure real frame time over rolling windows and
    // step pixel ratio down/up to hold a smooth frame rate on weak GPUs.
    perfAcc += dtRaw;
    perfFrames++;
    if (perfAcc >= 0.75 && perfFrames > 0) {
      const avg = perfAcc / perfFrames;
      perfAcc = 0;
      perfFrames = 0;
      if (avg > 0.02 && dprIdx < DPR_STEPS.length - 1) {
        dprIdx++;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_STEPS[dprIdx]));
        renderer.setSize(window.innerWidth, window.innerHeight, false);
      } else if (avg < 0.0125 && dprIdx > 0) {
        dprIdx--;
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, DPR_STEPS[dprIdx]));
        renderer.setSize(window.innerWidth, window.innerHeight, false);
      }
    }

    if (state === 'playing') {
      const sub = dt > 1 / 45 ? 2 : 1;
      const sdt = dt / sub;
      for (let i = 0; i < sub && state === 'playing'; i++) step(sdt);
    } else if (state === 'menu') {
      camYaw += dt * 0.18;
      const gh = heightAt(pos.x, pos.z);
      pos.y = gh;
    }

    world.update(pos.x, pos.z);
    syncWorldChunks();
    enemies.update(dt, pos.x, pos.y, pos.z, aggression());
    pickups.update(dt, now / 1000, pos.x, pos.z);
    updateBursts(dt);
    if (input.consumeJumpPressed() && state === 'menu') {
      /* ignore; menu uses button/Enter handled by click */
    }

    // Sonic transform + animation.
    const sp = Math.hypot(vel.x, vel.z);
    sonic.group.position.copy(pos);
    {
      // Slope tilt.
      const fx = Math.sin(facing);
      const fz = Math.cos(facing);
      const rx = fz;
      const rz = -fx;
      const d = 0.9;
      const gradeF = (heightAt(pos.x + fx * d, pos.z + fz * d) - heightAt(pos.x - fx * d, pos.z - fz * d)) / (2 * d);
      const gradeR = (heightAt(pos.x + rx * d, pos.z + rz * d) - heightAt(pos.x - rx * d, pos.z - rz * d)) / (2 * d);
      sonic.group.rotation.order = 'YXZ';
      // Terrain-sampled tilt is wrong while a scripted module owns the
      // player (e.g. on an elevated slide deck, far above the terrain
      // samples) — ride flat (module scriptedRoll still applies below).
      const tiltAmt = state === 'playing' && !gimmicks.busy ? 1 : 0;
      sonic.group.rotation.y = facing;
      sonic.group.rotation.x = -Math.atan(gradeF) * 0.55 * tiltAmt;
      sonic.group.rotation.z = scriptedRoll !== 0 ? scriptedRoll : Math.atan(gradeR) * 0.45 * tiltAmt;
    }
    sonic.update(dt, {
      speed: sp,
      grounded: state !== 'menu' ? grounded : true,
      spinning: spinT > 0 || !!homing || scriptedSpinning,
      invulnerable: invulnT > 0,
      vy,
    });

    // Camera.
    if (shakeT > 0) shakeT -= dt;
    const shakeAmp = shakeT > 0 ? shakeT * 1.6 : 0;
    const shX = shakeAmp ? (Math.random() * 2 - 1) * shakeAmp : 0;
    const shY = shakeAmp ? (Math.random() * 2 - 1) * shakeAmp : 0;
    const target = { x: pos.x, y: pos.y + 2.1, z: pos.z };
    // Pull the camera back slightly with speed (close = fast feel): base camDist, +1.5 at max speed.
    const camDistNow = camDist + clamp(sp / MAX_BOOST, 0, 1) * 1.5;
    const cp = Math.cos(camPitch);
    const cx = target.x + Math.sin(camYaw) * cp * camDistNow;
    const cz = target.z + Math.cos(camYaw) * cp * camDistNow;
    let cy = target.y + Math.sin(camPitch) * camDistNow;
    const cgh = heightAt(cx, cz) + 1.1;
    if (cy < cgh) cy = cgh;
    camera.position.set(cx + shX, cy + shY, cz);
    camera.lookAt(target.x + shX * 0.5, target.y + shY * 0.5, target.z);
    // Wind streaks at high speed (speed sensation).
    if (state === 'playing' && sp > 30 && Math.random() < dt * 26) {
      spawnBurst(
        pos.x - Math.sin(facing) * 1.6 + (Math.random() - 0.5) * 1.4,
        pos.y + 1.1 + (Math.random() - 0.5) * 1.2,
        pos.z - Math.cos(facing) * 1.6 + (Math.random() - 0.5) * 1.4,
        0xcfe9ff,
        1,
        1.2,
      );
    }
    // Tunnel torch light follows Sonic underground.
    if (inTunnelNow && state === 'playing') {
      tunnelLight.position.set(pos.x, pos.y + 2.6, pos.z);
      tunnelLight.intensity = 22 + Math.sin(now * 0.02) * 5;
    } else {
      tunnelLight.intensity = 0;
    }

    // FOV widens smoothly with actual speed (fast feel even without boost held).
    const targetFov = BASE_FOV + clamp(sp / MAX_BOOST, 0, 1) * (BOOST_FOV - BASE_FOV);
    if (Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, 6 * dt);
      camera.updateProjectionMatrix();
    }

    if (state === 'playing') updateHUD();
    renderer.render(scene, camera);
  }
  raf = requestAnimationFrame(frame);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', () => {});
    audio.stopMusic();
    input.dispose();
    enemies.dispose();
    pickups.dispose();
    gimmicks.dispose();
    world.dispose();
    renderer.dispose();
  };
  window.addEventListener('pagehide', dispose);
  return { dispose };
}
