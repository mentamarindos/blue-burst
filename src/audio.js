// Tiny WebAudio blip synth. No assets: one oscillator + gain envelope per sound.
const SOUNDS = {
  jump: { type: 'square', f0: 350, f1: 720, dur: 0.11, vol: 0.055 },
  ring: { type: 'triangle', f0: 1180, f1: 1900, dur: 0.12, vol: 0.08 },
  kill: { type: 'sawtooth', f0: 540, f1: 110, dur: 0.16, vol: 0.07 },
  hurt: { type: 'square', f0: 300, f1: 90, dur: 0.19, vol: 0.07 },
  death: { type: 'sawtooth', f0: 420, f1: 55, dur: 0.24, vol: 0.09 },
  goal: { type: 'triangle', f0: 700, f1: 1560, dur: 0.22, vol: 0.08 },
  checkpoint: { type: 'sine', f0: 780, f1: 1180, dur: 0.14, vol: 0.07 },
  powerup: { type: 'triangle', f0: 520, f1: 1480, dur: 0.20, vol: 0.085 },
  oneup: { type: 'square', f0: 660, f1: 1320, dur: 0.20, vol: 0.07 },
};

let ctx = null;
let master = null;
let enabled = true;

export const Audio = {
  // Must run from a user gesture; safe to call repeatedly.
  init() {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return;
    }
    const Ctor =
      typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!Ctor) return;
    try {
      ctx = new Ctor({ latencyHint: 'interactive' });
    } catch {
      ctx = null;
      return;
    }
    master = ctx.createGain();
    master.gain.value = enabled ? 1 : 0;
    master.connect(ctx.destination);
  },

  play(name) {
    if (!ctx || !enabled) return;
    const s = SOUNDS[name];
    if (!s) return;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const t = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = s.type;
    osc.frequency.setValueAtTime(s.f0, t);
    osc.frequency.exponentialRampToValueAtTime(s.f1, t + s.dur);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(s.vol, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + s.dur);
    osc.connect(gain);
    gain.connect(master);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(t);
    osc.stop(t + s.dur + 0.02);
  },

  setEnabled(on) {
    enabled = !!on;
    if (master) master.gain.value = enabled ? 1 : 0;
  },

  dispose() {
    if (master) {
      try {
        master.disconnect();
      } catch {
        /* already gone */
      }
      master = null;
    }
    if (ctx) {
      try {
        ctx.close();
      } catch {
        /* already closed */
      }
      ctx = null;
    }
  },
};
