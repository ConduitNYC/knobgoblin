/**
 * Goblin-101 panel: an SH-101-style mono synth front panel (faders and
 * switches), arpeggiator, 100-step sequencer and key routing. Shared by the
 * desktop and phone/tablet controllers. Audio lives in mono101-engine.js.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { clamp, pct, el, button, makeFader, makeKnob, makeSwitch, drawers } = KG.UIControls;
  const C = global.KGDSP.common;

  const OWN_ID = 'rack_101';

  const fmtTime = (s) => (s < 1 ? `${Math.round(s * 1000)}ms` : `${s.toFixed(2)}s`);
  const fmtHz = (hz) => (hz < 1000 ? `${Math.round(hz)}Hz` : `${(hz / 1000).toFixed(1)}k`);

  const PRESETS = [
    {
      name: 'Acid Squelch',
      params: { range: 1, saw: 1, pulse: 0, sub: 0.2, noise: 0, cutoff: 0.3, res: 0.82, envMod: 0.65, kybd: 0.5,
        attack: 0.002, decay: 0.25, sustain: 0, release: 0.08, porta: 2, glide: 0.08, vcaMode: 1, envTrig: 0 },
    },
    {
      name: 'Sub Bass',
      params: { range: 0, saw: 0, pulse: 0.6, pw: 0, pwSource: 1, sub: 1, subMode: 0, cutoff: 0.35, res: 0.1,
        envMod: 0.25, decay: 0.4, sustain: 0.6, release: 0.1, vcaMode: 0, porta: 0 },
    },
    {
      name: 'PWM Lead',
      params: { range: 2, saw: 0, pulse: 1, pw: 0.6, pwSource: 0, lfoRate: 3, lfoWave: 0, sub: 0.3, cutoff: 0.6,
        res: 0.3, envMod: 0.2, attack: 0.02, decay: 0.5, sustain: 0.8, release: 0.3, vibrato: 0.25, porta: 2, glide: 0.06 },
    },
    {
      name: 'Zap Perc',
      params: { range: 1, saw: 0.6, pulse: 0, sub: 0, noise: 0.3, cutoff: 0.2, res: 0.7, envMod: 1,
        attack: 0.0015, decay: 0.12, sustain: 0, release: 0.1, vcaMode: 0, porta: 0 },
    },
  ];

  class Rack101UI {
    /**
     * engine: KG.Mono101Engine (already given the shared clock)
     * bank: optional KG.FilterBankEngine, gated by the same keys in GATE mode
     */
    constructor({ synth, game, mount, engine, bank, toast, setGrimble, onQuest, openShop }) {
      this.synth = synth;
      this.game = game;
      this.root = mount;
      this.engine = engine;
      this.bank = bank || null;
      this.toast = toast;
      this.setGrimble = setGrimble;
      this.onQuest = onQuest;
      this.openShop = openShop;
      this.keyTarget = 'kg'; // 'kg' | 'mono' | 'both'
      this.controls = {};
      this.down = new Set();
      this.stepsSeen = 0;
      this.spec = KG.Mono101Engine.PARAMS.reduce((o, s) => ((o[s.id] = s), o), {});
    }

    mount() {
      this.restore();
      this.build();
      this.refresh();
      this.synth.whenReady(() => this.wireAudio());
      global.addEventListener('pagehide', () => {
        if (this._saveTimer) this.persist();
      });
      const frame = () => {
        global.requestAnimationFrame(frame);
        this.frame();
      };
      frame();
    }

    wireAudio() {
      this.engine.init(this.synth.ctx);
      this.synth.connectInstrumentBus('mono', this.engine.outputNode);
      this.engine.whenReady(() => this.paintLite());
    }

    unlocked() {
      return this.game.has(OWN_ID);
    }

    /* ============================================================
     * KEYS (called by the app for keyboard, chord pads and MIDI)
     * ============================================================ */
    playsMain() {
      return this.keyTarget !== 'mono' || !this.unlocked();
    }

    keyDown(note) {
      if (this.bank) this.bank.keyGate(true);
      if (this.keyTarget === 'kg' || !this.unlocked()) return;
      this.synth.init();
      if (!this.engine.ctx) this.engine.init(this.synth.ctx);
      this.down.add(note);
      const what = this.engine.keyDown(note);
      if (what === 'recorded') this.paintSeq();
      if (what === 'transposed') this.lcd.textContent = `TRANSPOSE ${this.engine.seq.transpose >= 0 ? '+' : ''}${this.engine.seq.transpose}`;
    }

    keyUp(note) {
      if (this.bank) this.bank.keyGate(false);
      if (!this.down.delete(note)) return;
      this.engine.keyUp(note);
    }

    /* ============================================================
     * STATE
     * ============================================================ */
    restore() {
      const s = this.game.state.mono101;
      if (!s) return;
      this.engine.importState(s);
      if (['kg', 'mono', 'both'].includes(s.keyTarget)) this.keyTarget = s.keyTarget;
    }

    snapshot() {
      return Object.assign(this.engine.exportState(), { keyTarget: this.keyTarget });
    }

    schedulePersist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.persist(), 300);
    }

    persist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.game.state.mono101 = this.snapshot();
      this.game.save();
    }

    /** Purchases, Free-Jam toggles. */
    refresh() {
      if (!this.panel) return;
      const open = this.unlocked();
      this.panel.classList.toggle('is-locked', !open);
      this.overlay.classList.toggle('hidden', open);
      if (!open) {
        this.engine.stopSeq();
        this.engine.setArp(0);
        this.engine.allNotesOff();
        this.down.clear();
      }
      this.paintTransport();
    }

    /* ============================================================
     * BUILD
     * ============================================================ */
    build() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = (this.panel = el('section', 'hw-panel mono-panel'));
      panel.setAttribute('aria-label', 'Goblin-101 mono synth');

      const head = el('div', 'hw-head');
      head.setAttribute('data-tip', 'mono101');
      const title = el('span', 'hw-title');
      if (document.getElementById('tip-sheet')) title.append(button('info-btn', '?'));
      title.append(el('h2', '', 'Goblin-101'), el('span', 'mono-badge', 'MONO'));
      this.liteBadge = el('span', 'lite-badge hidden', 'LITE');
      head.append(title, this.liteBadge, button('hw-close', '▼ Close', () => drawers.open(null)));

      const rows = el('div', 'mono-sections');
      rows.append(
        this.section('VCO', 'mono101Vco', [
          this.switch('range', 'Range', ["16'", "8'", "4'", "2'"]),
          this.fader('vibrato', 'Mod', pct),
          this.fader('pw', 'PW', pct),
          this.switch('pwSource', 'PW Src', ['LFO', 'MAN', 'ENV']),
        ]),
        this.section('Source Mixer', 'mono101Mixer', [
          this.fader('saw', 'Saw', pct),
          this.fader('pulse', 'Pulse', pct),
          this.fader('sub', 'Sub', pct),
          this.fader('noise', 'Noise', pct),
          this.switch('subMode', 'Sub', ['1 OCT', '2 OCT', '2 OCT ¼']),
        ]),
        this.section('VCF', 'mono101Vcf', [
          this.fader('cutoff', 'Freq', (v) => fmtHz(C.normToHz(v))),
          this.fader('res', 'Res', pct),
          this.fader('envMod', 'Env', pct),
          this.fader('lfoMod', 'Mod', pct),
          this.fader('kybd', 'Kybd', pct),
        ]),
        this.section('VCA', 'mono101Vca', [
          this.switch('vcaMode', 'Mode', ['ENV', 'GATE']),
          this.fader('volume', 'Vol', pct),
        ]),
        this.section('Env', 'mono101Env', [
          this.fader('attack', 'A', fmtTime),
          this.fader('decay', 'D', fmtTime),
          this.fader('sustain', 'S', pct),
          this.fader('release', 'R', fmtTime),
          this.switch('envTrig', 'Trig', ['GATE+TRIG', 'GATE', 'LFO']),
        ]),
        this.section('Modulator', 'mono101Mod', [
          this.fader('lfoRate', 'Rate', (v) => `${v.toFixed(v < 10 ? 1 : 0)}Hz`),
          this.switch('lfoWave', 'Wave', ['TRI', 'SQR', 'RND', 'NOISE']),
        ]),
        this.section('Glide + Bend', 'mono101Glide', [
          this.switch('porta', 'Porta', ['OFF', 'ON', 'AUTO']),
          this.fader('glide', 'Time', fmtTime),
          this.knob('bend', 'Bend', (v) => `${v > 0 ? '+' : ''}${Math.round(v)} st`),
        ])
      );

      panel.append(head, this.buildSeq(), rows, this.buildFooter());

      this.overlay = el('div', 'mono-lock');
      const box = el('div', 'mono-lock-box');
      box.append(
        el('div', 'lock-icon', '🔒'),
        el('p', '', 'Goblin-101 Mono Synth'),
        button('btn btn-unlock', 'Unlock in Shop (150 🪙)', () => this.openShop('modules'))
      );
      this.overlay.append(box);
      panel.append(this.overlay);

      this.root.append(panel);
      this.dockBtn = drawers.register('mono', '🎛️ 101');
    }

    section(title, tip, controls) {
      const s = el('div', 'mono-section');
      const h = el('div', 'mono-section-head', title);
      h.setAttribute('data-tip', tip);
      if (document.getElementById('tip-sheet')) h.prepend(button('info-btn', '?'));
      const body = el('div', 'mono-section-body');
      controls.forEach((c) => body.append(c.el));
      s.append(h, body);
      return s;
    }

    fader(id, label, fmt, short) {
      const spec = this.spec[id];
      const exp = spec.curve === 'exp';
      const v = this.engine.params[id];
      const ctl = makeFader({
        label: `${label}`,
        short: short || label,
        min: exp ? 0 : spec.min,
        max: exp ? 1 : spec.max,
        step: exp ? 0.001 : spec.step || (spec.max - spec.min) / 200,
        value: exp ? C.toNorm(spec, v) : v,
        def: exp ? C.toNorm(spec, spec.def) : spec.def,
        fmt: exp ? (t) => fmt(C.fromNorm(spec, t)) : fmt,
        onInput: (t) => this.setParam(id, exp ? C.fromNorm(spec, t) : t),
        onLocked: () => this.openShop('modules'),
      });
      ctl.exp = exp;
      this.controls[id] = ctl;
      return ctl;
    }

    knob(id, label, fmt) {
      const spec = this.spec[id];
      const ctl = makeKnob({
        label, min: spec.min, max: spec.max, step: 0.5, value: this.engine.params[id], def: spec.def, fmt,
        onInput: (v) => this.setParam(id, v),
      });
      this.controls[id] = ctl;
      return ctl;
    }

    switch(id, label, options) {
      const ctl = makeSwitch({
        label, options, value: this.engine.params[id],
        onInput: (v) => this.setParam(id, v),
      });
      this.controls[id] = ctl;
      return ctl;
    }

    setParam(id, v) {
      this.synth.init();
      if (this.onParam) this.onParam(id, v, this.engine.params[id]);
      this.engine.setParam(id, v);
      this.schedulePersist();
      if (id === 'res' && this.engine.params.res >= 0.9 && this.isSounding()) {
        this.onQuest(this.game.advanceQuest('q_101_squelch', 1));
      }
    }

    buildSeq() {
      const box = el('div', 'mono-seq');
      box.setAttribute('data-tip', 'mono101Seq');
      const e = this.engine;

      this.arpSwitch = makeSwitch({
        label: 'Arp', options: ['OFF', 'UP', 'U&D', 'DOWN'], value: e.arp.mode,
        onInput: (v) => {
          if (v && e.seq.playing) e.stopSeq();
          e.setArp(v);
          this.paintTransport();
          this.schedulePersist();
        },
      });
      this.octSwitch = makeSwitch({
        label: 'Oct', options: [{ label: '1', value: 1 }, { label: '2', value: 2 }, { label: '3', value: 3 }],
        value: e.arp.octaves,
        onInput: (v) => {
          e.setArpOctaves(v);
          this.schedulePersist();
        },
      });
      this.rateSwitch = makeSwitch({
        label: 'Rate', options: [{ label: '1/16', value: 1 }, { label: '1/8', value: 2 }], value: e.stepTicks,
        onInput: (v) => {
          e.setStepRate(v);
          this.schedulePersist();
        },
      });
      this.btnHold = button('hw-btn', 'HOLD', () => {
        e.setLatch(!e.arp.latch);
        this.paintTransport();
        this.schedulePersist();
      });

      this.btnPlay = button('hw-btn hw-go', '▶ SEQ', () => {
        this.synth.init();
        if (!e.ctx) e.init(this.synth.ctx);
        if (e.seq.playing) e.stopSeq();
        else if (!e.startSeq()) this.toast('Record some steps first: press ● REC and play notes');
        this.arpSwitch.set(e.arp.mode);
        this.paintTransport();
      });
      this.btnRec = button('hw-btn hw-rec', '● REC', () => {
        if (this.keyTarget === 'kg') this.setKeyTarget('mono');
        e.setRecording(!e.seq.recording);
        if (e.seq.recording) this.toast('Recording: play notes; REST and TIE add steps');
        else this.schedulePersist();
        this.paintTransport();
        this.paintSeq();
      });
      this.btnRest = button('hw-btn', 'REST', () => {
        if (e.addRest()) this.paintSeq();
      });
      this.btnTie = button('hw-btn', 'TIE', () => {
        if (e.addTie()) this.paintSeq();
      });
      const clear = button('hw-btn hw-danger', 'CLEAR', () => {
        e.clearSeq();
        this.paintSeq();
        this.paintTransport();
        this.schedulePersist();
      });
      this.lcd = el('div', 'hw-lcd mono-lcd');

      this.keySwitch = makeSwitch({
        label: 'Keys play',
        options: [{ label: 'KNOBGOBLIN', value: 'kg' }, { label: '101', value: 'mono' }, { label: 'BOTH', value: 'both' }],
        value: this.keyTarget,
        onInput: (v) => this.setKeyTarget(v),
        className: 'mono-keys',
      });

      const arpRow = el('div', 'mono-seq-row');
      arpRow.append(this.arpSwitch.el, this.octSwitch.el, this.rateSwitch.el, this.btnHold);
      const seqRow = el('div', 'mono-seq-row');
      seqRow.append(this.btnPlay, this.btnRec, this.btnRest, this.btnTie, clear, this.lcd);
      box.append(this.keySwitch.el, arpRow, seqRow);
      this.paintSeq();
      return box;
    }

    buildFooter() {
      const foot = el('div', 'mono-presets');
      foot.append(el('small', '', 'PATCHES'));
      PRESETS.forEach((p) => foot.append(button('hw-btn', p.name, () => this.loadPreset(p))));
      return foot;
    }

    setKeyTarget(v) {
      if (!['kg', 'mono', 'both'].includes(v)) return;
      this.keyTarget = v;
      this.keySwitch.set(v);
      if (v === 'kg') {
        this.engine.setArp(0);
        this.arpSwitch.set(0);
        this.engine.allNotesOff();
        this.down.clear();
      }
      this.paintTransport();
      this.schedulePersist();
    }

    loadPreset(p) {
      const defaults = KG.Mono101Engine.PARAMS.reduce((o, s) => ((o[s.id] = s.def), o), {});
      const next = Object.assign(defaults, p.params);
      Object.keys(next).forEach((id) => this.engine.setParam(id, next[id]));
      this.syncControls();
      this.schedulePersist();
      if (this.keyTarget === 'kg') this.setKeyTarget('mono');
      this.toast(`Goblin-101: ${p.name}`);
    }

    syncControls() {
      Object.keys(this.controls).forEach((id) => {
        const c = this.controls[id];
        const v = this.engine.params[id];
        c.set(c.exp ? C.toNorm(this.spec[id], v) : v);
      });
    }

    /* ============================================================
     * PAINT + FRAME
     * ============================================================ */
    paintLite() {
      this.liteBadge.classList.toggle('hidden', !this.engine.lite);
      if (this.engine.lite) this.liteBadge.title = `Simple mode: ${this.engine.liteReason}`;
    }

    paintSeq() {
      const s = this.engine.seq;
      if (s.recording) this.lcd.textContent = `REC ${s.steps.length}/${KG.Mono101Engine.MAX_STEPS}`;
      else if (s.playing) this.lcd.textContent = `STEP ${s.pos || 1}/${s.steps.length}`;
      else this.lcd.textContent = s.steps.length ? `${s.steps.length} STEPS` : 'EMPTY';
    }

    paintTransport() {
      if (!this.btnPlay) return;
      const e = this.engine;
      this.btnPlay.textContent = e.seq.playing ? '■ SEQ' : '▶ SEQ';
      this.btnPlay.classList.toggle('on', e.seq.playing);
      this.btnRec.classList.toggle('on', e.seq.recording);
      this.btnHold.classList.toggle('on', e.arp.latch);
      [this.btnRest, this.btnTie].forEach((b) => { b.disabled = !e.seq.recording; });
      if (this.dockBtn) this.dockBtn.classList.toggle('busy', e.seq.playing || (e.arp.mode > 0 && e._arpNotes().length > 0));
      this.paintSeq();
    }

    isSounding() {
      const e = this.engine;
      return this.down.size > 0 || e.seq.playing || (e.arp.mode > 0 && e._arpNotes().length > 0);
    }

    frame() {
      const ctx = this.synth.ctx;
      if (!ctx || !this.lcd) return;
      const ev = this.engine.drainVisual(ctx.currentTime);
      if (!ev) return;
      this.stepsSeen += 1;
      if (ev.kind === 'seq') this.lcd.textContent = `STEP ${ev.index + 1}/${this.engine.seq.steps.length}`;
      else this.lcd.textContent = `ARP ${ev.index + 1}`;
      this.lcd.classList.toggle('blink', this.stepsSeen % 2 === 0);
      if (this.stepsSeen >= 16) this.onQuest(this.game.advanceQuest('q_101_arp', 1));
      if (this.engine.params.res >= 0.9) this.onQuest(this.game.advanceQuest('q_101_squelch', 1));
    }
  }

  Rack101UI.PRESETS = PRESETS;
  KG.Rack101UI = Rack101UI;
})(window);
