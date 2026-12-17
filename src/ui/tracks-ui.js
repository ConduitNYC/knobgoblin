/**
 * The two track lanes above the keyboard, plus the wiring that lets
 * TrackRecorder play notes and move controls on every instrument.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const STORE = 'kg_tracks_v1';

  function mountTracks({ mount, synth, clock, mono, bank, guitar, rack, mono101UI, gnasherUI, guitarUI, lpg, lpgUI, flute, fluteUI }) {
    const { el, button } = KG.UIControls;
    const C = KG.DSP.common;
    const lit = (note, on) => {
      const key = document.querySelector(`#piano-keys [data-midi="${note}"]`);
      if (key) key.classList.toggle('active', on);
    };

    function split(target) {
      const parts = String(target).split('+');
      const extras = parts.filter((p) => p === 'lpg' || p === 'flute');
      return { base: parts.find((p) => !extras.includes(p)), extras };
    }

    function setControl(ui, id, value) {
      const ctl = ui.controls[id];
      if (ctl) ctl.set(ctl.exp ? C.toNorm(ui.spec[id], value) : value);
    }

    const play = {
      noteOn(ev) {
        synth.init();
        // targets look like 'kg', 'lpg', 'flute' or joined layers such as 'kg+lpg+flute'
        const { base, extras } = split(ev.target);
        if (lpgUI && extras.includes('lpg')) lpgUI.wake(() => lpg.keyDown(ev.note, ev.vel));
        if (fluteUI && extras.includes('flute')) fluteUI.wake(() => flute.keyDown(ev.note, ev.vel));
        if (!base) {
          bank.keyGate(true);
          lit(ev.note, true);
          return;
        }
        ev = Object.assign({}, ev, { target: base });
        if (ev.target !== 'mono' && ev.target !== 'shred') synth.noteOn(ev.note, ev.vel);
        if (ev.target === 'mono' || ev.target === 'both') {
          if (!mono.ctx) mono.init(synth.ctx);
          mono.keyDown(ev.note);
        }
        if (guitar && (ev.target === 'shred' || ev.target === 'layer')) {
          if (!guitar.ctx) guitar.init(synth.ctx);
          guitar.keyDown(ev.note, ev.vel);
        }
        bank.keyGate(true);
        lit(ev.note, true);
      },
      noteOff(ev) {
        const { base, extras } = split(ev.target);
        if (flute && extras.includes('flute')) flute.keyUp(ev.note);
        if (!base) {
          bank.keyGate(false);
          lit(ev.note, false);
          return;
        }
        ev = Object.assign({}, ev, { target: base });
        if (ev.target !== 'mono' && ev.target !== 'shred') synth.noteOff(ev.note);
        if (ev.target === 'mono' || ev.target === 'both') mono.keyUp(ev.note);
        if (guitar && (ev.target === 'shred' || ev.target === 'layer')) guitar.keyUp(ev.note);
        bank.keyGate(false);
        lit(ev.note, false);
      },
      param(ev) {
        const { target, id, value } = ev;
        if (target === 'kg') {
          if (id === 'waveform') {
            const btn = document.querySelector(`.wave-btn[data-wave="${value}"]`);
            if (btn) btn.click();
            return;
          }
          const input = document.getElementById(`ctrl-${id}`);
          if (!input) return;
          input.value = value;
          input.dispatchEvent(new Event('input'));
        } else if (target === 'mono') {
          mono.setParam(id, value);
          setControl(mono101UI, id, value);
        } else if (target === 'bank') {
          bank.setParam(id, value);
          setControl(gnasherUI, id, value);
        } else if (target === 'guitar' && guitar && guitarUI) {
          guitar.setParam(id, value);
          setControl(guitarUI, id, value);
        } else if (target === 'lpg' && lpgUI) {
          lpg.setParam(id, value);
          setControl(lpgUI, id, value);
        } else if (target === 'flute' && fluteUI) {
          flute.setParam(id, value);
          setControl(fluteUI, id, value);
        } else if (target === 'rack') {
          if (id === 'bpm') rack.setBpm(value);
          else if (id === 'swing') clock.setSwing(value);
          else rack.engine.setParam(id, value);
          if (rack.knobs[id]) rack.knobs[id].set(value);
        }
      },
    };

    const recorder = new KG.TrackRecorder({ clock, getContext: () => synth.ctx, play });

    mono101UI.onParam = (id, v, prev) => recorder.param('mono', id, v, prev);
    gnasherUI.onParam = (id, v, prev) => recorder.param('bank', id, v, prev);
    if (guitarUI) guitarUI.onParam = (id, v, prev) => recorder.param('guitar', id, v, prev);
    if (lpgUI) lpgUI.onParam = (id, v, prev) => recorder.param('lpg', id, v, prev);
    if (fluteUI) fluteUI.onParam = (id, v, prev) => recorder.param('flute', id, v, prev);
    rack.onParam = (id, v, prev) => recorder.param('rack', id, v, prev);

    /* ---------- lanes ---------- */

    const root = el('div', 'kg-tracks');
    const transport = button('hw-btn kg-track-play', '▶', () => {
      synth.init();
      if (recorder.playing) recorder.stop();
      else recorder.start();
    });
    transport.setAttribute('aria-label', 'Play or stop both tracks');
    const rows = el('div', 'kg-track-rows');
    root.append(transport, rows);

    const lanes = recorder.tracks.map((_, i) => {
      const row = el('div', 'kg-track');
      const rec = button('hw-btn kg-track-rec', `● ${i + 1}`, () => {
        synth.init();
        recorder.record(i);
      });
      rec.setAttribute('aria-label', `Record track ${i + 1}`);
      const lane = el('div', 'kg-track-lane');
      const content = el('div', 'kg-track-events');
      const head = el('span', 'kg-track-head');
      lane.append(content, head);
      const clear = button('hw-btn kg-track-clear', '✕', () => recorder.clear(i));
      clear.setAttribute('aria-label', `Clear track ${i + 1}`);
      row.append(rec, lane, clear);
      rows.append(row);
      return { rec, content, head };
    });
    mount.append(root);

    // the visible width in steps: the loop, or whole bars while a take grows
    const span = () => recorder.loopSteps || Math.max(1, Math.ceil(((recorder.position() || 0) + 1) / 16)) * 16;

    let drawnSpan = 0;
    function draw() {
      drawnSpan = span();
      const pct = (t) => `${(t / drawnSpan) * 100}%`;
      lanes.forEach((lane, i) => {
        const events = recorder.tracks[i].events;
        const frag = document.createDocumentFragment();
        if (!events.length && recorder.recording !== i) {
          frag.append(el('span', 'kg-track-empty', `Track ${i + 1}: press ● and play`));
        }
        events.forEach((e) => {
          if (e.type === 'on') {
            const off = events.find((x) => x.type === 'off' && x.note === e.note && x.t > e.t);
            const bar = el('span', 'kg-track-note');
            bar.style.left = pct(e.t);
            bar.style.width = pct((off ? off.t : Math.min(e.t + 1, drawnSpan)) - e.t);
            bar.style.bottom = `${8 + Math.max(0, Math.min(1, (e.note - 36) / 48)) * 70}%`;
            frag.append(bar);
          } else if (e.type === 'param') {
            const tick = el('span', 'kg-track-param');
            tick.style.left = pct(e.t);
            frag.append(tick);
          }
        });
        lane.content.replaceChildren(frag);
      });
    }

    let dirty = true;
    let saveTimer = null;
    recorder.onChange = () => {
      dirty = true;
      transport.textContent = recorder.playing ? '■' : '▶';
      transport.classList.toggle('on', recorder.playing);
      lanes.forEach((lane, i) => lane.rec.classList.toggle('on', recorder.recording === i));
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(STORE, JSON.stringify(recorder.exportState()));
        } catch (_) {}
      }, 500);
    };

    const frame = () => {
      if (dirty || (recorder.playing && span() !== drawnSpan)) {
        dirty = false;
        draw();
      }
      const pos = recorder.position();
      lanes.forEach((lane) => {
        lane.head.hidden = pos === null;
        if (pos !== null) lane.head.style.left = `${(pos / drawnSpan) * 100}%`;
      });
      requestAnimationFrame(frame);
    };

    try {
      recorder.importState(JSON.parse(localStorage.getItem(STORE)));
    } catch (_) {}
    requestAnimationFrame(frame);

    return {
      recorder,
      noteOn(note, vel) {
        let target = mono101UI.unlocked() ? mono101UI.keyTarget : 'kg';
        if (guitarUI && guitarUI.unlocked() && guitarUI.keyTarget !== 'off') target = guitarUI.keyTarget;
        const own = [['lpg', lpgUI], ['flute', fluteUI]].filter(([id, ui]) => ui && (ui.keyTarget === id || ui.keyTarget === 'layer'));
        const solo = own.some(([id, ui]) => ui.keyTarget === id);
        target = (solo ? [] : [target]).concat(own.map(([id]) => id)).join('+');
        recorder.noteOn(note, vel, target);
      },
      noteOff: (note) => recorder.noteOff(note),
      kgParam: (id, v) => recorder.param('kg', id, v, synth.params[id]),
    };
  }

  KG.mountTracks = mountTracks;
})(window);
