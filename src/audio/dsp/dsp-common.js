/**
 * KnobGoblin DSP common parts: plain per-sample maths with no Web Audio and no DOM.
 *
 * Everything lives inside defineDspCommon() so the exact same source text can be
 * shipped into an AudioWorklet (see worklet-loader.js), run in Node tests, and
 * later be ported line by line to a Rust DSP core.
 */
(function (global) {
  'use strict';

  function defineDspCommon(scope) {
    const D = (scope.KGDSP = scope.KGDSP || {});
    if (D.common) return D.common;

    const TWO_PI = Math.PI * 2;
    const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
    // Very small values are flushed to zero so idle filters never sit on denormals
    const flush = (x) => (x > 1e-20 || x < -1e-20 ? x : 0);

    /** PolyBLEP residual for a unit-height step at phase 0 (t = phase 0..1, dt = phase step). */
    function polyBlep(t, dt) {
      if (t < dt) {
        const x = t / dt;
        return x + x - x * x - 1;
      }
      if (t > 1 - dt) {
        const x = (t - 1) / dt;
        return x * x + x + x + 1;
      }
      return 0;
    }

    /** 0..1 knob position -> 20 Hz .. 20 kHz (10 octaves, exponential). */
    const normToHz = (x) => 20 * Math.pow(1000, x);
    const hzToNorm = (hz) => Math.log(hz / 20) / Math.log(1000);

    /** Transparent below 0.8, soft knee above, never reaches 0.98. */
    function ceiling(x) {
      const a = x < 0 ? -x : x;
      if (a <= 0.8) return x;
      const y = 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18);
      return x < 0 ? -y : y;
    }

    /** xorshift32 white noise in -1..1, seedable so tests are repeatable. */
    class Rng {
      constructor(seed) {
        this.s = (seed >>> 0) || 0x9e3779b9;
      }
      next() {
        let x = this.s;
        x ^= x << 13;
        x ^= x >>> 17;
        x ^= x << 5;
        this.s = x >>> 0;
        return (this.s / 4294967296) * 2 - 1;
      }
    }

    /**
     * Analog-style ADSR. Attack charges towards 1.3 and stops at 1 (reaches 1 in
     * exactly `attack` seconds from 0); decay and release are RC curves that get
     * within 1% of their target in the set time.
     */
    class Adsr {
      constructor(sr) {
        this.sr = sr;
        this.stage = 0; // 0 idle, 1 attack, 2 decay/sustain, 3 release
        this.value = 0;
        this.set(0.005, 0.3, 0.5, 0.2);
      }
      set(a, d, s, r) {
        const sr = this.sr;
        this.sustain = clamp(s, 0, 1);
        this.aK = 1 - Math.exp(-1 / ((Math.max(a, 0.0005) / Math.log(1.3 / 0.3)) * sr));
        this.dK = Math.exp(-1 / ((Math.max(d, 0.0005) / 4.6) * sr));
        this.rK = Math.exp(-1 / ((Math.max(r, 0.0005) / 4.6) * sr));
      }
      trigger() {
        this.stage = 1;
      }
      release() {
        if (this.stage !== 0) this.stage = 3;
      }
      reset() {
        this.stage = 0;
        this.value = 0;
      }
      tick() {
        let v = this.value;
        switch (this.stage) {
          case 1:
            v += (1.3 - v) * this.aK;
            if (v >= 1) {
              v = 1;
              this.stage = 2;
            }
            break;
          case 2:
            v = this.sustain + (v - this.sustain) * this.dK;
            break;
          case 3:
            v *= this.rK;
            if (v < 1e-5) {
              v = 0;
              this.stage = 0;
            }
            break;
          default:
            break;
        }
        this.value = v;
        return v;
      }
    }

    /** LFO: 0 triangle, 1 square, 2 random (sample & hold), 3 noise, 4 saw up. */
    class Lfo {
      constructor(sr, rng) {
        this.sr = sr;
        this.rng = rng;
        this.phase = 0;
        this.rate = 2;
        this.wave = 0;
        this.held = 0;
        this.noise = 0;
        this.wrapped = false;
      }
      reset() {
        this.phase = 0;
      }
      tick() {
        this.phase += this.rate / this.sr;
        this.wrapped = this.phase >= 1;
        if (this.wrapped) {
          this.phase -= Math.floor(this.phase);
          this.held = this.rng.next();
        }
        const p = this.phase;
        switch (this.wave) {
          case 1:
            return p < 0.5 ? 1 : -1;
          case 2:
            return this.held;
          case 3:
            this.noise += (this.rng.next() - this.noise) * 0.35;
            return clamp(this.noise * 1.8, -1, 1);
          case 4:
            return 2 * p - 1;
          default:
            return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
        }
      }
    }

    /**
     * Parameter specs: { id, min, max, def, step?, curve?: 'exp' }.
     * toNorm/fromNorm map a value to a 0..1 knob position (exp params are log-tapered).
     */
    function toNorm(spec, v) {
      if (spec.curve === 'exp') return Math.log(v / spec.min) / Math.log(spec.max / spec.min);
      return (v - spec.min) / (spec.max - spec.min);
    }
    function fromNorm(spec, t) {
      const x = clamp(t, 0, 1);
      if (spec.curve === 'exp') return spec.min * Math.pow(spec.max / spec.min, x);
      return spec.min + x * (spec.max - spec.min);
    }
    function checkParam(specs, id, v) {
      const spec = specs[id];
      const n = Number(v);
      if (!spec || !Number.isFinite(n)) return null;
      let out = clamp(n, spec.min, spec.max);
      if (spec.step) out = clamp(Math.round(out / spec.step) * spec.step, spec.min, spec.max);
      return out;
    }
    function specMap(list) {
      const map = {};
      list.forEach((s) => {
        map[s.id] = s;
      });
      return map;
    }
    function defaults(list) {
      const out = {};
      list.forEach((s) => {
        out[s.id] = s.def;
      });
      return out;
    }

    /** Value of an a-rate input at sample i: Web Audio sends a 1-long array when constant. */
    const modAt = (a, i) => (typeof a === 'number' ? a : a ? (a.length > 1 ? a[i] : a[0]) : 0);

    /**
     * Sorted queue of timed events, applied by frame inside process().
     * Events at or before the current frame run immediately.
     */
    class EventQueue {
      constructor() {
        this.items = [];
      }
      push(ev) {
        const q = this.items;
        let i = q.length;
        while (i > 0 && q[i - 1].frame > ev.frame) i--;
        q.splice(i, 0, ev);
      }
      clear() {
        this.items.length = 0;
      }
    }

    D.common = {
      TWO_PI, clamp, flush, polyBlep, normToHz, hzToNorm, ceiling, Rng, Adsr, Lfo,
      toNorm, fromNorm, checkParam, specMap, defaults, modAt, EventQueue,
    };
    return D.common;
  }

  defineDspCommon(global);
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  KG.DSP = global.KGDSP;
  KG.DSP.defineDspCommon = defineDspCommon;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defineDspCommon, common: global.KGDSP.common };
  }
})(typeof window !== 'undefined' ? window : globalThis);
