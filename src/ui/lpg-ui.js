/**
 * LPG Groovebox panel. Audio lives in lpg-engine.js. Free module (no shop lock).
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { pct, el, button, makeFader, makeSwitch, drawers } = KG.UIControls;
  const num = (v) => v.toFixed(2);

  class LpgUI {
    constructor({ synth, game, mount, engine }) {
      this.synth = synth;
      this.game = game;
      this.root = mount;
      this.engine = engine;
      this.keyTarget = 'off'; // 'off' | 'lpg' | 'layer'
      this.down = new Set();
      this.stepEls = [];
      this.controls = {};
      this.onParam = null; // (id, value, prev) for the recording tracks
      this.spec = KG.LpgEngine.PARAMS.reduce((o, s) => ((o[s.id] = s), o), {});
    }

    mount() {
      this.restore();
      this.build();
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
      this.synth.connectInstrumentBus('lpg', this.engine.outputNode);
    }

    /* Wake audio from a user gesture, then act once the voice exists. */
    wake(fn) {
      this.synth.init();
      if (!this.engine.ctx) this.wireAudio();
      this.engine.whenReady(fn);
    }

    playsMain() {
      return this.keyTarget !== 'lpg';
    }

    keyDown(note, vel) {
      if (this.keyTarget === 'off') return;
      this.down.add(note);
      this.wake(() => this.engine.keyDown(note, vel));
    }

    keyUp(note) {
      this.down.delete(note); // the gate is struck, not held
    }

    restore() {
      const s = this.game.state.lpg;
      if (!s) return;
      this.engine.importState(s);
      if (['off', 'lpg', 'layer'].includes(s.keyTarget)) this.keyTarget = s.keyTarget;
    }

    schedulePersist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.persist(), 300);
    }

    persist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this.game.state.lpg = Object.assign(this.engine.exportState(), { keyTarget: this.keyTarget });
      this.game.save();
    }

    set(id, v) {
      const prev = this.engine.params[id];
      this.engine.setParam(id, v);
      if (this.onParam) this.onParam(id, v, prev);
      this.schedulePersist();
    }

    fader(id, short, fmt) {
      const s = this.spec[id];
      const ctl = (this.controls[id] = makeFader({
        label: short, min: s.min, max: s.max, step: s.max - s.min > 100 ? 1 : 0.01,
        value: this.engine.params[id], def: s.def, fmt, onInput: (v) => this.set(id, v),
      }));
      return ctl.el;
    }

    choice(id, label, names) {
      const ctl = (this.controls[id] = makeSwitch({
        label, options: names, value: this.engine.params[id], onInput: (v) => this.set(id, v),
      }));
      return ctl.el;
    }

    section(title, controls) {
      const s = el('div', 'mono-section');
      const row = el('div', 'mono-section-body');
      row.append(...controls);
      s.append(el('div', 'mono-section-head', title), row);
      return s;
    }

    build() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = el('section', 'hw-panel lpg-panel');
      panel.setAttribute('aria-label', 'LPG Groovebox');

      const head = el('div', 'hw-head');
      const title = el('span', 'hw-title');
      title.append(el('h2', '', 'LPG Groovebox'), el('span', 'mono-badge', 'WEST COAST'));
      head.append(title, button('hw-close', '▼ Close', () => drawers.open(null)));

      const bar = el('div', 'lpg-bar');
      this.runBtn = button('hw-btn', '▶ Run', () => this.toggleRun());
      bar.append(
        this.runBtn,
        button('hw-btn', 'Strike', () => this.wake(() => this.engine.strike(1))),
        button('hw-btn', 'Mutate', () => {
          this.engine.mutate();
          this.paintSteps();
          this.schedulePersist();
        }),
        makeSwitch({
          label: 'Keys play',
          options: [{ value: 'off', label: 'Others' }, { value: 'lpg', label: 'LPG' }, { value: 'layer', label: 'Both' }],
          value: this.keyTarget,
          onInput: (v) => {
            this.keyTarget = v;
            this.schedulePersist();
          },
        }).el
      );

      const steps = el('div', 'lpg-steps');
      this.stepEls = this.engine.steps.map((_, i) => {
        const box = el('div', 'lpg-step');
        const toggle = button('hw-btn', String(i + 1), () => {
          this.engine.steps[i].on = !this.engine.steps[i].on;
          this.paintSteps();
          this.schedulePersist();
        });
        const note = el('input');
        note.type = 'range';
        note.min = 0;
        note.max = KG.LpgEngine.SCALE.length - 1;
        note.step = 1;
        note.setAttribute('aria-label', `Step ${i + 1} note`);
        note.addEventListener('input', () => {
          this.engine.steps[i].note = Number(note.value);
          this.schedulePersist();
        });
        box.append(toggle, note);
        steps.append(box);
        return { box, toggle, note };
      });

      const prob = el('label', 'lpg-prob', 'Probability');
      const probIn = el('input');
      probIn.type = 'range';
      probIn.min = 0.1;
      probIn.max = 1;
      probIn.step = 0.05;
      probIn.value = this.engine.prob;
      probIn.addEventListener('input', () => {
        this.engine.setProb(probIn.value);
        this.schedulePersist();
      });
      prob.append(probIn);

      const rows = el('div', 'mono-sections lpg-sections');
      rows.append(
        this.section('Complex Osc', [
          this.fader('pitch', 'Pitch', (v) => `${Math.round(v)}Hz`),
          this.fader('modRatio', 'Ratio', num),
          this.fader('fmIndex', 'FM', num),
        ]),
        this.section('Wavefolder', [
          this.fader('fold', 'Fold', num),
          this.fader('symmetry', 'Sym', num),
          this.fader('volume', 'Vol', pct),
        ]),
        this.section('Vactrol Gate', [
          this.choice('lpgMode', 'Mode', ['LP', 'VCA', 'BOTH']),
          this.fader('decay', 'Decay', (v) => `${v.toFixed(2)}s`),
          this.fader('cutoff', 'Cutoff', pct),
          this.fader('res', 'Res', pct),
        ]),
        this.section('Cycling Slope', [
          this.fader('lfoRate', 'Rate', (v) => `${v.toFixed(2)}Hz`),
          this.fader('lfoDepth', 'Depth', pct),
          this.choice('lfoDest', 'To', ['FM', 'FOLD', 'DECAY']),
        ])
      );

      panel.append(head, bar, steps, prob, rows);
      this.root.append(panel);
      this.paintSteps();
      drawers.register('lpg', '🌀 LPG');
    }

    toggleRun() {
      this.wake(() => {
        this.engine.setRunning(!this.engine.running);
        this.runBtn.textContent = this.engine.running ? '■ Stop' : '▶ Run';
        this.runBtn.classList.toggle('on', this.engine.running);
        if (!this.engine.running) this.stepEls.forEach((s) => s.box.classList.remove('playing'));
      });
    }

    paintSteps() {
      this.stepEls.forEach((s, i) => {
        const step = this.engine.steps[i];
        s.toggle.classList.toggle('on', step.on);
        s.toggle.setAttribute('aria-pressed', String(step.on));
        s.note.value = step.note;
      });
    }

    frame() {
      if (!this.engine.ctx) return;
      this.engine.drainVisual(this.engine.ctx.currentTime).forEach((h) => {
        if (h.step < 0 || !this.engine.running) return;
        this.stepEls.forEach((s, i) => s.box.classList.toggle('playing', i === h.step));
      });
    }
  }

  KG.LpgUI = LpgUI;
})(typeof window !== 'undefined' ? window : globalThis);
