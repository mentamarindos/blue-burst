// Grind rails gimmick: a pair of parallel tubes on cross ties and support
// poles, following a gentle S-curve above the terrain. Land on the rail
// while airborne and falling to grind its length; jump off or ride to the
// end to exit. Shared ring/tie/pole geometry and materials live at factory
// level; per-instance tube geometries are disposed with the instance.
//
// Length/entry overhaul: rails are 170-240u long riding at terrain+2.0..2.3
// (a single running jump, apex ~2.68m at JUMP_V 13.5 / gravity 34, crosses
// the attach window comfortably) with a low entry wedge at the start
// (terrain+0.9, ramping up over the first ~28u) so the start is easy to hop
// onto and ride up. Ties/poles are InstancedMesh (1 draw call each): at
// this length per-piece meshes would be ~90 ties + ~25 poles. Grinding
// accelerates gently from the entry speed to a 40u/s cruise.
//
// MANAGER CONSTRAINT (not fixable from this file): manager.js ticks an
// instance only within its fixed GATE_RADIUS=110 of instance.center
// (manager.js:31; gate in update() ~lines 405-415) unless the instance is
// scripted or handled the player last frame. On a >~220u rail the ends sit
// >110 from the midpoint centre, so while the player approaches an end
// from outside that zone the instance is not ticked and attach there
// cannot fire; once grinding, `scripted` exempts it and the ride completes.
// Main should raise/parameterise that gate (e.g. per-instance radius) if
// end-zone attach on the longest rails must work.
import * as THREE from 'three';
import { heightAt, chunkRandom } from '../heightfield.js';

const TUBE_RADIUS = 0.07;
const TUBE_OFFSET = 0.32;
const RAIL_LIFT = 0.18; // feet height above the centre curve while grinding
const RAILS_SALT = 4711; // chunkRandom salt for length/lift rolls (cf. ramps 3131)
const LENGTH_MIN = 170;
const LENGTH_MAX = 240;
const LENGTH_TARGET_MIN = LENGTH_MIN + 5; // rescale targets sit inside [MIN,MAX] w/ margin
const LENGTH_TARGET_MAX = LENGTH_MAX - 5;
const ENTRY_DIST = 10; // entry-wedge control point distance along the rail
const ENTRY_LIFT = 0.9; // rail height above terrain at the very start
const ENTRY_RAMP_LIFT = 1.3; // ...at ENTRY_DIST, ramping toward the main run
const MAIN_LIFT_MIN = 2.0; // main run rides at terrain + 2.0..2.3
const MAIN_LIFT_SPAN = 0.3;
const MAX_CONTROL_DROP = 4; // a control point never sits >4 below the previous
const SAMPLE_SPACING = 2; // ~1 cached attach-search sample per 2u along the curve
const RING_SPACING = 6;
const TIE_SPACING = 2.2;
const POLE_SPACING = 8;
// Attach / stuck-state guards (see update/grindStep):
const ATTACH_MAX_U = 0.95; // never attach in the last 5%: snap-back + instant end-exit jank
const ATTACH_MIN_FEET_DY = -0.45; // feet may penetrate this far below railY on a fast fall
const REATTACH_COOLDOWN = 0.8; // after jump-off/exit: >2*10.5/34≈0.62s to fall back to rail height
const END_EXIT_VY = 4; // small hop off the end, clears pole tops instead of dipping back in
const GRIND_MIN_SPEED = 15; // attach speed floor
const GRIND_ACCEL = 6; // u/s^2 gained along the curve while grinding
const GRIND_MAX_SPEED = 40; // cruise cap: ~200u takes ~6-7s instead of ~13s
const MAX_GRIND_TIME = 14; // failsafe: worst legit grind ~7.5s (235u, 15->40 accel)
const STUCK_GRIND_TIME = 0.5; // failsafe: release if u stops advancing for this long

function parseChunkCoords(key) {
  if (typeof key !== 'string') return null;
  const comma = key.indexOf(',');
  if (comma < 0) return null;
  const cx = parseInt(key.slice(0, comma), 10);
  const cz = parseInt(key.slice(comma + 1), 10);
  return Number.isFinite(cx) && Number.isFinite(cz) ? { cx, cz } : null;
}

export default {
  id: 'rails',

  create(scene) {
    // --- factory-shared assets (disposed only by disposeShared) ---
    let ringGeo = null;
    let ringMat = null;
    let railMat = null;
    let tieGeo = null;
    let tieMat = null;
    let poleGeo = null;
    let poleMat = null;

    function ensureShared() {
      if (ringGeo) return;
      ringGeo = new THREE.TorusGeometry(0.42, 0.13, 8, 18);
      ringMat = new THREE.MeshStandardMaterial({
        color: 0xffc933,
        emissive: 0x8a5a00,
        emissiveIntensity: 0.55,
        metalness: 0.65,
        roughness: 0.3,
      });
      railMat = new THREE.MeshStandardMaterial({
        color: 0xb8bcc2,
        metalness: 0.8,
        roughness: 0.35,
      });
      tieGeo = new THREE.BoxGeometry(0.95, 0.08, 0.24);
      tieMat = new THREE.MeshStandardMaterial({
        color: 0x5a4632,
        metalness: 0.1,
        roughness: 0.85,
      });
      // Unit-height cylinder, scaled per pole.
      poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 1, 8);
      poleMat = new THREE.MeshStandardMaterial({
        color: 0x8a8f96,
        metalness: 0.6,
        roughness: 0.5,
      });
    }

    function disposeShared() {
      if (!ringGeo && !railMat && !tieGeo && !poleGeo) return;
      if (ringGeo) ringGeo.dispose();
      if (ringMat) ringMat.dispose();
      if (railMat) railMat.dispose();
      if (tieGeo) tieGeo.dispose();
      if (tieMat) tieMat.dispose();
      if (poleGeo) poleGeo.dispose();
      if (poleMat) poleMat.dispose();
      ringGeo = ringMat = railMat = tieGeo = tieMat = poleGeo = poleMat = null;
    }

    ensureShared();

    return {
      spawn(x, z, yaw = 0, chunkKey) {
        ensureShared();
        if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw)) return null;

        const fx = Math.sin(yaw);
        const fz = Math.cos(yaw);
        const lx = fz; // lateral (right): (cos yaw, -sin yaw)
        const lz = -fx;

        // Deterministic per chunk when spawned by the manager (chunkKey
        // "cx,cz"): re-streaming the chunk rebuilds the same rail. Direct
        // spawns without a parseable key fall back to Math.random.
        const coords = parseChunkCoords(chunkKey);
        const rng = coords ? chunkRandom(coords.cx, coords.cz, RAILS_SALT) : Math.random;

        const targetLength = LENGTH_TARGET_MIN
          + rng() * (LENGTH_TARGET_MAX - LENGTH_TARGET_MIN);
        const bumpSign = rng() < 0.5 ? -1 : 1;

        // Control points: entry wedge (0, ENTRY_DIST), then every ~28u with
        // alternating +-3 lateral S-bumps, ending at targetLength (lat 0).
        // lifts[] are heights above the terrain at each point (pre-drawn so
        // the rescale passes below can rebuild heights without re-rolling).
        const dists = [0, ENTRY_DIST];
        const laterals = [0, bumpSign * 0.8];
        const lifts = [ENTRY_LIFT, ENTRY_RAMP_LIFT];
        let alt = bumpSign * 3;
        for (let d = 28; d < targetLength - 14; d += 28) {
          dists.push(d);
          laterals.push(alt);
          lifts.push(MAIN_LIFT_MIN + rng() * MAIN_LIFT_SPAN);
          alt = -alt;
        }
        dists.push(targetLength);
        laterals.push(0);
        lifts.push(MAIN_LIFT_MIN + rng() * MAIN_LIFT_SPAN);

        // Build, measure, rescale xz offsets toward targetLength (heights
        // recomputed from the terrain at the scaled positions each pass, so
        // lifts stay terrain-relative). Converges in 1-2 passes because
        // scaling xz scales arc length almost exactly; the final
        // curveLength lands within ~1u of target, inside [MIN, MAX].
        function buildPoints(scaleK) {
          const pts = [];
          let prevY = 0;
          for (let i = 0; i < dists.length; i++) {
            const cx = x + (fx * dists[i] + lx * laterals[i]) * scaleK;
            const cz = z + (fz * dists[i] + lz * laterals[i]) * scaleK;
            const terrainY = heightAt(cx, cz);
            // i=0 is the low entry wedge; later points follow terrain+lift
            // but never dip more than MAX_CONTROL_DROP below the previous
            // control point (gentle grades even where terrain falls away).
            const y = i === 0
              ? terrainY + lifts[0]
              : Math.max(terrainY + lifts[i], prevY - MAX_CONTROL_DROP);
            pts.push(new THREE.Vector3(cx, y, cz));
            prevY = y;
          }
          return pts;
        }
        let scaleK = 1;
        let curve = null;
        let curveLength = 0;
        for (let iter = 0; iter < 3; iter++) {
          curve = new THREE.CatmullRomCurve3(buildPoints(scaleK), false, 'centripetal');
          curveLength = curve.getLength();
          if (!Number.isFinite(curveLength) || curveLength <= 0) break;
          if (Math.abs(curveLength - targetLength) <= 1) break;
          scaleK *= targetLength / curveLength;
        }
        if (!curve || !Number.isFinite(curveLength) || curveLength <= 0) return null;

        // Cached arc-length samples for the attach search (~1 per 2u, so
        // ~85-120 over the long rail; the coarse+fine search stays accurate
        // near both ends).
        const sampleCount = Math.max(24, Math.round(curveLength / SAMPLE_SPACING) + 1);
        const samples = [];
        for (let i = 0; i < sampleCount; i++) {
          const u = i / (sampleCount - 1);
          const p = curve.getPointAt(u, new THREE.Vector3());
          samples.push({ x: p.x, y: p.y, z: p.z });
        }

        const mid = curve.getPointAt(0.5, new THREE.Vector3());
        const center = { x: mid.x, z: mid.z };
        let extent = 0; // max horizontal distance from centre to a sample
        for (const s of samples) {
          const d = Math.hypot(s.x - center.x, s.z - center.z);
          if (d > extent) extent = d;
        }
        // Bounding radius around the centre covering the whole rail
        // (extent is the centre->far-end chord, ~length/2): the attach
        // gates early-out only beyond this, and inst.radius exposes the
        // true footprint instead of the old nominal 20.
        const extentRadius = extent + 6;

        const group = new THREE.Group();
        const localGeos = []; // per-instance geometries, disposed in dispose()

        // --- two parallel tubes along curves offset +-0.32 laterally ---
        const tmpP = new THREE.Vector3();
        const tmpT = new THREE.Vector3();
        const tubePointCount = Math.max(16, Math.ceil(curveLength / 8) + 1);
        const tubeSegments = Math.max(48, Math.ceil(curveLength / 2));
        for (const side of [-1, 1]) {
          const offsetPoints = [];
          const n = tubePointCount;
          for (let i = 0; i < n; i++) {
            const u = i / (n - 1);
            curve.getPointAt(u, tmpP);
            curve.getTangentAt(u, tmpT);
            const hl = Math.hypot(tmpT.x, tmpT.z);
            let ux = lx;
            let uz = lz;
            if (hl > 1e-5) {
              ux = tmpT.z / hl;
              uz = -tmpT.x / hl;
            }
            offsetPoints.push(new THREE.Vector3(
              tmpP.x + ux * TUBE_OFFSET * side,
              tmpP.y,
              tmpP.z + uz * TUBE_OFFSET * side,
            ));
          }
          const offsetCurve = new THREE.CatmullRomCurve3(offsetPoints, false, 'centripetal');
          const tubeGeo = new THREE.TubeGeometry(offsetCurve, tubeSegments, TUBE_RADIUS, 8, false);
          localGeos.push(tubeGeo);
          const tube = new THREE.Mesh(tubeGeo, railMat);
          tube.castShadow = true;
          group.add(tube);
        }

        // --- rings along the curve, every ~6 units (~28-40 per rail) ---
        const rings = [];
        for (let d = RING_SPACING; d < curveLength; d += RING_SPACING) {
          const u = d / curveLength;
          curve.getPointAt(u, tmpP);
          curve.getTangentAt(u, tmpT);
          const mesh = new THREE.Mesh(ringGeo, ringMat);
          mesh.position.set(tmpP.x, tmpP.y + 0.9, tmpP.z);
          mesh.rotation.y = Math.atan2(tmpT.x, tmpT.z);
          group.add(mesh);
          rings.push({ x: tmpP.x, y: tmpP.y + 0.9, z: tmpP.z, taken: false, mesh });
        }

        // --- cross ties every ~2.2 units (~90), as ONE InstancedMesh ---
        let tieMesh = null;
        {
          const tieMats = [];
          const q = new THREE.Quaternion();
          const e = new THREE.Euler(0, 0, 0, 'YXZ');
          const one = new THREE.Vector3(1, 1, 1);
          for (let d = 1.1; d < curveLength; d += TIE_SPACING) {
            const u = d / curveLength;
            curve.getPointAt(u, tmpP);
            curve.getTangentAt(u, tmpT);
            e.set(
              -Math.asin(Math.max(-1, Math.min(1, tmpT.y))),
              Math.atan2(tmpT.x, tmpT.z),
              0,
            );
            q.setFromEuler(e);
            tieMats.push(new THREE.Matrix4().compose(
              new THREE.Vector3(tmpP.x, tmpP.y - 0.1, tmpP.z), q, one));
          }
          if (tieMats.length) {
            tieMesh = new THREE.InstancedMesh(tieGeo, tieMat, tieMats.length);
            for (let i = 0; i < tieMats.length; i++) tieMesh.setMatrixAt(i, tieMats[i]);
            tieMesh.instanceMatrix.needsUpdate = true;
            group.add(tieMesh);
          }
        }

        // --- support poles every ~8 units, down to the terrain ---
        // Colliders at the pole xz positions actually placed. top is the
        // rail height there: a grinding player's feet sit at railY+0.18,
        // above top-0.3, so the collider never pushes mid-grind; a player
        // on the ground under the rail is pushed off the pole instead.
        const colliders = [];
        let poleMesh = null;
        {
          const poleMats = [];
          const identityQ = new THREE.Quaternion();
          for (let d = 4; d < curveLength; d += POLE_SPACING) {
            const u = d / curveLength;
            curve.getPointAt(u, tmpP);
            const groundY = heightAt(tmpP.x, tmpP.z);
            const h = tmpP.y - 0.05 - groundY;
            if (h < 0.2) continue;
            poleMats.push(new THREE.Matrix4().compose(
              new THREE.Vector3(tmpP.x, groundY + h / 2, tmpP.z),
              identityQ,
              new THREE.Vector3(1, h, 1),
            ));
            colliders.push({ x: tmpP.x, z: tmpP.z, r: 0.38, top: tmpP.y });
          }
          if (poleMats.length) {
            poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, poleMats.length);
            poleMesh.castShadow = true;
            for (let i = 0; i < poleMats.length; i++) poleMesh.setMatrixAt(i, poleMats[i]);
            poleMesh.instanceMatrix.needsUpdate = true;
            group.add(poleMesh);
          }
        }

        if (scene && typeof scene.add === 'function') scene.add(group);

        // --- per-instance grind state (also mirrored on `inst`) ---
        const pt = new THREE.Vector3();
        const tan = new THREE.Vector3();

        function tangentAt(u) {
          curve.getTangentAt(Math.max(0, Math.min(1, u)), tan);
          if (tan.lengthSq() < 1e-8) tan.set(fx, 0, fz);
          tan.normalize();
          return tan;
        }

        function ensureVel(S) {
          if (!S.vel || typeof S.vel !== 'object') S.vel = { x: 0, z: 0 };
        }

        function pushEvent(S, ev) {
          if (!Array.isArray(S.events)) {
            try { S.events = [ev]; } catch { /* frozen state: drop event */ }
            return;
          }
          S.events.push(ev);
        }

        function syncRings() {
          for (const r of rings) {
            if (r.mesh) r.mesh.visible = !r.taken;
          }
        }

        // Nearest point on the (sampled) curve within the attach window.
        // Coarse search over all cached samples (~1 per 2u, unbiased — no
        // centre preference), then a fine scan between the neighbouring
        // samples. Returns { u } or null.
        function findAttach(S) {
          const px = S.pos.x;
          const pz = S.pos.z;
          const dcx = px - center.x;
          const dcz = pz - center.z;
          // Extent gate: every rail point lies within extentRadius of the
          // centre, so attach works near BOTH ends of the long rail; bail
          // only when the player is outside the rail's bounding circle.
          const reach = extentRadius;
          if (dcx * dcx + dcz * dcz > reach * reach) return null;

          let bestIdx = -1;
          let bestD2 = Infinity;
          for (let i = 0; i < samples.length; i++) {
            const s = samples[i];
            const su = i / (samples.length - 1);
            if (su < 0.02 || su > 0.98) continue;
            const dx = s.x - px;
            const dz = s.z - pz;
            const d2 = dx * dx + dz * dz;
            if (d2 < bestD2) {
              bestD2 = d2;
              bestIdx = i;
            }
          }
          // The true nearest point lies between neighbouring samples, so
          // only refine when the coarse hit is in plausible range.
          if (bestIdx < 0 || bestD2 > 2.5 * 2.5) return null;

          const sampleU = (idx) => idx / (samples.length - 1);
          const lo = Math.max(0.02, sampleU(Math.max(0, bestIdx - 1)));
          const hi = Math.min(0.98, sampleU(Math.min(samples.length - 1, bestIdx + 1)));
          let fineU = sampleU(bestIdx);
          let fineD2 = Infinity;
          let railY = samples[bestIdx].y;
          const steps = 16;
          for (let j = 0; j <= steps; j++) {
            const u = lo + (hi - lo) * (j / steps);
            curve.getPointAt(u, tmpP);
            const dx = tmpP.x - px;
            const dz = tmpP.z - pz;
            const d2 = dx * dx + dz * dz;
            if (d2 < fineD2) {
              fineD2 = d2;
              fineU = u;
              railY = tmpP.y;
            }
          }
          if (fineD2 > 1.1 * 1.1) return null;
          if (!Number.isFinite(fineU) || fineU > ATTACH_MAX_U) return null;
          // Feet must be at/above rail level (small penetration allowance
          // for a fast fall), never under the rail jumping/falling past it:
          // attaching from below snapped the player UP onto the rail.
          if (S.pos.y < railY + ATTACH_MIN_FEET_DY || S.pos.y > railY + 1.3) return null;
          return { u: fineU };
        }

        function snapToRail(S, u) {
          curve.getPointAt(Math.max(0, Math.min(1, u)), pt);
          const t = tangentAt(u);
          S.pos.x = pt.x;
          S.pos.y = pt.y + RAIL_LIFT;
          S.pos.z = pt.z;
          S.vel.x = t.x * inst.grindSpeed;
          S.vel.z = t.z * inst.grindSpeed;
          S.vy = 0;
          S.grounded = true;
          S.facing = Math.atan2(t.x, t.z);
          return t;
        }

        // Last sane grind speed if inst.grindSpeed was corrupted to
        // zero/negative/NaN while grinding (attach guarantees >=15).
        function saneSpeed() {
          return Number.isFinite(inst.grindSpeed) && inst.grindSpeed > 0 ? inst.grindSpeed : 15;
        }

        // Shared leave-the-rail exit (jump-off, end of rail, failsafe):
        // place the player on the rail point with tangent velocity, a
        // vertical launch, and a reattach cooldown so the rail just left
        // cannot instantly re-grab the player (jump apex vy<2 used to
        // reattach ~0.35s after jump-off; end exit used to reattach and
        // pin the player looping at the rail end).
        function exitGrind(S, vy, speed) {
          ensureVel(S);
          const spd = Number.isFinite(speed) && speed > 0 ? speed : 15;
          inst.grinding = false;
          inst.sparkTimer = 0;
          inst.grindTimer = 0;
          inst.stuckTimer = 0;
          inst.attachCooldown = REATTACH_COOLDOWN;
          S.vy = vy;
          S.grounded = false;
          if (Number.isFinite(inst.u)) {
            const u = Math.max(0, Math.min(1, inst.u));
            curve.getPointAt(u, pt);
            const t = tangentAt(u);
            S.pos.x = pt.x;
            S.pos.y = pt.y + RAIL_LIFT;
            S.pos.z = pt.z;
            S.vel.x = t.x * spd;
            S.vel.z = t.z * spd;
            S.facing = Math.atan2(t.x, t.z);
          } else {
            // u corrupted: release in place, never snap to a NaN point.
            if (!Number.isFinite(S.vel.x)) S.vel.x = fx * spd;
            if (!Number.isFinite(S.vel.z)) S.vel.z = fz * spd;
            S.facing = Math.atan2(S.vel.x || 0, S.vel.z || 0);
          }
          return true;
        }

        function grindStep(dt, S) {
          ensureVel(S);

          // Corrupted u would snap the player to NaN forever while
          // grinding/scripted: release immediately, in place.
          if (!Number.isFinite(inst.u)) return exitGrind(S, END_EXIT_VY, Math.max(15, saneSpeed()));

          // Jump off: launch along the tangent, handled this frame.
          if (S.jumpPressed) {
            const handled = exitGrind(S, 10.5, saneSpeed() * 0.85);
            pushEvent(S, { type: 'sound', name: 'jump' });
            return handled;
          }

          // Failsafes: total grind duration cap, plus release if u stops
          // advancing (grindSpeed ~0, external resets, ...). A legitimate
          // grind always advances u every frame and lasts <~8s on the long
          // rail (see MAX_GRIND_TIME); the 0.5s stuck release is unchanged.
          inst.grindTimer += dt;
          if (inst.u > inst.lastU + 1e-6) {
            inst.lastU = inst.u;
            inst.stuckTimer = 0;
          } else {
            inst.stuckTimer += dt;
          }
          if (inst.grindTimer >= MAX_GRIND_TIME || inst.stuckTimer >= STUCK_GRIND_TIME) {
            return exitGrind(S, END_EXIT_VY, Math.max(15, saneSpeed()));
          }

          // Gentle acceleration along the curve to cruise speed: at a fixed
          // entry speed of 15 a ~200u rail would take ~13s; +6u/s^2 to the
          // 40 cap cuts that to ~6-7s. Entry speeds already above the cap
          // (boosted) are left alone rather than snapped down.
          if (Number.isFinite(inst.grindSpeed) && inst.grindSpeed < GRIND_MAX_SPEED) {
            inst.grindSpeed = Math.min(GRIND_MAX_SPEED, inst.grindSpeed + GRIND_ACCEL * dt);
          }

          const advSpeed = Number.isFinite(inst.grindSpeed) ? inst.grindSpeed : 0;
          inst.u += (advSpeed * dt) / curveLength;

          // Rode off the end: leave with tangent velocity and a small hop.
          if (inst.u >= 1) {
            inst.u = 1;
            return exitGrind(S, END_EXIT_VY, saneSpeed());
          }

          snapToRail(S, inst.u);

          inst.sparkTimer += dt;
          // Bounded: a post-hitch dt spike must not loop/emits thousands
          // of bursts (normal dt emits at most 1 per frame here); drop
          // any backlog beyond the per-frame cap.
          let sparks = 0;
          while (inst.sparkTimer >= 0.06 && sparks < 3) {
            inst.sparkTimer -= 0.06;
            sparks++;
            pushEvent(S, {
              type: 'burst',
              x: S.pos.x,
              y: S.pos.y + 0.1,
              z: S.pos.z,
              color: 0xffa63f,
              n: 2,
            });
          }
          if (inst.sparkTimer >= 0.06) inst.sparkTimer = 0;
          return true;
        }

        let disposed = false;

        const inst = {
          id: 'rails',
          displayName: 'GRIND RAILS',
          labelY: (samples[Math.floor(samples.length / 2)]?.y || 0) + 3.5,
          group,
          center,
          // Manager tick gate exemption while a grind is in progress.
          get scripted() { return inst.grinding; },
          // Honest bounding radius (centre -> farthest end + margin,
          // ~length/2+6): the attach gate keys off this, and consumers that
          // read instance.radius see the rail's true footprint.
          radius: extentRadius,
          extentRadius,
          colliders,
          rings,
          curve,
          samples,
          curveLength,
          chunkKey,
          grinding: false,
          u: 0,
          grindSpeed: 0,
          sparkTimer: 0,
          grindTimer: 0,
          stuckTimer: 0,
          lastU: 0,
          attachCooldown: 0,

          update(dt, S) {
            if (disposed || !S || !S.pos) return false;
            syncRings();
            const stepDt = Number.isFinite(dt) && dt > 0 ? dt : 0;
            if (inst.attachCooldown > 0) {
              inst.attachCooldown = Math.max(0, inst.attachCooldown - stepDt);
            }

            if (inst.grinding) return grindStep(stepDt, S);

            // Attach: airborne and falling-ish (vy<=1; a rising jump at
            // apex vy~0 under the rail is rejected by the feet window in
            // findAttach), close to the rail line, and not inside the
            // post-exit reattach cooldown.
            const vyNow = Number.isFinite(S.vy) ? S.vy : 0;
            if (S.grounded || vyNow > 1) return false;
            if (inst.attachCooldown > 0) return false;
            // Cheap gate before the sample scans: only search when the
            // player is within the rail's bounding circle (+ margin). With
            // radius = extentRadius this covers BOTH ends of the long
            // rail; the old nominal radius (20) made end-zone attach in
            // update() impossible regardless of findAttach.
            const gate = inst.radius + 8;
            const dcx = S.pos.x - center.x;
            const dcz = S.pos.z - center.z;
            if (dcx * dcx + dcz * dcz > gate * gate) return false;
            const hit = findAttach(S);
            if (!hit) return false;

            ensureVel(S);
            inst.grinding = true;
            inst.u = hit.u;
            inst.lastU = hit.u;
            const planar = Math.hypot(S.vel.x || 0, S.vel.z || 0);
            inst.grindSpeed = Number.isFinite(planar)
              ? Math.max(planar, GRIND_MIN_SPEED)
              : GRIND_MIN_SPEED;
            inst.sparkTimer = 0;
            inst.grindTimer = 0;
            inst.stuckTimer = 0;
            inst.attachCooldown = 0;
            snapToRail(S, inst.u);
            pushEvent(S, { type: 'sound', name: 'dash' });
            return true;
          },

          dispose() {
            if (disposed) return;
            disposed = true;
            inst.grinding = false;
            if (scene && typeof scene.remove === 'function') {
              try { scene.remove(group); } catch { /* already detached */ }
            } else if (group.parent && typeof group.parent.remove === 'function') {
              try { group.parent.remove(group); } catch { /* already detached */ }
            }
            for (const geo of localGeos) geo.dispose();
            localGeos.length = 0;
            // Release instanced buffers only; tie/pole geometry+materials
            // are factory-shared and must NOT be disposed here.
            if (tieMesh && typeof tieMesh.dispose === 'function') tieMesh.dispose();
            if (poleMesh && typeof poleMesh.dispose === 'function') poleMesh.dispose();
            if (typeof group.clear === 'function') group.clear();
          },
        };

        return inst;
      },

      disposeShared,
    };
  },
};
