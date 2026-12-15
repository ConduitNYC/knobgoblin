/**
 * Gnasher Bank engine: Web Audio wrapper around the filterbank kernel.
 * It is an insert effect: SynthEngine.setInsert() routes a source through
 * input -> DSP -> output. Clock-synced LFO and clock-gated envelope.
 * No UI code. Loads in a browser or in Node for tests.
 */
(function (global) {
  'use strict';

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.FilterBankKernel)) {
    require('./dsp/filterbank-kernel.js');
  }
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const D = global.KGDSP;
  const C = D.common;
  const Kernel = D.FilterBankKernel;

  // LFO sync: beats per LFO cycle (0 = free running)
  const SYNC_BEATS = [0, 4, 2, 1, 0.5, 0.25];
  const SYNC_LABELS = ['FREE', '1 BAR', '1/2', '1/4', '1/8', '1/16'];
  // Clock gate: 16th-note ticks per gate
  const GATE_TICKS = [1, 2, 4];

  class FilterBankEngine {
    constructor({ clock } = {}) {
      this.ctx = null;
      this.node = null;
      this.lite = false;
      this.ready = false;
      this.params = C.defaults(Kernel.PARAMS);
      this.clock = clock || null;
      this.lfoSync = 0;
      this.gateTicks = 4;
      this.heldKeys = 0;
      this._readyFns = [];
      if (this.clock) this.clock.subscribe((tick, time, dur) => this.scheduleStep(tick, time, dur));
    }

    init(ctx) {
      if (this.ctx) return this.readyPromise;
      this.ctx = ctx;
      const gain = (v) => {
        const g = ctx.createGain();
        g.gain.value = v;
        return g;
      };
      this.input = gain(1);
      this.output = gain(1);
      this.followOut = gain(1);
      this.cut1In = gain(1);
      this.cut2In = gain(1);
      this.cutIn = gain(1); // both filters
      this.driveIn = gain(1);
      this.cutIn.connect(this.cut1In);
      this.cutIn.connect(this.cut2In);
      // straight through until the DSP is running, so an insert never goes silent
      this.pass = gain(1);
      this.input.connect(this.pass);
      this.pass.connect(this.output);

      const load = KG.loadGoblinWorklets ? KG.loadGoblinWorklets(ctx) : Promise.reject(new Error('no loader'));
      this.readyPromise = load
        .then(() => this._buildWorklet())
        .catch((err) => this._buildLite(err))
        .then(() => {
          this.input.disconnect(this.pass);
          this.pass.disconnect();
          this.ready = true;
          this._readyFns.splice(0).forEach((fn) => fn());
        });
      return this.readyPromise;
    }

    whenReady(fn) {
      if (this.ready) fn();
      else this._readyFns.push(fn);
    }

    _buildWorklet() {
      const node = new global.AudioWorkletNode(this.ctx, 'kg-gnasher', {
        numberOfInputs: 1,
        numberOfOutputs: 2,
        outputChannelCount: [1, 1],
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'speakers',
        processorOptions: { params: Object.assign({}, this.params) },
      });
      this.input.connect(node);
      node.connect(this.output, 0);
      node.connect(this.followOut, 1);
      this.cut1In.connect(node.parameters.get('cut1Mod'));
      this.cut2In.connect(node.parameters.get('cut2Mod'));
      this.driveIn.connect(node.parameters.get('driveMod'));
      this.node = node;
    }

    /** Plain Web Audio stand-in: drive shaper into two biquads. */
    _buildLite(err) {
      this.lite = true;
      this.liteReason = err ? String(err.message || err) : 'unknown';
      const ctx = this.ctx;
      const shaper = ctx.createWaveShaper();
      const f1 = ctx.createBiquadFilter();
      const f2 = ctx.createBiquadFilter();
      const level = ctx.createGain();
      this.input.connect(shaper);
      shaper.connect(f1);
      f1.connect(f2);
      f2.connect(level);
      level.connect(this.output);
      const scale = ctx.createGain();
      scale.gain.value = 800;
      this.cut1In.connect(scale);
      scale.connect(f1.frequency);
      this.liteNodes = { shaper, f1, f2, level };
      this._applyLite();
    }

    _applyLite() {
      const n = this.liteNodes;
      if (!n) return;
      const p = this.params;
      const t = this.ctx.currentTime;
      const types = ['lowpass', 'bandpass', 'highpass', 'notch'];
      const curve = new Float32Array(257);
      const drv = Math.pow(40, p.drive);
      for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(((i / 128) - 1) * drv);
      n.shaper.curve = curve;
      n.f1.type = types[p.mode1];
      n.f2.type = types[p.mode2];
      n.f1.frequency.setTargetAtTime(C.normToHz(p.cut1), t, 0.01);
      n.f2.frequency.setTargetAtTime(C.normToHz(p.cut2), t, 0.01);
      n.f1.Q.setTargetAtTime(0.7 + p.res1 * 18, t, 0.01);
      n.f2.Q.setTargetAtTime(0.7 + p.res2 * 18, t, 0.01);
      n.level.gain.setTargetAtTime(p.output * 1.4, t, 0.01);
    }

    _send(msg) {
      if (this.node) this.node.port.postMessage(msg);
      else if (this.liteNodes && msg.type === 'param') this._applyLite();
    }

    setParam(id, value) {
      const v = C.checkParam(Kernel.SPECS, id, value);
      if (v === null) return false;
      this.params[id] = v;
      if (this.ctx) this._send({ type: 'param', id, value: v });
      return true;
    }

    /** 0 free, 1..5 = 1 bar .. 1/16 per LFO cycle. */
    setLfoSync(index) {
      this.lfoSync = Math.max(0, Math.min(SYNC_BEATS.length - 1, Math.round(Number(index) || 0)));
      this._syncRate();
    }

    setGateTicks(ticks) {
      this.gateTicks = GATE_TICKS.includes(Number(ticks)) ? Number(ticks) : 4;
    }

    _syncRate() {
      const beats = SYNC_BEATS[this.lfoSync];
      if (!beats || !this.clock) return;
      const hz = this.clock.bpm / 60 / beats;
      if (Math.abs(hz - this.params.lfoRate) > 1e-6) this.setParam('lfoRate', hz);
    }

    /** Keyboard / MIDI gate for the envelope's GATE trigger mode. */
    keyGate(down) {
      this.heldKeys = Math.max(0, this.heldKeys + (down ? 1 : -1));
      if (this.params.envTrig !== 1 || !this.ctx) return;
      if (down && this.heldKeys === 1) this._send({ type: 'gate', on: true, time: 0 });
      else if (!down && this.heldKeys === 0) this._send({ type: 'gate', on: false, time: 0 });
    }

    scheduleStep(tick, time, dur) {
      if (!this.ctx) return;
      if (this.lfoSync) {
        this._syncRate();
        const ticksPerCycle = SYNC_BEATS[this.lfoSync] * 4;
        if (ticksPerCycle >= 1 && tick % ticksPerCycle === 0) this._send({ type: 'lfoReset', time });
      }
      if (this.params.envTrig === 1 && tick % this.gateTicks === 0) {
        this._send({ type: 'gate', on: true, time });
        this._send({ type: 'gate', on: false, time: time + dur * this.gateTicks * 0.5 });
      }
    }

    exportState() {
      return { params: Object.assign({}, this.params), lfoSync: this.lfoSync, gateTicks: this.gateTicks };
    }

    importState(state) {
      if (!state) return;
      Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
      this.setLfoSync(state.lfoSync);
      this.setGateTicks(state.gateTicks);
    }
  }

  FilterBankEngine.PARAMS = Kernel.PARAMS;
  FilterBankEngine.SYNC_LABELS = SYNC_LABELS;
  FilterBankEngine.GATE_TICKS = GATE_TICKS;
  KG.FilterBankEngine = FilterBankEngine;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { FilterBankEngine };
  }
})(typeof window !== 'undefined' ? window : globalThis);
