// Loop-the-loop gimmick: a vertical ring the player runs a full 360°
// around (scripted) when entering its base fast enough.
// Follows the shared gimmick contract (see task spec).
//
// Orientation math:
//   Group sits at (x, heightAt(x,z), z) with rotation.y = yaw. Three.js
//   Ry(yaw) maps local +Z -> (sin yaw, 0, cos yaw) = forward f, and
//   local +X -> (cos yaw, 0, -sin yaw) = side. So inside the group the
//   loop plane is the local ZY plane (forward + up), hole axis = local X.
//   TorusGeometry lies in the XY plane with hole axis = local +Z, so the
//   loop mesh gets rotation.y = π/2 inside the group: geometry point
//   (x,y,0) -> (0,y,-x) (plane becomes ZY) and hole axis +Z -> +X (side).
//   The torus plane therefore contains f and up, as required.
// Collectible rings are scene-space meshes (not group children), so their
// stored {x,y,z} and rotation.y are plain world values (house pattern).
import * as THREE from 'three';
import { heightAt } from '../heightfield.js';

const R = 6.5;                    // loop torus centreline radius (m)
const TUBE = 0.38;                // loop torus tube radius
const PATH_R = R - TUBE;          // player feet ride the inner surface
const CENTER_LIFT = R - 0.2;      // loop centre height above group origin
const RING_PATH_R = R - 1.1;      // collectible rings ride inside PATH_R
const RING_COUNT = 12;
const INSTANCE_RADIUS = 10;       // contract broad-phase radius
const TRIGGER_DIST = 2.4;         // horizontal distance to entry point
const SEGMENT_TRIGGER_DIST = 2.6; // prev->current segment passing this close also triggers (no tunnelling at boost speed)
const MAX_LOOP_TIME = 3.5;        // s, failsafe: release with tangent velocity past this
const REARM_DIST = 3.5;           // hysteresis: re-arm once this far away
const MIN_ENTRY_SPEED = 11;       // planar speed must exceed this
const MIN_DOT = 0.45;             // velocity direction · f must exceed this
const MIN_ANG_VEL = 1.6;          // rad/s, scripted spin clamp
const MAX_ANG_VEL = 3.2;          // rad/s
const EXIT_MIN_SPEED = 15;        // exit speed floor
const GOLD = 0xffc933;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

// Closest distance from point (cx,cz) to segment (px,pz)->(qx,qz), XZ plane.
function segmentPointDist(px, pz, qx, qz, cx, cz) {
  const sx = qx - px;
  const sz = qz - pz;
  const len2 = sx * sx + sz * sz;
  let t = 0;
  if (len2 > 0) t = clamp(((cx - px) * sx + (cz - pz) * sz) / len2, 0, 1);
  const dx = cx - (px + sx * t);
  const dz = cz - (pz + sz * t);
  return Math.hypot(dx, dz);
}

export default {
  id: 'loop',

  create(scene) {
    // ---- shared geometry/materials (disposed only in disposeShared) ----
    const ringGeo = new THREE.TorusGeometry(0.42, 0.13, 8, 18);
    const ringMat = new THREE.MeshStandardMaterial({
      color: GOLD, emissive: 0x8a5a00, emissiveIntensity: 0.55,
      metalness: 0.65, roughness: 0.3,
    });
    const loopGeo = new THREE.TorusGeometry(R, TUBE, 14, 72);
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const slateMat = new THREE.MeshLambertMaterial({
      color: 0x8a93a6,
    });
    const darkMat = new THREE.MeshLambertMaterial({
      color: 0x2f3642,
    });
    const lightMat = new THREE.MeshLambertMaterial({
      color: 0xdfe6ef,
    });
    const accentMat = new THREE.MeshLambertMaterial({
      color: 0xe23b3b, emissive: 0x7a1010, emissiveIntensity: 0.45,
    });

    let sharedDisposed = false;
    function disposeShared() {
      if (sharedDisposed) return;
      sharedDisposed = true;
      ringGeo.dispose();
      ringMat.dispose();
      loopGeo.dispose();
      boxGeo.dispose();
      slateMat.dispose();
      darkMat.dispose();
      lightMat.dispose();
      accentMat.dispose();
    }

    function spawn(x, z, yaw, chunkKey) {
      if (sharedDisposed || !scene) return null;
      if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw)) return null;

      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);

      const gy = heightAt(x, z);
      const centerY = gy + CENTER_LIFT; // world Y of the loop centre
      const bottomY = centerY - PATH_R; // feet height at entry/exit (≈ gy+0.18)

      // Group origin at ground centre; local +Z = forward, +X = side, Y up.
      const group = new THREE.Group();
      group.position.set(x, gy, z);
      group.rotation.y = yaw;
      scene.add(group);

      function addBox(mat, w, h, d, px, py, pz) {
        const mesh = new THREE.Mesh(boxGeo, mat);
        mesh.scale.set(w, h, d);
        mesh.position.set(px, py, pz);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
        return mesh;
      }

      // Main loop torus (slate), centred CENTER_LIFT above the group origin.
      const loopMesh = new THREE.Mesh(loopGeo, slateMat);
      loopMesh.position.set(0, CENTER_LIFT, 0);
      loopMesh.rotation.y = Math.PI / 2; // plane XY -> ZY, hole axis -> side
      loopMesh.castShadow = true;
      loopMesh.receiveShadow = true;
      group.add(loopMesh);

      // Accent bands: 8 red boxes seated on the torus outer surface.
      // Angle a measured from the bottom of the loop; radial dir in the
      // ZY plane is (0, -cos a, sin a). rotation.x = -a maps the box Y
      // axis onto that radial line (sign irrelevant for a symmetric box)
      // and box Z onto the tangent, so scale Y = radial thickness,
      // Z = length along the loop, X = across the tube.
      for (let k = 0; k < 8; k++) {
        const a = ((k / 8) * Math.PI * 2) + Math.PI / 8;
        const outerR = R + TUBE - 0.05; // embed 0.05 into the tube surface
        const band = new THREE.Mesh(boxGeo, accentMat);
        band.scale.set(0.95, 0.22, 1.15);
        band.position.set(0, CENTER_LIFT - Math.cos(a) * outerR, Math.sin(a) * outerR);
        band.rotation.x = -a;
        band.castShadow = true;
        group.add(band);
      }

      // Support pillars flanking the ring bottom (player passes between),
      // with red stripe bands and light caps. Bottoms embed below terrain.
      for (const sideSign of [-1, 1]) {
        const px = sideSign * 1.9;
        addBox(darkMat, 0.72, 3.4, 0.72, px, 1.45, 0);
        addBox(accentMat, 0.82, 0.28, 0.82, px, 0.85, 0);
        addBox(accentMat, 0.82, 0.28, 0.82, px, 1.95, 0);
        addBox(lightMat, 0.92, 0.24, 0.92, px, 3.27, 0);
      }

      // Pillar colliders (world space). The scripted path stays in the
      // side=0 plane, 1.9u from each pillar centre — clear of r+player
      // (0.6+0.55=1.15) at every point of the traversal.
      const sx = Math.cos(yaw);
      const sz = -Math.sin(yaw);
      const colliders = [-1, 1].map((sideSign) => ({
        x: x + sx * sideSign * 1.9,
        z: z + sz * sideSign * 1.9,
        r: 0.6,
        top: gy + 3.4,
      }));

      // Base platform: dark box + light top slab, top flush with the feet
      // height at the loop bottom (bottomY = gy + 0.18).
      addBox(darkMat, 4.6, 0.36, 3.4, 0, -0.02, 0);
      addBox(lightMat, 4.4, 0.08, 3.2, 0, 0.14, 0);
      // Checker strip at the front (entry side, local -Z): dark tiles
      // laid into the light slab.
      for (const tx of [-1.65, -0.55, 0.55, 1.65]) {
        addBox(darkMat, 1.0, 0.1, 0.8, tx, 0.14, -1.15);
      }

      // Collectible rings on the inner circle, world-space scene meshes.
      // Angle a from the bottom: pos = centre + f*RING_PATH_R*sin(a)
      //                              + up*(-RING_PATH_R*cos(a)).
      const rings = [];
      const baseYaw = yaw + Math.PI / 2; // hole axis along the side dir
      for (let k = 0; k < RING_COUNT; k++) {
        const a = (k / RING_COUNT) * Math.PI * 2;
        const along = RING_PATH_R * Math.sin(a);
        const rx = x + fx * along;
        const ry = centerY - RING_PATH_R * Math.cos(a);
        const rz = z + fz * along;
        const mesh = new THREE.Mesh(ringGeo, ringMat);
        mesh.position.set(rx, ry, rz);
        mesh.rotation.y = baseYaw;
        scene.add(mesh);
        rings.push({ x: rx, y: ry, z: rz, taken: false, mesh, baseYaw });
      }

      // ---- scripted run state ----
      let active = false;
      let disposed = false;
      let theta = 0;       // loop angle, 0 at the bottom
      let angVel = 0;      // rad/s for the current run
      let entrySpeed = 0;  // planar speed at trigger
      let runTime = 0;     // s accumulated by the current run (failsafe)
      // Last observed player XZ while inactive, for the segment-crossing
      // trigger (a boost-speed step can jump clean over the disc check).
      let prevX = null;
      let prevZ = null;
      // Exit point == trigger point, so a plain proximity check would
      // instantly retrigger at exit speed. Latch off on trigger/exit and
      // re-arm only once the player has left REARM_DIST of the centre.
      let armed = true;

      // Graceful release at the current path point (jump-out / timeout):
      // hand the player back their tangent velocity (planar part along f,
      // vy from the tangent's up component) so normal physics can carry
      // them clear instead of trapping them in the scripted circle.
      function releaseTangent(S) {
        active = false;
        armed = false;
        runTime = 0;
        prevX = null;
        prevZ = null;
        const safeTheta = Number.isFinite(theta) ? theta : 0;
        const sinT = Math.sin(safeTheta);
        const cosT = Math.cos(safeTheta);
        let pathSpeed = angVel * PATH_R;
        if (!Number.isFinite(pathSpeed) || pathSpeed <= 0) pathSpeed = EXIT_MIN_SPEED;
        if (!S.vel) S.vel = { x: 0, z: 0 };
        S.pos.set(
          x + fx * PATH_R * sinT,
          centerY - PATH_R * cosT,
          z + fz * PATH_R * sinT,
        );
        S.vel.x = fx * cosT * pathSpeed;
        S.vel.z = fz * cosT * pathSpeed;
        S.vy = sinT * pathSpeed;
        S.grounded = false;
        S.spinning = false;
        S.roll = 0;
        S.facing = yaw;
        return true;
      }

      // Completed 360°: exit at the bottom launched forward along f. The
      // >= EXIT_MIN_SPEED burst (handled frame, normal physics skipped)
      // carries the player between the pillars and clear of their
      // colliders instead of being cancelled by a push-out.
      function finishLoop(S) {
        active = false;
        armed = false;
        runTime = 0;
        prevX = null;
        prevZ = null;
        const exitSpeed = Math.max(
          Number.isFinite(entrySpeed) ? entrySpeed : EXIT_MIN_SPEED,
          EXIT_MIN_SPEED,
        );
        if (!S.vel) S.vel = { x: 0, z: 0 };
        S.pos.set(x, bottomY, z);
        S.vel.x = fx * exitSpeed;
        S.vel.z = fz * exitSpeed;
        S.vy = 0;
        S.grounded = true;
        S.spinning = false;
        S.roll = 0;
        S.facing = yaw;
        if (S.events) {
          S.events.push({ type: 'burst', x, y: S.pos.y + 1.2, z, color: GOLD, n: 20 });
          S.events.push({ type: 'sound', name: 'dash' });
        }
        return true;
      }

      function update(dt, S) {
        if (disposed || !S || !S.pos) return false;
        const stepDt = (Number.isFinite(dt) && dt > 0) ? dt : 0;

        // Spin rings every frame (cheap), whether or not a run is active.
        for (const ring of rings) {
          if (ring.mesh) ring.mesh.rotation.y += stepDt * 2;
        }

        const wasActive = active;
        if (!active) {
          const dx = S.pos.x - x;
          const dz = S.pos.z - z;
          const dist = Math.hypot(dx, dz);
          // Track the previous observed position every inactive frame
          // (before any early return) for the segment-crossing check.
          const px = prevX;
          const pz = prevZ;
          if (Number.isFinite(S.pos.x) && Number.isFinite(S.pos.z)) {
            prevX = S.pos.x;
            prevZ = S.pos.z;
          } else {
            prevX = null;
            prevZ = null;
          }
          if (dist > REARM_DIST) armed = true;
          if (!Number.isFinite(dist)) return false;
          if (!armed || !S.grounded) return false;
          const vx = S.vel ? S.vel.x : 0;
          const vz = S.vel ? S.vel.z : 0;
          const speed = Math.hypot(vx, vz);
          if (!Number.isFinite(speed) || speed <= MIN_ENTRY_SPEED) return false;
          // Entry: inside the trigger disc, OR the previous->current
          // segment passed within SEGMENT_TRIGGER_DIST of the entry
          // point (a fast/hitched step must not tunnel past the disc
          // and then collide with the pillars instead of looping).
          let segDist = Infinity;
          if (
            px !== null && pz !== null
            && Number.isFinite(px) && Number.isFinite(pz)
          ) {
            segDist = segmentPointDist(px, pz, S.pos.x, S.pos.z, x, z);
          }
          if (dist >= TRIGGER_DIST && segDist >= SEGMENT_TRIGGER_DIST) return false;
          if ((vx * fx + vz * fz) / speed <= MIN_DOT) return false;

          entrySpeed = speed;
          angVel = clamp(entrySpeed / R, MIN_ANG_VEL, MAX_ANG_VEL);
          theta = 0;
          runTime = 0;
          active = true;
          armed = false;
          // Fall through: handled from this frame on.
        }

        // Scripted circle.
        // Offset = f*PATH_R*sin(θ) + up*(-PATH_R*cos(θ)); at θ=0 the feet
        // are at the bottom (derivative +f), at θ=2π back at the bottom.
        runTime += stepDt;
        theta += angVel * stepDt;

        // A completed 360° wins over jump-out/timeout on the same frame:
        // the handled exit frame + forward burst velocity carries the
        // player clear of the pillar colliders (a jump press exactly at
        // exit must not cancel it into a push-out loop).
        if (theta >= Math.PI * 2) return finishLoop(S);

        // Jump-out: never trap the player in the circle against input.
        // Only a run already active at frame start can bail (the trigger
        // frame itself carries no real jump edge); handled this frame.
        if (wasActive && S.jumpPressed) return releaseTangent(S);

        // Failsafe: no run may exceed MAX_LOOP_TIME, whatever happens
        // to angVel/dt along the way.
        if (runTime >= MAX_LOOP_TIME - 1e-9) return releaseTangent(S);

        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        S.pos.set(
          x + fx * PATH_R * sinT,
          centerY - PATH_R * cosT,
          z + fz * PATH_R * sinT,
        );
        // Scripted pos owns the motion (vy held 0 per contract); planar
        // vel is kept at path speed along f, which matches the entry and
        // exit tangents. Normal physics is skipped while handled.
        const pathSpeed = angVel * PATH_R;
        if (!S.vel) S.vel = { x: 0, z: 0 };
        S.vel.x = fx * pathSpeed;
        S.vel.z = fz * pathSpeed;
        S.vy = 0;
        S.grounded = true;
        S.spinning = true;
        S.roll = 0;
        S.facing = yaw;
        return true;
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        active = false;
        if (group.parent) group.parent.remove(group);
        else scene.remove(group);
        for (const ring of rings) {
          if (ring.mesh && ring.mesh.parent) ring.mesh.parent.remove(ring.mesh);
        }
      }

      return {
        id: 'loop',
        displayName: 'LOOP-THE-LOOP',
        labelY: heightAt(x, z) + 14.5,
        group,
        // Manager tick gate exemption while a loop run is active.
        get scripted() { return active; },
        center: { x, z },
        radius: INSTANCE_RADIUS,
        colliders,
        rings,
        chunkKey,
        update,
        dispose,
      };
    }

    return { spawn, disposeShared };
  },
};
