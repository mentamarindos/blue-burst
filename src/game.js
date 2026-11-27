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
import { getCharacter } from './characters.js';

const DEATH_TIME = 0.9;
const KILL_Y = VIEW_H + 60;

export async function startGame(canvas) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: false,
    alpha: false,
    powerPreference: 'low-power',
    sortObjects: true,
    stencil: false,
    depth: true,
  });
  renderer.sortObjects = true;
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
  let character = getCharacter('cobalt');
  let lives = 3;
  const input = new Input();
  const player = new Player(atlas, input, level.solids, character);
  scene.add(player.mesh);
  player.mesh.renderOrder = 100;

  let entities = null;
  let ui = null;
  let state = 'menu';
  let stateBeforePause = 'playing';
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
    if (player.absorbHit()) {
      ui.toast('ESCUDO!');
      return;
    }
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
    ui.showClear({ rings, score, lives, time: Math.ceil(time) });
  }

  function onPowerup(type) {
    if (state !== 'playing') return;
    score += 250;
    ui.setScore(score);
    switch (type) {
      case 'shield':
        player.grantInvulnerability(5);
        ui.toast('INMUNIDAD 5s');
        break;
      case 'life':
        lives++;
        ui.setLives(lives);
        ui.toast('1UP!');
        Audio.play('oneup');
        break;
      case 'fly':
        player.grantFlight(7);
        ui.toast('VUELO 7s');
        break;
      case 'magnet':
        entities.setMagnet(7);
        ui.toast('IMAN 7s');
        break;
      case 'speed':
        player.grantSpeed(5);
        ui.toast('VELOCIDAD 5s');
        break;
    }
  }

  entities = new Entities(scene, atlas, level, {
    onRing,
    onEnemyKill,
    onHurt,
    onGoal,
    onCheckpoint,
    onPowerup,
  });

  ui = new UI();
  ui.setRings(0);
  ui.setLives(lives);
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

  function startRun(nextMode, opts = {}) {
    armAudio();
    mode = nextMode === 'endless' ? 'endless' : 'room';
    character = getCharacter(opts.character || ui.selectedCharacter);
    player.setCharacter(character);
    entities.dispose();
    level.dispose();
    level = createLevel(scene, atlas, { endless: mode === 'endless' });
    entities = new Entities(scene, atlas, level, {
      onRing,
      onEnemyKill,
      onHurt,
      onGoal,
      onCheckpoint,
      onPowerup,
    });
    player.solids = level.solids;

    state = 'playing';
    rings = 0;
    if (!opts.continueRun) {
      lives = 3;
      score = 0;
      elapsed = 0;
      distanceScore = 0;
      time = START_TIME;
    }
    deathTimer = 0;
    wasAirborneUp = false;
    respawnPoint.x = level.spawn.x;
    respawnPoint.y = level.spawn.y;
    player.respawn(respawnPoint.x, respawnPoint.y);
    ui.setRings(0);
    ui.setScore(score);
    ui.setLives(lives);
    ui.setTime(mode === 'endless' ? Math.floor(elapsed) : START_TIME);
    lastTimeText = mode === 'endless' ? Math.floor(elapsed) : START_TIME;
    ui.hideMenu();
    ui.hideClear();
    ui.hidePause();
  }

  function die() {
    if (state !== 'playing') return;
    player.die();
    Audio.play('death');
    wasAirborneUp = false;
    const shownTime = mode === 'endless' ? Math.floor(elapsed) : Math.ceil(time > 0 ? time : 0);
    if (lives > 0) {
      lives--;
      ui.setLives(lives);
      ui.toast('¡VIDA PERDIDA!', 1400, true);
      state = 'dying';
      deathTimer = DEATH_TIME;
      return;
    }
    state = 'over';
    ui.toast('GAME OVER', 1600, true);
    ui.showClear({ rings, score, lives, time: shownTime, over: true });
  }

  function finishFailed() {
    rings = 0;
    ui.setRings(0);
    player.die();
    Audio.play('death');
    state = 'over';
    ui.toast('TIEMPO AGOTADO', 1600, true);
    ui.showClear({ rings: 0, score, lives, time: 0, failed: true });
  }

  function pauseGame() {
    if (state !== 'playing' && state !== 'dying') return;
    stateBeforePause = state;
    state = 'paused';
    ui.showPause();
  }

  function resumeGame() {
    if (state !== 'paused') return;
    ui.hidePause();
    state = stateBeforePause;
  }

  function quitGame() {
    if (state !== 'paused') return;
    state = 'menu';
    rings = 0;
    score = 0;
    elapsed = 0;
    time = START_TIME;
    distanceScore = 0;
    deathTimer = 0;
    lives = 3;
    player.respawn(level.spawn.x, level.spawn.y);
    ui.setRings(0);
    ui.setScore(0);
    ui.setLives(3);
    ui.setTime(START_TIME);
    ui.showMenu();
  }

  ui.onSelectCharacter((id) => {
    if (state === 'menu') player.setCharacter(getCharacter(id));
  });
  ui.onStart(() => startRun('room', { character: ui.selectedCharacter }));
  ui.onEndless(() => startRun('endless', { character: ui.selectedCharacter }));
  ui.onRestart(() => startRun(mode, { character: character.id }));
  ui.onResume(resumeGame);
  ui.onQuit(quitGame);

  const onKeyDown = (event) => {
    if (state === 'paused') {
      if (event.code === 'Escape') {
        event.preventDefault();
        resumeGame();
      } else if (event.code === 'ArrowUp' || event.code === 'ArrowLeft' ||
                 event.code === 'KeyW' || event.code === 'KeyA') {
        event.preventDefault();
        ui.pauseMove(-1);
      } else if (event.code === 'ArrowDown' || event.code === 'ArrowRight' ||
                 event.code === 'KeyD' || event.code === 'KeyS') {
        event.preventDefault();
        ui.pauseMove(1);
      } else if (event.code === 'Enter' || event.code === 'Space') {
        event.preventDefault();
        ui.pauseActivate();
      }
      return;
    }
    if (event.code === 'Escape') {
      event.preventDefault();
      pauseGame();
      return;
    }
    if (event.code === 'Enter' && (state === 'menu' || state === 'clear' || state === 'over')) {
      event.preventDefault();
      startRun('endless');
    }
  };
  window.addEventListener('keydown', onKeyDown);

  // --- loop --------------------------------------------------------------------
  function update(dt) {
    let progress = 0;
    if (state === 'playing') {
      player.update(dt);

      if (mode === 'endless') {
        // Endless treadmill: terrain, hazards and entities slide left faster over time.
        const speed = Math.min(520, 200 + elapsed * 3);
        progress = speed * dt;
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
        progress = player.vx > 0 ? player.vx * dt * 0.55 : 0;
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
      if (deathTimer <= 0) startRun(mode, { character: character.id, continueRun: true });
    }
    level.updateBackground(progress, dt);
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
    if (state === 'paused') return;
    update(dt > 0 ? dt : 0);
    renderer.render(scene, camera);
  };
  raf = requestAnimationFrame(frame);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('keydown', onKeyDown);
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
