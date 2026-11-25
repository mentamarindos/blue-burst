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

  if (endless) {
    const moreRings = ringPositions.map((p) => ({ x: p.x + VIEW_W, y: p.y }));
    const moreEnemies = enemySpawns.map((e) => ({ ...e, x: e.x + VIEW_W }));
    for (const p of moreRings) ringPositions.push(p);
    for (const e of moreEnemies) enemySpawns.push(e);
  }

  // --- parallax backdrop: two flat quads behind everything ---
  const bgW = endless ? VIEW_W * 2 : VIEW_W;
  const b = builder();
  b.quad(0, 0, bgW, VIEW_H, 0x0b1226, -4);
  b.quad(0, 280, bgW, VIEW_H - 280, 0x1a2b52, -3);
  const bgGeo = b.build();
  const bgMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    toneMapped: false,
    depthWrite: false,
  });
  const bgMesh = new THREE.Mesh(bgGeo, bgMat);
  bgMesh.renderOrder = -10;
  group.add(bgMesh);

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
    group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
    });
    terrainMat.dispose();
    bgMat.dispose();
    group.clear();
  };

  return {
    solids,
    spawn,
    goal,
    spikes,
    ringPositions,
    enemySpawns,
    checkpoints,
    group,
    scroll,
    endless,
    dispose,
  };
}
