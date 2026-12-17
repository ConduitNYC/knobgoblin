/**
 * Gnasher Bank panel: a Filterbank-style dual filter insert. Pick which bus it
 * sits on (KnobGoblin synth, Goblin-101, 808 or the whole master), then drive,
 * filter and modulate it. Audio lives in filterbank-engine.js.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { pct, el, button, makeKnob, makeSwitch, drawers } = KG.UIControls;
  const C = global.KGDSP.common;

  const OWN_ID = 'fx_gnasher';
  const INSERTS = [
    { label: 'OFF', value: 'off' },
    { label: 'KNOBGOBLIN', value: 'synth' },
    { label: '101', value: 'mono' },
    { label: 'SHRED', value: 'guitar' },
    { label: 'LPG', value: 'lpg' },
    { label: 'FLUTE', value: 'flute' },
    { label: '808', value: '808' },
    { label: 'MASTER', value: 'master' },
  ];
  const MODES = ['LP', 'BP', 'HP', 'NOTCH'];

  const fmtTime = (s) => (s < 1 ? `${Math.round(s * 1000)}ms` : `${s.toFixed(2)}s`);
  const fmtHz = (hz) => (hz < 1000 ? `${Math.round(hz)}Hz` : `${(hz / 1000).toFixed(1)}k`);
  const fmtBi = (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}%`;

  const PRESETS = [
    {
      name: 'Drum Smasher', insert: '808',
      params: { drive: 0.7, mode1: 0, cut1: 0.5, res1: 0.55, mode2: 1, cut2: 0.55, res2: 0.3, routing: 0, interDrive: 0.6,
        envTrig: 0, envAmt: 0.5, threshold: 0.25, attack: 0.002, decay: 0.15, sustain: 0, mix: 1, output: 0.6 },
    },
    {
      name: 'Vowel Morph',
      params: { drive: 0.2, mode1: 1, cut1: 0.45, res1: 0.75, mode2: 1, cut2: 0.62, res2: 0.75, routing: 1,
        lfoAmt: 0.5, lfoRate: 0.5, lfoWave: 0, envAmt: 0, mix: 1, output: 0.8 },
    },
    {
      name: 'Self-Osc Drone',
      params: { drive: 0.3, mode1: 0, cut1: 0.35, res1: 1, mode2: 2, cut2: 0.2, res2: 0.2, routing: 0,
        lfoAmt: 0.2, lfoRate: 0.1, envAmt: 0, mix: 0.7, output: 0.6 },
    },
    {
      name: 'Phaser Bite',
      params: { drive: 0.35, mode1: 0, cut1: 0.5, res1: 0.6, mode2: 0, cut2: 0.52, res2: 0.6, routing: 2,
        lfoAmt: 0.4, lfoRate: 0.3, lfoWave: 0, envAmt: 0, mix: 1, output: 0.8 },
    },
  ];

  class FilterBankUI {
    /** engine: KG.FilterBankEngine. bay: the 808 rack's PatchBay (for loop checks). */
    constructor({ synth, game, mount, engine, bay, clock, toast, setGrimble, onQuest, openShop }) {
      this.synth = synth;
      this.game = game;
      this.root = mount;
      this.engine = engine;
      this.bay = bay || null;
      this.clock = clock || null;
      this.toast = toast;
      this.setGrimble = setGrimble;
      this.onQuest = onQuest;
      this.openShop = openShop;
      this.insert = 'off';
      this.controls = {};
      this.spec = KG.FilterBankEngine.PARAMS.reduce((o, s) => ((o[s.id] = s), o), {});
      this.followSince = 0;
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
      this.meter = this.synth.ctx.createAnalyser();
      this.meter.fftSize = 32;
      this.meterBuf = new Float32Array(32);
      this.engine.followOut.connect(this.meter);
      this.applyInsert();
      this.engine.whenReady(() => this.paintLite());
    }

    unlocked() {
      return this.game.has(OWN_ID);
    }

    applyInsert() {
      const id = this.unlocked() ? this.insert : 'off';
      this.synth.setInsert(id, { input: this.engine.input, output: this.engine.output });
    }

    setInsert(id) {
      if (id !== 'off' && this.bay && this.bay.canInsert && !this.bay.canInsert(id)) {
        this.setGrimble(KG.GRIMBLE_LINES.patchCycle);
        this.toast('Blocked: a Gnasher Follow cable would loop through that bus');
        this.controls.insert.set(this.insert);
        return;
      }
      this.synth.init();
      this.insert = id;
      this.controls.insert.set(id);
      this.applyInsert();
      this.paintInsert();
      this.schedulePersist();
    }

    /* ---------- state ---------- */
    restore() {
      const s = this.game.state.gnasher;
      if (!s) return;
      this.engine.importState(s);
      if (INSERTS.some((i) => i.value === s.insert)) this.insert = s.insert;
    }

    snapshot() {
      return Object.assign(this.engine.exportState(), { insert: this.insert });
    }

    schedulePersist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.persist(), 300);
    }

    persist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.game.state.gnasher = this.snapshot();
      this.game.save();
    }

    refresh() {
      if (!this.panel) return;
      const open = this.unlocked();
      this.panel.classList.toggle('is-locked', !open);
      this.overlay.classList.toggle('hidden', open);
      if (this.synth.ctx) this.applyInsert();
      this.paintInsert();
    }

    /* ---------- build ---------- */
    build() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = (this.panel = el('section', 'hw-panel bank-panel'));
      panel.setAttribute('aria-label', 'Gnasher Bank dual filter');

      const head = el('div', 'hw-head');
      head.setAttribute('data-tip', 'gnasher');
      const title = el('span', 'hw-title');
      if (document.getElementById('tip-sheet')) title.append(button('info-btn', '?'));
      title.append(el('h2', '', 'Gnasher Bank'), el('span', 'mono-badge', 'DUAL FILTER'));
      this.liteBadge = el('span', 'lite-badge hidden', 'LITE');
      head.append(title, this.liteBadge, button('hw-close', '▼ Close', () => drawers.open(null)));

      this.controls.insert = makeSwitch({
        label: 'Insert on', options: INSERTS, value: this.insert,
        onInput: (v) => this.setInsert(v), className: 'bank-insert',
      });
      const meterRow = el('div', 'env-row');
      const bar = el('span', 'env-bar');
      this.followFill = el('span', 'env-fill');
      bar.append(this.followFill);
      this.gateLed = el('span', 'duck-led');
      meterRow.append(el('small', '', 'FOLLOW'), bar, this.gateLed, el('small', '', 'TRIG'));

      const grid = el('div', 'bank-sections');
      grid.append(
        this.section('Input', 'gnasherInput', [this.knob('drive', 'Drive', pct)]),
        this.section('Filter 1', 'gnasherFilters', [
          this.knob('cut1', 'Cutoff', (v) => fmtHz(C.normToHz(v))),
          this.knob('res1', 'Res', pct),
          this.switch('mode1', '', MODES),
        ]),
        this.section('Filter 2', 'gnasherFilters', [
          this.knob('cut2', 'Cutoff', (v) => fmtHz(C.normToHz(v))),
          this.knob('res2', 'Res', pct),
          this.switch('mode2', '', MODES),
        ]),
        this.section('Routing', 'gnasherRouting', [
          this.switch('routing', '', ['SERIES', 'PARALLEL', 'DIFF']),
          this.knob('interDrive', 'Grit', pct),
          this.switch('target', 'Mod to', ['BOTH', 'F1', 'F2']),
        ]),
        this.section('Mod Amount', 'gnasherMod', [
          this.knob('followAmt', 'Follow', fmtBi),
          this.knob('envAmt', 'Env', fmtBi),
          this.knob('lfoAmt', 'LFO', fmtBi),
        ]),
        this.section('Envelope', 'gnasherEnv', [
          this.knob('attack', 'A', fmtTime),
          this.knob('decay', 'D', fmtTime),
          this.knob('sustain', 'S', pct),
          this.knob('release', 'R', fmtTime),
          this.switch('envTrig', 'Trigger', ['FOLLOW', 'GATE', 'LFO']),
          this.knob('threshold', 'Thresh', pct),
          this.gateSwitch(),
        ]),
        this.section('LFO', 'gnasherLfo', [
          this.knob('lfoRate', 'Rate', (v) => `${v.toFixed(v < 10 ? 2 : 1)}Hz`),
          this.switch('lfoWave', '', ['TRI', 'SQR', 'RND', 'NOISE', 'SAW']),
          this.syncSwitch(),
        ]),
        this.section('Output', 'gnasherOut', [this.knob('mix', 'Mix', pct), this.knob('output', 'Level', pct)])
      );

      const foot = el('div', 'mono-presets');
      foot.append(el('small', '', 'PATCHES'));
      PRESETS.forEach((p) => foot.append(button('hw-btn', p.name, () => this.loadPreset(p))));

      panel.append(head, this.controls.insert.el, meterRow, grid, foot);

      this.overlay = el('div', 'mono-lock');
      const box = el('div', 'mono-lock-box');
      box.append(
        el('div', 'lock-icon', '🔒'),
        el('p', '', 'Gnasher Bank Dual Filter'),
        button('btn btn-unlock', 'Unlock in Shop (160 🪙)', () => this.openShop('modules'))
      );
      this.overlay.append(box);
      panel.append(this.overlay);
      this.root.append(panel);
      this.dockBtn = drawers.register('bank', '🦷 GNASH');
    }

    section(title, tip, controls) {
      const s = el('div', 'mono-section bank-section');
      const h = el('div', 'mono-section-head', title);
      h.setAttribute('data-tip', tip);
      if (document.getElementById('tip-sheet')) h.prepend(button('info-btn', '?'));
      const body = el('div', 'mono-section-body');
      controls.forEach((c) => body.append(c.el));
      s.append(h, body);
      return s;
    }

    knob(id, label, fmt) {
      const spec = this.spec[id];
      const exp = spec.curve === 'exp';
      const v = this.engine.params[id];
      const ctl = makeKnob({
        label,
        min: exp ? 0 : spec.min,
        max: exp ? 1 : spec.max,
        step: exp ? 0.001 : (spec.max - spec.min) / 200,
        value: exp ? C.toNorm(spec, v) : v,
        def: exp ? C.toNorm(spec, spec.def) : spec.def,
        fmt: exp ? (t) => fmt(C.fromNorm(spec, t)) : fmt,
        onInput: (t) => this.setParam(id, exp ? C.fromNorm(spec, t) : t),
      });
      ctl.exp = exp;
      this.controls[id] = ctl;
      return ctl;
    }

    switch(id, label, options) {
      const ctl = makeSwitch({ label, options, value: this.engine.params[id], onInput: (v) => this.setParam(id, v) });
      this.controls[id] = ctl;
      return ctl;
    }

    syncSwitch() {
      return makeSwitch({
        label: 'Sync', options: KG.FilterBankEngine.SYNC_LABELS, value: this.engine.lfoSync,
        onInput: (v) => {
          this.engine.setLfoSync(v);
          if (this.controls.lfoRate) this.controls.lfoRate.set(C.toNorm(this.spec.lfoRate, this.engine.params.lfoRate));
          this.schedulePersist();
        },
      });
    }

    gateSwitch() {
      return makeSwitch({
        label: 'Gate every',
        options: [{ label: '1/16', value: 1 }, { label: '1/8', value: 2 }, { label: '1/4', value: 4 }],
        value: this.engine.gateTicks,
        onInput: (v) => {
          this.engine.setGateTicks(v);
          this.schedulePersist();
        },
      });
    }

    setParam(id, v) {
      this.synth.init();
      if (this.onParam) this.onParam(id, v, this.engine.params[id]);
      this.engine.setParam(id, v);
      this.schedulePersist();
    }

    loadPreset(p) {
      const defaults = KG.FilterBankEngine.PARAMS.reduce((o, s) => ((o[s.id] = s.def), o), {});
      const next = Object.assign(defaults, p.params);
      Object.keys(next).forEach((id) => this.engine.setParam(id, next[id]));
      Object.keys(this.controls).forEach((id) => {
        const c = this.controls[id];
        if (id === 'insert') return;
        const v = this.engine.params[id];
        c.set(c.exp ? C.toNorm(this.spec[id], v) : v);
      });
      if (p.insert && this.insert === 'off') this.setInsert(p.insert);
      else if (this.insert === 'off') this.setInsert('master');
      this.schedulePersist();
      this.toast(`Gnasher Bank: ${p.name}`);
    }

    paintLite() {
      this.liteBadge.classList.toggle('hidden', !this.engine.lite);
      if (this.engine.lite) this.liteBadge.title = `Simple mode: ${this.engine.liteReason}`;
    }

    paintInsert() {
      if (this.dockBtn) this.dockBtn.classList.toggle('busy', this.unlocked() && this.insert !== 'off');
    }

    frame() {
      if (!this.meter) return;
      this.meter.getFloatTimeDomainData(this.meterBuf);
      const f = Math.max(0, Math.min(1, this.meterBuf[this.meterBuf.length - 1] || 0));
      const width = `${Math.round(f * 100)}%`;
      if (this.followFill.style.width !== width) this.followFill.style.width = width;
      const p = this.engine.params;
      this.gateLed.classList.toggle('on', p.envTrig === 0 && f > p.threshold);

      // Quest: the follower pumping the filter on the 808 while it plays
      const pumping = this.insert === '808' && this.unlocked() && this.clock && this.clock.drumsEnabled &&
        p.envTrig === 0 && Math.abs(p.envAmt) > 0.2 && f > p.threshold;
      if (pumping) {
        const now = this.synth.ctx.currentTime;
        if (!this.followSince) this.followSince = now;
        if (now - this.followSince > 0.2) this.onQuest(this.game.advanceQuest('q_gnasher_follow', 1));
      } else if (this.clock && !this.clock.drumsEnabled) {
        this.followSince = 0;
      }
    }
  }

  FilterBankUI.PRESETS = PRESETS;
  KG.FilterBankUI = FilterBankUI;
})(window);
