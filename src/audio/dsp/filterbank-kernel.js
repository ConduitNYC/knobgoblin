/**
 * Gnasher Bank kernel (a Filterbank-style dual filter effect), plain per-sample JS.
 *
 * input -> drive -> filter 1 & filter 2 (serial / parallel / difference)
 * Each filter: zero-delay state-variable core with a saturating band state, so
 * it self-oscillates without blowing up. LP/HP are 24 dB (an extra 12 dB stage),
 * BP/notch are 12 dB. Modulation: envelope follower, ADSR (triggered by the
 * follower, an external gate or the LFO) and an LFO.
 *
 * No Web Audio, no DOM. Needs dsp-common.js loaded first.
 */
(function (global) {
  'use strict';

  function defineFilterBankKernel(scope) {
    const D = (scope.KGDSP = scope.KGDSP || {});
    if (D.FilterBankKernel) return D.FilterBankKernel;
    const C = D.common;
    const { clamp, flush, normToHz, ceiling, Rng, Adsr, Lfo, modAt, EventQueue } = C;

    const PARAMS = [
      { id: 'drive', min: 0, max: 1, def: 0.25 },
      { id: 'cut1', min: 0, max: 1, def: 0.6 },
      { id: 'res1', min: 0, max: 1, def: 0.35 },
      { id: 'mode1', min: 0, max: 3, def: 0, step: 1 }, // 0 LP, 1 BP, 2 HP, 3 notch
      { id: 'cut2', min: 0, max: 1, def: 0.45 },
      { id: 'res2', min: 0, max: 1, def: 0.35 },
      { id: 'mode2', min: 0, max: 3, def: 1, step: 1 },
      { id: 'routing', min: 0, max: 2, def: 0, step: 1 }, // 0 serial, 1 parallel, 2 difference
      { id: 'interDrive', min: 0, max: 1, def: 0.2 },
      { id: 'followAmt', min: -1, max: 1, def: 0 },
      { id: 'envAmt', min: -1, max: 1, def: 0.4 },
      { id: 'lfoAmt', min: -1, max: 1, def: 0 },
      { id: 'target', min: 0, max: 2, def: 0, step: 1 }, // 0 both, 1 filter 1, 2 filter 2
      { id: 'attack', min: 0.001, max: 4, def: 0.004, curve: 'exp' },
      { id: 'decay', min: 0.005, max: 6, def: 0.25, curve: 'exp' },
      { id: 'sustain', min: 0, max: 1, def: 0 },
      { id: 'release', min: 0.005, max: 6, def: 0.2, curve: 'exp' },
      { id: 'envTrig', min: 0, max: 2, def: 0, step: 1 }, // 0 follower, 1 gate (clock/MIDI), 2 LFO
      { id: 'threshold', min: 0.02, max: 0.9, def: 0.2 },
      { id: 'lfoRate', min: 0.05, max: 20, def: 1, curve: 'exp' },
      { id: 'lfoWave', min: 0, max: 4, def: 0, step: 1 }, // tri, square, random, noise, saw
      { id: 'mix', min: 0, max: 1, def: 1 },
      { id: 'output', min: 0, max: 1, def: 0.7 },
    ];
    const SPECS = C.specMap(PARAMS);
    const OS = 2;
    const LP = 0;
    const BP = 1;
    const HP = 2;

    /** One filter: optional 12 dB pre-stage (LP/HP) + resonant saturating SVF. */
    class GnashFilter {
      constructor() {
        this.a1 = 0;
        this.a2 = 0; // pre-stage states
        this.b1 = 0;
        this.b2 = 0; // resonant stage states
      }
      process(x, g, k, mode) {
        let input = x;
        if (mode === LP || mode === HP) {
          const pk = 1.414;
          const p1 = 1 / (1 + g * (g + pk));
          const p2 = g * p1;
          const p3 = g * p2;
          const v3 = input - this.a2;
          const v1 = p1 * this.a1 + p2 * v3;
          const v2 = this.a2 + p2 * this.a1 + p3 * v3;
          this.a1 = flush(2 * v1 - this.a1);
          this.a2 = flush(2 * v2 - this.a2);
          input = mode === LP ? v2 : input - pk * v1 - v2;
        }
        const r1 = 1 / (1 + g * (g + k));
        const r2 = g * r1;
        const r3 = g * r2;
        const v3 = input - this.b2;
        const v1 = r1 * this.b1 + r2 * v3;
        const v2 = this.b2 + r2 * this.b1 + r3 * v3;
        // the band state saturates: this is what keeps self-oscillation bounded
        this.b1 = flush(2 * Math.tanh((2 * v1 - this.b1) * 0.5));
        this.b2 = flush(clamp(2 * v2 - this.b2, -4, 4));
        if (mode === LP) return v2;
        if (mode === BP) return v1;
        const hp = input - k * v1 - v2;
        return mode === HP ? hp : hp + v2;
      }
    }

    class FilterBankKernel {
      constructor(sampleRate, seed) {
        this.sr = sampleRate;
        this.p = C.defaults(PARAMS);
        this.rng = new Rng(seed || 777);
        this.env = new Adsr(sampleRate);
        this.lfo = new Lfo(sampleRate, this.rng);
        this.queue = new EventQueue();
        this.frame = 0;
        this.f1 = new GnashFilter();
        this.f2 = new GnashFilter();
        this.follow = 0;
        this.followAtk = 1 - Math.exp(-1 / (0.004 * sampleRate));
        this.followRel = 1 - Math.exp(-1 / (0.12 * sampleRate));
        this.gate = false;
        this.lfoGateOpen = false;
        this._applyEnv();
        this._applyLfo();
      }

      setParam(id, v) {
        const val = C.checkParam(SPECS, id, v);
        if (val === null) return false;
        this.p[id] = val;
        if (id === 'attack' || id === 'decay' || id === 'sustain' || id === 'release') this._applyEnv();
        else if (id === 'lfoRate' || id === 'lfoWave') this._applyLfo();
        else if (id === 'envTrig' && this.gate) this._gate(false);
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

      schedule(ev, frame) {
        ev.frame = frame === undefined ? this.frame : frame;
        this.queue.push(ev);
      }

      _gate(on) {
        if (on === this.gate) return;
        this.gate = on;
        if (on) this.env.trigger();
        else this.env.release();
      }

      _apply(ev) {
        if (ev.type === 'gate') {
          if (this.p.envTrig === 1) this._gate(!!ev.on);
        } else if (ev.type === 'param') this.setParam(ev.id, ev.value);
        else if (ev.type === 'lfoReset') this.lfo.reset();
      }

      /**
       * input/out: Float32Array(n). mods: { cut1, cut2 (octaves), drive (0..1 added) }.
       * followOut: optional Float32Array(n) envelope-follower CV (0..1).
       */
      process(input, out, n, mods, followOut) {
        const q = this.queue.items;
        const m = mods || {};
        let i = 0;
        while (i < n) {
          while (q.length && q[0].frame <= this.frame) this._apply(q.shift());
          const end = q.length ? Math.min(n, i + (q[0].frame - this.frame)) : n;
          for (; i < end; i++) {
            const x = input ? input[i] : 0;
            out[i] = this._tick(x, modAt(m.cut1, i), modAt(m.cut2, i), modAt(m.drive, i), followOut, i);
            this.frame++;
          }
        }
      }

      _tick(x, cut1Mod, cut2Mod, driveMod, followOut, i) {
        const p = this.p;
        const sr = this.sr;

        // Input drive: slightly asymmetric so it grows even harmonics like a hot preamp
        const drv = Math.pow(40, clamp(p.drive + driveMod, 0, 1));
        const pre = Math.tanh(x * drv + 0.12) - 0.11942729853438588; // tanh(0.12)

        // Envelope follower (on the driven input)
        const r = pre < 0 ? -pre : pre;
        this.follow += (r - this.follow) * (r > this.follow ? this.followAtk : this.followRel);
        this.follow = flush(this.follow);
        const follow = clamp(this.follow * 1.6, 0, 1);

        const lfo = this.lfo.tick();
        if (p.envTrig === 0) {
          if (!this.gate && follow > p.threshold) this._gate(true);
          else if (this.gate && follow < p.threshold * 0.6) this._gate(false);
        } else if (p.envTrig === 2) {
          const open = this.lfo.phase < 0.5;
          if (open !== this.lfoGateOpen) {
            this.lfoGateOpen = open;
            this._gate(open);
          }
        }
        const env = this.env.tick();

        const oct = p.followAmt * follow * 5 + p.envAmt * env * 6 + p.lfoAmt * lfo * 4;
        const o1 = (p.target === 2 ? 0 : oct) + cut1Mod;
        const o2 = (p.target === 1 ? 0 : oct) + cut2Mod;
        const fsOs = sr * OS;
        const top = Math.min(20000, fsOs * 0.45);
        const fc1 = clamp(normToHz(p.cut1) * Math.pow(2, o1), 10, top);
        const fc2 = clamp(normToHz(p.cut2) * Math.pow(2, o2), 10, top);
        const g1 = Math.tan((Math.PI * fc1) / fsOs);
        const g2 = Math.tan((Math.PI * fc2) / fsOs);
        const k1 = 2 * (1 - p.res1 * 1.03);
        const k2 = 2 * (1 - p.res2 * 1.03);
        const seed = 1e-6 * this.rng.next();
        const inter = 1 + p.interDrive * 8;

        let acc = 0;
        for (let o = 0; o < OS; o++) {
          const a = this.f1.process(pre + seed, g1, k1, p.mode1);
          let y;
          if (p.routing === 0) {
            y = this.f2.process(Math.tanh(a * inter) / Math.sqrt(inter), g2, k2, p.mode2);
          } else {
            const b = this.f2.process(pre + seed, g2, k2, p.mode2);
            y = p.routing === 1 ? (a + b) * 0.7 : (a - b) * 0.7;
          }
          acc += y;
        }
        const wet = acc / OS;

        if (followOut) followOut[i] = follow;
        return ceiling((x * (1 - p.mix) + wet * p.mix) * p.output * 1.4);
      }
    }

    FilterBankKernel.PARAMS = PARAMS;
    FilterBankKernel.SPECS = SPECS;
    D.FilterBankKernel = FilterBankKernel;
    return FilterBankKernel;
  }

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.common)) {
    require('./dsp-common.js');
  }
  defineFilterBankKernel(global);
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  KG.DSP = global.KGDSP;
  KG.DSP.defineFilterBankKernel = defineFilterBankKernel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defineFilterBankKernel, FilterBankKernel: global.KGDSP.FilterBankKernel };
  }
})(typeof window !== 'undefined' ? window : globalThis);
