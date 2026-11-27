// Dynamic entities: enemies, rings (1 InstancedMesh), particles (1 InstancedMesh) + collisions.
import * as THREE from 'three';
import { SPRITE_SCALE, RING_VALUE, MAX_FRAME_DT } from './config.js';
import { Audio } from './audio.js';

const MAX_PARTICLES = 48;
const RING_PAD = 2; // only a real sprite overlap counts as a pickup
const STOMP_VY = 60;
const STOMP_TOL = 12;
const CP_PAD_X = 24;
const CP_UP = 40;
const CP_DOWN = 8;
const PARTICLE_GRAVITY = 1100;

const NOOP = () => {};
const DUMMY = new THREE.Object3D();

// range/bob values are world px (frames are 17-18px wide -> ~36px at SPRITE_SCALE 2).
const ENEMY_DEFS = {
  walker: {
    frames: ['enemy_walker_0', 'enemy_walker_1'],
    speed: 52,
    range: 60,
    anim: 0.16,
    patrol: true,
  },
  firewalker: {
    frames: ['enemy_firewalker_0', 'enemy_firewalker_1'],
    speed: 70,
    range: 60,
    anim: 0.09,
    patrol: true,
  },
  jumper: {
    frames: ['enemy_jumper_0', 'enemy_jumper_1'],
    speed: 0,
    range: 0,
    anim: 0.2,
    hop: 28,
    rate: 3.6,
  },
  flying: {
    frames: ['enemy_flying_0', 'enemy_flying_1'],
    speed: 0,
    range: 54,
    anim: 0.18,
    ry: 26,
  },
};
const FALLBACK_DEF = { frames: ['enemy_walker_0'], speed: 0, range: 0, anim: 0.2 };

export class Entities {
  constructor(scene, atlas, level, hooks = {}) {
    this.scene = scene;
    this.atlas = atlas;
    this.level = level || {};

    this.hooks = {
      onRing: hooks.onRing || NOOP,
      onEnemyKill: hooks.onEnemyKill || NOOP,
      onHurt: hooks.onHurt || NOOP,
      onGoal: hooks.onGoal || NOOP,
      onCheckpoint: hooks.onCheckpoint || NOOP,
      onPowerup: hooks.onPowerup || NOOP,
    };

    this.group = new THREE.Group();
    this.group.name = 'entities';
    scene.add(this.group);

    this._time = 0;
    this._prevBottom = 0;
    this._goalHit = false;
    this._cpFired = [];
    this._magnetTimer = 0;

    this._enemies = [];
    this._buildEnemies();

    this._rings = [];
    this._ringMesh = null;
    this._buildRings();

    this._powerups = [];
    this._buildPowerups();

    this._parts = [];
    this._partMesh = null;
    this._buildParticles();
  }

  // ---------------------------------------------------------------- build

  _buildEnemies() {
    const spawns = this.level.enemySpawns || [];
    const solids = this.level.solids || [];

    for (let i = 0; i < spawns.length; i++) {
      const spawn = spawns[i];
      const def = ENEMY_DEFS[spawn.type] || FALLBACK_DEF;
      const f0 = this.atlas.frame(def.frames[0]);
      const w = f0.w * SPRITE_SCALE;
      const h = f0.h * SPRITE_SCALE;

      let x = spawn.x;
      let y = spawn.y;

      // Grounded types: drop onto the first solid top under the spawn point.
      if (def.patrol || def.hop) {
        const bottom = y + h * 0.5;
        let best = bottom;
        let found = false;
        for (let s = 0; s < solids.length; s++) {
          const sol = solids[s];
          if (sol.y < bottom - 6 || sol.y > bottom + 32) continue;
          if (x + w * 0.3 < sol.x || x - w * 0.3 > sol.x + sol.w) continue;
          if (!found || sol.y < best) {
            best = sol.y;
            found = true;
          }
        }
        if (found) y = best - h * 0.5;
      }

      const mesh = new THREE.Mesh(this.atlas.geometry(def.frames[0]), this.atlas.material);
      mesh.renderOrder = 100;
      mesh.scale.set(w, h, 1);
      mesh.position.set(x, y, 1);
      this.group.add(mesh);

      const fw = [];
      const fh = [];
      for (let k = 0; k < def.frames.length; k++) {
        const f = this.atlas.frame(def.frames[k]);
        fw.push(f.w * SPRITE_SCALE);
        fh.push(f.h * SPRITE_SCALE);
      }

      const dir = (i & 1) === 0 ? 1 : -1;
      this._enemies.push({
        type: spawn.type,
        cfg: def,
        mesh,
        w,
        h,
        fw,
        fh,
        x,
        y,
        x0: x,
        y0: y,
        minX: x - def.range,
        maxX: x + def.range,
        dir,
        dir0: dir,
        t: i * 0.83,
        t0: i * 0.83,
        fi: 0,
        alive: true,
      });
    }
  }

  _buildRings() {
    const list = this.level.ringPositions || [];
    const n = list.length;
    const f = this.atlas.frame('ring_0');
    this._ringW = f.w * SPRITE_SCALE;
    this._ringH = f.h * SPRITE_SCALE;

    // Zero out every slot first so nothing flashes at the origin.
    for (let i = 0; i < n; i++) {
      const p = list[i];
      this._rings.push({ x: p.x, y: p.y, phase: i * 0.7, collected: false });
    }
    if (n === 0) return;

    const mesh = new THREE.InstancedMesh(this.atlas.geometry('ring_0'), this.atlas.material, n);
    mesh.renderOrder = 100;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this._ringMesh = mesh;

    for (let i = 0; i < n; i++) this._writeRing(i);
    mesh.instanceMatrix.needsUpdate = true;
  }

  _buildPowerups() {
    const list = this.level.powerupSpawns || [];
    for (let i = 0; i < list.length; i++) {
      const spawn = list[i];
      const name = 'power_' + spawn.type;
      const f = this.atlas.frame(name);
      const w = f.w * SPRITE_SCALE * 1.5;
      const h = f.h * SPRITE_SCALE * 1.5;
      const mesh = new THREE.Mesh(this.atlas.geometry(name), this.atlas.material);
      mesh.renderOrder = 100;
      mesh.scale.set(w, h, 1);
      mesh.position.set(spawn.x, spawn.y, 1);
      this.group.add(mesh);
      this._powerups.push({
        type: spawn.type, mesh, x: spawn.x, y: spawn.y,
        x0: spawn.x, y0: spawn.y, w, h, phase: i * 0.9, collected: false,
      });
    }
  }

  _buildParticles() {
    const mesh = new THREE.InstancedMesh(
      this.atlas.geometry('ring_1'),
      this.atlas.material,
      MAX_PARTICLES
    );
    mesh.renderOrder = 100;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.visible = false;
    this.group.add(mesh);
    this._partMesh = mesh;

    for (let i = 0; i < MAX_PARTICLES; i++) {
      this._parts.push({ x: 0, y: 0, vx: 0, vy: 0, life: 0, ttl: 0, size: 0 });
      DUMMY.position.set(0, 0, 0);
      DUMMY.rotation.set(0, 0, 0);
      DUMMY.scale.set(0, 0, 1);
      DUMMY.updateMatrix();
      mesh.setMatrixAt(i, DUMMY.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // --------------------------------------------------------------- update

  update(dt, player) {
    if (!player || !(dt > 0)) return;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;

    this._time += dt;
    this._prevBottom = player.y + player.height;
    if (this._magnetTimer > 0) this._magnetTimer = Math.max(0, this._magnetTimer - dt);

    this._updateEnemies(dt);
    this._updateRings(dt, player);
    this._updatePowerups();
    this._updateParticles(dt);

    if (player.alive) this._collide(player);
  }

  _updateEnemies(dt) {
    const list = this._enemies;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!e.alive) continue;
      const cfg = e.cfg;
      e.t += dt;

      if (cfg.patrol) {
        e.x += e.dir * cfg.speed * dt;
        if (e.x < e.minX) {
          e.x = e.minX;
          e.dir = 1;
        } else if (e.x > e.maxX) {
          e.x = e.maxX;
          e.dir = -1;
        }
      } else if (cfg.hop) {
        e.y = e.y0 - Math.abs(Math.sin(e.t * cfg.rate)) * cfg.hop;
      } else if (cfg.ry) {
        const a = e.t * 1.15;
        e.x = e.x0 + Math.cos(a) * cfg.range;
        e.y = e.y0 + Math.sin(a * 1.7) * cfg.ry;
        e.dir = Math.sin(a) > 0 ? -1 : 1;
      }

      const fi = ((e.t / cfg.anim) | 0) % cfg.frames.length;
      if (fi !== e.fi) {
        e.fi = fi;
        e.mesh.geometry = this.atlas.geometry(cfg.frames[fi]);
      }
      const m = e.mesh;
      m.position.set(e.x, e.y, 1);
      m.scale.x = e.dir > 0 ? e.fw[fi] : -e.fw[fi];
      m.scale.y = e.fh[fi];
    }
  }

  _updatePowerups() {
    const list = this._powerups;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.collected) continue;
      p.mesh.position.set(p.x, p.y + Math.sin(this._time * 2.6 + p.phase) * 4, 1);
      p.mesh.rotation.z = Math.sin(this._time * 2 + p.phase) * 0.12;
    }
  }

  setMagnet(seconds) {
    if (seconds > this._magnetTimer) this._magnetTimer = seconds;
  }

  _updateRings(dt, player) {
    const mesh = this._ringMesh;
    if (!mesh) return;
    const t = this._time;
    const magnet = this._magnetTimer > 0;
    const px = player.x + player.width * 0.5;
    const py = player.y + player.height * 0.5;
    for (let i = 0; i < this._rings.length; i++) {
      const r = this._rings[i];
      if (!r.collected && magnet) {
        const dx = px - r.x;
        const dy = py - r.y;
        const d2 = dx * dx + dy * dy;
        if (d2 < 150 * 150 && d2 > 1) {
          const d = Math.sqrt(d2);
          const pull = Math.min(d, 340 * dt);
          r.x += (dx / d) * pull;
          r.y += (dy / d) * pull;
        }
      }
      this._writeRing(i, t);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // Writes one ring's instance matrix. Spin = horizontal squash, plus bob + pulse.
  _writeRing(i, time) {
    const r = this._rings[i];
    const mesh = this._ringMesh;
    if (!r || !mesh) return;

    if (r.collected) {
      DUMMY.position.set(r.x, r.y, 1);
      DUMMY.rotation.set(0, 0, 0);
      DUMMY.scale.set(0, 0, 1);
    } else {
      const t = time === undefined ? this._time : time;
      const squash = 0.28 + 0.72 * Math.abs(Math.cos(t * 5 + r.phase));
      const pulse = 1 + 0.08 * Math.sin(t * 3 + r.phase);
      DUMMY.position.set(r.x, r.y + Math.sin(t * 2.2 + r.phase) * 3, 1);
      DUMMY.rotation.set(0, 0, 0);
      DUMMY.scale.set(this._ringW * squash * pulse, this._ringH * pulse, 1);
    }
    DUMMY.updateMatrix();
    mesh.setMatrixAt(i, DUMMY.matrix);
  }

  _updateParticles(dt) {
    const mesh = this._partMesh;
    if (!mesh || !mesh.visible) return;
    const parts = this._parts;
    let alive = 0;

    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.life > 0) {
        p.life -= dt;
        if (p.life > 0) {
          p.vy += PARTICLE_GRAVITY * dt;
          p.x += p.vx * dt;
          p.y += p.vy * dt;
          alive++;
        } else {
          p.life = 0;
          p.vx = 0;
          p.vy = 0;
        }
      }
      const k = p.ttl > 0 && p.life > 0 ? p.life / p.ttl : 0;
      const s = p.size * k;
      DUMMY.position.set(p.x, p.y, 2);
      DUMMY.rotation.set(0, 0, p.life * 6);
      DUMMY.scale.set(s * 0.72, s, 1);
      DUMMY.updateMatrix();
      mesh.setMatrixAt(i, DUMMY.matrix);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (alive === 0) mesh.visible = false;
  }

  // Burst of ring sparkles. `colour` is accepted for API symmetry but unused:
  // all particles share the single atlas material (no per-instance tint).
  spawnBurst(x, y, count, colour) {
    void colour;
    const mesh = this._partMesh;
    if (!mesh) return;
    const parts = this._parts;
    let n = count | 0;
    if (n <= 0) return;
    if (n > MAX_PARTICLES) n = MAX_PARTICLES;

    let made = 0;
    for (let i = 0; i < parts.length && made < n; i++) {
      const p = parts[i];
      if (p.life > 0) continue;
      const a = Math.random() * Math.PI * 2;
      const spd = 60 + Math.random() * 110;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * spd;
      p.vy = Math.sin(a) * spd - 140;
      p.ttl = 0.32 + Math.random() * 0.16;
      p.life = p.ttl;
      p.size = 9 + Math.random() * 8;
      made++;
    }
    if (made > 0) {
      mesh.visible = true;
      mesh.instanceMatrix.needsUpdate = true;
    }
  }

  // ----------------------------------------------------------- collisions

  _collide(player) {
    const p = player.aabb;
    const px = p.x + p.w * 0.5;
    const py = p.y + p.h * 0.5;
    const pr = p.x + p.w;
    const pb = p.y + p.h;

    // --- rings ---
    const rings = this._rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (r.collected) continue;
      // AABB overlap against the ring sprite, not a loose centre-distance radius.
      const rw = this._ringW * 0.5 - RING_PAD;
      const rh = this._ringH * 0.5 - RING_PAD;
      if (r.x + rw < p.x || r.x - rw > pr || r.y + rh < p.y || r.y - rh > pb) continue;
      r.collected = true;
      this._writeRing(i);
      this._ringMesh.instanceMatrix.needsUpdate = true;
      this.hooks.onRing(RING_VALUE);
      Audio.play('ring');
    }

    // --- power-ups ---
    const powerups = this._powerups;
    for (let i = 0; i < powerups.length; i++) {
      const q = powerups[i];
      if (q.collected) continue;
      const hw = q.w * 0.5;
      const hh = q.h * 0.5;
      const qy = q.mesh.position.y;
      if (q.x + hw < p.x || q.x - hw > pr || qy + hh < p.y || qy - hh > pb) continue;
      q.collected = true;
      q.mesh.visible = false;
      this.spawnBurst(q.x, qy, 8);
      this.hooks.onPowerup(q.type);
      Audio.play('powerup');
    }

    // --- enemies ---
    const enemies = this._enemies;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      if (!e.alive) continue;
      const el = e.x - e.w * 0.5;
      const er = e.x + e.w * 0.5;
      const et = e.y - e.h * 0.5;
      const eb = e.y + e.h * 0.5;
      if (!(p.x < er && pr > el && p.y < eb && pb > et)) continue;

      if (player.vy > STOMP_VY && this._prevBottom <= et + STOMP_TOL) {
        e.alive = false;
        e.mesh.visible = false;
        this.hooks.onEnemyKill(e);
        player.vy = -480;
        player.grounded = false;
        this.spawnBurst(e.x, et, 9);
        Audio.play('kill');
        continue;
      }

      if (!player.invulnerable) {
        player.knockback(e.x, e.y);
        this.hooks.onHurt('enemy');
        this.spawnBurst(px, py, 5);
        Audio.play('hurt');
      }
    }

    // --- spikes (inset so only a real body overlap counts) ---
    const spikes = this.level.spikes || [];
    for (let i = 0; i < spikes.length; i++) {
      if (player.invulnerable) break;
      const s = spikes[i];
      const sx = s.x + 4;
      const sr = s.x + s.w - 4;
      const sy = s.y + s.h * 0.3;
      const sb = s.y + s.h + 4;
      if (!(p.x < sr && pr > sx && p.y < sb && pb > sy)) continue;
      player.knockback(s.x + s.w * 0.5, s.y + s.h * 0.5);
      this.hooks.onHurt('spike');
      this.spawnBurst(px, py, 5);
      Audio.play('hurt');
      break;
    }

    // --- checkpoints (one shot per index) ---
    const cps = this.level.checkpoints || [];
    for (let i = 0; i < cps.length; i++) {
      if (this._cpFired[i]) continue;
      const c = cps[i];
      if (!(p.x < c.x + CP_PAD_X && pr > c.x - CP_PAD_X)) continue;
      if (!(p.y < c.y + CP_DOWN && pb > c.y - CP_UP)) continue;
      this._cpFired[i] = true;
      this.hooks.onCheckpoint(i); // game shell owns the checkpoint jingle
    }

    // --- goal ---
    if (!this._goalHit) {
      const g = this.level.goal;
      if (g && p.x < g.x + g.w && pr > g.x && p.y < g.y + g.h && pb > g.y) {
        this._goalHit = true;
        this.hooks.onGoal(); // game shell owns the goal jingle
      }
    }
  }

  // ------------------------------------------------------------- lifecycle

  // Slide every entity with the moving level. dx > 0 moves left, dx < 0 moves right
  // (the rightward case is the level's wrap-around).
  scroll(dx) {
    if (!dx) return;
    const enemies = this._enemies;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      e.x -= dx;
      e.x0 -= dx;
      e.minX -= dx;
      e.maxX -= dx;
      e.mesh.position.x = e.x;
    }
    const rings = this._rings;
    for (let i = 0; i < rings.length; i++) {
      rings[i].x -= dx;
      if (!rings[i].collected) this._writeRing(i);
    }
    if (this._ringMesh) this._ringMesh.instanceMatrix.needsUpdate = true;
    const powerups = this._powerups;
    for (let i = 0; i < powerups.length; i++) {
      powerups[i].x -= dx;
      powerups[i].mesh.position.x = powerups[i].x;
    }
    const parts = this._parts;
    for (let i = 0; i < parts.length; i++) parts[i].x -= dx;
  }

  resetAll() {
    this.group.visible = true;

    const enemies = this._enemies;
    for (let i = 0; i < enemies.length; i++) {
      const e = enemies[i];
      e.alive = true;
      e.x = e.x0;
      e.y = e.y0;
      e.t = e.t0;
      e.dir = e.dir0;
      e.fi = 0;
      const m = e.mesh;
      m.geometry = this.atlas.geometry(e.cfg.frames[0]);
      m.visible = true;
      m.position.set(e.x, e.y, 1);
      m.scale.set(e.dir * e.fw[0], e.fh[0], 1);
    }

    for (let i = 0; i < this._rings.length; i++) {
      this._rings[i].collected = false;
      this._writeRing(i);
    }
    if (this._ringMesh) this._ringMesh.instanceMatrix.needsUpdate = true;

    const powerups = this._powerups;
    for (let i = 0; i < powerups.length; i++) {
      const q = powerups[i];
      q.collected = false;
      q.x = q.x0;
      q.y = q.y0;
      q.mesh.visible = true;
      q.mesh.position.set(q.x, q.y, 1);
    }
    this._magnetTimer = 0;

    this._clearParticles();
  }

  _clearParticles() {
    const parts = this._parts;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      p.life = 0;
      p.ttl = 0;
      p.x = 0;
      p.y = 0;
      p.vx = 0;
      p.vy = 0;
      p.size = 0;
      if (this._partMesh) {
        DUMMY.position.set(0, 0, 0);
        DUMMY.rotation.set(0, 0, 0);
        DUMMY.scale.set(0, 0, 1);
        DUMMY.updateMatrix();
        this._partMesh.setMatrixAt(i, DUMMY.matrix);
      }
    }
    if (this._partMesh) {
      this._partMesh.instanceMatrix.needsUpdate = true;
      this._partMesh.visible = false;
    }
  }

  // Hide everything (full restart). resetAll() brings the group back.
  clear() {
    this.group.visible = false;
    this._clearParticles();
  }

  dispose() {
    this.scene.remove(this.group);
    if (this._ringMesh) {
      this._ringMesh.dispose();
      this._ringMesh = null;
    }
    if (this._partMesh) {
      this._partMesh.dispose();
      this._partMesh = null;
    }
    this.group.clear();
    this._enemies.length = 0;
    this._rings.length = 0;
    this._parts.length = 0;
  }
}
