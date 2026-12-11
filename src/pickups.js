// Rings + gems for the endless runner.
// Static rings are a single InstancedMesh rewritten every frame;
// gems are pooled individual meshes; scattered (dropped) rings are a
// small pool of individual meshes with simple bounce physics.
import * as THREE from 'three';
import { heightAt, chunkRandom } from './heightfield.js';

export const GEM_COLORS = [0x35e0ff, 0xff5fa2, 0x57ff8a, 0xb47aff, 0xffd23f];
export const GEM_NAMES = ['AZUL', 'ROSA', 'VERDE', 'MORADO', 'DORADO'];

const MAX_RINGS = 1000;
const MAX_GEMS = 48;
const SCATTER_POOL = 24;
const CHUNK_SIZE = 64; // matches world.js 64x64 chunks
const CHUNK_SEED = 4242;
const RING_STEP = 1.45;
const RING_LIFT = 1.15;
const RING_CELL = 4; // spatial-hash cell size (units) for collectAt()
const RING_MATRIX_RADIUS = 110; // only rewrite matrices for rings this near the player

export class Pickups {
  constructor(scene) {
    this._scene = scene;
    this._disposed = false;

    this._chunks = new Set();
    this.rings = []; // {x,y,z,phase,collected,chunkKey}
    this._ringBuckets = new Map(); // cellKey -> indices into this.rings
    this.gems = []; // {mesh,x,y,z,colorIdx,collected,chunkKey,phase}

    this._ringTotalCollected = 0;
    this._gemCount = 0;

    this._dummy = new THREE.Object3D();

    // --- Static rings: one instanced mesh for the whole world ---
    this._ringGeo = new THREE.TorusGeometry(0.42, 0.13, 8, 18);
    this._ringMat = new THREE.MeshStandardMaterial({
      color: 0xffc933,
      emissive: 0x8a5a00,
      emissiveIntensity: 0.55,
      metalness: 0.65,
      roughness: 0.3,
    });
    this._ringMesh = new THREE.InstancedMesh(this._ringGeo, this._ringMat, MAX_RINGS);
    this._ringMesh.frustumCulled = false;
    this._ringMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this._scene.add(this._ringMesh);
    // Park every instance at scale 0 so unused slots render nothing.
    this._zeroAllRingInstances();

    // --- Gems: shared geometry, one material per color, pooled meshes ---
    this._gemGeo = new THREE.OctahedronGeometry(0.55, 0);
    this._gemMats = GEM_COLORS.map((c) => new THREE.MeshStandardMaterial({
      color: c,
      emissive: c,
      emissiveIntensity: 0.7,
      roughness: 0.2,
      metalness: 0.1,
    }));
    this._gemPool = [];
    this._gemMeshTotal = 0;

    // --- Scattered rings: pooled individual meshes, same geo/mat ---
    this.scatteredRings = [];
    for (let i = 0; i < SCATTER_POOL; i++) {
      const mesh = new THREE.Mesh(this._ringGeo, this._ringMat);
      mesh.position.set(0, -999, 0);
      mesh.visible = false;
      this._scene.add(mesh);
      this.scatteredRings.push({
        mesh,
        vel: { x: 0, y: 0, z: 0 },
        life: 0,
        collected: false,
        grace: 0,
        active: false,
      });
    }
  }

  get gemCount() {
    return this._gemCount;
  }

  get ringTotalCollected() {
    return this._ringTotalCollected;
  }

  // ------------------------------------------------------------ chunks

  syncChunks(keys) {
    if (this._disposed || !keys) return;
    const next = keys instanceof Set ? keys : new Set(keys);

    // Unload chunks that are gone first, freeing ring slots + gem meshes.
    for (const key of this._chunks) {
      if (!next.has(key)) this._unloadChunk(key);
    }

    // Spawn chunks that are new (not in the previously loaded set).
    for (const key of next) {
      if (!this._chunks.has(key)) this._spawnChunk(key);
    }

    this._chunks = new Set(next);
  }

  _spawnChunk(key) {
    const comma = key.indexOf(',');
    const cx = parseInt(key.slice(0, comma), 10);
    const cz = parseInt(key.slice(comma + 1), 10);
    if (!Number.isFinite(cx) || !Number.isFinite(cz)) return;

    const rng = chunkRandom(cx, cz, CHUNK_SEED);
    const x0 = cx * CHUNK_SIZE;
    const z0 = cz * CHUNK_SIZE;
    const inset = 6;
    const span = CHUNK_SIZE - inset * 2;

    // 2-4 ring trails per chunk.
    const trailCount = 2 + Math.floor(rng() * 3);
    for (let t = 0; t < trailCount; t++) {
      const ox = x0 + inset + rng() * span;
      const oz = z0 + inset + rng() * span;
      const angle = rng() * Math.PI * 2;
      const n = 6 + Math.floor(rng() * 5); // 6-10 rings
      const isArc = rng() < 0.5;
      const dx = Math.cos(angle) * RING_STEP;
      const dz = Math.sin(angle) * RING_STEP;
      const phase = t * 1.7;
      for (let i = 0; i < n; i++) {
        const x = ox + dx * i;
        const z = oz + dz * i;
        let y = heightAt(x, z) + RING_LIFT;
        if (isArc && n > 1) y += Math.sin((i / (n - 1)) * Math.PI) * 1.6;
        this._addRing(x, y, z, key, phase + i * 0.35);
      }
    }

    // Rare gem (40%) with a landmark ring circle around it.
    if (rng() < 0.4) {
      const mesh = this._acquireGemMesh();
      if (mesh) {
        const gx = x0 + inset + rng() * span;
        const gz = z0 + inset + rng() * span;
        const colorIdx = Math.floor(rng() * 5) % 5;
        const gy = heightAt(gx, gz) + 2.0;
        const phase = rng() * Math.PI * 2;
        mesh.material = this._gemMats[colorIdx];
        mesh.position.set(gx, gy, gz);
        mesh.rotation.set(0, phase, 0);
        mesh.scale.set(1, 1.7, 1);
        mesh.visible = true;
        this.gems.push({
          mesh, x: gx, y: gy, z: gz, colorIdx, collected: false, chunkKey: key, phase,
        });
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * Math.PI * 2;
          const rx = gx + Math.cos(a) * 2.2;
          const rz = gz + Math.sin(a) * 2.2;
          this._addRing(rx, heightAt(rx, rz) + RING_LIFT, rz, key, (k / 8) * Math.PI * 2);
        }
      }
    }
  }

  _unloadChunk(key) {
    const rings = this.rings;
    const oldLen = rings.length;
    let w = 0;
    for (let i = 0; i < rings.length; i++) {
      if (rings[i].chunkKey !== key) rings[w++] = rings[i];
    }
    rings.length = w;
    // Indices shifted: rebuild the spatial buckets and rewrite every
    // surviving ring's instance at its new slot (static yaw) once, so the
    // distance-culled update path never shows a stale slot. One-off cost
    // on chunk unload, not per frame.
    this._rebuildRingBuckets();
    this._refreshRingInstancesStatic(oldLen);

    const gems = this.gems;
    w = 0;
    for (let i = 0; i < gems.length; i++) {
      const g = gems[i];
      if (g.chunkKey === key) {
        if (g.mesh) {
          this._releaseGemMesh(g.mesh);
          g.mesh = null;
        }
      } else {
        gems[w++] = g;
      }
    }
    gems.length = w;
  }

  _addRing(x, y, z, chunkKey, phase) {
    if (this.rings.length >= MAX_RINGS) {
      this._compactCollectedRings();
      if (this.rings.length >= MAX_RINGS) return false;
    }
    const idx = this.rings.length;
    const ring = { x, y, z, phase, collected: false, chunkKey };
    this.rings.push(ring);
    this._addRingToBucket(idx);
    // Sane static matrix at spawn: correct slot/position from birth, so a
    // far ring (>110u, whose matrix the per-frame update skips) still looks
    // right when approached; it starts spinning as the player nears.
    this._writeRingInstance(idx, ring, phase);
    this._ringMesh.instanceMatrix.needsUpdate = true;
    return true;
  }

  // Drop already-collected rings in place (their count is already tallied)
  // so a full instanced buffer does not block spawning in new chunks.
  _compactCollectedRings() {
    const rings = this.rings;
    const oldLen = rings.length;
    let w = 0;
    for (let i = 0; i < rings.length; i++) {
      if (!rings[i].collected) rings[w++] = rings[i];
    }
    rings.length = w;
    // Indices shifted (see _unloadChunk): bucket rebuild + one-off rewrite.
    this._rebuildRingBuckets();
    this._refreshRingInstancesStatic(oldLen);
  }

  // ------------------------------------------------------------ spatial hash

  _ringCellKey(x, z) {
    return Math.floor(x / RING_CELL) + ',' + Math.floor(z / RING_CELL);
  }

  _addRingToBucket(idx) {
    const r = this.rings[idx];
    if (!r) return;
    const key = this._ringCellKey(r.x, r.z);
    let bucket = this._ringBuckets.get(key);
    if (!bucket) {
      bucket = [];
      this._ringBuckets.set(key, bucket);
    }
    bucket.push(idx);
  }

  _rebuildRingBuckets() {
    this._ringBuckets.clear();
    for (let i = 0; i < this.rings.length; i++) this._addRingToBucket(i);
  }

  _writeRingInstance(i, r, yaw) {
    const dummy = this._dummy;
    dummy.position.set(r.x, r.y, r.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    this._ringMesh.setMatrixAt(i, dummy.matrix);
  }

  _zeroRingInstance(i) {
    const dummy = this._dummy;
    dummy.position.set(0, -999, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    this._ringMesh.setMatrixAt(i, dummy.matrix);
  }

  // Rewrite every live slot at its current ring (static yaw = phase) and
  // zero the tail slots vacated by a shift. Used once after unload/compact.
  _refreshRingInstancesStatic(oldLen) {
    const rings = this.rings;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (r.collected) this._zeroRingInstance(i);
      else this._writeRingInstance(i, r, r.phase);
    }
    for (let i = rings.length; i < oldLen; i++) this._zeroRingInstance(i);
    this._ringMesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------ gem pool

  _acquireGemMesh() {
    if (this._gemPool.length > 0) {
      const mesh = this._gemPool.pop();
      mesh.userData._pooled = false;
      return mesh;
    }
    if (this._gemMeshTotal >= MAX_GEMS) return null;
    const mesh = new THREE.Mesh(this._gemGeo, this._gemMats[0]);
    mesh.scale.set(1, 1.7, 1);
    mesh.visible = false;
    mesh.userData._pooled = false;
    this._gemMeshTotal++;
    this._scene.add(mesh);
    return mesh;
  }

  _releaseGemMesh(mesh) {
    if (!mesh || mesh.userData._pooled) return;
    mesh.userData._pooled = true;
    mesh.visible = false;
    this._gemPool.push(mesh);
  }

  // ------------------------------------------------------------ frame update

  update(dt, time, px, pz) {
    if (this._disposed) return;
    const dummy = this._dummy;

    // Rings: rewrite instances. Collected / unused -> scale 0.
    // With a player position, only rings within RING_MATRIX_RADIUS are
    // rewritten (others keep their last/static spawn matrix and resume
    // spinning when the player comes within range) — this avoids ~1000
    // matrix composes every frame. Without one
    // (smoke tests call update(dt, t)), fall back to rewriting all slots.
    const rings = this.rings;
    const ringLen = rings.length;
    if (Number.isFinite(px) && Number.isFinite(pz)) {
      const cull2 = RING_MATRIX_RADIUS * RING_MATRIX_RADIUS;
      let touched = false;
      for (let i = 0; i < ringLen; i++) {
        const r = rings[i];
        if (r.collected) continue; // matrix already zeroed at collect time
        const dx = r.x - px;
        const dz = r.z - pz;
        if (dx * dx + dz * dz > cull2) continue;
        dummy.position.set(r.x, r.y, r.z);
        dummy.rotation.set(0, time * 3 + r.phase, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        this._ringMesh.setMatrixAt(i, dummy.matrix);
        touched = true;
      }
      if (touched) this._ringMesh.instanceMatrix.needsUpdate = true;
    } else {
      for (let i = 0; i < MAX_RINGS; i++) {
        if (i < ringLen && !rings[i].collected) {
          const r = rings[i];
          dummy.position.set(r.x, r.y, r.z);
          dummy.rotation.set(0, time * 3 + r.phase, 0);
          dummy.scale.set(1, 1, 1);
        } else {
          dummy.position.set(0, -999, 0);
          dummy.rotation.set(0, 0, 0);
          dummy.scale.set(0, 0, 0);
        }
        dummy.updateMatrix();
        this._ringMesh.setMatrixAt(i, dummy.matrix);
      }
      this._ringMesh.instanceMatrix.needsUpdate = true;
    }

    // Gems: spin + bob.
    for (let i = 0; i < this.gems.length; i++) {
      const g = this.gems[i];
      if (g.collected || !g.mesh) continue;
      g.mesh.rotation.y += 2.2 * dt;
      g.mesh.position.y = g.y + Math.sin(time * 2 + g.phase) * 0.25;
    }

    // Scattered rings: gravity, bounce on terrain, life + blink.
    for (let i = 0; i < this.scatteredRings.length; i++) {
      const s = this.scatteredRings[i];
      if (!s.active) continue;
      s.life -= dt;
      if (s.life <= 0) {
        s.active = false;
        s.mesh.visible = false;
        continue;
      }
      if (s.grace > 0) s.grace -= dt;
      const v = s.vel;
      const p = s.mesh.position;
      v.y -= 22 * dt;
      p.x += v.x * dt;
      p.y += v.y * dt;
      p.z += v.z * dt;
      const floorY = heightAt(p.x, p.z) + 0.45;
      if (p.y < floorY) {
        p.y = floorY;
        v.y *= -0.55;
        v.x *= 0.75;
        v.z *= 0.75;
      }
      s.mesh.rotation.y += 10 * dt;
      s.mesh.rotation.x += 4 * dt;
      // Blink during the last 2s of the 6s life (i.e. after 4s).
      if (s.life < 2) {
        s.mesh.visible = ((time * 10) | 0) % 2 === 0;
      } else {
        s.mesh.visible = true;
      }
    }
  }

  _zeroAllRingInstances() {
    const dummy = this._dummy;
    dummy.position.set(0, -999, 0);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(0, 0, 0);
    dummy.updateMatrix();
    for (let i = 0; i < MAX_RINGS; i++) this._ringMesh.setMatrixAt(i, dummy.matrix);
    this._ringMesh.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------ collection

  collectAt(px, py, pz) {
    const result = { rings: 0, gems: [], scattered: 0 };
    if (this._disposed) return result;
    const cx = px;
    const cy = py + 1.0;
    const cz = pz;
    const RING_R2 = 1.6 * 1.6;
    const GEM_R2 = 2.0 * 2.0;

    const rings = this.rings;
    let hidAny = false;
    // Only rings in the player's 4u cell and its 3x3 neighbourhood can be
    // within the 1.6u collection radius (cell size > radius), so the rest
    // of the ~700 rings are never distance-checked. Collected rings stay
    // in their bucket flagged, skipped by the check below.
    const cellX = Math.floor(cx / RING_CELL);
    const cellZ = Math.floor(cz / RING_CELL);
    for (let gx = cellX - 1; gx <= cellX + 1; gx++) {
      for (let gz = cellZ - 1; gz <= cellZ + 1; gz++) {
        const bucket = this._ringBuckets.get(gx + ',' + gz);
        if (!bucket) continue;
        for (let b = 0; b < bucket.length; b++) {
          const i = bucket[b];
          const r = rings[i];
          if (!r || r.collected) continue;
          const dx = r.x - cx;
          const dy = r.y - cy;
          const dz = r.z - cz;
          if (dx * dx + dy * dy + dz * dz < RING_R2) {
            r.collected = true;
            result.rings++;
            this._ringTotalCollected++;
            // Hide immediately; the next update() rewrites it anyway.
            const dummy = this._dummy;
            dummy.position.set(r.x, r.y, r.z);
            dummy.rotation.set(0, 0, 0);
            dummy.scale.set(0, 0, 0);
            dummy.updateMatrix();
            this._ringMesh.setMatrixAt(i, dummy.matrix);
            hidAny = true;
          }
        }
      }
    }
    if (hidAny) this._ringMesh.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < this.gems.length; i++) {
      const g = this.gems[i];
      if (g.collected || !g.mesh) continue;
      const dx = g.x - cx;
      const dy = g.mesh.position.y - cy;
      const dz = g.z - cz;
      if (dx * dx + dy * dy + dz * dz < GEM_R2) {
        g.collected = true;
        this._gemCount++;
        result.gems.push({
          x: g.x, y: g.mesh.position.y, z: g.z, colorIdx: g.colorIdx,
        });
        this._releaseGemMesh(g.mesh);
        g.mesh = null;
      }
    }

    for (let i = 0; i < this.scatteredRings.length; i++) {
      const s = this.scatteredRings[i];
      if (!s.active || s.collected || s.grace > 0) continue;
      const p = s.mesh.position;
      const dx = p.x - cx;
      const dy = p.y - cy;
      const dz = p.z - cz;
      if (dx * dx + dy * dy + dz * dz < RING_R2) {
        s.collected = true;
        s.active = false;
        s.mesh.visible = false;
        result.scattered++;
        this._ringTotalCollected++;
      }
    }

    return result;
  }

  // ------------------------------------------------------------ scattered

  scatter(fromPos, count) {
    if (this._disposed || !fromPos || count <= 0) return 0;
    let spawned = 0;
    for (let i = 0; i < this.scatteredRings.length && spawned < count; i++) {
      const s = this.scatteredRings[i];
      if (s.active) continue;
      const angle = Math.random() * Math.PI * 2;
      const hSpeed = 4 + Math.random() * 5; // 4-9 horizontal
      s.vel.x = Math.cos(angle) * hSpeed;
      s.vel.z = Math.sin(angle) * hSpeed;
      s.vel.y = 7 + Math.random() * 5; // 7-12 up
      s.mesh.position.set(fromPos.x, fromPos.y + 1.0, fromPos.z);
      s.mesh.rotation.set(0, angle, 0);
      s.mesh.visible = true;
      s.life = 6;
      s.grace = 0.45;
      s.collected = false;
      s.active = true;
      spawned++;
    }
    return spawned;
  }

  // ------------------------------------------------------------ queries

  nearestGem(px, pz) {
    let best = null;
    let bestD2 = Infinity;
    for (let i = 0; i < this.gems.length; i++) {
      const g = this.gems[i];
      if (g.collected) continue;
      const dx = g.x - px;
      const dz = g.z - pz;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = g;
      }
    }
    if (!best) return null;
    return { x: best.x, z: best.z, dist: Math.sqrt(bestD2) };
  }

  // ------------------------------------------------------------ teardown

  dispose() {
    if (this._disposed) return;
    this._disposed = true;

    for (let i = 0; i < this.scatteredRings.length; i++) {
      this._scene.remove(this.scatteredRings[i].mesh);
    }
    this.scatteredRings.length = 0;

    const seen = new Set();
    for (let i = 0; i < this._gemPool.length; i++) {
      const m = this._gemPool[i];
      if (!seen.has(m)) {
        seen.add(m);
        this._scene.remove(m);
      }
    }
    for (let i = 0; i < this.gems.length; i++) {
      const m = this.gems[i].mesh;
      if (m && !seen.has(m)) {
        seen.add(m);
        this._scene.remove(m);
      }
    }
    this._gemPool.length = 0;
    this.gems.length = 0;

    this._scene.remove(this._ringMesh);
    this._ringMesh.dispose();
    this._ringGeo.dispose();
    this._ringMat.dispose();
    this._gemGeo.dispose();
    for (let i = 0; i < this._gemMats.length; i++) this._gemMats[i].dispose();

    this.rings.length = 0;
    this._ringBuckets.clear();
    this._chunks.clear();
  }
}
