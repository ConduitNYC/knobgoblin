/**
 * Flute voice: sine plus two soft harmonics, band-passed breath noise and a
 * shared vibrato. Plain Web Audio nodes, held while the key is down. No UI code.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const PARAMS = [
    { id: 'breath', min: 0, max: 1, def: 0.3 },
    { id: 'tone', min: 0, max: 1, def: 0.4 }, // harmonic brightness
    { id: 'vibDepth', min: 0, max: 1, def: 0.3 },
    { id: 'vibRate', min: 3, max: 8, def: 5.2 },
    { id: 'attack', min: 0.02, max: 0.5, def: 0.09 },
    { id: 'release', min: 0.05, max: 1.5, def: 0.22 },
    { id: 'volume', min: 0, max: 1, def: 0.6 },
  ];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const midiHz = (n) => 440 * Math.pow(2, (n - 69) / 12);
  const MAX_VOICES = 8;

  class FluteEngine {
    constructor() {
      this.ctx = null;
      this.voices = new Map();
      this.params = PARAMS.reduce((o, s) => ((o[s.id] = s.def), o), {});
    }

    init(ctx) {
      if (this.ctx) return;
      this.ctx = ctx;
      this.outputNode = ctx.createGain();
      this.outputNode.gain.value = this.params.volume;

      this.lfo = ctx.createOscillator();
      this.lfo.frequency.value = this.params.vibRate;
      this.depth = ctx.createGain();
      this.depth.gain.value = this.params.vibDepth * 18; // cents
      this.lfo.connect(this.depth);
      this.lfo.start();

      this.noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = this.noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }

    setParam(id, value) {
      const spec = PARAMS.find((s) => s.id === id);
      const n = Number(value);
      if (!spec || !Number.isFinite(n)) return false;
      const v = clamp(n, spec.min, spec.max);
      this.params[id] = v;
      if (!this.ctx) return true;
      const t = this.ctx.currentTime;
      if (id === 'volume') this.outputNode.gain.setTargetAtTime(v, t, 0.02);
      else if (id === 'vibRate') this.lfo.frequency.setTargetAtTime(v, t, 0.02);
      else if (id === 'vibDepth') this.depth.gain.setTargetAtTime(v * 18, t, 0.02);
      return true;
    }

    keyDown(note, vel = 0.9) {
      if (!this.ctx) return;
      this.keyUp(note);
      if (this.voices.size >= MAX_VOICES) this.keyUp(this.voices.keys().next().value);
      const ctx = this.ctx;
      const p = this.params;
      const t = ctx.currentTime;
      const hz = midiHz(note);
      const amp = ctx.createGain();
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(clamp(vel, 0.1, 1) * 0.3, t + p.attack);
      amp.connect(this.outputNode);

      const sources = [1, 2, 3].map((h) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.frequency.value = hz * h;
        g.gain.value = h === 1 ? 1 : (h === 2 ? 0.35 : 0.2) * p.tone;
        this.depth.connect(osc.detune);
        osc.connect(g);
        g.connect(amp);
        osc.start(t);
        return osc;
      });

      const air = ctx.createBufferSource();
      air.buffer = this.noise;
      air.loop = true;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = Math.min(hz * 2, ctx.sampleRate * 0.4);
      band.Q.value = 4;
      const level = ctx.createGain();
      level.gain.value = p.breath;
      air.connect(band);
      band.connect(level);
      level.connect(amp);
      air.start(t);
      sources.push(air);

      this.voices.set(note, { amp, sources });
    }

    keyUp(note) {
      const v = this.voices.get(note);
      if (!v) return;
      this.voices.delete(note);
      const t = this.ctx.currentTime;
      const rel = this.params.release;
      v.amp.gain.cancelScheduledValues(t);
      v.amp.gain.setValueAtTime(v.amp.gain.value, t);
      v.amp.gain.linearRampToValueAtTime(0, t + rel);
      v.sources.forEach((s) => {
        s.stop(t + rel + 0.02);
        if (s.detune && s.frequency) s.onended = () => { try { this.depth.disconnect(s.detune); } catch (_) {} };
      });
    }

    exportState() {
      return { params: Object.assign({}, this.params) };
    }

    importState(state) {
      if (state) Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
    }
  }

  FluteEngine.PARAMS = PARAMS;
  KG.FluteEngine = FluteEngine;
  if (typeof module !== 'undefined' && module.exports) module.exports = { FluteEngine };
})(typeof window !== 'undefined' ? window : globalThis);
