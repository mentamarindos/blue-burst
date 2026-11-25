// Game shell: renderer, fixed camera, state machine, loop. Owns no rendering logic of its own.
import * as THREE from 'three';
import { VIEW_W, VIEW_H, MAX_FRAME_DT, RING_VALUE, ENEMY_VALUE, START_TIME } from './config.js';
import { loadAtlas } from './atlas.js';
import { createLevel } from './level.js';
import { Input } from './input.js';
import { Player } from './player.js';
import { Entities } from './entities.js';
import { Audio } from './audio.js';
import { UI } from './ui.js';

const DEATH_TIME = 0.9;
const KILL_Y = VIEW_H + 60;

export async function startGame(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: 'low-power',
    sortObjects: false,
    stencil: false,
    depth: true,
  });
  renderer.sortObjects = false;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
  renderer.setSize(VIEW_W, VIEW_H, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x0b1226, 1);

  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(0, VIEW_W, 0, VIEW_H, -10, 10);
  camera.position.z = 5;

  const atlas = await loadAtlas();
  let level = createLevel(scene, atlas);
  let mode = 'room';
  let elapsed = 0;
  let distanceScore = 0;
  const input = new Input();
  const player = new Player(atlas, input, level.solids);
  scene.add(player.mesh);

  let entities = null;
  let ui = null;
  let state = 'menu';
  let rings = 0;
  let score = 0;
  let time = START_TIME;
  let deathTimer = 0;
  let lastTimeText = -1;
  let wasAirborneUp = false;
  let audioReady = false;
  const respawnPoint = { x: level.spawn.x, y: level.spawn.y };

  player.respawn(respawnPoint.x, respawnPoint.y);

  // --- hooks given to Entities -------------------------------------------------
  function onRing(value) {
    if (state !== 'playing') return;
    rings++;
    score += value;
    ui.setRings(rings);
    ui.setScore(score);
  }

  function onEnemyKill() {
    if (state !== 'playing') return;
    score += ENEMY_VALUE;
    ui.setScore(score);
  }

  function onHurt() {
    if (state !== 'playing') return;
    if (rings > 0) {
      rings = 0;
      ui.setRings(0);
      ui.toast('HIT!');
    } else {
      die();
    }
  }

  function onCheckpoint(index) {
    if (mode !== 'room') return;
    const cp = level.checkpoints[index];
    if (!cp) return;
    respawnPoint.x = cp.x;
    respawnPoint.y = cp.y;
    if (index === 0) return;
    ui.toast('CHECKPOINT');
    Audio.play('checkpoint');
  }

  function onGoal() {
    if (state !== 'playing' || mode !== 'room') return;
    state = 'clear';
    Audio.play('goal');
    ui.showClear({ rings, score, time: Math.ceil(time) });
  }

  entities = new Entities(scene, atlas, level, {
    onRing,
    onEnemyKill,
    onHurt,
    onGoal,
    onCheckpoint,
  });

  ui = new UI();
  ui.setRings(0);
  ui.setTime(START_TIME);
  ui.setScore(0);
  lastTimeText = START_TIME;

  // --- state transitions -------------------------------------------------------
  function armAudio() {
    if (audioReady) return;
    audioReady = true;
    try {
      Audio.init();
    } catch (err) {
      console.warn('[game] audio init failed', err);
    }
  }

  function startRun(nextMode) {
    armAudio();
    mode = nextMode === 'endless' ? 'endless' : 'room';
    entities.dispose();
    level.dispose();
    level = createLevel(scene, atlas, { endless: mode === 'endless' });
    entities = new Entities(scene, atlas, level, {
      onRing,
      onEnemyKill,
      onHurt,
      onGoal,
      onCheckpoint,
    });
    player.solids = level.solids;

    state = 'playing';
    rings = 0;
    score = 0;
    elapsed = 0;
    distanceScore = 0;
    time = START_TIME;
    deathTimer = 0;
    wasAirborneUp = false;
    respawnPoint.x = level.spawn.x;
    respawnPoint.y = level.spawn.y;
    player.respawn(respawnPoint.x, respawnPoint.y);
    ui.setRings(0);
    ui.setScore(0);
    ui.setTime(mode === 'endless' ? 0 : START_TIME);
    lastTimeText = mode === 'endless' ? 0 : START_TIME;
    ui.hideMenu();
    ui.hideClear();
  }

  function die() {
    if (state !== 'playing') return;
    player.die();
    Audio.play('death');
    wasAirborneUp = false;
    state = 'over';
    const shownTime = mode === 'endless' ? Math.floor(elapsed) : Math.ceil(time > 0 ? time : 0);
    ui.toast('GAME OVER', 1600, true);
    ui.showClear({ rings, score, time: shownTime, over: true });
  }

  function finishFailed() {
    rings = 0;
    ui.setRings(0);
    player.die();
    Audio.play('death');
    state = 'over';
    ui.toast('TIEMPO AGOTADO', 1600, true);
    ui.showClear({ rings: 0, score, time: 0, failed: true });
  }

  function respawn() {
    deathTimer = 0;
    if (time <= 0) {
      finishFailed();
      return;
    }
    rings = 0;
    ui.setRings(0);
    player.respawn(respawnPoint.x, respawnPoint.y);
    entities.resetAll();
    wasAirborneUp = false;
    state = 'playing';
  }

  ui.onStart(() => startRun('room'));
  ui.onEndless(() => startRun('endless'));
  ui.onRestart(() => startRun(mode));

  const onEnter = (event) => {
    if (event.code === 'Enter' && (state === 'menu' || state === 'clear' || state === 'over')) {
      event.preventDefault();
      startRun('endless');
    }
  };
  window.addEventListener('keydown', onEnter);

  // --- loop --------------------------------------------------------------------
  function update(dt) {
    if (state === 'playing') {
      player.update(dt);

      if (mode === 'endless') {
        // Endless treadmill: terrain, hazards and entities slide left faster over time.
        const speed = Math.min(520, 200 + elapsed * 3);
        const net = level.scroll(speed * dt);
        entities.scroll(net);

        distanceScore += (speed * dt) / 10;
        const whole = distanceScore | 0;
        if (whole > 0) {
          score += whole;
          distanceScore -= whole;
          ui.setScore(score);
        }

        const maxX = VIEW_W - player.width - 8;
        if (player.x < 8) player.x = 8;
        else if (player.x > maxX) player.x = maxX;

        elapsed += dt;
        const shown = elapsed | 0;
        if (shown !== lastTimeText) {
          lastTimeText = shown;
          ui.setTime(shown);
        }
      } else {
        time -= dt;
        const shown = Math.ceil(time > 0 ? time : 0);
        if (shown !== lastTimeText) {
          lastTimeText = shown;
          ui.setTime(shown);
        }
      }

      entities.update(dt, player);

      // Jump sound on the ground -> air edge (Player consumes the jump itself).
      const airborneUp = player.spinning && player.vy < 0 && !player.grounded;
      if (airborneUp && !wasAirborneUp) Audio.play('jump');
      wasAirborneUp = airborneUp;

      if (mode === 'room' && time <= 0) finishFailed();
      else if (player.y > KILL_Y) die();
    } else if (state === 'dying') {
      deathTimer -= dt;
      if (deathTimer <= 0) respawn();
    }
  }

  let raf = 0;
  let last = 0;
  let disposed = false;

  const frame = (now) => {
    if (disposed) return;
    raf = requestAnimationFrame(frame);
    const dt = last === 0 ? 0 : Math.min((now - last) / 1000, MAX_FRAME_DT);
    last = now;
    if (document.hidden) return;
    update(dt > 0 ? dt : 0);
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('keydown', onEnter);
    ui.dispose();
    entities.dispose();
    player.dispose();
    input.dispose();
    level.dispose();
    atlas.dispose();
    renderer.dispose();
  };

  window.addEventListener('pagehide', dispose);

  return { dispose };
}
