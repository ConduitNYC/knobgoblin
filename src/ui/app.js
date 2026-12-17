/**
 * KnobGoblin UI Controller
 * Wires SynthEngine + GameState + Mouseover Tiered Tooltips + Shady Shop + Scam Tape Deck.
 */
(function (global) {
  'use strict';

  const KG = global.KnobGoblin;
  const synth = new KG.SynthEngine();
  const game = new KG.GameState();

  // Goblin-101 + Gnasher Bank + Goblin Shredder share the 808's clock
  const clock = new KG.LookaheadClock({ getContext: () => synth.ctx });
  const mono = new KG.Mono101Engine({ clock });
  const bank = new KG.FilterBankEngine({ clock });
  const guitar = new KG.GuitarEngine({ clock });
  let mono101UI = null;
  let gnasherUI = null;
  let guitarUI = null;
  const lpg = new KG.LpgEngine({ clock });
  let lpgUI = null;
  const flute = new KG.FluteEngine();
  let fluteUI = null;
  let tracks = null;

  function keyOn(note, vel) {
    const playMain = (!mono101UI || mono101UI.playsMain()) && (!guitarUI || guitarUI.playsMain()) && (!lpgUI || lpgUI.playsMain()) && (!fluteUI || fluteUI.playsMain());
    if (playMain) synth.noteOn(note, vel);
    if (mono101UI) mono101UI.keyDown(note);
    if (guitarUI) guitarUI.keyDown(note, vel);
    if (lpgUI) lpgUI.keyDown(note, vel);
    if (fluteUI) fluteUI.keyDown(note, vel);
    if (tracks) tracks.noteOn(note, vel);
  }

  function keyOff(note) {
    synth.noteOff(note);
    if (mono101UI) mono101UI.keyUp(note);
    if (guitarUI) guitarUI.keyUp(note);
    if (lpgUI) lpgUI.keyUp(note);
    if (fluteUI) fluteUI.keyUp(note);
    if (tracks) tracks.noteOff(note);
  }

  // Keyboard mapping: A W S E D F T G Y H U J K
  const PC_KEYS = [
    { key: 'a', offset: 0, label: 'C', black: false },
    { key: 'w', offset: 1, label: 'C#', black: true },
    { key: 's', offset: 2, label: 'D', black: false },
    { key: 'e', offset: 3, label: 'D#', black: true },
    { key: 'd', offset: 4, label: 'E', black: false },
    { key: 'f', offset: 5, label: 'F', black: false },
    { key: 't', offset: 6, label: 'F#', black: true },
    { key: 'g', offset: 7, label: 'G', black: false },
    { key: 'y', offset: 8, label: 'G#', black: true },
    { key: 'h', offset: 9, label: 'A', black: false },
    { key: 'u', offset: 10, label: 'A#', black: true },
    { key: 'j', offset: 11, label: 'B', black: false },
    { key: 'k', offset: 12, label: 'C+', black: false },
  ];

  let baseOctave = 3; // C3 = MIDI 48
  const heldKeys = new Set();
  let activeShopCategory = 'modules';

  // Tape deck timer state
  let tapeTimerId = null;
  let tapeStartTime = 0;
  let bootlegBrokenThisSession = false;

  // Sequencer state (C minor groovy starter pattern)
  const seqPattern = [
    { on: true, note: 48, label: 'C3' },
    { on: false, note: 51, label: 'Eb3' },
    { on: true, note: 55, label: 'G3' },
    { on: true, note: 51, label: 'Eb3' },
    { on: true, note: 58, label: 'Bb3' },
    { on: false, note: 55, label: 'G3' },
    { on: true, note: 53, label: 'F3' },
    { on: true, note: 51, label: 'Eb3' },
  ];
  let seqRunning = false;
  let rack = null;

  // Helpers
  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._tid);
    showToast._tid = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  const SLIDERS = [
    { id: 'detune', fmt: (v) => `${v}` },
    { id: 'masterVolume', fmt: (v) => `${Math.round(v * 100)}%` },
    { id: 'attack', fmt: (v) => `${Number(v).toFixed(2)}s` },
    { id: 'decay', fmt: (v) => `${Number(v).toFixed(2)}s` },
    { id: 'sustain', fmt: (v) => `${Math.round(v * 100)}%` },
    { id: 'release', fmt: (v) => `${Number(v).toFixed(2)}s` },
    { id: 'filterCutoff', fmt: (v) => `${Math.round(v)} Hz` },
    { id: 'filterResonance', fmt: (v) => `${Number(v).toFixed(1)}` },
    { id: 'subLevel', fmt: (v) => `${Math.round(v * 100)}%` },
    { id: 'lfoRate', fmt: (v) => `${Number(v).toFixed(1)} Hz` },
    { id: 'lfoDepth', fmt: (v) => `${Math.round(v)}` },
    { id: 'driveAmount', fmt: (v) => `${Math.round(v * 100)}%` },
    { id: 'delayMix', fmt: (v) => `${Math.round(v * 100)}%` },
  ];

  let tray = null;
  let ab = null;

  // Move controls to match a sound without firing input events (no quest credit)
  function showParams(params) {
    document.querySelectorAll('.wave-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.wave === params.waveform);
    });
    SLIDERS.forEach(({ id, fmt }) => {
      const el = $(`ctrl-${id}`);
      if (!el || !(id in params)) return;
      el.value = params[id];
      $(`val-${id}`).textContent = fmt(params[id]);
    });
  }

  function setGrimble(line) {
    $('grimble-quote').textContent = line;
  }

  function handleQuestResult(res) {
    if (!res) return;
    if (res.completed) {
      synth.playCoinChime(res.leveledUp);
      showToast(
        `★ Quest Complete: ${res.completed.title}! (+${res.completed.reward} 🪙)` +
          (res.leveledUp ? ` LEVEL UP!` : '')
      );
      setGrimble(`"Boom! '${res.completed.title}' crushed! Here's ${res.completed.reward} shiny Synth Coins!"`);
    }
  }

  // ============================================================
  // RENDER STATE -> DOM + SYNTH
  // ============================================================
  function syncUI() {
    const s = game.state;

    // Skin
    document.documentElement.setAttribute('data-skin', s.activeSkin || 'playful');

    // HUD
    $('hud-coins').textContent = s.coins;
    $('shop-coins').textContent = s.coins;
    $('hud-level').textContent = `Lv. ${s.level}`;
    const xpPct = Math.min(100, Math.round((s.xp / (s.level * 100)) * 100));
    $('hud-xp-fill').style.width = `${xpPct}%`;

    // Free-jam button
    const fjBtn = $('btn-freejam');
    fjBtn.textContent = s.freeJam ? '🔓 Free-Jam: ON' : '🔓 Free-Jam: OFF';
    fjBtn.classList.toggle('active-on', s.freeJam);

    // Active quest pill
    const nextQ = KG.QUESTS.find((q) => !s.completedQuests.includes(q.id));
    $('active-quest-text').textContent = nextQ
      ? `Quest: ${nextQ.title} (+${nextQ.reward} 🪙)`
      : 'All v0.1 Quests Complete! Aim for the 500 🪙 Blueprints!';

    // Signal flow lock hint
    $('sf-lock-hint').classList.toggle('hidden', game.has('vis_flow'));

    // Unlockable modules
    document.querySelectorAll('.unlockable').forEach((el) => {
      const req = el.getAttribute('data-requires');
      el.classList.toggle('unlocked', game.has(req));
    });

    // Sync synth module enable flags
    synth.setParam('filterEnabled', ab ? ab.isEnabled('filter') : game.has('mod_filter'));
    synth.setParam('subEnabled', ab ? ab.isEnabled('sub') : game.has('mod_sub'));
    synth.setParam('lfoEnabled', ab ? ab.isEnabled('lfo') : game.has('mod_lfo'));
    synth.setParam('fxEnabled', ab ? ab.isEnabled('fx') : game.has('mod_fx'));

    // Input mode tabs
    const hasChords = game.has('mode_chords');
    $('tab-chords').textContent = hasChords ? '✨ Chord Pads' : '✨ Chord Pads (🔒)';
    $('chords-locked').classList.toggle('hidden', hasChords);
    $('chord-pads-grid').classList.toggle('hidden', !hasChords);

    const hasSeq = game.has('mode_seq');
    $('tab-seq').textContent = hasSeq ? '🔁 Step Sequencer' : '🔁 Step Sequencer (🔒)';
    $('seq-locked').classList.toggle('hidden', hasSeq);
    $('seq-controls').classList.toggle('hidden', !hasSeq);

    // Randomizer & Save buttons
    $('btn-randomize').textContent = game.has('tool_random')
      ? '🎲 Surprise Me!'
      : '🎲 Surprise Me (🔒 75🪙)';
    $('btn-save-preset').textContent = game.has('tool_save_presets')
      ? '💾 Save Patch'
      : '💾 Save Patch (🔒 85🪙)';

    // Tape deck state (Bootleg Scam vs Real Studio WAV Recorder)
    const hasRealRec = game.has('real_recorder');
    if (hasRealRec) {
      $('tape-title').textContent = '🎙️ Studio WAV Recorder';
      $('tape-badge').textContent = 'LEGIT STUDIO';
      $('tape-badge').className = 'tag-legit';
      if (!synth.isRecording) {
        $('tape-status').textContent = 'READY (.WAV)';
        $('tape-subnote').textContent = 'Genuine studio recorder — hit REC, jam, and STOP to save a real .wav to your Downloads!';
      }
      $('btn-record').disabled = synth.isRecording;
    } else if (bootlegBrokenThisSession && !synth.isRecording) {
      $('tape-title').textContent = '📼 BUSTED Bootleg Deck';
      $('tape-badge').textContent = 'SCAMMED!';
      $('tape-badge').className = 'tag-sketchy';
      $('tape-status').textContent = 'TAPE CHEWED!';
      $('tape-subnote').textContent = 'This "free" deck only survives 4 seconds (see Last Take). Buy the Real Studio WAV Recorder (60 🪙) for longer takes.';
    }

    if (rack) rack.refresh();
    if (mono101UI) mono101UI.refresh();
    if (gnasherUI) gnasherUI.refresh();
    if (guitarUI) guitarUI.refresh();

    renderPresetsList();
    if (!$('modal-shop').classList.contains('hidden')) {
      renderShop();
    }
    if (!$('modal-quests').classList.contains('hidden')) {
      renderQuests();
    }
  }

  // ============================================================
  // KNOBS & CONTROLS
  // ============================================================
  function bindControls() {
    // Wave buttons
    document.querySelectorAll('.wave-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.wave-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        if (tracks) tracks.kgParam('waveform', btn.dataset.wave);
        synth.setParam('waveform', btn.dataset.wave);
        if (seqRunning) handleQuestResult(game.advanceQuest('q_seq_jam', 1));
      });
    });

    SLIDERS.forEach(({ id, fmt }) => {
      const el = $(`ctrl-${id}`);
      const valEl = $(`val-${id}`);
      if (!el) return;
      el.addEventListener('input', () => {
        const val = parseFloat(el.value);
        valEl.textContent = fmt(val);
        if (tracks) tracks.kgParam(id, val);
        synth.setParam(id, val);

        // Quest checks
        if (id === 'filterCutoff' && game.has('mod_filter') && val < 650) {
          handleQuestResult(game.advanceQuest('q_filter_sweep', 1));
        }
        if (id === 'subLevel' && game.has('mod_sub') && val >= 0.5) {
          handleQuestResult(game.advanceQuest('q_sub_rumble', 1));
        }
        if (id === 'lfoDepth' && game.has('mod_lfo') && val >= 400) {
          handleQuestResult(game.advanceQuest('q_wobble', 1));
        }
        if (seqRunning) {
          handleQuestResult(game.advanceQuest('q_seq_jam', 1));
        }
      });
    });
  }

  function applyParamsToUI(params) {
    Object.keys(params).forEach((k) => {
      synth.setParam(k, params[k]);
      if (k === 'waveform') {
        document.querySelectorAll('.wave-btn').forEach((b) => {
          b.classList.toggle('active', b.dataset.wave === params[k]);
        });
      } else {
        const el = $(`ctrl-${k}`);
        if (el) {
          el.value = params[k];
          el.dispatchEvent(new Event('input'));
        }
      }
    });
  }

  // ============================================================
  // TIERED MOUSEOVER TOOLTIPS + SIGNAL FLOW HIGHLIGHT
  // ============================================================
  function bindTooltips() {
    const box = $('tooltip-box');
    const tTitle = $('tip-title');
    const t1 = $('tip-t1');
    const t2 = $('tip-t2');
    const t3 = $('tip-t3');
    const tFoot = $('tip-footer');

    function highlightSignal(sig) {
      document.querySelectorAll('.sf-node').forEach((n) => n.classList.remove('lit'));
      if (!sig || !game.has('vis_flow')) return;
      const node = document.querySelector(`.sf-node[data-sig="${sig}"]`);
      if (node) node.classList.add('lit');
    }

    document.querySelectorAll('[data-tip]').forEach((el) => {
      const key = el.getAttribute('data-tip');
      el.addEventListener('mouseenter', () => {
        const info = KG.TOOLTIPS[key];
        if (!info) return;

        handleQuestResult(game.recordTooltipHover(key));
        highlightSignal(info.signal);

        tTitle.textContent = info.title;
        t1.textContent = info.tier1;

        const hasT2 = game.has('tip_tier2');
        const hasT3 = game.has('tip_tier3');

        if (hasT2) {
          t2.textContent = `💡 Try This: ${info.tier2}`;
          t2.classList.remove('hidden');
        } else {
          t2.classList.add('hidden');
        }

        if (hasT3) {
          t3.textContent = `🧠 Studio Spec: ${info.tier3}`;
          t3.classList.remove('hidden');
        } else {
          t3.classList.add('hidden');
        }

        if (!hasT2) {
          tFoot.textContent = '🔒 Upgrade Tooltips in Shop to unlock "Try This!" tips';
        } else if (!hasT3) {
          tFoot.textContent = '🔒 Upgrade to Lv.3 Tooltips in Shop for Nerdy Studio Specs';
        } else {
          tFoot.textContent = '★ Max Tooltip Level (Lv.3)';
        }

        box.classList.remove('hidden');
      });

      el.addEventListener('mousemove', (e) => {
        const pad = 14;
        let x = e.clientX + pad;
        let y = e.clientY + pad;
        if (x + 320 > window.innerWidth) x = e.clientX - 320;
        if (y + 200 > window.innerHeight) y = e.clientY - 180;
        box.style.left = `${Math.max(8, x)}px`;
        box.style.top = `${Math.max(8, y)}px`;
      });

      el.addEventListener('mouseleave', () => {
        box.classList.add('hidden');
        highlightSignal(null);
      });
    });
  }

  // ============================================================
  // BOOTLEG SCAM TAPE DECK vs REAL STUDIO WAV RECORDER
  // ============================================================
  function bindTapeDeck() {
    const btnRec = $('btn-record');
    const btnStop = $('btn-stop-rec');
    const reelL = $('reel-left');
    const reelR = $('reel-right');
    const card = $('tape-deck-card');

    function stopReels() {
      reelL.classList.remove('spinning');
      reelR.classList.remove('spinning');
      clearInterval(tapeTimerId);
      tapeTimerId = null;
    }

    btnRec.addEventListener('click', () => {
      synth.init();
      const hasReal = game.has('real_recorder');

      if (hasReal) {
        // Legit Studio WAV Recorder
        tray.stop();
        rack.takeStart();
        synth.startRecording();
        btnRec.disabled = true;
        btnStop.disabled = false;
        reelL.classList.add('spinning');
        reelR.classList.add('spinning');
        $('tape-status').textContent = 'RECORDING .WAV...';
        tapeStartTime = Date.now();
        tapeTimerId = setInterval(() => {
          const sec = (Date.now() - tapeStartTime) / 1000;
          $('tape-timer').textContent = `00:${sec.toFixed(1).padStart(4, '0')}`;
        }, 100);
        return;
      }

      // BOOTLEG SCAM TAPE DECK! Works for 3.6 - 4.4s then BREAKS!
      // BOOTLEG SCAM TAPE DECK: really records about 4 seconds, then BREAKS!
      btnRec.disabled = true;
      btnStop.disabled = true;
      tray.stop();
      rack.takeStart();
      synth.startRecording();
      reelL.classList.add('spinning');
      reelR.classList.add('spinning');
      $('tape-status').textContent = 'RECORDING (FREE!)';
      tapeStartTime = Date.now();

      tapeTimerId = setInterval(() => {
        const elapsed = Date.now() - tapeStartTime;
        $('tape-timer').textContent = `00:${(elapsed / 1000).toFixed(1).padStart(4, '0')}`;
        if (elapsed > 3100) $('tape-status').textContent = 'UH OH... WOBBLING...';
        // go by captured audio; the wall clock is the backstop
        if (synth.recordedSeconds() < 4.0 && elapsed < 4600) return;

        stopReels();
        const seconds = Math.min(4.0, synth.recordedSeconds());
        const wavBlob = synth.stopRecording(4.0); // stop first: the gag stays off the tape
        if (wavBlob) tray.setTake(wavBlob);
        rack.takeEnd(seconds);
        bootlegBrokenThisSession = true;
        game.state.scamTriggered = true;
        game.save();

        synth.playTapeScamEffect();
        card.classList.add('scam-shake');
        setTimeout(() => card.classList.remove('scam-shake'), 1000);

        setGrimble(KG.GRIMBLE_LINES.scamConfess);
        showToast('📼 SCAMMED! The free deck chewed itself! Your 4-second take survived in Last Take.');
        handleQuestResult(game.advanceQuest('q_bootleg_scam', 1));
        btnRec.disabled = false;
        syncUI();
      }, 100);
    });

    btnStop.addEventListener('click', () => {
      if (!synth.isRecording) return;
      stopReels();
      const seconds = synth.recordedSeconds();
      const wavBlob = synth.stopRecording();
      rack.takeEnd(seconds);
      btnRec.disabled = false;
      btnStop.disabled = true;
      if (wavBlob) {
        tray.setTake(wavBlob);
        tray.download();
        $('tape-status').textContent = 'TAKE READY';
      } else {
        $('tape-status').textContent = 'NOTHING RECORDED';
      }
    });
  }

  // ============================================================
  // PIANO, PC KEYBOARD, CHORD PADS, STEP SEQUENCER
  // ============================================================
  function playNote(midi, uiEl) {
    keyOn(midi);
    if (uiEl) uiEl.classList.add('active');
    handleQuestResult(game.recordNotePlayed());
  }

  function stopNote(midi, uiEl) {
    keyOff(midi);
    if (uiEl) uiEl.classList.remove('active');
  }

  function buildPiano() {
    const container = $('piano-keys');
    container.innerHTML = '';

    PC_KEYS.forEach((k) => {
      const midi = (baseOctave + 1) * 12 + k.offset;
      if (!k.black) {
        const el = document.createElement('div');
        el.className = 'key-white';
        el.dataset.key = k.key;
        el.dataset.midi = midi;
        el.innerHTML = `<span>${k.key.toUpperCase()}</span><small>${k.label}</small>`;
        el.addEventListener('mousedown', () => playNote(midi, el));
        el.addEventListener('mouseup', () => stopNote(midi, el));
        el.addEventListener('mouseleave', () => stopNote(midi, el));
        container.appendChild(el);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'key-black';
        const inner = document.createElement('div');
        inner.className = 'key-black-inner';
        inner.dataset.key = k.key;
        inner.dataset.midi = midi;
        inner.textContent = k.key.toUpperCase();
        inner.addEventListener('mousedown', (e) => {
          e.stopPropagation();
          playNote(midi, inner);
        });
        inner.addEventListener('mouseup', () => stopNote(midi, inner));
        inner.addEventListener('mouseleave', () => stopNote(midi, inner));
        wrap.appendChild(inner);
        container.appendChild(wrap);
      }
    });
  }

  function bindPCKeyboard() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      const def = PC_KEYS.find((x) => x.key === k);
      if (!def || heldKeys.has(k)) return;
      heldKeys.add(k);
      const midi = (baseOctave + 1) * 12 + def.offset;
      const el = document.querySelector(`[data-key="${k}"]`);
      playNote(midi, el);
    });

    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (!heldKeys.has(k)) return;
      heldKeys.delete(k);
      const def = PC_KEYS.find((x) => x.key === k);
      if (!def) return;
      const midi = (baseOctave + 1) * 12 + def.offset;
      const el = document.querySelector(`[data-key="${k}"]`);
      stopNote(midi, el);
    });

    $('oct-down').addEventListener('click', () => {
      baseOctave = Math.max(1, baseOctave - 1);
      $('oct-val').textContent = baseOctave;
      buildPiano();
    });
    $('oct-up').addEventListener('click', () => {
      baseOctave = Math.min(5, baseOctave + 1);
      $('oct-val').textContent = baseOctave;
      buildPiano();
    });
  }

  function buildChordPads() {
    const grid = $('chord-pads-grid');
    grid.innerHTML = '';
    KG.CHORD_PADS.forEach((pad) => {
      const btn = document.createElement('button');
      btn.className = 'chord-pad';
      btn.innerHTML = `<strong>${pad.name}</strong><span>${pad.label}</span>`;
      const down = () => {
        btn.classList.add('active');
        pad.notes.forEach((n) => keyOn(n, 0.65));
        handleQuestResult(game.recordNotePlayed());
      };
      const up = () => {
        btn.classList.remove('active');
        pad.notes.forEach((n) => keyOff(n));
      };
      btn.addEventListener('mousedown', down);
      btn.addEventListener('mouseup', up);
      btn.addEventListener('mouseleave', up);
      grid.appendChild(btn);
    });
  }

  function buildSequencer() {
    const wrap = $('seq-steps');
    wrap.innerHTML = '';
    seqPattern.forEach((step, idx) => {
      const el = document.createElement('div');
      el.className = 'seq-step' + (step.on ? ' on' : '');
      el.id = `seq-step-${idx}`;
      el.innerHTML = `<div>#${idx + 1}</div><small>${step.label}</small>`;
      el.addEventListener('click', () => {
        step.on = !step.on;
        el.classList.toggle('on', step.on);
      });
      wrap.appendChild(el);
    });

    const bpmEl = $('seq-bpm');
    bpmEl.addEventListener('input', () => rack.setBpm(bpmEl.value));

    $('seq-play').addEventListener('click', () => {
      if (seqRunning) stopSeq();
      else startSeq();
    });
  }

  // The loop runs on the same audio clock as the 808 (see rack808-ui.js)
  function startSeq() {
    rack.setSynthLoop(true);
  }

  function stopSeq() {
    rack.setSynthLoop(false);
  }

  function onLoopChange(running) {
    seqRunning = running;
    $('seq-play').textContent = running ? '■ Stop Loop' : '▶ Play Loop';
  }

  function buildRack() {
    rack = new KG.Rack808UI({
      synth,
      game,
      clock,
      mono,
      bank,
      guitar,
      mount: $('rack808-mount'),
      melody: seqPattern,
      toast: showToast,
      setGrimble,
      onQuest: handleQuestResult,
      openShop,
      onLoopChange,
    });
    rack.mount();
    const shared = { synth, game, toast: showToast, setGrimble, onQuest: handleQuestResult, openShop };
    mono101UI = new KG.Rack101UI(Object.assign({ mount: $('mono101-mount'), engine: mono, bank }, shared));
    mono101UI.mount();
    gnasherUI = new KG.FilterBankUI(Object.assign({ mount: $('gnasher-mount'), engine: bank, bay: rack.bay, clock }, shared));
    gnasherUI.mount();
    guitarUI = new KG.GuitarUI(Object.assign({ mount: $('guitar-mount'), engine: guitar, bank }, shared));
    guitarUI.mount();
    lpgUI = new KG.LpgUI(Object.assign({ mount: $('lpg-mount'), engine: lpg }, shared));
    lpgUI.mount();
    fluteUI = new KG.FluteUI(Object.assign({ mount: $('flute-mount'), engine: flute }, shared));
    fluteUI.mount();
    new KG.ABDeckUI(Object.assign({ mount: $('abdeck-mount') }, shared)).mount();
    tracks = KG.mountTracks({ mount: $('tracks-mount'), synth, clock, mono, bank, guitar, rack, mono101UI, gnasherUI, guitarUI, lpg, lpgUI, flute, fluteUI });
    $('seq-bpm').value = Math.round(rack.clock.bpm);
    $('seq-bpm-val').textContent = Math.round(rack.clock.bpm);
  }

  // ============================================================
  // PRESETS & RANDOMIZER
  // ============================================================
  function renderPresetsList() {
    const list = $('presets-list');
    const hasStarter = game.has('tool_presets');
    const hasCustom = game.has('tool_save_presets');

    if (!hasStarter && game.state.customPresets.length === 0) {
      list.innerHTML = `<div class="locked-inline">🔒 Unlock <strong>Explained Presets Pack</strong> (65 🪙) in Shop to load starter Lo-Fi, House &amp; Supersaw sounds!</div>`;
      return;
    }

    list.innerHTML = '';
    if (hasStarter) {
      KG.EXPLAINED_PRESETS.forEach((p) => {
        const b = document.createElement('button');
        b.className = 'preset-btn';
        b.textContent = `▶ ${p.name}`;
        b.addEventListener('click', () => {
          applyParamsToUI(p.params);
          setGrimble(`"${p.name} loaded! Why it sounds like that: ${p.why}"`);
          showToast(`Loaded preset: ${p.name}`);
        });
        list.appendChild(b);
      });
    }

    if (hasCustom && game.state.customPresets.length > 0) {
      game.state.customPresets.forEach((cp) => {
        const b = document.createElement('button');
        b.className = 'preset-btn';
        b.textContent = `💾 ${cp.name}`;
        b.addEventListener('click', () => {
          applyParamsToUI(cp.params);
          rack.loadSnapshot(cp);
          showToast(`Loaded custom patch: ${cp.name}`);
        });
        list.appendChild(b);
      });
    }
  }

  function bindPresetsAndRandom() {
    $('btn-randomize').addEventListener('click', () => {
      if (!game.has('tool_random')) {
        openShop('learning');
        return;
      }
      const waves = ['sine', 'triangle', 'sawtooth', 'square'];
      const w = waves[Math.floor(Math.random() * waves.length)];
      const cut = Math.round(350 + Math.random() * 5500);
      const det = Math.round(Math.random() * 26);
      const atk = Number((0.01 + Math.random() * 0.45).toFixed(2));
      applyParamsToUI({
        waveform: w,
        detune: det,
        attack: atk,
        filterCutoff: cut,
        filterResonance: Number((1 + Math.random() * 8).toFixed(1)),
        subLevel: Number((Math.random() * 0.8).toFixed(2)),
        lfoRate: Number((0.8 + Math.random() * 7).toFixed(1)),
        lfoDepth: Math.round(Math.random() * 900),
        driveAmount: Number((Math.random() * 0.45).toFixed(2)),
        delayMix: Number((Math.random() * 0.4).toFixed(2)),
      });
      setGrimble(`"Surprise! Rolled a ${w} wave with ${det} detune, ${cut} Hz cutoff, and ${atk}s fade-in. Play a note!"`);
    });

    $('btn-save-preset').addEventListener('click', () => {
      if (!game.has('tool_save_presets')) {
        openShop('tools');
        return;
      }
      const name = global.prompt('Name your custom synth patch:', 'My Cool Sound');
      if (!name) return;
      game.saveCustomPreset(name, synth.params, rack.snapshot());
      showToast(`💾 Saved patch "${name}"!`);
    });
  }

  // ============================================================
  // LIVE OSCILLOSCOPE (60FPS CANVAS)
  // ============================================================
  function startScopeLoop() {
    const canvas = $('scope-canvas');
    const c = canvas.getContext('2d');
    const data = new Uint8Array(1024);

    function draw() {
      requestAnimationFrame(draw);
      if (!game.has('vis_scope')) return;

      const styles = getComputedStyle(document.documentElement);
      c.fillStyle = styles.getPropertyValue('--scope-bg').trim() || '#0b0e13';
      c.fillRect(0, 0, canvas.width, canvas.height);

      c.lineWidth = 2.2;
      c.strokeStyle = styles.getPropertyValue('--scope-line').trim() || '#00d4ff';
      c.beginPath();

      if (synth.analyser) {
        synth.analyser.getByteTimeDomainData(data);
        const slice = canvas.width / data.length;
        let x = 0;
        for (let i = 0; i < data.length; i++) {
          const y = (data[i] / 128.0) * (canvas.height / 2);
          if (i === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
          x += slice;
        }
      } else {
        c.moveTo(0, canvas.height / 2);
        c.lineTo(canvas.width, canvas.height / 2);
      }
      c.stroke();
    }
    draw();
  }

  // ============================================================
  // SHADY SHOP & QUESTS MODALS
  // ============================================================
  function openShop(cat = activeShopCategory) {
    activeShopCategory = cat;
    document.querySelectorAll('.shop-tab').forEach((t) => {
      t.classList.toggle('active', t.dataset.cat === cat);
    });
    renderShop();
    $('modal-shop').classList.remove('hidden');
  }

  function renderShop() {
    const grid = $('shop-grid');
    grid.innerHTML = '';
    const items = KG.SHOP_ITEMS.filter((i) => i.category === activeShopCategory);

    items.forEach((item) => {
      const owned = game.isOwnedRaw(item.id);
      const isEquippedSkin = item.skinKey && game.state.activeSkin === item.skinKey;
      const card = document.createElement('div');
      card.className = 'shop-item';

      let btnLabel = `Buy (${item.price} 🪙)`;
      let btnClass = 'btn btn-unlock';
      if (owned && item.skinKey) {
        btnLabel = isEquippedSkin ? '✓ Equipped' : 'Equip Skin';
        btnClass = 'btn btn-secondary';
      } else if (owned && item.id === 'mythic_blueprints') {
        btnLabel = '📜 Open Blueprints';
        btnClass = 'btn btn-primary';
      } else if (owned) {
        btnLabel = '✓ Owned';
        btnClass = 'btn btn-secondary';
      }

      card.innerHTML = `
        <div>
          <h3>${item.icon} ${item.name}</h3>
          <p>${item.desc}</p>
        </div>
        <button class="${btnClass}">${btnLabel}</button>
      `;

      const btn = card.querySelector('button');
      btn.addEventListener('click', () => {
        if (owned && item.id === 'mythic_blueprints') {
          $('modal-shop').classList.add('hidden');
          $('modal-blueprints').classList.remove('hidden');
          return;
        }
        const res = game.buyItem(item.id);
        if (!res.ok) {
          $('shop-grimble-say').textContent = KG.GRIMBLE_LINES.broke;
          showToast(`Need ${item.price - game.state.coins} more Synth Coins!`);
          return;
        }
        synth.playCoinChime(item.id === 'mythic_blueprints');
        $('shop-grimble-say').textContent = item.grimble;
        setGrimble(item.grimble);
        showToast(res.alreadyOwned ? `Equipped ${item.name}!` : `Unlocked ${item.name}!`);
        if (item.id === 'mythic_blueprints') {
          $('modal-shop').classList.add('hidden');
          $('modal-blueprints').classList.remove('hidden');
        }
        syncUI();
      });

      grid.appendChild(card);
    });
  }

  function renderQuests() {
    const list = $('quests-list');
    list.innerHTML = '';
    KG.QUESTS.forEach((q) => {
      const done = game.state.completedQuests.includes(q.id);
      const prog = game.state.questProgress[q.id] || 0;
      const row = document.createElement('div');
      row.className = 'quest-row' + (done ? ' done' : '');
      row.innerHTML = `
        <div>
          <strong>${done ? '✅' : '★'} ${q.title}</strong>
          <div class="mini-note">${q.desc} (${done ? q.target : prog}/${q.target})</div>
        </div>
        <span class="coin-pill">+${q.reward} 🪙</span>
      `;
      list.appendChild(row);
    });
  }

  function bindModalsAndTabs() {
    $('btn-shop').addEventListener('click', () => openShop());
    $('btn-quests').addEventListener('click', () => {
      renderQuests();
      $('modal-quests').classList.remove('hidden');
    });
    $('active-quest-pill').addEventListener('click', () => {
      renderQuests();
      $('modal-quests').classList.remove('hidden');
    });

    $('btn-freejam').addEventListener('click', () => {
      const on = game.toggleFreeJam();
      setGrimble(on ? KG.GRIMBLE_LINES.freeJamOn : KG.GRIMBLE_LINES.freeJamOff);
      showToast(on ? '🔓 Free-Jam Sandbox Mode ON!' : '🔒 Back to RPG Progression Mode!');
    });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });

    document.querySelectorAll('.shop-tab').forEach((t) => {
      t.addEventListener('click', () => openShop(t.dataset.cat));
    });

    // Inline unlock buttons on locked module overlays
    document.querySelectorAll('[data-buy]').forEach((b) => {
      b.addEventListener('click', () => {
        const id = b.dataset.buy;
        const item = KG.SHOP_ITEMS.find((i) => i.id === id);
        openShop(item ? item.category : 'modules');
      });
    });

    // Bottom Play Deck Tabs
    document.querySelectorAll('.deck-tab').forEach((t) => {
      t.addEventListener('click', () => {
        document.querySelectorAll('.deck-tab').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.deck-panel').forEach((x) => x.classList.remove('active'));
        t.classList.add('active');
        $(`panel-${t.dataset.tab}`).classList.add('active');
      });
    });
  }

  // ============================================================
  // BOOT
  // ============================================================
  function boot() {
    buildPiano();
    buildChordPads();
    buildSequencer();
    buildRack();
    bindControls();
    bindTooltips();
    tray = new KG.TakeTray({ card: $('tape-deck-card'), toast: showToast });
    bindTapeDeck();
    bindPCKeyboard();
    bindPresetsAndRandom();
    bindModalsAndTabs();

    // MIDI auto-hook
    // Browsers keep audio muted until the page gets a click or key press,
    // and MIDI messages don't count, so unlock on the first real one.
    const unlockAudio = () => synth.init();
    window.addEventListener('pointerdown', unlockAudio, { once: true });
    window.addEventListener('keydown', unlockAudio, { once: true });

    synth.onMidiNote = (type, note, vel) => {
      const key = document.querySelector(`#piano-keys [data-midi="${note}"]`);
      if (type === 'on') {
        keyOn(note, vel);
        if (key) key.classList.add('active');
        if (synth.ctx.state === 'suspended') {
          showToast('🔇 MIDI received! Click anywhere once to turn on sound.');
        }
        handleQuestResult(game.recordNotePlayed());
      } else {
        keyOff(note);
        if (key) key.classList.remove('active');
      }
    };
    synth.initMIDI((status) => {
      $('midi-status').textContent = `🎹 ${status}`;
    });

    game.subscribe(syncUI);
    syncUI();
    ab = new KG.ABCompare({ synth, game, showParams, toast: showToast });
    startScopeLoop();
  }

  document.addEventListener('DOMContentLoaded', boot);
})(window);
