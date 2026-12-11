// High-speed launch ramp: a long, steep accelerator that magnetically
// captures an approaching player, boosts them along its surface to high
// speed, and launches them off the lip on a long flight.
//
// Surface-follow ownership follows the water slide in ramps.js: while
// riding (onSurface at update entry) update() applies boost/guidance/
// blend itself, integrates XZ, re-projects pos.y to the exact surface
// at the new XZ and returns handled = true, so main physics (gravity +
// terrain snap/stick) never runs that substep. Returning false let main
// physics fight the snap — sinking the rider by slope*speed*dt on the
// steep upper ramp, and over 1u into the deck wherever the deck is
// within terrain-stick range of the ground below. The capture frame
// (engaged during this call from the post-physics trigger pass, main
// already moved XZ that substep) still returns false, as does the
// jump-out release frame; the lip launch returns handled = true,
// unchanged. The `scripted` getter (onSurface) keeps this instance
// ticking every frame.
import * as THREE from 'three';
import { heightAt } from '../heightfield.js';

const LENGTH = 64;
const SAMPLE_STEP = 2; // 33 samples, u = 0..64
const HEIGHT = 13; // rises from groundY at entry to groundY+13 at the lip
const HALF_WIDTH = 6.5; // width 13
const SURFACE_PLAYER_RADIUS = 0.55; // mirrors game.js PLAYER_R
const SURFACE_LATERAL_LIMIT = HALF_WIDTH - SURFACE_PLAYER_RADIUS; // 5.95
const RADIUS = 40; // covers the length from the path-midpoint centre
const EDGE_COLLIDER_SPACING = 2.5;
const BACK_WALL_SPACING = 1.8;

// Boost + launch.
const BOOST_ACCEL = 26; // u/s^2 along the surface tangent
const SPEED_CAP = 42;
const LAUNCH_FACTOR = 0.62;
const LAUNCH_MIN_SPEED = 8; // forward speed needed to launch at the lip
const NOMINAL_SPEED = 28; // preview speed for the flight ring arc
const GRAVITY = 34; // matches game.js gravity, for the preview arc

// Magnetic entry: capture zone reaching CAPTURE_BACK units before the
// ramp start (and slightly onto the ramp, so late fast entries still
// grab), lateral tolerance halfWidth+2.5, capture pull rate ~10/s.
const CAPTURE_BACK = 7;
const CAPTURE_ONTO = 6;
const CAPTURE_LAT = HALF_WIDTH + 2.5;
const CAPTURE_PULL_RATE = 10;
const MIN_ENGAGE_SPEED = 12;
const RIDE_PULL_RATE = 5;
const RIDE_BLEND_RATE = 4;
const SKIRT_TOP_INSET = 0.12; // tower legs stop just under the deck skirt

// Anti-stuck failsafes (mirrors ramps.js):
// - jump-out: jump while onSurface releases immediately (grounded
//   forced true so main physics jumps this substep on the elevated
//   deck) and suppresses re-capture briefly — otherwise the
//   post-physics call re-engages (normal engagement only needs
//   pos.y within +1.6 of the deck, and a jump rises < that in the
//   first substeps) and snaps the player back down.
// - heading loss: sustained heading dot < 0.2 for 0.4s releases in
//   the capture zone; the lateral pull / direction blend / boost
//   stop fighting the player as soon as heading is lost.
// - boost gate: boost only applies to a player actually moving
//   forward; a stopped or reversing player is not launched over
//   the lip against their input (they roll back down instead).
// - timeout: max continuous surface time, then release.
const SURFACE_MAX_TIME = 8;
const HEADING_LOSS_DOT = 0.2;
const HEADING_LOSS_TIME = 0.4;
const EXIT_SUPPRESS_TIME = 0.5;
const RELEASE_SUPPRESS_TIME = 0.6;
const BOOST_MIN_FORWARD = 3; // forward speed needed for boost to apply
const ROLLBACK_ACCEL = 20; // * tangentY below ROLLBACK_MAX_SPEED
const ROLLBACK_MAX_SPEED = 2.5;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

// Samples: y = gy0 + 13*(u/64)^2 (quadratic acceleration curve), straight
// along forward. dy/du = 2*13*u/64^2; ty is the normalized tangent's Y.
function buildSamples(x, z, yaw, gy0) {
  const fx = Math.sin(yaw);
  const fz = Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  const samples = [];
  const count = Math.round(LENGTH / SAMPLE_STEP);
  for (let i = 0; i <= count; i++) {
    const u = i * SAMPLE_STEP;
    const t = u / LENGTH;
    const dydu = (2 * HEIGHT * t) / LENGTH;
    samples.push({
      x: x + fx * u,
      y: gy0 + HEIGHT * t * t,
      z: z + fz * u,
      tx: fx,
      tz: fz,
      ty: dydu / Math.sqrt(1 + dydu * dydu),
      rx,
      rz,
      u,
      slope: dydu,
    });
  }
  return samples;
}

// Edge-wall colliders: circles along BOTH edges every ~2.5 units,
// centred just outside the surface edge (like ramps.js). Top is
// sampleY+1.1, so running on the surface near an edge is pushed inward
// and approaching the elevated ramp from outside is blocked.
function buildEdgeColliders(samples) {
  const colliders = [];
  const offset = HALF_WIDTH + 0.15;

  function emit(x, y, z, rx, rz) {
    const len = Math.hypot(rx, rz) || 1;
    const nx = rx / len;
    const nz = rz / len;
    colliders.push({ x: x + nx * offset, z: z + nz * offset, r: 1.0, top: y + 1.1 });
    colliders.push({ x: x - nx * offset, z: z - nz * offset, r: 1.0, top: y + 1.1 });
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
  if (travelled - lastEmitDist > 0.5) {
    const last = samples[samples.length - 1];
    emit(last.x, last.y, last.z, last.rx, last.rz);
  }
  return colliders;
}

// Append quad-strip indices for rows of [a, b] vertex pairs running forward.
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

// Ribbon top (alternating slate bands) plus a shallow side skirt and end
// caps so the floating high end reads as a thick deck on its towers.
function buildRibbonGeometry(samples) {
  const positions = [];
  const colors = [];
  const indices = [];
  const bandA = new THREE.Color(0x5b6b82);
  const bandB = new THREE.Color(0x3e4c63);
  const skirtColor = new THREE.Color(0x27334a);
  const SKIRT_DROP = 1.15;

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
    const lx = s.x - s.rx * HALF_WIDTH;
    const lz = s.z - s.rz * HALF_WIDTH;
    const rxEdge = s.x + s.rx * HALF_WIDTH;
    const rzEdge = s.z + s.rz * HALF_WIDTH;
    const band = i % 2 === 0 ? bandA : bandB;

    topRows.push([vert(lx, s.y, lz, band), vert(rxEdge, s.y, rzEdge, band)]);

    const leftTop = vert(lx, s.y, lz, skirtColor);
    const leftBottom = vert(lx, s.y - SKIRT_DROP, lz, skirtColor);
    leftRows.push([leftTop, leftBottom]);

    const rightTop = vert(rxEdge, s.y, rzEdge, skirtColor);
    const rightBottom = vert(rxEdge, s.y - SKIRT_DROP, rzEdge, skirtColor);
    rightRows.push([rightTop, rightBottom]);
  }

  stripIndices(topRows, false, indices);
  stripIndices(leftRows, true, indices);
  stripIndices(rightRows, false, indices);

  function cap(s, forward) {
    const tl = vert(s.x - s.rx * HALF_WIDTH, s.y, s.z - s.rz * HALF_WIDTH, skirtColor);
    const tr = vert(s.x + s.rx * HALF_WIDTH, s.y, s.z + s.rz * HALF_WIDTH, skirtColor);
    const bl = vert(s.x - s.rx * HALF_WIDTH, s.y - SKIRT_DROP, s.z - s.rz * HALF_WIDTH, skirtColor);
    const br = vert(s.x + s.rx * HALF_WIDTH, s.y - SKIRT_DROP, s.z + s.rz * HALF_WIDTH, skirtColor);
    if (forward) indices.push(tl, bl, tr, tr, bl, br);
    else indices.push(tl, tr, bl, tr, br, bl);
  }
  cap(samples[samples.length - 1], true);
  cap(samples[0], false);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

export default {
  id: 'speedramps',
  create(scene) {
    let shared = null;

    function ensureShared() {
      if (shared) return shared;
      const poleGeo = new THREE.CylinderGeometry(0.16, 0.22, 1, 8);
      poleGeo.translate(0, 0.5, 0); // origin at base so scale.y stretches upward
      const geos = [
        new THREE.TorusGeometry(0.42, 0.13, 8, 18),
        poleGeo,
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.BoxGeometry(0.85, 0.09, 3.4),
      ];
      const mats = [
        new THREE.MeshStandardMaterial({
          color: 0xffc933, emissive: 0x8a5a00, emissiveIntensity: 0.55,
          metalness: 0.65, roughness: 0.3,
        }),
        new THREE.MeshLambertMaterial({
          vertexColors: true, flatShading: true, side: THREE.DoubleSide,
        }),
        new THREE.MeshStandardMaterial({
          color: 0xb8c0cc, metalness: 0.6, roughness: 0.45,
        }),
        new THREE.MeshLambertMaterial({ color: 0xf8fafc }),
        new THREE.MeshStandardMaterial({
          color: 0xff7a1a, emissive: 0xff5500, emissiveIntensity: 1.6,
          roughness: 0.4, metalness: 0.1,
        }),
        new THREE.MeshStandardMaterial({
          color: 0x11151f, emissive: 0xff5a00, emissiveIntensity: 0.35, roughness: 0.6,
        }),
      ];
      shared = {
        geos,
        mats,
        ringGeo: geos[0],
        poleGeo: geos[1],
        boxGeo: geos[2],
        chevronGeo: geos[3],
        ringMat: mats[0],
        ribbonMat: mats[1],
        steelMat: mats[2],
        whiteMat: mats[3],
        edgeMat: mats[4], // pulsing emissive edge strips / side rails
        chevronMat: mats[5],
      };
      return shared;
    }

    ensureShared();

    function disposeShared() {
      if (!shared) return;
      for (const g of shared.geos) g.dispose();
      for (const m of shared.mats) m.dispose();
      shared = null;
    }

    function spawn(xIn, zIn, yawIn, chunkKey) {
      void chunkKey;
      const assets = ensureShared();
      const startX = Number.isFinite(xIn) ? xIn : 0;
      const startZ = Number.isFinite(zIn) ? zIn : 0;
      const yaw = Number.isFinite(yawIn) ? yawIn : 0;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const rx = Math.cos(yaw);
      const rz = -Math.sin(yaw);
      const gy0 = heightAt(startX, startZ);
      const entryY = gy0;
      const samples = buildSamples(startX, startZ, yaw, gy0);
      const last = samples[samples.length - 1];

      const group = new THREE.Group();
      group.name = 'speedramps';
      const ownGeometries = [];
      const rings = [];
      const colliders = buildEdgeColliders(samples);

      function addMesh(mesh) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        return mesh;
      }

      // Deck.
      const ribbonGeo = buildRibbonGeometry(samples);
      ownGeometries.push(ribbonGeo);
      addMesh(new THREE.Mesh(ribbonGeo, assets.ribbonMat));

      // Side rails: emissive tubes along both edges, with posts.
      for (const side of [-1, 1]) {
        const points = samples.map((s) => new THREE.Vector3(
          s.x + side * s.rx * (HALF_WIDTH + 0.04),
          s.y + 0.55,
          s.z + side * s.rz * (HALF_WIDTH + 0.04),
        ));
        const curve = new THREE.CatmullRomCurve3(points);
        const tubeGeo = new THREE.TubeGeometry(curve, 128, 0.13, 8, false);
        ownGeometries.push(tubeGeo);
        addMesh(new THREE.Mesh(tubeGeo, assets.edgeMat));
      }
      for (let i = 0; i < samples.length; i += 4) {
        const s = samples[i];
        for (const side of [-1, 1]) {
          const post = new THREE.Mesh(assets.poleGeo, assets.steelMat);
          post.scale.set(1, 0.55, 1);
          post.position.set(
            s.x + side * s.rx * (HALF_WIDTH + 0.04),
            s.y,
            s.z + side * s.rz * (HALF_WIDTH + 0.04),
          );
          addMesh(post);
        }
      }

      // Support towers under the high end: paired legs + cross beam.
      for (let i = 8; i < samples.length; i += 4) {
        const s = samples[i];
        const isLip = i === samples.length - 1;
        if (!isLip && s.y - heightAt(s.x, s.z) < 2.2) continue;
        for (const side of [-1, 1]) {
          const px = s.x + side * s.rx * 4.0;
          const pz = s.z + side * s.rz * 4.0;
          const baseY = heightAt(px, pz) - 0.4;
          const topY = s.y - SKIRT_TOP_INSET;
          const height = topY - baseY;
          if (height < 0.8) continue;
          const leg = new THREE.Mesh(assets.poleGeo, assets.steelMat);
          leg.scale.set(1.7, height, 1.7);
          leg.position.set(px, baseY, pz);
          addMesh(leg);
          // Collider top below deck level (like the slide poles in
          // ramps.js): a surface rider lags the rising deck between
          // the gimmick snap and the collider pass; a deck-height
          // top could stall them against a leg. Players under the
          // ramp are still blocked (terrain far below this top).
          colliders.push({ x: px, z: pz, r: 0.5, top: topY - 0.9 });
        }
        const beam = new THREE.Mesh(assets.boxGeo, assets.steelMat);
        beam.scale.set(9.6, 0.5, 0.6);
        beam.position.set(s.x, s.y - 0.38, s.z);
        beam.rotation.y = yaw;
        addMesh(beam);
      }

      // Chevron boost decals: dark paired bars across the deck every 4
      // units, apex pointing forward, aligned to the sloped surface.
      for (let u = 4; u < LENGTH; u += 4) {
        const s = samples[Math.round(u / SAMPLE_STEP)];
        const surfNormal = new THREE.Vector3(-fx * s.slope, 1, -fz * s.slope).normalize();
        for (const side of [-1, 1]) {
          const apexU = u + 1.15;
          const endU = u - 0.95;
          const endV = side * 3.15;
          const midU = (apexU + endU) / 2;
          const midV = endV / 2;
          const dirU = endU - apexU;
          const dirV = endV;
          const armLen = Math.hypot(dirU, dirV);
          const dirx = (fx * dirU + rx * dirV) / armLen;
          const dirz = (fz * dirU + rz * dirV) / armLen;
          const dirFwd = dirx * fx + dirz * fz;
          const zAxis = new THREE.Vector3(dirx, s.slope * dirFwd, dirz).normalize();
          const xAxis = new THREE.Vector3().crossVectors(surfNormal, zAxis).normalize();
          const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
          const midT = midU / LENGTH;
          const bar = new THREE.Mesh(assets.chevronGeo, assets.chevronMat);
          bar.position.set(
            startX + fx * midU + rx * midV,
            gy0 + HEIGHT * midT * midT + 0.07,
            startZ + fz * midU + rz * midV,
          );
          bar.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis));
          bar.scale.set(1, 1, armLen / 3.4);
          addMesh(bar);
        }
      }

      // Lip bar across the top of the ramp.
      const lip = new THREE.Mesh(assets.boxGeo, assets.whiteMat);
      lip.scale.set(HALF_WIDTH * 2, 0.32, 0.9);
      lip.position.set(
        last.x + fx * 0.15,
        last.y + 0.1,
        last.z + fz * 0.15,
      );
      lip.rotation.order = 'YXZ';
      lip.rotation.y = yaw;
      lip.rotation.x = -Math.atan(last.slope);
      addMesh(lip);

      // No back-wall colliders across the lip: that row sat exactly on the
      // exit path and the resolver shoved Sonic back into the ramp. Entering
      // from behind (landing on the surface and riding down) is allowed/fun;
      // the edge walls still block side entry below deck level.

      // Rings down the ramp centre, 1.1 above the surface every 6 units.
      function addRing(x, y, z, baseYaw, kind) {
        const mesh = new THREE.Mesh(assets.ringGeo, assets.ringMat);
        mesh.position.set(x, y, z);
        mesh.rotation.y = baseYaw;
        mesh.userData.baseYaw = baseYaw;
        group.add(mesh);
        rings.push({ x, y, z, taken: false, mesh, kind });
      }
      for (let u = 6; u < LENGTH; u += 6) {
        const s = samples[Math.round(u / SAMPLE_STEP)];
        addRing(s.x, s.y + 1.1, s.z, Math.atan2(s.tx, s.tz), 'ramp');
      }

      // Ring arc along the predicted flight parabola beyond the lip:
      // projectile from the nominal launch (speed 28, vy from the launch
      // formula, gravity 34) until it falls back to entry ground level,
      // 8 rings spaced evenly over that flight.
      {
        const nominalVy = clamp(NOMINAL_SPEED * LAUNCH_FACTOR, 16, 30);
        const drop = last.y - gy0;
        const tLand = (nominalVy + Math.sqrt(nominalVy * nominalVy + 2 * GRAVITY * drop)) / GRAVITY;
        for (let i = 1; i <= 8; i++) {
          const t = (tLand * i) / 9;
          const dist = NOMINAL_SPEED * t;
          const y = last.y + nominalVy * t - 0.5 * GRAVITY * t * t + 1.1;
          addRing(last.x + fx * dist, y, last.z + fz * dist, yaw, 'flight');
        }
      }

      if (scene && typeof scene.add === 'function') scene.add(group);

      const mid = samples[Math.floor(samples.length / 2)];
      let disposed = false;
      let onSurface = false;
      let ringSpin = 0;
      let elapsed = 0;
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

        elapsed += step;
        ringSpin += step * 3;
        for (const ring of rings) {
          if (ring.mesh) ring.mesh.rotation.y = ring.mesh.userData.baseYaw + ringSpin;
        }
        if (assets.edgeMat) {
          assets.edgeMat.emissiveIntensity = 1.5 + 0.8 * Math.sin(elapsed * 7);
        }

        const pos = S.pos;
        const vel = S.vel;
        // Owned follow only when already following at entry: that call
        // is the pre-physics (busy) pass, so integrating XZ in-module
        // and returning handled = true is the substep's single XZ move.
        // A capture / deck landing that engages during THIS call came
        // from the post-physics trigger pass (main already moved XZ)
        // and keeps the legacy false return at the tail below.
        const wasOnSurface = onSurface;
        // Cheap gate before the segment search (captured riders are kept
        // ticking by the `scripted` getter through the manager).
        const gate = RADIUS + 8;
        const dcx = pos.x - mid.x;
        const dcz = pos.z - mid.z;
        if (dcx * dcx + dcz * dcz > gate * gate) {
          onSurface = false;
          surfaceT = 0;
          headingBadT = 0;
          exitSuppressT = 0;
          return false;
        }
        const near = nearestSegment(pos.x, pos.z);
        if (!near) return false;
        if (exitSuppressT > 0) exitSuppressT = Math.max(0, exitSuppressT - step);

        const segLen = Math.sqrt(near.len2);
        const dirx = near.dx / segLen; // planar unit tangent
        const dirz = near.dz / segLen;
        const rightx = dirz; // right = (tz, -tx)
        const rightz = -dirx;
        const lateral = (pos.x - near.a.x) * rightx + (pos.z - near.a.z) * rightz;
        const forwardSpeed = vel.x * dirx + vel.z * dirz;
        const planarSpeed = Math.hypot(vel.x, vel.z);

        // Local (u along forward, v along right) from the ramp start.
        const relX = pos.x - startX;
        const relZ = pos.z - startZ;
        const u = relX * fx + relZ * fz;
        const v = relX * rx + relZ * rz;

        // Heading-loss tracking (anti-stuck): dot of velocity (or
        // facing when near-stationary) against the ramp forward.
        let headingDot = 1;
        if (planarSpeed > 1) {
          headingDot = (vel.x * fx + vel.z * fz) / planarSpeed;
        } else if (Number.isFinite(S.facing)) {
          headingDot = Math.sin(S.facing) * fx + Math.cos(S.facing) * fz;
        }
        if (onSurface && headingDot < HEADING_LOSS_DOT) headingBadT += step;
        else headingBadT = 0;
        const latVel = vel.x * rx + vel.z * rz;
        const lateralAway = planarSpeed > 3 && Math.abs(latVel) > 3 && Math.abs(latVel) > Math.abs(forwardSpeed);

        // Past the last sample: launch (checked before surface engage,
        // so a launched player is never re-captured beyond the lip).
        if (near.index === samples.length - 2 && near.tRaw > 1) {
          if (!onSurface) return false;
          onSurface = false;
          surfaceT = 0;
          headingBadT = 0;
          if (forwardSpeed > LAUNCH_MIN_SPEED) {
            const launchSpeed = clamp(forwardSpeed, 0, SPEED_CAP);
            pos.y = last.y;
            vel.x = dirx * launchSpeed;
            vel.z = dirz * launchSpeed;
            S.vy = clamp(launchSpeed * LAUNCH_FACTOR, 16, 30);
            S.grounded = false;
            if (launchSpeed > 24) S.spinning = true;
            pushEvent(S, { type: 'sound', name: 'homing' });
            pushEvent(S, {
              type: 'burst', x: pos.x, y: pos.y, z: pos.z, color: 0xffd23f, n: 16,
            });
            return true; // handled this frame: caller skips its physics
          }
          return false;
        }

        // Jump off the ramp: disengage BEFORE surface follow so
        // normal jump physics applies this substep. grounded is
        // forced true: on the elevated deck the last physics substep
        // left grounded=false (terrain far below), which would eat
        // the jump. Suppression stops the post-physics call in the
        // following substeps from re-engaging and snapping pos.y
        // back down (normal engagement needs only pos.y within
        // +1.6 of the deck, reached long before a jump apex).
        if (S.jumpPressed) {
          exitSuppressT = EXIT_SUPPRESS_TIME;
          surfaceT = 0;
          headingBadT = 0;
          if (onSurface) {
            onSurface = false;
            S.grounded = true;
          }
          return false;
        }
        if (exitSuppressT > 0) return false;

        // Timeout failsafe: release with velocity preserved.
        if (onSurface) {
          surfaceT += step;
          if (surfaceT > SURFACE_MAX_TIME) {
            onSurface = false;
            surfaceT = 0;
            headingBadT = 0;
            exitSuppressT = RELEASE_SUPPRESS_TIME;
            return false;
          }
        }

        // ---- Magnetic entry capture ----
        let engagedCapture = false;
        if (!onSurface) {
          let headingOk = false;
          if (planarSpeed > 0.5) {
            headingOk = (vel.x * fx + vel.z * fz) / planarSpeed > 0.35;
          }
          if (!headingOk && planarSpeed < 1 && S.grounded) {
            const faceX = Number.isFinite(S.facing) ? Math.sin(S.facing) : fx;
            const faceZ = Number.isFinite(S.facing) ? Math.cos(S.facing) : fz;
            headingOk = faceX * fx + faceZ * fz > 0.35;
          }
          const feetInWindow = pos.y >= entryY - 1 && pos.y <= entryY + 3;
          const groundedOrFalling = !!S.grounded || (Number(S.vy) || 0) <= 0;
          if (
            u >= -CAPTURE_BACK && u <= CAPTURE_ONTO
            && Math.abs(v) <= CAPTURE_LAT
            && feetInWindow && groundedOrFalling && headingOk
          ) {
            onSurface = true;
            engagedCapture = true;
            surfaceT = 0;
            headingBadT = 0;
            // Minimum engage speed 12, along velocity (or facing if
            // nearly stationary); direction is blended below.
            if (planarSpeed < MIN_ENGAGE_SPEED) {
              if (planarSpeed > 0.05) {
                const scale = MIN_ENGAGE_SPEED / planarSpeed;
                vel.x *= scale;
                vel.z *= scale;
              } else {
                const faceX = Number.isFinite(S.facing) ? Math.sin(S.facing) : fx;
                const faceZ = Number.isFinite(S.facing) ? Math.cos(S.facing) : fz;
                vel.x = faceX * MIN_ENGAGE_SPEED;
                vel.z = faceZ * MIN_ENGAGE_SPEED;
              }
            }
          }
        }

        // Before the first sample: only a captured rider (inside the
        // capture zone) may proceed; everyone else is not on it yet.
        if (near.index === 0 && near.tRaw < 0) {
          if (!onSurface) return false;
          if (u < -CAPTURE_BACK - 0.5) {
            onSurface = false;
            return false;
          }
        }

        // Heading-loss release: sustained heading dot < 0.2 in the
        // capture zone (turned away / reversing off the entrance), or
        // moving away sideways anywhere on the deck. Velocity is
        // preserved; suppression stops an immediate re-pull. On the
        // deck proper, reversing simply runs/rolls back down to the
        // capture zone, where this release ends the ride at ground
        // level instead of the boost fighting the way back.
        if (
          onSurface && !engagedCapture &&
          headingBadT >= HEADING_LOSS_TIME &&
          (u < CAPTURE_ONTO || lateralAway)
        ) {
          onSurface = false;
          surfaceT = 0;
          headingBadT = 0;
          exitSuppressT = RELEASE_SUPPRESS_TIME;
          return false;
        }

        const sampleY = near.a.y + (near.b.y - near.a.y) * near.t;

        // Feet must be approaching the surface, not flying over/under
        // it. A fresh capture snaps onto the surface (its feet window
        // already allowed up to entryY+3 while falling).
        if (!engagedCapture && (pos.y > sampleY + 1.6 || pos.y < sampleY - 2.5)) {
          onSurface = false;
          return false;
        }

        // Normal surface engagement (e.g. landing on the deck): only
        // within the lateral clamp, as on ramps.js. A rising airborne
        // player (just jumped under/through the deck line in main
        // physics before this post-physics call) is not grabbed.
        if (!onSurface) {
          if (u < 0 || u > LENGTH) return false;
          if ((Number(S.vy) || 0) > 1 && !S.grounded) return false;
          if (Math.abs(lateral) >= HALF_WIDTH - 0.2) return false;
          onSurface = true;
          surfaceT = 0;
          headingBadT = 0;
        }

        // ---- Surface follow ----
        // (Owned frames — onSurface at entry — integrate XZ and return
        // handled = true at the end, per the ramps.js slide fix; the
        // capture/engagement frame returns false, main having already
        // integrated XZ that substep.)
        pos.y = sampleY;
        S.grounded = true;
        S.vy = 0;

        const capturing = u < 0;
        const pullRate = capturing ? CAPTURE_PULL_RATE : RIDE_PULL_RATE;
        const kPull = 1 - Math.exp(-pullRate * step);
        // Heading lost: stop fighting the player immediately (no
        // lateral pull, no clamp, no velocity blend, no boost) and
        // let the heading-loss release / zone checks above end the
        // ride. Reversing down the deck likewise keeps its velocity.
        const headingBadNow = headingDot < HEADING_LOSS_DOT;

        // Lateral-only guidance pull toward the centreline (never pulls
        // longitudinally, so a pre-entry capture cannot drag the player
        // backward toward the start point).
        const latNow = (pos.x - near.cx) * rightx + (pos.z - near.cz) * rightz;
        if (!headingBadNow) {
          pos.x -= rightx * latNow * kPull;
          pos.z -= rightz * latNow * kPull;
        }

        // Hard lateral clamp once on the ramp proper — unless heading
        // is lost, in which case walking off the side must work:
        // past the capture tolerance the ride releases (below)
        // instead of gliding on air beside the deck.
        if (u >= 0) {
          const latAfter = (pos.x - near.cx) * rightx + (pos.z - near.cz) * rightz;
          if (headingBadNow && Math.abs(latAfter) > HALF_WIDTH + 0.8) {
            onSurface = false;
            surfaceT = 0;
            headingBadT = 0;
            exitSuppressT = RELEASE_SUPPRESS_TIME;
            return false;
          }
          // PLAYER_R inset, matching the slide's lateral limit
          // (HALF_WIDTH - 0.55); the engagement gate above and the
          // u < 0 capture zone (pull only, no clamp) are unchanged.
          const clampLat = SURFACE_LATERAL_LIMIT;
          if (!headingBadNow && Math.abs(latAfter) > clampLat) {
            const excess = latAfter - Math.sign(latAfter) * clampLat;
            pos.x -= rightx * excess;
            pos.z -= rightz * excess;
          }
        }

        // Blend planar velocity direction toward the tangent, preserving
        // speed (fast while capturing, gentler while riding). Skipped
        // when heading is lost or moving backward: blending a backward
        // velocity toward the forward tangent would U-turn the player
        // back up the ramp against their input.
        const speedNow = Math.hypot(vel.x, vel.z);
        const fwdNow = vel.x * dirx + vel.z * dirz;
        if (speedNow > 0.001 && !headingBadNow && fwdNow > 0) {
          const blendRate = capturing ? CAPTURE_PULL_RATE : RIDE_BLEND_RATE;
          const kb = 1 - Math.exp(-blendRate * step);
          vel.x += (dirx * speedNow - vel.x) * kb;
          vel.z += (dirz * speedNow - vel.z) * kb;
        }

        // Rollback: stopped/slow on the rising deck creeps back down
        // instead of sitting frozen (or being boosted over the lip).
        const segDy = near.b.y - near.a.y;
        const segLen3 = Math.sqrt(near.len2 + segDy * segDy);
        const tangentY = segLen3 > 0 ? segDy / segLen3 : 0;
        if (tangentY > 0.03 && speedNow < ROLLBACK_MAX_SPEED) {
          const back = tangentY * ROLLBACK_ACCEL * step;
          vel.x -= dirx * back;
          vel.z -= dirz * back;
        }

        // Boost along the tangent up to the speed cap — only for a
        // player actually moving forward. A stopped player facing
        // the lip (e.g. braked to a halt just before it) must not be
        // accelerated over the lip against their intent; a reversing
        // player must not be fought. (Fresh captures are given
        // MIN_ENGAGE_SPEED, so normal entries boost immediately.)
        const fSpeedNow = vel.x * dirx + vel.z * dirz;
        if (!headingBadNow && fSpeedNow > BOOST_MIN_FORWARD && fSpeedNow < SPEED_CAP) {
          const add = Math.min(BOOST_ACCEL * step, SPEED_CAP - fSpeedNow);
          vel.x += dirx * add;
          vel.z += dirz * add;
        }

        if (Math.hypot(vel.x, vel.z) > 24) S.spinning = true;

        if (!wasOnSurface || engagedCapture) {
          // Capture / first-engagement frame: main physics already
          // integrated XZ this substep (post-physics trigger pass), so
          // do not integrate again. The owned path takes over from the
          // next substep (onSurface now true, kept ticking by the
          // `scripted` getter).
          return false;
        }

        // ---- Owned surface integration (handled = true) ----
        // Main physics is skipped this substep (no gravity, no terrain
        // snap/stick fighting the deck), so move XZ with the velocity
        // the pull/blend/boost above produced, then re-project: set
        // pos.y to the exact surface at the new XZ, and re-apply the
        // lateral clamp for the ramp proper (u >= 0) so the in-module
        // XZ move cannot end the frame outside containment. Skipped
        // while heading is lost, so walking off the side still works
        // (the release check above ends the ride next substep); the
        // deck is flat across its width at segment Y, so the
        // centreline interpolation IS the surface height at any
        // lateral position. Crossing the lip here is fine: the launch
        // check at the top of update() fires before any integration
        // on the next call, exactly as before.
        pos.x += vel.x * step;
        pos.z += vel.z * step;
        const near2 = nearestSegment(pos.x, pos.z);
        if (near2) {
          const u2 = (pos.x - startX) * fx + (pos.z - startZ) * fz;
          if (u2 >= 0 && !headingBadNow) {
            const segLen2 = Math.sqrt(near2.len2) || 1;
            const rightx2 = near2.dz / segLen2; // right = (tz, -tx)
            const rightz2 = -near2.dx / segLen2;
            const lat2 = (pos.x - near2.a.x) * rightx2 + (pos.z - near2.a.z) * rightz2;
            if (Math.abs(lat2) > SURFACE_LATERAL_LIMIT) {
              const excess = lat2 - Math.sign(lat2) * SURFACE_LATERAL_LIMIT;
              pos.x -= rightx2 * excess;
              pos.z -= rightz2 * excess;
              const latVel2 = vel.x * rightx2 + vel.z * rightz2;
              if (Math.sign(latVel2) === Math.sign(lat2)) {
                // Remove only the outward component; inward motion kept.
                vel.x -= rightx2 * latVel2;
                vel.z -= rightz2 * latVel2;
              }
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
        id: 'speedramps',
        displayName: 'SPEED RAMP',
        labelY: samples[Math.floor(samples.length / 2)].y + 9,
        group,
        // Manager tick exemption while surface-following / capturing.
        get scripted() { return onSurface; },
        center: { x: mid.x, z: mid.z },
        radius: RADIUS,
        rings,
        colliders,
        samples,
        halfWidth: HALF_WIDTH,
        length: LENGTH,
        entryY,
        update,
        dispose,
      };
    }

    return { spawn, disposeShared };
  },
};
