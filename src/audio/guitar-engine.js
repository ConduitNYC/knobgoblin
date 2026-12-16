/**
 * Goblin Shredder guitar synth engine: Web Audio wrapper around GuitarKernel,
 * plus 6-string guitar tunings, playable chord voicings, manual/auto strumming
 * locked to the shared LookaheadClock, and a Web Audio LITE fallback.
 * No UI code. Loads in a browser or in Node for tests.
 */
(function (global) {
  'use strict';

  if (typeof require === 'function' && !(global.KGDSP && global.KGDSP.GuitarKernel)) {
    require('./dsp/guitar-kernel.js');
  }
  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const D = global.KGDSP;
  const C = D.common;
  const Kernel = D.GuitarKernel;

  const TUNINGS = [
    { id: 'std', label: 'STD', notes: [40, 45, 50, 55, 59, 64] }, // E2 A2 D3 G3 B3 E4
    { id: 'dropd', label: 'DROP D', notes: [38, 45, 50, 55, 59, 64] }, // D2 A2 D3 G3 B3 E4
    { id: 'dadgad', label: 'DADGAD', notes: [38, 45, 50, 55, 57, 62] }, // D2 A2 D3 G3 A3 D4
  ];

  // Fret offsets relative to STD tuning (null = muted string)
  const CHORDS = [
    { id: 'open', name: 'OPEN', frets: [0, 0, 0, 0, 0, 0] },
    { id: 'em', name: 'Em', frets: [0, 2, 2, 0, 0, 0] },
    { id: 'g', name: 'G', frets: [3, 2, 0, 0, 0, 3] },
    { id: 'c', name: 'C', frets: [null, 3, 2, 0, 1, 0] },
    { id: 'd', name: 'D', frets: [null, null, 0, 2, 3, 2] },
    { id: 'am', name: 'Am', frets: [null, 0, 2, 2, 1, 0] },
    { id: 'e5', name: 'E5', frets: [0, 2, 2, null, null, null] },
    { id: 'a5', name: 'A5', frets: [null, 0, 2, 2, null, null] },
  ];

  // 0 OFF, 1 DOWN (8ths), 2 UP-DN (8ths alternating), 3 CHUG (16th palm-style groove)
  const STRUM_MODES = ['off', 'down', 'updown', 'chug'];

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  class GuitarEngine {
    constructor({ clock } = {}) {
      this.ctx = null;
      this.node = null;
      this.lite = false;
      this.ready = false;
      this.params = C.defaults(Kernel.PARAMS);
      this.clock = clock || null;

      this.tuning = 0; // index into TUNINGS
      this.chord = 0; // index into CHORDS
      this.strumMode = 0; // index into STRUM_MODES
      this.strumSpread = 0.022; // seconds between strings during a chord strum (5..60ms)
      this.held = []; // notes held on keyboard/chord pads/MIDI
      this._strumStep = 0;
      this.visualQueue = [];
      this.onPluck = null; // (note, stringIdx, time) for quests & animations
      this._readyFns = [];

      if (this.clock) this.clock.subscribe((tick, time, dur) => this.scheduleStep(tick, time, dur));
    }

    /* ---------- audio graph ---------- */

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
      this.pitchIn = gain(1); // cents
      this.cutoffIn = gain(1); // octaves
      this.fuzzIn = gain(1); // -1..1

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
      const node = new global.AudioWorkletNode(this.ctx, 'kg-guitar', {
        numberOfInputs: 0,
        numberOfOutputs: 2,
        outputChannelCount: [1, 1],
        processorOptions: { params: Object.assign({}, this.params) },
      });
      node.connect(this.outputNode, 0);
      node.connect(this.envOut, 1);
      this.pitchIn.connect(node.parameters.get('pitchMod'));
      this.cutoffIn.connect(node.parameters.get('cutoffMod'));
      this.fuzzIn.connect(node.parameters.get('fuzzMod'));
      this.node = node;
    }

    /** Plain Web Audio stand-in when AudioWorklet isn't available. */
    _buildLite(err) {
      this.lite = true;
      this.liteReason = err ? String(err.message || err) : 'unknown';
      const ctx = this.ctx;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      const shaper = ctx.createWaveShaper();
      const outGain = ctx.createGain();
      const cutScale = ctx.createGain();
      cutScale.gain.value = 1200;
      shaper.connect(filter);
      filter.connect(outGain);
      outGain.connect(this.outputNode);
      this.cutoffIn.connect(cutScale);
      cutScale.connect(filter.frequency);
      this.liteNodes = { filter, shaper, outGain };
      this._applyLite();
    }

    _makeCurve(fuzz) {
      const n = 257;
      const c = new Float32Array(n);
      const k = 1 + fuzz * fuzz * 20;
      for (let i = 0; i < n; i++) {
        const x = (i * 2) / (n - 1) - 1;
        c[i] = Math.tanh(x * k);
      }
      return c;
    }

    _applyLite() {
      const n = this.liteNodes;
      if (!n) return;
      const p = this.params;
      const t = this.ctx.currentTime;
      n.filter.frequency.setTargetAtTime(C.normToHz(p.filterCut), t, 0.01);
      n.filter.Q.setTargetAtTime(0.7 + p.filterRes * 10, t, 0.01);
      n.shaper.curve = this._makeCurve(p.fuzz);
      n.outGain.gain.setTargetAtTime(p.volume * 0.55, t, 0.01);
    }

    _litePluck(note, vel, time) {
      const ctx = this.ctx;
      const n = this.liteNodes;
      if (!n) return;
      const p = this.params;
      const t = Math.max(time || 0, ctx.currentTime);
      const osc = ctx.createOscillator();
      osc.type = p.synthMix > 0.4 ? 'sawtooth' : 'triangle';
      const hz = 440 * Math.pow(2, (note - 69 + p.whammy) / 12);
      osc.frequency.setValueAtTime(hz, t);
      const vca = ctx.createGain();
      const dur = (0.18 + p.decay * 1.4) * (1 - p.palmMute * 0.75);
      vca.gain.setValueAtTime(0.0001, t);
      vca.gain.linearRampToValueAtTime(clamp(vel || 0.8, 0.1, 1) * 0.35, t + 0.004);
      vca.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(vca);
      vca.connect(n.shaper);
      osc.start(t);
      osc.stop(t + dur + 0.02);
    }

    _send(msg) {
      if (this.node) this.node.port.postMessage(msg);
      else if (this.liteNodes) {
        if (msg.type === 'param') this._applyLite();
        else if (msg.type === 'pluck') this._litePluck(msg.note, msg.vel, msg.time);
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

    setTuning(idx) {
      this.tuning = clamp(Math.round(Number(idx) || 0), 0, TUNINGS.length - 1);
    }

    setChord(idx) {
      this.chord = clamp(Math.round(Number(idx) || 0), 0, CHORDS.length - 1);
    }

    setStrumMode(mode) {
      this.strumMode = clamp(Math.round(Number(mode) || 0), 0, STRUM_MODES.length - 1);
      this._strumStep = 0;
      this._updateHold();
    }

    setStrumSpread(sec) {
      const s = Number(sec);
      if (Number.isFinite(s)) this.strumSpread = clamp(s, 0.005, 0.065);
    }

    /** Returns the 6-element array of MIDI notes (or null if muted) for the active tuning + chord. */
    stringNotes() {
      const open = TUNINGS[this.tuning].notes;
      const frets = CHORDS[this.chord].frets;
      return open.map((base, i) => (frets[i] === null ? null : base + frets[i]));
    }

    /* ---------- playing ---------- */

    pluck(note, vel = 0.9, stringIdx = -1, time = 0) {
      if (!this.ctx || note === null || note === undefined) return;
      const n = clamp(Math.round(note), 24, 108);
      const t = time || this.ctx.currentTime;
      this._send({ type: 'pluck', note: n, vel: clamp(vel, 0.1, 1), string: stringIdx, time: time || 0 });
      this._visual(stringIdx, n, t);
      if (this.onPluck) this.onPluck(n, stringIdx, t);
    }

    pluckString(stringIdx, fretOffset, vel = 0.9, time = 0) {
      const idx = clamp(Math.round(stringIdx), 0, 5);
      const open = TUNINGS[this.tuning].notes[idx];
      const fret = fretOffset !== undefined && fretOffset !== null ? fretOffset : CHORDS[this.chord].frets[idx];
      if (fret === null || fret === undefined) return false;
      this.pluck(open + fret, vel, idx, time);
      return true;
    }

    /** Strum the current chord (or explicit list of MIDI notes) up or down. */
    strum(dir = 'down', vel = 0.9, time = 0, customNotes = null) {
      if (!this.ctx) return 0;
      const baseTime = time || this.ctx.currentTime;
      const list = [];
      if (Array.isArray(customNotes) && customNotes.length) {
        customNotes.slice(0, 6).forEach((n, i) => list.push({ note: n, string: i }));
      } else {
        const sn = this.stringNotes();
        sn.forEach((n, i) => {
          if (n !== null) list.push({ note: n, string: i });
        });
      }
      if (!list.length) return 0;
      if (dir === 'up') list.reverse();
      list.forEach((item, k) => {
        const t = baseTime + k * this.strumSpread;
        this.pluck(item.note, vel * (0.88 + 0.12 * (k / Math.max(1, list.length - 1))), item.string, t);
      });
      return list.length;
    }

    muteAll() {
      this.held = [];
      if (this.ctx) this._send({ type: 'allOff', time: 0 });
      this._updateHold();
    }

    /** Called by keyboard, chord pads or MIDI when routed to Goblin Shredder. */
    keyDown(note, vel = 0.9) {
      if (!this.held.includes(note)) this.held.push(note);
      this._updateHold();
      if (this.strumMode === 0) {
        this.pluck(note, vel, -1, 0);
        return 'plucked';
      }
      return 'strum';
    }

    keyUp(note) {
      const i = this.held.indexOf(note);
      if (i >= 0) this.held.splice(i, 1);
      this._updateHold();
    }

    _updateHold() {
      if (!this.clock || !this.clock.setHold) return;
      this.clock.setHold('guitar', this.strumMode > 0);
    }

    /* ---------- clock ---------- */

    scheduleStep(tick, time) {
      if (!this.ctx || !this.strumMode) return;
      const mode = STRUM_MODES[this.strumMode];
      const notes = this.held.length ? this.held.slice().sort((a, b) => a - b) : null;
      if (mode === 'down') {
        if (tick % 2 !== 0) return;
        this.strum('down', tick % 4 === 0 ? 0.95 : 0.72, time, notes);
      } else if (mode === 'updown') {
        if (tick % 2 !== 0) return;
        const dir = (this._strumStep++ % 2) === 0 ? 'down' : 'up';
        this.strum(dir, dir === 'down' ? 0.92 : 0.72, time, notes);
      } else if (mode === 'chug') {
        // Classic 16th-note palm-muted chug pattern: accents on 0, 3, 6, 8, 10, 12, 14
        const pat = [1, 0, 0.55, 0.85, 0, 0.55, 0.9, 0, 1, 0, 0.65, 0, 0.9, 0.55, 0.75, 0];
        const v = pat[tick % 16];
        if (!v) return;
        // Chug hits the lowest 3 strings of the chord (or held notes)
        const base = notes || this.stringNotes().filter((n) => n !== null).slice(0, 3);
        this.strum('down', v, time, base);
      }
    }

    _visual(stringIdx, note, time) {
      this.visualQueue.push({ stringIdx, note, time });
      if (this.visualQueue.length > 48) this.visualQueue.shift();
    }

    drainVisual(now) {
      const out = [];
      while (this.visualQueue.length && this.visualQueue[0].time <= now) out.push(this.visualQueue.shift());
      return out;
    }

    /* ---------- persistence ---------- */

    exportState() {
      return {
        params: Object.assign({}, this.params),
        tuning: this.tuning,
        chord: this.chord,
        strumMode: this.strumMode,
        strumSpread: this.strumSpread,
      };
    }

    importState(state) {
      if (!state) return;
      Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
      if (state.tuning !== undefined) this.setTuning(state.tuning);
      if (state.chord !== undefined) this.setChord(state.chord);
      if (state.strumMode !== undefined) this.setStrumMode(state.strumMode);
      if (state.strumSpread !== undefined) this.setStrumSpread(state.strumSpread);
    }
  }

  GuitarEngine.TUNINGS = TUNINGS;
  GuitarEngine.CHORDS = CHORDS;
  GuitarEngine.STRUM_MODES = STRUM_MODES;
  GuitarEngine.PARAMS = Kernel.PARAMS;
  KG.GuitarEngine = GuitarEngine;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { GuitarEngine };
  }
})(typeof window !== 'undefined' ? window : globalThis);
