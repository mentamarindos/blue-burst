// Shared contract for every module. Keep this file as the single source of truth.
//
// WORLD COORDINATES: logical pixels, origin top-left, +y goes DOWN.
// The orthographic camera is fixed: new THREE.OrthographicCamera(0, VIEW_W, 0, VIEW_H, -10, 10).
// With this camera a mesh at (x, y) with size (w, h) must be placed at
// mesh.position.set(x + w / 2, y + h / 2, z) when using a centred PlaneGeometry(1, 1).
//
// ATLAS: assets/atlas.json is imported by Vite as a plain object:
//   { width, height, frames: { name: { x, y, w, h } } }
// All sprite meshes share ONE MeshBasicMaterial with texture.flipY = false,
// texture.magFilter = NearestFilter, texture.minFilter = LinearFilter, transparent = true.
// UV for a frame: u0 = x / W, u1 = (x + w) / W, v0 = y / H, v1 = (y + h) / H
// (flipY=false means v grows downward, matching the atlas image).

export const VIEW_W = 960;
export const VIEW_H = 540;
export const TILE = 48;
export const FIXED_DT = 1 / 60;
export const MAX_FRAME_DT = 0.1;

export const GRAVITY = 2100;
export const RUN_ACCEL = 2400;
export const AIR_ACCEL = 1500;
export const MAX_SPEED = 430;
export const BOOST_SPEED = 600;
export const GROUND_FRICTION = 1900;
export const JUMP_V = -730;
export const COYOTE_TIME = 0.1;
export const JUMP_BUFFER = 0.12;

export const PLAYER_W = 30;
export const PLAYER_H = 44;
export const SPRITE_SCALE = 2; // 24x32 source frame -> 48x64 world px

export const RING_VALUE = 100;
export const ENEMY_VALUE = 200;
export const START_TIME = 60;
