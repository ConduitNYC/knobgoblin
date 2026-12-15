/**
 * Goblin-101 mono synth kernel (an SH-101-style voice), plain per-sample JS.
 *
 * VCO (PolyBLEP saw + pulse, sub oscillator, noise) -> 4-pole OTA ladder VCF
 * (zero-delay feedback, tanh input stage, self-oscillates, 2x oversampled)
 * -> VCA (envelope or gate). One ADSR, one LFO, portamento, last-note priority.
 *
 * No Web Audio, no DOM: runs in an AudioWorklet, in Node tests, and is the
 * reference for a later Rust port. Needs dsp-common.js loaded first.
 */
(function (global) {
  'use strict';

  function defineMono101Kernel(scope) {
    const D = (scope.KGDSP = scope.KGDSP || {});
    if (D.Mono101Kernel) return D.Mono101Kernel;
    const C = D.common;
    const { clamp, flush, polyBlep, normToHz, ceiling, Rng, Adsr, Lfo, modAt, EventQueue } = C;

    const PARAMS = [
      { id: 'range', min: 0, max: 3, def: 1, step: 1 }, // 16' 8' 4' 2'
      { id: 'tune', min: -100, max: 100, def: 0 }, // cents
      { id: 'bend', min: -12, max: 12, def: 0 }, // semitones
      { id: 'vibrato', min: 0, max: 1, def: 0 }, // LFO -> pitch
      { id: 'pw', min: 0, max: 1, def: 0.3 }, // 0 = square, 1 = thin pulse
      { id: 'pwSource', min: 0, max: 2, def: 1, step: 1 }, // 0 LFO, 1 manual, 2 env
      { id: 'saw', min: 0, max: 1, def: 0.8 },
      { id: 'pulse', min: 0, max: 1, def: 0 },
      { id: 'sub', min: 0, max: 1, def: 0.5 },
      { id: 'noise', min: 0, max: 1, def: 0 },
      { id: 'subMode', min: 0, max: 2, def: 0, step: 1 }, // 0 -1oct sq, 1 -2oct sq, 2 -2oct 25%
      { id: 'cutoff', min: 0, max: 1, def: 0.45 },
      { id: 'res', min: 0, max: 1, def: 0.25 },
      { id: 'envMod', min: 0, max: 1, def: 0.4 },
      { id: 'lfoMod', min: 0, max: 1, def: 0 },
      { id: 'kybd', min: 0, max: 1, def: 0.5 },
      { id: 'vcaMode', min: 0, max: 1, def: 0, step: 1 }, // 0 env, 1 gate
      { id: 'attack', min: 0.0015, max: 4, def: 0.003, curve: 'exp' },
      { id: 'decay', min: 0.002, max: 10, def: 0.35, curve: 'exp' },
      { id: 'sustain', min: 0, max: 1, def: 0.35 },
      { id: 'release', min: 0.002, max: 10, def: 0.12, curve: 'exp' },
      { id: 'envTrig', min: 0, max: 2, def: 0, step: 1 }, // 0 gate+trig, 1 gate (legato), 2 LFO
      { id: 'lfoRate', min: 0.1, max: 30, def: 4, curve: 'exp' },
      { id: 'lfoWave', min: 0, max: 3, def: 0, step: 1 }, // 0 tri, 1 square, 2 random, 3 noise
      { id: 'porta', min: 0, max: 2, def: 0, step: 1 }, // 0 off, 1 on, 2 auto (legato only)
      { id: 'glide', min: 0.005, max: 3, def: 0.12, curve: 'exp' }, // seconds to reach the note
      { id: 'volume', min: 0, max: 1, def: 0.7 },
    ];
    const SPECS = C.specMap(PARAMS);
    const RANGE_OCT = [-1, 0, 1, 2];
    const OS = 2; // filter oversampling

    /** Sub oscillator level for a 2-bit count of main-oscillator cycles. */
    function subLevel(mode, count) {
      if (mode === 0) return count & 1 ? -1 : 1;
      if (mode === 1) return count & 2 ? -1 : 1;
      return count === 0 ? 1 : -1;
    }

    class Mono101Kernel {
      constructor(sampleRate, seed) {
        this.sr = sampleRate;
        this.p = C.defaults(PARAMS);
        this.rng = new Rng(seed || 101);
        this.env = new Adsr(sampleRate);
        this.lfo = new Lfo(sampleRate, this.rng);
        this.queue = new EventQueue();
        this.frame = 0;

        this.stack = []; // held notes, last = sounding
        this.gate = false;
        this.gateLevel = 0;
        this.gateK = 1 - Math.exp(-1 / (0.001 * sampleRate));
        this.target = 60;
        this.current = 60;
        this.gliding = false;

        this.phase = 0;
        this.subCount = 0;
        this.s = [0, 0, 0, 0]; // ladder states

        this._applyEnv();
        this._applyLfo();
        this._applyGlide();
      }

      /* ---------- control ---------- */

      setParam(id, v) {
        const val = C.checkParam(SPECS, id, v);
        if (val === null) return false;
        this.p[id] = val;
        if (id === 'attack' || id === 'decay' || id === 'sustain' || id === 'release') this._applyEnv();
        else if (id === 'lfoRate' || id === 'lfoWave') this._applyLfo();
        else if (id === 'glide') this._applyGlide();
        return true;
      }

      _applyEnv() {
        const p = this.p;
        this.env.set(p.attack, p.decay, p.sustain, p.release);
      }
      _applyLfo() {
        this.lfo.rate = this.p.lfoRate;
        this.lfo.wave = this.p.lfoWave;
      }
      _applyGlide() {
        this.glideK = 1 - Math.exp(-1 / ((Math.max(this.p.glide, 0.0005) / 4.6) * this.sr));
      }

      /** Queue an event { type: 'on'|'off'|'allOff', note } at an absolute frame. */
      schedule(ev, frame) {
        ev.frame = frame === undefined ? this.frame : frame;
        this.queue.push(ev);
      }

      noteOn(note) {
        const legato = this.stack.length > 0;
        const i = this.stack.indexOf(note);
        if (i >= 0) this.stack.splice(i, 1);
        this.stack.push(note);
        this.target = note;
        const porta = this.p.porta;
        this.gliding = porta === 1 || (porta === 2 && legato);
        if (!legato || this.p.envTrig !== 1) this.env.trigger();
        if (!legato && this.p.envTrig === 2) this.lfo.reset();
        this.gate = true;
      }

      noteOff(note) {
        const i = this.stack.indexOf(note);
        if (i < 0) return;
        const wasTop = i === this.stack.length - 1;
        this.stack.splice(i, 1);
        if (this.stack.length) {
          if (wasTop) {
            this.target = this.stack[this.stack.length - 1];
            this.gliding = this.p.porta !== 0;
          }
          return;
        }
        this.gate = false;
        this.env.release();
      }

      allOff() {
        this.stack.length = 0;
        this.gate = false;
        this.env.release();
      }

      _apply(ev) {
        if (ev.type === 'on') this.noteOn(ev.note);
        else if (ev.type === 'off') this.noteOff(ev.note);
        else if (ev.type === 'allOff') this.allOff();
        else if (ev.type === 'param') this.setParam(ev.id, ev.value);
      }

      /* ---------- audio ---------- */

      /**
       * out: Float32Array(n) audio. mods: { pitch (cents), cutoff (octaves), pw (-1..1) }
       * as numbers or a-rate arrays. envOut / lfoOut: optional Float32Array(n) CV taps.
       */
      process(out, n, mods, envOut, lfoOut) {
        const q = this.queue.items;
        const m = mods || {};
        let i = 0;
        while (i < n) {
          while (q.length && q[0].frame <= this.frame) this._apply(q.shift());
          const end = q.length ? Math.min(n, i + (q[0].frame - this.frame)) : n;
          for (; i < end; i++) {
            out[i] = this._tick(modAt(m.pitch, i), modAt(m.cutoff, i), modAt(m.pw, i), envOut, lfoOut, i);
            this.frame++;
          }
        }
      }

      _tick(pitchMod, cutoffMod, pwMod, envOut, lfoOut, i) {
        const p = this.p;
        const sr = this.sr;

        // Modulator
        const lfo = this.lfo.tick();
        if (this.lfo.wrapped && p.envTrig === 2 && this.gate) this.env.trigger();

        // Portamento
        if (this.gliding) {
          this.current += (this.target - this.current) * this.glideK;
          if (Math.abs(this.target - this.current) < 1e-4) {
            this.current = this.target;
            this.gliding = false;
          }
        } else {
          this.current = this.target;
        }

        const env = this.env.tick();

        // VCO
        const semis = this.current - 69 + 12 * RANGE_OCT[p.range] + p.tune / 100 + p.bend +
          p.vibrato * p.vibrato * lfo * 12 + pitchMod / 100;
        const freq = 440 * Math.pow(2, semis / 12);
        const dt = clamp(freq / sr, 1e-7, 0.45);
        let ph = this.phase + dt;
        if (ph >= 1) {
          ph -= 1;
          this.subCount = (this.subCount + 1) & 3;
        }
        this.phase = ph;

        const saw = 2 * ph - 1 - polyBlep(ph, dt);

        let pwAmt = p.pw;
        if (p.pwSource === 0) pwAmt *= lfo * 0.5 + 0.5;
        else if (p.pwSource === 2) pwAmt *= env;
        const width = clamp(0.5 - 0.45 * pwAmt + pwMod * 0.45, 0.05, 0.95);
        let pulseFrac = ph - width;
        if (pulseFrac < 0) pulseFrac += 1;
        const pulse = (ph < width ? 1 : -1) + polyBlep(ph, dt) - polyBlep(pulseFrac, dt);

        const mode = p.subMode;
        const c = this.subCount;
        let sub = subLevel(mode, c);
        if (ph < dt) sub += ((sub - subLevel(mode, (c + 3) & 3)) / 2) * polyBlep(ph, dt);
        else if (ph > 1 - dt) sub += ((subLevel(mode, (c + 1) & 3) - sub) / 2) * polyBlep(ph, dt);

        const noise = this.rng.next();
        const mix = (saw * p.saw + pulse * p.pulse + sub * p.sub + noise * p.noise * 0.7) * 0.45;

        // VCF
        const oct = p.envMod * env * 7 + p.lfoMod * lfo * 2.5 + (p.kybd * (this.current - 60)) / 12 + cutoffMod;
        const fsOs = sr * OS;
        const fc = clamp(normToHz(p.cutoff) * Math.pow(2, oct), 8, Math.min(20000, fsOs * 0.45));
        const y = this._ladder(mix + 1e-6 * this.rng.next(), fc, p.res * 4.3, fsOs);

        // VCA
        this.gateLevel += ((this.gate ? 1 : 0) - this.gateLevel) * this.gateK;
        const amp = p.vcaMode === 1 ? this.gateLevel : env;

        if (envOut) envOut[i] = env;
        if (lfoOut) lfoOut[i] = lfo;
        return ceiling(y * amp * p.volume * 1.6);
      }

      /** 4 TPT one-pole stages with global feedback k, solved without a unit delay. */
      _ladder(x, fc, k, fsOs) {
        const g = Math.tan((Math.PI * fc) / fsOs);
        const G = g / (1 + g);
        const b = 1 / (1 + g);
        const G2 = G * G;
        const G4 = G2 * G2;
        const s = this.s;
        let acc = 0;
        for (let o = 0; o < OS; o++) {
          const S = G2 * G * b * s[0] + G2 * b * s[1] + G * b * s[2] + b * s[3];
          const u = Math.tanh((x - k * S) / (1 + k * G4));
          let v = (u - s[0]) * G;
          const y1 = v + s[0];
          s[0] = flush(y1 + v);
          v = (y1 - s[1]) * G;
          const y2 = v + s[1];
          s[1] = flush(y2 + v);
          v = (y2 - s[2]) * G;
          const y3 = v + s[2];
          s[2] = flush(y3 + v);
          v = (y3 - s[3]) * G;
          const y4 = v + s[3];
          s[3] = flush(y4 + v);
          acc += y4;
        }
        return acc / OS;
      }
    }

    Mono101Kernel.PARAMS = PARAMS;
    Mono101Kernel.SPECS = SPECS;
    Mono101Kernel.RANGE_OCT = RANGE_OCT;
    D.Mono101Kernel = Mono101Kernel;
    return Mono101Kernel;
  }

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.common)) {
    require('./dsp-common.js');
  }
  defineMono101Kernel(global);
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  KG.DSP = global.KGDSP;
  KG.DSP.defineMono101Kernel = defineMono101Kernel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defineMono101Kernel, Mono101Kernel: global.KGDSP.Mono101Kernel };
  }
})(typeof window !== 'undefined' ? window : globalThis);
