/**
 * Goblin Shredder guitar synth kernel: 6-voice Karplus-Strong physical-modeling
 * string bank + pitch-tracked PolyBLEP synth octave layer + resonant SVF filter
 * + asymmetric diode fuzz + whammy/vibrato. Plain per-sample JS, no Web Audio
 * and no DOM. Runs in an AudioWorklet, in Node tests, and is Rust-portable.
 * Needs dsp-common.js loaded first.
 */
(function (global) {
  'use strict';

  function defineGuitarKernel(scope) {
    const D = (scope.KGDSP = scope.KGDSP || {});
    if (D.GuitarKernel) return D.GuitarKernel;
    const C = D.common;
    const { clamp, flush, polyBlep, normToHz, ceiling, Rng, Lfo, modAt, EventQueue } = C;

    const PARAMS = [
      { id: 'pickPos', min: 0.05, max: 0.5, def: 0.22 }, // pick position along string (bridge..neck)
      { id: 'pickHard', min: 0, max: 1, def: 0.72 }, // 0 soft finger, 1 sharp pick
      { id: 'brightness', min: 0, max: 1, def: 0.7 }, // string loop high-freq retention
      { id: 'decay', min: 0, max: 1, def: 0.75 }, // string sustain length
      { id: 'palmMute', min: 0, max: 1, def: 0 }, // aggressive palm damping
      { id: 'body', min: 0, max: 1, def: 0.35 }, // acoustic / hollow-body resonance
      { id: 'synthMix', min: 0, max: 1, def: 0.25 }, // blend of tracked PolyBLEP synth layer
      { id: 'octMode', min: 0, max: 2, def: 1, step: 1 }, // 0 = -1 OCT, 1 = UNISON, 2 = +1 OCT
      { id: 'filterCut', min: 0, max: 1, def: 0.72 }, // resonant SVF cutoff (20 Hz..20 kHz)
      { id: 'filterRes', min: 0, max: 1, def: 0.2 }, // SVF resonance
      { id: 'envSweep', min: 0, max: 1, def: 0.25 }, // pluck envelope -> filter cutoff sweep
      { id: 'fuzz', min: 0, max: 1, def: 0.15 }, // asymmetric fuzz / amp overdrive
      { id: 'whammy', min: -12, max: 12, def: 0 }, // global pitch bend (semitones)
      { id: 'vibDepth', min: 0, max: 1, def: 0 }, // vibrato depth
      { id: 'vibRate', min: 0.5, max: 12, def: 5.2, curve: 'exp' }, // vibrato Hz
      { id: 'volume', min: 0, max: 1, def: 0.72 },
    ];
    const SPECS = C.specMap(PARAMS);
    const NUM_VOICES = 6;
    const MAX_DELAY = 4096; // supports down to ~12 Hz at 48 kHz
    const OCT_MULT = [0.5, 1, 2];

    class StringVoice {
      constructor(sr) {
        this.sr = sr;
        this.buf = new Float32Array(MAX_DELAY);
        this.write = 0;
        this.active = false;
        this.note = 60;
        this.stringIdx = -1;
        this.age = 0;
        this.baseHz = 261.63;
        this.prev = 0; // loop damping state
        this.dcX = 0;
        this.dcY = 0;
        this.env = 0; // tracked string energy for synth layer & voice culling
        this.synthPhase = 0;
        this.muted = false;
      }

      pluck(note, vel, stringIdx, rng, p) {
        this.note = note;
        this.stringIdx = stringIdx;
        this.baseHz = 440 * Math.pow(2, (note - 69) / 12);
        this.active = true;
        this.muted = false;
        this.age = 0;
        this.prev = 0;
        this.dcX = 0;
        this.dcY = 0;
        this.env = clamp(vel, 0.15, 1);
        this.synthPhase = 0;

        // Fill exactly one period of the delay line with shaped pick noise
        const period = clamp(Math.round(this.sr / this.baseHz), 4, MAX_DELAY - 4);
        const buf = this.buf;
        buf.fill(0);
        const pickOffset = Math.max(1, Math.round(period * clamp(p.pickPos, 0.05, 0.5)));
        // One-pole lowpass coefficient for pick hardness (0 = mellow, 1 = crisp)
        const lpA = 0.08 + p.pickHard * 0.88;
        let lp = 0;
        const raw = new Float32Array(period);
        let mean = 0;
        for (let i = 0; i < period; i++) {
          lp += (rng.next() - lp) * lpA;
          raw[i] = lp;
          mean += lp;
        }
        mean /= period;
        const amp = clamp(vel, 0.15, 1) * 0.85;
        for (let i = 0; i < period; i++) {
          const comb = raw[i] - raw[(i + period - pickOffset) % period] * 0.72;
          buf[i] = (comb - mean * 0.28) * amp;
        }
        this.write = period % MAX_DELAY;
      }

      mute() {
        this.muted = true;
      }

      reset() {
        this.buf.fill(0);
        this.active = false;
        this.muted = false;
        this.prev = 0;
        this.dcX = 0;
        this.dcY = 0;
        this.env = 0;
      }
    }

    class GuitarKernel {
      constructor(sampleRate, seed) {
        this.sr = sampleRate;
        this.p = C.defaults(PARAMS);
        this.rng = new Rng(seed || 606);
        this.lfo = new Lfo(sampleRate, this.rng);
        this.queue = new EventQueue();
        this.frame = 0;
        this.ageClock = 0;

        this.voices = [];
        for (let i = 0; i < NUM_VOICES; i++) this.voices.push(new StringVoice(sampleRate));

        // 2-pole Simper SVF state
        this.ic1 = 0;
        this.ic2 = 0;

        // Woody body resonator (2 gentle bandpass modes ~115 Hz and ~265 Hz)
        this.b1x1 = 0; this.b1x2 = 0; this.b1y1 = 0; this.b1y2 = 0;
        this.b2x1 = 0; this.b2x2 = 0; this.b2y1 = 0; this.b2y2 = 0;
        this._initBody();

        // Output envelope follower (for Patch Bay CV out & filter sweep)
        this.envOut = 0;
        this.envAtk = 1 - Math.exp(-1 / (0.004 * sampleRate));
        this.envRel = 1 - Math.exp(-1 / (0.14 * sampleRate));

        // Smoothed whammy so knob drags don't zipper
        this.whammySmooth = 0;
        this.whammyK = 1 - Math.exp(-1 / (0.008 * sampleRate));

        this._applyLfo();
      }

      _initBody() {
        const makeBp = (hz, q) => {
          const w0 = (C.TWO_PI * hz) / this.sr;
          const alpha = Math.sin(w0) / (2 * q);
          const a0 = 1 + alpha;
          return {
            b0: alpha / a0,
            b2: -alpha / a0,
            a1: (-2 * Math.cos(w0)) / a0,
            a2: (1 - alpha) / a0,
          };
        };
        this.body1 = makeBp(115, 2.8);
        this.body2 = makeBp(265, 3.2);
      }

      _applyLfo() {
        this.lfo.rate = this.p.vibRate;
        this.lfo.wave = 0; // smooth triangle vibrato
      }

      setParam(id, v) {
        const val = C.checkParam(SPECS, id, v);
        if (val === null) return false;
        this.p[id] = val;
        if (id === 'vibRate') this._applyLfo();
        return true;
      }

      schedule(ev, frame) {
        ev.frame = frame === undefined ? this.frame : frame;
        this.queue.push(ev);
      }

      pluck(note, vel = 0.9, stringIdx = -1) {
        const n = clamp(Math.round(Number(note) || 60), 24, 108);
        const v = clamp(Number(vel) || 0.9, 0.1, 1);
        const s = typeof stringIdx === 'number' && stringIdx >= 0 && stringIdx < NUM_VOICES ? stringIdx : -1;

        let voice = null;
        if (s >= 0) {
          // Physical string re-pluck replaces the same string
          voice = this.voices[s];
        } else {
          // Prefer reusing same note, then inactive voice, then oldest voice
          voice =
            this.voices.find((x) => x.active && x.note === n) ||
            this.voices.find((x) => !x.active) ||
            this.voices.reduce((oldest, x) => (x.age < oldest.age ? x : oldest), this.voices[0]);
        }
        voice.pluck(n, v, s, this.rng, this.p);
        voice.age = ++this.ageClock;
      }

      mute(note) {
        for (let i = 0; i < NUM_VOICES; i++) {
          const v = this.voices[i];
          if (v.active && (note === undefined || note === null || v.note === note)) v.mute();
        }
      }

      allOff() {
        for (let i = 0; i < NUM_VOICES; i++) this.voices[i].mute();
      }

      _applyEvent(ev) {
        if (ev.type === 'pluck' || ev.type === 'on') this.pluck(ev.note, ev.vel, ev.string);
        else if (ev.type === 'mute' || ev.type === 'off') this.mute(ev.note);
        else if (ev.type === 'allOff') this.allOff();
      }

      process(out, n, mods, envOutBuf) {
        const p = this.p;
        const sr = this.sr;
        const q = this.queue.items;
        const mPitch = mods && mods.pitch;
        const mCut = mods && mods.cutoff;
        const mFuzz = mods && mods.fuzz;

        const baseBright = p.brightness;
        const baseDecay = p.decay;
        const palmMute = p.palmMute;
        const bodyAmt = p.body;
        const synthMix = p.synthMix;
        const octMult = OCT_MULT[p.octMode] || 1;
        const vibDepth = p.vibDepth * p.vibDepth * 1.5; // up to ±1.5 semitones
        const vol = p.volume;

        // Loop lowpass blend: 0.03 (bright) .. 0.48 (dark/palm-muted)
        const damp = clamp(0.03 + (1 - baseBright) * 0.36 + palmMute * 0.32, 0.02, 0.49);
        // Loop decay factor per cycle, scaled later by pitch so low & high strings decay naturally
        const sustainSecs = 0.25 + baseDecay * baseDecay * 4.5;
        const muteMult = 1 - palmMute * 0.86;

        const b1 = this.body1;
        const b2 = this.body2;

        for (let i = 0; i < n; i++) {
          const f = this.frame + i;
          while (q.length && q[0].frame <= f) this._applyEvent(q.shift());

          this.whammySmooth += (p.whammy - this.whammySmooth) * this.whammyK;
          const vib = this.lfo.tick() * vibDepth;
          const pitchSemi = this.whammySmooth + vib + modAt(mPitch, i) / 100;
          const pitchRatio = Math.pow(2, pitchSemi / 12);

          let stringSum = 0;
          let synthSum = 0;

          for (let vIdx = 0; vIdx < NUM_VOICES; vIdx++) {
            const v = this.voices[vIdx];
            if (!v.active) continue;

            const hz = clamp(v.baseHz * pitchRatio, 20, sr * 0.42);
            const delay = clamp(sr / hz - damp, 2, MAX_DELAY - 3);
            let readPos = v.write - delay;
            if (readPos < 0) readPos += MAX_DELAY;
            const i0 = readPos | 0;
            const i1 = (i0 + 1) % MAX_DELAY;
            const frac = readPos - i0;
            const sample = v.buf[i0] + (v.buf[i1] - v.buf[i0]) * frac;

            // 2-point damping filter (exact `damp` sample group delay)
            const lp = (1 - damp) * sample + damp * v.prev;
            v.prev = sample;

            // Pitch-compensated loop feedback so decay feels consistent across fretboard
            const effSecs = v.muted ? 0.035 : Math.max(0.06, sustainSecs * muteMult);
            const fb = clamp(Math.pow(0.001, 1 / (hz * effSecs)), 0.78, 0.9985);
            const fbSample = flush(lp * fb);

            v.buf[v.write] = fbSample;
            v.write = (v.write + 1) % MAX_DELAY;

            // Gentle DC blocker on voice output
            const dc = sample - v.dcX + 0.995 * v.dcY;
            v.dcX = sample;
            v.dcY = flush(dc);

            stringSum += dc;

            // Track voice energy for synth layer + auto-cull silent strings
            const absS = dc < 0 ? -dc : dc;
            v.env = absS > v.env ? v.env + (absS - v.env) * 0.15 : v.env * 0.9994;
            if (v.env < 1e-4 && absS < 1e-4) {
              v.reset();
              continue;
            }

            // Hybrid PolyBLEP synth layer tracked to string pitch & energy
            if (synthMix > 0.001) {
              const dt = clamp((hz * octMult) / sr, 0.0001, 0.45);
              v.synthPhase += dt;
              if (v.synthPhase >= 1) v.synthPhase -= 1;
              const saw = 2 * v.synthPhase - 1 - polyBlep(v.synthPhase, dt);
              // Slight square sub-bite for GR-300 brassiness
              const sq = (v.synthPhase < 0.5 ? 1 : -1) + polyBlep(v.synthPhase, dt) - polyBlep((v.synthPhase + 0.5) % 1, dt);
              synthSum += (saw * 0.75 + sq * 0.25) * v.env * 1.45;
            }
          }

          // Acoustic / hollow body parallel resonance on string sum
          let bodySig = 0;
          if (bodyAmt > 0.001) {
            const y1 = b1.b0 * stringSum + b1.b2 * this.b1x2 - b1.a1 * this.b1y1 - b1.a2 * this.b1y2;
            this.b1x2 = this.b1x1; this.b1x1 = stringSum;
            this.b1y2 = this.b1y1; this.b1y1 = flush(y1);

            const y2 = b2.b0 * stringSum + b2.b2 * this.b2x2 - b2.a1 * this.b2y1 - b2.a2 * this.b2y2;
            this.b2x2 = this.b2x1; this.b2x1 = stringSum;
            this.b2y2 = this.b2y1; this.b2y1 = flush(y2);

            bodySig = (y1 * 0.9 + y2 * 0.65) * bodyAmt * 1.6;
          }

          // Envelope follower on raw pluck energy (drives filter sweep + Patch Bay CV)
          const rawAbs = stringSum < 0 ? -stringSum : stringSum;
          const kEnv = rawAbs > this.envOut ? this.envAtk : this.envRel;
          this.envOut = flush(this.envOut + (clamp(rawAbs * 2.4, 0, 1) - this.envOut) * kEnv);
          if (envOutBuf) envOutBuf[i] = this.envOut;

          // Blend physical strings + body + tracked synth layer
          let sig = (stringSum + bodySig) * (1 - synthMix * 0.45) + synthSum * synthMix;

          // Asymmetric diode fuzz / amp drive
          const fuzz = clamp(p.fuzz + modAt(mFuzz, i), 0, 1);
          if (fuzz > 0.005) {
            const drive = 1 + fuzz * fuzz * 26;
            const pre = sig * drive;
            // Asymmetric clip adds even + odd harmonics like a vintage pedal
            const clipped = Math.tanh(pre + fuzz * 0.18) - Math.tanh(fuzz * 0.18);
            const trim = 1 / (1 + fuzz * 1.35);
            sig = sig * (1 - fuzz * 0.5) + clipped * trim * (0.65 + fuzz * 0.55);
          }

          // Resonant 2-pole Simper SVF lowpass (for synth-guitar sweeps & wah)
          const cutOct = modAt(mCut, i) + this.envOut * p.envSweep * 3.5;
          const cutHz = clamp(normToHz(p.filterCut) * Math.pow(2, cutOct), 30, sr * 0.42);
          const g = Math.tan((Math.PI * cutHz) / sr);
          const k = 2 - clamp(p.filterRes, 0, 0.96) * 1.88;
          const a1 = 1 / (1 + g * (g + k));
          const a2 = g * a1;
          const a3 = g * a2;
          const v3 = sig - this.ic2;
          const v1 = a1 * this.ic1 + a2 * v3;
          const v2 = this.ic2 + a2 * this.ic1 + a3 * v3;
          this.ic1 = flush(2 * v1 - this.ic1);
          this.ic2 = flush(2 * v2 - this.ic2);

          out[i] = ceiling(v2 * vol * 0.9);
        }
        this.frame += n;
      }
    }

    GuitarKernel.PARAMS = PARAMS;
    GuitarKernel.SPECS = SPECS;
    GuitarKernel.NUM_VOICES = NUM_VOICES;
    D.GuitarKernel = GuitarKernel;
    return GuitarKernel;
  }

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.common)) {
    require('./dsp-common.js');
  }
  defineGuitarKernel(global);
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  KG.DSP = global.KGDSP;
  KG.DSP.defineGuitarKernel = defineGuitarKernel;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { defineGuitarKernel, GuitarKernel: global.KGDSP.GuitarKernel };
  }
})(typeof window !== 'undefined' ? window : globalThis);
