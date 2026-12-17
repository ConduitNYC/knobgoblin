/**
 * A/B Deck: record two takes off the master output, trim and level-match them,
 * play either one, compare readings, and export WAV or a JSON session.
 * Separate from the tape deck and the sound A/B bar.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { clamp, el, button, drawers } = KG.UIControls;
  const LOG = 'kg_ab_log_v1';
  const MAX_SECONDS = 60;

  class ABDeckUI {
    constructor({ synth, mount, toast }) {
      this.synth = synth;
      this.root = mount;
      this.toast = toast;
      this.slots = { A: { samples: null, gainDb: 0 }, B: { samples: null, gainDb: 0 } };
      this.rec = null; // { slot, node, chunks, length }
      this.player = null;
      this.els = {};
      try {
        this.log = JSON.parse(localStorage.getItem(LOG)) || [];
      } catch (_) {
        this.log = [];
      }
    }

    mount() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = el('section', 'hw-panel abdeck-panel kg-drawer');
      panel.setAttribute('aria-label', 'A/B Deck');
      const head = el('div', 'hw-head');
      const title = el('span', 'hw-title');
      title.append(el('h2', '', 'A/B Deck'), el('span', 'mono-badge', 'COMPARE TAKES'));
      head.append(title, button('hw-close', '▼ Close', () => drawers.open(null)));
      panel.append(head);
      ['A', 'B'].forEach((name) => panel.append(this.row(name)));

      const foot = el('div', 'abdeck-actions');
      foot.append(
        button('hw-btn', 'Match B level to A', () => this.match()),
        button('hw-btn', 'Export session JSON', () => this.exportSession())
      );
      this.els.delta = el('p', 'abdeck-read', 'Record A and B to compare them.');
      panel.append(foot, this.els.delta);
      this.root.append(panel);
      drawers.register('abdeck', '🅰 A/B');
    }

    row(name) {
      const row = el('div', 'abdeck-row');
      const rec = button('hw-btn', `● Rec ${name}`, () => this.toggleRecord(name));
      const play = button('hw-btn', `▶ ${name}`, () => this.play(name));
      const wav = button('hw-btn', 'WAV', () => this.exportWav(name));
      const trim = el('input');
      trim.type = 'range';
      trim.min = -18;
      trim.max = 18;
      trim.step = 0.5;
      trim.value = 0;
      trim.setAttribute('aria-label', `Take ${name} gain trim in dB`);
      const gain = el('span', 'abdeck-gain', '0 dB');
      trim.addEventListener('input', () => {
        this.slots[name].gainDb = Number(trim.value);
        this.stopPlay();
        this.paint();
      });
      const read = el('span', 'abdeck-read', 'empty');
      row.append(rec, play, wav, trim, gain, read);
      this.els[name] = { rec, trim, gain, read };
      return row;
    }

    toggleRecord(name) {
      const was = this.rec && this.rec.slot;
      if (this.rec) this.stopRecord();
      if (was === name) return;
      this.synth.init();
      this.stopPlay();
      const ctx = this.synth.ctx;
      const node = ctx.createScriptProcessor(4096, 1, 1);
      const rec = { slot: name, node, chunks: [], length: 0 };
      node.onaudioprocess = (e) => {
        if (this.rec !== rec) return;
        const data = new Float32Array(e.inputBuffer.getChannelData(0));
        rec.chunks.push(data);
        rec.length += data.length;
        if (rec.length >= MAX_SECONDS * ctx.sampleRate) this.stopRecord();
      };
      this.synth.masterGain.connect(node);
      node.connect(ctx.destination);
      this.rec = rec;
      this.els[name].rec.textContent = `■ Stop ${name}`;
      this.els[name].rec.classList.add('on');
    }

    stopRecord() {
      const rec = this.rec;
      if (!rec) return;
      this.rec = null;
      this.synth.masterGain.disconnect(rec.node);
      rec.node.disconnect();
      const btn = this.els[rec.slot].rec;
      btn.textContent = `● Rec ${rec.slot}`;
      btn.classList.remove('on');
      if (!rec.length) return;
      const samples = new Float32Array(rec.length);
      rec.chunks.reduce((at, c) => (samples.set(c, at), at + c.length), 0);
      this.slots[rec.slot].samples = samples;
      this.paint();
      const r = this.reading(rec.slot);
      this.log = this.log.concat({ at: new Date().toISOString(), slot: rec.slot, seconds: r.seconds, rmsDb: r.rmsDb }).slice(-50);
      try {
        localStorage.setItem(LOG, JSON.stringify(this.log));
      } catch (_) {}
    }

    reading(name) {
      const s = this.slots[name];
      return s.samples ? KG.ABAnalysis.analyze(s.samples, this.synth.ctx.sampleRate, s.gainDb) : null;
    }

    paint() {
      const r = {};
      ['A', 'B'].forEach((name) => {
        const e = this.els[name];
        const s = this.slots[name];
        e.trim.value = s.gainDb;
        e.gain.textContent = `${s.gainDb > 0 ? '+' : ''}${s.gainDb} dB`;
        r[name] = this.reading(name);
        e.read.textContent = r[name]
          ? `${r[name].seconds.toFixed(1)}s · peak ${r[name].peakDb.toFixed(1)} · RMS ${r[name].rmsDb.toFixed(1)} dB · ${Math.round(r[name].brightHz)}Hz`
          : 'empty';
      });
      if (!r.A || !r.B) return;
      const d = KG.ABAnalysis.delta(r.A, r.B);
      const sign = (v, n = 1) => `${v > 0 ? '+' : ''}${v.toFixed(n)}`;
      this.els.delta.textContent =
        `B vs A: peak ${sign(d.peakDb)} dB · RMS ${sign(d.rmsDb)} dB · ` +
        `crest ${sign(d.crestDb)} dB · brightness ${sign(d.brightHz, 0)} Hz`;
    }

    match() {
      const a = this.reading('A');
      const b = this.reading('B');
      if (!a || !b) return this.toast('Record both A and B first');
      const slot = this.slots.B;
      slot.gainDb = clamp(Math.round((slot.gainDb + a.rmsDb - b.rmsDb) * 2) / 2, -18, 18);
      this.stopPlay();
      this.paint();
    }

    stopPlay() {
      if (!this.player) return;
      try {
        this.player.stop();
      } catch (_) {}
      this.player = null;
    }

    /* Straight to the speakers, so playback is never re-recorded. */
    play(name) {
      const s = this.slots[name];
      if (!s.samples) return this.toast(`Take ${name} is empty`);
      this.stopPlay();
      const ctx = this.synth.ctx;
      const buf = ctx.createBuffer(1, s.samples.length, ctx.sampleRate);
      buf.getChannelData(0).set(s.samples);
      const src = ctx.createBufferSource();
      const g = ctx.createGain();
      g.gain.value = Math.pow(10, s.gainDb / 20);
      src.buffer = buf;
      src.connect(g);
      g.connect(ctx.destination);
      src.start();
      this.player = src;
    }

    save(blob, filename) {
      const bridge = global.KnobGoblinAndroid;
      if (bridge && /\.wav$/.test(filename) && typeof bridge.saveWav === 'function') {
        const reader = new FileReader();
        reader.onloadend = () => {
          const ok = bridge.saveWav(filename, String(reader.result).split(',')[1] || '');
          this.toast(ok ? `Saved ${filename} to Downloads` : 'Could not save the file');
        };
        reader.readAsDataURL(blob);
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      this.toast(`Saving ${filename}`);
    }

    /* The WAV includes the gain trim. */
    exportWav(name) {
      const s = this.slots[name];
      if (!s.samples) return this.toast(`Take ${name} is empty`);
      const g = Math.pow(10, s.gainDb / 20);
      const out = s.samples.map((v) => v * g);
      this.save(this.synth._encodeWAV([out], out.length, this.synth.ctx.sampleRate), `knobgoblin-take-${name}.wav`);
    }

    exportSession() {
      const a = this.reading('A');
      const b = this.reading('B');
      const session = {
        app: 'KnobGoblin',
        savedAt: new Date().toISOString(),
        takes: { A: a && Object.assign({ gainDb: this.slots.A.gainDb }, a), B: b && Object.assign({ gainDb: this.slots.B.gainDb }, b) },
        delta: a && b ? KG.ABAnalysis.delta(a, b) : null,
        synthParams: this.synth.params,
        log: this.log,
      };
      this.save(new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' }), 'knobgoblin-ab-session.json');
    }
  }

  KG.ABDeckUI = ABDeckUI;
})(typeof window !== 'undefined' ? window : globalThis);
