// Mega ramps & water slides for the endless runner.
//
// Two structure kinds, chosen per spawn by chunkRandom(cx, cz, 3131):
//   value < 0.5  -> quarter ramp (straight, launches the player)
//   value >= 0.5 -> water slide  (S-curve, ski-jump rise then descent)
//
// Physics is surface-follow in update(): when the player's feet are within
// the structure's lateral band and close to its interpolated surface height,
// the structure owns the frame, snaps pos.y to the surface, grounds the
// player and applies its slope speed effects. Entrances are magnetic: near
// the start (or after drifting off sideways mid-path) a roughly-aligned
// player is captured and pulled onto the centreline over ~0.25s (see
// MAGNET_* constants below). Leaving the end launches (ramp) or hands back
// to terrain physics (slide).
import * as THREE from 'three';
import { heightAt, chunkRandom } from '../heightfield.js';

// Quarter ramp (long-distance structure).
const RAMP_LENGTH = 32;
const RAMP_STEP = 1.6; // 21 samples
const RAMP_HEIGHT = 19;
const RAMP_HALF_WIDTH = 7; // width 14

// Water slide (long-distance S-curve).
const SLIDE_LENGTH = 48;
const SLIDE_SEGMENTS = 32; // 33 samples, step 1.5
const SLIDE_HALF_WIDTH = 2.6;
const SLIDE_PEAK = 15;
const SLIDE_END_LIFT = 0.8; // descends to gy0 + 0.8
const SLIDE_OFFSET = 6;

// Surface ownership: while following (onSurface at update entry),
// update() integrates XZ itself and returns handled=true, so main
// physics (gravity + terrain snap) never runs on the structure that
// substep. The old false-return follow let main physics integrate XZ
// AFTER the surface snap, so on steep slopes the rendered feet lagged
// the deck by slope*speed*dt (up to ~1.6u at boost speed — half the
// body inside the ribbon, and sunk far enough to activate the
// support-pole colliders head-on), and near the entrance main's
// terrain-stick snapped pos.y back down to terrain every substep (at
// boost speed the ramp's exponential Y ease could not outrun the
// rising deck plus the stick, and the rider was dropped under the
// ramp entirely).
const PLAYER_RADIUS = 0.55; // mirrors game.js PLAYER_R
const SLIDE_LATERAL_LIMIT = SLIDE_HALF_WIDTH - PLAYER_RADIUS; // 2.05
const RAMP_LATERAL_LIMIT = RAMP_HALF_WIDTH - PLAYER_RADIUS; // 6.45
const SLIDE_JUMP_VY = 13.5; // mirrors game.js JUMP_V
const SLIDE_EXIT_VY = 1; // small non-negative hand-back velocity at slide end

// Instance radius = length/2 + 8 (ramp 24, slide 32), so manager
// gating/collision ranges centred on the path midpoint cover the structure.
const RAMP_RADIUS = RAMP_LENGTH / 2 + 8;
const SLIDE_RADIUS = SLIDE_LENGTH / 2 + 8;

// Magnetic capture (entrance + mid-path re-capture).
// Entrance zone: from MAGNET_BEFORE units before sample0 (projected on the
// initial tangent line) to 25% along the path, lateral tolerance
// halfWidth+MAGNET_ENTRANCE_EXTRA tapering to halfWidth by 25% along, feet
// within [entryY-MAGNET_ENTRANCE_BELOW, entryY+MAGNET_ENTRANCE_ABOVE].
// Mid-path re-capture: lateral halfWidth+MAGNET_MID_EXTRA, feet within
// [sampleY-MAGNET_MID_BELOW, sampleY+MAGNET_MID_ABOVE].
const MAGNET_BEFORE = 7;
const MAGNET_ENTRANCE_EXTRA = 2.2;
// Below tolerance matches the mid-path window (2.5): at the low
// slide/ramp entrance the deck is <1u above terrain, so main
// physics' terrain-stick snaps pos.y back DOWN to terrain after
// the gimmick snap each substep. With a 1.2 window the rising deck
// outgrew the window within a few steps and the rider was dropped
// under the slide (then stuck against a support pole). 2.5 keeps
// the oscillation inside the window until the deck is >1u above
// terrain and the stick no longer applies. Side entry is still
// blocked by the heading gate + edge colliders, not this window.
const MAGNET_ENTRANCE_BELOW = 2.5;
const MAGNET_ENTRANCE_ABOVE = 3.2;
const MAGNET_MID_EXTRA = 1.2;
const MAGNET_MID_BELOW = 2.5;
const MAGNET_MID_ABOVE = 2.8;
const MAGNET_BLEND_TIME = 0.25; // seconds of pull-in blending after capture
const MAGNET_LATERAL_RATE = 10; // /s exponential lateral pull to centreline
const MAGNET_MIN_SPEED = 12; // planar speed floor while magnetising

// Anti-stuck failsafes (surface mode must never become a trap):
// - jump-out: pressing jump while onSurface releases immediately and
//   suppresses re-capture briefly, so the post-physics gimmick call in
//   the same substeps cannot snap pos.y back to the surface (a jump
//   apex of ~2.7u never leaves the capture vertical windows on its own).
// - heading loss: while capturing (magnet blend / before the start),
//   sustained heading dot < 0.2 for 0.4s releases the magnet cleanly.
// - timeout: max continuous surface time, then release (velocity kept).
// - rollback: a stopped/slow player on an uphill slope creeps back
//   down instead of being frozen on the slope by surface follow.
const SURFACE_MAX_TIME = 8;
const HEADING_LOSS_DOT = 0.2;
const HEADING_LOSS_TIME = 0.4;
const EXIT_SUPPRESS_TIME = 0.5; // re-capture suppression after jump-out
const RELEASE_SUPPRESS_TIME = 0.6; // after timeout / heading-loss release
const ROLLBACK_ACCEL = 20; // * tangentY, applied below ROLLBACK_MAX_SPEED
const ROLLBACK_MAX_SPEED = 2.5;

// Side-collider spacing along each edge, and back-wall spacing (ramp).
const EDGE_COLLIDER_SPACING = 2;
const BACK_WALL_SPACING = 1.8;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(t) {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

// Quarter-ramp samples: h(u) = gy0 + (u/32)^2 * 19, straight along forward.
function buildRampSamples(x, z, yaw, gy0) {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const samples = [];
  const count = Math.round(RAMP_LENGTH / RAMP_STEP);
  for (let i = 0; i <= count; i++) {
    const u = i * RAMP_STEP;
    const t = u / RAMP_LENGTH;
    const y = gy0 + t * t * RAMP_HEIGHT;
    // dy/du = 2*u*RAMP_HEIGHT/RAMP_LENGTH^2; ty is the normalized tangent's Y.
    const dydu = (2 * u * RAMP_HEIGHT) / (RAMP_LENGTH * RAMP_LENGTH);
    samples.push({
      x: x + fx * u,
      y,
      z: z + fz * u,
      tx: fx,
      tz: fz,
      ty: dydu / Math.sqrt(1 + dydu * dydu),
      rx,
      rz,
      u,
    });
  }
  return samples;
}

// Water-slide samples: S-curve lateral offset sin(v*pi*1.5)*6; rises with a
// smoothstep to gy0+15 over the first 25%, then smoothstep-descends to
// gy0+0.8 at the end (zero slope at the crest and at the exit).
// Sample 0 is exactly at the spawn point (sin(0)=0 offset) with
// y = gy0 = heightAt(spawn), so the deck meets the terrain exactly at
// the entrance; the last sample is gy0+SLIDE_END_LIFT above gy0.
function buildSlideSamples(x, z, yaw, gy0) {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const samples = [];
  for (let i = 0; i <= SLIDE_SEGMENTS; i++) {
    const u = (i / SLIDE_SEGMENTS) * SLIDE_LENGTH;
    const v = u / SLIDE_LENGTH;
    const phase = v * Math.PI * 1.5;
    const offset = Math.sin(phase) * SLIDE_OFFSET;
    const offsetPrime = Math.cos(phase) * SLIDE_OFFSET * ((Math.PI * 1.5) / SLIDE_LENGTH);

    let y;
    let dydu;
    if (v < 0.25) {
      const t = v / 0.25;
      y = gy0 + SLIDE_PEAK * smoothstep(t);
      dydu = (SLIDE_PEAK * 6 * t * (1 - t)) / (0.25 * SLIDE_LENGTH);
    } else {
      const t = (v - 0.25) / 0.75;
      y = gy0 + SLIDE_PEAK + (SLIDE_END_LIFT - SLIDE_PEAK) * smoothstep(t);
      dydu = ((SLIDE_END_LIFT - SLIDE_PEAK) * 6 * t * (1 - t)) / (0.75 * SLIDE_LENGTH);
    }

    // Planar derivative of the centerline w.r.t. u, normalized.
    const px = fx + rx * offsetPrime;
    const pz = fz + rz * offsetPrime;
    const planLen = Math.hypot(px, pz);
    const tx = px / planLen;
    const tz = pz / planLen;
    const mag3 = Math.sqrt(planLen * planLen + dydu * dydu);

    samples.push({
      x: x + fx * u + rx * offset,
      y,
      z: z + fz * u + rz * offset,
      tx,
      tz,
      ty: dydu / mag3,
      rx: tz, // right-hand perpendicular of the local tangent
      rz: -tx,
      u,
    });
  }
  return samples;
}

// Edge-wall colliders: circles along BOTH edges of the path every
// ~EDGE_COLLIDER_SPACING units (interpolated between samples), centred just
// outside the surface edge. The main game resolves each as: collide if
// feetY < top-0.3 and horizDist < r+0.55, push out. So running on the
// surface near an edge is pushed inward, and approaching the elevated
// structure from ground level OUTSIDE is blocked by the edge wall.
function buildEdgeColliders(samples, halfWidth) {
  const colliders = [];
  if (!samples || samples.length === 0) return colliders;
  const offset = halfWidth + 0.15;

  function emit(x, y, z, rx, rz) {
    const len = Math.hypot(rx, rz) || 1;
    const nx = rx / len;
    const nz = rz / len;
    colliders.push({ x: x + nx * offset, z: z + nz * offset, r: 1.0, top: y + 1.0 });
    colliders.push({ x: x - nx * offset, z: z - nz * offset, r: 1.0, top: y + 1.0 });
  }

  const first = samples[0];
  emit(first.x, first.y, first.z, first.rx, first.rz);
  let travelled = 0;
  let lastEmitDist = 0;
  let nextDist = EDGE_COLLIDER_SPACING;
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i];
    const b = samples[i + 1];
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen <= 0) continue;
    while (nextDist <= travelled + segLen + 1e-9) {
      const t = (nextDist - travelled) / segLen;
      emit(
        a.x + (b.x - a.x) * t,
        a.y + (b.y - a.y) * t,
        a.z + (b.z - a.z) * t,
        a.rx + (b.rx - a.rx) * t,
        a.rz + (b.rz - a.rz) * t,
      );
      lastEmitDist = nextDist;
      nextDist += EDGE_COLLIDER_SPACING;
    }
    travelled += segLen;
  }
  // Cover the far end even when the path length is not a spacing multiple.
  if (travelled - lastEmitDist > 0.5) {
    const last = samples[samples.length - 1];
    emit(last.x, last.y, last.z, last.rx, last.rz);
  }
  return colliders;
}

// Append quad-strip indices for rows of [a, b] vertex pairs running forward.
// Unflipped winding faces up/outward (+right side); flipped faces the other way.
function stripIndices(rows, flip, out) {
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i][0];
    const b = rows[i][1];
    const c = rows[i + 1][0];
    const d = rows[i + 1][1];
    if (flip) out.push(a, b, c, b, d, c);
    else out.push(a, c, b, b, c, d);
  }
}

// Ramp ribbon + side skirts in one world-space BufferGeometry. Top colors
// alternate blue/white per sample; skirts run from each edge down to gy0-4.
function buildRampGeometry(samples, gy0) {
  const positions = [];
  const colors = [];
  const indices = [];
  const blue = new THREE.Color(0x1d6fe0);
  const white = new THREE.Color(0xf8fafc);
  const skirtColor = new THREE.Color(0x1e40af);
  const skirtY = gy0 - 4;

  function vert(x, y, z, color) {
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    return positions.length / 3 - 1;
  }

  const topRows = [];
  const leftRows = [];
  const rightRows = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const lx = s.x - s.rx * RAMP_HALF_WIDTH;
    const lz = s.z - s.rz * RAMP_HALF_WIDTH;
    const rxEdge = s.x + s.rx * RAMP_HALF_WIDTH;
    const rzEdge = s.z + s.rz * RAMP_HALF_WIDTH;
    const band = i % 2 === 0 ? blue : white;

    topRows.push([vert(lx, s.y, lz, band), vert(rxEdge, s.y, rzEdge, band)]);

    const leftTop = vert(lx, s.y, lz, skirtColor);
    const leftBottom = vert(lx, skirtY, lz, skirtColor);
    leftRows.push([leftTop, leftBottom]);

    const rightTop = vert(rxEdge, s.y, rzEdge, skirtColor);
    const rightBottom = vert(rxEdge, skirtY, rzEdge, skirtColor);
    rightRows.push([rightTop, rightBottom]);
  }

  stripIndices(topRows, false, indices);
  stripIndices(leftRows, true, indices);
  stripIndices(rightRows, false, indices);

  // End cap closing the wedge behind the lip.
  const last = samples[samples.length - 1];
  const tl = vert(last.x - last.rx * RAMP_HALF_WIDTH, last.y, last.z - last.rz * RAMP_HALF_WIDTH, skirtColor);
  const tr = vert(last.x + last.rx * RAMP_HALF_WIDTH, last.y, last.z + last.rz * RAMP_HALF_WIDTH, skirtColor);
  const bl = vert(last.x - last.rx * RAMP_HALF_WIDTH, skirtY, last.z - last.rz * RAMP_HALF_WIDTH, skirtColor);
  const br = vert(last.x + last.rx * RAMP_HALF_WIDTH, skirtY, last.z + last.rz * RAMP_HALF_WIDTH, skirtColor);
  indices.push(tl, bl, tr, tr, bl, br);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

// Slide ribbon: cyan bands alternating per sample along the S-curve.
function buildSlideGeometry(samples) {
  const positions = [];
  const colors = [];
  const indices = [];
  const cyanA = new THREE.Color(0x22d3ee);
  const cyanB = new THREE.Color(0x0891b2);

  function vert(x, y, z, color) {
    positions.push(x, y, z);
    colors.push(color.r, color.g, color.b);
    return positions.length / 3 - 1;
  }

  const rows = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const band = i % 2 === 0 ? cyanA : cyanB;
    rows.push([
      vert(s.x - s.rx * SLIDE_HALF_WIDTH, s.y, s.z - s.rz * SLIDE_HALF_WIDTH, band),
      vert(s.x + s.rx * SLIDE_HALF_WIDTH, s.y, s.z + s.rz * SLIDE_HALF_WIDTH, band),
    ]);
  }
  stripIndices(rows, false, indices);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function parseChunkKey(chunkKey, x, z) {
  if (typeof chunkKey === 'string') {
    const comma = chunkKey.indexOf(',');
    if (comma > 0) {
      const cx = parseInt(chunkKey.slice(0, comma), 10);
      const cz = parseInt(chunkKey.slice(comma + 1), 10);
      if (Number.isFinite(cx) && Number.isFinite(cz)) return { cx, cz };
    }
  } else if (Array.isArray(chunkKey) && chunkKey.length >= 2) {
    const cx = Math.floor(Number(chunkKey[0]));
    const cz = Math.floor(Number(chunkKey[1]));
    if (Number.isFinite(cx) && Number.isFinite(cz)) return { cx, cz };
  } else if (chunkKey && typeof chunkKey === 'object') {
    const cx = Math.floor(Number(chunkKey.cx));
    const cz = Math.floor(Number(chunkKey.cz));
    if (Number.isFinite(cx) && Number.isFinite(cz)) return { cx, cz };
  }
  // Fallback matching world.js chunk size.
  return { cx: Math.floor(x / 64), cz: Math.floor(z / 64) };
}

export default {
  id: 'ramps',
  create(scene) {
    let shared = null;

    function ensureShared() {
      if (shared) return shared;
      const poleGeo = new THREE.CylinderGeometry(0.16, 0.22, 1, 8);
      poleGeo.translate(0, 0.5, 0); // origin at base so scale.y stretches upward
      shared = {
        ringGeo: new THREE.TorusGeometry(0.42, 0.13, 8, 18),
        ringMat: new THREE.MeshStandardMaterial({
          color: 0xffc933,
          emissive: 0x8a5a00,
          emissiveIntensity: 0.55,
          metalness: 0.65,
          roughness: 0.3,
        }),
        rampMat: new THREE.MeshLambertMaterial({
          vertexColors: true,
          flatShading: true,
          side: THREE.DoubleSide,
        }),
        slideMat: new THREE.MeshLambertMaterial({
          vertexColors: true,
          flatShading: true,
          side: THREE.DoubleSide,
        }),
        whiteMat: new THREE.MeshLambertMaterial({
          color: 0xf8fafc,
        }),
        poleGeo,
        lipGeo: new THREE.BoxGeometry(1, 1, 1),
      };
      return shared;
    }

    ensureShared();

    function disposeShared() {
      if (!shared) return;
      shared.ringGeo.dispose();
      shared.ringMat.dispose();
      shared.rampMat.dispose();
      shared.slideMat.dispose();
      shared.whiteMat.dispose();
      shared.poleGeo.dispose();
      shared.lipGeo.dispose();
      shared = null;
    }

    function spawn(x, z, yaw, chunkKey) {
      const assets = ensureShared();
      const { cx, cz } = parseChunkKey(chunkKey, x, z);
      const isSlide = chunkRandom(cx, cz, 3131)() >= 0.5;
      const kind = isSlide ? 'slide' : 'ramp';
      const halfWidth = isSlide ? SLIDE_HALF_WIDTH : RAMP_HALF_WIDTH;
      const gy0 = heightAt(x, z);
      const samples = isSlide
        ? buildSlideSamples(x, z, yaw, gy0)
        : buildRampSamples(x, z, yaw, gy0);
      const radius = isSlide ? SLIDE_RADIUS : RAMP_RADIUS;

      const group = new THREE.Group();
      group.name = 'ramps';
      const ownGeometries = [];
      const rings = [];
      // Side colliders (see buildEdgeColliders): edge walls for both kinds,
      // the ramp's back wall, and one per slide support pole.
      const colliders = buildEdgeColliders(samples, halfWidth);

      function addMesh(mesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        return mesh;
      }

      if (!isSlide) {
        const ribbonGeo = buildRampGeometry(samples, gy0);
        ownGeometries.push(ribbonGeo);
        addMesh(new THREE.Mesh(ribbonGeo, assets.rampMat));

        // End lip box across the top of the ramp.
        const last = samples[samples.length - 1];
        const lip = new THREE.Mesh(assets.lipGeo, assets.whiteMat);
        lip.scale.set(RAMP_HALF_WIDTH * 2, 0.3, 0.85);
        lip.position.set(
          last.x + last.tx * 0.1,
          last.y + 0.03,
          last.z + last.tz * 0.1,
        );
        lip.rotation.y = Math.atan2(last.tx, last.tz);
        addMesh(lip);

        // No back-wall colliders across the lip: that row sat exactly on the
        // exit path and the resolver shoved Sonic back into the ramp.
        // Entering from behind (landing on the surface, riding down) is
        // allowed; edge walls still block side entry below deck level.
      } else {
        const ribbonGeo = buildSlideGeometry(samples);
        ownGeometries.push(ribbonGeo);
        addMesh(new THREE.Mesh(ribbonGeo, assets.slideMat));

        // White side rails: tubes along each offset edge curve.
        for (const side of [-1, 1]) {
          const points = samples.map((s) => new THREE.Vector3(
            s.x + side * s.rx * (SLIDE_HALF_WIDTH + 0.04),
            s.y + 0.16,
            s.z + side * s.rz * (SLIDE_HALF_WIDTH + 0.04),
          ));
          const curve = new THREE.CatmullRomCurve3(points);
          const tubeGeo = new THREE.TubeGeometry(curve, 144, 0.12, 8, false);
          ownGeometries.push(tubeGeo);
          addMesh(new THREE.Mesh(tubeGeo, assets.whiteMat));
        }

        // Support poles from terrain up to the ribbon underside.
        for (let i = 2; i < samples.length; i += 3) {
          const s = samples[i];
          const baseY = heightAt(s.x, s.z) - 0.4;
          const topY = s.y - 0.05;
          const height = topY - baseY;
          if (height < 0.8) continue;
          const pole = new THREE.Mesh(assets.poleGeo, assets.whiteMat);
          pole.scale.set(1, height, 1);
          pole.position.set(s.x, baseY, s.z);
          addMesh(pole);
          // Top well below deck level: a surface rider lags the rising
          // surface by up to ~slope*speed*dt between the gimmick snap
          // and the collider pass, and a deck-height top let that lag
          // smack into the pole collider head-on (push-back + velocity
          // cancel = stall on the slide). Ground-level players under
          // the slide are still blocked (terrain is far below this).
          colliders.push({ x: s.x, z: s.z, r: 0.4, top: s.y - 1.2 });
        }
      }

      // Rings every ~3 units along the path, 1.1 above the surface.
      let sinceRing = 0;
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1];
        const b = samples[i];
        sinceRing += Math.hypot(b.x - a.x, b.z - a.z);
        if (sinceRing < 3) continue;
        sinceRing = 0;
        const ringYaw = Math.atan2(b.tx, b.tz);
        const mesh = new THREE.Mesh(assets.ringGeo, assets.ringMat);
        mesh.position.set(b.x, b.y + 1.1, b.z);
        mesh.rotation.y = ringYaw;
        mesh.userData.baseYaw = ringYaw;
        group.add(mesh);
        rings.push({ x: b.x, y: b.y + 1.1, z: b.z, taken: false, mesh });
      }

      if (scene && typeof scene.add === 'function') scene.add(group);

      const mid = samples[Math.floor(samples.length / 2)];
      let disposed = false;
      let onSurface = false;
      // Magnet pull-in progress: 0 while off the surface / just captured,
      // advancing to 1 over MAGNET_BLEND_TIME once capture engages.
      let magnetT = 0;
      let ringSpin = 0;
      // Anti-stuck state (see constants above).
      let surfaceT = 0; // continuous seconds spent onSurface
      let headingBadT = 0; // sustained seconds with heading dot < HEADING_LOSS_DOT
      let exitSuppressT = 0; // >0: no (re-)capture (jump-out / failsafe release)

      function pushEvent(S, event) {
        if (!Array.isArray(S.events)) S.events = [];
        S.events.push(event);
      }

      // Nearest segment to (px, pz): clamped projection plus raw parameter.
      function nearestSegment(px, pz) {
        let best = null;
        for (let i = 0; i < samples.length - 1; i++) {
          const a = samples[i];
          const b = samples[i + 1];
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const len2 = dx * dx + dz * dz;
          if (len2 <= 0) continue;
          const tRaw = ((px - a.x) * dx + (pz - a.z) * dz) / len2;
          const t = clamp(tRaw, 0, 1);
          const cxp = a.x + dx * t;
          const czp = a.z + dz * t;
          const ddx = px - cxp;
          const ddz = pz - czp;
          const d2 = ddx * ddx + ddz * ddz;
          if (!best || d2 < best.d2) {
            best = { index: i, a, b, tRaw, t, cx: cxp, cz: czp, d2, dx, dz, len2 };
          }
        }
        return best;
      }

      function update(dt, S) {
        if (disposed || !S || !S.pos || !S.vel || samples.length < 2) return false;
        const step = Number.isFinite(dt) && dt > 0 ? dt : 0;

        ringSpin += step * 3;
        for (const ring of rings) {
          if (ring.mesh) ring.mesh.rotation.y = ring.mesh.userData.baseYaw + ringSpin;
        }

        const pos = S.pos;
        const vel = S.vel;
        // Surface-following at entry: this call is the pre-physics
        // (busy) call, so the owned path below integrates XZ itself and
        // returns handled=true. A capture that engages during this call
        // arrives post-physics (main already integrated XZ this substep)
        // and must not integrate again — it returns false as before and
        // the owned path takes over from the next substep.
        const wasOnSurface = onSurface;
        // Cheap gate before the segment search: far from the centre
        // the player cannot be on (or launching off) this structure.
        const gate = radius + 8;
        const dcx = pos.x - mid.x;
        const dcz = pos.z - mid.z;
        if (dcx * dcx + dcz * dcz > gate * gate) {
          onSurface = false;
          magnetT = 0;
          surfaceT = 0;
          headingBadT = 0;
          exitSuppressT = 0;
          return false;
        }
        const near = nearestSegment(pos.x, pos.z);
        if (!near) return false;
        if (exitSuppressT > 0) exitSuppressT = Math.max(0, exitSuppressT - step);

        const segLen = Math.sqrt(near.len2);
        const dirx = near.dx / segLen; // planar unit tangent of the segment
        const dirz = near.dz / segLen;
        const rightx = dirz; // right = (tz, -tx) for planar tangent (tx, tz)
        const rightz = -dirx;
        const lateral = (pos.x - near.a.x) * rightx + (pos.z - near.a.z) * rightz;
        const forwardSpeed = vel.x * dirx + vel.z * dirz;

        const sampleY = near.a.y + (near.b.y - near.a.y) * near.t;

        // ---- Magnetic capture geometry ----
        // Project onto the initial tangent line (sample0 tangent, planar).
        const pathLength = isSlide ? SLIDE_LENGTH : RAMP_LENGTH;
        const quarterLength = pathLength * 0.25;
        const s0 = samples[0];
        const t0Len = Math.hypot(s0.tx, s0.tz) || 1;
        const t0x = s0.tx / t0Len;
        const t0z = s0.tz / t0Len;
        const r0x = t0z;
        const r0z = -t0x;
        const rel0x = pos.x - s0.x;
        const rel0z = pos.z - s0.z;
        const along0 = rel0x * t0x + rel0z * t0z;
        const lateral0 = rel0x * r0x + rel0z * r0z;
        const beforeStart = along0 < 0;
        // Nominal along-path coordinate of the (clamped) projection.
        const uNear = near.a.u + (near.b.u - near.a.u) * near.t;

        // Past the last sample: launch (ramp) or hand back to terrain
        // (slide). Preserved exactly, including the lateral-edge check
        // (incl. past-the-end corner) ahead of the launch: a player who
        // rode off the side at the lip does not launch.
        if (near.index === samples.length - 2 && near.tRaw > 1) {
          if (!onSurface) return false;
          onSurface = false;
          magnetT = 0;
          surfaceT = 0;
          headingBadT = 0;
          if (Math.abs(lateral) >= halfWidth - 0.3) return false;
          const last = samples[samples.length - 1];
          if (!isSlide) {
            if (forwardSpeed > 6) {
              pos.y = last.y;
              S.vy = clamp(forwardSpeed * 0.95, 12, 28);
              S.grounded = false;
              pushEvent(S, { type: 'sound', name: 'homing' });
              pushEvent(S, {
                type: 'burst', x: pos.x, y: pos.y, z: pos.z, color: 0xffd23f, n: 16,
              });
              return true;
            }
            return false;
          }
          // Hand back at the exact deck-end height (gy0+SLIDE_END_LIFT)
          // with a small non-negative vy: main physics' terrain land/stick
          // then catches the player cleanly (deck end is <1u above gy0,
          // and any larger terrain gap is a short fall). Leaving pos.y
          // untouched let the same-substep terrain-stick keep the rider
          // snapped below deck level at the exit.
          pos.y = last.y;
          S.vy = SLIDE_EXIT_VY;
          S.grounded = true;
          pushEvent(S, {
            type: 'burst', x: pos.x, y: pos.y, z: pos.z, color: 0x35e0ff, n: 12,
          });
          return false;
        }

        // Jump out: disengage BEFORE any surface follow and return
        // false so main physics jumps this substep.
        // Ramp: grounded is forced true so main's doJump applies
        // JUMP_V this substep (preserved under the owned follow: the
        // jump is checked before any in-module integration, so this
        // substep is integrated exactly once, by main).
        // Slide (owned follow, handled=true): main physics has been
        // skipped while following, so apply the jump here instead —
        // vy=JUMP_V with grounded=false and planar velocity preserved —
        // and return false so main physics integrates the jump cleanly
        // from this substep on (grounded=false also keeps its doJump
        // branch from firing a second time).
        // The suppression timer stops a later call in these substeps
        // from re-capturing and snapping pos.y back down — a jump apex
        // (~2.7u) stays inside the capture vertical windows, so
        // disengaging alone is not enough.
        if (S.jumpPressed) {
          exitSuppressT = EXIT_SUPPRESS_TIME;
          surfaceT = 0;
          headingBadT = 0;
          if (onSurface) {
            onSurface = false;
            magnetT = 0;
            if (isSlide) {
              S.vy = SLIDE_JUMP_VY;
              S.grounded = false;
            } else {
              S.grounded = true;
            }
          }
          return false;
        }
        if (exitSuppressT > 0) return false;

        // Timeout failsafe: never stay surface-locked forever (e.g.
        // stopped dead mid-slope). Release with velocity preserved.
        if (onSurface) {
          surfaceT += step;
          if (surfaceT > SURFACE_MAX_TIME) {
            onSurface = false;
            magnetT = 0;
            surfaceT = 0;
            headingBadT = 0;
            exitSuppressT = RELEASE_SUPPRESS_TIME;
            return false;
          }
        }

        // Capture zone for this frame: entrance zone before / early on
        // the path, mid-path zone everywhere else on the path (past the
        // end handled above). Outside both: no capture and no
        // continuation (replaces the old before-first-sample and
        // lateral-edge rejects, whose thresholds now only govern the
        // fully-engaged band and the launch corner).
        const inEntrance = along0 >= -MAGNET_BEFORE && (beforeStart || uNear <= quarterLength);
        const inMidPath = !beforeStart && !inEntrance && uNear >= 0 && uNear <= pathLength;
        const inCaptureZone = inEntrance || inMidPath;

        let effLateral = lateral;
        let effRightX = rightx;
        let effRightZ = rightz;
        let latTol = 0;
        let vertLo = Infinity;
        let vertHi = -Infinity;
        // Heading reference: initial tangent in the entrance zone,
        // local segment tangent mid-path.
        let refTx = dirx;
        let refTz = dirz;
        if (inEntrance) {
          // Full extra width before sample0 (uNear clamps to 0 there),
          // tapering to halfWidth by 25% along the path.
          const taper = clamp(uNear / quarterLength, 0, 1);
          latTol = halfWidth + MAGNET_ENTRANCE_EXTRA * (1 - taper);
          vertLo = sampleY - MAGNET_ENTRANCE_BELOW;
          vertHi = sampleY + MAGNET_ENTRANCE_ABOVE;
          refTx = t0x;
          refTz = t0z;
          if (beforeStart) {
            // Distance to the extended initial-tangent line, not the
            // clamped sample0 point.
            effLateral = lateral0;
            effRightX = r0x;
            effRightZ = r0z;
          }
        } else if (inMidPath) {
          latTol = halfWidth + MAGNET_MID_EXTRA;
          vertLo = sampleY - MAGNET_MID_BELOW;
          vertHi = sampleY + MAGNET_MID_ABOVE;
        }

        // Direction to slerp the planar velocity towards while
        // magnetising: initial tangent before sample0, local tangent
        // once on the path (so the slide's S-curve is followed, not
        // its entry chord).
        const magTx = beforeStart ? t0x : dirx;
        const magTz = beforeStart ? t0z : dirz;

        const withinLat = inCaptureZone && Math.abs(effLateral) <= latTol;
        const withinVert = inCaptureZone && pos.y >= vertLo && pos.y <= vertHi;

        // Capture heading condition: roughly along the path (velocity
        // dot > 0.35, or near-stationary (< 1) while grounded with
        // facing dot > 0.5). The facing clause is deliberately narrow:
        // a slow sideways drift with forward facing must NOT be
        // captured up the side of the structure (side-entry trap);
        // a slow forward walk-on passes the velocity clause anyway.
        // The generous entrance vertical window ([entryY-2.5, entryY+3.2])
        // lets a falling player be grabbed onto the entrance.
        const planarSpeed = Math.hypot(vel.x, vel.z);
        let headingOk = false;
        if (planarSpeed > 1e-4) {
          headingOk = (vel.x / planarSpeed) * refTx + (vel.z / planarSpeed) * refTz > 0.35;
        }
        if (!headingOk && planarSpeed < 1 && S.grounded && Number.isFinite(S.facing)) {
          headingOk = Math.sin(S.facing) * refTx + Math.cos(S.facing) * refTz > 0.5;
        }

        // Heading-loss tracking (anti-stuck): dot of velocity (or
        // facing when near-stationary) against the path reference.
        let headingDot = 1;
        if (planarSpeed > 1) {
          headingDot = (vel.x / planarSpeed) * refTx + (vel.z / planarSpeed) * refTz;
        } else if (Number.isFinite(S.facing)) {
          headingDot = Math.sin(S.facing) * refTx + Math.cos(S.facing) * refTz;
        }
        if (onSurface && headingDot < HEADING_LOSS_DOT) headingBadT += step;
        else headingBadT = 0;
        // Moving away sideways off the structure (turned away) also
        // counts as heading loss, even at full magnet engagement.
        const latVel = vel.x * effRightX + vel.z * effRightZ;
        const refVel = vel.x * refTx + vel.z * refTz;
        const lateralAway = planarSpeed > 3 && Math.abs(latVel) > 3 && Math.abs(latVel) > Math.abs(refVel);

        // A rising airborne player (e.g. just jumped from the ground
        // in front of the entrance; main physics runs before this
        // post-physics call) must not be grabbed out of their jump.
        // Falling/grounded approaches still capture as before.
        const risingAirborne = (Number(S.vy) || 0) > 1 && !S.grounded;

        if (!onSurface) {
          if (!(withinLat && withinVert && headingOk) || risingAirborne) {
            magnetT = 0;
            return false;
          }
          // Engage: surface mode on, pull-in blend starts from 0.
          onSurface = true;
          magnetT = 0;
          surfaceT = 0;
          headingBadT = 0;
        } else if (
          headingBadT >= HEADING_LOSS_TIME &&
          (magnetT < 1 || beforeStart || lateralAway)
        ) {
          // Heading-loss release: turned away / reversing during the
          // capture blend, walking back off the entrance, or moving
          // away sideways — cancel the magnet cleanly (velocity kept)
          // instead of perpetually pulling the player back in. On the
          // engaged deck proper (magnetT >= 1, past the start) turning
          // around just runs back down the surface and exits at the
          // entrance, where beforeStart ends the ride.
          onSurface = false;
          magnetT = 0;
          surfaceT = 0;
          headingBadT = 0;
          exitSuppressT = RELEASE_SUPPRESS_TIME;
          return false;
        } else if (!(withinLat && withinVert)) {
          // Left the capture zone sideways / vertically / along-path:
          // hand back to normal physics (magnet releases).
          onSurface = false;
          magnetT = 0;
          return false;
        } else if (
          magnetT >= 1 &&
          (Math.abs(effLateral) >= halfWidth - 0.3 || pos.y < sampleY - 2.5 || pos.y > sampleY + 1.6)
        ) {
          // Fully engaged but drifted outside the original surface band
          // (sideways off the ribbon, or feet outside the old vertical
          // window) while still inside the wider capture zone: this is
          // a fresh (re-)capture, so the heading condition applies
          // again; if it passes, restart the pull-in blend instead of
          // dropping (mid-path re-capture without flickering surface
          // mode off/on).
          if (!headingOk) {
            onSurface = false;
            magnetT = 0;
            return false;
          }
          magnetT = 0;
        }

        // ---- Surface follow ----
        onSurface = true;
        // Owned follow (see PLAYER_RADIUS block): integrate XZ
        // in-module below and return handled=true. The capture frame
        // (not onSurface at entry) keeps the legacy false-return
        // follow for both kinds: main already moved XZ that substep
        // (post-physics call), so integrating here would double-step.
        const ownedFollow = wasOnSurface;
        if (magnetT < 1) {
          // Magnet pull-in blend (~MAGNET_BLEND_TIME seconds): lateral
          // position eases strongly to the centreline and the planar
          // velocity direction slerps to the (local) tangent keeping
          // speed (min MAGNET_MIN_SPEED); pos.y lands exactly on the
          // surface (see below). Lateral-only correction: before
          // sample0 the clamped projection is sample0 itself, so pulling
          // towards it would drag the player backwards; dropping the
          // along-path component lets normal integration carry them in.
          magnetT = clamp(magnetT + step / MAGNET_BLEND_TIME, 0, 1);
          // Heading lost (turned away / reversing): stop pulling
          // laterally and stop forcing velocity/speed toward the
          // tangent right away; the sustained-heading release above
          // (or leaving the capture zone) ends the capture cleanly.
          const kLat = headingDot >= HEADING_LOSS_DOT
            ? 1 - Math.exp(-MAGNET_LATERAL_RATE * step)
            : 0;
          pos.x -= effRightX * effLateral * kLat;
          pos.z -= effRightZ * effLateral * kLat;
          if (step > 0) {
            const speedNow = Math.hypot(vel.x, vel.z);
            let dirNowX;
            let dirNowZ;
            if (speedNow > 1e-4) {
              dirNowX = vel.x / speedNow;
              dirNowZ = vel.z / speedNow;
              if (speedNow < 3 && Number.isFinite(S.facing)) {
                // Slow drift captured via the facing clause: slerp from
                // the facing direction if it is closer to the tangent
                // than the (possibly backwards) drift velocity is.
                const faceX = Math.sin(S.facing);
                const faceZ = Math.cos(S.facing);
                if (faceX * magTx + faceZ * magTz > dirNowX * magTx + dirNowZ * magTz) {
                  dirNowX = faceX;
                  dirNowZ = faceZ;
                }
              }
            } else if (Number.isFinite(S.facing)) {
              dirNowX = Math.sin(S.facing);
              dirNowZ = Math.cos(S.facing);
            } else {
              dirNowX = magTx;
              dirNowZ = magTz;
            }
            let blendX = dirNowX + (magTx - dirNowX) * kLat;
            let blendZ = dirNowZ + (magTz - dirNowZ) * kLat;
            const blendLen = Math.hypot(blendX, blendZ);
            if (blendLen > 1e-4) {
              blendX /= blendLen;
              blendZ /= blendLen;
            } else {
              blendX = magTx;
              blendZ = magTz;
            }
            const targetSpeed = headingDot >= HEADING_LOSS_DOT
              ? Math.max(speedNow, MAGNET_MIN_SPEED)
              : speedNow;
            vel.x = blendX * targetSpeed;
            vel.z = blendZ * targetSpeed;
          }
          // Both kinds land exactly on the surface: owned frames
          // from the post-move projection below, the capture frame
          // from this entry sampleY (the blend still eases lateral
          // position and velocity direction above). The ramp's old
          // exponential Y ease is gone: it only ever applied on the
          // capture frame now, and leaving pos.y short of the deck
          // for a frame (then snapping exact on the first owned
          // frame) bought nothing.
          if (!ownedFollow) {
            pos.y = sampleY;
          }
        } else if (!ownedFollow) {
          pos.y = sampleY;
        }
        S.grounded = true;
        S.vy = 0;

        if (isSlide && magnetT >= 1 && !beforeStart && headingDot >= HEADING_LOSS_DOT) {
          // Gentle guide toward the centerline (projection delta is lateral).
          // Skipped while magnetising (the strong lateral pull above
          // supersedes it, same target, and cannot fight the clamped
          // before-sample0 projection) and before sample0.
          const k = clamp(step * 1.5, 0, 1);
          pos.x += (near.cx - pos.x) * k;
          pos.z += (near.cz - pos.z) * k;
        }

        const dy = near.b.y - near.a.y;
        const len3 = Math.sqrt(near.len2 + dy * dy);
        const tangentY = dy / len3;

        if (tangentY > 0.03 && Math.hypot(vel.x, vel.z) < ROLLBACK_MAX_SPEED) {
          // Stopped/slow on an uphill slope: creep/roll back down
          // instead of sitting frozen on the slope (surface follow
          // pins pos.y but XZ travel comes from vel; main friction
          // alone holds ~0 forever). Moving players are unaffected
          // (gate above), so launches are unchanged. A player
          // actively driving uphill at 180u/s^2 easily overpowers
          // this gentle term.
          const back = tangentY * ROLLBACK_ACCEL * step;
          vel.x -= dirx * back;
          vel.z -= dirz * back;
        } else if (isSlide && tangentY < 0) {
          // Downhill assist along the 3D tangent's planar components.
          const accel = -tangentY * 22 * step;
          vel.x += (near.dx / len3) * accel;
          vel.z += (near.dz / len3) * accel;
          const speed = Math.hypot(vel.x, vel.z);
          if (speed > 30) {
            const scale = 30 / speed;
            vel.x *= scale;
            vel.z *= scale;
          }
        } else if (!isSlide && tangentY > 0) {
          // Uphill drag on planar velocity (light: the 32m climb must still
          // launch at plain run speed; boost flies much farther).
          const drag = Math.max(0, 1 - 0.12 * step);
          vel.x *= drag;
          vel.z *= drag;
        }

        if (!ownedFollow) {
          // Capture frame (both kinds): main already integrated XZ
          // this substep on the post-physics call, so this call must
          // not integrate again — return false. The scripted getter
          // (onSurface) still keeps this instance ticking every
          // substep, and the owned path takes over from the next one.
          // Lateral containment applies from the first following
          // frame — clamp to the same limit as the owned path
          // (recomputed after the blend pull above) and drop any
          // outward velocity component.
          const latLimit = isSlide ? SLIDE_LATERAL_LIMIT : RAMP_LATERAL_LIMIT;
          const latNow = (pos.x - near.a.x) * rightx + (pos.z - near.a.z) * rightz;
          if (Math.abs(latNow) > latLimit) {
            const excess = latNow - Math.sign(latNow) * latLimit;
            pos.x -= rightx * excess;
            pos.z -= rightz * excess;
            const latVelNow = vel.x * rightx + vel.z * rightz;
            if (Math.sign(latVelNow) === Math.sign(latNow)) {
              vel.x -= rightx * latVelNow;
              vel.z -= rightz * latVelNow;
            }
          }
          return false;
        }

        // ---- Owned surface integration (handled=true) ----
        // Main physics is skipped this substep (no gravity, no terrain
        // snap/stick fighting the deck), so move XZ with the velocity
        // the pulls/accels/drag above produced, then re-project: clamp
        // the lateral offset to the ribbon (no falling off the sides
        // while following, at any entry width) and set pos.y to the
        // exact visible surface at the new XZ. Both ribbons are flat
        // across their width at sampleY (the geometry builders emit
        // both edge vertices at s.y), so the centreline interpolation
        // at the clamped projection IS the surface height at any
        // lateral position.
        // Slide-only forward-speed floor (the magnet minimum): with
        // main physics skipped there is no throttle to recover speed
        // shaved off by the edge colliders (which still resolve after
        // this update), and a rider pressed to the boundary by
        // steering/curve drift would otherwise be braked station by
        // station until the heading-loss failsafe drops him mid-slide.
        // The ramp deliberately gets no floor here (its magnet blend
        // already enforces the minimum while capturing); preserving
        // its pre-ownership speed profile keeps launch speeds
        // unchanged, and its edge colliders only cancel the lateral
        // component, never the forward drive.
        if (isSlide && headingDot >= HEADING_LOSS_DOT) {
          const fwdNow = vel.x * dirx + vel.z * dirz;
          if (fwdNow < MAGNET_MIN_SPEED) {
            vel.x += dirx * (MAGNET_MIN_SPEED - fwdNow);
            vel.z += dirz * (MAGNET_MIN_SPEED - fwdNow);
          }
        }
        pos.x += vel.x * step;
        pos.z += vel.z * step;
        const near2 = nearestSegment(pos.x, pos.z);
        if (near2) {
          const segLen2 = Math.sqrt(near2.len2) || 1;
          const rightx2 = near2.dz / segLen2; // right = (tz, -tx)
          const rightz2 = -near2.dx / segLen2;
          const lat2 = (pos.x - near2.a.x) * rightx2 + (pos.z - near2.a.z) * rightz2;
          const latLimit2 = isSlide ? SLIDE_LATERAL_LIMIT : RAMP_LATERAL_LIMIT;
          if (Math.abs(lat2) > latLimit2) {
            const excess = lat2 - Math.sign(lat2) * latLimit2;
            pos.x -= rightx2 * excess;
            pos.z -= rightz2 * excess;
            const latVel2 = vel.x * rightx2 + vel.z * rightz2;
            if (Math.sign(latVel2) === Math.sign(lat2)) {
              // Remove only the outward component; inward motion is kept.
              vel.x -= rightx2 * latVel2;
              vel.z -= rightz2 * latVel2;
            }
          }
          pos.y = near2.a.y + (near2.b.y - near2.a.y) * near2.t;
        }
        S.grounded = true;
        S.vy = 0;
        return true;
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        if (group.parent && typeof group.parent.remove === 'function') {
          group.parent.remove(group);
        } else if (scene && typeof scene.remove === 'function') {
          scene.remove(group);
        }
        for (const geometry of ownGeometries) geometry.dispose();
        ownGeometries.length = 0;
      }

      return {
        id: 'ramps',
        displayName: isSlide ? 'WATER SLIDE' : 'MEGA RAMP',
        labelY: Math.max(...samples.map((s) => s.y)) + 3,
        group,
        // Manager tick gate exemption while surface-following.
        get scripted() { return onSurface; },
        // Magnet pull-in progress 0..1 (0 off surface / just captured).
        get magnetT() { return magnetT; },
        center: { x: mid.x, z: mid.z },
        radius,
        rings,
        colliders,
        samples,
        kind,
        halfWidth,
        update,
        dispose,
      };
    }

    return { spawn, disposeShared };
  },
};
