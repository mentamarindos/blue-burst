// Terrain chunks, decorations, water, clouds and lights around the player.
//
// - Terrain is generated in 64x64 chunks (22x22 quads) from the pure
//   heightfield function, so adjacent chunks share exact edge vertices.
// - A 5x5 chunk neighbourhood (load radius 2) follows the player's chunk,
//   but generation is BUDGETED: at most one new chunk per update() call.
//   Missing chunks queue nearest-first; out-of-range chunks are disposed
//   immediately. Crossing a chunk border therefore spreads the old hitch
//   (up to 5 chunk builds + a full decor rebuild in one frame) over ~5
//   frames; fog hides the pop-in at the neighbourhood edge.
// - Decorations are deterministic per chunk (chunkRandom(cx, cz, 77)).
//   Placements are computed once per chunk (bounded attempts) and cached
//   on the chunk record; instance matrices are appended when a chunk
//   loads and shift-removed when it unloads, so no single update() ever
//   rebuilds decorations for the whole loaded set.
// - Tree/rock colliders (live this.colliders of {x,z,r,top}) follow the
//   same per-chunk append/shift-remove lifecycle as the instanced decor,
//   but collidable density is deliberately sparse (see TREE_COLLIDER_PROB /
//   ROCK_COLLIDER_MIN_SCALE): most placed trees/rocks are pass-through
//   visuals, so Sonic only snags on occasional, jumpable obstacles.
// - Per-frame work in update(): at most one chunk build + its decor, plus
//   water snapping, sun follow and cloud drift/wrap.
//
// Scene background/fog are owned by the caller and are not touched here.

import * as THREE from 'three';
import { heightAt as heightAtFn, groundNormal, chunkRandom, hash2 } from './heightfield.js';

const CHUNK = 64;
const SEG = 22;
const LOAD_RADIUS = 2;
// Sampled height grid per chunk build, including a 1-vertex ring outside
// the chunk so border vertices get the same neighbour-diff slope (and
// therefore colour) from either side.
const GRID = SEG + 3;
const WATER_Y = -1.2;
const CLOUD_COUNT = 36;
const CLOUD_BOX = 360;

// Decoration capacity bounds. Loaded area is 25 chunks, so the true maxima
// are 225 trees, 100 rocks and 500 flowers; capacities are generous.
const MAX_TRUNKS = 600;
const MAX_CANOPIES = 600;
const MAX_ROCKS = 256;
const MAX_FLOWERS = 800;

// Collider density: visuals stay dense, but only a sparse subset collides.
// Trees: ~1 in 6 placed trees (separate chunkRandom(cx, cz, 779) stream,
// drawn only for collider decisions, never from the placement stream 77).
const TREE_COLLIDER_PROB = 0.17;
// Rocks: only large ones collide. sx/sz are uniform in [0.6, 1.9), so
// Math.max(sx, sz) >= 1.55 keeps roughly 1 in 3 rocks in practice
// (theoretical ~47%; measured ~40% over the spawn neighbourhood).
const ROCK_COLLIDER_MIN_SCALE = 1.55;

// Vertex-color palette (THREE.Color converts hex sRGB -> linear working space).
const COL = {
  sandDry: new THREE.Color(0xe8cd85),
  sandWet: new THREE.Color(0xae955c),
  grassLight: new THREE.Color(0x6fc244),
  grassDark: new THREE.Color(0x2f7d2e),
  grassDry: new THREE.Color(0x9fb84f),
  dirt: new THREE.Color(0x96683f),
  rock: new THREE.Color(0x8a8a82),
};

const FLOWER_COLORS = [
  new THREE.Color(0xff6fb5), // pink
  new THREE.Color(0xffd94a), // yellow
  new THREE.Color(0xb47cff), // purple
];

// Module-scope scratch reused by chunk builds (single-threaded and
// non-reentrant; contents are consumed before the next build). Avoids
// per-call allocations in the generation path.
const _heightGrid = new Float32Array(GRID * GRID);
const _color = new THREE.Color();
const _target = new THREE.Color();

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

// First value of a chunkRandom(ix, iz, salt) stream, computed inline
// without allocating a closure per lattice corner. Bit-identical to
// chunkRandom(ix, iz, salt)().
function latticeFirst(ix, iz, salt) {
  let a = Math.floor(hash2(ix, iz, salt) * 4294967296) >>> 0;
  if (a === 0) a = 0x9e3779b9;
  a = (a + 0x6d2b79f5) >>> 0;
  let t = a;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Smooth spatial noise in [0, 1) derived from chunkRandom lattice values.
// Globally consistent across chunk borders (pure function of world x/z).
function spatialNoise(x, z, scale, salt) {
  const gx = x / scale;
  const gz = z / scale;
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const v00 = latticeFirst(ix, iz, salt);
  const v10 = latticeFirst(ix + 1, iz, salt);
  const v01 = latticeFirst(ix, iz + 1, salt);
  const v11 = latticeFirst(ix + 1, iz + 1, salt);
  const top = v00 + (v10 - v00) * ux;
  const bottom = v01 + (v11 - v01) * ux;
  return top + (bottom - top) * uz;
}

function wrapBox(v, size) {
  const half = size / 2;
  return (((v + half) % size) + size) % size - half;
}

export class World {
  constructor(scene) {
    this.scene = scene;
    this.chunks = new Map(); // "cx,cz" -> chunk record (see _generateOneChunk)
    this._pending = []; // missing desired chunks { cx, cz }, nearest generated first
    this._decorCounts = { trees: 0, rocks: 0, flowers: 0 }; // live instance totals
    this.colliders = []; // live tree/rock colliders {x,z,r,top}; mutated in place, never replaced
    this._playerCx = null;
    this._playerCz = null;
    this._disposed = false;

    // Scratch objects reused by rebuild/update paths.
    this._m4 = new THREE.Matrix4();
    this._v3 = new THREE.Vector3();
    this._s3 = new THREE.Vector3();
    this._euler = new THREE.Euler();
    this._quat = new THREE.Quaternion();

    // ---- Terrain material (shared by all chunk meshes) ----
    this._terrainMaterial = new THREE.MeshLambertMaterial({
      vertexColors: true,
      flatShading: true,
    });

    // ---- Lights ----
    this._hemi = new THREE.HemisphereLight(0xbfe8ff, 0x5a8f4f, 0.9);
    scene.add(this._hemi);

    this._sun = new THREE.DirectionalLight(0xfff2d8, 1.6);
    this._sun.castShadow = true;
    this._sun.shadow.mapSize.set(1024, 1024);
    const sc = this._sun.shadow.camera;
    sc.left = -55;
    sc.right = 55;
    sc.top = 55;
    sc.bottom = -55;
    sc.near = 10;
    sc.far = 220;
    this._sun.shadow.bias = -0.0005;
    this._sun.shadow.normalBias = 0.5;
    scene.add(this._sun);
    scene.add(this._sun.target);

    // ---- Water ----
    this._waterGeometry = new THREE.PlaneGeometry(600, 600);
    this._waterGeometry.rotateX(-Math.PI / 2);
    this._waterMaterial = new THREE.MeshStandardMaterial({
      color: 0x2fa8d8,
      transparent: true,
      opacity: 0.82,
      roughness: 0.15,
      metalness: 0,
    });
    this._water = new THREE.Mesh(this._waterGeometry, this._waterMaterial);
    this._water.position.set(0, WATER_Y, 0);
    scene.add(this._water);

    // ---- Decoration instanced meshes (global; instances appended/shift-removed per chunk) ----
    // Trunk geometry is translated so its base sits at the instance origin.
    this._trunkGeometry = new THREE.CylinderGeometry(0.14, 0.24, 2.8, 5);
    this._trunkGeometry.translate(0, 1.4, 0);
    this._trunkMaterial = new THREE.MeshLambertMaterial({
      color: 0x8a5a33,
      flatShading: true,
    });
    this._trunks = new THREE.InstancedMesh(this._trunkGeometry, this._trunkMaterial, MAX_TRUNKS);
    this._trunks.castShadow = true;
    this._trunks.frustumCulled = false;
    this._trunks.count = 0;
    scene.add(this._trunks);

    this._canopyGeometry = new THREE.IcosahedronGeometry(1.7, 0);
    this._canopyMaterial = new THREE.MeshLambertMaterial({
      color: 0x45a832,
      flatShading: true,
    });
    this._canopies = new THREE.InstancedMesh(this._canopyGeometry, this._canopyMaterial, MAX_CANOPIES);
    this._canopies.castShadow = true;
    this._canopies.frustumCulled = false;
    this._canopies.count = 0;
    scene.add(this._canopies);

    this._rockGeometry = new THREE.DodecahedronGeometry(0.9, 0);
    this._rockMaterial = new THREE.MeshLambertMaterial({
      color: 0x8d8d84,
      flatShading: true,
    });
    this._rocks = new THREE.InstancedMesh(this._rockGeometry, this._rockMaterial, MAX_ROCKS);
    this._rocks.castShadow = true;
    this._rocks.frustumCulled = false;
    this._rocks.count = 0;
    scene.add(this._rocks);

    this._flowerGeometry = new THREE.ConeGeometry(0.16, 0.5, 5);
    this._flowerGeometry.translate(0, 0.25, 0);
    this._flowerMaterial = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    });
    this._flowers = new THREE.InstancedMesh(this._flowerGeometry, this._flowerMaterial, MAX_FLOWERS);
    this._flowers.frustumCulled = false;
    this._flowers.count = 0;
    scene.add(this._flowers);

    // ---- Clouds ----
    this._cloudGeometry = new THREE.SphereGeometry(1, 7, 5);
    this._cloudMaterial = new THREE.MeshLambertMaterial({
      color: 0xffffff,
      flatShading: true,
    });
    this._clouds = new THREE.InstancedMesh(this._cloudGeometry, this._cloudMaterial, CLOUD_COUNT);
    this._clouds.frustumCulled = false;
    this._clouds.count = CLOUD_COUNT;
    scene.add(this._clouds);

    this._cloudData = [];
    const cloudRng = chunkRandom(4242, 777, 31415);
    for (let i = 0; i < CLOUD_COUNT; i++) {
      const sf = 0.75 + cloudRng() * 0.9;
      this._cloudData.push({
        x: (cloudRng() * 2 - 1) * (CLOUD_BOX / 2),
        z: (cloudRng() * 2 - 1) * (CLOUD_BOX / 2),
        y: 34 + cloudRng() * 22,
        sx: 6 * sf,
        sy: 1.2 * (0.8 + cloudRng() * 0.5),
        sz: 3 * sf * (0.85 + cloudRng() * 0.3),
        speed: 0.6 + cloudRng() * 1.4,
        yaw: cloudRng() * Math.PI,
      });
    }
    this._lastCloudMs = performance.now();
    this._layoutClouds(0, 0, 0);

    // Load the nearest spawn chunk now; the rest of the neighbourhood
    // streams in over the following updates (one chunk per update).
    this.update(0, 0);
  }

  /** Set of "cx,cz" chunk keys currently loaded. */
  get chunkKeys() {
    return new Set(this.chunks.keys());
  }

  /** Terrain height delegate (see heightfield.js). */
  heightAt(x, z) {
    return heightAtFn(x, z);
  }

  /**
   * Advance the world around the player at (px, pz).
   * Generation budget: this call generates AT MOST ONE new chunk (mesh +
   * that chunk's decor only) and never loops over the pending queue.
   * Out-of-range disposal happens immediately when the player's chunk
   * changes; sun, water and clouds are updated every call.
   */
  update(px, pz) {
    if (this._disposed) return;

    const pcx = Math.floor(px / CHUNK);
    const pcz = Math.floor(pz / CHUNK);
    if (pcx !== this._playerCx || pcz !== this._playerCz) {
      this._playerCx = pcx;
      this._playerCz = pcz;
      this._syncChunkQueue(pcx, pcz);
    }
    this._generateOneChunk(px, pz);

    // Water follows the player, snapped to a 32-unit grid (no swimming).
    this._water.position.set(
      Math.round(px / 32) * 32,
      WATER_Y,
      Math.round(pz / 32) * 32,
    );

    // Sun follows the player (position snapped to 4 units to reduce
    // shadow shimmer), aimed at the player's ground point.
    const sx = Math.round(px / 4) * 4;
    const sz = Math.round(pz / 4) * 4;
    const sy = heightAtFn(sx, sz);
    this._sun.position.set(sx + 40, sy + 70, sz + 25);
    this._sun.target.position.set(sx, sy, sz);
    this._sun.target.updateMatrixWorld();

    // Clouds drift +x and wrap around the player in a 360-unit box.
    const now = performance.now();
    let dt = (now - this._lastCloudMs) / 1000;
    this._lastCloudMs = now;
    if (!(dt > 0)) dt = 0;
    if (dt > 0.25) dt = 0.25;
    this._layoutClouds(px, pz, dt);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    const scene = this.scene;

    for (const chunk of this.chunks.values()) {
      scene.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
    }
    this.chunks.clear();
    this._pending.length = 0;
    this.colliders.length = 0;
    this._terrainMaterial.dispose();

    scene.remove(this._water);
    this._waterGeometry.dispose();
    this._waterMaterial.dispose();

    for (const mesh of [this._trunks, this._canopies, this._rocks, this._flowers, this._clouds]) {
      scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
      if (typeof mesh.dispose === 'function') mesh.dispose();
    }

    scene.remove(this._sun);
    scene.remove(this._sun.target);
    if (this._sun.shadow.map) {
      this._sun.shadow.map.dispose();
      this._sun.shadow.map = null;
    }
    scene.remove(this._hemi);
  }

  // ---- Internals ----

  // Runs only when the player's chunk changes. Disposes out-of-range
  // chunks immediately (bounded by the loaded set, <= 25) and rebuilds
  // the pending queue of missing desired chunks (<= 25 entries).
  // Generates nothing itself; _generateOneChunk is called separately.
  _syncChunkQueue(pcx, pcz) {
    for (const [key, chunk] of [...this.chunks]) {
      if (Math.abs(chunk.cx - pcx) > LOAD_RADIUS || Math.abs(chunk.cz - pcz) > LOAD_RADIUS) {
        this._removeChunk(key, chunk);
      }
    }
    this._pending.length = 0;
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        const cx = pcx + dx;
        const cz = pcz + dz;
        if (!this.chunks.has(`${cx},${cz}`)) this._pending.push({ cx, cz });
      }
    }
  }

  // Generates AT MOST ONE chunk: the pending chunk nearest the player.
  // The queue holds <= 25 entries, so the per-call sort is trivial; no
  // loop here ever generates a second chunk.
  _generateOneChunk(px, pz) {
    if (this._pending.length === 0) return;
    this._pending.sort((a, b) => {
      const ax = a.cx * CHUNK + CHUNK / 2 - px;
      const az = a.cz * CHUNK + CHUNK / 2 - pz;
      const bx = b.cx * CHUNK + CHUNK / 2 - px;
      const bz = b.cz * CHUNK + CHUNK / 2 - pz;
      return (ax * ax + az * az) - (bx * bx + bz * bz) || a.cx - b.cx || a.cz - b.cz;
    });
    const { cx, cz } = this._pending.shift();
    const key = `${cx},${cz}`;
    if (this.chunks.has(key)) return; // defensive; queue holds only missing chunks

    const mesh = this._buildChunkMesh(cx, cz);
    this.scene.add(mesh);
    const chunk = {
      cx, cz, mesh,
      trees: [], rocks: [], flowers: [],
      treeStart: 0, rockStart: 0, flowerStart: 0,
      treeCount: 0, rockCount: 0, flowerCount: 0,
      colliderStart: 0, colliderCount: 0,
    };
    this.chunks.set(key, chunk);
    this._computeChunkDecor(chunk);
    this._appendChunkDecor(chunk);
  }

  _removeChunk(key, chunk) {
    this.scene.remove(chunk.mesh);
    chunk.mesh.geometry.dispose();
    this._removeChunkDecor(chunk);
    this.chunks.delete(key);
  }

  _buildChunkMesh(cx, cz) {
    const vertsPerRow = SEG + 1;
    const vertexCount = vertsPerRow * vertsPerRow;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const x0 = cx * CHUNK;
    const z0 = cz * CHUNK;
    const step = CHUNK / SEG;
    const color = _color;
    const target = _target;

    // Sample heights once into the scratch grid, including a 1-vertex ring
    // around the chunk. Vertex heights and neighbour-diff slopes below both
    // read from this grid (no extra heightAt calls for normals).
    for (let iz = 0; iz < GRID; iz++) {
      const z = z0 + ((iz - 1) / SEG) * CHUNK;
      const row = iz * GRID;
      for (let ix = 0; ix < GRID; ix++) {
        _heightGrid[row + ix] = heightAtFn(x0 + ((ix - 1) / SEG) * CHUNK, z);
      }
    }

    let vi = 0;
    for (let iz = 0; iz <= SEG; iz++) {
      for (let ix = 0; ix <= SEG; ix++) {
        const x = x0 + (ix / SEG) * CHUNK;
        const z = z0 + (iz / SEG) * CHUNK;
        const gi = iz + 1;
        const gj = ix + 1;
        const center = gi * GRID + gj;
        const h = _heightGrid[center];
        positions[vi * 3] = x;
        positions[vi * 3 + 1] = h;
        positions[vi * 3 + 2] = z;

        // Slope (normal.y) from grid neighbour diffs.
        const gx = (_heightGrid[center + 1] - _heightGrid[center - 1]) / (2 * step);
        const gz = (_heightGrid[center + GRID] - _heightGrid[center - GRID]) / (2 * step);
        const normalY = 1 / Math.sqrt(1 + gx * gx + gz * gz);
        const noise = spatialNoise(x, z, 11, 9001) * 0.65 + spatialNoise(x, z, 4, 9002) * 0.35;

        // Base color by height.
        if (h < 0.2) {
          // Sand; wetter/darker toward and below the waterline.
          const wet = clamp01((0.2 - h) / 1.4);
          color.copy(COL.sandDry).lerp(COL.sandWet, wet);
        } else {
          color.copy(COL.grassDark).lerp(COL.grassLight, clamp01(noise));
          // Slight drying/lightening on high grass before rock takes over.
          color.lerp(COL.grassDry, clamp01((h - 4.5) / 3) * 0.35);
          // Sandy shore blend right at the waterline.
          target.copy(color);
          color.lerpColors(COL.sandDry, target, clamp01((h - 0.2) / 0.35));
        }

        // Dirt on the steepest slopes of this terrain (grade ~0.17+,
        // normal.y ~0.985), rock on severe slopes (grade ~0.36+) / high ground.
        // Terrain grades stay well under 0.8, so thresholds are set from
        // normal.y in the range this heightfield actually produces.
        const slopeMix = clamp01((0.985 - normalY) / 0.045);
        const highMix = clamp01((h - 6.2) / 2.8);
        const rockMix = Math.max(slopeMix * 0.95, highMix * 0.9);
        if (rockMix > 0) {
          const severe = clamp01((0.96 - normalY) / 0.025);
          const rockiness = clamp01(Math.max(severe, highMix) * (0.85 + noise * 0.3));
          target.copy(COL.dirt).lerp(COL.rock, rockiness);
          color.lerp(target, rockMix);
        }

        const tint = 0.92 + noise * 0.16;
        colors[vi * 3] = color.r * tint;
        colors[vi * 3 + 1] = color.g * tint;
        colors[vi * 3 + 2] = color.b * tint;
        vi++;
      }
    }

    const indices = new Uint16Array(SEG * SEG * 6);
    let ii = 0;
    for (let iz = 0; iz < SEG; iz++) {
      for (let ix = 0; ix < SEG; ix++) {
        const a = iz * vertsPerRow + ix;
        const b = a + 1;
        const c = a + vertsPerRow;
        const d = c + 1;
        indices[ii++] = a;
        indices[ii++] = c;
        indices[ii++] = b;
        indices[ii++] = b;
        indices[ii++] = c;
        indices[ii++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    // BufferGeometry.setIndex only wraps plain arrays in a BufferAttribute;
    // a raw Uint16Array would be stored as-is (no .count/.array), leaving
    // computeVertexNormals with zero faces (all-zero normals) and breaking
    // the renderer's indexed draw for this geometry.
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeVertexNormals();

    const mesh = new THREE.Mesh(geometry, this._terrainMaterial);
    mesh.receiveShadow = true;
    mesh.name = `terrain_${cx}_${cz}`;
    return mesh;
  }

  // Compute placements for ONE chunk and cache them on its record.
  // Deterministic per chunk (chunkRandom(cx, cz, 77) with a fresh stream
  // per chunk), so placements are identical to the old all-chunk replay
  // regardless of load order. Attempts are hard-bounded (60 + 24 + 80).
  _computeChunkDecor(chunk) {
    const { cx, cz } = chunk;
    const trees = chunk.trees;
    const rocks = chunk.rocks;
    const flowers = chunk.flowers;
    const rng = chunkRandom(cx, cz, 77);
    const baseX = cx * CHUNK;
    const baseZ = cz * CHUNK;

    // Trees: 4-9 per chunk, on gentle grass above the water.
    const treeTarget = 4 + Math.floor(rng() * 6);
    let placed = 0;
    for (let attempt = 0; attempt < 60 && placed < treeTarget; attempt++) {
      const x = baseX + rng() * CHUNK;
      const z = baseZ + rng() * CHUNK;
      const y = heightAtFn(x, z);
      if (y < 0.35) continue;
      if (groundNormal(x, z).y < 0.74) continue;
      trees.push({
        x, y, z,
        s: 0.85 + rng() * 0.5,
        rot: rng() * Math.PI * 2,
      });
      placed++;
    }

    // Rocks: 2-4 per chunk, can sit on slopes and shorelines.
    const rockTarget = 2 + Math.floor(rng() * 3);
    placed = 0;
    for (let attempt = 0; attempt < 24 && placed < rockTarget; attempt++) {
      const x = baseX + rng() * CHUNK;
      const z = baseZ + rng() * CHUNK;
      const y = heightAtFn(x, z);
      if (y < -0.6) continue;
      rocks.push({
        x, y, z,
        sx: 0.6 + rng() * 1.3,
        sy: 0.6 + rng() * 0.9,
        sz: 0.6 + rng() * 1.3,
        rx: rng() * Math.PI,
        ry: rng() * Math.PI * 2,
        rz: rng() * Math.PI,
      });
      placed++;
    }

    // Flowers: 10-20 per chunk, on grass.
    const flowerTarget = 10 + Math.floor(rng() * 11);
    placed = 0;
    for (let attempt = 0; attempt < 80 && placed < flowerTarget; attempt++) {
      const x = baseX + rng() * CHUNK;
      const z = baseZ + rng() * CHUNK;
      const y = heightAtFn(x, z);
      if (y < 0.35 || y > 6.5) continue;
      if (groundNormal(x, z).y < 0.8) continue;
      flowers.push({
        x, y, z,
        s: 0.8 + rng() * 0.6,
        rot: rng() * Math.PI * 2,
        c: Math.floor(rng() * 3),
      });
      placed++;
    }
  }

  // Append one newly loaded chunk's instances at the live buffer ends.
  // Writes only this chunk's instances (at most 9 trees x2 meshes, 4 rocks,
  // 20 flowers), never the whole loaded set.
  _appendChunkDecor(chunk) {
    const counts = this._decorCounts;

    // Colliders for this chunk form one contiguous range (trees, then
    // rocks) appended at the live array end, mirroring the decor ranges.
    // Collider decisions use a SEPARATE deterministic stream (salt 779),
    // drawn once per rendered tree in placement order below; the placement
    // stream (salt 77 in _computeChunkDecor) is untouched, so visuals are
    // identical. Rocks need no draw: their decision is purely scale-based.
    chunk.colliderStart = this.colliders.length;
    chunk.colliderCount = 0;
    const colliderRng = chunkRandom(chunk.cx, chunk.cz, 779);

    chunk.treeStart = counts.trees;
    chunk.treeCount = Math.min(chunk.trees.length, MAX_TRUNKS - counts.trees, MAX_CANOPIES - counts.trees);
    if (chunk.treeCount < 0) chunk.treeCount = 0;
    for (let i = 0; i < chunk.treeCount; i++) {
      const t = chunk.trees[i];
      const at = chunk.treeStart + i;
      this._quat.setFromEuler(this._euler.set(0, t.rot, 0));
      this._v3.set(t.x, t.y - 0.05, t.z);
      this._s3.set(t.s, t.s, t.s);
      this._trunks.setMatrixAt(at, this._m4.compose(this._v3, this._quat, this._s3));
      this._v3.set(t.x, t.y + 2.95 * t.s, t.z);
      this._s3.set(t.s, t.s * 0.65, t.s);
      this._canopies.setMatrixAt(at, this._m4.compose(this._v3, this._quat, this._s3));
      // Sparse, forgiving trunk collider: only ~1 in 6 trees collides,
      // the rest are pass-through foliage. Collidable trees use a slim
      // radius and a top a full jump just clears (jump apex ~2.68m feet;
      // the canopy visual sits above that).
      if (colliderRng() < TREE_COLLIDER_PROB) {
        this.colliders.push({ x: t.x, z: t.z, r: 0.34, top: t.y + 2.7 });
        chunk.colliderCount++;
      }
    }
    counts.trees += chunk.treeCount;
    this._trunks.count = counts.trees;
    this._canopies.count = counts.trees;
    if (chunk.treeCount > 0) {
      this._trunks.instanceMatrix.needsUpdate = true;
      this._canopies.instanceMatrix.needsUpdate = true;
    }

    // Rocks (half-buried).
    chunk.rockStart = counts.rocks;
    chunk.rockCount = Math.min(chunk.rocks.length, MAX_ROCKS - counts.rocks);
    if (chunk.rockCount < 0) chunk.rockCount = 0;
    for (let i = 0; i < chunk.rockCount; i++) {
      const r = chunk.rocks[i];
      this._quat.setFromEuler(this._euler.set(r.rx, r.ry, r.rz));
      this._v3.set(r.x, r.y + 0.25 * r.sy, r.z);
      this._s3.set(r.sx, r.sy, r.sz);
      this._rocks.setMatrixAt(chunk.rockStart + i, this._m4.compose(this._v3, this._quat, this._s3));
      // Only large rocks collide; small stones are pass-through. Rocks are
      // scaled non-uniformly (sx,sy,sz) for placement: radius from the
      // larger horizontal scale, top from the vertical scale. The low top
      // keeps collidable rocks jumpable / run-over-able at speed, not walls.
      const rockScale = Math.max(r.sx, r.sz);
      if (rockScale >= ROCK_COLLIDER_MIN_SCALE) {
        this.colliders.push({ x: r.x, z: r.z, r: 0.62 * rockScale, top: r.y + 0.5 * r.sy });
        chunk.colliderCount++;
      }
    }
    counts.rocks += chunk.rockCount;
    this._rocks.count = counts.rocks;
    if (chunk.rockCount > 0) this._rocks.instanceMatrix.needsUpdate = true;

    // Flowers with per-instance color.
    chunk.flowerStart = counts.flowers;
    chunk.flowerCount = Math.min(chunk.flowers.length, MAX_FLOWERS - counts.flowers);
    if (chunk.flowerCount < 0) chunk.flowerCount = 0;
    for (let i = 0; i < chunk.flowerCount; i++) {
      const f = chunk.flowers[i];
      this._quat.setFromEuler(this._euler.set(0, f.rot, 0));
      this._v3.set(f.x, f.y, f.z);
      this._s3.set(f.s, f.s, f.s);
      this._flowers.setMatrixAt(chunk.flowerStart + i, this._m4.compose(this._v3, this._quat, this._s3));
      this._flowers.setColorAt(chunk.flowerStart + i, FLOWER_COLORS[f.c]);
    }
    counts.flowers += chunk.flowerCount;
    this._flowers.count = counts.flowers;
    if (chunk.flowerCount > 0) {
      this._flowers.instanceMatrix.needsUpdate = true;
      if (this._flowers.instanceColor) this._flowers.instanceColor.needsUpdate = true;
    }
  }

  // Shift-remove one unloading chunk's instances (native copyWithin over
  // the live range only) and fix up start indices of chunks appended
  // after it. Bounded by the loaded set (<= 25 records).
  _removeChunkDecor(chunk) {
    const counts = this._decorCounts;
    if (chunk.treeCount > 0) {
      this._shiftRange(this._trunks, chunk.treeStart, chunk.treeCount, counts.trees, false);
      this._shiftRange(this._canopies, chunk.treeStart, chunk.treeCount, counts.trees, false);
      counts.trees -= chunk.treeCount;
      this._trunks.count = counts.trees;
      this._canopies.count = counts.trees;
      this._trunks.instanceMatrix.needsUpdate = true;
      this._canopies.instanceMatrix.needsUpdate = true;
      for (const other of this.chunks.values()) {
        if (other !== chunk && other.treeStart > chunk.treeStart) other.treeStart -= chunk.treeCount;
      }
    }
    if (chunk.rockCount > 0) {
      this._shiftRange(this._rocks, chunk.rockStart, chunk.rockCount, counts.rocks, false);
      counts.rocks -= chunk.rockCount;
      this._rocks.count = counts.rocks;
      this._rocks.instanceMatrix.needsUpdate = true;
      for (const other of this.chunks.values()) {
        if (other !== chunk && other.rockStart > chunk.rockStart) other.rockStart -= chunk.rockCount;
      }
    }
    if (chunk.flowerCount > 0) {
      this._shiftRange(this._flowers, chunk.flowerStart, chunk.flowerCount, counts.flowers, true);
      counts.flowers -= chunk.flowerCount;
      this._flowers.count = counts.flowers;
      this._flowers.instanceMatrix.needsUpdate = true;
      if (this._flowers.instanceColor) this._flowers.instanceColor.needsUpdate = true;
      for (const other of this.chunks.values()) {
        if (other !== chunk && other.flowerStart > chunk.flowerStart) other.flowerStart -= chunk.flowerCount;
      }
    }
    if (chunk.colliderCount > 0) {
      this.colliders.splice(chunk.colliderStart, chunk.colliderCount);
      for (const other of this.chunks.values()) {
        if (other !== chunk && other.colliderStart > chunk.colliderStart) other.colliderStart -= chunk.colliderCount;
      }
    }
  }

  _shiftRange(mesh, start, n, total, withColor) {
    mesh.instanceMatrix.array.copyWithin(start * 16, (start + n) * 16, total * 16);
    if (withColor && mesh.instanceColor) {
      mesh.instanceColor.array.copyWithin(start * 3, (start + n) * 3, total * 3);
    }
  }

  _layoutClouds(px, pz, dt) {
    for (let i = 0; i < this._cloudData.length; i++) {
      const c = this._cloudData[i];
      c.x += c.speed * dt;
      const wx = px + wrapBox(c.x - px, CLOUD_BOX);
      const wz = pz + wrapBox(c.z - pz, CLOUD_BOX);
      this._quat.setFromEuler(this._euler.set(0, c.yaw, 0));
      this._v3.set(wx, c.y, wz);
      this._s3.set(c.sx, c.sy, c.sz);
      this._clouds.setMatrixAt(i, this._m4.compose(this._v3, this._quat, this._s3));
    }
    this._clouds.count = this._cloudData.length;
    this._clouds.instanceMatrix.needsUpdate = true;
  }
}
