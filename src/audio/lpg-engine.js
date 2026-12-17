/**
 * LPG Groovebox engine: Web Audio wrapper around LpgKernel plus an 8-step
 * probability sequencer on the shared LookaheadClock. No UI code.
 */
(function (global) {
  'use strict';

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.LpgKernel)) {
    require('./dsp/lpg-kernel.js');
  }
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const D = global.KGDSP;
  const C = D.common;
  const Kernel = D.LpgKernel;

  const SCALE = [0, 2, 3, 5, 7, 10, 12, 14];
  const DEFAULT_STEPS = [
    [1, 0, 1], [0, 2, 0], [1, 4, 0], [1, 3, 0], [1, 5, 1], [0, 4, 0], [1, 6, 0], [1, 2, 0],
  ];
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const midiHz = (n) => 440 * Math.pow(2, (n - 69) / 12);

  class LpgEngine {
    constructor({ clock, random } = {}) {
      this.ctx = null;
      this.node = null;
      this.lite = false;
      this.ready = false;
      this.running = false;
      this.prob = 0.85;
      this.params = C.defaults(Kernel.PARAMS);
      this.steps = DEFAULT_STEPS.map(([on, note, accent]) => ({ on: !!on, note, accent: !!accent }));
      this.random = random || Math.random;
      this.clock = clock || null;
      this.visualQueue = [];
      this._readyFns = [];
      if (this.clock) this.clock.subscribe((tick, time) => this.scheduleStep(tick, time));
    }

    init(ctx) {
      if (this.ctx) return this.readyPromise;
      this.ctx = ctx;
      this.outputNode = ctx.createGain();
      const load = KG.loadGoblinWorklets ? KG.loadGoblinWorklets(ctx) : Promise.reject(new Error('no loader'));
      this.readyPromise = load
        .then(() => this._buildWorklet())
        .catch(() => this._buildLite())
        .then(() => {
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
      this.node = new global.AudioWorkletNode(this.ctx, 'kg-lpg', {
        numberOfInputs: 0,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        processorOptions: { params: Object.assign({}, this.params) },
      });
      this.node.connect(this.outputNode);
    }

    /** Same kernel on the main thread when AudioWorklet isn't available. */
    _buildLite() {
      if (!this.ctx.createScriptProcessor) return;
      this.lite = true;
      const k = new Kernel(this.ctx.sampleRate);
      Object.keys(this.params).forEach((id) => k.setParam(id, this.params[id]));
      const sp = this.ctx.createScriptProcessor(512, 0, 1);
      sp.onaudioprocess = (e) => {
        const out = e.outputBuffer.getChannelData(0);
        k.frame = Math.round(e.playbackTime * this.ctx.sampleRate);
        k.process(out, out.length);
      };
      sp.connect(this.outputNode);
      this.liteKernel = k;
      this.liteNode = sp;
    }

    _send(msg) {
      if (this.node) this.node.port.postMessage(msg);
      else if (this.liteKernel) {
        const k = this.liteKernel;
        if (msg.type === 'param') k.setParam(msg.id, msg.value);
        else k.schedule(msg, Math.round((msg.time || this.ctx.currentTime) * k.sr));
      }
    }

    setParam(id, value) {
      const v = C.checkParam(Kernel.SPECS, id, value);
      if (v === null) return false;
      this.params[id] = v;
      if (this.ctx) this._send({ type: 'param', id, value: v });
      return true;
    }

    setProb(p) {
      const v = Number(p);
      if (Number.isFinite(v)) this.prob = clamp(v, 0.1, 1);
    }

    strike(vel = 1, hz = this.params.pitch, time = 0) {
      if (!this.ctx) return;
      this._send({ type: 'strike', vel, hz, time });
      this.visualQueue.push({ time: time || this.ctx.currentTime, step: -1 });
    }

    /** Keyboard, chord pads and MIDI. */
    keyDown(note, vel = 0.9) {
      this.strike(vel, midiHz(note));
    }

    setRunning(on) {
      this.running = !!on;
      if (this.clock && this.clock.setHold) this.clock.setHold('lpg', this.running);
    }

    mutate() {
      this.steps.forEach((s) => {
        if (this.random() < 0.45) s.on = !s.on;
        if (this.random() < 0.55) s.note = Math.floor(this.random() * SCALE.length);
        s.accent = this.random() < 0.25;
      });
    }

    scheduleStep(tick, time) {
      if (!this.ctx || !this.running) return;
      const idx = tick % 8;
      const step = this.steps[idx];
      this.visualQueue.push({ time, step: idx });
      if (this.visualQueue.length > 48) this.visualQueue.shift();
      if (!step.on || this.random() > this.prob) return;
      const hz = this.params.pitch * Math.pow(2, SCALE[step.note] / 12);
      this._send({ type: 'strike', vel: step.accent ? 1.2 : 0.85, hz, time });
    }

    drainVisual(now) {
      const out = [];
      while (this.visualQueue.length && this.visualQueue[0].time <= now) out.push(this.visualQueue.shift());
      return out;
    }

    stop() {
      this.setRunning(false);
      if (this.ctx) this._send({ type: 'allOff' });
    }

    exportState() {
      return { params: Object.assign({}, this.params), prob: this.prob, steps: this.steps.map((s) => Object.assign({}, s)) };
    }

    importState(state) {
      if (!state) return;
      Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
      if (state.prob !== undefined) this.setProb(state.prob);
      if (Array.isArray(state.steps) && state.steps.length === 8) {
        this.steps = state.steps.map((s) => ({
          on: !!s.on,
          note: clamp(Math.round(Number(s.note) || 0), 0, SCALE.length - 1),
          accent: !!s.accent,
        }));
      }
    }
  }

  LpgEngine.PARAMS = Kernel.PARAMS;
  LpgEngine.SCALE = SCALE;
  KG.LpgEngine = LpgEngine;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { LpgEngine };
  }
})(typeof window !== 'undefined' ? window : globalThis);
