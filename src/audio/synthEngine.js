/**
 * KnobGoblin Audio Engine (Web Audio API)
 * Cleanly separated from UI and game logic so it can later be swapped
 * for a native Rust/WASM DSP engine in Tauri / Pro builds.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  class SynthEngine {
    constructor() {
      this.ctx = null;
      this.masterGain = null;
      this.filterNode = null;
      this.driveNode = null;
      this.delayNode = null;
      this.delayFeedback = null;
      this.delayWet = null;
      this.analyser = null;
      this.lfoOsc = null;
      this.lfoGain = null;

      this.activeVoices = new Map(); // midiNote -> voice object

      // Recording state (pure PCM WAV capture)
      this.isRecording = false;
      this.recorderNode = null;
      this.recordedBuffers = [];
      this.recordedLength = 0;

      // Synth parameters
      this.params = {
        waveform: 'sawtooth',
        detune: 0,
        masterVolume: 0.45,
        attack: 0.03,
        decay: 0.2,
        sustain: 0.7,
        release: 0.35,
        filterEnabled: false,
        filterCutoff: 2400,
        filterResonance: 2.5,
        subEnabled: false,
        subLevel: 0.0,
        lfoEnabled: false,
        lfoRate: 3.5,
        lfoDepth: 0,
        fxEnabled: false,
        driveAmount: 0,
        delayMix: 0,
      };

      // MIDI callback
      this.onMidiNote = null;

      // Shared mix bus, patch inputs and clock-scheduled loop voices
      this.mainMixBus = null;
      this.pitchModBus = null;
      this.scheduledVoices = new Set();
      this.patchCutoffBase = null; // audible base while a cable drives the filter
      this.patchDelayBase = null;
      this.onNote = null; // (startTime) for take tracking
      this._readyFns = [];

      // Named buses an insert effect can sit on: synth, 808, mono, master
      this.buses = {};
      this.insert = { id: 'off', fx: null };
      this._fxSeen = new Set();
    }

    /** Run fn once the audio graph exists (never creates it). */
    whenReady(fn) {
      if (this.ctx) fn();
      else this._readyFns.push(fn);
    }

    _resume() {
      if (this.ctx.state !== 'running') {
        const p = this.ctx.resume();
        if (p && p.catch) p.catch(() => {}); // no gesture yet: try again next touch
      }
      if (!this._iosUnlocked && this.ctx.createBuffer && this.ctx.createBufferSource) {
        try {
          const buf = this.ctx.createBuffer(1, 1, 22050);
          const src = this.ctx.createBufferSource();
          src.buffer = buf;
          src.connect(this.ctx.destination);
          src.start(0);
          this._iosUnlocked = true;
        } catch (_) {}
      }
    }

    init() {
      if (this.ctx) {
        this._resume();
        return;
      }

      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      this.ctx = new AudioCtx();

      // Master chain: Voices -> Filter -> Drive -> (Dry + Delay) -> MasterGain -> Analyser -> Destination
      this.filterNode = this.ctx.createBiquadFilter();
      this.filterNode.type = 'lowpass';
      this.filterNode.frequency.value = 20000; // wide open until unlocked
      this.filterNode.Q.value = 1;

      this.driveNode = this.ctx.createWaveShaper();
      this.driveNode.curve = this._makeDistortionCurve(0);
      this.driveNode.oversample = '2x';

      // Simple warm stereo-feel echo/delay
      this.delayNode = this.ctx.createDelay(1.0);
      this.delayNode.delayTime.value = 0.28;
      this.delayFeedback = this.ctx.createGain();
      this.delayFeedback.gain.value = 0.35;
      this.delayWet = this.ctx.createGain();
      this.delayWet.gain.value = 0;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.params.masterVolume;

      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.82;

      // LFO targeting filter frequency
      this.lfoOsc = this.ctx.createOscillator();
      this.lfoOsc.type = 'sine';
      this.lfoOsc.frequency.value = this.params.lfoRate;
      this.lfoGain = this.ctx.createGain();
      this.lfoGain.gain.value = 0;
      this.lfoOsc.connect(this.lfoGain);
      this.lfoGain.connect(this.filterNode.frequency);
      this.lfoOsc.start();

      // Routing
      // swapGain dips for a few ms during A/B switches to hide clicks
      this.swapGain = this.ctx.createGain();
      this.filterNode.connect(this.driveNode);
      this.driveNode.connect(this.swapGain);
      this._buildMasterChain();
      this._registerBus('synth', this.swapGain, this.mainMixBus);

      // Patch bay pitch / FM input, shared by every voice's detune
      this.pitchModBus = this.ctx.createGain();

      // Delay send
      this.driveNode.connect(this.delayNode);
      this.delayNode.connect(this.delayFeedback);
      this.delayFeedback.connect(this.delayNode);
      this.delayNode.connect(this.delayWet);
      this.delayWet.connect(this.swapGain);

      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      this.applyAllParams();
      this._resume();
      this._readyFns.splice(0).forEach((fn) => fn());
    }

    /*
     * mainMixBus -> drive pre-gain -> soft shaper -> limiter -> masterGain
     * Unpatched it is a straight wire up to a level of 2.0 (pre master volume).
     */
    _buildMasterChain() {
      const ctx = this.ctx;
      const gain = (v) => {
        const g = ctx.createGain();
        g.gain.value = v;
        return g;
      };
      this.mainMixBus = gain(1);
      this.masterDrivePreGain = gain(1);
      const shaperTrim = gain(1 / 3); // fit +/-3 into the shaper's +/-1 input
      this.masterDriveShaper = ctx.createWaveShaper();
      const n = 6145;
      const curve = new Float32Array(n);
      const knee = 2.0;
      for (let i = 0; i < n; i++) {
        const v = ((i * 2) / (n - 1) - 1) * 3;
        const a = Math.abs(v);
        const out = a <= knee ? a : knee + 0.6 * Math.tanh((a - knee) / 0.6);
        curve[i] = (Math.sign(v) * out) / 2;
      }
      this.masterDriveShaper.curve = curve;
      this.masterLimiter = ctx.createDynamicsCompressor();
      this.masterLimiter.threshold.value = 0;
      this.masterLimiter.knee.value = 0;
      this.masterLimiter.ratio.value = 20;
      this.masterLimiter.attack.value = 0.003;
      this.masterLimiter.release.value = 0.1;
      const makeup = gain(2);

      this._registerBus('master', this.mainMixBus, this.masterDrivePreGain);
      this.masterDrivePreGain.connect(shaperTrim);
      shaperTrim.connect(this.masterDriveShaper);
      this.masterDriveShaper.connect(this.masterLimiter);
      this.masterLimiter.connect(makeup);
      makeup.connect(this.masterGain);

      this.masterDriveModGain = gain(5);
      this.masterDriveModGain.connect(this.masterDrivePreGain.gain);
    }

    connectDrumBus(node) {
      this.init();
      this._registerBus('808', node, this.mainMixBus);
    }

    /** Another instrument (e.g. Goblin-101) joins the mix as a named bus. */
    connectInstrumentBus(id, node) {
      this.init();
      this._registerBus(id, node, this.mainMixBus);
    }

    _registerBus(id, node, dest) {
      const route = this.ctx.createGain();
      node.connect(route);
      this.buses[id] = { node, route, dest };
      const ins = this.insert;
      if (ins.id === id && ins.fx) {
        route.connect(ins.fx.input);
        ins.fx.output.connect(dest);
      } else {
        route.connect(dest);
      }
    }

    /**
     * Put an insert effect ({ input, output } nodes) on one bus, or id 'off'.
     * Only one insert exists; moving it dips the affected buses for ~10ms.
     */
    setInsert(id, fx) {
      const prev = this.insert;
      const next = id && id !== 'off' && fx ? { id, fx } : { id: 'off', fx: null };
      if (prev.id === next.id && prev.fx === next.fx) return;
      this.insert = next;
      if (next.fx) this._fxSeen.add(next.fx);
      if (!this.ctx) return;
      const routes = [this.buses[prev.id], this.buses[next.id]].filter(Boolean).map((b) => b.route);
      const now = this.ctx.currentTime;
      routes.forEach((r) => {
        r.gain.cancelScheduledValues(now);
        r.gain.setValueAtTime(r.gain.value, now);
        r.gain.linearRampToValueAtTime(0, now + 0.01);
      });
      clearTimeout(this._insertTimer);
      this._insertTimer = setTimeout(() => this._applyInsert(), 12);
    }

    /** Rebuild every bus route from scratch, then fade them all back in. */
    _applyInsert() {
      Object.values(this.buses).forEach((b) => {
        b.route.disconnect();
        b.route.connect(b.dest);
      });
      this._fxSeen.forEach((fx) => fx.output.disconnect());
      const ins = this.insert;
      const cur = this.buses[ins.id];
      if (cur && ins.fx) {
        cur.route.disconnect();
        cur.route.connect(ins.fx.input);
        ins.fx.output.connect(cur.dest);
      }
      const t = this.ctx.currentTime;
      Object.values(this.buses).forEach((b) => {
        b.route.gain.cancelScheduledValues(t);
        b.route.gain.setValueAtTime(b.route.gain.value, t);
        b.route.gain.linearRampToValueAtTime(1, t + 0.01);
      });
    }

    setPatchCutoffBase(hz) {
      this.patchCutoffBase = hz;
      if (this.ctx) this.setParam('filterCutoff', this.params.filterCutoff);
    }

    setPatchDelayBase(mix) {
      this.patchDelayBase = mix;
      if (this.ctx) this.setParam('delayMix', this.params.delayMix);
    }

    midiToFreq(midi) {
      return 440 * Math.pow(2, (midi - 69) / 12);
    }

    setParam(key, value) {
      this.params[key] = value;
      if (!this.ctx) return;
      const now = this.ctx.currentTime;

      switch (key) {
        case 'masterVolume':
          this.masterGain.gain.setTargetAtTime(value, now, 0.015);
          break;
        case 'filterEnabled':
        case 'filterCutoff':
          this.filterNode.frequency.setTargetAtTime(
            this.params.filterEnabled ? this.params.filterCutoff : this.patchCutoffBase || 20000,
            now,
            0.02
          );
          break;
        case 'filterResonance':
          this.filterNode.Q.setTargetAtTime(
            this.params.filterEnabled ? value : 1,
            now,
            0.02
          );
          break;
        case 'lfoRate':
          this.lfoOsc.frequency.setTargetAtTime(value, now, 0.02);
          break;
        case 'lfoEnabled':
        case 'lfoDepth':
          this.lfoGain.gain.setTargetAtTime(
            this.params.lfoEnabled ? this.params.lfoDepth : 0,
            now,
            0.02
          );
          break;
        case 'fxEnabled':
        case 'driveAmount':
          this.driveNode.curve = this._makeDistortionCurve(
            this.params.fxEnabled ? this.params.driveAmount : 0
          );
          if (key === 'fxEnabled') this.setParam('delayMix', this.params.delayMix);
          break;
        case 'delayMix': {
          let wet = this.params.fxEnabled ? this.params.delayMix : 0;
          if (this.patchDelayBase && wet < this.patchDelayBase) wet = this.patchDelayBase;
          this.delayWet.gain.setTargetAtTime(wet, now, 0.02);
          break;
        }
        case 'waveform':
          this._allVoices().forEach((v) => {
            v.osc.type = value;
          });
          break;
        case 'detune':
          this._allVoices().forEach((v) => {
            v.osc.detune.setTargetAtTime(value, now, 0.02);
            if (v.osc2Gain) v.osc2Gain.gain.setTargetAtTime(value > 1 ? 0.5 : 0, now, 0.02);
            if (v.osc2) v.osc2.detune.setTargetAtTime(-value, now, 0.02);
          });
          break;
        case 'subEnabled':
        case 'subLevel':
          this._allVoices().forEach((v) => {
            if (v.subGain) {
              v.subGain.gain.setTargetAtTime(
                this.params.subEnabled ? this.params.subLevel * 0.55 : 0,
                now,
                0.02
              );
            }
          });
          break;
      }
    }

    /**
     * Change several sound settings at once without a pop: dip, swap, restore.
     * this.params updates immediately; the audio follows about 15ms later.
     */
    applySound(next) {
      Object.assign(this.params, next);
      if (!this.ctx) return;
      const gain = this.swapGain.gain;
      const now = this.ctx.currentTime;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(gain.value, now);
      gain.linearRampToValueAtTime(0.0001, now + 0.012);
      clearTimeout(this._swapTimer);
      this._swapTimer = setTimeout(() => {
        Object.keys(this.params).forEach((k) => {
          if (k !== 'masterVolume') this.setParam(k, this.params[k]);
        });
        const t = this.ctx.currentTime;
        gain.cancelScheduledValues(t);
        gain.setValueAtTime(gain.value, t);
        gain.linearRampToValueAtTime(1, t + 0.015);
      }, 15);
    }

    applyAllParams() {
      Object.keys(this.params).forEach((k) => this.setParam(k, this.params[k]));
    }

    noteOn(midiNote, velocity = 0.85) {
      this.init();
      if (this.activeVoices.has(midiNote)) {
        this.noteOff(midiNote, true);
      }

      const now = this.ctx.currentTime;
      const voice = this._createVoice(midiNote, now);

      // ADSR envelope
      const { attack, decay, sustain, peak } = this._envelope(velocity);
      voice.voiceGain.gain.linearRampToValueAtTime(peak, now + attack);
      voice.voiceGain.gain.exponentialRampToValueAtTime(sustain, now + attack + decay);

      this.activeVoices.set(midiNote, voice);
      if (this.onNote) this.onNote(now);
    }

    /**
     * Sample-accurate note for the loop: starts at "when", releases after
     * "duration". Kept apart from held keys so they never steal each other.
     */
    playScheduledNote(midiNote, velocity, when, duration) {
      this.init();
      const t = Math.max(when, this.ctx.currentTime);
      const voice = this._createVoice(midiNote, t);
      const { attack, decay, sustain, peak } = this._envelope(velocity);
      const release = Math.max(0.02, this.params.release);
      const end = t + duration;
      const g = voice.voiceGain.gain;

      if (duration <= attack) {
        g.linearRampToValueAtTime(Math.max(0.001, (peak * duration) / attack), end);
      } else {
        g.linearRampToValueAtTime(peak, t + attack);
        if (duration <= attack + decay) {
          g.exponentialRampToValueAtTime(peak * Math.pow(sustain / peak, (duration - attack) / decay), end);
        } else {
          g.exponentialRampToValueAtTime(sustain, t + attack + decay);
          g.setValueAtTime(sustain, end);
        }
      }
      g.exponentialRampToValueAtTime(0.0001, end + release);

      voice.start = t;
      voice.end = end + release;
      this.scheduledVoices.add(voice);
      this._stopVoice(voice, end + release + 0.03);
      if (this.onNote) this.onNote(t);
    }

    stopScheduled() {
      if (!this.ctx) return;
      const now = this.ctx.currentTime;
      this.scheduledVoices.forEach((v) => {
        const g = v.voiceGain.gain;
        const level = Math.max(0.0001, g.value);
        g.cancelScheduledValues(now);
        g.setValueAtTime(level, now);
        g.exponentialRampToValueAtTime(0.0001, now + 0.02);
        this._stopVoice(v, now + 0.04);
      });
    }

    isSounding() {
      if (this.activeVoices.size) return true;
      if (!this.ctx) return false;
      const now = this.ctx.currentTime;
      return Array.from(this.scheduledVoices).some((v) => v.start <= now && now < v.end);
    }

    _allVoices() {
      return Array.from(this.activeVoices.values()).concat(Array.from(this.scheduledVoices));
    }

    _envelope(velocity) {
      return {
        attack: Math.max(0.005, this.params.attack),
        decay: Math.max(0.02, this.params.decay),
        sustain: Math.max(0.001, Math.max(0.01, this.params.sustain) * velocity * 0.45),
        peak: velocity * 0.45,
      };
    }

    _stopVoice(voice, stopAt) {
      try {
        voice.osc.stop(stopAt);
        voice.osc2.stop(stopAt);
        voice.subOsc.stop(stopAt);
      } catch (_) {}
    }

    _createVoice(midiNote, now) {
      const freq = this.midiToFreq(midiNote);

      const voiceGain = this.ctx.createGain();
      voiceGain.gain.setValueAtTime(0.0001, now);

      // Main oscillator
      const osc = this.ctx.createOscillator();
      osc.type = this.params.waveform;
      osc.frequency.setValueAtTime(freq, now);
      osc.detune.setValueAtTime(this.params.detune, now);

      // Subtle second detuned voice when detune > 2 for instant supersaw/warmth
      const osc2 = this.ctx.createOscillator();
      osc2.type = this.params.waveform;
      osc2.frequency.setValueAtTime(freq, now);
      osc2.detune.setValueAtTime(-this.params.detune, now);
      const osc2Gain = this.ctx.createGain();
      osc2Gain.gain.value = this.params.detune > 1 ? 0.5 : 0.0;

      // Sub-oscillator (-1 octave sine/triangle hybrid)
      const subOsc = this.ctx.createOscillator();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(freq / 2, now);
      const subGain = this.ctx.createGain();
      subGain.gain.value = this.params.subEnabled ? this.params.subLevel * 0.55 : 0;

      osc.connect(voiceGain);
      osc2.connect(osc2Gain);
      osc2Gain.connect(voiceGain);
      subOsc.connect(subGain);
      subGain.connect(voiceGain);
      voiceGain.connect(this.filterNode);

      // Patch bay pitch modulation reaches every oscillator of the voice
      const oscs = [osc, osc2, subOsc];
      oscs.forEach((o) => this.pitchModBus.connect(o.detune));

      const voice = { osc, osc2, osc2Gain, subOsc, subGain, voiceGain };
      osc.onended = () => {
        this.scheduledVoices.delete(voice);
        oscs.forEach((o) => {
          try {
            this.pitchModBus.disconnect(o.detune);
          } catch (_) {}
          o.disconnect();
        });
        osc2Gain.disconnect();
        subGain.disconnect();
        voiceGain.disconnect();
      };

      osc.start(now);
      osc2.start(now);
      subOsc.start(now);
      return voice;
    }

    noteOff(midiNote, immediate = false) {
      if (!this.ctx) return;
      const voice = this.activeVoices.get(midiNote);
      if (!voice) return;
      this.activeVoices.delete(midiNote);

      const now = this.ctx.currentTime;
      const release = immediate ? 0.02 : Math.max(0.02, this.params.release);

      voice.voiceGain.gain.cancelScheduledValues(now);
      voice.voiceGain.gain.setValueAtTime(
        Math.max(0.0001, voice.voiceGain.gain.value),
        now
      );
      voice.voiceGain.gain.exponentialRampToValueAtTime(0.0001, now + release);

      this._stopVoice(voice, now + release + 0.03);
    }

    allNotesOff() {
      Array.from(this.activeVoices.keys()).forEach((n) => this.noteOff(n, true));
    }

    /**
     * Comical bootleg tape-chew / tape-stop scam sound effect!
     */
    playTapeScamEffect() {
      this.init();
      const now = this.ctx.currentTime;

      // Pitch-drooping tape motor whine
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(240, now);
      osc.frequency.linearRampToValueAtTime(290, now + 0.12);
      osc.frequency.exponentialRampToValueAtTime(38, now + 0.85);

      gain.gain.setValueAtTime(0.22, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.9);

      osc.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(now);
      osc.stop(now + 0.92);

      // Crackle/chew noise burst
      const bufSize = this.ctx.sampleRate * 0.45;
      const noiseBuf = this.ctx.createBuffer(1, bufSize, this.ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * (i % 900 < 300 ? 0.6 : 0.12);
      }
      const noise = this.ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const noiseFilter = this.ctx.createBiquadFilter();
      noiseFilter.type = 'bandpass';
      noiseFilter.frequency.value = 1100;
      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.28, now + 0.15);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);

      noise.connect(noiseFilter);
      noiseFilter.connect(noiseGain);
      noiseGain.connect(this.ctx.destination);
      noise.start(now + 0.15);
    }

    /**
     * Cute RPG coin / level-up chime
     */
    playCoinChime(isLevelUp = false) {
      this.init();
      const now = this.ctx.currentTime;
      const notes = isLevelUp ? [523.25, 659.25, 783.99, 1046.5] : [880, 1318.5];
      notes.forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + idx * 0.075);
        g.gain.setValueAtTime(0.14, now + idx * 0.075);
        g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.075 + 0.18);
        osc.connect(g);
        g.connect(this.ctx.destination);
        osc.start(now + idx * 0.075);
        osc.stop(now + idx * 0.075 + 0.2);
      });
    }

    /**
     * Real Studio WAV Recorder (pure PCM capture -> downloadable .wav Blob)
     */
    startRecording() {
      this.init();
      if (this.isRecording) return;
      this.recordedBuffers = [];
      this.recordedLength = 0;
      this.isRecording = true;

      // ScriptProcessorNode is universally supported even over file:// without external worklet files
      this.recorderNode = this.ctx.createScriptProcessor(4096, 1, 1);
      this.recorderNode.onaudioprocess = (e) => {
        if (!this.isRecording) return;
        const input = e.inputBuffer.getChannelData(0);
        this.recordedBuffers.push(new Float32Array(input));
        this.recordedLength += input.length;
      };
      this.masterGain.connect(this.recorderNode);
      this.recorderNode.connect(this.ctx.destination);
    }

    recordedSeconds() {
      return this.ctx ? this.recordedLength / this.ctx.sampleRate : 0;
    }

    /** maxSeconds trims the take to an exact length. */
    stopRecording(maxSeconds) {
      if (!this.isRecording) return null;
      this.isRecording = false;
      if (this.recorderNode) {
        try {
          this.masterGain.disconnect(this.recorderNode);
          this.recorderNode.disconnect();
        } catch (_) {}
        this.recorderNode = null;
      }
      if (this.recordedLength === 0) return null;
      const limit = maxSeconds ? Math.floor(maxSeconds * this.ctx.sampleRate) : this.recordedLength;
      return this._encodeWAV(
        this.recordedBuffers,
        this.recordedLength,
        this.ctx.sampleRate,
        Math.min(limit, this.recordedLength)
      );
    }

    _encodeWAV(buffers, totalLength, sampleRate, keepLength = totalLength) {
      let merged = new Float32Array(totalLength);
      let offset = 0;
      for (const b of buffers) {
        merged.set(b, offset);
        offset += b.length;
      }
      merged = merged.subarray(0, keepLength);

      const buffer = new ArrayBuffer(44 + merged.length * 2);
      const view = new DataView(buffer);

      const writeStr = (pos, str) => {
        for (let i = 0; i < str.length; i++) view.setUint8(pos + i, str.charCodeAt(i));
      };

      writeStr(0, 'RIFF');
      view.setUint32(4, 36 + merged.length * 2, true);
      writeStr(8, 'WAVE');
      writeStr(12, 'fmt ');
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true); // PCM
      view.setUint16(22, 1, true); // Mono
      view.setUint32(24, sampleRate, true);
      view.setUint32(28, sampleRate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      writeStr(36, 'data');
      view.setUint32(40, merged.length * 2, true);

      let idx = 44;
      for (let i = 0; i < merged.length; i++) {
        const s = Math.max(-1, Math.min(1, merged[i]));
        view.setInt16(idx, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        idx += 2;
      }
      return new Blob([view], { type: 'audio/wav' });
    }

    _makeDistortionCurve(amount) {
      const k = amount * 60;
      const samples = 256;
      const curve = new Float32Array(samples);
      for (let i = 0; i < samples; i++) {
        const x = (i * 2) / samples - 1;
        curve[i] = k === 0 ? x : ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x));
      }
      return curve;
    }

    /**
     * Optional Web MIDI API auto-connect (all 16 channels, hot-plug aware)
     */
    initMIDI(onStatus) {
      const report = (text) => {
        if (onStatus) onStatus(text);
      };

      if (!navigator.requestMIDIAccess) {
        report(global.isSecureContext === false
          ? 'MIDI blocked: page must be opened over https'
          : 'Web MIDI not supported in this browser');
        return;
      }

      report('MIDI: waiting for permission...');
      navigator.requestMIDIAccess().then(
        (access) => {
          const held = new Map(); // "inputId:channel:note" -> note

          const handle = (inputId, msg) => {
            const [status, note, vel] = msg.data;
            const type = status & 0xf0; // message type, ignoring the channel
            const id = `${inputId}:${status & 0x0f}:${note}`;
            if (type === 0x90 && vel > 0) {
              held.set(id, note);
              if (this.onMidiNote) this.onMidiNote('on', note, vel / 127);
            } else if (type === 0x80 || (type === 0x90 && vel === 0)) {
              held.delete(id);
              if (this.onMidiNote) this.onMidiNote('off', note, 0);
            }
          };

          const bindInputs = () => {
            const names = [];
            const connected = new Set();
            access.inputs.forEach((input) => {
              if (input.state === 'disconnected') return;
              connected.add(input.id);
              names.push(input.name || 'MIDI device');
              input.onmidimessage = (msg) => handle(input.id, msg);
            });

            // Release notes left hanging by an unplugged device
            held.forEach((note, id) => {
              if (connected.has(id.split(':').slice(0, -2).join(':'))) return;
              held.delete(id);
              if (this.onMidiNote) this.onMidiNote('off', note, 0);
            });

            report(names.length ? `MIDI: ${names.join(', ')}` : 'No USB MIDI device detected');
          };

          bindInputs();
          access.onstatechange = bindInputs;
        },
        (err) => report(`MIDI unavailable (${(err && err.name) || 'permission denied'})`)
      );
    }
  }

  KG.SynthEngine = SynthEngine;
})(window);
