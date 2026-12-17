/**
 * KnobGoblin Mobile & Tablet UI Controller (Samsung S24+ & Galaxy Tab)
 * Features multi-touch pointer keys/chords, tap-to-explain (?) tooltips + hover support.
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

  const KEYS = [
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

  let baseOctave = 3;
  const activePointers = new Map(); // pointerId -> { midi, el }
  const heldPCKeys = new Set();
  let activeShopCategory = 'modules';

  let tapeTimerId = null;
  let tapeStartTime = 0;
  let bootlegBroken = false;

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

  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(showToast._tid);
    showToast._tid = setTimeout(() => t.classList.add('hidden'), 3000);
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
    if (!res || !res.completed) return;
    synth.playCoinChime(res.leveledUp);
    showToast(`★ ${res.completed.title} Complete! (+${res.completed.reward} 🪙)`);
    setGrimble(`"Boom! '${res.completed.title}' done! Take ${res.completed.reward} Synth Coins!"`);
  }

  function syncUI() {
    const s = game.state;
    document.documentElement.setAttribute('data-skin', s.activeSkin || 'playful');
    $('hud-coins').textContent = s.coins;
    $('shop-coins').textContent = s.coins;
    $('hud-level').textContent = `Lv.${s.level}`;
    $('hud-xp-fill').style.width = `${Math.min(100, Math.round((s.xp / (s.level * 100)) * 100))}%`;

    const fj = $('btn-freejam');
    fj.textContent = s.freeJam ? '🔓 Jam: ON' : '🔓 Jam: OFF';
    fj.classList.toggle('active-on', s.freeJam);

    document.querySelectorAll('.unlockable').forEach((el) => {
      el.classList.toggle('unlocked', game.has(el.getAttribute('data-requires')));
    });

    synth.setParam('filterEnabled', ab ? ab.isEnabled('filter') : game.has('mod_filter'));
    synth.setParam('subEnabled', ab ? ab.isEnabled('sub') : game.has('mod_sub'));
    synth.setParam('lfoEnabled', ab ? ab.isEnabled('lfo') : game.has('mod_lfo'));
    synth.setParam('fxEnabled', ab ? ab.isEnabled('fx') : game.has('mod_fx'));

    const hasChords = game.has('mode_chords');
    $('tab-chords').textContent = hasChords ? '✨ Chords' : '✨ Chords 🔒';
    $('chords-locked').classList.toggle('hidden', hasChords);
    $('chord-pads-grid').classList.toggle('hidden', !hasChords);

    const hasSeq = game.has('mode_seq');
    $('tab-seq').textContent = hasSeq ? '🔁 Loop' : '🔁 Loop 🔒';
    $('seq-locked').classList.toggle('hidden', hasSeq);
    $('seq-controls').classList.toggle('hidden', !hasSeq);

    $('btn-randomize').textContent = game.has('tool_random') ? '🎲 Surprise Me!' : '🎲 Surprise (🔒75🪙)';
    $('btn-save-preset').textContent = game.has('tool_save_presets') ? '💾 Save Patch' : '💾 Save (🔒85🪙)';

    if (game.has('real_recorder')) {
      $('tape-title').textContent = '🎙️ Studio WAV Recorder';
      $('tape-badge').textContent = 'LEGIT';
      $('tape-badge').className = 'tag-legit';
      if (!synth.isRecording) {
        $('tape-status').textContent = 'READY (.WAV)';
        $('tape-subnote').textContent = 'Tap REC, jam, then STOP to save a real .wav to your Downloads!';
      }
      $('btn-record').disabled = synth.isRecording;
    } else if (bootlegBroken && !synth.isRecording) {
      $('tape-title').textContent = '📼 BUSTED Bootleg Deck';
      $('tape-badge').textContent = 'SCAMMED!';
      $('tape-badge').className = 'tag-sketchy';
      $('tape-status').textContent = 'TAPE CHEWED!';
      $('tape-subnote').textContent = 'This deck dies after 4 seconds (see Last Take). Real Studio WAV Recorder (60 🪙) records longer.';
    }

    if (rack) rack.refresh();
    if (mono101UI) mono101UI.refresh();
    if (gnasherUI) gnasherUI.refresh();
    if (guitarUI) guitarUI.refresh();

    renderPresetsList();
    if (!$('modal-shop').classList.contains('hidden')) renderShop();
    if (!$('modal-quests').classList.contains('hidden')) renderQuests();
  }

  function highlightSignal(sig) {
    document.querySelectorAll('.sf-node').forEach((n) => n.classList.remove('lit'));
    if (!sig || !game.has('vis_flow')) return;
    const node = document.querySelector(`.sf-node[data-sig="${sig}"]`);
    if (node) node.classList.add('lit');
  }

  function showTooltip(key) {
    const info = KG.TOOLTIPS[key];
    if (!info) return;
    handleQuestResult(game.recordTooltipHover(key));
    highlightSignal(info.signal);

    $('tip-title').textContent = info.title;
    $('tip-t1').textContent = info.tier1;

    const hasT2 = game.has('tip_tier2');
    const hasT3 = game.has('tip_tier3');
    $('tip-t2').textContent = `💡 Try This: ${info.tier2}`;
    $('tip-t2').classList.toggle('hidden', !hasT2);
    $('tip-t3').textContent = `🧠 Studio Spec: ${info.tier3}`;
    $('tip-t3').classList.toggle('hidden', !hasT3);

    $('tip-footer').textContent = !hasT2
      ? '🔒 Upgrade Tooltips in Shop to unlock "Try This!" tips'
      : !hasT3
      ? '🔒 Upgrade to Lv.3 Tooltips in Shop for Nerdy Studio Specs'
      : '★ Max Tooltip Level (Lv.3)';

    $('tip-sheet').classList.remove('hidden');
  }

  function bindTooltips() {
    $('tip-close').addEventListener('click', () => {
      $('tip-sheet').classList.add('hidden');
      highlightSignal(null);
    });
    document.querySelectorAll('[data-tip]').forEach((el) => {
      const key = el.getAttribute('data-tip');
      // Tap ? button on mobile/tablet
      const qBtn = el.querySelector('.info-btn');
      if (qBtn) {
        qBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          showTooltip(key);
        });
      }
      // Also support mouseover on Samsung DeX / trackpad
      el.addEventListener('mouseenter', () => {
        if (window.matchMedia('(hover: hover)').matches) showTooltip(key);
      });
    });
  }

  function bindControls() {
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
        if (id === 'filterCutoff' && game.has('mod_filter') && val < 650) {
          handleQuestResult(game.advanceQuest('q_filter_sweep', 1));
        }
        if (id === 'subLevel' && game.has('mod_sub') && val >= 0.5) {
          handleQuestResult(game.advanceQuest('q_sub_rumble', 1));
        }
        if (id === 'lfoDepth' && game.has('mod_lfo') && val >= 400) {
          handleQuestResult(game.advanceQuest('q_wobble', 1));
        }
        if (seqRunning) handleQuestResult(game.advanceQuest('q_seq_jam', 1));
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
      if (game.has('real_recorder')) {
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
        bootlegBroken = true;
        game.state.scamTriggered = true;
        game.save();

        synth.playTapeScamEffect();
        card.classList.add('scam-shake');
        setTimeout(() => card.classList.remove('scam-shake'), 1000);

        setGrimble(KG.GRIMBLE_LINES.scamConfess);
        showToast('📼 SCAMMED! Tape chewed, but your 4s take survived!');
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

  // Multi-touch Piano Keys
  function buildPiano() {
    const container = $('piano-keys');
    container.innerHTML = '';

    const bindTouchKey = (el, midi) => {
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        activePointers.set(e.pointerId, { midi, el });
        keyOn(midi);
        el.classList.add('active');
        handleQuestResult(game.recordNotePlayed());
      });
      const release = (e) => {
        const hit = activePointers.get(e.pointerId);
        if (!hit) return;
        activePointers.delete(e.pointerId);
        keyOff(hit.midi);
        hit.el.classList.remove('active');
      };
      el.addEventListener('pointerup', release);
      el.addEventListener('pointercancel', release);
    };

    KEYS.forEach((k) => {
      const midi = (baseOctave + 1) * 12 + k.offset;
      if (!k.black) {
        const el = document.createElement('div');
        el.className = 'key-white';
        el.dataset.key = k.key;
        el.dataset.midi = midi;
        el.textContent = k.label;
        bindTouchKey(el, midi);
        container.appendChild(el);
      } else {
        const wrap = document.createElement('div');
        wrap.className = 'key-black';
        const inner = document.createElement('div');
        inner.className = 'key-black-inner';
        inner.dataset.key = k.key;
        inner.dataset.midi = midi;
        inner.textContent = k.label;
        bindTouchKey(inner, midi);
        wrap.appendChild(inner);
        container.appendChild(wrap);
      }
    });
  }

  function buildChordPads() {
    const grid = $('chord-pads-grid');
    grid.innerHTML = '';
    KG.CHORD_PADS.forEach((pad) => {
      const btn = document.createElement('button');
      btn.className = 'chord-pad';
      btn.innerHTML = `<strong>${pad.name}</strong><span>${pad.label}</span>`;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        btn.classList.add('active');
        pad.notes.forEach((n) => keyOn(n, 0.62));
        handleQuestResult(game.recordNotePlayed());
      });
      const up = () => {
        btn.classList.remove('active');
        pad.notes.forEach((n) => keyOff(n));
      };
      btn.addEventListener('pointerup', up);
      btn.addEventListener('pointercancel', up);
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
      el.innerHTML = `${idx + 1}<br><small>${step.label}</small>`;
      el.addEventListener('click', () => {
        step.on = !step.on;
        el.classList.toggle('on', step.on);
      });
      wrap.appendChild(el);
    });

    $('seq-bpm').addEventListener('input', (e) => rack.setBpm(e.target.value));
    $('seq-play').addEventListener('click', () => (seqRunning ? stopSeq() : startSeq()));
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
    $('seq-play').textContent = running ? '■ Stop' : '▶ Play';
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

  function renderPresetsList() {
    const list = $('presets-list');
    const hasStarter = game.has('tool_presets');
    const hasCustom = game.has('tool_save_presets');
    if (!hasStarter && game.state.customPresets.length === 0) {
      list.innerHTML = `<div class="mini-note">🔒 Unlock Explained Presets Pack (65 🪙) in Shop to load starter Lo-Fi, House &amp; Supersaw sounds!</div>`;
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
          setGrimble(`"${p.name}: ${p.why}"`);
          showToast(`Loaded: ${p.name}`);
        });
        list.appendChild(b);
      });
    }
    if (hasCustom) {
      game.state.customPresets.forEach((cp) => {
        const b = document.createElement('button');
        b.className = 'preset-btn';
        b.textContent = `💾 ${cp.name}`;
        b.addEventListener('click', () => {
          applyParamsToUI(cp.params);
          rack.loadSnapshot(cp);
          showToast(`Loaded: ${cp.name}`);
        });
        list.appendChild(b);
      });
    }
  }

  function openShop(cat = activeShopCategory) {
    activeShopCategory = cat;
    document.querySelectorAll('.shop-tab').forEach((t) => t.classList.toggle('active', t.dataset.cat === cat));
    renderShop();
    $('modal-shop').classList.remove('hidden');
  }

  function renderShop() {
    const grid = $('shop-grid');
    grid.innerHTML = '';
    KG.SHOP_ITEMS.filter((i) => i.category === activeShopCategory).forEach((item) => {
      const owned = game.isOwnedRaw(item.id);
      const eq = item.skinKey && game.state.activeSkin === item.skinKey;
      const card = document.createElement('div');
      card.className = 'shop-item';
      let label = `Buy (${item.price} 🪙)`;
      let cls = 'btn btn-unlock';
      if (owned && item.skinKey) { label = eq ? '✓ Equipped' : 'Equip Skin'; cls = 'btn btn-secondary'; }
      else if (owned && item.id === 'mythic_blueprints') { label = '📜 Open Blueprints'; cls = 'btn btn-primary'; }
      else if (owned) { label = '✓ Owned'; cls = 'btn btn-secondary'; }
      card.innerHTML = `<div><h3>${item.icon} ${item.name}</h3><p>${item.desc}</p></div><button class="${cls}">${label}</button>`;
      card.querySelector('button').addEventListener('click', () => {
        if (owned && item.id === 'mythic_blueprints') {
          $('modal-shop').classList.add('hidden');
          $('modal-blueprints').classList.remove('hidden');
          return;
        }
        const res = game.buyItem(item.id);
        if (!res.ok) {
          $('shop-grimble-say').textContent = KG.GRIMBLE_LINES.broke;
          showToast(`Need ${item.price - game.state.coins} more coins!`);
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
      row.innerHTML = `<div><strong>${done ? '✅' : '★'} ${q.title}</strong><div class="mini-note">${q.desc} (${done ? q.target : prog}/${q.target})</div></div><span class="coin-pill">+${q.reward} 🪙</span>`;
      list.appendChild(row);
    });
  }

  function startScopeLoop() {
    const canvas = $('scope-canvas');
    const c = canvas.getContext('2d');
    const data = new Uint8Array(1024);
    function draw() {
      requestAnimationFrame(draw);
      if (!game.has('vis_scope')) return;
      const st = getComputedStyle(document.documentElement);
      c.fillStyle = st.getPropertyValue('--scope-bg').trim() || '#0b0e13';
      c.fillRect(0, 0, canvas.width, canvas.height);
      c.lineWidth = 2.2;
      c.strokeStyle = st.getPropertyValue('--scope-line').trim() || '#00d4ff';
      c.beginPath();
      if (synth.analyser) {
        synth.analyser.getByteTimeDomainData(data);
        const slice = canvas.width / data.length;
        for (let i = 0; i < data.length; i++) {
          const y = (data[i] / 128.0) * (canvas.height / 2);
          if (i === 0) c.moveTo(0, y);
          else c.lineTo(i * slice, y);
        }
      } else {
        c.moveTo(0, canvas.height / 2);
        c.lineTo(canvas.width, canvas.height / 2);
      }
      c.stroke();
    }
    draw();
  }

  function bindMIDI() {
    const status = $('midi-status');
    const connect = () => synth.initMIDI((text) => { status.textContent = `🎹 ${text}`; });

    // Android keeps audio muted until the screen is touched; MIDI doesn't count
    window.addEventListener('pointerdown', () => synth.init(), { once: true });

    synth.onMidiNote = (type, note, vel) => {
      const key = document.querySelector(`#piano-keys [data-midi="${note}"]`);
      if (type === 'on') {
        keyOn(note, vel);
        if (key) key.classList.add('active');
        if (synth.ctx.state === 'suspended') showToast('🔇 MIDI received! Tap the screen once for sound.');
        handleQuestResult(game.recordNotePlayed());
      } else {
        keyOff(note);
        if (key) key.classList.remove('active');
      }
    };

    status.addEventListener('click', connect); // retry / re-ask permission
    connect();
  }

  function boot() {
    buildPiano();
    buildChordPads();
    buildSequencer();
    buildRack();
    bindControls();
    bindTooltips();
    tray = new KG.TakeTray({ card: $('tape-deck-card'), toast: showToast });
    bindTapeDeck();

    // Mobile section tabs (S24+ Phone)
    document.querySelectorAll('.mob-tab').forEach((t) => {
      t.addEventListener('click', () => {
        document.querySelectorAll('.mob-tab').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.wb-section').forEach((x) => x.classList.remove('mob-active'));
        t.classList.add('active');
        $(`wb-${t.dataset.wb}`).classList.add('mob-active');
      });
    });

    // Play deck tabs
    document.querySelectorAll('.deck-tab').forEach((t) => {
      t.addEventListener('click', () => {
        document.querySelectorAll('.deck-tab').forEach((x) => x.classList.remove('active'));
        document.querySelectorAll('.deck-panel').forEach((x) => x.classList.remove('active'));
        t.classList.add('active');
        $(`panel-${t.dataset.tab}`).classList.add('active');
      });
    });

    $('oct-down').addEventListener('click', () => { baseOctave = Math.max(1, baseOctave - 1); $('oct-val').textContent = baseOctave; buildPiano(); });
    $('oct-up').addEventListener('click', () => { baseOctave = Math.min(5, baseOctave + 1); $('oct-val').textContent = baseOctave; buildPiano(); });

    $('btn-shop').addEventListener('click', () => openShop());
    $('btn-quests').addEventListener('click', () => { renderQuests(); $('modal-quests').classList.remove('hidden'); });
    $('btn-freejam').addEventListener('click', () => {
      const on = game.toggleFreeJam();
      setGrimble(on ? KG.GRIMBLE_LINES.freeJamOn : KG.GRIMBLE_LINES.freeJamOff);
      showToast(on ? '🔓 Free-Jam Sandbox ON!' : '🔒 RPG Mode ON!');
    });

    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });
    document.querySelectorAll('.shop-tab').forEach((t) => {
      t.addEventListener('click', () => openShop(t.dataset.cat));
    });
    document.querySelectorAll('[data-buy]').forEach((b) => {
      b.addEventListener('click', () => {
        const item = KG.SHOP_ITEMS.find((i) => i.id === b.dataset.buy);
        openShop(item ? item.category : 'modules');
      });
    });

    $('btn-randomize').addEventListener('click', () => {
      if (!game.has('tool_random')) { openShop('learning'); return; }
      const waves = ['sine', 'triangle', 'sawtooth', 'square'];
      const w = waves[Math.floor(Math.random() * waves.length)];
      const cut = Math.round(350 + Math.random() * 5500);
      applyParamsToUI({
        waveform: w, detune: Math.round(Math.random() * 26),
        attack: Number((0.01 + Math.random() * 0.45).toFixed(2)),
        filterCutoff: cut, filterResonance: Number((1 + Math.random() * 8).toFixed(1)),
        subLevel: Number((Math.random() * 0.8).toFixed(2)),
        lfoRate: Number((0.8 + Math.random() * 7).toFixed(1)),
        lfoDepth: Math.round(Math.random() * 900),
        driveAmount: Number((Math.random() * 0.45).toFixed(2)),
        delayMix: Number((Math.random() * 0.4).toFixed(2)),
      });
      setGrimble(`"Surprise! Rolled ${w} wave + ${cut} Hz cutoff. Tap a key!"`);
    });

    $('btn-save-preset').addEventListener('click', () => {
      if (!game.has('tool_save_presets')) { openShop('tools'); return; }
      const name = global.prompt('Name your custom synth patch:', 'My Samsung Patch');
      if (!name) return;
      game.saveCustomPreset(name, synth.params, rack.snapshot());
      showToast(`💾 Saved "${name}"!`);
    });

    // Optional physical Bluetooth/USB keyboard support (Samsung DeX / Tab keyboard)
    window.addEventListener('keydown', (e) => {
      if (e.repeat || e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      const def = KEYS.find((x) => x.key === k);
      if (!def || heldPCKeys.has(k)) return;
      heldPCKeys.add(k);
      const midi = (baseOctave + 1) * 12 + def.offset;
      keyOn(midi);
      const el = document.querySelector(`[data-key="${k}"]`);
      if (el) el.classList.add('active');
      handleQuestResult(game.recordNotePlayed());
    });
    window.addEventListener('keyup', (e) => {
      const k = e.key.toLowerCase();
      if (!heldPCKeys.has(k)) return;
      heldPCKeys.delete(k);
      const def = KEYS.find((x) => x.key === k);
      if (!def) return;
      keyOff((baseOctave + 1) * 12 + def.offset);
      const el = document.querySelector(`[data-key="${k}"]`);
      if (el) el.classList.remove('active');
    });

    bindMIDI();
    game.subscribe(syncUI);
    syncUI();
    ab = new KG.ABCompare({ synth, game, showParams, toast: showToast });
    startScopeLoop();
  }

  document.addEventListener('DOMContentLoaded', boot);
})(window);
