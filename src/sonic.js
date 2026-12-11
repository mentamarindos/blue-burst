// Stylized low-poly Sonic built entirely from three.js primitives.
// Facing +Z (muzzle toward +Z, quills sweep toward -Z).
// Group origin is at the feet (ground point under the shoes).
import * as THREE from 'three';

// Planar speed the run cycle is tuned for (game.js: run 21, boost 38).
const TOP_SPEED = 52;
// Hip height doubles as the effective leg length: a hip swing of ±amp sweeps
// the foot about HIP_HEIGHT * sin(amp) along the ground, which is what fixes
// the stride length (and so the cadence that keeps the shoes planted).
const HIP_HEIGHT = 0.86;
const MAX_LEAN = 0.55; // rad, hard cap on forward body lean

export function createSonic() {
  // ---- Materials ---------------------------------------------------------
  const matBlue = new THREE.MeshLambertMaterial({
    color: 0x2456e0, flatShading: true,
  });
  const matTan = new THREE.MeshLambertMaterial({
    color: 0xf2c184, flatShading: true,
  });
  const matWhite = new THREE.MeshLambertMaterial({
    color: 0xffffff, flatShading: true,
  });
  const matRed = new THREE.MeshLambertMaterial({
    color: 0xd7263d, flatShading: true,
  });
  const matBlack = new THREE.MeshLambertMaterial({
    color: 0x111111, flatShading: true,
  });

  // ---- Small builders ----------------------------------------------------
  function mesh(geometry, material, name, x = 0, y = 0, z = 0) {
    const m = new THREE.Mesh(geometry, material);
    m.name = name;
    m.position.set(x, y, z);
    return m;
  }

  // Unit sphere scaled by radii (rx, ry, rz).
  function ellipsoid(rx, ry, rz, material, name, x, y, z, wSeg = 10, hSeg = 8) {
    const m = mesh(new THREE.SphereGeometry(1, wSeg, hSeg), material, name, x, y, z);
    m.scale.set(rx, ry, rz);
    return m;
  }

  // Cylinder hanging down from its pivot: geometry translated so the top
  // (shoulder/hip) is at the group origin and rotation swings the free end.
  function limb(radius, length, material, name) {
    const geo = new THREE.CylinderGeometry(radius, radius * 0.92, length, 7);
    geo.translate(0, -length / 2, 0);
    return mesh(geo, material, name);
  }

  // Cone whose base sits at the origin and tip points along `direction`.
  function coneAlong(radius, length, material, name, position, direction, radialSeg = 7) {
    const geo = new THREE.ConeGeometry(radius, length, radialSeg);
    geo.translate(0, length / 2, 0); // base at origin, tip at +Y*length
    const m = mesh(geo, material, name, position[0], position[1], position[2]);
    const dir = new THREE.Vector3(direction[0], direction[1], direction[2]).normalize();
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    return m;
  }

  // ---- Hierarchy: root (feet origin) -> body -> parts --------------------
  const root = new THREE.Group();
  root.name = 'sonic';

  const body = new THREE.Group();
  body.name = 'sonicBody';
  root.add(body);

  // Hips / torso / belly — slim athletic proportions (narrow torso, longer legs).
  body.add(ellipsoid(0.26, 0.20, 0.24, matBlue, 'hips', 0, 0.86, 0));
  body.add(ellipsoid(0.285, 0.46, 0.26, matBlue, 'torso', 0, 1.10, 0, 12, 9));
  body.add(ellipsoid(0.19, 0.32, 0.13, matTan, 'belly', 0, 1.06, 0.15));

  // ---- Head --------------------------------------------------------------
  const head = new THREE.Group();
  head.name = 'head';
  head.position.set(0, 1.52, 0);
  body.add(head);

  head.add(ellipsoid(0.29, 0.295, 0.29, matBlue, 'headMesh', 0, 0, 0, 12, 9));
  head.add(ellipsoid(0.22, 0.14, 0.16, matTan, 'muzzle', 0, -0.07, 0.20));
  head.add(ellipsoid(0.065, 0.05, 0.05, matBlack, 'nose', 0, 0.03, 0.34));

  // side: +1 = character's left (+X when facing +Z), -1 = right.
  for (const side of [1, -1]) {
    const suffix = side > 0 ? 'L' : 'R';

    // Tall white eye + black pupil (front-bottom) + tiny highlight.
    const eye = ellipsoid(0.075, 0.17, 0.045, matWhite, `eye${suffix}`, side * 0.095, 0.12, 0.225, 10, 8);
    eye.rotation.set(0, side * 0.28, -side * 0.10);
    head.add(eye);

    const pupil = ellipsoid(0.038, 0.065, 0.025, matBlack, `pupil${suffix}`, side * 0.095, 0.04, 0.27, 8, 6);
    pupil.rotation.set(0, side * 0.28, -side * 0.10);
    head.add(pupil);

    head.add(ellipsoid(0.014, 0.02, 0.011, matWhite, `eyeHighlight${suffix}`, side * 0.082, 0.075, 0.292, 6, 5));

    // Ear: blue cone tilted outward, smaller tan inner cone toward +Z.
    const ear = new THREE.Group();
    ear.name = `ear${suffix}`;
    ear.position.set(side * 0.16, 0.24, -0.02);
    ear.rotation.set(-0.08, 0, -side * 0.35); // tip leans outboard
    const outerGeo = new THREE.ConeGeometry(0.09, 0.28, 7);
    outerGeo.translate(0, 0.14, 0);
    ear.add(mesh(outerGeo, matBlue, `earOuter${suffix}`));
    const innerGeo = new THREE.ConeGeometry(0.045, 0.17, 7);
    innerGeo.translate(0, 0.085, 0);
    const inner = mesh(innerGeo, matTan, `earInner${suffix}`, 0, 0.03, 0.06);
    inner.scale.set(1, 1, 0.5);
    ear.add(inner);
    head.add(ear);
  }

  // Six quills sweeping back/down (-Z). Longest is top-center.
  const quillDefs = [
    { p: [0, 0.18, -0.13], d: [0, 0.38, -1], len: 0.84, r: 0.095 },        // top-center (longest)
    { p: [0.14, 0.23, -0.11], d: [0.38, 0.28, -1], len: 0.74, r: 0.09 },  // upper L
    { p: [-0.14, 0.23, -0.11], d: [-0.38, 0.28, -1], len: 0.74, r: 0.09 },// upper R
    { p: [0.23, 0.07, -0.10], d: [0.9, -0.02, -0.85], len: 0.66, r: 0.082 },// mid L
    { p: [-0.23, 0.07, -0.10], d: [-0.9, -0.02, -0.85], len: 0.66, r: 0.082 },// mid R
    { p: [0, -0.02, -0.21], d: [0, -0.5, -1], len: 0.62, r: 0.08 },      // lower center
  ];
  quillDefs.forEach((q, i) => {
    head.add(coneAlong(q.r, q.len, matBlue, `quill${i}`, q.p, q.d, 7));
  });

  // ---- Arms & legs ---------------------------------------------------------
  const arms = {};
  const legs = {};

  for (const side of [1, -1]) {
    const suffix = side > 0 ? 'L' : 'R';

    // Arm: shoulder pivot at torso side, glove group at the end of the upper arm.
    const shoulder = new THREE.Group();
    shoulder.name = `shoulder${suffix}`;
    shoulder.position.set(side * 0.30, 1.34, 0);
    shoulder.add(ellipsoid(0.085, 0.085, 0.085, matBlue, `shoulderBall${suffix}`, 0, 0, 0, 10, 8));
    shoulder.add(limb(0.055, 0.36, matTan, `upperArm${suffix}`));

    const glove = new THREE.Group();
    glove.name = `glove${suffix}`;
    glove.position.set(0, -0.36, 0);
    // White cuff at the wrist, white glove sphere below it.
    glove.add(mesh(new THREE.CylinderGeometry(0.075, 0.085, 0.12, 7), matWhite, `cuff${suffix}`, 0, 0.03, 0));
    glove.add(ellipsoid(0.10, 0.13, 0.10, matWhite, `gloveMesh${suffix}`, 0, -0.12, 0.01, 10, 8));
    shoulder.add(glove);
    body.add(shoulder);
    arms[suffix] = { shoulder, glove };

    // Leg: hip pivot, blue leg, shoe group (sock + red shoe) at the end.
    // Hip at y0.86; shoe group at local y-0.74 puts the sole at ~y0.00.
    const hip = new THREE.Group();
    hip.name = `hip${suffix}`;
    hip.position.set(side * 0.13, 0.86, 0);
    hip.add(ellipsoid(0.09, 0.09, 0.09, matBlue, `hipBall${suffix}`, 0, 0, 0, 10, 8));
    hip.add(limb(0.058, 0.48, matBlue, `leg${suffix}`));

    const shoe = new THREE.Group();
    shoe.name = `shoe${suffix}`;
    shoe.position.set(0, -0.74, 0.02);
    // White sock bridging leg end into the shoe.
    shoe.add(mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.26, 7), matWhite, `sock${suffix}`, 0, 0.10, 0));
    // Red shoe body, toe toward +Z.
    shoe.add(ellipsoid(0.115, 0.095, 0.32, matRed, `shoeMesh${suffix}`, 0, 0, 0.08, 10, 8));
    // White sole rim under the shoe.
    shoe.add(ellipsoid(0.11, 0.04, 0.30, matWhite, `shoeSole${suffix}`, 0, -0.08, 0.08, 10, 8));
    // White band (torus in XY plane = around the shoe's long Z axis, squashed to ellipse).
    const stripe = mesh(new THREE.TorusGeometry(0.105, 0.026, 6, 14), matWhite, `shoeStripe${suffix}`, 0, 0, 0.15);
    stripe.scale.set(1, 0.78, 1);
    shoe.add(stripe);

    hip.add(shoe);
    body.add(hip);
    legs[suffix] = { hip, shoe };
  }

  // Rest pose so the model reads correctly before the first update().
  arms.L.shoulder.rotation.z = 0.18;
  arms.R.shoulder.rotation.z = -0.18;
  arms.L.glove.rotation.x = -0.25;
  arms.R.glove.rotation.x = -0.25;
  legs.L.hip.rotation.z = 0.06;
  legs.R.hip.rotation.z = -0.06;

  // ---- Spin ball -----------------------------------------------------------
  const spinBall = new THREE.Group();
  spinBall.name = 'spinBall';
  spinBall.position.set(0, 0.52, 0);
  spinBall.visible = false;
  root.add(spinBall);

  const spinGroup = new THREE.Group();
  spinGroup.name = 'spinGroup';
  spinBall.add(spinGroup);
  spinGroup.add(ellipsoid(0.46, 0.46, 0.46, matBlue, 'spinSphere', 0, 0, 0, 12, 9));

  // Rings in the YZ plane (axis X, the spin axis): one red equator band
  // plus two white bands offset along X for a blur/spiral read.
  const ringDefs = [
    { x: 0, r: 0.46, tube: 0.04, mat: matRed, name: 'spinRingRed' },
    { x: 0.16, r: Math.sqrt(0.46 * 0.46 - 0.16 * 0.16), tube: 0.025, mat: matWhite, name: 'spinRingWhiteL' },
    { x: -0.16, r: Math.sqrt(0.46 * 0.46 - 0.16 * 0.16), tube: 0.025, mat: matWhite, name: 'spinRingWhiteR' },
  ];
  for (const ring of ringDefs) {
    const m = mesh(new THREE.TorusGeometry(ring.r, ring.tube, 6, 18), ring.mat, ring.name, ring.x, 0, 0);
    m.rotation.y = Math.PI / 2;
    spinGroup.add(m);
  }

  // Shadows on main body parts (including the initially-hidden spin ball).
  // Tiny detail meshes skip castShadow to cut shadow-pass draw calls.
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.castShadow = !(
      obj.name.includes('pupil') ||
      obj.name.includes('eyeHighlight') ||
      obj.name.includes('earInner') ||
      obj.name.includes('shoeStripe')
    );
  });

  // Joint handles for anything that wants them; the public API is below.
  root.userData.parts = { body, head, arms, legs, spinBall, spinGroup };

  // ---- Animation -----------------------------------------------------------
  let time = 0;       // total accumulated seconds (blink, breathing)
  let runPhase = 0;   // integrated stride phase (rad)
  let spinning = false;

  function setSpinningVisual(b) {
    spinning = !!b;
    body.visible = !spinning;
    spinBall.visible = spinning;
  }

  function update(dt, state) {
    const hasState = state !== null && typeof state === 'object';
    const step = Math.max(0, Number.isFinite(dt) ? dt : 0);
    const speed = THREE.MathUtils.clamp(hasState && Number.isFinite(state.speed) ? state.speed : 0, 0, 56);
    const grounded = !hasState || state.grounded === undefined ? true : !!state.grounded;
    const invulnerable = hasState ? !!state.invulnerable : false;
    const vy = hasState && Number.isFinite(state.vy) ? state.vy : 0;
    // State is authoritative per-frame when it carries the flag; the setter
    // above covers manual control between updates.
    if (hasState && typeof state.spinning === 'boolean') spinning = state.spinning;

    time += step;

    // Invulnerability blink at group level (cheap, applies to spin ball too).
    root.visible = !(invulnerable && (((time * 14) | 0) % 2 === 0));

    const speedNorm = THREE.MathUtils.clamp(speed / TOP_SPEED, 0, 1);

    // ---- Gait timing -------------------------------------------------------
    // Leg swing amplitude grows with speed; the shoes then travel
    // 2 * HIP_HEIGHT * sin(legAmp) per step, so one full runPhase turn (two
    // steps) covers 4 * HIP_HEIGHT * sin(legAmp) metres. Deriving the cadence
    // from that distance is what stops the feet sliding at top speed.
    const legAmp = 0.45 + 0.5 * speedNorm + 0.15 * speedNorm * speedNorm;
    const strideLength = 4 * HIP_HEIGHT * Math.sin(legAmp);
    const running = grounded && speed >= 0.5 && !spinning;
    const freq = running
      ? Math.max(
        (Math.PI * 2 * speed) / strideLength, // cadence that matches ground travel
        2.6 + 0.35 * speed                    // floor: short steps still step
      )
      : 0; // stride angular frequency (rad/s)
    if (running) runPhase += step * freq;

    // Spinning: hide the body, roll the ball around the lateral (X) axis.
    if (spinning) {
      setSpinningVisual(true);
      const spinSpeed = Math.max(speed, 10); // keep rolling even at low planar speed
      spinGroup.rotation.x += step * spinSpeed * 1.5; // top of ball rolls toward +Z (travel dir)
      spinBall.position.y = 0.52 + Math.abs(Math.sin(time * 9)) * 0.035;
      return;
    }
    body.visible = true;
    spinBall.visible = false;

    // ---- Target pose -----------------------------------------------------
    // Sign conventions (facing +Z):
    //  rotation.x > 0 tips +Y toward +Z (top leans forward) and swings a
    //  downward limb backward (-Z); rotation.x < 0 swings it forward (+Z).
    //  rotation.z > 0 moves a downward limb toward +X.
    let bob = 0;
    let lean = 0;
    let headPitch = 0;
    let headYaw = 0;
    let legLx = 0, legRx = 0, legLz = 0.06, legRz = -0.06;
    let armLx = 0, armRx = 0, armLz = 0.18, armRz = -0.18;
    let gloveLx = -0.25, gloveRx = -0.25;
    let shoeLx = 0, shoeRx = 0;

    const speedLean = THREE.MathUtils.clamp(speed * 0.0165, 0, MAX_LEAN);

    if (!grounded) {
      // Airborne: split-leg pose, arms thrown out, vy pitches the body.
      const vyLean = THREE.MathUtils.clamp(-vy * 0.01, -0.3, 0.3);
      lean = THREE.MathUtils.clamp(speedLean + vyLean, -0.3, MAX_LEAN);
      legLx = -0.85; legRx = 0.65; // front leg forward, back leg trailing
      legLz = 0.14; legRz = -0.14;
      armLx = -0.35; armRx = 0.28;
      armLz = 0.55; armRz = -0.55;
      gloveLx = -0.35; gloveRx = -0.35;
      shoeLx = 0.35; shoeRx = 0.45; // toes pointed
      bob = 0.03;
      headPitch = -vyLean * 0.6 - speedLean * 0.2;
    } else if (speed < 0.5) {
      // Idle: breathing bob, gentle arm sway, slow head look-around.
      bob = 0.01 + Math.sin(time * 2.0) * 0.015;
      lean = 0.02;
      armLx = Math.sin(time * 1.7) * 0.06;
      armRx = -armLx;
      armLz = 0.18 + Math.sin(time * 1.7) * 0.02;
      armRz = -armLz;
      headYaw = Math.sin(time * 0.45) * 0.10;
      headPitch = Math.sin(time * 1.3) * 0.03;
    } else {
      // Run cycle: legs opposite, arms counter-swing opposite the same-side leg.
      const s = Math.sin(runPhase);
      const armAmp = 0.35 + 0.55 * speedNorm; // up to 0.9 rad at top speed
      legLx = -s * legAmp; legRx = s * legAmp;
      armLx = s * armAmp; armRx = -s * armAmp;
      legLz = 0.07; legRz = -0.07;
      armLz = 0.20 + 0.12 * speedNorm; armRz = -armLz;
      gloveLx = -0.55 + s * 0.18; gloveRx = -0.55 - s * 0.18;
      // Ankles counter the body lean so shoes stay flatter; flex with stride.
      const ankleFlex = Math.cos(runPhase) * 0.18 * speedNorm;
      shoeLx = -speedLean * 0.55 + ankleFlex;
      shoeRx = -speedLean * 0.55 - ankleFlex;
      const speedFactor = THREE.MathUtils.clamp(speed / 18, 0, 1);
      bob = Math.abs(Math.sin(runPhase)) * 0.06 * speedFactor;
      lean = speedLean;
      headPitch = -speedLean * 0.35 + Math.sin(runPhase * 2) * 0.04 * speedNorm;
    }

    // ---- Damp every joint toward its target (no pops on transitions) -----
    // Inlined arithmetic: no per-frame closure/object allocation in update().
    // The spine/head keep a fixed rate (lean is a slow, steady target), but the
    // limbs track faster as cadence climbs: a fixed 12/s filter would flatten a
    // ~12 Hz stride into a frozen pose exactly where it must look fastest.
    const k = 1 - Math.exp(-12 * step);
    const kLimb = 1 - Math.exp(-(12 + (running ? 4 * freq : 0)) * step);

    body.position.y += (bob - body.position.y) * k;
    body.rotation.x += (lean - body.rotation.x) * k;
    head.rotation.x += (headPitch - head.rotation.x) * k;
    head.rotation.y += (headYaw - head.rotation.y) * k;

    legs.L.hip.rotation.x += (legLx - legs.L.hip.rotation.x) * kLimb;
    legs.L.hip.rotation.z += (legLz - legs.L.hip.rotation.z) * kLimb;
    legs.R.hip.rotation.x += (legRx - legs.R.hip.rotation.x) * kLimb;
    legs.R.hip.rotation.z += (legRz - legs.R.hip.rotation.z) * kLimb;
    legs.L.shoe.rotation.x += (shoeLx - legs.L.shoe.rotation.x) * kLimb;
    legs.R.shoe.rotation.x += (shoeRx - legs.R.shoe.rotation.x) * kLimb;

    arms.L.shoulder.rotation.x += (armLx - arms.L.shoulder.rotation.x) * kLimb;
    arms.L.shoulder.rotation.z += (armLz - arms.L.shoulder.rotation.z) * kLimb;
    arms.R.shoulder.rotation.x += (armRx - arms.R.shoulder.rotation.x) * kLimb;
    arms.R.shoulder.rotation.z += (armRz - arms.R.shoulder.rotation.z) * kLimb;
    arms.L.glove.rotation.x += (gloveLx - arms.L.glove.rotation.x) * kLimb;
    arms.R.glove.rotation.x += (gloveRx - arms.R.glove.rotation.x) * kLimb;
  }

  return { group: root, update, setSpinningVisual };
}
