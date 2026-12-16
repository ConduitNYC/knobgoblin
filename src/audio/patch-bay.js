/**
 * KnobGoblin Patch Bay: virtual patch cables between synth and 808.
 * Audio routing only, no UI code. Works before audio exists: cables are
 * remembered and wired up when attach() is called.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  const SOURCES = {
    lfo: 'LFO Out',
    env_follow: '808 Env Follow',
    step_cv: 'Step CV / Accent',
    noise: 'Noise Out',
    mono_env: '101 Env',
    mono_lfo: '101 LFO',
    bank_follow: 'Gnasher Follow',
    guitar_env: 'Shredder Env',
  };

  // scale = how much a ±100% cable moves the destination
  const DESTINATIONS = {
    synth_cutoff: { label: 'Synth Cutoff', scale: 3200 },
    synth_pitch: { label: 'Synth Pitch / FM', scale: 1200 },
    kick_decay: { label: '808 Kick Decay', scale: 0.9, control: true },
    hat_cutoff: { label: '808 Hat Cutoff', scale: 4500 },
    master_drive: { label: 'Master Drive', scale: 1 },
    delay_fb: { label: 'Delay Feedback', scale: 1 },
    mono_cutoff: { label: '101 Cutoff', scale: 3 }, // octaves
    mono_pitch: { label: '101 Pitch', scale: 1200 }, // cents
    mono_pw: { label: '101 Pulse Width', scale: 1 },
    bank_cut: { label: 'Gnasher Cutoff', scale: 3 }, // octaves, both filters
    bank_drive: { label: 'Gnasher Drive', scale: 0.6 },
    guitar_pitch: { label: 'Shredder Whammy', scale: 1200 }, // cents
    guitar_cutoff: { label: 'Shredder Filter', scale: 3 }, // octaves
    guitar_fuzz: { label: 'Shredder Fuzz', scale: 0.8 },
  };

  // Which patch inputs change audio that the Gnasher Bank hears on each insert bus
  const HEARD_BY_INSERT = {
    synth: ['synth_cutoff', 'synth_pitch'],
    mono: ['mono_cutoff', 'mono_pitch', 'mono_pw'],
    guitar: ['guitar_pitch', 'guitar_cutoff', 'guitar_fuzz'],
    '808': ['hat_cutoff'],
    master: [
      'synth_cutoff', 'synth_pitch', 'mono_cutoff', 'mono_pitch', 'mono_pw',
      'guitar_pitch', 'guitar_cutoff', 'guitar_fuzz', 'hat_cutoff',
    ],
  };

  const BASE_LIMIT = 2;
  const JUMPER_LIMIT = 6;
  const DEFAULT_DEPTH = 0.65;
  const DUCK_DEPTH = -0.75;
  const CUTOFF_BASE = 2800;
  const DELAY_WET_BASE = 0.3;
  const RAMP = 0.01;
  const UNPLUG_MS = 15;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  class PatchBay {
    constructor({ synth, drum, mono, bank, guitar, isUnlocked } = {}) {
      this.synth = synth;
      this.drum = drum;
      this.mono = mono || null; // Goblin-101 engine (optional)
      this.bank = bank || null; // Gnasher Bank engine (optional)
      this.guitar = guitar || null; // Goblin Shredder guitar engine (optional)
      this.isUnlocked = isUnlocked || (() => false);
      this.ctx = null;
      this.cables = [];
      this.tap = 'kick';
      this.envValue = 0;
      this.ducking = false;
      this.onDuck = null;
      this._nextId = 1;
    }

    /* ---------- audio ---------- */

    /** Call once synth and drum engine both have their nodes. */
    attach() {
      if (this.ctx || !this.synth.ctx || !this.drum.ctx) return;
      const ctx = (this.ctx = this.synth.ctx);
      const curve = (n, fn) => {
        const c = new Float32Array(n);
        for (let i = 0; i < n; i++) c[i] = fn((i * 2) / (n - 1) - 1);
        return c;
      };

      // Envelope follower: tap -> rectify -> smooth -> calibrate -> clamp 0..1
      this.envIn = ctx.createGain();
      const rect = ctx.createWaveShaper();
      rect.curve = curve(1025, Math.abs);
      const smooth = ctx.createBiquadFilter();
      smooth.type = 'lowpass';
      smooth.frequency.value = 18;
      smooth.Q.value = 0.5;
      const cal = ctx.createGain();
      cal.gain.value = 1.8;
      this.envOut = ctx.createWaveShaper();
      this.envOut.curve = curve(1025, (x) => clamp(x, 0, 1));
      this.envIn.connect(rect);
      rect.connect(smooth);
      smooth.connect(cal);
      cal.connect(this.envOut);
      this._tapNode().connect(this.envIn);

      const noise = ctx.createBufferSource();
      noise.buffer = this.drum.noiseBuffer;
      noise.loop = true;
      noise.start();

      this.sourceNodes = {
        lfo: this.synth.lfoOsc,
        env_follow: this.envOut,
        step_cv: this.drum.stepCvNode,
        noise,
      };
      if (this.mono) {
        this.mono.init(ctx);
        this.sourceNodes.mono_env = this.mono.envOut;
        this.sourceNodes.mono_lfo = this.mono.lfoOut;
      }
      if (this.bank) {
        this.bank.init(ctx);
        this.sourceNodes.bank_follow = this.bank.followOut;
      }
      if (this.guitar) {
        this.guitar.init(ctx);
        this.sourceNodes.guitar_env = this.guitar.envOut;
      }

      // Small analysers give control-rate readouts of the sources
      this.meters = {};
      Object.keys(this.sourceNodes).filter((id) => id !== 'step_cv' && id !== 'noise').forEach((id) => {
        const a = ctx.createAnalyser();
        a.fftSize = 32;
        this.sourceNodes[id].connect(a);
        this.meters[id] = a;
      });
      this._meterBuf = new Float32Array(32);

      // Delay feedback: all cables are summed then hard-limited, so the
      // loop gain stays at base 0.35 ± 0.5, never above 0.85.
      this.delaySum = ctx.createGain();
      const delayClamp = ctx.createWaveShaper();
      delayClamp.curve = curve(3, (x) => x);
      this.delayScale = ctx.createGain();
      this.delayScale.gain.value = 0.5;
      this.delaySum.connect(delayClamp);
      delayClamp.connect(this.delayScale);
      this.delayScale.connect(this.synth.delayFeedback.gain);

      this.destInputs = {
        synth_cutoff: this.synth.filterNode.frequency,
        synth_pitch: this.synth.pitchModBus,
        hat_cutoff: this.drum.hatFilter.frequency,
        master_drive: this.synth.masterDriveModGain,
        delay_fb: this.delaySum,
      };
      if (this.mono) {
        Object.assign(this.destInputs, {
          mono_cutoff: this.mono.cutoffIn,
          mono_pitch: this.mono.pitchIn,
          mono_pw: this.mono.pwIn,
        });
      }
      if (this.bank) {
        Object.assign(this.destInputs, { bank_cut: this.bank.cutIn, bank_drive: this.bank.driveIn });
      }
      if (this.guitar) {
        Object.assign(this.destInputs, {
          guitar_pitch: this.guitar.pitchIn,
          guitar_cutoff: this.guitar.cutoffIn,
          guitar_fuzz: this.guitar.fuzzIn,
        });
      }

      this.drum.kickDecayMod = (when) => this.kickDecayOffset(when);
      this.cables.forEach((c) => this._wire(c));
      this._updateBases();
    }

    _tapNode() {
      return this.tap === 'master' ? this.drum.masterTap : this.drum.kickTap;
    }

    _wire(cable) {
      if (!this.ctx || DESTINATIONS[cable.to].control) return;
      const now = this.ctx.currentTime;
      const g = this.ctx.createGain();
      g.gain.value = 0;
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(cable.depth * DESTINATIONS[cable.to].scale, now + RAMP);
      this.sourceNodes[cable.from].connect(g);
      g.connect(this.destInputs[cable.to]);
      cable.node = g;
    }

    _unwire(cable) {
      const g = cable.node;
      if (!g) return;
      cable.node = null;
      const now = this.ctx.currentTime;
      g.gain.cancelScheduledValues(now);
      g.gain.setValueAtTime(g.gain.value, now);
      g.gain.linearRampToValueAtTime(0, now + RAMP);
      setTimeout(() => {
        try {
          this.sourceNodes[cable.from].disconnect(g);
        } catch (_) {}
        g.disconnect();
      }, UNPLUG_MS);
    }

    _updateBases() {
      const has = (to) => this.cables.some((c) => c.to === to);
      if (this.synth.setPatchCutoffBase) {
        this.synth.setPatchCutoffBase(has('synth_cutoff') ? CUTOFF_BASE : null);
      }
      if (this.synth.setPatchDelayBase) {
        this.synth.setPatchDelayBase(has('delay_fb') ? DELAY_WET_BASE : null);
      }
    }

    /* ---------- control rate ---------- */

    controlValue(from, when) {
      if (!this.ctx) return 0;
      if (from === 'step_cv') return this.drum.getStepCv(when);
      if (from === 'noise') return Math.random() * 2 - 1;
      const meter = this.meters[from];
      meter.getFloatTimeDomainData(this._meterBuf);
      return this._meterBuf[this._meterBuf.length - 1] || 0;
    }

    kickDecayOffset(when) {
      return this.cables
        .filter((c) => c.to === 'kick_decay')
        .reduce((sum, c) => sum + this.controlValue(c.from, when) * c.depth * DESTINATIONS.kick_decay.scale, 0);
    }

    /** Poll from an animation frame to drive meters and the duck flag. */
    sample() {
      this.envValue = this.ctx ? clamp(this.controlValue('env_follow', this.ctx.currentTime), 0, 1) : 0;
      this.ducking =
        this.envValue > 0.12 &&
        this.cables.some((c) => c.from === 'env_follow' && c.to === 'synth_cutoff' && c.depth < 0);
      if (this.ducking && this.onDuck) this.onDuck(this.envValue);
      return { env: this.envValue, ducking: this.ducking };
    }

    /* ---------- patching ---------- */

    maxCables() {
      return this.isUnlocked() ? JUMPER_LIMIT : BASE_LIMIT;
    }

    defaultDepth(from, to) {
      return from === 'env_follow' && to === 'synth_cutoff' ? DUCK_DEPTH : DEFAULT_DEPTH;
    }

    /** Is this jack backed by an engine in this rig? */
    hasJack(id) {
      if (id.startsWith('mono_')) return !!this.mono;
      if (id.startsWith('bank_')) return !!this.bank;
      if (id.startsWith('guitar_')) return !!this.guitar;
      return true;
    }

    insertBus() {
      return (this.synth.insert && this.synth.insert.id) || 'off';
    }

    // Destinations whose audio is heard by a source (static wiring)
    feedsSources(to, tap = this.tap, insert = this.insertBus()) {
      const out = to === 'hat_cutoff' && tap === 'master' ? ['env_follow'] : [];
      if (this.bank && (HEARD_BY_INSERT[insert] || []).includes(to)) out.push('bank_follow');
      return out;
    }

    /** True if from -> to would close an audio-rate loop outside delay_fb. */
    createsCycle(from, to, tap = this.tap, insert = this.insertBus()) {
      const seen = new Set();
      const queue = [to];
      while (queue.length) {
        const dest = queue.shift();
        // control-rate inputs and the clamped delay path can't run away
        if (dest === 'delay_fb' || (DESTINATIONS[dest] && DESTINATIONS[dest].control)) continue;
        for (const src of this.feedsSources(dest, tap, insert)) {
          if (src === from) return true;
          if (seen.has(src)) continue;
          seen.add(src);
          this.cables.filter((c) => c.from === src).forEach((c) => queue.push(c.to));
        }
      }
      return false;
    }

    find(from, to) {
      return this.cables.find((c) => c.from === from && c.to === to) || null;
    }

    connect(from, to, depth) {
      if (!SOURCES[from] || !DESTINATIONS[to] || !this.hasJack(from) || !this.hasJack(to)) {
        return { ok: false, reason: 'unknown_jack' };
      }
      const existing = this.find(from, to);
      if (existing) return { ok: false, reason: 'duplicate', cable: existing };
      if (from === 'env_follow' && to === 'synth_cutoff' && !this.isUnlocked()) {
        return { ok: false, reason: 'requires_jumper_pack' };
      }
      if (this.cables.length >= this.maxCables()) return { ok: false, reason: 'limit' };
      if (this.createsCycle(from, to)) return { ok: false, reason: 'feedback_cycle' };
      const d = Number.isFinite(depth) ? clamp(depth, -1, 1) : this.defaultDepth(from, to);
      const cable = { id: this._nextId++, from, to, depth: d, node: null };
      this.cables.push(cable);
      this._wire(cable);
      this._updateBases();
      return { ok: true, cable };
    }

    disconnect(id) {
      const i = this.cables.findIndex((c) => c.id === id);
      if (i < 0) return false;
      const [cable] = this.cables.splice(i, 1);
      this._unwire(cable);
      this._updateBases();
      return true;
    }

    disconnectAll() {
      this.cables.slice().forEach((c) => this.disconnect(c.id));
    }

    setDepth(id, depth) {
      const cable = this.cables.find((c) => c.id === id);
      if (!cable || !Number.isFinite(depth)) return false;
      cable.depth = clamp(depth, -1, 1);
      if (cable.node) {
        const g = cable.node.gain;
        const now = this.ctx.currentTime;
        g.cancelScheduledValues(now);
        g.setValueAtTime(g.value, now);
        g.linearRampToValueAtTime(cable.depth * DESTINATIONS[cable.to].scale, now + RAMP);
      }
      return true;
    }

    setFollowerTap(tap) {
      if (tap !== 'kick' && tap !== 'master') return false;
      if (tap === this.tap) return true;
      const loops = this.cables.some(
        (c) => c.from === 'env_follow' && this.createsCycle(c.from, c.to, tap)
      );
      if (loops) return false;
      if (this.ctx) this._tapNode().disconnect(this.envIn);
      this.tap = tap;
      if (this.ctx) this._tapNode().connect(this.envIn);
      return true;
    }

    /** Can the Gnasher Bank move to this bus without closing a follower loop? */
    canInsert(bus) {
      return !this.cables.some((c) => c.from === 'bank_follow' && this.createsCycle(c.from, c.to, this.tap, bus));
    }

    /** Drop whatever the current unlock level no longer allows. */
    enforceLimits() {
      const before = this.cables.length;
      if (!this.isUnlocked()) {
        const duck = this.find('env_follow', 'synth_cutoff');
        if (duck) this.disconnect(duck.id);
      }
      this.cables.slice(this.maxCables()).forEach((c) => this.disconnect(c.id));
      return before !== this.cables.length;
    }

    exportState() {
      return this.cables.map((c) => ({ from: c.from, to: c.to, depth: c.depth }));
    }

    importState(cables) {
      this.disconnectAll();
      (Array.isArray(cables) ? cables : []).forEach((c) => {
        if (c) this.connect(c.from, c.to, c.depth);
      });
    }
  }

  PatchBay.SOURCES = SOURCES;
  PatchBay.DESTINATIONS = DESTINATIONS;
  PatchBay.HEARD_BY_INSERT = HEARD_BY_INSERT;

  KG.PatchBay = PatchBay;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { PatchBay };
  }
})(typeof window !== 'undefined' ? window : globalThis);
