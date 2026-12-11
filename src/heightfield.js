// Deterministic heightfield for the endless runner.
// Pure JS: no imports, no Math.random. The PERM table below is built once
// at load from a fixed seed and never mutated, so heightAt stays a pure
// function: same (x, z) always produces the same height, and chunks
// generated at different times on chunk borders agree exactly.

export const SEED = 1337;

/**
 * Deterministic 2D integer hash -> [0, 1).
 * Avalanche-style mixing of ix, iz and salt with Math.imul.
 */
export function hash2(ix, iz, salt = 0) {
  let h = SEED | 0;
  h ^= Math.imul(ix | 0, 0x27d4eb2d);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= Math.imul(iz | 0, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 13), 0x27d4eb2d);
  h ^= Math.imul((salt | 0) + 1, 0x9e3779b1);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * mulberry32-style RNG seeded from hash2(cx, cz, salt).
 * Returns a function producing successive values in [0, 1).
 * Each call creates an independent stream; the same arguments always
 * replay the same sequence.
 */
export function chunkRandom(cx, cz, salt = 0) {
  let a = Math.floor(hash2(cx, cz, salt) * 4294967296) >>> 0;
  if (a === 0) a = 0x9e3779b9;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fast permutation-table lattice hash, used ONLY by terrain value noise.
// hash2()/chunkRandom() above are intentionally unchanged: pickups, enemies
// and decor placement depend on their exact outputs. Terrain values shift
// with this cheaper hash and the trimmed finest octaves in rawHeight below,
// but the value distribution and gentle grades are preserved (verified
// against the original field's stats: p99 grade and % below water similar).
const PERM_SIZE = 2048;
const PERM_MASK = PERM_SIZE - 1;
const PERM_INV = 1 / PERM_SIZE;
const PERM = (() => {
  const p = new Uint16Array(PERM_SIZE);
  for (let i = 0; i < PERM_SIZE; i++) p[i] = i;
  // Deterministic Fisher-Yates shuffle (mulberry32-style stream, fixed seed).
  let a = (SEED ^ 0x9e3779b9) >>> 0;
  for (let i = PERM_SIZE - 1; i > 0; i--) {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    const j = Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (i + 1));
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  return p;
})();

// Fractal Brownian motion over smoothstep-interpolated value noise
// -> [0, 1), ~0.5 mean. The value-noise sample is inlined (hot path:
// 7 noise evaluations per heightAt); corner values are two PERM lookups
// each (shared row bases) instead of an avalanche hash2() per corner.
function fbm(x, z, octaves, salt) {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let fx = x;
  let fz = z;
  for (let i = 0; i < octaves; i++) {
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const dfx = fx - ix;
    const dfz = fz - iz;
    const ux = dfx * dfx * (3 - 2 * dfx);
    const uz = dfz * dfz * (3 - 2 * dfz);
    const s = (salt + i * 101) & PERM_MASK;
    const b0 = PERM[(ix ^ s) & PERM_MASK];
    const b1 = PERM[((ix + 1) ^ s) & PERM_MASK];
    const v00 = PERM[(b0 + iz) & PERM_MASK] * PERM_INV;
    const v10 = PERM[(b1 + iz) & PERM_MASK] * PERM_INV;
    const v01 = PERM[(b0 + iz + 1) & PERM_MASK] * PERM_INV;
    const v11 = PERM[(b1 + iz + 1) & PERM_MASK] * PERM_INV;
    const top = v00 + (v10 - v00) * ux;
    const bottom = v01 + (v11 - v01) * ux;
    sum += amp * (top + (bottom - top) * uz);
    norm += amp;
    amp *= 0.5;
    fx *= 2;
    fz *= 2;
  }
  return sum / norm;
}

function centered(v) {
  return v * 2 - 1; // [0,1) -> [-1,1)
}

// Unflattened rolling terrain height.
function rawHeight(x, z) {
  // Main hills: base wavelength ~1/0.012 ~= 83 units, amplitude +/-7
  // (3 octaves; the dropped finest contributed only ~+/-0.5 units at
  // ~10-unit wavelength).
  const main = centered(fbm(x * 0.012, z * 0.012, 3, 101));
  // Large swell: wavelength ~238 units (2 octaves; the dropped finest
  // octave contributed only ~+/-0.4 units at ~59-unit wavelength).
  // Positive areas are emphasised quadratically (still C1-smooth at 0)
  // for occasional larger hills, negative areas form broad valleys that
  // can dip below water level.
  const large = centered(fbm(x * 0.0042, z * 0.0042, 2, 202));
  const swell = large * 2.6 + (large > 0 ? large * large * 4.2 : 0);
  // Gentle detail: wavelength ~26 units, amplitude +/-1.1 (2 octaves; the
  // dropped finest octave contributed only ~+/-0.16 units).
  const detail = centered(fbm(x * 0.038, z * 0.038, 2, 303));
  return 1.5 + main * 7.0 + swell + detail * 1.1;
}

const FLAT_RADIUS = 14;
const BLEND_RADIUS = 55;
const FLAT_HEIGHT = 0.8;

/**
 * Playable terrain height at (x, z), in meters.
 * Flat plateau of height 0.8 within radius 14 of the origin (spawn),
 * smoothstep-blended to full rolling terrain by radius 55.
 * Gentle slopes (grade mostly < 0.8): main wavelength ~83 units with
 * +/-~7 unit amplitude over a 1.5 mean, plus a broad swell/valley
 * component (range about -2.6..+6.8) and small detail. Low valleys dip
 * below the water level (-1.2); high swells form occasional larger hills.
 */
export function heightAt(x, z) {
  const r = Math.sqrt(x * x + z * z);
  if (r <= FLAT_RADIUS) return FLAT_HEIGHT;
  const full = rawHeight(x, z);
  if (r >= BLEND_RADIUS) return full;
  const t = (r - FLAT_RADIUS) / (BLEND_RADIUS - FLAT_RADIUS);
  const s = t * t * (3 - 2 * t);
  return FLAT_HEIGHT + (full - FLAT_HEIGHT) * s;
}

/**
 * Surface normal at (x, z) as a plain normalized { x, y, z } object,
 * via central finite differences with eps = 0.6.
 */
export function groundNormal(x, z) {
  const eps = 0.6;
  const hl = heightAt(x - eps, z);
  const hr = heightAt(x + eps, z);
  const hd = heightAt(x, z - eps);
  const hu = heightAt(x, z + eps);
  const nx = hl - hr;
  const ny = 2 * eps;
  const nz = hd - hu;
  const len = Math.hypot(nx, ny, nz);
  if (len === 0) return { x: 0, y: 1, z: 0 };
  return { x: nx / len, y: ny / len, z: nz / len };
}
