/**
 * Two-track note + parameter recorder. No DOM and no audio nodes: the caller
 * says how to play a note or apply a parameter.
 *
 * Positions are in 16th-note steps on the shared LookaheadClock, so takes stay
 * in time with the 808 and follow tempo changes. The first take sets the loop
 * length (rounded up to a whole bar); both tracks then loop together.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const BAR = 16;
  const MAX_EVENTS = 4000;
  const RANK = { off: 0, param: 1, on: 2 };

  class TrackRecorder {
    constructor({ clock, getContext, play, count = 2 }) {
      this.clock = clock;
      this.getContext = getContext;
      this.play = play; // { noteOn(ev), noteOff(ev), param(ev) }
      this.tracks = Array.from({ length: count }, () => ({ events: [] }));
      this.loopSteps = 0; // 0 until the first take is finished
      this.playing = false;
      this.recording = null; // track index
      this.origin = null; // clock tick where step 0 sits
      this.applying = false; // true while playback is moving controls
      this.onChange = () => {};
      this._open = new Map(); // live notes being recorded
      this._sounding = new Map(); // playback notes still held
      this._timers = new Set();
      this._lastParam = {};
      this._touched = {};
      clock.subscribe((tick, time, stepDur) => this._step(tick, time, stepDur));
    }

    /* ---------- transport ---------- */

    start() {
      if (this.playing) return;
      this.playing = true;
      this.origin = null; // taken on the next bar line
      this.clock.setHold('tracks', true);
      this.onChange();
    }

    stop() {
      this._endTake();
      this.playing = false;
      this.origin = null;
      this._timers.forEach((t) => clearTimeout(t));
      this._timers.clear();
      this._sounding.forEach((ev) => this.play.noteOff(ev));
      this._sounding.clear();
      this.clock.setHold('tracks', false);
      this.onChange();
    }

    /** Arm a track; pressing it again ends the take and keeps looping. */
    record(index) {
      if (this.recording === index) {
        this._endTake();
      } else {
        this._endTake();
        this.recording = index;
        this._lastParam = {};
        this.start();
      }
      this.onChange();
    }

    clear(index) {
      if (this.recording === index) {
        this._open.clear();
        this.recording = null;
      }
      this.tracks[index].events = [];
      [...this._sounding].forEach(([key, ev]) => {
        if (ev.track !== index) return;
        this.play.noteOff(ev);
        this._sounding.delete(key);
      });
      if (this.tracks.every((t) => !t.events.length)) this.loopSteps = 0;
      this.onChange();
    }

    /** Steps since the start of the loop, or null when not running yet. */
    position() {
      const ctx = this.getContext();
      if (!this.playing || this.origin === null || !ctx) return null;
      const c = this.clock;
      const pos = c.tick - (c.nextStepTime - ctx.currentTime) / c.stepDuration() - this.origin;
      if (pos < 0) return 0;
      return this.loopSteps ? pos % this.loopSteps : pos;
    }

    /* ---------- capture ---------- */

    _add(ev) {
      const list = this.tracks[this.recording].events;
      if (list.length >= MAX_EVENTS) return false;
      list.push(ev);
      return true;
    }

    _now() {
      // notes played while waiting for the bar line land on step 0
      return this.position() || 0;
    }

    noteOn(note, vel, target) {
      if (this.recording === null || this._open.has(note)) return;
      const ev = { t: this._now(), type: 'on', note, vel, target };
      if (!this._add(ev)) return;
      this._open.set(note, ev);
      this.onChange();
    }

    noteOff(note) {
      const on = this._open.get(note);
      if (!on || this.recording === null) return;
      this._open.delete(note);
      let t = this._now();
      if (t === on.t) t += 0.25; // released before the clock moved
      this.tracks[this.recording].events.push({ t, type: 'off', note, target: on.target });
      this.onChange();
    }

    param(target, id, value, prev) {
      if (this.recording === null || this.applying || value === prev) return;
      const key = `${target}.${id}`;
      const t = this._now();
      const track = this.tracks[this.recording];
      const has = track.events.some((e) => e.type === 'param' && e.key === key);
      const last = this._lastParam[key];
      if (last !== undefined) {
        // moving a control replaces what was there since the previous move
        track.events = track.events.filter((e) => {
          if (e.type !== 'param' || e.key !== key) return true;
          return t >= last ? !(e.t > last && e.t <= t) : !(e.t > last || e.t <= t);
        });
      }
      // remember where the control started so each loop begins the same way
      if (!has && prev !== undefined && t > 0) this._add({ t: 0, type: 'param', key, target, id, value: prev });
      this._add({ t, type: 'param', key, target, id, value });
      this._lastParam[key] = t;
      this._touched[key] = Date.now();
      this.onChange();
    }

    _endTake() {
      if (this.recording === null) return;
      Array.from(this._open.keys()).forEach((n) => this.noteOff(n));
      const events = this.tracks[this.recording].events;
      if (!this.loopSteps && events.length) {
        const end = events.reduce((m, e) => Math.max(m, e.t), this.position() || 0);
        this.loopSteps = Math.max(1, Math.ceil(end / BAR - 0.02)) * BAR;
        events.forEach((e) => {
          if (e.t >= this.loopSteps) e.t = this.loopSteps - 0.01;
        });
      }
      this.recording = null;
    }

    /* ---------- playback ---------- */

    _step(tick, time, stepDur) {
      if (!this.playing) return;
      if (this.origin === null) {
        if (tick % BAR) return;
        this.origin = tick;
      }
      // the clock restarted underneath us (808 stopped then started)
      if (tick < this.origin) this.origin = tick - (tick % BAR);
      const rel = tick - this.origin;
      const local = this.loopSteps ? rel % this.loopSteps : rel;
      const ctx = this.getContext();
      const due = [];
      this.tracks.forEach((track, index) => {
        track.events.forEach((e) => {
          if (e.t >= local && e.t < local + 1) due.push({ e, index });
        });
      });
      due.sort((a, b) => a.e.t - b.e.t || RANK[a.e.type] - RANK[b.e.type]);
      due.forEach(({ e, index }) => {
        const wait = (time + (e.t - local) * stepDur - ctx.currentTime) * 1000;
        const timer = setTimeout(() => {
          this._timers.delete(timer);
          this._fire(e, index);
        }, Math.max(0, wait));
        this._timers.add(timer);
      });
    }

    _fire(e, index) {
      const ev = Object.assign({ track: index }, e);
      const key = `${index}:${e.note}`;
      if (e.type === 'on') {
        this._sounding.set(key, ev);
        this.play.noteOn(ev);
      } else if (e.type === 'off') {
        if (!this._sounding.delete(key)) return;
        this.play.noteOff(ev);
      } else {
        // a control being recorded right now wins over its old automation
        if (this.recording !== null && Date.now() - (this._touched[e.key] || 0) < 500) return;
        this.applying = true;
        try {
          this.play.param(ev);
        } finally {
          this.applying = false;
        }
      }
    }

    /* ---------- save / load ---------- */

    exportState() {
      return { loopSteps: this.loopSteps, tracks: this.tracks.map((t) => t.events) };
    }

    importState(s) {
      if (!s || !Array.isArray(s.tracks)) return;
      this.loopSteps = Number(s.loopSteps) > 0 ? Number(s.loopSteps) : 0;
      this.tracks.forEach((t, i) => {
        const list = Array.isArray(s.tracks[i]) ? s.tracks[i] : [];
        t.events = list.filter((e) => e && Number.isFinite(e.t) && RANK[e.type] !== undefined).slice(0, MAX_EVENTS);
      });
      this.onChange();
    }
  }

  KG.TrackRecorder = TrackRecorder;
  if (typeof module !== 'undefined' && module.exports) module.exports = { TrackRecorder };
})(typeof window !== 'undefined' ? window : globalThis);
