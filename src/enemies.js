// Enemy system for the 3D endless runner.
//
// Sonic outruns / evades these enemies rather than fighting through them:
// walkers chase and lunge, chargers telegraph then charge in a straight
// line, and flyers hover then dive at a snapshot of the player. The main
// agent's homing bounce calls bounceEnemy(e), which spins the enemy out
// for 5 seconds before it respawns at its anchor.
//
// World convention: meters, Y-up, models face +Z, so a heading angle
// h maps to velocity (sin(h), 0, cos(h)) and h = atan2(vx, vz).
// Chunks are 64 m squares keyed "cx,cz" (the world.js grid).

import * as THREE from 'three';
import { heightAt, chunkRandom } from './heightfield.js';

const MAX_ACTIVE = 90;
const SPAWN_SALT = 9001;
const TAU = Math.PI * 2;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Shortest-arc signed difference from current to target, in [-PI, PI].
function angleDiff(target, current) {
  return Math.atan2(Math.sin(target - current), Math.cos(target - current));
}

// Turn `current` toward `target` by at most maxStep radians (shortest arc).
function turnToward(current, target, maxStep) {
  const diff = angleDiff(target, current);
  if (diff > maxStep) return current + maxStep;
  if (diff < -maxStep) return current - maxStep;
  return current + diff;
}

// Move `current` toward `target` by at most maxDelta (for plain rotations).
function approach(current, target, maxDelta) {
  const diff = target - current;
  if (diff > maxDelta) return current + maxDelta;
  if (diff < -maxDelta) return current - maxDelta;
  return target;
}

export class Enemies {
  constructor(scene) {
    this.scene = scene || null;

    // Active enemies only. Each entry is the public object
    // { group, pos, type, radius, disabled, anchor } plus internal
    // underscore-prefixed state. `pos` is a plain {x,y,z} object that
    // we keep mutated in sync with group.position every frame.
    this.list = [];

    this._knownChunks = new Set();
    this._pools = { walker: [], charger: [], flyer: [] };
    this._created = new Set();
    // Spawn specs deferred by the per-sync construction cap (max 3 new
    // groups per syncChunks call); drained 1 per update() call.
    this._pendingSpawns = [];
    this._frame = 0;

    // Shared geometries/materials (created once per type, reused by every
    // pooled instance of that type) so dispose() can release each once.
    this._geometries = new Set();
    this._materials = new Set();
    this._shared = {};

    this._time = 0;
    this._disposed = false;
  }

  // ------------------------------------------------------------ spawning

  syncChunks(keys, difficultyFor) {
    if (this._disposed) return;
    const incoming = new Set(keys || []);

    // Drop enemies whose chunk left the active set; free them to their
    // type pool (hidden) so this same call can reuse them for new spawns.
    for (let i = this.list.length - 1; i >= 0; i--) {
      const e = this.list[i];
      if (!incoming.has(e._chunkKey)) {
        this.list.splice(i, 1);
        this._release(e);
      }
    }

    // Drop deferred spawns whose chunk left the active set.
    if (this._pendingSpawns.length) {
      this._pendingSpawns = this._pendingSpawns.filter((s) => incoming.has(s.key));
    }

    // At most 3 NEW enemy groups are constructed per syncChunks call (pool
    // reuse is free and uncapped); overflow spawn specs are queued and
    // activated 1 per update() call. Spec rolls (type/x/z/phase) happen
    // here in the original rng order, so queued spawns land identically.
    let constructions = 0;
    for (const key of incoming) {
      if (this._knownChunks.has(key)) continue;
      const comma = key.indexOf(',');
      if (comma < 0) continue;
      const cx = parseInt(key.slice(0, comma), 10);
      const cz = parseInt(key.slice(comma + 1), 10);
      if (!Number.isFinite(cx) || !Number.isFinite(cz)) continue;

      let difficulty = 0;
      if (typeof difficultyFor === 'function') {
        const d = Number(difficultyFor(cx, cz));
        if (Number.isFinite(d)) difficulty = clamp(d, 0, 1);
      }

      const rng = chunkRandom(cx, cz, SPAWN_SALT);
      let count = 1;
      if (rng() < 0.45) count += 1;
      if (difficulty > 0.55 && rng() < 0.5) count += 1;
      if (difficulty > 0.8) count += 1;

      for (let n = 0; n < count; n++) {
        if (this.list.length + this._pendingSpawns.length >= MAX_ACTIVE) break;
        const roll = rng();
        const type = roll < 0.45 ? 'walker' : roll < 0.75 ? 'charger' : 'flyer';
        const x = cx * 64 + 4 + rng() * 56;
        const z = cz * 64 + 4 + rng() * 56;
        const phase = rng() * TAU;
        const needsNew = this._pools[type].length === 0;
        if (needsNew && constructions >= 3) {
          this._pendingSpawns.push({ type, x, z, key, phase });
          continue;
        }
        const e = this._obtain(type);
        if (!e) break;
        if (needsNew) constructions++;
        this._activate(e, x, z, key, phase);
      }
      if (this.list.length + this._pendingSpawns.length >= MAX_ACTIVE) break;
    }

    this._knownChunks = new Set(incoming);
  }

  // ------------------------------------------------------------ public API

  // Spin-out disable (homing bounce): the enemy stops, spins and sinks
  // slightly for 5 s, then respawns at its anchor. See _updateDisabled.
  bounceEnemy(e) {
    if (!e) return e;
    e.disabled = true;
    e._killed = false;
    e._disabledT = 5;
    e._vx = 0;
    e._vy = 0;
    e._vz = 0;
    e._lungeT = 0;
    if (e._parts && e._parts.rig) e._parts.rig.rotation.z = 0.16;
    return e;
  }

  // Destroyed by spin dash: spins out hard and stays wrecked for 14 s
  // (vs 5 s for a homing bounce), then respawns at its anchor.
  killEnemy(e) {
    if (!e) return e;
    e.disabled = true;
    e._disabledT = 14;
    e._killed = true;
    e._vx = 0;
    e._vy = 0;
    e._vz = 0;
    e._lungeT = 0;
    // Destroyed: removed from the scene immediately (respawns at anchor
    // after the timer, via _respawn/_resetState which re-show it).
    e.group.visible = false;
    return e;
  }

  update(dt, px, py, pz, aggression) {
    if (this._disposed || !(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    const agg = Number.isFinite(aggression) ? clamp(aggression, 1, 2) : 1;
    this._time += dt;
    this._frame++;
    this._processPendingSpawn();

    const hasPlayer = Number.isFinite(px) && Number.isFinite(pz);
    const list = this.list;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      e._t += dt;
      // Far park: beyond 85u an enemy cannot interact (aggro ranges are
      // <=26u), so update it only every 30th frame, staggered by list
      // index, with dt*30 so timers/state stay consistent. Disabled
      // enemies take the same path: _updateDisabled decrements their
      // respawn timer by dt*30 on their slot frame. Skipped frames do
      // no movement/animation/heightAt work at all.
      let stepDt = dt;
      if (hasPlayer) {
        const fdx = px - e.pos.x;
        const fdz = pz - e.pos.z;
        if (fdx * fdx + fdz * fdz > 85 * 85) {
          if ((this._frame + i) % 30 !== 0) continue;
          stepDt = dt * 30;
        }
      }
      if (e.disabled) {
        this._updateDisabled(e, stepDt);
      } else if (e.type === 'walker') {
        this._updateWalker(e, stepDt, px, pz, agg);
      } else if (e.type === 'charger') {
        this._updateCharger(e, stepDt, px, pz, agg);
      } else {
        this._updateFlyer(e, stepDt, px, py, pz, agg);
      }
      e.group.position.set(e.pos.x, e.pos.y, e.pos.z);
    }
  }

  // Activate at most one deferred spawn per update() call (stale specs
  // for unloaded chunks are discarded without consuming the slot).
  _processPendingSpawn() {
    while (this._pendingSpawns.length) {
      const s = this._pendingSpawns.shift();
      if (!this._knownChunks.has(s.key)) continue;
      if (this.list.length >= MAX_ACTIVE) {
        this._pendingSpawns.unshift(s);
        return;
      }
      const e = this._obtain(s.type);
      if (!e) continue; // unbuildable right now (created cap); drop spec
      this._activate(e, s.x, s.z, s.key, s.phase);
      return;
    }
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    for (const e of this._created) {
      const g = e.group;
      if (g && g.parent) g.parent.remove(g);
      else if (g && this.scene) this.scene.remove(g);
    }
    this._created.clear();
    this._pools.walker.length = 0;
    this._pools.charger.length = 0;
    this._pools.flyer.length = 0;
    this.list.length = 0;
    this._pendingSpawns.length = 0;
    this._knownChunks.clear();
    this._shared = {};

    for (const geo of this._geometries) geo.dispose();
    for (const mat of this._materials) mat.dispose();
    this._geometries.clear();
    this._materials.clear();
    this.scene = null;
  }

  // ------------------------------------------------------------ pooling

  _obtain(type) {
    const pool = this._pools[type];
    const reused = pool.pop();
    if (reused) return reused;
    if (this._created.size >= MAX_ACTIVE) return null;
    const e = this._createEnemy(type);
    this._created.add(e);
    return e;
  }

  _release(e) {
    e.disabled = false;
    e._disabledT = 0;
    e._chunkKey = '';
    e.group.visible = false;
    this._pools[e.type].push(e);
  }

  _activate(e, x, z, key, phase) {
    e.anchor.x = x;
    e.anchor.z = z;
    e.pos.x = x;
    e.pos.z = z;
    e._chunkKey = key;
    e._phase = phase;
    e._spawnHeading = phase;
    this._resetState(e);
    this.list.push(e);
  }

  // Cached terrain height at the last sample point: heightAt() is an fbm
  // evaluation, so only resample when XZ moved >0.8u since the sample.
  _groundAt(e, x, z) {
    if (e._groundValid) {
      const dx = x - e._groundX;
      const dz = z - e._groundZ;
      if (dx * dx + dz * dz <= 0.64) return e._groundY;
    }
    const y = heightAt(x, z);
    e._groundY = y;
    e._groundX = x;
    e._groundZ = z;
    e._groundValid = true;
    return y;
  }

  // Reset all dynamic state to a fresh spawn/respawn at the anchor.
  _resetState(e) {
    e._groundValid = false;
    e.disabled = false;
    e._killed = false;
    e._disabledT = 0;
    e._t = 0;
    e._stateT = 0;
    e._vx = 0;
    e._vy = 0;
    e._vz = 0;
    e._chargeVx = 0;
    e._chargeVz = 0;
    e._lungeT = 0;
    e._lungeCd = 0.9 + (e._phase % 1.3);
    e._lungeVx = 0;
    e._lungeVz = 0;
    e._animPhase = 0;
    e._heading = e._spawnHeading;
    e._state =
      e.type === 'charger' ? 'idle' : e.type === 'flyer' ? 'hover' : 'patrol';

    const parts = e._parts;
    if (parts.rig) {
      parts.rig.position.set(0, 0, 0);
      parts.rig.rotation.set(0, 0, 0);
    }
    if (parts.armL) parts.armL.rotation.set(0, 0, 0);
    if (parts.armR) parts.armR.rotation.set(0, 0, 0);
    if (parts.clawL) parts.clawL.rotation.set(0, 0, 0);
    if (parts.clawR) parts.clawR.rotation.set(0, 0, 0);
    if (parts.wheel) parts.wheel.rotation.set(0, 0, 0);
    if (parts.legs) {
      for (let i = 0; i < parts.legs.length; i++) {
        const leg = parts.legs[i];
        leg.rotation.set(leg.userData.baseRotX || 0, 0, leg.userData.baseRotZ || 0);
      }
    }

    e.group.rotation.set(0, e._heading, 0);
    e.group.scale.set(1, 1, 1);
    e.group.visible = true;

    if (e.type === 'flyer') {
      this._hoverPoint(e);
      e.pos.x = e._tx;
      e.pos.z = e._tz;
      e.pos.y = e._ty;
    } else {
      e.pos.y = this._groundAt(e, e.pos.x, e.pos.z);
    }
    e.group.position.set(e.pos.x, e.pos.y, e.pos.z);
  }

  _respawn(e) {
    e.pos.x = e.anchor.x;
    e.pos.z = e.anchor.z;
    this._resetState(e);
  }

  // ------------------------------------------------------------ creation

  _geo(geo) {
    this._geometries.add(geo);
    return geo;
  }

  _mat(params) {
    // Lambert (per-fragment but no PBR metalness/roughness cost); emissive
    // eyes still work. Strip the Standard-only keys callers pass.
    const { roughness, metalness, flatShading, ...lambertParams } = params || {};
    const mat = new THREE.MeshLambertMaterial(lambertParams);
    this._materials.add(mat);
    return mat;
  }

  _mesh(parent, geo, mat, x, y, z) {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  }

  _createEnemy(type) {
    let built;
    if (type === 'walker') built = this._buildWalker();
    else if (type === 'charger') built = this._buildCharger();
    else built = this._buildFlyer();

    const e = {
      group: built.group,
      pos: { x: 0, y: 0, z: 0 },
      type,
      radius: type === 'charger' ? 1.0 : 0.6,
      disabled: false,
      anchor: { x: 0, z: 0 },
      // Internal state (not read by the main agent).
      _parts: built.parts,
      _chunkKey: '',
      _phase: 0,
      _spawnHeading: 0,
      _heading: 0,
      _t: 0,
      _state: 'idle',
      _stateT: 0,
      _vx: 0,
      _vy: 0,
      _vz: 0,
      _animPhase: 0,
      _lungeT: 0,
      _lungeCd: 0,
      _lungeVx: 0,
      _lungeVz: 0,
      _chargeVx: 0,
      _chargeVz: 0,
      _disabledT: 0,
      _tx: 0,
      _ty: 0,
      _tz: 0,
      _aimX: 0,
      _aimY: 0,
      _aimZ: 0,
      _sx: 0,
      _sy: 0,
      _sz: 0,
      _groundY: 0,
      _groundX: 0,
      _groundZ: 0,
      _groundValid: false,
    };
    e.group.visible = false;
    if (this.scene) this.scene.add(e.group);
    return e;
  }

  _walkerShared() {
    let s = this._shared.walker;
    if (s) return s;
    s = {
      sphere: this._geo(new THREE.SphereGeometry(1, 18, 14)),
      armCyl: this._geo(new THREE.CylinderGeometry(0.07, 0.07, 0.55, 10)),
      hubCyl: this._geo(new THREE.CylinderGeometry(0.09, 0.09, 0.34, 12)),
      spokeBox: this._geo(new THREE.BoxGeometry(0.05, 0.38, 0.05)),
      wheelTorus: this._geo(new THREE.TorusGeometry(0.22, 0.07, 10, 22)),
      eyeTorus: this._geo(new THREE.TorusGeometry(0.13, 0.03, 8, 18)),
      red: this._mat({ color: 0xc93312, roughness: 0.55, metalness: 0.3 }),
      orange: this._mat({ color: 0xe67a22, roughness: 0.6, metalness: 0.25 }),
      grey: this._mat({ color: 0x9aa0a6, roughness: 0.45, metalness: 0.55 }),
      dark: this._mat({ color: 0x2b2f36, roughness: 0.6, metalness: 0.4 }),
      black: this._mat({ color: 0x141519, roughness: 0.85, metalness: 0.1 }),
      cyan: this._mat({
        color: 0x00333a,
        emissive: 0x00e5ff,
        emissiveIntensity: 2.4,
        roughness: 0.25,
        metalness: 0,
      }),
    };
    this._shared.walker = s;
    return s;
  }

  _buildWalker() {
    const S = this._walkerShared();
    const group = new THREE.Group();
    const rig = new THREE.Group();
    group.add(rig);

    // Body: red/orange ellipsoid, centre y 0.75 (spans ~0.15..1.35).
    const body = this._mesh(rig, S.sphere, S.red, 0, 0.75, 0);
    body.scale.set(0.55, 0.6, 0.5);
    // Lighter belly plate on the front.
    const belly = this._mesh(rig, S.sphere, S.orange, 0, 0.68, 0.34);
    belly.scale.set(0.34, 0.38, 0.2);

    // Head dome, grey, centre y 1.35 (top ~1.61).
    const head = this._mesh(rig, S.sphere, S.grey, 0, 1.35, 0);
    head.scale.set(0.34, 0.27, 0.34);

    // Single cyan emissive eye on the front (+Z) of the head, dark rim.
    const eye = this._mesh(rig, S.sphere, S.cyan, 0, 1.38, 0.3);
    eye.scale.set(0.11, 0.11, 0.07);
    eye.castShadow = false;
    const rim = this._mesh(rig, S.eyeTorus, S.dark, 0, 1.38, 0.32);
    rim.castShadow = false;

    // Shoulder pads + swinging arms (pivot at the shoulder).
    const mkArm = (side) => {
      const pad = this._mesh(rig, S.sphere, S.grey, side * 0.52, 1.03, 0);
      pad.scale.set(0.14, 0.14, 0.14);
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.52, 1.03, 0);
      rig.add(pivot);
      this._mesh(pivot, S.armCyl, S.grey, 0, -0.27, 0);
      const fist = this._mesh(pivot, S.sphere, S.dark, 0, -0.58, 0);
      fist.scale.set(0.1, 0.1, 0.1);
      return pivot;
    };
    const armL = mkArm(-1);
    const armR = mkArm(1);

    // Single wheel at the bottom. Torus turned into the YZ plane inside a
    // pivot that spins about the X axle as the walker moves.
    const wheel = new THREE.Group();
    wheel.position.set(0, 0.29, 0);
    rig.add(wheel);
    const tyre = this._mesh(wheel, S.wheelTorus, S.black, 0, 0, 0);
    tyre.rotation.y = Math.PI / 2;
    const hub = this._mesh(wheel, S.hubCyl, S.grey, 0, 0, 0);
    hub.rotation.z = Math.PI / 2;
    const spokeA = this._mesh(wheel, S.spokeBox, S.dark, 0, 0, 0);
    spokeA.castShadow = false;
    const spokeB = this._mesh(wheel, S.spokeBox, S.dark, 0, 0, 0);
    spokeB.rotation.x = Math.PI / 2;
    spokeB.castShadow = false;

    return { group, parts: { rig, body, head, armL, armR, wheel } };
  }

  _chargerShared() {
    let s = this._shared.charger;
    if (s) return s;
    s = {
      sphere: this._geo(new THREE.SphereGeometry(1, 18, 14)),
      clawCone: this._geo(new THREE.ConeGeometry(0.13, 0.34, 12)),
      legCyl: this._geo(new THREE.CylinderGeometry(0.055, 0.07, 0.5, 8)),
      visor: this._geo(new THREE.BoxGeometry(0.72, 0.15, 0.08)),
      darkRed: this._mat({ color: 0x8e1f16, roughness: 0.6, metalness: 0.3 }),
      red: this._mat({ color: 0xb9341f, roughness: 0.55, metalness: 0.3 }),
      dark: this._mat({ color: 0x2b2f36, roughness: 0.6, metalness: 0.4 }),
      cyan: this._mat({
        color: 0x00333a,
        emissive: 0x00e5ff,
        emissiveIntensity: 2.4,
        roughness: 0.25,
        metalness: 0,
      }),
    };
    this._shared.charger = s;
    return s;
  }

  _buildCharger() {
    const S = this._chargerShared();
    const group = new THREE.Group();
    const rig = new THREE.Group();
    group.add(rig);

    // Wide dark-red body, centre y 0.55 (about 2.2 wide, 1.0 tall).
    const body = this._mesh(rig, S.sphere, S.darkRed, 0, 0.55, 0);
    body.scale.set(1.1, 0.5, 0.7);

    // Cyan eye visor across the front.
    const visor = this._mesh(rig, S.visor, S.cyan, 0, 0.7, 0.67);
    visor.castShadow = false;

    // Two claw pivots at the front sides (raised during the telegraph).
    const mkClaw = (side) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.78, 0.55, 0.45);
      rig.add(pivot);
      const claw = this._mesh(pivot, S.sphere, S.red, side * 0.18, 0.08, 0.22);
      claw.scale.set(0.3, 0.24, 0.36);
      const pincer = this._mesh(pivot, S.clawCone, S.dark, side * 0.18, 0.18, 0.5);
      pincer.rotation.x = Math.PI / 2; // cone tip -> +Z
      return pivot;
    };
    const clawL = mkClaw(-1);
    const clawR = mkClaw(1);

    // Six stub legs, three per side, angled outward. Base rotations are
    // stashed so the idle/charge shuffle can offset them each frame.
    const legs = [];
    for (let sideI = 0; sideI < 2; sideI++) {
      const side = sideI === 0 ? -1 : 1;
      for (let i = 0; i < 3; i++) {
        const leg = this._mesh(rig, S.legCyl, S.dark, side * 1.02, 0.28, -0.38 + i * 0.38);
        const baseRotX = (i - 1) * 0.22;
        const baseRotZ = side * 0.75;
        leg.rotation.set(baseRotX, 0, baseRotZ);
        leg.userData.baseRotX = baseRotX;
        leg.userData.baseRotZ = baseRotZ;
        legs.push(leg);
      }
    }

    return { group, parts: { rig, body, clawL, clawR, legs } };
  }

  _flyerShared() {
    let s = this._shared.flyer;
    if (s) return s;
    s = {
      sphere: this._geo(new THREE.SphereGeometry(1, 18, 14)),
      stripe: this._geo(new THREE.TorusGeometry(0.5, 0.065, 10, 24)),
      wing: this._geo(new THREE.CircleGeometry(0.5, 20)),
      stinger: this._geo(new THREE.ConeGeometry(0.13, 0.38, 12)),
      legCyl: this._geo(new THREE.CylinderGeometry(0.04, 0.04, 0.3, 8)),
      yellow: this._mat({ color: 0xf2c018, roughness: 0.55, metalness: 0.2 }),
      amber: this._mat({ color: 0xd99a12, roughness: 0.55, metalness: 0.2 }),
      black: this._mat({ color: 0x1b1c20, roughness: 0.7, metalness: 0.2 }),
      dark: this._mat({ color: 0x2b2f36, roughness: 0.6, metalness: 0.4 }),
      red: this._mat({
        color: 0x330000,
        emissive: 0xff2211,
        emissiveIntensity: 2.2,
        roughness: 0.25,
        metalness: 0,
      }),
      wingMat: this._mat({
        color: 0xffffff,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
        roughness: 0.4,
        metalness: 0,
      }),
    };
    this._shared.flyer = s;
    return s;
  }

  _buildFlyer() {
    const S = this._flyerShared();
    const group = new THREE.Group();
    const rig = new THREE.Group();
    group.add(rig);

    // Body centre is the group origin: pos.y is the hover height itself.
    const body = this._mesh(rig, S.sphere, S.yellow, 0, 0, 0);
    body.scale.set(0.55, 0.5, 0.7);

    // Two black stripes wrapped around the body (torus axis is Z).
    const stripeA = this._mesh(rig, S.stripe, S.black, 0, 0, 0.2);
    stripeA.scale.set(1.06, 0.96, 1);
    const stripeB = this._mesh(rig, S.stripe, S.black, 0, 0, -0.3);
    stripeB.scale.set(0.98, 0.88, 1);

    // Head sphere at the front with a single red emissive eye.
    const head = this._mesh(rig, S.sphere, S.amber, 0, 0.06, 0.62);
    head.scale.set(0.34, 0.32, 0.34);
    const eye = this._mesh(rig, S.sphere, S.red, 0, 0.1, 0.93);
    eye.scale.set(0.12, 0.12, 0.08);
    eye.castShadow = false;

    // Wings: flattened transparent circles on pivots at the shoulders,
    // laid roughly horizontal and flapped about Z in _animateFlyer.
    const mkWing = (side) => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.12, 0.42, -0.08);
      rig.add(pivot);
      const wing = new THREE.Mesh(S.wing, S.wingMat);
      wing.position.set(side * 0.38, 0, -0.06);
      wing.scale.set(1.4, 0.65, 1);
      wing.rotation.x = -Math.PI / 2;
      wing.castShadow = false;
      pivot.add(wing);
      return pivot;
    };
    const wingL = mkWing(-1);
    const wingR = mkWing(1);

    // Stinger cone pointing backwards (-Z).
    const stinger = this._mesh(rig, S.stinger, S.dark, 0, 0, -0.82);
    stinger.rotation.x = -Math.PI / 2;

    // Two dangling stub legs.
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -1 : 1;
      const leg = this._mesh(rig, S.legCyl, S.black, side * 0.24, -0.5, 0.05);
      leg.rotation.z = side * 0.3;
    }

    return { group, parts: { rig, body, head, wingL, wingR } };
  }

  // ------------------------------------------------------------ behaviour

  _updateDisabled(e, dt) {
    if (e._killed) {
      // Destroyed: invisible, no animation — just wait to respawn.
      e._disabledT -= dt;
      if (e._disabledT <= 0) this._respawn(e);
      return;
    }
    e._disabledT -= dt;
    e.group.rotation.y += 8 * dt;
    e._heading = e.group.rotation.y;

    const parts = e._parts;
    if (e.type === 'flyer') {
      // Sinks toward the ground while fluttering, still spinning out.
      const targetY = this._groundAt(e, e.pos.x, e.pos.z) + 1.5;
      e.pos.y += (targetY - e.pos.y) * Math.min(1, dt * 2);
      this._animateFlyer(e, 0.45);
    } else {
      e.pos.y = this._groundAt(e, e.pos.x, e.pos.z) - 0.12;
      if (parts.rig) {
        parts.rig.position.x = 0;
        parts.rig.position.y = -0.05;
        parts.rig.rotation.z = 0.16 + Math.sin(e._t * 30) * 0.03;
      }
      if (e.type === 'walker' && parts.wheel) parts.wheel.rotation.x += dt * 14;
      if (e.type === 'charger') this._setClaws(e, 0.45, dt, 4);
    }

    if (e._disabledT <= 0) this._respawn(e);
  }

  _updateWalker(e, dt, px, pz, agg) {
    const parts = e._parts;
    const dx = px - e.pos.x;
    const dz = pz - e.pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    let speed = 0;

    if (e._lungeT > 0) {
      // Committed lunge burst toward the snapshot direction.
      e._lungeT -= dt;
      e.pos.x += e._lungeVx * dt;
      e.pos.z += e._lungeVz * dt;
      e._vx = e._lungeVx;
      e._vz = e._lungeVz;
      speed = 10;
      e._heading = turnToward(e._heading, Math.atan2(e._lungeVx, e._lungeVz), 8 * dt);
    } else {
      if (e._lungeCd > 0) e._lungeCd -= dt;

      if (dist < 15) {
        const desired = Math.atan2(dx, dz);
        e._heading = turnToward(e._heading, desired, 3.4 * dt);
        if (dist < 4.5 && e._lungeCd <= 0 && dist > 0.001) {
          const inv = 10 / dist;
          e._lungeVx = dx * inv;
          e._lungeVz = dz * inv;
          e._lungeT = 0.35;
          e._lungeCd = 2.2;
          e.pos.x += e._lungeVx * dt;
          e.pos.z += e._lungeVz * dt;
          e._vx = e._lungeVx;
          e._vz = e._lungeVz;
          speed = 10;
        } else {
          // Ready to lunge => it presses harder while closing in.
          speed = 4.2 * agg + (e._lungeCd <= 0 ? 3.5 : 0);
          e._vx = Math.sin(e._heading) * speed;
          e._vz = Math.cos(e._heading) * speed;
          e.pos.x += e._vx * dt;
          e.pos.z += e._vz * dt;
        }
      } else {
        // Idle patrol: drift around the anchor on a slow sine path.
        const tx = e.anchor.x + Math.sin(e._t * 0.35 + e._phase) * 3.5;
        const tz = e.anchor.z + Math.cos(e._t * 0.27 + e._phase * 1.7) * 3.5;
        const wx = tx - e.pos.x;
        const wz = tz - e.pos.z;
        const wd = Math.sqrt(wx * wx + wz * wz);
        if (wd > 0.25) {
          e._heading = turnToward(e._heading, Math.atan2(wx, wz), 2 * dt);
          speed = 1.6;
          e._vx = Math.sin(e._heading) * speed;
          e._vz = Math.cos(e._heading) * speed;
          e.pos.x += e._vx * dt;
          e.pos.z += e._vz * dt;
        } else {
          e._vx = 0;
          e._vz = 0;
        }
      }
    }

    e.pos.y = this._groundAt(e, e.pos.x, e.pos.z);
    e.group.rotation.y = e._heading;

    // Wheel rolls with ground speed; arms swing opposite each other.
    e._animPhase += dt * (3 + speed * 1.8);
    if (parts.wheel) parts.wheel.rotation.x += (speed * dt) / 0.29;
    const swingAmp = 0.65 * Math.min(1, speed / 4 + 0.12);
    const swing = Math.sin(e._animPhase) * swingAmp;
    if (parts.armL) parts.armL.rotation.x = swing;
    if (parts.armR) parts.armR.rotation.x = -swing;
    if (parts.rig) {
      parts.rig.position.y = Math.abs(Math.sin(e._animPhase)) * 0.05 * Math.min(1, speed / 4);
      parts.rig.rotation.x = speed > 0.5 ? 0.06 : 0;
    }
  }

  _setClaws(e, target, dt, rate) {
    const parts = e._parts;
    const maxDelta = rate * dt;
    if (parts.clawL) parts.clawL.rotation.x = approach(parts.clawL.rotation.x, target, maxDelta);
    if (parts.clawR) parts.clawR.rotation.x = approach(parts.clawR.rotation.x, target, maxDelta);
  }

  _updateCharger(e, dt, px, pz, agg) {
    const parts = e._parts;
    const dx = px - e.pos.x;
    const dz = pz - e.pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    e._stateT += dt;

    if (e._state === 'idle') {
      if (parts.rig) {
        parts.rig.position.set(0, 0, 0);
        parts.rig.rotation.set(0, 0, 0);
      }
      this._setClaws(e, 0, dt, 4);
      if (dist < 17) {
        e._state = 'telegraph';
        e._stateT = 0;
      }
    } else if (e._state === 'telegraph') {
      // Shake in place, claws raised, tracking the player.
      e._heading = turnToward(e._heading, Math.atan2(dx, dz), 6 * dt);
      if (parts.rig) {
        parts.rig.position.x = Math.sin(e._t * 70 + e._phase) * 0.06;
        parts.rig.position.y = -0.04;
        parts.rig.rotation.x = -0.05;
      }
      this._setClaws(e, -0.75, dt, 6);
      if (e._stateT >= 0.55) {
        const speed = 15 * agg;
        e._chargeVx = Math.sin(e._heading) * speed;
        e._chargeVz = Math.cos(e._heading) * speed;
        e._state = 'charge';
        e._stateT = 0;
      }
    } else if (e._state === 'charge') {
      // Straight-line charge along the locked direction; y follows terrain.
      e.pos.x += e._chargeVx * dt;
      e.pos.z += e._chargeVz * dt;
      e._heading = Math.atan2(e._chargeVx, e._chargeVz);
      if (parts.rig) {
        parts.rig.position.x = Math.sin(e._t * 50 + e._phase) * 0.03;
        parts.rig.position.y = Math.abs(Math.sin(e._t * 25 + e._phase)) * 0.04;
        parts.rig.rotation.set(0, 0, 0);
      }
      this._setClaws(e, 0.25, dt, 6);
      if (e._stateT >= 0.85) {
        e._state = 'rest';
        e._stateT = 0;
      }
    } else {
      // rest: steam-bob, claws drooped, vulnerable pause.
      if (parts.rig) {
        parts.rig.position.x = 0;
        parts.rig.position.y = Math.abs(Math.sin(e._t * 7 + e._phase)) * 0.08;
        parts.rig.rotation.x = 0.07;
      }
      this._setClaws(e, 0.45, dt, 3);
      if (e._stateT >= 1.4) {
        e._state = 'idle';
        e._stateT = 0;
      }
    }

    // Leg shuffle: lively while charging, subtle otherwise.
    if (parts.legs) {
      const amp = e._state === 'charge' ? 0.18 : 0.06;
      for (let i = 0; i < parts.legs.length; i++) {
        const leg = parts.legs[i];
        leg.rotation.x =
          (leg.userData.baseRotX || 0) + Math.sin(e._t * 10 + e._phase + i * 1.7) * amp;
      }
    }

    e.pos.y = this._groundAt(e, e.pos.x, e.pos.z);
    e.group.rotation.y = e._heading;
  }

  _hoverPoint(e) {
    const a = e._t * 0.45 + e._phase;
    e._tx = e.anchor.x + Math.cos(a) * 3;
    e._tz = e.anchor.z + Math.sin(a) * 3;
    // Hover height is anchor-based: the hover point circles the anchor, so
    // the cache keyed on the hover point's XZ (resample past 0.8u of travel
    // around the anchor circle) covers it.
    e._ty =
      this._groundAt(e, e._tx, e._tz) + 2.6 + Math.sin(e._t * 2 + e._phase) * 0.4;
  }

  _animateFlyer(e, amplitude) {
    const parts = e._parts;
    const flap = Math.sin((this._time + e._phase) * 40) * amplitude;
    if (parts.wingR) parts.wingR.rotation.z = flap;
    if (parts.wingL) parts.wingL.rotation.z = -flap;
  }

  _updateFlyer(e, dt, px, py, pz, agg) {
    const dx = px - e.pos.x;
    const dz = pz - e.pos.z;
    const dist = Math.sqrt(dx * dx + dz * dz);
    e._stateT += dt;

    if (e._state === 'hover') {
      this._hoverPoint(e);
      e.pos.x = e._tx;
      e.pos.y = e._ty;
      e.pos.z = e._tz;
      // Face along the circle tangent.
      const a = e._t * 0.45 + e._phase;
      e._heading = turnToward(e._heading, Math.atan2(-Math.sin(a), Math.cos(a)), 3 * dt);
      e._vx = 0;
      e._vy = 0;
      e._vz = 0;

      if (dist < 15) {
        // Dive at a snapshot of the player (aimed 0.8 above its position).
        e._aimX = px;
        e._aimY = py + 0.8;
        e._aimZ = pz;
        const dvx = e._aimX - e.pos.x;
        const dvy = e._aimY - e.pos.y;
        const dvz = e._aimZ - e.pos.z;
        const len = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz);
        const speed = 9 * agg;
        if (len > 0.001) {
          const k = speed / len;
          e._vx = dvx * k;
          e._vy = dvy * k;
          e._vz = dvz * k;
        } else {
          e._vx = 0;
          e._vy = 0;
          e._vz = 0;
        }
        e._state = 'dive';
        e._stateT = 0;
      }
    } else if (e._state === 'dive') {
      e.pos.x += e._vx * dt;
      e.pos.y += e._vy * dt;
      e.pos.z += e._vz * dt;
      if (e._vx !== 0 || e._vz !== 0) {
        e._heading = turnToward(e._heading, Math.atan2(e._vx, e._vz), 6 * dt);
      }
      const rx = e._aimX - e.pos.x;
      const ry = e._aimY - e.pos.y;
      const rz = e._aimZ - e.pos.z;
      if (e._stateT >= 0.9 || rx * rx + ry * ry + rz * rz < 0.25) {
        e._sx = e.pos.x;
        e._sy = e.pos.y;
        e._sz = e.pos.z;
        e._state = 'return';
        e._stateT = 0;
      }
    } else {
      // return: smoothstep-lerp back to the (moving) hover point over 1 s.
      this._hoverPoint(e);
      const k0 = clamp(e._stateT / 1.0, 0, 1);
      const k = k0 * k0 * (3 - 2 * k0);
      const nx = e._sx + (e._tx - e._sx) * k;
      const ny = e._sy + (e._ty - e._sy) * k;
      const nz = e._sz + (e._tz - e._sz) * k;
      const mx = nx - e.pos.x;
      const mz = nz - e.pos.z;
      if (mx * mx + mz * mz > 0.000001) {
        e._heading = turnToward(e._heading, Math.atan2(mx, mz), 4 * dt);
      }
      e.pos.x = nx;
      e.pos.y = ny;
      e.pos.z = nz;
      if (k0 >= 1) {
        e._state = 'hover';
        e._stateT = 0;
      }
    }

    e.group.rotation.y = e._heading;
    this._animateFlyer(e, 0.7);
  }
}
