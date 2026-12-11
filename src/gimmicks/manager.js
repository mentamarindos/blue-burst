// Streaming manager for modular gimmicks (see index.js for the registry
// developers edit to add/remove features).
//
// Owns one spawner per registered module (module.create(scene)) and the
// live instances, streamed with the world's 64-unit chunks:
// syncChunks(keys) queues gimmick placements for newly loaded chunks
// (rolled there, in order) and disposes the instances of unloaded ones;
// update() drains at most 1 queued spawn per call. update(dt, S) ticks
// live instances within GATE_RADIUS of the player (far ones are skipped
// entirely, rings/gems included), always ticks scripted instances and
// instances that handled the player last frame, collects instance
// rings/gems into S.events, and returns whether any instance handled
// the player's physics this frame (scripted movement: loops, ...).
//
// Failure policy: a broken gimmick module must never crash the game, so
// create(), spawn(), instance update() and dispose() calls are guarded
// per module / per instance with console.warn.

import * as THREE from 'three';
import { chunkRandom, heightAt } from '../heightfield.js';
import { GIMMICK_MODULES } from './index.js';

const CHUNK = 64;
const SPAWN_SALT = 777; // chunkRandom salt for gimmick placement
const ORIGIN_CLEAR_RADIUS = 70; // keep the spawn area clean (no gimmicks)
const RING_RADIUS = 1.9; // loop apex ring sits 1.72 from the collect point
const GEM_RADIUS = 2.1;
const RING_R2 = RING_RADIUS * RING_RADIUS;
const GEM_R2 = GEM_RADIUS * GEM_RADIUS;
const MAX_UPDATE_ERRORS = 3; // stop ticking an instance after this many throws
const GATE_RADIUS = 110; // tick/collect only instances this close to S.pos (horizontal, centre-based)
const GATE_R2 = GATE_RADIUS * GATE_RADIUS;
// Placement spacing: a candidate is rejected when its centre is closer
// than rA + rB + PLACEMENT_GAP to any live instance centre or any
// already-queued spawn centre. Radii are placement-only guesses per
// module id (an instance's own radius may differ, e.g. ramps 24/32).
const PLACEMENT_RADII = { loop: 10, rails: 110, ramps: 30, speedramps: 40, springs: 13 };
const PLACEMENT_GAP = 4;
const MAX_PLACEMENT_ATTEMPTS = 6;
const DEFAULT_PLACEMENT_RADIUS = 16;
// Estimated instance centre relative to the spawn point: elongated modules
// start at the spawn point and run forward (sin yaw, cos yaw), with
// instance.center at the path midpoint; lateral is along (cos yaw, -sin yaw).
// Rails length is random at spawn (34..48, so midpoint ~20.5 forward, error
// <= ~3.6). For ramps the midpoint depends on the ramp/slide kind, which
// ramps.js rolls as chunkRandom(cx, cz, 3131)() >= 0.5 -> slide; mirroring
// that roll (estimate only) makes the ramps midpoint exact, with the table
// entry as the average fallback when chunk coords are unavailable.
const RAMPS_KIND_SALT = 3131; // mirrors the kind roll in ramps.js spawn()
const PLACEMENT_CENTER_OFFSETS = {
  loop: { forward: 0, lateral: 0 },
  rails: { forward: 100, lateral: 0 },
  ramps: { forward: 20, lateral: 2.1 },
  speedramps: { forward: 32, lateral: 0 },
  springs: { forward: 0, lateral: 0 },
};

function placementRadius(id, fallback) {
  const r = PLACEMENT_RADII[id];
  if (Number.isFinite(r) && r > 0) return r;
  return Number.isFinite(fallback) && fallback > 0 ? fallback : DEFAULT_PLACEMENT_RADIUS;
}

function estimatedCenter(id, x, z, yaw, chunkCx, chunkCz) {
  let o = PLACEMENT_CENTER_OFFSETS[id] || { forward: 0, lateral: 0 };
  if (id === 'ramps' && Number.isFinite(chunkCx) && Number.isFinite(chunkCz)) {
    o = chunkRandom(chunkCx, chunkCz, RAMPS_KIND_SALT)() >= 0.5
      ? { forward: 24, lateral: 4.243 } // slide midpoint sample
      : { forward: 16, lateral: 0 }; // ramp midpoint sample
  }
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  return {
    x: x + fx * o.forward + rx * o.lateral,
    z: z + fz * o.forward + rz * o.lateral,
  };
}

function parseChunkKey(key) {
  if (typeof key !== 'string') return null;
  const comma = key.indexOf(',');
  if (comma < 0) return null;
  const cx = parseInt(key.slice(0, comma), 10);
  const cz = parseInt(key.slice(comma + 1), 10);
  return Number.isFinite(cx) && Number.isFinite(cz) ? { cx, cz } : null;
}

export class Gimmicks {
  constructor(scene) {
    this._scene = scene || null;
    this._disposed = false;
    this._spawners = []; // [{ id, spawner }] for modules that initialised OK
    this._byChunk = new Map(); // "cx,cz" -> instance[]; presence = chunk already streamed (possibly empty)
    this._active = new Set(); // every live instance (flat view for update)
    this._updateErrors = new WeakMap(); // instance -> update() throw count
    this._broken = new WeakSet(); // instances no longer ticked after repeated update() throws
    this._busy = false; // last frame's handled/scripted aggregation (see busy)
    this._spawnQueue = []; // FIFO placement jobs from syncChunks; drained 1 per update()
    this._skippedPlacements = 0; // slots skipped after every candidate conflicted (diagnostics)
    this._handledLastFrame = new WeakSet(); // instances whose update() returned true last frame
    // Double-buffered scratch for collidersNear(): swapped per call and
    // cleared on reuse, so a caller iterating the previous result stays
    // safe until the call after next.
    this._colliderScratch = [[], []];
    this._colliderScratchIdx = 0;
    this._labelCache = new Map(); // displayName -> SpriteMaterial (shared)

    const modules = Array.isArray(GIMMICK_MODULES) ? GIMMICK_MODULES : [];
    modules.forEach((mod, i) => {
      const label = mod && (mod.id || mod.name) ? String(mod.id || mod.name) : `#${i}`;
      try {
        if (!mod || typeof mod.create !== 'function') {
          console.warn(`[gimmicks] module ${label} has no create(scene); skipped`);
          return;
        }
        const spawner = mod.create(scene);
        if (!spawner || typeof spawner.spawn !== 'function') {
          console.warn(`[gimmicks] module ${label} create() returned no spawn(); skipped`);
          return;
        }
        this._spawners.push({ id: label, spawner });
      } catch (err) {
        console.warn(`[gimmicks] module ${label} failed to initialise; skipped`, err);
      }
    });
  }

  /**
   * True when any instance is in scripted mode. Refreshed by update()
   * from that frame's handled aggregation and from instances' scripted
   * flags (instance.scripted / instance.activeScripted, also checked
   * live here). The main loop reads busy BEFORE calling update(), so for
   * instances that only signal via their handled return value this can
   * be at most one frame stale — acceptable, since update() runs every
   * frame.
   */
  get busy() {
    if (this._busy) return true;
    for (const instance of this._active) {
      if (instance && (instance.scripted || instance.activeScripted)) return true;
    }
    return false;
  }

  // ---- floating name labels (so players/devs can identify each gimmick) ----
  _labelMaterial(name) {
    let mat = this._labelCache.get(name);
    if (mat) return mat;
    if (typeof document === 'undefined') return null; // headless (node smoke)
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 128;
    const g = cv.getContext('2d');
    g.fillStyle = 'rgba(6,18,36,0.82)';
    if (g.roundRect) {
      g.beginPath();
      g.roundRect(6, 18, 500, 92, 22);
      g.fill();
      g.strokeStyle = '#ffd23f';
      g.lineWidth = 6;
      g.stroke();
    } else {
      g.fillRect(6, 18, 500, 92);
      g.strokeStyle = '#ffd23f';
      g.lineWidth = 6;
      g.strokeRect(6, 18, 500, 92);
    }
    g.font = 'bold 50px Arial, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.fillText(name, 256, 66);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    this._labelCache.set(name, mat);
    return mat;
  }

  _attachLabel(instance) {
    if (!this._scene || !instance || !instance.displayName || instance._labelSprite) return;
    try {
      const mat = this._labelMaterial(instance.displayName);
      if (!mat) return;
      const sp = new THREE.Sprite(mat);
      const c = instance.center || {};
      const y = Number.isFinite(instance.labelY) ? instance.labelY : heightAt(c.x || 0, c.z || 0) + 8;
      sp.position.set(c.x || 0, y, c.z || 0);
      sp.scale.set(8, 2, 1);
      sp.renderOrder = 50;
      this._scene.add(sp);
      instance._labelSprite = sp;
    } catch (err) {
      console.warn('[gimmicks] label sprite failed', err);
    }
  }

  _detachLabel(instance) {
    const sp = instance && instance._labelSprite;
    if (!sp) return;
    if (this._scene) this._scene.remove(sp);
    instance._labelSprite = null;
  }

  /**
   * Colliders of all live instances within `range` of (x, z): instances
   * whose centre is beyond GATE_RADIUS+range are skipped wholesale,
   * then each collider centre is distance-checked individually.
   * Instances without a colliders array are tolerated (skipped).
   * Returns a double-buffered scratch array (cleared per reuse, and
   * swapped each call): safe to iterate immediately, and still valid
   * across one further collidersNear() call.
   */
  collidersNear(x, z, range = 34) {
    this._colliderScratchIdx = 1 - this._colliderScratchIdx;
    const out = this._colliderScratch[this._colliderScratchIdx];
    out.length = 0;
    const r = Number.isFinite(range) && range >= 0 ? range : 34;
    if (!Number.isFinite(x) || !Number.isFinite(z)) return out;

    const gate = GATE_RADIUS + r;
    const gate2 = gate * gate;
    const range2 = r * r;
    for (const instance of this._active) {
      if (!instance || !Array.isArray(instance.colliders) || instance.colliders.length === 0) continue;
      const c = instance.center;
      if (c && Number.isFinite(c.x) && Number.isFinite(c.z)) {
        const dx = x - c.x;
        const dz = z - c.z;
        if (dx * dx + dz * dz > gate2) continue;
      }
      for (const col of instance.colliders) {
        if (!col || !Number.isFinite(col.x) || !Number.isFinite(col.z)) continue;
        const dx = col.x - x;
        const dz = col.z - z;
        if (dx * dx + dz * dz <= range2) out.push(col);
      }
    }
    return out;
  }

  // ------------------------------------------------------------ streaming

  syncChunks(keys) {
    if (this._disposed) return;
    const next = keys instanceof Set ? keys : new Set(keys ?? []);

    // Unload first, so disposed instances free their resources/groups
    // before new chunks spawn in this same call. Chunks holding a scripted
    // instance (mid-grind/mid-ride on long structures) are retained until
    // the ride ends, so nothing vanishes under the player mid-feature.
    for (const key of [...this._byChunk.keys()]) {
      if (!next.has(key)) {
        const insts = this._byChunk.get(key) || [];
        if (insts.some((i) => i && (i.scripted || i.activeScripted))) continue;
        this._disposeChunk(key);
      }
    }
    for (const key of next) {
      if (!this._byChunk.has(key)) this._queueChunkSpawn(key);
    }
  }

  // Roll a newly loaded chunk's placements now (same rng stream and
  // order as spawning inline), but only enqueue the spawn jobs; the
  // geometry itself is built later, 1 job per update() (see below).
  _queueChunkSpawn(key) {
    const instances = [];
    // Mark known even if nothing spawns (origin-skip, no spawners, every
    // spawn declined/threw), so placement is rolled exactly once per
    // chunk load instead of on every syncChunks() call.
    this._byChunk.set(key, instances);
    if (this._spawners.length === 0) return;

    const parsed = parseChunkKey(key);
    if (!parsed) return;
    const { cx, cz } = parsed;

    // Keep the spawn area clean: skip chunks centred near the origin.
    const centerX = cx * CHUNK + CHUNK / 2;
    const centerZ = cz * CHUNK + CHUNK / 2;
    if (Math.hypot(centerX, centerZ) <= ORIGIN_CLEAR_RADIUS) return;

    const rng = chunkRandom(cx, cz, SPAWN_SALT);
    const count = rng() < 0.65 ? 1 : 2;
    for (let slot = 0; slot < count; slot++) {
      let placed = false;
      for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
        // Consume rng() in module, x, z, yaw order per attempt (fixed
        // placement stream); on conflict the next attempt re-rolls all four.
        const { id, spawner } = this._spawners[Math.floor(rng() * this._spawners.length)];
        const x = cx * CHUNK + 16 + rng() * 32;
        const z = cz * CHUNK + 16 + rng() * 32;
        const yaw = Math.floor(rng() * 8) * (Math.PI / 4);
        const radius = placementRadius(id);
        const center = estimatedCenter(id, x, z, yaw, cx, cz);
        if (this._placementConflicts(center.x, center.z, radius)) continue;
        // Carry the rolled spawn point as before, plus the estimated centre
        // and placement radius so later rolls (this sync and queue backlog
        // alike) can spacing-check against this job before it builds.
        this._spawnQueue.push({
          key, id, spawner, x, z, yaw,
          centerX: center.x, centerZ: center.z, radius,
        });
        placed = true;
        break;
      }
      if (!placed) this._skippedPlacements++;
    }
  }

  // True when (centerX, centerZ) with placement radius `radius` is closer
  // than radius + otherRadius + PLACEMENT_GAP to any live instance centre
  // or any queued spawn centre. Instances/jobs without a usable centre
  // cannot conflict and are skipped.
  _placementConflicts(centerX, centerZ, radius) {
    for (const instance of this._active) {
      const c = instance && instance.center;
      if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
      const minDist = radius + placementRadius(instance.id, instance.radius) + PLACEMENT_GAP;
      const dx = centerX - c.x;
      const dz = centerZ - c.z;
      if (dx * dx + dz * dz < minDist * minDist) return true;
    }
    for (const job of this._spawnQueue) {
      const qx = Number.isFinite(job.centerX) ? job.centerX : job.x;
      const qz = Number.isFinite(job.centerZ) ? job.centerZ : job.z;
      if (!Number.isFinite(qx) || !Number.isFinite(qz)) continue;
      const minDist = radius + placementRadius(job.id, job.radius) + PLACEMENT_GAP;
      const dx = centerX - qx;
      const dz = centerZ - qz;
      if (dx * dx + dz * dz < minDist * minDist) return true;
    }
    return false;
  }

  // Build at most one queued spawn (FIFO). A declined/throwing spawn
  // still spends this frame's budget. Jobs for unloaded chunks are
  // purged in _disposeChunk, so a queued job's chunk is live here.
  _processSpawnQueue() {
    const job = this._spawnQueue.shift();
    if (!job) return;
    const instances = this._byChunk.get(job.key);
    if (!instances) return;

    let instance = null;
    try {
      instance = job.spawner.spawn(job.x, job.z, job.yaw, job.key);
    } catch (err) {
      console.warn(`[gimmicks] module ${job.id} spawn() threw at chunk ${job.key}; skipped`, err);
      return;
    }
    if (!instance) return; // module declined this placement
    instances.push(instance);
    this._active.add(instance);
    this._attachLabel(instance);
  }

  _disposeChunk(key) {
    const instances = this._byChunk.get(key) || [];
    this._byChunk.delete(key);
    // Not-yet-built spawns for this chunk must never materialise.
    if (this._spawnQueue.length) {
      this._spawnQueue = this._spawnQueue.filter((job) => job.key !== key);
    }
    for (const instance of instances) {
      this._active.delete(instance);
      this._handledLastFrame.delete(instance);
      this._disposeInstance(instance);
    }
  }

  _disposeInstance(instance) {
    this._detachLabel(instance);
    try {
      if (instance && typeof instance.dispose === 'function') instance.dispose();
    } catch (err) {
      console.warn('[gimmicks] instance dispose() threw; ignored', err);
    }
  }

  // ------------------------------------------------------------ frame update

  update(dt, S) {
    if (this._disposed) return false;
    // Spawn budget: at most one queued structure is built per frame,
    // so chunk borders never stall a frame with several geometries.
    this._processSpawnQueue();
    if (!S || !S.pos) return false;
    if (!Array.isArray(S.events)) S.events = [];
    // Modules (tunnels) set S.inTunnel=true while the player is inside;
    // reset it each frame so only this frame's modules can raise it.
    S.inTunnel = false;

    let handled = false;
    let scripted = false;
    // Snapshot: spawning/disposal is chunk-driven (syncChunks), but a
    // snapshot keeps iteration safe if an update ever mutates the set.
    for (const instance of [...this._active]) {
      const handledLastFrame = !!instance && this._handledLastFrame.has(instance);
      const scriptedNow = !!instance && !!(instance.scripted || instance.activeScripted);

      // Distance gate (horizontal, from the instance centre): far
      // instances are not ticked at all. Large instances (long rails) extend
      // the gate by their own radius so their ends still tick. Scripted
      // instances and ones that handled the player last frame always tick,
      // so a ride never freezes mid-sequence. No usable centre = near.
      let near = true;
      const c = instance && instance.center;
      if (c && Number.isFinite(c.x) && Number.isFinite(c.z)
        && Number.isFinite(S.pos.x) && Number.isFinite(S.pos.z)) {
        const gateR = Math.max(GATE_RADIUS, (Number(instance.radius) || 0) + 24);
        const dx = S.pos.x - c.x;
        const dz = S.pos.z - c.z;
        near = dx * dx + dz * dz <= gateR * gateR;
      }

      let handledThisFrame = false;
      if ((near || scriptedNow || handledLastFrame)
        && instance && typeof instance.update === 'function' && !this._broken.has(instance)) {
        try {
          handledThisFrame = !!instance.update(dt, S);
          if (handledThisFrame) {
            handled = true;
            this._handledLastFrame.add(instance);
          } else {
            this._handledLastFrame.delete(instance);
          }
        } catch (err) {
          this._handledLastFrame.delete(instance);
          const errors = (this._updateErrors.get(instance) || 0) + 1;
          this._updateErrors.set(instance, errors);
          if (errors === 1) {
            console.warn('[gimmicks] instance update() threw', err);
          }
          if (errors >= MAX_UPDATE_ERRORS) {
            this._broken.add(instance);
            if (errors === MAX_UPDATE_ERRORS) {
              console.warn(`[gimmicks] instance disabled after ${MAX_UPDATE_ERRORS} update() errors`);
            }
          }
        }
      }
      if (instance && (instance.scripted || instance.activeScripted)) scripted = true;
      // Name toast on activation (scripted start or a handled trigger frame).
      if (instance && instance.displayName) {
        const activeNow = handledThisFrame || !!(instance.scripted || instance.activeScripted);
        if (activeNow && !instance._labelToastOn) {
          S.events.push({ type: 'toast', text: instance.displayName, dur: 1300 });
        }
        instance._labelToastOn = activeNow;
      }
      // Collection is gated like ticking, but an instance that moved
      // the player this frame (scripted/handled) still collects.
      const collectExempt = handledLastFrame || handledThisFrame
        || (!!instance && !!(instance.scripted || instance.activeScripted));
      this._collect(instance, S, collectExempt);
    }

    this._busy = handled || scripted;
    return handled;
  }

  _collect(instance, S, exempt = false) {
    if (!instance || !S.pos) return;
    if (!exempt) {
      // Same GATE_RADIUS centre distance as the tick gate, checked
      // against the current player position.
      const c = instance.center;
      if (c && Number.isFinite(c.x) && Number.isFinite(c.z)
        && Number.isFinite(S.pos.x) && Number.isFinite(S.pos.z)) {
        const dx = S.pos.x - c.x;
        const dz = S.pos.z - c.z;
        if (dx * dx + dz * dz > GATE_R2) return;
      }
    }
    // Read the player point fresh: a scripted instance may have moved
    // S.pos during its update() above.
    const px = S.pos.x;
    const py = S.pos.y + 1.0;
    const pz = S.pos.z;

    if (Array.isArray(instance.rings)) {
      for (const ring of instance.rings) {
        if (!ring || ring.taken) continue;
        const dx = ring.x - px;
        const dy = ring.y - py;
        const dz = ring.z - pz;
        if (dx * dx + dy * dy + dz * dz < RING_R2) {
          ring.taken = true;
          if (ring.mesh) ring.mesh.visible = false;
          S.events.push({ type: 'ring', x: ring.x, y: ring.y, z: ring.z });
        }
      }
    }

    const gem = instance.gem;
    if (gem && !gem.taken) {
      const dx = gem.x - px;
      const dy = gem.y - py;
      const dz = gem.z - pz;
      if (dx * dx + dy * dy + dz * dz < GEM_R2) {
        gem.taken = true;
        if (gem.mesh) gem.mesh.visible = false;
        S.events.push({ type: 'gem', x: gem.x, y: gem.y, z: gem.z, colorIdx: gem.colorIdx });
      }
    }
  }

  // ------------------------------------------------------------ teardown

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    this._busy = false;

    // Instances first (they may use the spawners' shared resources),
    // then each spawner's shared resources.
    for (const key of [...this._byChunk.keys()]) this._disposeChunk(key);
    this._active.clear();
    this._spawnQueue.length = 0;

    for (const { id, spawner } of this._spawners) {
      try {
        if (typeof spawner.disposeShared === 'function') spawner.disposeShared();
      } catch (err) {
        console.warn(`[gimmicks] module ${id} disposeShared() threw; ignored`, err);
      }
    }
    this._spawners.length = 0;
    for (const mat of this._labelCache.values()) {
      if (mat.map) mat.map.dispose();
      mat.dispose();
    }
    this._labelCache.clear();
    this._scene = null;
  }
}
