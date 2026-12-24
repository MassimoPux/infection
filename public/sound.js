'use strict';
// Infection — sounds, synthesised with Web Audio (no audio files).
//
// Every sound here is public: anyone near the phone can hear it. Secret events
// (learning you're infected, tests, suppressants) never make a sound.

const Sound = (() => {
  let ctx = null;
  let master = null;
  let noiseBuf = null;
  let muted = false;
  // Audio only runs during a game. On iPhone home-screen web apps, starting audio
  // on the same tap as a text field can stop the keyboard from opening, and the
  // only text fields are on the start screen and in the lobby.
  let active = false;
  try { muted = localStorage.getItem('infection-muted') === '1'; } catch {}

  // Browsers only allow audio after a tap, so this runs on a button tap during a game.
  function unlock(e) {
    if (!active) return;
    const tag = e && e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.ratio.value = 4;
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.8;
      master.connect(comp).connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (ctx.state === 'suspended') ctx.resume();
  }
  document.addEventListener('click', unlock, { capture: true, passive: true });

  // Turn audio on when the game begins and fully off again back in the lobby.
  function setActive(on) {
    if (on === active) return;
    active = on;
    if (!on && ctx) {
      try { ctx.close(); } catch {}
      ctx = null; master = null;
    }
  }

  const ready = () => ctx && !muted && ctx.state === 'running';
  const T = () => ctx.currentTime;

  function env(g, t, a, peak, d) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }
  function tone(freq, { type = 'sine', at = 0, a = 0.005, d = 1, peak = 0.3, dest = master, detune = 0 } = {}) {
    const t = T() + at;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type; o.frequency.value = freq; o.detune.value = detune;
    env(g, t, a, peak, d);
    o.connect(g).connect(dest);
    o.start(t); o.stop(t + a + d + 0.05);
    return o;
  }
  function noise({ at = 0, a = 0.01, d = 0.3, peak = 0.3, type = 'lowpass', freq = 800, q = 1, sweepTo = null } = {}) {
    const t = T() + at;
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type; f.frequency.value = freq; f.Q.value = q;
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + a + d);
    const g = ctx.createGain();
    env(g, t, a, peak, d);
    s.connect(f).connect(g).connect(master);
    s.start(t); s.stop(t + a + d + 0.05);
  }

  const SFX = {
    // A cure trial is called: a two-note announcement chime.
    trial() { tone(784, { d: 0.9, peak: 0.2 }); tone(587, { at: 0.35, d: 1.4, peak: 0.2 }); },
    trialDone() { [523, 659, 784, 1047].forEach((f, i) => tone(f, { at: i * 0.09, d: 0.7, peak: 0.14, type: 'triangle' })); },
    trialFail() { tone(233, { type: 'triangle', d: 0.5, peak: 0.25 }); tone(175, { at: 0.25, type: 'triangle', d: 0.9, peak: 0.25 }); },
    // A vote is called: three short alarms.
    vote() { for (let i = 0; i < 3; i++) { tone(660, { at: i * 0.45, type: 'square', d: 0.16, peak: 0.1 }); tone(880, { at: i * 0.45 + 0.17, type: 'square', d: 0.16, peak: 0.1 }); } },
    death() { tone(65, { type: 'triangle', a: 0.01, d: 3, peak: 0.4 }); tone(69, { type: 'triangle', a: 0.01, d: 3, peak: 0.28 }); noise({ a: 0.002, d: 0.5, peak: 0.4, freq: 260 }); },
    success() { tone(880, { d: 0.3, peak: 0.14 }); tone(1319, { at: 0.08, d: 0.5, peak: 0.12 }); },
    fail() { const o = tone(200, { type: 'triangle', d: 0.4, peak: 0.2 }); o.frequency.exponentialRampToValueAtTime(110, T() + 0.4); },
    click() { tone(1400, { type: 'square', a: 0.001, d: 0.03, peak: 0.05 }); },
    start() { tone(110, { type: 'sawtooth', a: 0.4, d: 2.5, peak: 0.1 }); this.trial(); },
    win() { [262, 330, 392, 523, 659].forEach((f, i) => tone(f, { at: i * 0.12, a: 0.05, d: 2.5, peak: 0.12, type: 'triangle' })); },
    lose() { [147, 139, 104].forEach((f, i) => tone(f, { at: i * 0.5, a: 0.05, d: 2.5, peak: 0.16, type: 'sawtooth' })); },
  };

  function play(name) {
    if (!ready() || !SFX[name]) return;
    try { SFX[name](); } catch {}
  }

  function setMuted(m) {
    muted = m;
    try { localStorage.setItem('infection-muted', m ? '1' : '0'); } catch {}
    if (master) master.gain.value = m ? 0 : 0.8;
    if (!m && active) { unlock(); setTimeout(() => play('success'), 50); }
  }

  return { play, setMuted, setActive, isMuted: () => muted, unlock };
})();
