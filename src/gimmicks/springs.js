// Springs, pinball bumpers & a dash panel: one padded cluster per spawn.
// Follows the shared gimmick contract (see task spec / corkscrew.js):
// default export { id, create(scene) -> { spawn(x,z,yaw,chunkKey), disposeShared() } }
// and instances { id, group, center, radius, rings, update(dt,S), dispose() }.
// Local +Z (after the group Y-rotation by yaw) is forward: (sin yaw, 0, cos yaw).
import * as THREE from 'three';
import { heightAt } from '../heightfield.js';

const RADIUS = 13;

// Spring pad.
const SPRING_VY = 17.5;
const SPRING_TRIGGER_R = 1.25;
const SPRING_COOLDOWN = 0.35;
const SPRING_SQUASH_TIME = 0.18;
const SPRING_TOP_LIFT = 0.5; // padTopY = groundY + 0.5 (approx. visual top 0.53)

// Pinball bumper.
const BUMPER_TRIGGER_R = 1.35;
// 0.6s (not 0.3s): the two side bumpers are 6.2m apart, so a ping-pong
// leg between their trigger discs is ~3.5m — at the 17m/s minimum reflect
// speed that is a ~0.41s round trip. A 0.3s cooldown had expired by the
// return leg and the player oscillated forever; 0.6s suppresses the
// return hit, and with no bumper collider the player ghosts through the
// cooled bumper and escapes. A->B chains on other bumpers still work.
const BUMPER_COOLDOWN = 0.6;
const BUMPER_MIN_SPEED = 17;
const BUMPER_VY = 5.5;
const BUMPER_SCORE = 50;
const BUMPER_HEAD_LIFT = 1.35; // head centre above its ground point

// Dash panel.
const DASH_TRIGGER_R = 1.9;
const DASH_COOLDOWN = 0.8;
const DASH_SPEED = 33;
const DASH_SPIN_TIME = 0.4; // how long the dash keeps the spin-ball visual up

// Swept (segment) trigger check: a player position is compared against
// the segment from its previous update position. Legit substep travel is
// at most ~1.3m (52m/s boost at the largest 0.025s substep), so segments
// longer than this are treated as teleports/scripted moves and ignored
// (point-dist check still applies on that call).
const SEGMENT_MAX_LEN = 3;

// Local layout (x = lateral, z = forward), metres from the cluster centre.
// Trigger discs (spring 1.25 + bumper 1.35, dash 1.9) never overlap.
const SPRING_LOCALS = [
  { lx: -2.7, lz: -1.6 },
  { lx: 2.7, lz: -1.6 },
];
const BUMPER_LOCALS = [
  { lx: 0, lz: 2.4 },
  { lx: -3.1, lz: 4.8 },
  { lx: 3.1, lz: 4.8 },
];
const DASH_LOCAL = { lx: 0, lz: -5.4 };

const YELLOW = 0xffd23f;
const ORANGE = 0xff7a1a;
const CYAN = 0x35e0ff;
const GOLD = 0xffc933;

function finiteOr(v, fallback) {
  return Number.isFinite(v) ? v : fallback;
}

// NaN is falsy (caught by `|| 0` at old call sites) but Infinity is not:
// a non-finite velocity component must never reach a reflect/nudge.
function finiteVel(v) {
  return Number.isFinite(v) ? v : 0;
}

export default {
  id: 'springs',

  create(scene) {
    // ---- shared geometry/materials (disposed only in disposeShared) ----
    const springBaseGeo = new THREE.CylinderGeometry(0.85, 0.85, 0.35, 20);
    const springTopGeo = new THREE.CylinderGeometry(0.95, 0.95, 0.18, 20);
    const bumperPoleGeo = new THREE.CylinderGeometry(0.18, 0.24, 1.1, 12);
    const bumperHeadGeo = new THREE.SphereGeometry(0.62, 18, 14);
    const dashPanelGeo = new THREE.BoxGeometry(3.4, 0.12, 2.2);
    const chevronBarGeo = new THREE.BoxGeometry(1.15, 0.07, 0.32);
    const ringGeo = new THREE.TorusGeometry(0.42, 0.13, 8, 18);

    const springRedMat = new THREE.MeshLambertMaterial({
      color: 0xd92b2b,
    });
    const springYellowMat = new THREE.MeshLambertMaterial({
      color: YELLOW, emissive: 0x7a5200, emissiveIntensity: 0.35,
    });
    const bumperPoleMat = new THREE.MeshStandardMaterial({
      color: 0x39404a, roughness: 0.55, metalness: 0.45,
    });
    const bumperHeadMat = new THREE.MeshStandardMaterial({
      color: ORANGE, emissive: 0xff5a00, emissiveIntensity: 1.6, roughness: 0.35, metalness: 0.1,
    });
    const dashYellowMat = new THREE.MeshLambertMaterial({
      color: 0xffc21c, emissive: 0x6b4a00, emissiveIntensity: 0.4,
    });
    const dashDarkMat = new THREE.MeshLambertMaterial({
      color: 0x23262b,
    });
    const ringMat = new THREE.MeshStandardMaterial({
      color: GOLD, emissive: 0x8a5a00, emissiveIntensity: 0.55, metalness: 0.65, roughness: 0.3,
    });

    const sharedGeos = [
      springBaseGeo, springTopGeo, bumperPoleGeo, bumperHeadGeo, dashPanelGeo, chevronBarGeo, ringGeo,
    ];
    const sharedMats = [
      springRedMat, springYellowMat, bumperPoleMat, bumperHeadMat, dashYellowMat, dashDarkMat, ringMat,
    ];

    let sharedDisposed = false;
    function disposeShared() {
      if (sharedDisposed) return;
      sharedDisposed = true;
      for (const g of sharedGeos) g.dispose();
      for (const m of sharedMats) m.dispose();
    }

    function spawn(xIn, zIn, yawIn, chunkKey) {
      const x = finiteOr(xIn, 0);
      const z = finiteOr(zIn, 0);
      const yaw = finiteOr(yawIn, 0);
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      const sx = Math.cos(yaw); // local +X in world
      const sz = -Math.sin(yaw);

      const centerY = heightAt(x, z);
      const group = new THREE.Group();
      group.position.set(x, centerY, z);
      group.rotation.y = yaw;
      if (scene) scene.add(group);

      // Local (lx,lz) -> world point on the terrain + its offset from the
      // group origin's height, so children sit on their own ground point.
      function localPoint(lx, lz) {
        const wx = x + sx * lx + fx * lz;
        const wz = z + sz * lx + fz * lz;
        const groundY = heightAt(wx, wz);
        return { x: wx, z: wz, groundY, localY: groundY - centerY };
      }

      function addMesh(parent, geo, mat, lx, ly, lz) {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.position.set(lx, ly, lz);
        mesh.castShadow = true;
        parent.add(mesh);
        return mesh;
      }

      // ---- spring pads ----
      const springs = SPRING_LOCALS.map((def) => {
        const p = localPoint(def.lx, def.lz);
        const base = addMesh(group, springBaseGeo, springRedMat, def.lx, p.localY + 0.175, def.lz);
        base.receiveShadow = true;
        const discBottomY = p.localY + 0.35;
        const disc = addMesh(group, springTopGeo, springYellowMat, def.lx, discBottomY + 0.09, def.lz);
        disc.receiveShadow = true;
        return {
          x: p.x,
          z: p.z,
          groundY: p.groundY,
          topY: p.groundY + SPRING_TOP_LIFT,
          disc,
          discBottomY,
          animT: 1, // seconds since trigger; > squash window = at rest
          cooldown: 0,
        };
      });

      // ---- pinball bumpers ----
      const bumpers = BUMPER_LOCALS.map((def, i) => {
        const p = localPoint(def.lx, def.lz);
        addMesh(group, bumperPoleGeo, bumperPoleMat, def.lx, p.localY + 0.55, def.lz);
        const head = addMesh(group, bumperHeadGeo, bumperHeadMat, def.lx, p.localY + BUMPER_HEAD_LIFT, def.lz);
        return {
          x: p.x,
          z: p.z,
          groundY: p.groundY,
          y: p.groundY + BUMPER_HEAD_LIFT, // head centre world Y
          head,
          phase: i * 1.3,
          cooldown: 0,
        };
      });

      // ---- dash panel (group yaw orients it; local +Z is the boost dir) ----
      const dashPoint = localPoint(DASH_LOCAL.lx, DASH_LOCAL.lz);
      const dashGroup = new THREE.Group();
      dashGroup.position.set(DASH_LOCAL.lx, dashPoint.localY, DASH_LOCAL.lz);
      group.add(dashGroup);
      const panel = addMesh(dashGroup, dashPanelGeo, dashYellowMat, 0, 0.06, 0);
      panel.receiveShadow = true;
      // 3 chevrons pointing forward (+Z), each two angled dark bars.
      for (let i = 0; i < 3; i++) {
        const cz = -0.65 + i * 0.65;
        for (const side of [-1, 1]) {
          const bar = addMesh(dashGroup, chevronBarGeo, dashDarkMat, side * 0.42, 0.155, cz);
          bar.rotation.y = side * 0.56;
        }
      }
      const dash = { x: dashPoint.x, z: dashPoint.z, groundY: dashPoint.groundY, group: dashGroup };

      // ---- rings: world-space meshes in the scene (mesh.position == stored
      // {x,y,z}), same convention as corkscrew.js. ----
      const rings = [];
      function addRing(wx, wy, wz) {
        const mesh = new THREE.Mesh(ringGeo, ringMat);
        mesh.position.set(wx, wy, wz);
        mesh.rotation.y = yaw;
        mesh.castShadow = true;
        if (scene) scene.add(mesh);
        rings.push({ x: wx, y: wy, z: wz, taken: false, mesh });
      }

      // Arc of 6 over/between the springs: parabola (sin) peak midway.
      const [springA, springB] = SPRING_LOCALS;
      for (let i = 0; i < 6; i++) {
        const t = i / 5;
        const lx = springA.lx + (springB.lx - springA.lx) * t;
        const lz = springA.lz + (springB.lz - springA.lz) * t;
        const p = localPoint(lx, lz);
        addRing(p.x, p.groundY + 1.25 + Math.sin(t * Math.PI) * 2.3, p.z);
      }

      // Line of 5 in front of the dash panel, trailing forward (+Z local).
      for (let i = 0; i < 5; i++) {
        const p = localPoint(0, -3.4 + i * 1.7);
        addRing(p.x, p.groundY + 1.15, p.z);
      }

      // ---- per-instance state ----
      let disposed = false;
      let time = 0;
      let dashCooldown = 0;
      let dashSpinT = 0; // >0 while this panel's spin visual should show
      let lastX = 0; // player pos at the previous update() (swept triggers)
      let lastZ = 0;
      let hasLast = false;

      function applySpringSquash() {
        for (const s of springs) {
          const t = Math.min(1, Math.max(0, s.animT / SPRING_SQUASH_TIME));
          const curve = t * t * (3 - 2 * t); // smoothstep recovery
          const sy = 0.35 + 0.65 * curve;
          const bulge = 1 + 0.22 * (1 - curve);
          s.disc.scale.set(bulge, sy, bulge);
          // Keep the disc's bottom face planted on the base while squashing.
          s.disc.position.y = s.discBottomY + 0.09 * sy;
        }
      }

      function update(dt, S) {
        if (disposed) return false;
        const step = Number.isFinite(dt) && dt > 0 ? dt : 0;
        time += step;

        // Cooldowns tick down and squash timers advance every call.
        for (const s of springs) {
          s.cooldown = Math.max(0, s.cooldown - step);
          s.animT += step;
        }
        for (const b of bumpers) b.cooldown = Math.max(0, b.cooldown - step);
        dashCooldown = Math.max(0, dashCooldown - step);

        // Bumper glow pulse + taken-ring hide + slow ring spin.
        for (const b of bumpers) {
          const s = 1 + 0.14 * Math.sin(time * 5 + b.phase);
          b.head.scale.set(s, s, s);
        }
        for (const ring of rings) {
          if (ring.taken) {
            if (ring.mesh) ring.mesh.visible = false;
          } else if (ring.mesh) {
            ring.mesh.rotation.y += step * 2;
          }
        }

        if (!S || !S.pos) {
          hasLast = false;
          applySpringSquash();
          return false;
        }
        if (!S.vel || typeof S.vel !== 'object') S.vel = { x: 0, z: 0 };
        if (!Array.isArray(S.events)) S.events = [];

        const px = S.pos.x;
        const py = S.pos.y;
        const pz = S.pos.z;
        // A non-finite position (e.g. poisoned upstream) must not trigger
        // anything: NaN comparisons are all false and would read as hits.
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
          hasLast = false;
          applySpringSquash();
          return false;
        }
        let handled = false;

        function facingDir() {
          if (Number.isFinite(S.facing)) return { x: Math.sin(S.facing), z: Math.cos(S.facing) };
          return { x: fx, z: fz }; // spawn yaw was finiteOr'd: always a unit vector
        }

        // True when the segment from the previous update position to the
        // current one passes within r of (cx, cz). Protects the small
        // trigger discs from tunnelling at boost speed with a coarse
        // substep; long segments (teleports/scripted moves) are ignored.
        function sweptHit(cx, cz, r) {
          if (!hasLast) return false;
          const abx = px - lastX;
          const abz = pz - lastZ;
          const len2 = abx * abx + abz * abz;
          if (!(len2 > 0) || len2 > SEGMENT_MAX_LEN * SEGMENT_MAX_LEN) return false;
          let t = ((cx - lastX) * abx + (cz - lastZ) * abz) / len2;
          t = Math.min(1, Math.max(0, t));
          const qx = lastX + abx * t;
          const qz = lastZ + abz * t;
          return Math.hypot(cx - qx, cz - qz) < r;
        }

        // Dash spin visual: held up (and re-asserted on a fresh per-step S)
        // for DASH_SPIN_TIME after a dash, then cleared — also cleared at
        // once if the player is pinned/stopped, instead of spinning in
        // place against an obstacle forever on a persistent S.
        if (dashSpinT > 0) {
          dashSpinT -= step;
          const spinSpeed = Math.hypot(finiteVel(S.vel.x), finiteVel(S.vel.z));
          if (dashSpinT > 0 && spinSpeed >= 2) {
            S.spinning = true;
          } else {
            dashSpinT = 0;
            S.spinning = false;
          }
        }

        // Springs: any grounded state (running or falling onto the pad),
        // any spin state — side entry at ground level launches too, as the
        // height window straddles the pad top on both sides.
        for (const s of springs) {
          if (s.cooldown > 0) continue;
          const dx = px - s.x;
          const dz = pz - s.z;
          if (Math.hypot(dx, dz) >= SPRING_TRIGGER_R && !sweptHit(s.x, s.z, SPRING_TRIGGER_R)) continue;
          if (!(py <= s.topY + 0.9 && py >= s.topY - 1.2)) continue;

          s.cooldown = SPRING_COOLDOWN;
          s.animT = 0;
          S.vy = SPRING_VY;
          S.grounded = false;
          // Keep planar velocity; only nudge a near-stationary player along.
          // Sanitise first so a non-finite component can never survive.
          let pvx = finiteVel(S.vel.x);
          let pvz = finiteVel(S.vel.z);
          if (Math.hypot(pvx, pvz) < 4) {
            const f = facingDir();
            pvx += f.x * 6;
            pvz += f.z * 6;
          }
          S.vel.x = pvx;
          S.vel.z = pvz;
          S.events.push({ type: 'sound', name: 'homing' });
          S.events.push({ type: 'burst', x: s.x, y: s.topY, z: s.z, color: YELLOW, n: 8 });
          handled = true;
          break;
        }

        // Bumpers: reflect away from the head at at least BUMPER_MIN_SPEED
        // (an incoming dash/boost speed above that is preserved), always
        // with an upward escape arc. This bumper alone then cools down
        // for BUMPER_COOLDOWN; other bumpers stay live for pinball chains.
        if (!handled) {
          for (const b of bumpers) {
            if (b.cooldown > 0) continue;
            const dx = px - b.x;
            const dz = pz - b.z;
            const dist = Math.hypot(dx, dz);
            if (dist >= BUMPER_TRIGGER_R && !sweptHit(b.x, b.z, BUMPER_TRIGGER_R)) continue;
            if (!(Math.abs(py + 0.9 - b.y) < 2.0)) continue;

            const pvx = finiteVel(S.vel.x);
            const pvz = finiteVel(S.vel.z);
            let dirX = dx;
            let dirZ = dz;
            let dirLen = dist;
            if (!(dirLen > 1e-4)) {
              // Player centre (almost) exactly on the bumper centre: the
              // offset vector is zero/degenerate. Fall back to facing,
              // then incoming velocity, then the cluster forward — all
              // unit vectors, so the reflect can never be NaN or zero.
              const f = facingDir();
              dirX = f.x;
              dirZ = f.z;
              dirLen = Math.hypot(dirX, dirZ);
              if (!(dirLen > 1e-4)) {
                const inSpeed = Math.hypot(pvx, pvz);
                if (inSpeed > 1e-4) {
                  dirX = pvx / inSpeed;
                  dirZ = pvz / inSpeed;
                  dirLen = 1;
                } else {
                  dirX = fx;
                  dirZ = fz;
                  dirLen = Math.hypot(dirX, dirZ);
                }
              }
            }
            if (!(dirLen > 1e-6) || !Number.isFinite(dirLen)) {
              dirX = fx;
              dirZ = fz;
              dirLen = 1;
            }
            dirX /= dirLen;
            dirZ /= dirLen;
            const speed = Math.max(Math.hypot(pvx, pvz), BUMPER_MIN_SPEED);
            b.cooldown = BUMPER_COOLDOWN;
            S.vel.x = dirX * speed;
            S.vel.z = dirZ * speed;
            S.vy = BUMPER_VY;
            S.grounded = false;
            S.facing = Math.atan2(dirX, dirZ);
            S.events.push({ type: 'sound', name: 'milestone' });
            S.events.push({ type: 'burst', x: b.x, y: b.y, z: b.z, color: ORANGE, n: 10 });
            S.events.push({ type: 'score', amount: BUMPER_SCORE });
            handled = true;
            break;
          }
        }

        // Dash panel: grounded only, boosts along the instance forward.
        // Point-dist check (disc is wide; no swept check needed). If an
        // obstacle sits right ahead, main's collider push-out stops the
        // player against it — unfixable in-module — but this cooldown
        // keeps the panel from re-firing every substep while pinned, and
        // the spin visual clears (above) instead of spinning in place.
        if (!handled && dashCooldown <= 0 && S.grounded) {
          const dx = px - dash.x;
          const dz = pz - dash.z;
          if (Math.hypot(dx, dz) < DASH_TRIGGER_R) {
            dashCooldown = DASH_COOLDOWN;
            S.vel.x = fx * DASH_SPEED;
            S.vel.z = fz * DASH_SPEED;
            S.spinning = true;
            dashSpinT = DASH_SPIN_TIME;
            S.facing = yaw;
            S.events.push({ type: 'sound', name: 'dash' });
            S.events.push({ type: 'burst', x: dash.x, y: dash.groundY + 0.5, z: dash.z, color: CYAN, n: 10 });
            handled = true;
          }
        }

        lastX = px;
        lastZ = pz;
        hasLast = true;
        applySpringSquash();
        return handled;
      }

      function dispose() {
        if (disposed) return;
        disposed = true;
        if (group.parent) group.parent.remove(group);
        else if (scene) scene.remove(group);
        for (const ring of rings) {
          if (ring.mesh && ring.mesh.parent) ring.mesh.parent.remove(ring.mesh);
        }
      }

      return {
        id: 'springs',
        displayName: 'SPRINGS & BUMPERS',
        labelY: heightAt(x, z) + 4.5,
        group,
        center: { x, z },
        radius: RADIUS,
        rings,
        chunkKey,
        springs,
        bumpers,
        dash,
        update,
        dispose,
      };
    }

    return { spawn, disposeShared };
  },
};
