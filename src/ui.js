// DOM HUD / overlays. No canvas text, no WebGL: every setter caches its last value.
const SEP = '  ·  ';

export class UI {
  constructor() {
    const byId = (id) => document.getElementById(id);

    this.hud = byId('hud');
    this.rings = byId('rings');
    this.time = byId('time');
    this.score = byId('score');
    this.toastEl = byId('toast');
    this.menu = byId('menu');
    this.clear = byId('clear');
    this.clearStats = byId('clear-stats');
    this.start = byId('start');
    this.endless = byId('endless');
    this.restart = byId('restart');
    this.clearTitle = this.clear ? this.clear.querySelector('h1') : null;

    this._lastRings = -1;
    this._lastTime = -1;
    this._lastScore = -1;
    this._toastTimer = 0;
    this._onStart = null;
    this._onEndless = null;
    this._onRestart = null;
    this._disposed = false;

    // Handlers registered exactly once; the callbacks themselves can be swapped.
    this._startClick = () => {
      if (this._onStart) this._onStart();
    };
    this._endlessClick = () => {
      if (this._onEndless) this._onEndless();
    };
    this._restartClick = () => {
      if (this._onRestart) this._onRestart();
    };
    if (this.start) this.start.addEventListener('click', this._startClick);
    if (this.endless) this.endless.addEventListener('click', this._endlessClick);
    if (this.restart) this.restart.addEventListener('click', this._restartClick);
  }

  onStart(cb) {
    this._onStart = cb || null;
  }

  onEndless(cb) {
    this._onEndless = cb || null;
  }

  onRestart(cb) {
    this._onRestart = cb || null;
  }

  hideMenu() {
    if (this.menu) this.menu.classList.add('hidden');
    if (this.hud) this.hud.classList.remove('hidden');
  }

  hideClear() {
    if (this.clear) this.clear.classList.add('hidden');
  }

  showClear(stats) {
    const danger = !!(stats && (stats.over || stats.failed));
    const panel = this.clear ? this.clear.querySelector('.panel') : null;
    if (panel) panel.classList.toggle('danger', danger);
    if (this.clearTitle) {
      this.clearTitle.textContent = stats && stats.over
        ? 'GAME OVER'
        : stats && stats.failed ? 'TIME UP' : 'ROOM CLEAR';
    }
    if (this.clearStats) {
      const r = stats && stats.rings | 0;
      const s = stats && stats.score | 0;
      const t = stats && stats.time | 0;
      this.clearStats.textContent = 'RINGS ' + r + SEP + 'SCORE ' + s + SEP + 'TIME ' + t;
    }
    if (this.clear) this.clear.classList.remove('hidden');
    if (this.hud) this.hud.classList.add('hidden');
  }

  setRings(n) {
    n |= 0;
    if (n === this._lastRings) return;
    this._lastRings = n;
    if (this.rings) this.rings.textContent = n < 10 ? '0' + n : '' + n;
  }

  setTime(n) {
    n |= 0;
    if (n === this._lastTime) return;
    this._lastTime = n;
    if (this.time) this.time.textContent = n < 10 ? '0' + n : '' + n;
  }

  setScore(n) {
    n |= 0;
    if (n === this._lastScore) return;
    this._lastScore = n;
    if (this.score) this.score.textContent = '' + n;
  }

  toast(text, duration = 900, danger = false) {
    if (!this.toastEl) return;
    this.toastEl.textContent = text;
    this.toastEl.classList.toggle('danger', danger);
    this.toastEl.classList.remove('hidden');
    if (this._toastTimer) clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this._toastTimer = 0;
      if (this.toastEl) this.toastEl.classList.add('hidden');
    }, duration);
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true;
    if (this.start) this.start.removeEventListener('click', this._startClick);
    if (this.endless) this.endless.removeEventListener('click', this._endlessClick);
    if (this.restart) this.restart.removeEventListener('click', this._restartClick);
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = 0;
    }
    this._onStart = null;
    this._onEndless = null;
    this._onRestart = null;
  }
}
