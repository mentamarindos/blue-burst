import * as THREE from 'three';
import {
  GRAVITY,
  RUN_ACCEL,
  AIR_ACCEL,
  GROUND_FRICTION,
  COYOTE_TIME,
  JUMP_BUFFER,
  PLAYER_W,
  PLAYER_H,
  SPRITE_SCALE,
  FIXED_DT,
  MAX_FRAME_DT,
} from './config.js';
import { DEFAULT_CHARACTER } from './characters.js';

const TERMINAL_VY = 1300;
const BOOST_DELAY = 1.2;
const INVULN_TIME = 0.8;
const MAX_STEP = 24;
const MAX_SUBSTEPS = 5;

export class Player {
  constructor(atlas, input, solids, character = DEFAULT_CHARACTER) {
    this.atlas = atlas;
    this.input = input;
    this.solids = solids || [];
    this.stats = character;
    this.framePrefix = character.prefix;
    this.maxSpeed = character.maxSpeed;
    this.boostSpeed = character.boostSpeed;
    this.accelMul = character.accel;
    this.jumpV = character.jumpV;
    this.airJumpsMax = character.airJumps;
    this.shieldCharges = character.shield;
    this.flyFuelMax = character.fly ? 2.4 : 0;
    this.flyFuel = this.flyFuelMax;
    this.flyBoost = 0;
    this.speedBoost = 0;

    this.x = 0;
    this.y = 0;
    this.vx = 0;
    this.vy = 0;
    this.width = PLAYER_W;
    this.height = PLAYER_H;
    this.grounded = false;
    this.facing = 1;
    this.spinning = false;
    this.alive = true;
    this.boost = false;

    this._coyote = 0;
    this._buffer = 0;
    this._airJumps = 1;
    this._invuln = 0;
    this._boostTime = 0;
    this._accum = 0;
    this._frameTime = 0;
    this._frameIndex = -1;
    this._frameName = '';
    this._frameW = PLAYER_W;
    this._frameH = PLAYER_H;
    this._animSet = -1;
    this._aabb = { x: 0, y: 0, w: PLAYER_W, h: PLAYER_H };

    this.mesh = new THREE.Mesh(atlas.geometry(this.framePrefix + '_stand'), atlas.material);
    this._applyFrame(this.framePrefix + '_stand');
    this._syncMesh();
  }

  get aabb() {
    const b = this._aabb;
    b.x = this.x;
    b.y = this.y;
    b.w = PLAYER_W;
    b.h = PLAYER_H;
    return b;
  }

  get invulnerable() {
    return this._invuln > 0;
  }

  update(dt) {
    if (!(dt > 0)) return;
    if (dt > MAX_FRAME_DT) dt = MAX_FRAME_DT;

    if (this._invuln > 0) {
      this._invuln -= dt;
      if (this._invuln < 0) this._invuln = 0;
    }
    if (this.flyBoost > 0) this.flyBoost = Math.max(0, this.flyBoost - dt);
    if (this.speedBoost > 0) this.speedBoost = Math.max(0, this.speedBoost - dt);
    if (!this.alive) {
      this._syncMesh();
      return;
    }

    const axis = this.input.axis;
    if (this.input.consumeJump()) this._buffer = JUMP_BUFFER;

    this._accum += dt;
    let steps = 0;
    while (this._accum >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this._step(FIXED_DT, axis);
      this._accum -= FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS) this._accum = 0;

    this._animate(dt);
    this._syncMesh();
  }

  respawn(x, y) {
    this.x = x;
    this.y = y;
    this.vx = 0;
    this.vy = 0;
    this.grounded = false;
    this.spinning = false;
    this.alive = true;
    this.boost = false;
    this.facing = 1;
    this._coyote = 0;
    this._buffer = 0;
    this._airJumps = this.airJumpsMax;
    this._invuln = 0;
    this._boostTime = 0;
    this._accum = 0;
    this._frameTime = 0;
    this._frameIndex = -1;
    this._animSet = -1;
    this.shieldCharges = this.stats.shield;
    this.flyFuel = this.flyFuelMax;
    this.flyBoost = 0;
    this.speedBoost = 0;
    this._applyFrame(this.framePrefix + '_stand');
    this._syncMesh();
  }

  setCharacter(character) {
    this.stats = character;
    this.framePrefix = character.prefix;
    this.maxSpeed = character.maxSpeed;
    this.boostSpeed = character.boostSpeed;
    this.accelMul = character.accel;
    this.jumpV = character.jumpV;
    this.airJumpsMax = character.airJumps;
    this.shieldCharges = character.shield;
    this.flyFuelMax = character.fly ? 2.4 : 0;
    this.flyFuel = this.flyFuelMax;
    this.flyBoost = 0;
    this.speedBoost = 0;
    this._frameName = '';
    this._applyFrame(this.framePrefix + '_stand');
    this._syncMesh();
  }

  // Called by power-ups / character abilities.
  grantInvulnerability(seconds) {
    if (seconds > this._invuln) this._invuln = seconds;
  }

  grantFlight(seconds) {
    if (seconds > this.flyBoost) this.flyBoost = seconds;
  }

  grantSpeed(seconds) {
    if (seconds > this.speedBoost) this.speedBoost = seconds;
  }

  absorbHit() {
    if (this.shieldCharges <= 0) return false;
    this.shieldCharges--;
    this.grantInvulnerability(1.0);
    return true;
  }

  knockback(fromX, fromY) {
    let dx = this.x + PLAYER_W * 0.5 - fromX;
    if (dx === 0) dx = this.facing > 0 ? -1 : 1;
    this.vx = (dx < 0 ? -1 : 1) * 330;
    this.vy = fromY > this.y + PLAYER_H ? -480 : -400;
    this.grounded = false;
    this.spinning = false;
    this.boost = false;
    this._boostTime = 0;
    this._coyote = 0;
    this._invuln = INVULN_TIME;
  }

  die() {
    if (!this.alive) return;
    this.alive = false;
    this.vx = 0;
    this.vy = 0;
    this.spinning = false;
    this.grounded = false;
    this.boost = false;
  }

  dispose() {
    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
  }

  _step(h, axis) {
    const onGround = this.grounded;

    if (onGround) {
      this._coyote = COYOTE_TIME;
      this._airJumps = this.airJumpsMax;
      if (this.flyFuel < this.flyFuelMax) {
        this.flyFuel = Math.min(this.flyFuelMax, this.flyFuel + 3 * h);
      }
    } else if (this._coyote > 0) this._coyote = this._coyote > h ? this._coyote - h : 0;
    if (this._buffer > 0) this._buffer = this._buffer > h ? this._buffer - h : 0;

    if (axis !== 0) {
      this.vx += axis * (onGround ? RUN_ACCEL : AIR_ACCEL) * this.accelMul * h;
      this.facing = axis;
    } else if (onGround) {
      const f = GROUND_FRICTION * h;
      if (this.vx > 0) this.vx = this.vx > f ? this.vx - f : 0;
      else if (this.vx < 0) this.vx = this.vx < -f ? this.vx + f : 0;
    }

    const speed = this.vx < 0 ? -this.vx : this.vx;
    if (!this.boost) {
      if (axis !== 0 && onGround && speed >= this.maxSpeed - 12) {
        this._boostTime += h;
        if (this._boostTime >= BOOST_DELAY) {
          this.boost = true;
          this._boostTime = 0;
        }
      } else {
        this._boostTime = 0;
      }
    } else if (speed < this.maxSpeed * 0.9) {
      this.boost = false;
      this._boostTime = 0;
    }

    const cap = this.boost || this.speedBoost > 0 ? this.boostSpeed : this.maxSpeed;
    if (this.vx > cap) this.vx = cap;
    else if (this.vx < -cap) this.vx = -cap;

    if (this._buffer > 0 && this._coyote > 0) {
      this.vy = this.jumpV;
      this._buffer = 0;
      this._coyote = 0;
      this.grounded = false;
      this.spinning = true;
    } else if (this._buffer > 0 && this._airJumps > 0 && !onGround) {
      // Extra air jumps (Cobalt/Verda/Aura get one, Verda gets two).
      this.vy = this.jumpV * 0.85;
      this._buffer = 0;
      this._airJumps--;
      this.grounded = false;
      this.spinning = true;
    } else if (!onGround && this.input.jumpHeld &&
               (this.flyBoost > 0 || this.flyFuel > 0)) {
      // Innate or power-up flight: hold jump to stay airborne.
      if (this.flyBoost <= 0) this.flyFuel = Math.max(0, this.flyFuel - h);
      this.vy = Math.max(this.vy - 2400 * h, -320);
      this.spinning = false;
    } else {
      this.vy += GRAVITY * h;
      if (this.vy > TERMINAL_VY) this.vy = TERMINAL_VY;
    }

    this.grounded = false;
    this._moveX(this.vx * h);
    this._moveY(this.vy * h);
    if (this.grounded) this.spinning = false;
  }

  _moveX(d) {
    let rem = d;
    while (rem !== 0) {
      const s = rem > MAX_STEP ? MAX_STEP : rem < -MAX_STEP ? -MAX_STEP : rem;
      rem -= s;
      this.x += s;
      const hit = this._hit();
      if (hit) {
        this.x = s > 0 ? hit.x - PLAYER_W : hit.x + hit.w;
        this.vx = 0;
        return;
      }
    }
  }

  _moveY(d) {
    let rem = d;
    while (rem !== 0) {
      const s = rem > MAX_STEP ? MAX_STEP : rem < -MAX_STEP ? -MAX_STEP : rem;
      rem -= s;
      this.y += s;
      const hit = this._hit();
      if (hit) {
        if (s > 0) {
          this.y = hit.y - PLAYER_H;
          this.grounded = true;
          this._airJumps = this.airJumpsMax;
          this.spinning = false;
        } else {
          this.y = hit.y + hit.h;
        }
        this.vy = 0;
        return;
      }
    }
  }

  _hit() {
    const solids = this.solids;
    const x = this.x;
    const y = this.y;
    const r = x + PLAYER_W;
    const b = y + PLAYER_H;
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i];
      if (x < s.x + s.w && r > s.x && y < s.y + s.h && b > s.y) return s;
    }
    return null;
  }

  _animate(dt) {
    const speed = this.vx < 0 ? -this.vx : this.vx;
    const prefix = this.framePrefix;
    let interval;
    let count;
    let set;

    if (this.spinning) {
      interval = 0.08;
      count = 2;
      set = 1;
    } else if (speed > 15) {
      interval = 0.13 - (speed * 0.00016 < 0.07 ? speed * 0.00016 : 0.07);
      count = 5;
      set = 0;
    } else {
      const stand = prefix + '_stand';
      if (this._frameName !== stand) this._applyFrame(stand);
      this._frameTime = 0;
      this._frameIndex = -1;
      this._animSet = -1;
      return;
    }

    if (set !== this._animSet) {
      this._animSet = set;
      this._frameTime = 0;
      this._frameIndex = -1;
    }

    this._frameTime += dt;
    const idx = (this._frameTime / interval) | 0;
    if (idx !== this._frameIndex) {
      this._frameIndex = idx;
      const frame = set === 1
        ? prefix + '_roll_' + (idx % count)
        : prefix + '_run_' + (idx % count);
      this._applyFrame(frame);
    }
  }

  _applyFrame(name) {
    if (name === this._frameName) return;
    this._frameName = name;
    this.mesh.geometry = this.atlas.geometry(name);
    const f = this.atlas.frame(name);
    this._frameW = f.w * SPRITE_SCALE;
    this._frameH = f.h * SPRITE_SCALE;
    this.mesh.scale.set(this.facing * this._frameW, this._frameH, 1);
  }

  _syncMesh() {
    const m = this.mesh;
    // Align sprite feet with the bottom of the hitbox; frames are taller than
    // the hitbox, so centring both would sink the sprite into the ground.
    m.position.set(this.x + PLAYER_W * 0.5, this.y + PLAYER_H - this._frameH * 0.5, 1);
    m.scale.x = this.facing * this._frameW;
    m.visible = !(this._invuln > 0 && ((this._invuln * 20) | 0) % 2 === 0);
  }
}
