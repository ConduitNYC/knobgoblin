/**
 * Goblin Shredder panel: hybrid physical-modeling guitar + synth module with
 * a playable 6-string touch/mouse strum & fret strip, chord voicings, tunings,
 * clock-synced auto-strum, and keyboard/MIDI routing. Audio lives in guitar-engine.js.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const { clamp, pct, el, button, makeKnob, makeFader, makeSwitch, drawers } = KG.UIControls;
  const C = global.KGDSP.common;

  const OWN_ID = 'rack_guitar';
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midiName = (n) => (n === null || n === undefined ? '×' : `${NOTE_NAMES[n % 12]}${Math.floor(n / 12) - 1}`);
  const fmtHz = (hz) => (hz < 1000 ? `${Math.round(hz)}Hz` : `${(hz / 1000).toFixed(1)}k`);
  const fmtSemi = (v) => `${v > 0 ? '+' : ''}${Math.round(v)} st`;

  const PRESETS = [
    {
      name: 'Clean Acoustic',
      params: {
        pickPos: 0.28, pickHard: 0.58, brightness: 0.78, decay: 0.82, palmMute: 0, body: 0.65,
        synthMix: 0, octMode: 1, filterCut: 0.88, filterRes: 0.1, envSweep: 0.1,
        fuzz: 0, whammy: 0, vibDepth: 0, vibRate: 4.5, volume: 0.75,
      },
    },
    {
      name: 'Fuzz Chugger',
      params: {
        pickPos: 0.14, pickHard: 0.92, brightness: 0.68, decay: 0.65, palmMute: 0.45, body: 0.2,
        synthMix: 0.25, octMode: 0, filterCut: 0.62, filterRes: 0.28, envSweep: 0.35,
        fuzz: 0.85, whammy: 0, vibDepth: 0, vibRate: 5.5, volume: 0.7,
      },
    },
    {
      name: 'GR-300 Brass',
      params: {
        pickPos: 0.2, pickHard: 0.8, brightness: 0.72, decay: 0.85, palmMute: 0, body: 0.15,
        synthMix: 0.82, octMode: 1, filterCut: 0.42, filterRes: 0.48, envSweep: 0.68,
        fuzz: 0.35, whammy: 0, vibDepth: 0.18, vibRate: 5.2, volume: 0.72,
      },
    },
    {
      name: 'Octave Shimmer',
      params: {
        pickPos: 0.34, pickHard: 0.65, brightness: 0.86, decay: 0.92, palmMute: 0, body: 0.4,
        synthMix: 0.6, octMode: 2, filterCut: 0.78, filterRes: 0.22, envSweep: 0.3,
        fuzz: 0.12, whammy: 0, vibDepth: 0.24, vibRate: 4.2, volume: 0.72,
      },
    },
    {
      name: 'Surf Tremolo',
      params: {
        pickPos: 0.16, pickHard: 0.85, brightness: 0.85, decay: 0.76, palmMute: 0.1, body: 0.3,
        synthMix: 0.15, octMode: 1, filterCut: 0.82, filterRes: 0.18, envSweep: 0.2,
        fuzz: 0.28, whammy: 0, vibDepth: 0.42, vibRate: 6.8, volume: 0.74,
      },
    },
  ];

  class GuitarUI {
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
      this.keyTarget = 'off'; // 'off' | 'shred' | 'layer'
      this.controls = {};
      this.down = new Set();
      this.stringRows = [];
      this.chordBtns = [];
      this.plucksSeen = 0;
      this.spec = KG.GuitarEngine.PARAMS.reduce((o, s) => ((o[s.id] = s), o), {});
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
      this.synth.connectInstrumentBus('guitar', this.engine.outputNode);
      this.engine.whenReady(() => this.paintLite());
    }

    unlocked() {
      return this.game.has(OWN_ID);
    }

    /* ============================================================
     * KEYS (called by app / mobile-app for keyboard, chord pads & MIDI)
     * ============================================================ */
    playsMain() {
      return this.keyTarget !== 'shred' || !this.unlocked();
    }

    keyDown(note, vel) {
      if (this.keyTarget === 'off' || !this.unlocked()) return;
      if (this.bank) this.bank.keyGate(true);
      this.synth.init();
      if (!this.engine.ctx) this.engine.init(this.synth.ctx);
      this.down.add(note);
      this.engine.keyDown(note, vel);
      this._checkQuests();
    }

    keyUp(note) {
      if (!this.down.delete(note)) return;
      if (this.bank) this.bank.keyGate(false);
      this.engine.keyUp(note);
    }

    /* ============================================================
     * STATE
     * ============================================================ */
    restore() {
      const s = this.game.state.guitar;
      if (!s) return;
      this.engine.importState(s);
      if (['off', 'shred', 'layer'].includes(s.keyTarget)) this.keyTarget = s.keyTarget;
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
      this.game.state.guitar = this.snapshot();
      this.game.save();
    }

    refresh() {
      if (!this.panel) return;
      const open = this.unlocked();
      this.panel.classList.toggle('is-locked', !open);
      this.overlay.classList.toggle('hidden', open);
      if (!open) {
        this.engine.setStrumMode(0);
        this.engine.muteAll();
        this.down.clear();
      }
      this.paintStrings();
      this.paintTransport();
    }

    /* ============================================================
     * BUILD
     * ============================================================ */
    build() {
      this.root.innerHTML = '';
      this.root.classList.add('goblin-mount');
      const panel = (this.panel = el('section', 'hw-panel guitar-panel'));
      panel.setAttribute('aria-label', 'Goblin Shredder guitar synth');

      const head = el('div', 'hw-head');
      head.setAttribute('data-tip', 'guitar');
      const title = el('span', 'hw-title');
      if (document.getElementById('tip-sheet')) title.append(button('info-btn', '?'));
      title.append(el('h2', '', 'Goblin Shredder'), el('span', 'mono-badge', 'GUITAR SYNTH'));
      this.liteBadge = el('span', 'lite-badge hidden', 'LITE');
      head.append(title, this.liteBadge, button('hw-close', '▼ Close', () => drawers.open(null)));

      const rows = el('div', 'mono-sections guitar-sections');
      rows.append(
        this.section('String', 'guitarStringCtrl', [
          this.fader('pickPos', 'Pick', pct),
          this.fader('pickHard', 'Hard', pct),
          this.fader('brightness', 'Bright', pct),
          this.fader('decay', 'Decay', pct),
          this.fader('palmMute', 'Mute', pct),
          this.fader('body', 'Body', pct),
        ]),
        this.section('Synth Layer', 'guitarSynth', [
          this.fader('synthMix', 'Mix', pct),
          this.switch('octMode', 'Oct', ['-1', 'UNI', '+1']),
          this.fader('filterCut', 'Cut', (v) => fmtHz(C.normToHz(v))),
          this.fader('filterRes', 'Res', pct),
          this.fader('envSweep', 'Sweep', pct),
        ]),
        this.section('Amp + Whammy', 'guitarAmp', [
          this.knob('fuzz', 'Fuzz', pct),
          this.knob('whammy', 'Whammy', fmtSemi),
          this.knob('vibDepth', 'Vib', pct),
          this.knob('vibRate', 'Rate', (v) => `${v.toFixed(1)}Hz`),
          this.knob('volume', 'Vol', pct),
        ])
      );

      panel.append(head, this.buildStrumDeck(), this.buildRoutingBar(), rows, this.buildFooter());

      this.overlay = el('div', 'mono-lock');
      const box = el('div', 'mono-lock-box');
      box.append(
        el('div', 'lock-icon', '🔒'),
        el('p', '', 'Goblin Shredder Guitar Synth'),
        button('btn btn-unlock', 'Unlock in Shop (170 🪙)', () => this.openShop('modules'))
      );
      this.overlay.append(box);
      panel.append(this.overlay);

      this.root.append(panel);
      this.dockBtn = drawers.register('guitar', '🎸 SHRED');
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

    fader(id, label, fmt) {
      const spec = this.spec[id];
      const exp = spec.curve === 'exp';
      const v = this.engine.params[id];
      const ctl = makeFader({
        label,
        short: label,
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
      const exp = spec.curve === 'exp';
      const v = this.engine.params[id];
      const ctl = makeKnob({
        label,
        min: exp ? 0 : spec.min,
        max: exp ? 1 : spec.max,
        step: exp ? 0.002 : id === 'whammy' ? 0.5 : (spec.max - spec.min) / 100,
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

    switch(id, label, options) {
      const ctl = makeSwitch({
        label,
        options,
        value: this.engine.params[id],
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
      if (id === 'fuzz' && this.engine.params.fuzz >= 0.75 && this.plucksSeen > 0) {
        this.onQuest(this.game.advanceQuest('q_guitar_fuzz', 1));
      }
    }

    /* ============================================================
     * INTERACTIVE 6-STRING STRUM & FRET STRIP
     * ============================================================ */
    buildStrumDeck() {
      const deck = el('div', 'guitar-deck');
      deck.setAttribute('data-tip', 'guitarStrings');

      // Top bar: Chord voicings + Tuning + Strum/Mute buttons
      const top = el('div', 'guitar-deck-top');
      const chordRow = el('div', 'guitar-chords');
      this.chordBtns = KG.GuitarEngine.CHORDS.map((ch, idx) => {
        const b = button('hw-btn guitar-chord-btn', ch.name, () => {
          this.engine.setChord(idx);
          this.paintStrings();
          this.schedulePersist();
          if (this.unlocked()) this.triggerStrum('down');
        });
        chordRow.append(b);
        return b;
      });

      this.tuningSwitch = makeSwitch({
        label: '',
        options: KG.GuitarEngine.TUNINGS.map((t, i) => ({ label: t.label, value: i })),
        value: this.engine.tuning,
        onInput: (v) => {
          this.engine.setTuning(v);
          this.paintStrings();
          this.schedulePersist();
        },
        className: 'guitar-tuning',
      });

      const actions = el('div', 'guitar-actions');
      actions.append(
        button('hw-btn hw-go', 'STRUM ↓', () => this.triggerStrum('down')),
        button('hw-btn', 'STRUM ↑', () => this.triggerStrum('up')),
        button('hw-btn hw-danger', 'MUTE', () => this.engine.muteAll())
      );

      top.append(chordRow, this.tuningSwitch.el, actions);

      // 6-String fretboard / strum canvas
      const board = (this.boardEl = el('div', 'guitar-board'));
      board.setAttribute('aria-label', '6-string guitar strum and fret strip');
      this.stringRows = [];

      // Render high E (string 5) at top or low E (string 0) at top?
      // Tab/guitar-view convention: high E at top or low E at top; we put Low E at top so
      // downward swipe (top -> bottom) is a natural downstroke (low -> high)!
      for (let s = 0; s < 6; s++) {
        const row = el('div', 'guitar-string-row');
        row.dataset.string = String(s);
        const noteTag = el('span', 'guitar-string-note', '');
        const wireWrap = el('div', 'guitar-wire-wrap');
        const wire = el('div', 'guitar-wire');
        wire.style.setProperty('--gauge', `${2.8 - s * 0.34}px`);
        const fretRead = el('span', 'guitar-fret-read', '');
        wireWrap.append(wire, fretRead);
        row.append(noteTag, wireWrap);
        board.append(row);
        this.stringRows.push({ row, noteTag, wireWrap, wire, fretRead, s });
      }

      this._bindBoardPointer(board);
      deck.append(top, board);
      return deck;
    }

    _bindBoardPointer(board) {
      const activePointers = new Map(); // pointerId -> { lastString, lastFret }

      const hitString = (clientX, clientY) => {
        const rect = board.getBoundingClientRect();
        const relY = (clientY - rect.top) / Math.max(1, rect.height);
        const s = clamp(Math.floor(relY * 6), 0, 5);
        // Rightmost 28% = pure strum zone (uses active chord fret); left 72% = fret 0..12
        const relX = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
        const isStrumZone = relX >= 0.72;
        const fret = isStrumZone ? null : clamp(Math.floor((relX / 0.72) * 13), 0, 12);
        return { s, fret, isStrumZone };
      };

      const pluckAt = (s, fret, vel) => {
        if (!this.unlocked()) return;
        this.synth.init();
        if (!this.engine.ctx) this.engine.init(this.synth.ctx);
        if (fret === null) {
          this.engine.pluckString(s, null, vel);
        } else {
          this.engine.pluckString(s, fret, vel);
        }
        this._checkQuests();
      };

      board.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (!this.unlocked()) {
          this.openShop('modules');
          return;
        }
        board.setPointerCapture(e.pointerId);
        const hit = hitString(e.clientX, e.clientY);
        activePointers.set(e.pointerId, { lastString: hit.s, lastFret: hit.fret });
        pluckAt(hit.s, hit.fret, 0.92);
      });

      board.addEventListener('pointermove', (e) => {
        const st = activePointers.get(e.pointerId);
        if (!st) return;
        const hit = hitString(e.clientX, e.clientY);
        if (hit.s !== st.lastString) {
          // Crossed into a new string — pluck all strings crossed in order for fast strums!
          const step = hit.s > st.lastString ? 1 : -1;
          for (let cur = st.lastString + step; cur !== hit.s + step; cur += step) {
            pluckAt(cur, hit.isStrumZone ? null : hit.fret, 0.88);
          }
          st.lastString = hit.s;
          st.lastFret = hit.fret;
        } else if (!hit.isStrumZone && hit.fret !== st.lastFret) {
          // Sliding along a string frets a new note
          pluckAt(hit.s, hit.fret, 0.72);
          st.lastFret = hit.fret;
        }
      });

      const end = (e) => activePointers.delete(e.pointerId);
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => board.addEventListener(n, end));
    }

    triggerStrum(dir) {
      if (!this.unlocked()) return;
      this.synth.init();
      if (!this.engine.ctx) this.engine.init(this.synth.ctx);
      this.engine.strum(dir, 0.92);
      this._checkQuests();
    }

    _checkQuests() {
      this.plucksSeen++;
      if (this.plucksSeen >= 6) this.onQuest(this.game.advanceQuest('q_guitar_strum', 1));
      if (this.engine.params.fuzz >= 0.75) this.onQuest(this.game.advanceQuest('q_guitar_fuzz', 1));
    }

    buildRoutingBar() {
      const box = el('div', 'mono-seq guitar-routing');
      box.setAttribute('data-tip', 'guitarStrum');
      const e = this.engine;

      this.keySwitch = makeSwitch({
        label: 'Keys play',
        options: [
          { label: 'OFF', value: 'off' },
          { label: 'SHRED', value: 'shred' },
          { label: 'LAYER', value: 'layer' },
        ],
        value: this.keyTarget,
        onInput: (v) => this.setKeyTarget(v),
        className: 'mono-keys',
      });

      this.strumSwitch = makeSwitch({
        label: 'Auto-Strum',
        options: ['OFF', 'DOWN', 'UP-DN', 'CHUG'],
        value: e.strumMode,
        onInput: (v) => {
          this.synth.init();
          if (!e.ctx) e.init(this.synth.ctx);
          e.setStrumMode(v);
          this.paintTransport();
          this.schedulePersist();
        },
      });

      this.spreadKnob = makeKnob({
        label: 'Spread',
        min: 0.005,
        max: 0.065,
        step: 0.002,
        value: e.strumSpread,
        def: 0.022,
        fmt: (v) => `${Math.round(v * 1000)}ms`,
        onInput: (v) => {
          e.setStrumSpread(v);
          this.schedulePersist();
        },
      });

      const row = el('div', 'mono-seq-row');
      row.append(this.keySwitch.el, this.strumSwitch.el, this.spreadKnob.el);
      box.append(row);
      return box;
    }

    buildFooter() {
      const foot = el('div', 'mono-presets');
      foot.append(el('small', '', 'PATCHES'));
      PRESETS.forEach((p) => foot.append(button('hw-btn', p.name, () => this.loadPreset(p))));
      return foot;
    }

    setKeyTarget(v) {
      if (!['off', 'shred', 'layer'].includes(v)) return;
      this.keyTarget = v;
      if (this.keySwitch) this.keySwitch.set(v);
      this.schedulePersist();
    }

    loadPreset(preset) {
      if (!this.unlocked()) return;
      this.synth.init();
      Object.keys(preset.params).forEach((id) => {
        const val = preset.params[id];
        this.engine.setParam(id, val);
        const ctl = this.controls[id];
        if (ctl) ctl.set(ctl.exp ? C.toNorm(this.spec[id], val) : val);
      });
      this.schedulePersist();
      this.toast(`🎸 Loaded "${preset.name}"`);
      if (this.engine.ctx) this.triggerStrum('down');
    }

    /* ============================================================
     * PAINT & ANIMATION FRAME
     * ============================================================ */
    paintLite() {
      if (!this.liteBadge) return;
      this.liteBadge.classList.toggle('hidden', !this.engine.lite);
      if (this.engine.lite) this.liteBadge.title = `Web Audio fallback (${this.engine.liteReason})`;
    }

    paintStrings() {
      if (!this.stringRows.length) return;
      const notes = this.engine.stringNotes();
      const frets = KG.GuitarEngine.CHORDS[this.engine.chord].frets;
      this.chordBtns.forEach((b, i) => b.classList.toggle('on', i === this.engine.chord));
      if (this.tuningSwitch) this.tuningSwitch.set(this.engine.tuning);
      this.stringRows.forEach(({ row, noteTag, fretRead, s }) => {
        const n = notes[s];
        const f = frets[s];
        noteTag.textContent = midiName(n);
        fretRead.textContent = f === null ? 'MUTED' : f === 0 ? 'OPEN' : `Fret ${f}`;
        row.classList.toggle('muted', n === null);
      });
    }

    paintTransport() {
      if (this.strumSwitch) this.strumSwitch.set(this.engine.strumMode);
      if (this.dockBtn) this.dockBtn.classList.toggle('busy', this.engine.strumMode > 0);
    }

    frame() {
      if (!this.engine.ctx) return;
      const hits = this.engine.drainVisual(this.engine.ctx.currentTime);
      if (!hits.length) return;
      hits.forEach((h) => {
        const idx = h.stringIdx >= 0 && h.stringIdx < 6 ? h.stringIdx : Math.abs(h.note) % 6;
        const item = this.stringRows[idx];
        if (!item) return;
        item.wire.classList.remove('twang');
        void item.wire.offsetWidth;
        item.wire.classList.add('twang');
      });
    }
  }

  GuitarUI.PRESETS = PRESETS;
  KG.GuitarUI = GuitarUI;
})(window);
