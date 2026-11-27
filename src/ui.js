// DOM HUD / overlays. No canvas text, no WebGL: every setter caches its last value.
import { CHARACTERS } from './characters.js';

const SEP = '  ·  ';

export class UI {
  constructor() {
    const byId = (id) => document.getElementById(id);

    this.hud = byId('hud');
    this.rings = byId('rings');
    this.lives = byId('lives');
    this.time = byId('time');
    this.score = byId('score');
    this.characters = byId('characters');
    this.charHint = byId('char-hint');
    this.toastEl = byId('toast');
    this.menu = byId('menu');
    this.clear = byId('clear');
    this.clearStats = byId('clear-stats');
    this.start = byId('start');
    this.endless = byId('endless');
    this.restart = byId('restart');
    this.pause = byId('pause');
    this.resume = byId('resume');
    this.quit = byId('quit');
    this.clearTitle = this.clear ? this.clear.querySelector('h1') : null;

    this._lastRings = -1;
    this._lastLives = -1;
    this._lastTime = -1;
    this._lastScore = -1;
    this._selected = CHARACTERS[0].id;
    this._onSelect = null;
    this._toastTimer = 0;
    this._onStart = null;
    this._onEndless = null;
    this._onRestart = null;
    this._onResume = null;
    this._onQuit = null;
    this._pauseIndex = 0;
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
    this._resumeClick = () => {
      this._pauseIndex = 0;
      this._setPauseSelection();
      if (this._onResume) this._onResume();
    };
    this._quitClick = () => {
      this._pauseIndex = 1;
      this._setPauseSelection();
      if (this._onQuit) this._onQuit();
    };
    if (this.start) this.start.addEventListener('click', this._startClick);
    if (this.endless) this.endless.addEventListener('click', this._endlessClick);
    if (this.restart) this.restart.addEventListener('click', this._restartClick);
    if (this.resume) this.resume.addEventListener('click', this._resumeClick);
    if (this.quit) this.quit.addEventListener('click', this._quitClick);

    this._charButtons = [];
    if (this.characters) {
      for (const c of CHARACTERS) {
        const b = document.createElement('button');
        b.className = 'char' + (c.id === this._selected ? ' active' : '');
        b.type = 'button';
        b.dataset.char = c.id;
        b.innerHTML = '<b>' + c.name + '</b><small>' + c.tagline + '</small>';
        b.addEventListener('click', () => this._chooseCharacter(c.id));
        this.characters.appendChild(b);
        this._charButtons.push(b);
      }
    }
    this._updateCharHint();
  }

  _chooseCharacter(id) {
    this._selected = id;
    for (const b of this._charButtons) {
      b.classList.toggle('active', b.dataset.char === id);
    }
    this._updateCharHint();
    if (this._onSelect) this._onSelect(id);
  }

  _updateCharHint() {
    if (!this.charHint) return;
    const c = CHARACTERS.find((x) => x.id === this._selected);
    if (c) this.charHint.textContent = c.name + ' — ' + c.hint;
  }

  get selectedCharacter() {
    return this._selected;
  }

  onSelectCharacter(cb) {
    this._onSelect = cb || null;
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

  onResume(cb) {
    this._onResume = cb || null;
  }

  onQuit(cb) {
    this._onQuit = cb || null;
  }

  showPause() {
    this._pauseIndex = 0;
    this._setPauseSelection();
    if (this.pause) this.pause.classList.remove('hidden');
  }

  hidePause() {
    if (this.pause) this.pause.classList.add('hidden');
  }

  _setPauseSelection() {
    if (this.resume) this.resume.classList.toggle('selected', this._pauseIndex === 0);
    if (this.quit) this.quit.classList.toggle('selected', this._pauseIndex === 1);
  }

  pauseMove(delta) {
    this._pauseIndex = (this._pauseIndex + delta + 2) % 2;
    this._setPauseSelection();
  }

  pauseActivate() {
    if (this._pauseIndex === 0 && this._onResume) this._onResume();
    else if (this._pauseIndex === 1 && this._onQuit) this._onQuit();
  }

  hideMenu() {
    if (this.menu) this.menu.classList.add('hidden');
    if (this.hud) this.hud.classList.remove('hidden');
  }

  showMenu() {
    if (this.clear) this.clear.classList.add('hidden');
    if (this.pause) this.pause.classList.add('hidden');
    if (this.hud) this.hud.classList.add('hidden');
    if (this.menu) this.menu.classList.remove('hidden');
  }

  hideClear() {
    if (this.clear) this.clear.classList.add('hidden');
  }

  showClear(stats) {
    const danger = !!(stats && (stats.over || stats.failed || stats.ended));
    const panel = this.clear ? this.clear.querySelector('.panel') : null;
    if (panel) panel.classList.toggle('danger', danger);
    if (this.clearTitle) {
      this.clearTitle.textContent = stats && stats.ended
        ? 'JUEGO TERMINADO'
        : stats && stats.over ? 'GAME OVER'
        : stats && stats.failed ? 'TIME UP' : 'ROOM CLEAR';
    }
    if (this.clearStats) {
      const r = stats && stats.rings | 0;
      const s = stats && stats.score | 0;
      const t = stats && stats.time | 0;
      const lives = stats && stats.lives !== undefined ? SEP + 'LIVES ' + (stats.lives | 0) : '';
      this.clearStats.textContent = 'RINGS ' + r + SEP + 'SCORE ' + s + SEP + 'TIME ' + t + lives;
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

  setLives(n) {
    n |= 0;
    if (n === this._lastLives) return;
    this._lastLives = n;
    if (this.lives) this.lives.textContent = n < 10 ? '0' + n : '' + n;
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
    if (this.resume) this.resume.removeEventListener('click', this._resumeClick);
    if (this.quit) this.quit.removeEventListener('click', this._quitClick);
    if (this._toastTimer) {
      clearTimeout(this._toastTimer);
      this._toastTimer = 0;
    }
    this._onStart = null;
    this._onEndless = null;
    this._onRestart = null;
    this._onResume = null;
    this._onQuit = null;
  }
}
