/**
 * KnobGoblin 808 Engine + shared Lookahead Clock.
 * Pure Web Audio synthesis, no samples, no UI code. Loads in a browser
 * (window.KnobGoblin) or in Node (module.exports) for tests.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  const VOICES = ['BD', 'SD', 'CH', 'OH', 'CP', 'CB'];
  // Open hat goes before closed hat so a CH on the same step wins the choke.
  const STEP_ORDER = ['BD', 'SD', 'CP', 'CB', 'OH', 'CH'];
  const HAT_FREQS = [205.3, 304.4, 369.6, 522.7, 540.0, 800.0];
  const STEPS_PER_BAR = 16;
  const MAX_BARS = 4;
  const TOTAL_STEPS = STEPS_PER_BAR * MAX_BARS;
  const SILENT = 0.0001;
  const CHOKE_TIME = 0.0045;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /* ------------------------------------------------------------
   * Lookahead clock: setInterval wakes up often, AudioContext time
   * decides exactly when each 16th step happens.
   * ------------------------------------------------------------ */
  class LookaheadClock {
    constructor({ getContext, bpm = 112, swing = 0, lookahead = 0.1, intervalMs = 25 } = {}) {
      this.getContext = getContext;
      this.lookahead = lookahead;
      this.intervalMs = intervalMs;
      this.bpm = 112;
      this.swing = 0;
      this.setBpm(bpm);
      this.setSwing(swing);
      this.running = false;
      this.drumsEnabled = false;
      this.synthLoopEnabled = false;
      this.holds = new Set();
      this.tick = 0; // 16th-note count since start
      this.nextStepTime = 0; // unswung time of the next step
      this.listeners = [];
      this.onSynthStep = null; // (index 0-7, time, eighthDuration)
      this._timer = null;
    }

    setBpm(bpm) {
      const v = Number(bpm);
      if (Number.isFinite(v)) this.bpm = clamp(v, 60, 180);
      return this.bpm;
    }

    setSwing(swing) {
      const v = Number(swing);
      if (Number.isFinite(v)) this.swing = clamp(v, 0, 65);
      return this.swing;
    }

    stepDuration() {
      return 60 / this.bpm / 4;
    }

    swingOffset(tick) {
      return tick % 2 ? (this.swing / 100) * (this.stepDuration() * 0.5) : 0;
    }

    subscribe(fn) {
      this.listeners.push(fn);
      return () => {
        this.listeners = this.listeners.filter((f) => f !== fn);
      };
    }

    setDrums(on) {
      this.drumsEnabled = !!on;
      this._sync();
    }

    setSynthLoop(on) {
      this.synthLoopEnabled = !!on;
      this._sync();
    }

    /** Other instruments (Goblin-101 arp/sequencer) keep the clock running by id. */
    setHold(id, on) {
      if (on) this.holds.add(id);
      else this.holds.delete(id);
      this._sync();
    }

    _sync() {
      const want = this.drumsEnabled || this.synthLoopEnabled || this.holds.size > 0;
      if (want && !this.running) this.start();
      else if (!want && this.running) this.stop();
    }

    start() {
      if (this.running) return;
      const ctx = this.getContext();
      if (!ctx) return;
      this.running = true;
      this.tick = 0;
      this.nextStepTime = ctx.currentTime + 0.05;
      this._timer = setInterval(() => this.pump(), this.intervalMs);
      this.pump();
    }

    stop() {
      this.running = false;
      clearInterval(this._timer);
      this._timer = null;
    }

    /** Schedule every step that falls inside the lookahead window. */
    pump() {
      if (!this.running) return;
      const ctx = this.getContext();
      // After a long stall (background tab) skip ahead instead of bursting.
      while (this.nextStepTime < ctx.currentTime - 0.05) this._advance();
      while (this.nextStepTime < ctx.currentTime + this.lookahead) {
        const stepDur = this.stepDuration();
        const time = this.nextStepTime + this.swingOffset(this.tick);
        this.listeners.forEach((fn) => fn(this.tick, time, stepDur));
        if (this.synthLoopEnabled && this.tick % 2 === 0 && this.onSynthStep) {
          this.onSynthStep((this.tick / 2) % 8, time, stepDur * 2);
        }
        this._advance();
      }
    }

    _advance() {
      this.nextStepTime += this.stepDuration();
      this.tick += 1;
    }
  }

  /* ------------------------------------------------------------ */

  function starterPattern() {
    const p = {};
    VOICES.forEach((v) => { p[v] = new Array(TOTAL_STEPS).fill(0); });
    const put = (v, steps, val) => steps.forEach((s) => { p[v][s] = val; });
    put('BD', [0], 2);
    put('BD', [8, 10], 1);
    put('SD', [4], 1);
    put('SD', [12], 2);
    put('CH', [0, 2, 4, 6, 8, 10, 12], 1);
    put('OH', [14], 1);
    return p;
  }

  const PARAM_RANGES = {
    tone: [0, 1],
    decay: [0.12, 1.45],
    snappy: [0, 1],
    volume: [0, 1],
    diodeDrive: [0, 1],
    bentPitch: [-12, 7],
  };

  class Drum808Engine {
    constructor({ clock } = {}) {
      this.ctx = null;
      this.clock = clock || null;
      this.params = { tone: 0.5, decay: 0.5, snappy: 0.55, volume: 0.8, diodeDrive: 0, bentPitch: 0 };
      this.pattern = starterPattern();
      this.loopBars = 1;
      this.diodeClipEnabled = false;
      this.bentPitchEnabled = false;
      this.ratchetEnabled = false;

      this.onChoke = null; // (when, { chSource, ohSource })
      this.onHit = null; // (voice, when, source)
      this.kickDecayMod = null; // (when) => seconds to add

      this.visualQueue = [];
      this.cvEvents = [];
      this.lastKickTime = -1;
      this.ohActiveUntil = 0;
      this._oh = null; // open hat envelope { start, peak, end, source }
      this._ch = null;
      this._chTimes = []; // scheduled closed hats that may still choke
      this._ratchet = null;
      if (this.clock) this.clock.subscribe((tick, time, dur) => this.scheduleStep(tick, time, dur));
    }

    /* ---------- audio graph ---------- */

    init(ctx) {
      if (this.ctx) return;
      this.ctx = ctx;
      const gain = (v) => {
        const g = ctx.createGain();
        g.gain.value = v;
        return g;
      };

      this.drumSumBus = gain(1);
      this.diodeClipShaper = ctx.createWaveShaper();
      this.diodeClipShaper.oversample = '2x';
      this.drumMasterGain = gain(this.params.volume);
      this.limiter = ctx.createDynamicsCompressor();
      this.limiter.threshold.value = -6;
      this.limiter.knee.value = 6;
      this.limiter.ratio.value = 12;
      this.limiter.attack.value = 0.002;
      this.limiter.release.value = 0.08;
      this.outputNode = gain(1);
      this.kickTap = gain(1);
      this.masterTap = gain(1);

      this.kickTap.connect(this.drumSumBus);
      this.drumSumBus.connect(this.diodeClipShaper);
      this.diodeClipShaper.connect(this.drumMasterGain);
      this.drumMasterGain.connect(this.limiter);
      this.drumMasterGain.connect(this.masterTap);
      this.limiter.connect(this.outputNode);

      // Pre-generated noise, reused by every hit
      this.noiseBuffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate), ctx.sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

      // One pooled metallic oscillator cluster shared by all hats
      const hatMix = gain(1 / 3);
      const hatBand = ctx.createBiquadFilter();
      hatBand.type = 'bandpass';
      hatBand.frequency.value = 9500;
      hatBand.Q.value = 0.6;
      this.hatFilter = ctx.createBiquadFilter();
      this.hatFilter.type = 'highpass';
      this.hatFilter.frequency.value = 7000;
      this.hatOscs = HAT_FREQS.map((f) => {
        const osc = ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.value = f * this.pitchRatio();
        osc.connect(hatMix);
        osc.start();
        return osc;
      });
      hatMix.connect(hatBand);
      hatBand.connect(this.hatFilter);
      this.chVca = gain(0);
      this.ohVca = gain(0);
      this.ratchetVca = gain(0);
      [this.chVca, this.ohVca, this.ratchetVca].forEach((vca) => {
        this.hatFilter.connect(vca);
        vca.connect(this.drumSumBus);
      });

      this.stepCvNode = ctx.createConstantSource();
      this.stepCvNode.offset.value = 0;
      this.stepCvNode.start();

      this._applyDiode();
    }

    pitchRatio() {
      return this.bentPitchEnabled ? Math.pow(2, this.params.bentPitch / 12) : 1;
    }

    setParam(key, value) {
      const range = PARAM_RANGES[key];
      const v = Number(value);
      if (!range || !Number.isFinite(v)) return;
      this.params[key] = clamp(v, range[0], range[1]);
      if (!this.ctx) return;
      if (key === 'volume') {
        this.drumMasterGain.gain.setTargetAtTime(this.params.volume, this.ctx.currentTime, 0.015);
      } else if (key === 'diodeDrive') {
        this._applyDiode();
      } else if (key === 'bentPitch') {
        this._applyHatPitch();
      }
    }

    setDiodeClipEnabled(on) {
      if (this.diodeClipEnabled === !!on) return;
      this.diodeClipEnabled = !!on;
      this._applyDiode();
    }

    setBentPitchEnabled(on) {
      if (this.bentPitchEnabled === !!on) return;
      this.bentPitchEnabled = !!on;
      this._applyHatPitch();
    }

    _applyHatPitch() {
      if (!this.ctx) return;
      const ratio = this.pitchRatio();
      this.hatOscs.forEach((osc, i) => {
        osc.frequency.setTargetAtTime(HAT_FREQS[i] * ratio, this.ctx.currentTime, 0.02);
      });
    }

    // Asymmetric "diode" clipping with the loudness compensation baked in
    _applyDiode() {
      if (!this.ctx) return;
      const drive = this.params.diodeDrive;
      if (!this.diodeClipEnabled || drive <= 0) {
        this.diodeClipShaper.curve = null; // straight wire
        return;
      }
      const n = 1025;
      const curve = new Float32Array(n);
      const g = 1 + drive * 7;
      const comp = 1 / (1 + drive * 0.9);
      for (let i = 0; i < n; i++) {
        const x = (i * 2) / (n - 1) - 1;
        curve[i] = comp * (x >= 0 ? Math.tanh(g * x) : 0.8 * Math.tanh(g * 0.55 * x));
      }
      this.diodeClipShaper.curve = curve;
    }

    /* ---------- voices ---------- */

    trigger(voice, velocity = 0.85, when, source = 'pad') {
      if (!this.ctx || VOICES.indexOf(voice) < 0) return;
      const t = when === undefined ? this.ctx.currentTime : Math.max(when, this.ctx.currentTime);
      const v = clamp(velocity, 0.05, 1);
      switch (voice) {
        case 'BD': this._kick(t, v); break;
        case 'SD': this._snare(t, v); break;
        case 'CH': this._closedHat(t, v, source); break;
        case 'OH': this._openHat(t, v, source); break;
        case 'CP': this._clap(t, v); break;
        case 'CB': this._cowbell(t, v); break;
      }
      if (this.onHit) this.onHit(voice, t, source);
    }

    _cleanup(source, nodes) {
      source.onended = () => nodes.forEach((n) => n.disconnect());
    }

    _env(param, t, peak, attack, dur) {
      param.setValueAtTime(SILENT, t);
      param.linearRampToValueAtTime(peak, t + attack);
      param.exponentialRampToValueAtTime(SILENT, t + dur);
    }

    _noise(t, dur) {
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;
      src.start(t);
      src.stop(t + dur);
      return src;
    }

    _filter(type, freq, q) {
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.value = freq;
      if (q !== undefined) f.Q.value = q;
      return f;
    }

    kickDecayAt(when) {
      const mod = this.kickDecayMod ? this.kickDecayMod(when) : 0;
      return clamp(this.params.decay + (mod || 0), mod ? 0.1 : 0.12, 1.45);
    }

    _kick(t, v) {
      const ratio = this.pitchRatio();
      const decay = this.kickDecayAt(t);
      this.lastKickTime = t;

      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155 * ratio, t);
      osc.frequency.exponentialRampToValueAtTime(48 * ratio, t + 0.11);
      const amp = this.ctx.createGain();
      this._env(amp.gain, t, v, 0.003, decay);
      const lp = this._filter('lowpass', 180 + this.params.tone * this.params.tone * 7000);
      osc.connect(amp);
      amp.connect(lp);
      lp.connect(this.kickTap);
      osc.start(t);
      osc.stop(t + decay + 0.02);
      this._cleanup(osc, [osc, amp, lp]);

      const click = this._noise(t, 0.012);
      const hp = this._filter('highpass', 1200);
      const clickGain = this.ctx.createGain();
      this._env(clickGain.gain, t, v * (0.15 + this.params.tone * 0.35), 0.001, 0.01);
      click.connect(hp);
      hp.connect(clickGain);
      clickGain.connect(this.kickTap);
      this._cleanup(click, [click, hp, clickGain]);
    }

    _snare(t, v) {
      const ratio = this.pitchRatio();
      const { snappy, tone } = this.params;
      [185, 330].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq * ratio * (i ? 1.004 : 0.996), t);
        const amp = this.ctx.createGain();
        this._env(amp.gain, t, v * (i ? 0.25 : 0.45), 0.002, 0.13);
        osc.connect(amp);
        amp.connect(this.drumSumBus);
        osc.start(t);
        osc.stop(t + 0.15);
        this._cleanup(osc, [osc, amp]);
      });

      const dur = 0.09 + snappy * 0.22;
      const noise = this._noise(t, dur + 0.02);
      const hp = this._filter('highpass', 900 + tone * 1800);
      const bp = this._filter('bandpass', 2500 + tone * 4000, 0.5);
      const amp = this.ctx.createGain();
      this._env(amp.gain, t, v * (0.2 + snappy * 0.7), 0.002, dur);
      noise.connect(hp);
      hp.connect(bp);
      bp.connect(amp);
      amp.connect(this.drumSumBus);
      this._cleanup(noise, [noise, hp, bp, amp]);
    }

    /* Hats share VCAs, so each envelope is remembered to let a later event
       rebuild the exact decay curve after cancelling automation. */
    _envValue(env, t) {
      const from = env.start + 0.001;
      if (t <= env.start || t >= env.end) return SILENT;
      if (t <= from) return env.peak * ((t - env.start) / 0.001);
      return env.peak * Math.pow(SILENT / env.peak, (t - from) / (env.end - from));
    }

    _cutVca(param, env, t, fade) {
      param.cancelScheduledValues(t);
      if (env && t > env.start + 0.001 && t < env.end) {
        param.exponentialRampToValueAtTime(Math.max(SILENT, this._envValue(env, t)), t);
      } else {
        param.setValueAtTime(SILENT, t);
      }
      param.linearRampToValueAtTime(SILENT, t + fade);
    }

    chokeOpenHat(t, chSource) {
      const oh = this._oh;
      if (!oh || this.ohActiveUntil <= t || oh.start > t) return false;
      this._cutVca(this.ohVca.gain, oh, t, CHOKE_TIME);
      oh.end = t; // already handled
      this.ohActiveUntil = t + CHOKE_TIME;
      if (this.onChoke) this.onChoke(t, { chSource, ohSource: oh.source });
      return true;
    }

    _closedHat(t, v, source) {
      this.chokeOpenHat(t, source);
      this._chTimes = this._chTimes.filter((c) => c.time > this.ctx.currentTime);
      this._chTimes.push({ time: t, source });
      const g = this.chVca.gain;
      if (this._ch && t < this._ch.end) this._cutVca(g, this._ch, t, 0.001);
      else g.cancelScheduledValues(t);
      const env = { start: t + 0.001, peak: v * 0.8, end: t + 0.05 };
      g.setValueAtTime(SILENT, env.start);
      g.linearRampToValueAtTime(env.peak, env.start + 0.001);
      g.exponentialRampToValueAtTime(SILENT, env.end);
      this._ch = env;
    }

    _openHat(t, v, source) {
      const dur = 0.32 + this.params.decay * 0.25;
      const g = this.ohVca.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(SILENT, t);
      g.linearRampToValueAtTime(v * 0.65, t + 0.001);
      g.exponentialRampToValueAtTime(SILENT, t + dur);
      this._oh = { start: t, peak: v * 0.65, end: t + dur, source };
      this.ohActiveUntil = t + dur;
      // A closed hat already queued after this moment still has to choke it
      const next = this._chTimes
        .filter((c) => c.time >= t && c.time < t + dur)
        .sort((a, b) => a.time - b.time)[0];
      if (next) this.chokeOpenHat(next.time, next.source);
    }

    _clap(t, v) {
      const { snappy, tone } = this.params;
      const tail = 0.2 + snappy * 0.14;
      const noise = this._noise(t, 0.02 + tail + 0.02);
      const bp = this._filter('bandpass', 800 + tone * 600, 1.4);
      const amp = this.ctx.createGain();
      const g = amp.gain;
      [0, 0.01].forEach((off) => {
        g.setValueAtTime(v, t + off);
        g.exponentialRampToValueAtTime(v * 0.12, t + off + 0.009);
      });
      g.setValueAtTime(v, t + 0.02);
      g.exponentialRampToValueAtTime(SILENT, t + 0.02 + tail);
      noise.connect(bp);
      bp.connect(amp);
      amp.connect(this.drumSumBus);
      this._cleanup(noise, [noise, bp, amp]);
    }

    _cowbell(t, v) {
      const ratio = this.pitchRatio();
      const bp = this._filter('bandpass', 780 * ratio, 4);
      const amp = this.ctx.createGain();
      amp.gain.setValueAtTime(SILENT, t);
      amp.gain.linearRampToValueAtTime(v * 0.9, t + 0.002);
      amp.gain.exponentialRampToValueAtTime(v * 0.25, t + 0.045);
      amp.gain.exponentialRampToValueAtTime(SILENT, t + 0.36);
      bp.connect(amp);
      amp.connect(this.drumSumBus);
      const oscs = [540, 800].map((freq) => {
        const osc = this.ctx.createOscillator();
        osc.type = 'square';
        osc.frequency.setValueAtTime(freq * ratio, t);
        osc.connect(bp);
        osc.start(t);
        osc.stop(t + 0.38);
        return osc;
      });
      this._cleanup(oscs[0], [oscs[0], oscs[1], bp, amp]);
    }

    /* ---------- ratchet (1/32 hat roll) ---------- */

    startRatchet(voiceId, velocity = 0.8) {
      if (!this.ctx || !this.ratchetEnabled || (voiceId !== 'CH' && voiceId !== 'OH')) return false;
      this.stopRatchet();
      const bpm = () => (this.clock ? this.clock.bpm : 112);
      const half = () => 60 / bpm() / 8;
      let next = this.ctx.currentTime;
      if (this.clock && this.clock.running) {
        const origin = this.clock.nextStepTime;
        next = origin + Math.ceil((next - origin) / half()) * half();
      }
      const pump = () => {
        while (next < this.ctx.currentTime + 0.08) {
          const len = half() * 0.85;
          const g = this.ratchetVca.gain;
          this.chokeOpenHat(next, 'pad');
          g.setValueAtTime(SILENT, next);
          g.linearRampToValueAtTime(clamp(velocity, 0.05, 1) * 0.7, next + 0.001);
          g.exponentialRampToValueAtTime(SILENT, next + (voiceId === 'CH' ? Math.min(len, 0.04) : len));
          if (this.onHit) this.onHit(voiceId, next, 'ratchet');
          next += half();
        }
      };
      this.ratchetVca.gain.cancelScheduledValues(this.ctx.currentTime);
      this._ratchet = setInterval(pump, 25);
      pump();
      return true;
    }

    stopRatchet() {
      if (!this._ratchet) return;
      clearInterval(this._ratchet);
      this._ratchet = null;
      const g = this.ratchetVca.gain;
      const now = this.ctx.currentTime;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(SILENT, g.value), now);
      g.linearRampToValueAtTime(0, now + 0.005);
    }

    /* ---------- pattern + sequencing ---------- */

    loopSteps() {
      return this.loopBars * STEPS_PER_BAR;
    }

    setLoopBars(n) {
      if (n === 1 || n === 2 || n === 4) this.loopBars = n;
    }

    cycleStep(voice, step) {
      this.pattern[voice][step] = (this.pattern[voice][step] + 1) % 3;
      return this.pattern[voice][step];
    }

    copyBar(from, to) {
      VOICES.forEach((v) => {
        const src = this.pattern[v].slice(from * STEPS_PER_BAR, (from + 1) * STEPS_PER_BAR);
        this.pattern[v].splice(to * STEPS_PER_BAR, STEPS_PER_BAR, ...src);
      });
    }

    clearLane(voice, bar) {
      this.pattern[voice].fill(0, bar * STEPS_PER_BAR, (bar + 1) * STEPS_PER_BAR);
    }

    scheduleStep(tick, time, stepDur) {
      if (!this.ctx || (this.clock && !this.clock.drumsEnabled)) return;
      const step = tick % this.loopSteps();
      const level = VOICES.reduce((max, v) => Math.max(max, this.pattern[v][step]), 0);
      if (level) this._emitCv(level === 2 ? 1 : 0.5, time, stepDur);
      STEP_ORDER.forEach((v) => {
        const val = this.pattern[v][step];
        if (val) this.trigger(v, val === 2 ? 1 : 0.7, time, 'seq');
      });
      this.visualQueue.push({ step, bar: Math.floor(step / STEPS_PER_BAR), time });
      if (this.visualQueue.length > 64) this.visualQueue.shift();
    }

    _emitCv(level, time, stepDur) {
      const tau = stepDur / 3;
      const offset = this.stepCvNode.offset;
      offset.setValueAtTime(level, time);
      offset.setTargetAtTime(0, time + 0.005, tau);
      this.cvEvents.push({ time, level, tau });
      if (this.cvEvents.length > 16) this.cvEvents.shift();
    }

    /** Control-rate copy of the step CV at a given audio time. */
    getStepCv(time) {
      for (let i = this.cvEvents.length - 1; i >= 0; i--) {
        const e = this.cvEvents[i];
        if (e.time <= time) return e.level * Math.exp(-Math.max(0, time - e.time - 0.005) / e.tau);
      }
      return 0;
    }

    /** Latest step that has actually started sounding, for the playhead. */
    drainVisual(now) {
      let due = null;
      while (this.visualQueue.length && this.visualQueue[0].time <= now) due = this.visualQueue.shift();
      return due;
    }

    /* ---------- persistence ---------- */

    exportState() {
      return {
        params: Object.assign({}, this.params),
        loopBars: this.loopBars,
        pattern: VOICES.reduce((o, v) => {
          o[v] = this.pattern[v].join('');
          return o;
        }, {}),
      };
    }

    importState(state) {
      if (!state) return;
      Object.keys(state.params || {}).forEach((k) => this.setParam(k, state.params[k]));
      this.setLoopBars(state.loopBars);
      VOICES.forEach((v) => {
        const row = state.pattern && state.pattern[v];
        if (typeof row !== 'string') return;
        for (let i = 0; i < TOTAL_STEPS; i++) this.pattern[v][i] = clamp(Number(row[i]) || 0, 0, 2);
      });
    }
  }

  Drum808Engine.VOICES = VOICES;
  Drum808Engine.HAT_FREQS = HAT_FREQS;
  Drum808Engine.STEPS_PER_BAR = STEPS_PER_BAR;

  KG.Drum808Engine = Drum808Engine;
  KG.LookaheadClock = LookaheadClock;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { Drum808Engine, LookaheadClock };
  }
})(typeof window !== 'undefined' ? window : globalThis);
