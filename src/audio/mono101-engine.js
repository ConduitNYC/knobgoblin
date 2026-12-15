/**
 * Goblin-101 engine: Web Audio wrapper around the mono101 kernel, plus the
 * arpeggiator and the 100-step sequencer, both locked to the shared
 * LookaheadClock. No UI code. Loads in a browser or in Node for tests.
 */
(function (global) {
  'use strict';

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.Mono101Kernel)) {
    require('./dsp/mono101-kernel.js');
  }
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const D = global.KGDSP;
  const C = D.common;
  const Kernel = D.Mono101Kernel;

  const MAX_STEPS = 100;
  const ARP_MODES = ['off', 'up', 'updown', 'down'];
  const GATE = 0.5; // arp / sequencer gate length as a share of a step

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  class Mono101Engine {
    constructor({ clock } = {}) {
      this.ctx = null;
      this.node = null;
      this.lite = false;
      this.ready = false;
      this.params = C.defaults(Kernel.PARAMS);
      this.clock = clock || null;

      this.arp = { mode: 0, octaves: 1, latch: false };
      this.stepTicks = 1; // 1 = 16ths, 2 = 8ths (arp and sequencer)
      this.seq = { steps: [], playing: false, recording: false, pos: 0, transpose: 0 };

      this.held = []; // keys physically down, in press order
      this.latched = [];
      this._arpIndex = 0;
      this._seqNote = null; // note left sounding by a tie
      this._liteStack = [];
      this.visualQueue = [];
      this.onNote = null; // (note, time) for quests and takes
      this._readyFns = [];
      if (this.clock) this.clock.subscribe((tick, time, dur) => this.scheduleStep(tick, time, dur));
    }

    /* ---------- audio graph ---------- */

    /** Builds the graph. Inputs/outputs exist at once; the DSP arrives when the worklet loads. */
    init(ctx) {
      if (this.ctx) return this.readyPromise;
      this.ctx = ctx;
      const gain = (v) => {
        const g = ctx.createGain();
        g.gain.value = v;
        return g;
      };
      this.outputNode = gain(1);
      this.envOut = gain(1);
      this.lfoOut = gain(1);
      this.pitchIn = gain(1); // cents
      this.cutoffIn = gain(1); // octaves
      this.pwIn = gain(1); // -1..1

      const load = KG.loadGoblinWorklets ? KG.loadGoblinWorklets(ctx) : Promise.reject(new Error('no loader'));
      this.readyPromise = load
        .then(() => this._buildWorklet())
        .catch((err) => this._buildLite(err))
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
      const node = new global.AudioWorkletNode(this.ctx, 'kg-mono101', {
        numberOfInputs: 0,
        numberOfOutputs: 3,
        outputChannelCount: [1, 1, 1],
        processorOptions: { params: Object.assign({}, this.params) },
      });
      node.connect(this.outputNode, 0);
      node.connect(this.envOut, 1);
      node.connect(this.lfoOut, 2);
      this.pitchIn.connect(node.parameters.get('pitchMod'));
      this.cutoffIn.connect(node.parameters.get('cutoffMod'));
      this.pwIn.connect(node.parameters.get('pwMod'));
      this.node = node;
    }

    /** Plain Web Audio stand-in for browsers without AudioWorklet: saw + sub, 24 dB LP. */
    _buildLite(err) {
      this.lite = true;
      this.liteReason = err ? String(err.message || err) : 'unknown';
      const ctx = this.ctx;
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      const sub = ctx.createOscillator();
      sub.type = 'square';
      const oscGain = ctx.createGain();
      const subGain = ctx.createGain();
      const f1 = ctx.createBiquadFilter();
      const f2 = ctx.createBiquadFilter();
      f1.type = f2.type = 'lowpass';
      const vca = ctx.createGain();
      vca.gain.value = 0;
      const cutScale = ctx.createGain();
      cutScale.gain.value = 800; // octaves -> rough Hz swing
      osc.connect(oscGain);
      sub.connect(subGain);
      oscGain.connect(f1);
      subGain.connect(f1);
      f1.connect(f2);
      f2.connect(vca);
      vca.connect(this.outputNode);
      this.pitchIn.connect(osc.detune);
      this.pitchIn.connect(sub.detune);
      this.cutoffIn.connect(cutScale);
      cutScale.connect(f1.frequency);
      cutScale.connect(f2.frequency);
      osc.start();
      sub.start();
      this.liteNodes = { osc, sub, oscGain, subGain, f1, f2, vca };
      this._applyLite();
    }

    _applyLite() {
      const n = this.liteNodes;
      if (!n) return;
      const p = this.params;
      const t = this.ctx.currentTime;
      n.oscGain.gain.setTargetAtTime((p.saw + p.pulse) * 0.3, t, 0.01);
      n.subGain.gain.setTargetAtTime(p.sub * 0.3, t, 0.01);
      const hz = C.normToHz(p.cutoff);
      n.f1.frequency.setTargetAtTime(hz, t, 0.01);
      n.f2.frequency.setTargetAtTime(hz, t, 0.01);
      n.f2.Q.setTargetAtTime(0.7 + p.res * 14, t, 0.01);
    }

    _liteNote(type, note, time) {
      const n = this.liteNodes;
      const p = this.params;
      const t = Math.max(time || 0, this.ctx.currentTime);
      const stack = this._liteStack;
      if (type === 'allOff') stack.length = 0;
      else {
        const i = stack.indexOf(note);
        if (i >= 0) stack.splice(i, 1);
        if (type === 'on') stack.push(note);
      }
      const g = n.vca.gain;
      if (!stack.length) {
        g.cancelScheduledValues(t);
        g.setTargetAtTime(0, t, Math.max(0.002, p.release / 4.6));
        return;
      }
      const top = stack[stack.length - 1];
      const hz = 440 * Math.pow(2, (top - 69) / 12 + Kernel.RANGE_OCT[p.range]);
      n.osc.frequency.setTargetAtTime(hz, t, p.porta ? p.glide / 4.6 : 0.001);
      n.sub.frequency.setTargetAtTime(hz / (p.subMode === 0 ? 2 : 4), t, p.porta ? p.glide / 4.6 : 0.001);
      if (type === 'on') {
        g.cancelScheduledValues(t);
        g.setTargetAtTime(p.volume * 0.6, t, Math.max(0.001, p.attack / 1.47));
        g.setTargetAtTime(p.volume * 0.6 * Math.max(0.01, p.sustain), t + p.attack, Math.max(0.002, p.decay / 4.6));
      }
    }

    _send(msg) {
      if (this.node) this.node.port.postMessage(msg);
      else if (this.liteNodes) {
        if (msg.type === 'param') this._applyLite();
        else this._liteNote(msg.type, msg.note, msg.time);
      }
    }

    /* ---------- parameters ---------- */

    setParam(id, value) {
      const v = C.checkParam(Kernel.SPECS, id, value);
      if (v === null) return false;
      this.params[id] = v;
      if (this.ctx) this._send({ type: 'param', id, value: v });
      return true;
    }

    /* ---------- notes ---------- */

    /** Sound a note now or at an audio time. Bypasses arp / sequencer. */
    play(note, time) {
      if (!this.ctx) return;
      this._send({ type: 'on', note, time: time || 0 });
      if (this.onNote) this.onNote(note, time || this.ctx.currentTime);
    }

    stop(note, time) {
      if (!this.ctx) return;
      this._send({ type: 'off', note, time: time || 0 });
    }

    allNotesOff() {
      this.held = [];
      this.latched = [];
      this._seqNote = null;
      if (this.ctx) this._send({ type: 'allOff', time: 0 });
      this._updateHold();
    }

    /** A key from the keyboard, chord pads or MIDI. */
    keyDown(note) {
      const seq = this.seq;
      if (seq.recording) {
        if (seq.steps.length < MAX_STEPS) seq.steps.push({ n: note, tie: false });
        this.play(note);
        return 'recorded';
      }
      if (seq.playing) {
        seq.transpose = clamp(note - 60, -24, 24);
        return 'transposed';
      }
      if (this.arp.mode) {
        if (this.arp.latch && !this.held.length) this.latched = [];
        if (!this.held.includes(note)) this.held.push(note);
        if (this.arp.latch && !this.latched.includes(note)) this.latched.push(note);
        if (this._arpNotes().length === 1) this._arpIndex = 0;
        this._updateHold();
        return 'arp';
      }
      this.play(note);
      return 'played';
    }

    keyUp(note) {
      const i = this.held.indexOf(note);
      if (i >= 0) this.held.splice(i, 1);
      if (this.seq.recording || (!this.arp.mode && !this.seq.playing)) this.stop(note);
      this._updateHold();
    }

    /* ---------- arpeggiator ---------- */

    setArp(mode) {
      const m = clamp(Math.round(Number(mode) || 0), 0, ARP_MODES.length - 1);
      if (m === this.arp.mode) return;
      this.arp.mode = m;
      this._arpIndex = 0;
      if (this.ctx) this._send({ type: 'allOff', time: 0 });
      if (!m) this.latched = [];
      this._updateHold();
    }

    setArpOctaves(n) {
      this.arp.octaves = clamp(Math.round(Number(n) || 1), 1, 3);
    }

    setLatch(on) {
      this.arp.latch = !!on;
      this.latched = on ? this.held.slice() : [];
      this._updateHold();
    }

    setStepRate(ticks) {
      this.stepTicks = Number(ticks) === 2 ? 2 : 1;
    }

    _arpNotes() {
      const base = (this.arp.latch ? this.latched : this.held).slice().sort((a, b) => a - b);
      const out = [];
      for (let o = 0; o < this.arp.octaves; o++) base.forEach((n) => out.push(n + 12 * o));
      return out.filter((n) => n <= 127);
    }

    /** The order the arp walks through the notes for the current mode. */
    arpPattern() {
      const up = this._arpNotes();
      const mode = ARP_MODES[this.arp.mode];
      if (mode === 'down') return up.slice().reverse();
      if (mode === 'updown') return up.length > 2 ? up.concat(up.slice(1, -1).reverse()) : up;
      return up;
    }

    /* ---------- sequencer ---------- */

    setRecording(on) {
      const seq = this.seq;
      if (on && seq.playing) this.stopSeq();
      if (on && !seq.recording) seq.steps = [];
      seq.recording = !!on;
      if (!on && this.ctx) this._send({ type: 'allOff', time: 0 });
    }

    addRest() {
      const seq = this.seq;
      if (!seq.recording || seq.steps.length >= MAX_STEPS) return false;
      seq.steps.push({ n: null, tie: false });
      return true;
    }

    addTie() {
      const last = this.seq.steps[this.seq.steps.length - 1];
      if (!this.seq.recording || !last || last.n === null) return false;
      last.tie = true;
      return true;
    }

    clearSeq() {
      this.stopSeq();
      this.seq.steps = [];
    }

    startSeq() {
      const seq = this.seq;
      if (!seq.steps.length) return false;
      if (seq.recording) this.setRecording(false);
      this.setArp(0);
      seq.playing = true;
      seq.pos = 0;
      seq.transpose = 0;
      this._updateHold();
      return true;
    }

    stopSeq() {
      const seq = this.seq;
      if (!seq.playing) return;
      seq.playing = false;
      this._seqNote = null;
      if (this.ctx) this._send({ type: 'allOff', time: 0 });
      this._updateHold();
    }

    _updateHold() {
      if (!this.clock || !this.clock.setHold) return;
      const on = this.seq.playing || (this.arp.mode > 0 && this._arpNotes().length > 0);
      this.clock.setHold('mono101', on);
      if (!on && this.arp.mode && this.ctx) this._send({ type: 'allOff', time: 0 });
    }

    /* ---------- clock ---------- */

    scheduleStep(tick, time, dur) {
      if (!this.ctx || tick % this.stepTicks) return;
      const len = dur * this.stepTicks;
      if (this.seq.playing) this._seqStep(time, len);
      else if (this.arp.mode) this._arpStep(time, len);
    }

    _arpStep(time, len) {
      const pattern = this.arpPattern();
      if (!pattern.length) return;
      const index = this._arpIndex % pattern.length;
      this._arpIndex = index + 1;
      const note = pattern[index];
      this.play(note, time);
      this.stop(note, time + len * GATE);
      this._visual('arp', index, time);
    }

    _seqStep(time, len) {
      const seq = this.seq;
      const index = seq.pos % seq.steps.length;
      seq.pos = index + 1;
      const step = seq.steps[index];
      const prev = this._seqNote;
      if (step.n === null) {
        if (prev !== null) this.stop(prev, time);
        this._seqNote = null;
      } else {
        const note = clamp(step.n + seq.transpose, 0, 127);
        if (note !== prev) {
          this.play(note, time);
          if (prev !== null) this.stop(prev, time);
        }
        if (step.tie) this._seqNote = note;
        else {
          this.stop(note, time + len * GATE);
          this._seqNote = null;
        }
      }
      this._visual('seq', index, time);
    }

    _visual(kind, index, time) {
      this.visualQueue.push({ kind, index, time });
      if (this.visualQueue.length > 32) this.visualQueue.shift();
    }

    drainVisual(now) {
      let due = null;
      while (this.visualQueue.length && this.visualQueue[0].time <= now) due = this.visualQueue.shift();
      return due;
    }

    /* ---------- persistence ---------- */

    exportState() {
      return {
        params: Object.assign({}, this.params),
        arp: { mode: this.arp.mode, octaves: this.arp.octaves, latch: this.arp.latch },
        stepTicks: this.stepTicks,
        steps: this.seq.steps.map((s) => (s.n === null ? 'r' : s.tie ? `${s.n}~` : String(s.n))).join(' '),
      };
    }

    importState(state) {
      if (!state) return;
      Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
      if (state.arp) {
        this.setArp(state.arp.mode);
        this.setArpOctaves(state.arp.octaves);
        this.arp.latch = !!state.arp.latch;
      }
      this.setStepRate(state.stepTicks);
      if (typeof state.steps === 'string') {
        this.seq.steps = state.steps.split(/\s+/).filter(Boolean).slice(0, MAX_STEPS).map((t) => {
          if (t === 'r') return { n: null, tie: false };
          const n = clamp(parseInt(t, 10) || 60, 0, 127);
          return { n, tie: t.endsWith('~') };
        });
      }
    }
  }

  Mono101Engine.MAX_STEPS = MAX_STEPS;
  Mono101Engine.ARP_MODES = ARP_MODES;
  Mono101Engine.PARAMS = Kernel.PARAMS;
  KG.Mono101Engine = Mono101Engine;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Mono101Engine };
  }
})(typeof window !== 'undefined' ? window : globalThis);
