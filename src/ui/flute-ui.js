/** Flute panel. Audio lives in flute-engine.js. Free module (no shop lock). */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { pct, el, button, makeFader, makeSwitch, drawers } = KG.UIControls;

  const FADERS = [
    ['breath', 'Breath', pct],
    ['tone', 'Tone', pct],
    ['vibDepth', 'Vib', pct],
    ['vibRate', 'Rate', (v) => `${v.toFixed(1)}Hz`],
    ['attack', 'Attack', (v) => `${Math.round(v * 1000)}ms`],
    ['release', 'Release', (v) => `${v.toFixed(2)}s`],
    ['volume', 'Vol', pct],
  ];

  class FluteUI {
    constructor({ synth, game, mount, engine }) {
      this.synth = synth;
      this.game = game;
      this.root = mount;
      this.engine = engine;
      this.keyTarget = 'off'; // 'off' | 'flute' | 'layer'
      this.controls = {};
      this.onParam = null; // (id, value, prev) for the recording tracks
      this.spec = KG.FluteEngine.PARAMS.reduce((o, s) => ((o[s.id] = s), o), {});
    }

    mount() {
      this.restore();
      this.build();
      this.synth.whenReady(() => this.wireAudio());
      global.addEventListener('pagehide', () => {
        if (this._saveTimer) this.persist();
      });
    }

    wireAudio() {
      this.engine.init(this.synth.ctx);
      this.synth.connectInstrumentBus('flute', this.engine.outputNode);
    }

    wake(fn) {
      this.synth.init();
      if (!this.engine.ctx) this.wireAudio();
      fn();
    }

    playsMain() {
      return this.keyTarget !== 'flute';
    }

    keyDown(note, vel) {
      if (this.keyTarget === 'off') return;
      this.wake(() => this.engine.keyDown(note, vel));
    }

    keyUp(note) {
      this.engine.keyUp(note);
    }

    restore() {
      const s = this.game.state.flute;
      if (!s) return;
      this.engine.importState(s);
      if (['off', 'flute', 'layer'].includes(s.keyTarget)) this.keyTarget = s.keyTarget;
    }

    schedulePersist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.persist(), 300);
    }

    persist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.game.state.flute = Object.assign(this.engine.exportState(), { keyTarget: this.keyTarget });
      this.game.save();
    }

    set(id, v) {
      const prev = this.engine.params[id];
      this.engine.setParam(id, v);
      if (this.onParam) this.onParam(id, v, prev);
      this.schedulePersist();
    }

    build() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = el('section', 'hw-panel flute-panel kg-drawer');
      panel.setAttribute('aria-label', 'Flute');

      const head = el('div', 'hw-head');
      const title = el('span', 'hw-title');
      title.append(el('h2', '', 'Goblin Flute'), el('span', 'mono-badge', 'BREATH'));
      head.append(title, button('hw-close', '▼ Close', () => drawers.open(null)));

      const keys = makeSwitch({
        label: 'Keys play',
        options: [{ value: 'off', label: 'Others' }, { value: 'flute', label: 'Flute' }, { value: 'layer', label: 'Both' }],
        value: this.keyTarget,
        onInput: (v) => {
          this.keyTarget = v;
          this.schedulePersist();
        },
      }).el;

      const section = el('div', 'mono-section');
      const body = el('div', 'mono-section-body');
      FADERS.forEach(([id, label, fmt]) => {
        const s = this.spec[id];
        const ctl = (this.controls[id] = makeFader({
          label, min: s.min, max: s.max, step: 0.01, value: this.engine.params[id], def: s.def, fmt,
          onInput: (v) => this.set(id, v),
        }));
        body.append(ctl.el);
      });
      section.append(el('div', 'mono-section-head', 'Voice'), body);

      panel.append(head, keys, section);
      this.root.append(panel);
      drawers.register('flute', '🪈 FLUTE');
    }
  }

  KG.FluteUI = FluteUI;
})(typeof window !== 'undefined' ? window : globalThis);
