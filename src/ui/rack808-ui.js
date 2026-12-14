/**
 * KnobGoblin 808 Rack + Patch Bay UI, shared by the desktop and
 * phone/tablet controllers. Also owns the transport (808 + melodic loop).
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  const PAD_NAMES = { BD: 'Kick', SD: 'Snare', CH: 'Closed Hat', OH: 'Open Hat', CP: 'Clap', CB: 'Cowbell' };
  const SOURCE_COLORS = { lfo: '#ff4d8d', env_follow: '#ffb000', step_cv: '#2ec4b6', noise: '#8d7bff' };
  const SYNTH_DESTS = ['synth_cutoff', 'synth_pitch', 'master_drive', 'delay_fb'];
  const LONG_PRESS_MS = 180;
  const DOUBLE_TAP_MS = 320;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const pct = (v) => `${Math.round(v * 100)}%`;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function button(className, text, onClick) {
    const b = el('button', className, text);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  /* Vertical-drag rotary knob with slider semantics */
  function makeKnob({ label, min, max, step, value, def, fmt, onInput, onLocked }) {
    const root = el('div', 'kg-knob');
    const dial = el('div', 'kg-dial');
    dial.tabIndex = 0;
    dial.setAttribute('role', 'slider');
    dial.setAttribute('aria-label', label);
    dial.setAttribute('aria-valuemin', min);
    dial.setAttribute('aria-valuemax', max);
    dial.append(el('span', 'kg-pointer'));
    const name = el('span', 'kg-knob-label', label);
    const read = el('span', 'kg-knob-val');
    root.append(dial, name, read);

    let current = value;
    let locked = false;
    let drag = null;
    let lastTap = 0;
    let defaultValue = def;

    const paint = () => {
      const t = (current - min) / (max - min);
      dial.style.setProperty('--angle', `${-135 + t * 270}deg`);
      dial.setAttribute('aria-valuenow', Math.round(current * 100) / 100);
      dial.setAttribute('aria-valuetext', locked ? 'locked' : fmt(current));
      read.textContent = locked ? '🔒' : fmt(current);
    };

    const apply = (v) => {
      const next = clamp(Math.round(v / step) * step, min, max);
      if (next === current) return;
      current = next;
      paint();
      onInput(current);
    };

    dial.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (locked) {
        if (onLocked) onLocked();
        return;
      }
      dial.focus({ preventScroll: true });
      const now = Date.now();
      if (now - lastTap < DOUBLE_TAP_MS) {
        lastTap = 0;
        apply(defaultValue);
        return;
      }
      lastTap = now;
      dial.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, y: e.clientY, from: current };
    });
    dial.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dy = drag.y - e.clientY;
      if (Math.abs(dy) > 4) lastTap = 0;
      apply(drag.from + (dy / 150) * (max - min));
    });
    const end = () => { drag = null; };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => dial.addEventListener(n, end));
    dial.addEventListener('keydown', (e) => {
      const nudge = Math.max(step, (max - min) / 50);
      const moves = {
        ArrowUp: current + nudge, ArrowRight: current + nudge,
        ArrowDown: current - nudge, ArrowLeft: current - nudge,
        Home: min, End: max,
      };
      if (!(e.key in moves)) return;
      e.preventDefault();
      if (locked) { if (onLocked) onLocked(); return; }
      apply(moves[e.key]);
    });

    paint();
    return {
      el: root,
      set(v) { current = clamp(v, min, max); paint(); },
      setDefault(v) { defaultValue = v; },
      setLocked(on) {
        locked = on;
        root.classList.toggle('locked', on);
        dial.setAttribute('aria-disabled', String(on));
        paint();
      },
    };
  }

  class Rack808UI {
    /**
     * melody: the app's 8-step loop array (read live).
     * onLoopChange(running) lets the app update its own loop button.
     */
    constructor({ synth, game, mount, melody, toast, setGrimble, onQuest, openShop, onLoopChange }) {
      this.synth = synth;
      this.game = game;
      this.root = mount;
      this.melody = melody;
      this.toast = toast;
      this.setGrimble = setGrimble;
      this.onQuest = onQuest;
      this.openShop = openShop;
      this.onLoopChange = onLoopChange || (() => {});

      this.clock = new KG.LookaheadClock({ getContext: () => synth.ctx });
      this.engine = new KG.Drum808Engine({ clock: this.clock });
      this.bay = new KG.PatchBay({
        synth,
        drum: this.engine,
        isUnlocked: () => game.has('bend_jumper'),
      });

      this.voice = 'BD';
      this.page = 0;
      this.follow = true;
      this.playStep = -1;
      this.selected = null; // selected cable id
      this.armed = null; // source jack waiting for a destination
      this.take = null;
      this.editedHats = false;
      this.loopVisual = [];
      this.loopRunning = false;
      this.knobs = {};
    }

    mount() {
      this.restore();
      this.build();
      this.bindEngine();
      this.refresh();
      this.synth.whenReady(() => this.wireAudio());

      // Any real gesture creates or resumes the audio context
      ['pointerdown', 'pointerup', 'touchend', 'keydown'].forEach((n) =>
        global.addEventListener(n, () => this.synth.init(), { capture: true, passive: true })
      );
      global.addEventListener('pagehide', () => {
        if (this._saveTimer) this.persist(); // only flush an unsaved change
      });
      global.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') this.openDrawer(null);
      });
      global.addEventListener('resize', () => this.drawCables());
      if (global.ResizeObserver) new ResizeObserver(() => this.drawCables()).observe(this.board);

      const frame = () => {
        global.requestAnimationFrame(frame);
        this.frame();
      };
      frame();
    }

    wireAudio() {
      this.engine.init(this.synth.ctx);
      this.synth.connectDrumBus(this.engine.outputNode);
      this.bay.attach();
    }

    ensureAudio() {
      this.synth.init();
    }

    /* ============================================================
     * STATE
     * ============================================================ */
    snapshot() {
      return {
        drum808: Object.assign(this.engine.exportState(), {
          bpm: this.clock.bpm,
          swing: this.clock.swing,
          tap: this.bay.tap,
        }),
        patchCables: this.bay.exportState(),
      };
    }

    restore() {
      const s = this.game.state;
      const d = s.drum808;
      if (d) {
        this.engine.importState(d);
        this.clock.setBpm(d.bpm);
        this.clock.setSwing(d.swing);
        this.bay.setFollowerTap(d.tap);
      }
      this.syncOwnership();
      this.bay.importState(s.patchCables);
    }

    loadSnapshot(data) {
      if (!data || !data.drum808) return;
      this.bay.disconnectAll();
      this.engine.importState(data.drum808);
      this.clock.setSwing(data.drum808.swing);
      this.bay.setFollowerTap(data.drum808.tap);
      this.bay.importState(data.patchCables);
      this.selected = null;
      this.setBpm(data.drum808.bpm);
      this.syncKnobs();
      this.paintAll();
      this.schedulePersist();
    }

    schedulePersist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.persist(), 300);
    }

    persist() {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      Object.assign(this.game.state, this.snapshot());
      this.game.save();
    }

    syncOwnership() {
      this.engine.setDiodeClipEnabled(this.game.has('bend_diode'));
      this.engine.setBentPitchEnabled(this.game.has('bend_pitch'));
      this.engine.ratchetEnabled = this.game.has('bend_ratchet');
    }

    /** Called whenever game state changes (purchases, Free-Jam). */
    refresh() {
      if (!this.board) return;
      this.syncOwnership();
      if (!this.engine.ratchetEnabled) this.engine.stopRatchet();
      if (this.bay.enforceLimits()) this.schedulePersist();
      this.knobs.diodeDrive.setLocked(!this.game.has('bend_diode'));
      this.knobs.bentPitch.setLocked(!this.game.has('bend_pitch'));
      if (this.game.has('bend_jumper')) this.jumperPrompt.classList.add('hidden');
      this.paintPatch();
    }

    /* ============================================================
     * TRANSPORT
     * ============================================================ */
    bindEngine() {
      this.clock.onSynthStep = (index, time, dur) => {
        const step = this.melody[index];
        if (step && step.on) this.synth.playScheduledNote(step.note, 0.8, time, dur * 0.75);
        this.loopVisual.push({ index, time });
      };
      this.engine.onChoke = (when, info) => {
        const byPlayer = info.chSource !== 'seq' || info.ohSource !== 'seq' || this.editedHats;
        if (byPlayer) this.onQuest(this.game.advanceQuest('q_808_choke', 1));
      };
      this.engine.onHit = (voice, when) => {
        if (this.take && when >= this.take.start) this.take.drums = true;
      };
      this.synth.onNote = () => {
        if (this.take && this.synthIsPatched()) this.take.synth = true;
      };
    }

    toggleDrums() {
      this.ensureAudio();
      const on = !this.clock.drumsEnabled;
      this.clock.setDrums(on);
      if (on && !this._greeted) {
        this._greeted = true;
        this.setGrimble(KG.GRIMBLE_LINES.drum808);
      }
      if (!on) this.clearPlayhead();
      this.paintTransport();
    }

    setSynthLoop(on) {
      if (on === this.loopRunning) return;
      if (on) {
        if (!this.game.has('mode_seq')) {
          this.toast('🔒 Unlock the Loop Sequencer to run the synth loop');
          this.openShop('tools');
          return;
        }
        this.ensureAudio();
      }
      this.loopRunning = on;
      this.clock.setSynthLoop(on);
      if (!on) {
        this.synth.stopScheduled();
        this.loopVisual = [];
        document.querySelectorAll('.seq-step').forEach((s) => s.classList.remove('playing'));
      }
      this.onLoopChange(on);
      this.paintTransport();
    }

    setBpm(value) {
      const bpm = Math.round(this.clock.setBpm(value));
      this.knobs.bpm.set(bpm);
      const slider = document.getElementById('seq-bpm');
      if (slider) slider.value = bpm;
      const label = document.getElementById('seq-bpm-val');
      if (label) label.textContent = bpm;
      this.lcdBpm.textContent = bpm;
      this.schedulePersist();
    }

    audioPlaying() {
      return this.clock.drumsEnabled || this.loopRunning || this.synth.isSounding();
    }

    synthIsPatched() {
      return this.bay.cables.some((c) => c.depth !== 0 && SYNTH_DESTS.includes(c.to));
    }

    takeStart() {
      this.ensureAudio();
      this.take = { start: this.synth.ctx.currentTime, drums: false, synth: false };
      if (this.synth.isSounding() && this.synthIsPatched()) this.take.synth = true;
    }

    takeEnd(seconds) {
      const take = this.take;
      this.take = null;
      if (take && take.drums && take.synth && seconds >= 3.5) {
        this.onQuest(this.game.advanceQuest('q_808_tape_loop', 1));
      }
    }

    /* ============================================================
     * BUILD
     * ============================================================ */
    build() {
      this.root.classList.add('rack808');
      this.root.innerHTML = '';

      const dock = el('div', 'kg-dock');
      this.dockRack = button('kg-dock-btn', '🥁 808 RACK', () =>
        this.openDrawer(document.body.classList.contains('kg-rack-open') ? null : 'rack'));
      this.dockPatch = button('kg-dock-btn kg-dock-patch', '🔌 PATCH', () =>
        this.openDrawer(document.body.classList.contains('kg-patch-open') ? null : 'patch'));
      dock.append(this.dockRack, this.dockPatch);

      const grid = el('div', 'rack-grid');
      grid.append(this.buildDrumPanel(), this.buildPatchPanel());
      this.root.append(grid, dock);
    }

    openDrawer(which) {
      document.body.classList.toggle('kg-rack-open', which === 'rack');
      document.body.classList.toggle('kg-patch-open', which === 'patch');
      this.dockRack.setAttribute('aria-expanded', String(which === 'rack'));
      this.dockPatch.setAttribute('aria-expanded', String(which === 'patch'));
      this.dockRack.classList.toggle('active', which === 'rack');
      this.dockPatch.classList.toggle('active', which === 'patch');
      if (which !== 'patch') this.disarm();
      else global.requestAnimationFrame(() => this.drawCables());
    }

    panelHead(title, tip) {
      const head = el('div', 'hw-head');
      head.setAttribute('data-tip', tip);
      const wrap = el('span', 'hw-title');
      // phone/tablet tooltips open from this button
      if (document.getElementById('tip-sheet')) wrap.append(button('info-btn', '?'));
      wrap.append(el('h2', '', title));
      head.append(wrap);
      return head;
    }

    buildDrumPanel() {
      const panel = el('section', 'hw-panel drum-panel');
      panel.setAttribute('aria-label', '808 drum rack');
      const head = this.panelHead('808 Rack', 'drum808');
      head.append(button('hw-close', '▼ Close', () => this.openDrawer(null)));

      const transport = el('div', 'hw-transport');
      this.btnDrums = button('hw-btn hw-go', '▶ 808', () => this.toggleDrums());
      this.btnLoop = button('hw-btn hw-go', '▶ Synth Loop', () => this.setSynthLoop(!this.loopRunning));
      const lcd = el('div', 'hw-lcd');
      const cell = (label) => {
        const box = el('div');
        const v = el('strong');
        box.append(el('small', '', label), v);
        lcd.append(box);
        return v;
      };
      this.lcdBpm = cell('BPM');
      this.lcdBar = cell('BAR');
      this.lcdStep = cell('STEP');
      this.lcdBpm.textContent = Math.round(this.clock.bpm);
      this.lcdBar.textContent = '1';
      this.lcdStep.textContent = '--';
      transport.append(this.btnDrums, this.btnLoop, lcd);

      const row = el('div', 'kg-knob-row');
      const p = this.engine.params;
      const drumKnob = (key, label, min, max, step, def, fmt, locked) => {
        this.knobs[key] = makeKnob({
          label, min, max, step, def, fmt, value: p[key],
          onLocked: locked,
          onInput: (v) => {
            this.engine.setParam(key, v);
            this.schedulePersist();
          },
        });
        row.append(this.knobs[key].el);
      };
      const bendLocked = () => {
        this.setGrimble(KG.GRIMBLE_LINES.bendLocked);
        this.openShop('bends');
      };
      this.knobs.bpm = makeKnob({
        label: 'Tempo', min: 60, max: 180, step: 1, def: 112, value: this.clock.bpm,
        fmt: (v) => `${Math.round(v)}`, onInput: (v) => this.setBpm(v),
      });
      this.knobs.swing = makeKnob({
        label: 'Swing', min: 0, max: 65, step: 1, def: 0, value: this.clock.swing,
        fmt: (v) => `${Math.round(v)}%`,
        onInput: (v) => {
          this.clock.setSwing(v);
          this.schedulePersist();
        },
      });
      row.append(this.knobs.bpm.el, this.knobs.swing.el);
      drumKnob('volume', '808 Vol', 0, 1, 0.01, 0.8, pct);
      drumKnob('tone', 'Tone', 0, 1, 0.01, 0.5, pct);
      drumKnob('decay', 'Decay', 0.12, 1.45, 0.01, 0.5, (v) => `${v.toFixed(2)}s`);
      drumKnob('snappy', 'Snappy', 0, 1, 0.01, 0.55, pct);
      drumKnob('diodeDrive', 'Diode Clip', 0, 1, 0.01, 0, pct, bendLocked);
      drumKnob('bentPitch', 'Bent Pitch', -12, 7, 1, 0, (v) => `${v > 0 ? '+' : ''}${v} st`, bendLocked);

      // tips hang off the captions so a hover card never covers the controls
      const caption = (tip) => {
        const c = el('div', 'lane-head');
        c.setAttribute('data-tip', tip);
        if (document.getElementById('tip-sheet')) c.append(button('info-btn', '?'));
        return c;
      };
      const padHead = caption('drumPads');
      padHead.append(el('span', '', 'Pads · hit higher = louder'));
      const pads = el('div', 'pad-grid');
      this.pads = {};
      KG.Drum808Engine.VOICES.forEach((v) => pads.append(this.buildPad(v)));

      const laneHead = caption('stepStrip');
      this.laneName = el('span');
      laneHead.append(this.laneName);

      const strip = el('div', 'step-strip');
      this.stepBtns = [];
      for (let i = 0; i < 16; i++) {
        const b = button('step-btn', undefined, () => this.tapStep(i));
        b.append(el('span', 'step-led'), el('span', 'step-num', String(i + 1)), el('span', 'step-pips'));
        this.stepBtns.push(b);
        strip.append(b);
      }

      const bars = el('div', 'bar-row');
      const group = (label) => {
        const g = el('div', 'bar-group');
        if (label) g.append(el('small', '', label));
        bars.append(g);
        return g;
      };
      const pages = group('BAR');
      this.pageBtns = [0, 1, 2, 3].map((i) => {
        const b = button('hw-btn', String(i + 1), () => this.showPage(i, true));
        pages.append(b);
        return b;
      });
      const loop = group('LOOP BARS');
      this.loopBtns = [1, 2, 4].map((n) => {
        const b = button('hw-btn', String(n), () => {
          this.engine.setLoopBars(n);
          this.paintSteps();
          this.schedulePersist();
        });
        b.dataset.bars = n;
        loop.append(b);
        return b;
      });
      const tools = group();
      this.btnFollow = button('hw-btn', 'FOLLOW', () => {
        this.follow = !this.follow;
        this.paintSteps();
      });
      tools.append(
        button('hw-btn', 'COPY BAR', () => this.copyBar()),
        this.btnFollow,
        button('hw-btn', 'CLEAR', () => {
          this.engine.clearLane(this.voice, this.page);
          this.paintSteps();
          this.schedulePersist();
          this.toast(`Cleared ${PAD_NAMES[this.voice]} in bar ${this.page + 1}`);
        })
      );

      panel.append(head, transport, row, padHead, pads, laneHead, strip, bars);
      this.paintTransport();
      this.paintSteps();
      return panel;
    }

    buildPad(voice) {
      const pad = button('drum-pad');
      pad.dataset.voice = voice;
      pad.setAttribute('aria-label', `${PAD_NAMES[voice]} pad`);
      const meter = el('span', 'pad-vel');
      pad.append(meter, el('strong', '', voice), el('small', '', PAD_NAMES[voice]));
      this.pads[voice] = pad;

      const held = new Set();
      let rollTimer = null;
      let rolling = false;

      const hit = (velocity) => {
        this.ensureAudio();
        this.engine.trigger(voice, velocity, undefined, 'pad');
        meter.style.height = pct(velocity);
        this.selectVoice(voice);
        this.game.recordDrumPadHit();
      };
      const release = (e) => {
        if (!held.delete(e.pointerId) || held.size) return;
        pad.classList.remove('active');
        clearTimeout(rollTimer);
        if (rolling) {
          rolling = false;
          this.engine.stopRatchet();
        }
      };

      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        pad.setPointerCapture(e.pointerId);
        held.add(e.pointerId);
        pad.classList.add('active');

        // Higher on the pad = harder hit; real pressure nudges it
        const r = pad.getBoundingClientRect();
        let velocity = 0.35 + 0.65 * clamp((r.bottom - e.clientY) / r.height, 0, 1);
        if (e.pointerType !== 'mouse' && e.pressure > 0 && e.pressure !== 0.5) {
          velocity = velocity * 0.7 + (0.35 + 0.65 * clamp(e.pressure, 0, 1)) * 0.3;
        }
        velocity = clamp(velocity, 0.35, 1);
        hit(velocity);

        if (this.engine.ratchetEnabled && (voice === 'CH' || voice === 'OH')) {
          clearTimeout(rollTimer);
          rollTimer = setTimeout(() => {
            rolling = this.engine.startRatchet(voice, velocity);
          }, LONG_PRESS_MS);
        }
      });
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => pad.addEventListener(n, release));
      pad.addEventListener('click', (e) => {
        if (e.detail === 0) hit(0.85); // keyboard activation
      });
      pad.addEventListener('contextmenu', (e) => e.preventDefault());
      return pad;
    }

    selectVoice(voice) {
      if (this.voice === voice) return;
      this.voice = voice;
      this.paintSteps();
    }

    tapStep(i) {
      const step = this.page * 16 + i;
      this.engine.cycleStep(this.voice, step);
      if (this.voice === 'CH' || this.voice === 'OH') this.editedHats = true;
      this.paintSteps();
      this.schedulePersist();
    }

    showPage(i, manual) {
      this.page = i;
      if (manual && this.clock.drumsEnabled) this.follow = false;
      this.paintSteps();
    }

    copyBar() {
      const from = this.page;
      const to = (from + 1) % 4;
      this.engine.copyBar(from, to);
      if (to + 1 > this.engine.loopBars) this.engine.setLoopBars(to < 2 ? 2 : 4);
      this.showPage(to, true);
      this.schedulePersist();
      this.toast(`Copied bar ${from + 1} → bar ${to + 1}`);
    }

    paintTransport() {
      const drums = this.clock.drumsEnabled;
      this.btnDrums.textContent = drums ? '■ 808' : '▶ 808';
      this.btnDrums.classList.toggle('on', drums);
      this.btnLoop.textContent = this.loopRunning ? '■ Synth Loop' : '▶ Synth Loop';
      this.btnLoop.classList.toggle('on', this.loopRunning);
    }

    paintSteps() {
      const voices = KG.Drum808Engine.VOICES;
      this.laneName.textContent = `Lane: ${PAD_NAMES[this.voice]} · Bar ${this.page + 1}`;
      this.stepBtns.forEach((b, i) => {
        const step = this.page * 16 + i;
        const val = this.engine.pattern[this.voice][step];
        b.dataset.val = val;
        b.classList.toggle('playing', step === this.playStep);
        b.setAttribute('aria-label', `Step ${i + 1}: ${['off', 'on', 'accent'][val]}`);
        const pips = b.querySelector('.step-pips');
        pips.textContent = '';
        voices.forEach((v) => {
          if (v === this.voice || !this.engine.pattern[v][step]) return;
          const pip = el('i');
          pip.title = PAD_NAMES[v];
          pips.append(pip);
        });
      });
      this.pageBtns.forEach((b, i) => {
        b.classList.toggle('on', i === this.page);
        b.classList.toggle('outside', i >= this.engine.loopBars);
      });
      this.loopBtns.forEach((b) => b.classList.toggle('on', Number(b.dataset.bars) === this.engine.loopBars));
      this.btnFollow.classList.toggle('on', this.follow);
      voices.forEach((v) => this.pads[v] && this.pads[v].classList.toggle('lane', v === this.voice));
    }

    clearPlayhead() {
      this.playStep = -1;
      this.lcdStep.textContent = '--';
      this.paintSteps();
    }

    syncKnobs() {
      Object.keys(this.engine.params).forEach((k) => this.knobs[k] && this.knobs[k].set(this.engine.params[k]));
      this.knobs.swing.set(this.clock.swing);
    }

    paintAll() {
      this.paintSteps();
      this.paintPatch();
    }

    /* ============================================================
     * PATCH BAY
     * ============================================================ */
    buildPatchPanel() {
      const panel = el('section', 'hw-panel patch-panel');
      panel.setAttribute('aria-label', 'Patch bay');
      const head = this.panelHead('Patch Bay', 'patchBay');
      this.counter = el('span', 'cable-count');
      this.btnDim = button('hw-btn', 'DIM CABLES', () => {
        const dim = this.board.classList.toggle('dim');
        this.btnDim.classList.toggle('on', dim);
      });
      head.append(this.counter, this.btnDim, button('hw-close', '✕ Close', () => this.openDrawer(null)));

      this.jumperPrompt = el('div', 'jumper-prompt hidden');
      this.jumperText = el('span');
      this.jumperPrompt.append(this.jumperText, button('btn btn-unlock', 'Jumper Pack (90 🪙)', () => this.openShop('bends')));

      this.board = el('div', 'patch-board');
      this.svg = document.createElementNS(SVG_NS, 'svg');
      this.svg.setAttribute('class', 'patch-svg');
      this.live = document.createElementNS(SVG_NS, 'path');
      this.live.setAttribute('class', 'cable-live');
      const outs = el('div', 'jack-col jack-out');
      const ins = el('div', 'jack-col jack-in');
      outs.append(el('small', '', 'OUT'));
      ins.append(el('small', '', 'IN'));
      this.jacks = { out: {}, in: {} };
      Object.keys(KG.PatchBay.SOURCES).forEach((id) => outs.append(this.buildJack('out', id, KG.PatchBay.SOURCES[id])));
      Object.keys(KG.PatchBay.DESTINATIONS).forEach((id) =>
        ins.append(this.buildJack('in', id, KG.PatchBay.DESTINATIONS[id].label)));
      this.board.append(outs, ins, this.svg);

      const meters = el('div', 'env-row');
      this.duckLed = el('span', 'duck-led');
      const bar = el('span', 'env-bar');
      this.envFill = el('span', 'env-fill');
      bar.append(this.envFill);
      this.btnTap = button('hw-btn', '', () => {
        const next = this.bay.tap === 'kick' ? 'master' : 'kick';
        if (!this.bay.setFollowerTap(next)) {
          this.setGrimble(KG.GRIMBLE_LINES.patchCycle);
          this.toast('That tap would create a feedback loop');
          return;
        }
        this.paintPatch();
        this.schedulePersist();
      });
      meters.append(this.duckLed, el('small', '', 'ENV'), bar, this.btnTap);

      this.chips = el('div', 'cable-chips');

      this.editor = el('div', 'cable-editor hidden');
      this.editorName = el('strong');
      this.knobs.depth = makeKnob({
        label: 'Depth', min: -100, max: 100, step: 1, def: 65, value: 65,
        fmt: (v) => `${v > 0 ? '+' : ''}${v}%`,
        onInput: (v) => this.changeDepth(v / 100),
      });
      this.editor.append(
        this.editorName,
        this.knobs.depth.el,
        button('hw-btn', 'INV', () => {
          const c = this.selectedCable();
          if (!c) return;
          this.changeDepth(-c.depth);
          this.knobs.depth.set(Math.round(c.depth * 100));
        }),
        button('hw-btn hw-danger', 'UNPLUG', () => this.unplug(this.selected))
      );

      panel.append(head, this.jumperPrompt, this.board, meters, this.chips, this.editor);
      return panel;
    }

    buildJack(side, id, label) {
      const jack = button('jack');
      jack.dataset.jack = id;
      jack.setAttribute('aria-label', `${label} ${side === 'out' ? 'output' : 'input'} jack`);
      const hole = el('span', 'jack-hole');
      if (side === 'out') hole.style.setProperty('--jack', SOURCE_COLORS[id]);
      jack.append(hole, el('span', 'jack-label', label));
      this.jacks[side][id] = jack;

      // Two taps in a row on the same jack; any other jack breaks the pair
      const doubleTap = () => {
        const now = Date.now();
        const last = this.lastJackTap;
        const yes = !!last && last.jack === jack && now - last.time < DOUBLE_TAP_MS;
        this.lastJackTap = yes ? null : { jack, time: now };
        if (!yes) return false;
        const mine = this.bay.cables.filter((c) => (side === 'out' ? c.from : c.to) === id);
        if (!mine.length) return false;
        mine.forEach((c) => this.unplug(c.id));
        this.disarm();
        return true;
      };

      if (side === 'in') {
        jack.addEventListener('click', () => {
          if (doubleTap()) return;
          if (this.armed) {
            this.patch(this.armed, id);
            return;
          }
          const cable = this.bay.cables.find((c) => c.to === id);
          if (cable) this.select(cable.id);
          else this.toast('Tap an OUT jack first, then this one');
        });
        return jack;
      }

      // OUT jacks: drag a wire, or tap to arm
      let drag = null;
      const tap = () => {
        if (doubleTap()) return;
        if (this.armed === id) this.disarm();
        else this.arm(id);
      };
      jack.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        jack.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      });
      jack.addEventListener('pointermove', (e) => {
        if (!drag || drag.id !== e.pointerId) return;
        if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
        if (!drag.moved) {
          drag.moved = true;
          this.arm(id);
          this.svg.append(this.live);
        }
        const r = this.board.getBoundingClientRect();
        this.live.style.stroke = SOURCE_COLORS[id];
        this.live.setAttribute('d', this.wirePath(this.jackPoint(jack), { x: e.clientX - r.left, y: e.clientY - r.top }));
      });
      const finish = (e, cancelled) => {
        if (!drag || drag.id !== e.pointerId) return;
        const { moved } = drag;
        drag = null;
        this.live.remove();
        if (cancelled) return;
        if (!moved) {
          tap();
          return;
        }
        const under = document.elementFromPoint(e.clientX, e.clientY);
        const target = under && under.closest('.jack-in .jack');
        if (target) this.patch(id, target.dataset.jack);
        else this.disarm();
      };
      jack.addEventListener('pointerup', (e) => finish(e, false));
      jack.addEventListener('pointercancel', (e) => finish(e, true));
      jack.addEventListener('click', (e) => {
        if (e.detail === 0) tap(); // keyboard activation
      });
      return jack;
    }

    arm(source) {
      this.armed = source;
      this.paintPatch();
    }

    disarm() {
      if (!this.armed) return;
      this.armed = null;
      this.paintPatch();
    }

    patch(from, to) {
      this.ensureAudio();
      this.armed = null;
      const res = this.bay.connect(from, to);
      if (res.ok) {
        this.selected = res.cable.id;
        this.jumperPrompt.classList.add('hidden');
        this.setGrimble(KG.GRIMBLE_LINES.patchFirst);
        this.schedulePersist();
      } else if (res.reason === 'duplicate') {
        this.selected = res.cable.id;
      } else if (res.reason === 'feedback_cycle') {
        this.setGrimble(KG.GRIMBLE_LINES.patchCycle);
        this.toast('Blocked: that cable would create a feedback loop');
      } else if (res.reason === 'requires_jumper_pack' || (res.reason === 'limit' && !this.game.has('bend_jumper'))) {
        this.jumperText.textContent = res.reason === 'limit'
          ? 'Out of cables! The Jumper Pack gives you 6.'
          : 'Env Follow → Synth Cutoff needs the Jumper Pack.';
        this.jumperPrompt.classList.remove('hidden');
        this.setGrimble(KG.GRIMBLE_LINES.jumperNeeded);
        this.toast('🔒 Alligator Clip Jumper Pack required');
      } else if (res.reason === 'limit') {
        this.toast('All 6 cables are in use. Unplug one first.');
      }
      this.paintPatch();
    }

    unplug(cableId) {
      if (!this.bay.disconnect(cableId)) return;
      if (this.selected === cableId) this.selected = null;
      this.jumperPrompt.classList.add('hidden');
      this.paintPatch();
      this.schedulePersist();
    }

    selectedCable() {
      return this.bay.cables.find((c) => c.id === this.selected) || null;
    }

    select(cableId) {
      this.selected = cableId;
      this.paintPatch();
      if (this.selectedCable()) this.editor.scrollIntoView({ block: 'nearest' });
    }

    changeDepth(depth) {
      const c = this.selectedCable();
      if (!c) return;
      this.bay.setDepth(c.id, depth);
      this.paintChips();
      this.schedulePersist();
      if (this.audioPlaying()) this.onQuest(this.game.advanceQuest('q_808_patch', 1));
    }

    cableLabel(c) {
      return `${KG.PatchBay.SOURCES[c.from]} → ${KG.PatchBay.DESTINATIONS[c.to].label}`;
    }

    paintPatch() {
      if (!this.editor) return;
      this.counter.textContent = `Cables: ${this.bay.cables.length}/${this.bay.maxCables()}`;
      this.btnTap.textContent = `TAP: ${this.bay.tap.toUpperCase()}`;
      Object.keys(this.jacks.out).forEach((id) => {
        this.jacks.out[id].classList.toggle('armed', this.armed === id);
        this.jacks.out[id].classList.toggle('patched', this.bay.cables.some((c) => c.from === id));
      });
      Object.keys(this.jacks.in).forEach((id) => {
        const jack = this.jacks.in[id];
        const cable = this.bay.cables.find((c) => c.to === id);
        jack.classList.toggle('patched', !!cable);
        jack.classList.toggle('target', !!this.armed && !this.bay.find(this.armed, id) &&
          !this.bay.createsCycle(this.armed, id));
        jack.querySelector('.jack-hole').style.setProperty('--jack', cable ? SOURCE_COLORS[cable.from] : '#555');
      });

      const c = this.selectedCable();
      this.editor.classList.toggle('hidden', !c);
      if (c) {
        this.editorName.textContent = this.cableLabel(c);
        this.knobs.depth.setDefault(Math.round(this.bay.defaultDepth(c.from, c.to) * 100));
        this.knobs.depth.set(Math.round(c.depth * 100));
      }
      this.dockPatchCount();
      this.paintChips();
      this.drawCables();
    }

    dockPatchCount() {
      if (this.dockPatch) {
        const n = this.bay.cables.length;
        this.dockPatch.textContent = n ? `🔌 PATCH (${n})` : '🔌 PATCH';
      }
    }

    paintChips() {
      this.chips.textContent = '';
      this.bay.cables.forEach((c) => {
        const chip = button('cable-chip', `${this.cableLabel(c)} ${Math.round(c.depth * 100)}%`, () => this.select(c.id));
        chip.style.setProperty('--jack', SOURCE_COLORS[c.from]);
        chip.classList.toggle('on', c.id === this.selected);
        this.chips.append(chip);
      });
    }

    jackPoint(jack) {
      const hole = jack.querySelector('.jack-hole').getBoundingClientRect();
      const board = this.board.getBoundingClientRect();
      return { x: hole.left - board.left + hole.width / 2, y: hole.top - board.top + hole.height / 2 };
    }

    // A hanging-wire curve: both control points droop below the ends
    wirePath(a, b) {
      const dx = b.x - a.x;
      const sag = 22 + Math.abs(dx) * 0.12;
      const f = (n) => n.toFixed(1);
      return `M ${f(a.x)} ${f(a.y)} C ${f(a.x + dx * 0.25)} ${f(a.y + sag)}, ` +
        `${f(b.x - dx * 0.25)} ${f(b.y + sag)}, ${f(b.x)} ${f(b.y)}`;
    }

    drawCables() {
      if (!this.svg) return;
      this.svg.querySelectorAll('.cable').forEach((n) => n.remove());
      this.bay.cables.forEach((c) => {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('class', c.id === this.selected ? 'cable selected' : 'cable');
        path.setAttribute('d', this.wirePath(this.jackPoint(this.jacks.out[c.from]), this.jackPoint(this.jacks.in[c.to])));
        path.style.stroke = SOURCE_COLORS[c.from];
        path.addEventListener('click', () => this.select(c.id));
        this.svg.append(path);
      });
    }

    /* ============================================================
     * PER-FRAME: playhead, meters, live quests
     * ============================================================ */
    frame() {
      const ctx = this.synth.ctx;
      if (!ctx) return;
      const now = ctx.currentTime;

      const ev = this.engine.drainVisual(now);
      if (ev && this.clock.drumsEnabled) {
        this.playStep = ev.step;
        this.lcdBar.textContent = ev.bar + 1;
        this.lcdStep.textContent = String((ev.step % 16) + 1).padStart(2, '0');
        if (this.follow) this.page = ev.bar;
        this.paintSteps();
      }

      let loop = null;
      while (this.loopVisual.length && this.loopVisual[0].time <= now) loop = this.loopVisual.shift();
      if (loop && this.loopRunning) {
        document.querySelectorAll('.seq-step').forEach((s, i) => s.classList.toggle('playing', i === loop.index));
      }

      const { env, ducking } = this.bay.sample();
      const width = `${Math.round(env * 100)}%`;
      if (this.envFill.style.width !== width) this.envFill.style.width = width;
      this.duckLed.classList.toggle('on', ducking);
      const kickRecently = this.engine.lastKickTime > 0 && now - this.engine.lastKickTime < 0.5;
      if (ducking && kickRecently && this.clock.drumsEnabled && this.synth.isSounding()) {
        this.onQuest(this.game.advanceQuest('q_808_sidechain', 1));
      }
    }
  }

  KG.Rack808UI = Rack808UI;
})(window);
