// Static room: one merged vertex-coloured BufferGeometry for all terrain + one for parallax.
import * as THREE from 'three';
import { VIEW_W, VIEW_H, TILE } from './config.js';

const GRASS = 0x5ad84f;
const GRASS_DARK = 0x2f9c3a;
const DIRT = 0x8a5230;
const DIRT_DARK = 0x6b3d22;
const EDGE = 0x1a1330;
const SPIKE = 0xff2f55;
const SPIKE_LIGHT = 0xffe9a8;
const GOAL_FRAME = 0x0d2b45;
const GOAL_PANEL = 0x36e7ff;
const GOAL_TOP = 0xfff0a8;
const CP_MARK = 0x6fd0ff;

// Platform tops, all reachable from the ground / the previous platform (apex ~126px).
const PLATFORMS = [
  [250, 360, 120, 16],
  [430, 300, 110, 16],
  [600, 380, 140, 16],
  [760, 350, 110, 16],
];

function builder() {
  const pos = [];
  const col = [];
  const c = new THREE.Color();

  const tri = (ax, ay, bx, by, cx, cy, hex, z = 0) => {
    c.setHex(hex);
    pos.push(ax, ay, z, bx, by, z, cx, cy, z);
    for (let i = 0; i < 3; i++) col.push(c.r, c.g, c.b);
  };

  // Wound CCW in NDC (y down): top-left, bottom-left, bottom-right.
  const quad = (x, y, w, h, hex, z = 0) => {
    tri(x, y, x, y + h, x + w, y + h, hex, z);
    tri(x, y, x + w, y + h, x + w, y, hex, z);
  };

  const build = () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeBoundingSphere();
    return g;
  };

  return { tri, quad, build };
}

export function createLevel(scene, atlas, options = {}) {
  const endless = !!options.endless;
  const group = new THREE.Group();
  group.name = 'level';

  const solids = [];
  const scrollingSolids = [];
  const spikes = [];
  const ringPositions = [];
  const enemySpawns = [];
  const powerupSpawns = [];
  const checkpoints = [];
  const spawn = { x: 60, y: 390 };
  const goal = { x: 880, y: 380, w: 36, h: 80 };

  const t = builder();
  const addSolid = (x, y, w, h, scrollable = true) => {
    const s = { x, y, w, h };
    solids.push(s);
    if (scrollable) scrollingSolids.push(s);
  };

  // Grass-topped block: bright strip, dark strip, tiled dirt body.
  const block = (x, y, w, h) => {
    t.quad(x, y, w, Math.min(7, h), GRASS);
    if (h > 7) t.quad(x, y + 7, w, Math.min(4, h - 7), GRASS_DARK);
    const by = y + 11;
    const bh = h - 11;
    if (bh <= 0) return;
    for (let sx = x; sx < x + w; sx += TILE) {
      const sw = Math.min(TILE, x + w - sx);
      t.quad(sx, by, sw, bh, (Math.floor(sx / TILE) & 1) === 0 ? DIRT : DIRT_DARK);
    }
  };

  // --- ground (two copies in endless mode so the tread mill never runs out) ---
  addSolid(0, 460, VIEW_W, 80);
  block(0, 460, VIEW_W, 80);
  if (endless) {
    addSolid(VIEW_W, 460, VIEW_W, 80);
    block(VIEW_W, 460, VIEW_W, 80);
  }

  // --- bounds: left wall is fixed, right wall only in the finite room ---
  addSolid(-24, 0, 24, VIEW_H, false);
  if (!endless) {
    addSolid(VIEW_W, 0, 24, VIEW_H, false);
    t.quad(VIEW_W - 10, 0, 10, VIEW_H, EDGE);
  }
  addSolid(0, -12, VIEW_W, 12, false);
  if (!endless) t.quad(0, 0, 10, VIEW_H, EDGE);
  t.quad(0, 0, VIEW_W, 10, EDGE);

  // --- platforms ---
  for (const [x, y, w, h] of PLATFORMS) {
    addSolid(x, y, w, h);
    block(x, y, w, h);
    if (endless) {
      addSolid(x + VIEW_W, y, w, h);
      block(x + VIEW_W, y, w, h);
    }
  }

  // --- spikes (hazards, not solids) ---
  const spikeStrip = (x, y, w, h) => {
    spikes.push({ x, y, w, h });
    const n = Math.max(1, Math.round(w / 10));
    const step = w / n;
    for (let i = 0; i < n; i++) {
      const sx = x + i * step;
      t.tri(sx, y + h, sx + step * 0.5, y, sx + step, y + h, i & 1 ? SPIKE_LIGHT : SPIKE);
    }
  };
  spikeStrip(350, 452, 40, 8);
  spikeStrip(740, 452, 40, 8);
  if (endless) {
    spikeStrip(350 + VIEW_W, 452, 40, 8);
    spikeStrip(740 + VIEW_W, 452, 40, 8);
  }

  // --- goal & checkpoint only exist in the finite room ---
  if (!endless) {
    t.quad(goal.x, goal.y, goal.w, goal.h, GOAL_FRAME);
    t.quad(goal.x + 4, goal.y + 8, goal.w - 8, goal.h - 8, GOAL_PANEL);
    t.quad(goal.x, goal.y, goal.w, 6, GOAL_TOP);

    checkpoints.push(spawn, { x: 470, y: 400 });
    t.quad(462, 400, 5, 60, CP_MARK);
    t.quad(467, 402, 20, 12, CP_MARK);
  }

  // --- rings: arcs over the ground and every platform ---
  ringPositions.push(
    { x: 110, y: 412 }, { x: 140, y: 402 }, { x: 170, y: 412 },
    { x: 280, y: 336 }, { x: 310, y: 326 }, { x: 340, y: 336 },
    { x: 450, y: 276 }, { x: 475, y: 266 }, { x: 500, y: 276 },
    { x: 640, y: 356 }, { x: 670, y: 346 }, { x: 700, y: 356 },
    { x: 800, y: 326 }, { x: 830, y: 316 }
  );

  enemySpawns.push(
    { x: 190, y: 430, type: 'walker' },
    { x: 520, y: 420, type: 'jumper' },
    { x: 690, y: 430, type: 'firewalker' },
    { x: 810, y: 200, type: 'flying' }
  );

  // Power-ups: immunity, extra life, flight, ring magnet, speed.
  powerupSpawns.push(
    { x: 120, y: 420, type: 'speed' },
    { x: 390, y: 312, type: 'shield' },
    { x: 480, y: 252, type: 'life' },
    { x: 660, y: 332, type: 'fly' },
    { x: 820, y: 300, type: 'magnet' }
  );

  if (endless) {
    const moreRings = ringPositions.map((p) => ({ x: p.x + VIEW_W, y: p.y }));
    const moreEnemies = enemySpawns.map((e) => ({ ...e, x: e.x + VIEW_W }));
    const morePowerups = powerupSpawns.map((p) => ({ ...p, x: p.x + VIEW_W }));
    for (const p of moreRings) ringPositions.push(p);
    for (const e of moreEnemies) enemySpawns.push(e);
    for (const p of morePowerups) powerupSpawns.push(p);
  }

  // --- parallax backdrop: sky bands + scrolling clouds/hills/trees/bushes ---
  // Kept in its own group so level.scroll() does not move the background with
  // the treadmill; parallax speed is controlled separately by updateBackground().
  const bgGroup = new THREE.Group();
  bgGroup.name = 'background';
  scene.add(bgGroup);

  const bgW = VIEW_W * 2;
  const b = builder();
  b.quad(0, 0, bgW, VIEW_H, 0x0b1226, -6);
  b.quad(0, 170, bgW, 190, 0x16294b, -5);
  b.quad(0, 330, bgW, VIEW_H - 330, 0x244a6b, -4);
  const bgGeo = b.build();
  const bgMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    toneMapped: false,
    depthWrite: false,
  });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.renderOrder = -20;
  bgGroup.add(bgMesh);

  const BG_LAYERS = [];
  const makeLayer = (name, count, scale, baseY, spread, factor, order, z) => {
    const f = atlas.frame(name);
    const w = f.w * scale;
    const h = f.h * scale;
    const mesh = new THREE.InstancedMesh(atlas.geometry(name), atlas.material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.renderOrder = order;
    bgGroup.add(mesh);
    const items = [];
    for (let i = 0; i < count; i++) {
      items.push({
        x: (i / count) * spread + (i % 3) * 13,
        y: baseY + (i % 4) * 9,
        factor,
        w,
        h,
      });
    }
    BG_LAYERS.push({ mesh, items, spread: spread + w });
    return items;
  };

  makeLayer('bg_hill', 5, 2.5, 385, VIEW_W + 180, 0.12, -15, -3);
  makeLayer('bg_cloud', 7, 1.6, 45, VIEW_W + 160, 0.24, -14, -2.5);
  makeLayer('bg_tree', 9, 1.7, 405, VIEW_W + 120, 0.46, -13, -2);
  makeLayer('bg_bush', 11, 1.8, 442, VIEW_W + 100, 0.72, -12, -1);

  const sunItems = makeLayer('bg_sun', 1, 2.2, 60, VIEW_W, 0, -16, -3);
  sunItems[0].x = 820;
  sunItems[0].y = 60;

  const BG_DUMMY = new THREE.Object3D();
  const updateBackground = (progressDx, dt) => {
    const drift = 6 * dt;
    for (let l = 0; l < BG_LAYERS.length; l++) {
      const layer = BG_LAYERS[l];
      const items = layer.items;
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (it.factor > 0) {
          it.x -= progressDx * it.factor + drift;
          while (it.x < -it.w) it.x += layer.spread;
        }
        BG_DUMMY.position.set(it.x, it.y, -2);
        BG_DUMMY.scale.set(it.w, it.h, 1);
        BG_DUMMY.updateMatrix();
        layer.mesh.setMatrixAt(i, BG_DUMMY.matrix);
      }
      layer.mesh.instanceMatrix.needsUpdate = true;
    }
  };
  updateBackground(0, 0);

  const terrainMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    toneMapped: false,
    side: THREE.DoubleSide,
  });
  const terrainGeo = t.build();
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  group.add(terrainMesh);
  if (endless) {
    const terrainRepeat = new THREE.Mesh(terrainGeo, terrainMat);
    terrainRepeat.position.x = VIEW_W;
    group.add(terrainRepeat);
  }

  scene.add(group);

  // Scroll the whole treadmill left; wrap by one room width for seamless looping.
  // Returns the NET shift (positive = left) so entities can follow the same wrap.
  const scroll = (dx) => {
    if (!endless || !(dx > 0)) return 0;
    group.position.x -= dx;
    let wrap = 0;
    while (group.position.x <= -VIEW_W) {
      group.position.x += VIEW_W;
      wrap += VIEW_W;
    }
    const net = dx - wrap;
    for (let i = 0; i < scrollingSolids.length; i++) scrollingSolids[i].x -= net;
    for (let i = 0; i < spikes.length; i++) spikes[i].x -= net;
    return net;
  };

  const dispose = () => {
    scene.remove(group);
    scene.remove(bgGroup);
    group.traverse((o) => {
      if (o.geometry && o.geometry !== terrainGeo && o.geometry !== bgGeo) o.geometry.dispose();
    });
    bgGroup.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
    });
    terrainGeo.dispose();
    bgGeo.dispose();
    terrainMat.dispose();
    bgMat.dispose();
    group.clear();
    bgGroup.clear();
  };

  return {
    solids,
    spawn,
    goal,
    spikes,
    ringPositions,
    enemySpawns,
    powerupSpawns,
    checkpoints,
    group,
    scroll,
    updateBackground,
    endless,
    dispose,
  };
}
