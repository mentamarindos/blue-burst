const PREVENT = { ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, Space: 1, KeyA: 1, KeyD: 1, KeyW: 1 };

export class Input {
  constructor(target = window) {
    this._target = target;
    this._left = false;
    this._right = false;
    this._jSpace = false;
    this._jW = false;
    this._jUp = false;
    this._jumpQueued = false;

    this._onKeyDown = (e) => {
      if (PREVENT[e.code] === 1) e.preventDefault();
      switch (e.code) {
        case 'ArrowLeft':
        case 'KeyA':
          this._left = true;
          break;
        case 'ArrowRight':
        case 'KeyD':
          this._right = true;
          break;
        case 'Space':
        case 'KeyW':
        case 'ArrowUp': {
          const held = this._jSpace || this._jW || this._jUp;
          if (e.code === 'Space') this._jSpace = true;
          else if (e.code === 'KeyW') this._jW = true;
          else this._jUp = true;
          if (!held) this._jumpQueued = true;
          break;
        }
      }
    };

    this._onKeyUp = (e) => {
      switch (e.code) {
        case 'ArrowLeft':
        case 'KeyA':
          this._left = false;
          break;
        case 'ArrowRight':
        case 'KeyD':
          this._right = false;
          break;
        case 'Space':
          this._jSpace = false;
          break;
        case 'KeyW':
          this._jW = false;
          break;
        case 'ArrowUp':
          this._jUp = false;
          break;
      }
    };

    this._onBlur = () => {
      this._left = this._right = false;
      this._jSpace = this._jW = this._jUp = false;
      this._jumpQueued = false;
    };

    target.addEventListener('keydown', this._onKeyDown);
    target.addEventListener('keyup', this._onKeyUp);
    target.addEventListener('blur', this._onBlur);
  }

  get axis() {
    if (this._left === this._right) return 0;
    return this._left ? -1 : 1;
  }

  get jumpHeld() {
    return this._jSpace || this._jW || this._jUp;
  }

  consumeJump() {
    if (!this._jumpQueued) return false;
    this._jumpQueued = false;
    return true;
  }

  dispose() {
    this._target.removeEventListener('keydown', this._onKeyDown);
    this._target.removeEventListener('keyup', this._onKeyUp);
    this._target.removeEventListener('blur', this._onBlur);
  }
}
