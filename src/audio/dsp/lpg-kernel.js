/**
 * West Coast LPG voice: phase-modulated complex oscillator, wavefolder and a
 * dual-stage "vactrol" low-pass gate, with a cycling function generator.
 * Plain per-sample JS, no Web Audio or DOM. Ported from the West Coast LPG
 * Groovebox. Needs dsp-common.js loaded first.
 */
(function (global) {
  'use strict';

  function defineLpgKernel(scope) {
    const D = (scope.KGDSP = scope.KGDSP || {});
    if (D.LpgKernel) return D.LpgKernel;
    const C = D.common;
    const { clamp, flush, EventQueue } = C;

    const PARAMS = [
      { id: 'pitch', min: 40, max: 440, def: 110 },
      { id: 'modRatio', min: 0.25, max: 6, def: 1.5 },
      { id: 'fmIndex', min: 0, max: 8, def: 1.8 },
      { id: 'fold', min: 1, max: 8, def: 2.4 },
      { id: 'symmetry', min: -0.5, max: 0.5, def: 0.08 },
      { id: 'lpgMode', min: 0, max: 2, def: 2, step: 1 }, // 0 LP, 1 VCA, 2 BOTH
      { id: 'decay', min: 0.04, max: 2, def: 0.38 },
      { id: 'cutoff', min: 0.05, max: 1, def: 0.65 },
      { id: 'res', min: 0, max: 0.85, def: 0.22 },
      { id: 'lfoRate', min: 0.05, max: 12, def: 0.65 },
      { id: 'lfoDepth', min: 0, max: 1, def: 0.35 },
      { id: 'lfoDest', min: 0, max: 2, def: 0, step: 1 }, // 0 FM, 1 FOLD, 2 DECAY
      { id: 'volume', min: 0, max: 1, def: 0.55 },
    ];
    const SPECS = C.specMap(PARAMS);
    const SMOOTHED = ['modRatio', 'fmIndex', 'fold', 'symmetry', 'decay', 'cutoff', 'res', 'volume', 'lfoRate', 'lfoDepth'];

    class LpgKernel {
      constructor(sampleRate) {
        this.sr = sampleRate || 48000;
        this.p = C.defaults(PARAMS);
        this.s = Object.assign({}, this.p);
        this.queue = new EventQueue();
        this.frame = 0;
        this.hz = this.p.pitch;
        this.carrier = 0;
        this.mod = 0;
        this.lfo = 0;
        this.fast = 0;
        this.slow = 0;
        this.lp1 = 0;
        this.lp2 = 0;
        this.dcX = 0;
        this.dcY = 0;
      }

      setParam(id, value) {
        const v = C.checkParam(SPECS, id, value);
        if (v === null) return false;
        this.p[id] = v;
        if (id === 'pitch') this.hz = v;
        return true;
      }

      /** ev: { type: 'strike', vel, hz } or { type: 'allOff' }, run at `frame`. */
      schedule(ev, frame) {
        this.queue.push(Object.assign({ frame }, ev));
      }

      strike(vel = 1, hz) {
        if (Number.isFinite(hz) && hz > 20) this.hz = hz;
        const v = clamp(Number.isFinite(vel) ? vel : 1, 0.1, 1.5);
        this.fast = Math.min(1, this.fast + v);
        this.slow = Math.min(1, this.slow + v * 0.85);
      }

      _apply(ev) {
        if (ev.type === 'strike') this.strike(ev.vel, ev.hz);
        else if (ev.type === 'allOff') {
          this.fast = 0;
          this.slow = 0;
          this.queue.clear();
        }
      }

      process(out, n, envOutBuf) {
        const p = this.p;
        const s = this.s;
        const sr = this.sr;
        const q = this.queue.items;
        for (let i = 0; i < n; i++) {
          while (q.length && q[0].frame <= this.frame + i) this._apply(q.shift());
          for (let k = 0; k < SMOOTHED.length; k++) {
            const id = SMOOTHED[k];
            s[id] += (p[id] - s[id]) * 0.002;
          }

          this.lfo = (this.lfo + s.lfoRate / sr) % 1;
          const lfo = Math.sin(this.lfo * Math.PI * 2) * s.lfoDepth;
          let fm = s.fmIndex;
          let fold = s.fold;
          let dec = s.decay;
          if (p.lfoDest === 0) fm = Math.max(0, fm + lfo * 3);
          else if (p.lfoDest === 1) fold = Math.max(1, fold + lfo * 2.5);
          else dec = Math.max(0.04, dec + lfo * 0.4);

          this.fast = flush(this.fast * Math.exp(-1 / (Math.max(0.01, dec * 0.22) * sr)));
          this.slow = flush(this.slow * Math.exp(-1 / (Math.max(0.04, dec * 1.35) * sr)));
          const env = clamp(this.fast * 0.55 + this.slow * 0.45, 0, 1);

          const hz = clamp(this.hz, 20, 4000);
          this.mod = (this.mod + (hz * s.modRatio) / sr) % 1;
          this.carrier = (this.carrier + hz / sr) % 1;
          const x = (Math.sin(this.carrier * Math.PI * 2 + Math.sin(this.mod * Math.PI * 2) * fm) + s.symmetry) * fold;
          const folded = Math.sin(x * 1.5707963) * 0.75 + Math.tanh(x * 0.6) * 0.25;

          const fc = clamp(70 + Math.pow(env * s.cutoff, 1.7) * 9500, 40, sr * 0.42);
          const g = Math.min(0.85, 2 * Math.sin((Math.PI * fc) / sr));
          const fb = this.lp1 - this.lp2;
          this.lp1 = flush(this.lp1 + g * (folded - this.lp1 + fb * s.res * 1.4));
          this.lp2 = flush(this.lp2 + g * (this.lp1 - this.lp2));

          // LP and BOTH close fully when the vactrol is dark, so an idle voice never drones in the mix.
          const gate = Math.min(1, env * 8);
          let v;
          if (p.lpgMode === 0) v = this.lp2 * gate;
          else if (p.lpgMode === 1) v = folded * env;
          else v = this.lp2 * (0.25 + 0.75 * env) * gate;

          const y = flush(v - this.dcX + 0.995 * this.dcY);
          this.dcX = v;
          this.dcY = y;
          const lim = Math.tanh(y * s.volume * 1.35);
          out[i] = Number.isFinite(lim) ? lim : 0;
          if (envOutBuf) envOutBuf[i] = env;
        }
        this.frame += n;
      }
    }

    LpgKernel.PARAMS = PARAMS;
    LpgKernel.SPECS = SPECS;
    D.LpgKernel = LpgKernel;
    return LpgKernel;
  }

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.common)) {
    require('./dsp-common.js');
  }
  defineLpgKernel(global);
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  KG.DSP = global.KGDSP;
  KG.DSP.defineLpgKernel = defineLpgKernel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defineLpgKernel, LpgKernel: global.KGDSP.LpgKernel };
  }
})(typeof window !== 'undefined' ? window : globalThis);
