// Shared sprite atlas: one texture, one material, one cached geometry per frame.
import * as THREE from 'three';
import atlasData from '../assets/atlas.json';

// Friendly names -> real frame names.
const ALIASES = {
  idle: 'hero_stand',
  hero: 'hero_stand',
  stand: 'hero_stand',
  run: 'hero_run_0',
  roll: 'hero_roll_0',
  ring: 'ring_0',
  walker: 'enemy_walker_0',
  jumper: 'enemy_jumper_0',
  firewalker: 'enemy_firewalker_0',
  firestand: 'enemy_firestand_0',
  flying: 'enemy_flying_0',
};

const { width: ATLAS_W, height: ATLAS_H, frames: FRAMES } = atlasData;

export async function loadAtlas() {
  const texture = await new THREE.TextureLoader().loadAsync(
    new URL('../assets/atlas.png', import.meta.url).href
  );
  texture.flipY = false;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.colorSpace = THREE.SRGBColorSpace;

  const material = new THREE.MeshBasicMaterial({
    map: texture,
    transparent: true,
    alphaTest: 0.01,
    depthWrite: false,
    // The ortho camera uses top=0/bottom=VIEW_H so world y grows down; that
    // mirrors triangle winding in window space, so sprites must be double-sided.
    side: THREE.DoubleSide,
  });
  material.toneMapped = false;

  const geometries = new Map();

  const resolve = (name) => {
    const key = ALIASES[name] ?? name;
    if (!FRAMES[key]) {
      throw new Error(
        `[atlas] unknown frame "${name}"` + (key !== name ? ` (alias -> "${key}")` : '')
      );
    }
    return key;
  };

  const frame = (name) => {
    const f = FRAMES[resolve(name)];
    return { x: f.x, y: f.y, w: f.w, h: f.h };
  };

  const makeGeometry = (key) => {
    const f = FRAMES[key];
    const g = new THREE.PlaneGeometry(1, 1);
    const u0 = f.x / ATLAS_W;
    const u1 = (f.x + f.w) / ATLAS_W;
    const v0 = f.y / ATLAS_H;
    const v1 = (f.y + f.h) / ATLAS_H;
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i);
      const v = uv.getY(i);
      // flipY = false makes texture v grow downward, and the ortho camera also
      // makes world y grow downward, so plane uvY grows downward too.
      uv.setXY(i, u0 + u * (u1 - u0), v0 + v * (v1 - v0));
    }
    uv.needsUpdate = true;
    return g;
  };

  // Cache everything up front so repeated geometry() calls are free.
  for (const key of Object.keys(FRAMES)) geometries.set(key, makeGeometry(key));

  const geometry = (name) => {
    const key = resolve(name);
    let g = geometries.get(key);
    if (!g) {
      g = makeGeometry(key);
      geometries.set(key, g);
    }
    return g;
  };

  const dispose = () => {
    for (const g of geometries.values()) g.dispose();
    geometries.clear();
    material.dispose();
    texture.dispose();
  };

  return { material, frame, geometry, dispose };
}
