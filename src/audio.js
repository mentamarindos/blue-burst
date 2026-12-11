// WebAudio synth engine: every SFX and the music loop are generated. No assets.
export function createAudio() {
  let ctx = null, master = null, musicGain = null, noiseBuffer = null, muted = false;
  let timer = null, playing = false, step = 0, nextStepTime = 0;
  const BPM = 152, STEP_DUR = 60 / BPM / 4, LOOKAHEAD = 0.12; // 16th-note steps
  // 64-step (4-bar) A-minor groove, 0 = rest. Bass on 8ths: Am -> Am(oct) -> F -> G.
  const BASS = [
    45,0,45,0,48,0,45,0,45,0,52,0,57,0,52,0,
    45,0,57,0,45,0,57,0,45,0,57,0,52,0,48,0,
    41,0,53,0,41,0,53,0,41,0,53,0,48,0,53,0,
    43,0,55,0,43,0,55,0,43,0,55,0,50,0,55,0];
  // Sparse lead arp from A-minor pentatonic (A C D E G): 69, 72, 74, 76, 79, 81.
  const LEAD = [
    69,0,72,0,76,0,72,74,0,72,0,69,0,72,0,0,
    69,0,0,72,0,76,0,79,81,0,79,76,0,72,0,74,
    76,0,72,0,69,0,72,0,74,0,72,0,69,0,0,72,
    74,0,76,0,79,0,81,79,76,0,74,0,72,0,0,0];
  const midiToFreq = (m) => 440 * Math.pow(2, (m - 69) / 12);
  const paramSet = (p, v, t) => { if (p) typeof p.setValueAtTime === 'function' ? p.setValueAtTime(v, t) : p.value = v; };
  const paramRamp = (p, v, t) => { if (!p) return; if (typeof p.exponentialRampToValueAtTime === 'function') p.exponentialRampToValueAtTime(v, t); else if ('value' in p) p.value = v; };
  const disconnectAll = (nodes) => nodes.forEach((n) => { try { n?.disconnect?.(); } catch { /* gone */ } });

  function resumeCtx() {
    if (!ctx || ctx.state !== 'suspended' || typeof ctx.resume !== 'function') return;
    try { ctx.resume()?.catch?.(() => {}); } catch { /* already running/closed */ }
  }

  function ensureNoise() { // one shared 0.3s white-noise buffer
    if (noiseBuffer) return noiseBuffer;
    if (!ctx || typeof ctx.createBuffer !== 'function') return null;
    try {
      const sr = ctx.sampleRate || 44100, len = Math.max(1, Math.floor(sr * 0.3));
      const buf = ctx.createBuffer(1, len, sr);
      try { const d = buf.getChannelData?.(0); if (d) for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1; } catch { /* keep buf */ }
      noiseBuffer = buf;
    } catch { noiseBuffer = null; }
    return noiseBuffer;
  }

  // Oscillator + gain envelope -> dest, fully scheduled at `time`; nodes disconnect on end.
  function tone(type, f0, f1, dur, vol, time, dest) {
    if (!ctx || !dest) return;
    let osc = null, gain = null;
    try {
      osc = ctx.createOscillator(); gain = ctx.createGain();
      osc.type = type;
      paramSet(osc.frequency, Math.max(1, f0), time);
      if (f1 && f1 !== f0) paramRamp(osc.frequency, Math.max(1, f1), time + dur);
      paramSet(gain.gain, 0.0001, time);
      paramRamp(gain.gain, Math.max(0.0001, vol), time + Math.min(0.01, Math.max(0.002, dur * 0.15)));
      paramRamp(gain.gain, 0.0001, time + dur);
      osc.connect(gain); gain.connect(dest);
      osc.onended = () => disconnectAll([osc, gain]);
      osc.start(time); osc.stop(time + dur + 0.02);
    } catch { disconnectAll([osc, gain]); }
  }

  function blip(type, f0, f1, dur, vol, delay = 0) {
    if (!ctx || !master || muted) return;
    resumeCtx();
    tone(type, f0, f1, dur, vol, (ctx.currentTime || 0) + delay, master);
  }

  // Filtered white-noise burst; false if the noise path is unavailable.
  function noiseBurst({ time, dur, vol, type = 'bandpass', f0, f1 = f0, dest }) {
    if (!ctx || !dest || typeof ctx.createBufferSource !== 'function' || typeof ctx.createBiquadFilter !== 'function') return false;
    const buf = ensureNoise();
    if (!buf) return false;
    let src = null, filter = null, gain = null;
    try {
      src = ctx.createBufferSource(); src.buffer = buf;
      filter = ctx.createBiquadFilter(); filter.type = type;
      paramSet(filter.frequency, Math.max(1, f0), time);
      if (f1 !== f0) paramRamp(filter.frequency, Math.max(1, f1), time + dur);
      gain = ctx.createGain();
      paramSet(gain.gain, 0.0001, time);
      paramRamp(gain.gain, Math.max(0.0001, vol), time + Math.min(0.02, dur * 0.2));
      paramRamp(gain.gain, 0.0001, time + dur);
      src.connect(filter); filter.connect(gain); gain.connect(dest);
      src.onended = () => disconnectAll([src, filter, gain]);
      src.start(time); src.stop(time + dur + 0.02);
      return true;
    } catch { disconnectAll([src, filter, gain]); return false; }
  }

  function scheduleStep(s, time) {
    if (BASS[s]) { const f = midiToFreq(BASS[s]); tone('triangle', f, f, STEP_DUR * 1.9, 0.08, time, musicGain); }
    if (LEAD[s]) { const f = midiToFreq(LEAD[s]); tone('square', f, f, STEP_DUR * 0.95, 0.03, time, musicGain); }
    if (s % 4 === 2) noiseBurst({ time, dur: 0.03, vol: 0.02, type: 'highpass', f0: 6000, dest: musicGain });
  }

  function scheduler() {
    if (!playing || !ctx) return;
    while (nextStepTime < ctx.currentTime + LOOKAHEAD) {
      scheduleStep(step, nextStepTime);
      nextStepTime += STEP_DUR;
      step = (step + 1) % 64;
    }
  }

  function haltTimer() {
    playing = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
  }

  return {
    // Lazily create the context (call from a user gesture). Idempotent; safe with no window/AudioContext.
    init() {
      if (ctx) { resumeCtx(); return; }
      const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext ||
        (typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null);
      if (!Ctor) return;
      try { ctx = new Ctor(); } catch { ctx = null; return; }
      try {
        master = ctx.createGain(); master.gain.value = muted ? 0 : 0.9; master.connect(ctx.destination);
        musicGain = ctx.createGain(); musicGain.gain.value = 1; musicGain.connect(master);
      } catch { ctx = master = musicGain = null; return; }
      resumeCtx();
    },
    ring() {
      blip('sine', 1568, 1568, 0.07, 0.16, 0);
      blip('sine', 2093, 2093, 0.35, 0.16, 0.06);
    },
    gem() {
      [880, 1174, 1568, 2093].forEach((f, i) => blip('triangle', f, f, 0.09, 0.14, i * 0.055));
      blip('sine', 3136, 3136, 0.14, 0.06, 4 * 0.055); // shimmer
    },
    hurt() {
      if (!ctx || !master || muted) return;
      resumeCtx();
      blip('square', 320, 70, 0.22, 0.18, 0);
      noiseBurst({ time: ctx.currentTime || 0, dur: 0.1, vol: 0.07, type: 'lowpass', f0: 900, f1: 300, dest: master });
    },
    jump() { blip('square', 280, 640, 0.12, 0.08, 0); },
    homing() { blip('sawtooth', 200, 1100, 0.16, 0.1, 0); },
    explosion() {
      if (!ctx || !master || muted) return;
      resumeCtx();
      blip('sawtooth', 220, 38, 0.4, 0.22, 0);
      noiseBurst({ time: ctx.currentTime || 0, dur: 0.35, vol: 0.2, type: 'lowpass', f0: 3000, f1: 200, dest: master });
    },
    dash() {
      if (!ctx || !master || muted) return;
      resumeCtx();
      const ok = noiseBurst({ time: ctx.currentTime || 0, dur: 0.22, vol: 0.12, type: 'bandpass', f0: 400, f1: 2400, dest: master });
      if (!ok) blip('sawtooth', 400, 2400, 0.22, 0.12, 0);
    },
    milestone() {
      blip('square', 660, 660, 0.09, 0.12, 0);
      blip('square', 990, 990, 0.18, 0.12, 0.09);
    },
    gameOver() { [392, 330, 262, 196].forEach((f, i) => blip('square', f, f, i === 3 ? 0.5 : 0.16, 0.14, i * 0.16)); },
    // Restart clean from step 0 (gain restored to 1). While muted the scheduler
    // still runs but master gain silences it; SFX early-return when muted instead.
    startMusic() {
      if (!ctx || !master || !musicGain) return;
      resumeCtx(); haltTimer();
      try {
        const t = ctx.currentTime || 0;
        musicGain.gain.cancelScheduledValues?.(t);
        musicGain.gain.value = 1; paramSet(musicGain.gain, 1, t);
      } catch { try { musicGain.gain.value = 1; } catch { /* gone */ } }
      ensureNoise();
      playing = true; step = 0; nextStepTime = (ctx.currentTime || 0) + 0.06;
      scheduler();
      timer = setInterval(scheduler, 25);
    },
    stopMusic() {
      haltTimer();
      if (!ctx || !musicGain) return;
      try {
        const t = ctx.currentTime || 0;
        musicGain.gain.cancelScheduledValues?.(t);
        paramSet(musicGain.gain, musicGain.gain.value, t);
        paramRamp(musicGain.gain, 0.0001, t + 0.06);
      } catch { try { musicGain.gain.value = 0.0001; } catch { /* gone */ } }
    },
    setMuted(on) {
      muted = !!on;
      if (master) { try { master.gain.value = muted ? 0 : 0.9; } catch { /* gone */ } }
    },
    get muted() { return muted; },
  };
}
