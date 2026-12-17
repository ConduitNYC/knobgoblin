# Bundles KnobGoblin into a single self-contained HTML file for Samsung S24+ & Galaxy Tablet
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$css = Get-Content "$root\styles\mobile.css" -Raw -Encoding UTF8
$rackCss = Get-Content "$root\styles\rack808.css" -Raw -Encoding UTF8
$goblinCss = Get-Content "$root\styles\goblin-racks.css" -Raw -Encoding UTF8
$dspCommon = Get-Content "$root\src\audio\dsp\dsp-common.js" -Raw -Encoding UTF8
$dspMono = Get-Content "$root\src\audio\dsp\mono101-kernel.js" -Raw -Encoding UTF8
$dspBank = Get-Content "$root\src\audio\dsp\filterbank-kernel.js" -Raw -Encoding UTF8
$dspGuitar = Get-Content "$root\src\audio\dsp\guitar-kernel.js" -Raw -Encoding UTF8
$dspLpg = Get-Content "$root\src\audio\dsp\lpg-kernel.js" -Raw -Encoding UTF8
$lpgEngine = Get-Content "$root\src\audio\lpg-engine.js" -Raw -Encoding UTF8
$lpgUi = Get-Content "$root\src\ui\lpg-ui.js" -Raw -Encoding UTF8
$fluteEngine = Get-Content "$root\src\audio\flute-engine.js" -Raw -Encoding UTF8
$abAnalysis = Get-Content "$root\src\audio\ab-analysis.js" -Raw -Encoding UTF8
$fluteUi = Get-Content "$root\src\ui\flute-ui.js" -Raw -Encoding UTF8
$abDeckUi = Get-Content "$root\src\ui\ab-deck-ui.js" -Raw -Encoding UTF8
$workletLoader = Get-Content "$root\src\audio\worklet-loader.js" -Raw -Encoding UTF8
$monoEngine = Get-Content "$root\src\audio\mono101-engine.js" -Raw -Encoding UTF8
$bankEngine = Get-Content "$root\src\audio\filterbank-engine.js" -Raw -Encoding UTF8
$guitarEngine = Get-Content "$root\src\audio\guitar-engine.js" -Raw -Encoding UTF8
$controls = Get-Content "$root\src\ui\controls.js" -Raw -Encoding UTF8
$monoUi = Get-Content "$root\src\ui\rack101-ui.js" -Raw -Encoding UTF8
$bankUi = Get-Content "$root\src\ui\filterbank-ui.js" -Raw -Encoding UTF8
$guitarUi = Get-Content "$root\src\ui\guitar-ui.js" -Raw -Encoding UTF8
$engine = Get-Content "$root\src\audio\synthEngine.js" -Raw -Encoding UTF8
$drum = Get-Content "$root\src\audio\808-engine.js" -Raw -Encoding UTF8
$patch = Get-Content "$root\src\audio\patch-bay.js" -Raw -Encoding UTF8
$recorder = Get-Content "$root\src\audio\track-recorder.js" -Raw -Encoding UTF8
$tracksUi = Get-Content "$root\src\ui\tracks-ui.js" -Raw -Encoding UTF8
$data = Get-Content "$root\src\game\gameData.js" -Raw -Encoding UTF8
$state = Get-Content "$root\src\game\gameState.js" -Raw -Encoding UTF8
$beta = Get-Content "$root\src\ui\beta-tools.js" -Raw -Encoding UTF8
$rackUi = Get-Content "$root\src\ui\rack808-ui.js" -Raw -Encoding UTF8
$app = Get-Content "$root\src\ui\mobile-app.js" -Raw -Encoding UTF8

$html = @"
<!DOCTYPE html>
<html lang="en" data-skin="playful">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="theme-color" content="#ff595e" />
  <title>KnobGoblin Mobile &amp; Tablet</title>
  <style>
$css
$rackCss
$goblinCss
  </style>
</head>
<body>
  <div id="app">
    <header class="hud">
      <div class="brand">
        <span class="brand-icon">👺</span>
        <div>
          <h1>KnobGoblin</h1>
          <div class="xp-row">
            <span id="hud-level">Lv.1</span>
            <div class="xp-bar"><div id="hud-xp-fill" class="xp-fill"></div></div>
          </div>
        </div>
      </div>
      <div class="hud-actions">
        <div class="coin-pill">🪙 <span id="hud-coins">20</span></div>
        <button id="btn-shop" class="btn btn-primary">🛒 Shop</button>
        <button id="btn-quests" class="btn btn-secondary">📜</button>
        <button id="btn-freejam" class="btn btn-ghost">🔓 Jam: OFF</button>
      </div>
    </header>

    <section class="grimble-bar">
      <div class="grimble-avatar">👺</div>
      <div><strong class="grimble-name">Grimble:</strong><span id="grimble-quote">"Tap any '?' button to learn what a knob does! Play notes &amp; bring me coins!"</span></div>
    </section>

    <button type="button" id="midi-status" class="midi-status">🎹 MIDI: tap to connect</button>

    <section class="signal-flow">
      <span class="sf-node" data-sig="osc">OSC</span>→
      <span class="sf-node" data-sig="sub">SUB</span>→
      <span class="sf-node" data-sig="filter">FILTER</span>→
      <span class="sf-node" data-sig="env">ENV</span>→
      <span class="sf-node" data-sig="lfo">LFO</span>→
      <span class="sf-node" data-sig="fx">FX</span>→
      <span class="sf-node" data-sig="out">OUT</span>
    </section>

    <nav class="mobile-nav">
      <button class="mob-tab active" data-wb="synth">🎛️ Synth</button>
      <button class="mob-tab" data-wb="tape">📼 Tape &amp; Scope</button>
      <button class="mob-tab" data-wb="presets">✨ Presets</button>
    </nav>

    <main class="workbench">
      <div class="wb-section mob-active" id="wb-synth">
        <div class="modules-grid">
          <div class="module">
            <div class="module-head"><h2>1. Oscillator</h2><span class="tag-free">STARTER</span></div>
            <div class="control-group" data-tip="waveform">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Wave Shape</label></span></div>
              <div class="wave-buttons">
                <button class="wave-btn" data-wave="sine">Sine</button>
                <button class="wave-btn" data-wave="triangle">Tri</button>
                <button class="wave-btn active" data-wave="sawtooth">Saw</button>
                <button class="wave-btn" data-wave="square">Sqr</button>
              </div>
            </div>
            <div class="control-group" data-tip="detune">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Supersaw Spread</label></span><span class="ctrl-val" id="val-detune">0</span></div>
              <input type="range" id="ctrl-detune" min="0" max="35" step="1" value="0" />
            </div>
            <div class="control-group" data-tip="masterVolume">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Master Volume</label></span><span class="ctrl-val" id="val-masterVolume">45%</span></div>
              <input type="range" id="ctrl-masterVolume" min="0" max="1" step="0.01" value="0.45" />
            </div>
          </div>

          <div class="module">
            <div class="module-head"><h2>2. Shape (ADSR)</h2><span class="tag-free">STARTER</span></div>
            <div class="control-group" data-tip="attack">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Attack</label></span><span class="ctrl-val" id="val-attack">0.03s</span></div>
              <input type="range" id="ctrl-attack" min="0.005" max="1.2" step="0.005" value="0.03" />
            </div>
            <div class="control-group" data-tip="decay">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Decay</label></span><span class="ctrl-val" id="val-decay">0.20s</span></div>
              <input type="range" id="ctrl-decay" min="0.02" max="1.2" step="0.01" value="0.20" />
            </div>
            <div class="control-group" data-tip="sustain">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Sustain</label></span><span class="ctrl-val" id="val-sustain">70%</span></div>
              <input type="range" id="ctrl-sustain" min="0.05" max="1" step="0.01" value="0.70" />
            </div>
            <div class="control-group" data-tip="release">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Release</label></span><span class="ctrl-val" id="val-release">0.35s</span></div>
              <input type="range" id="ctrl-release" min="0.03" max="2.0" step="0.01" value="0.35" />
            </div>
          </div>

          <div class="module unlockable" data-requires="mod_filter">
            <div class="module-head"><h2>3. Blanket Filter</h2><span class="tag-mod">LOW-PASS</span></div>
            <div class="control-group" data-tip="filterCutoff">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Filter Cutoff</label></span><span class="ctrl-val" id="val-filterCutoff">2400 Hz</span></div>
              <input type="range" id="ctrl-filterCutoff" min="120" max="10000" step="10" value="2400" />
            </div>
            <div class="control-group" data-tip="filterResonance">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Resonance</label></span><span class="ctrl-val" id="val-filterResonance">2.5</span></div>
              <input type="range" id="ctrl-filterResonance" min="0.5" max="16" step="0.1" value="2.5" />
            </div>
            <div class="lock-overlay"><div>🔒</div><strong>Blanket Filter</strong><button class="btn btn-unlock" data-buy="mod_filter">Unlock (35 🪙)</button></div>
          </div>

          <div class="module unlockable" data-requires="mod_sub">
            <div class="module-head"><h2>4. Sub-Bass</h2><span class="tag-mod">-1 OCT</span></div>
            <div class="control-group" data-tip="subLevel">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Sub Weight</label></span><span class="ctrl-val" id="val-subLevel">0%</span></div>
              <input type="range" id="ctrl-subLevel" min="0" max="1" step="0.01" value="0" />
            </div>
            <div class="lock-overlay"><div>🔒</div><strong>Sub-Bass Thumper</strong><button class="btn btn-unlock" data-buy="mod_sub">Unlock (55 🪙)</button></div>
          </div>

          <div class="module unlockable" data-requires="mod_lfo">
            <div class="module-head"><h2>5. Robot Wobble</h2><span class="tag-mod">LFO</span></div>
            <div class="control-group" data-tip="lfoRate">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Wobble Speed</label></span><span class="ctrl-val" id="val-lfoRate">3.5 Hz</span></div>
              <input type="range" id="ctrl-lfoRate" min="0.2" max="14" step="0.1" value="3.5" />
            </div>
            <div class="control-group" data-tip="lfoDepth">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Wobble Amount</label></span><span class="ctrl-val" id="val-lfoDepth">0</span></div>
              <input type="range" id="ctrl-lfoDepth" min="0" max="2200" step="10" value="0" />
            </div>
            <div class="lock-overlay"><div>🔒</div><strong>Robot Wobble (LFO)</strong><button class="btn btn-unlock" data-buy="mod_lfo">Unlock (80 🪙)</button></div>
          </div>

          <div class="module unlockable" data-requires="mod_fx">
            <div class="module-head"><h2>6. Vibe FX</h2><span class="tag-mod">DRIVE+ECHO</span></div>
            <div class="control-group" data-tip="driveAmount">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Warm Drive</label></span><span class="ctrl-val" id="val-driveAmount">0%</span></div>
              <input type="range" id="ctrl-driveAmount" min="0" max="1" step="0.01" value="0" />
            </div>
            <div class="control-group" data-tip="delayMix">
              <div class="ctrl-top"><span class="ctrl-label-wrap"><button class="info-btn" type="button">?</button><label>Space Echo</label></span><span class="ctrl-val" id="val-delayMix">0%</span></div>
              <input type="range" id="ctrl-delayMix" min="0" max="0.7" step="0.01" value="0" />
            </div>
            <div class="lock-overlay"><div>🔒</div><strong>Warm Drive &amp; Echo</strong><button class="btn btn-unlock" data-buy="mod_fx">Unlock (110 🪙)</button></div>
          </div>
        </div>
      </div>

      <div class="wb-section" id="wb-tape">
        <div class="module tape-deck" id="tape-deck-card" data-tip="recorder">
          <div class="module-head">
            <h2 id="tape-title">📼 100% FREE Tape Deck</h2>
            <span id="tape-badge" class="tag-sketchy">TOTALLY LEGIT</span>
          </div>
          <div class="tape-window">
            <div class="reel" id="reel-left">◎</div>
            <div class="tape-readout"><div id="tape-status">READY TO RECORD</div><div id="tape-timer">00:00.0</div></div>
            <div class="reel" id="reel-right">◎</div>
          </div>
          <div class="tape-actions">
            <button id="btn-record" class="btn btn-record">● REC</button>
            <button id="btn-stop-rec" class="btn btn-secondary" disabled>■ STOP &amp; SAVE</button>
          </div>
          <p id="tape-subnote" class="mini-note">Free bonus recorder included! Tap REC to try it!</p>
        </div>

        <div class="module unlockable" data-requires="vis_scope">
          <div class="module-head"><h2>📈 Live Oscilloscope</h2><span class="tag-mod">VISUAL</span></div>
          <canvas id="scope-canvas" width="280" height="96"></canvas>
          <div class="lock-overlay"><div>🔒</div><strong>Live Oscilloscope</strong><button class="btn btn-unlock" data-buy="vis_scope">Unlock (45 🪙)</button></div>
        </div>
      </div>

      <div class="wb-section" id="wb-presets">
        <div class="module">
          <div class="module-head"><h2>🎛️ Sounds &amp; Tricks</h2></div>
          <div class="preset-actions">
            <button id="btn-randomize" class="btn btn-secondary">🎲 Surprise (🔒75🪙)</button>
            <button id="btn-save-preset" class="btn btn-secondary">💾 Save (🔒85🪙)</button>
          </div>
          <div id="presets-list" class="presets-list"></div>
        </div>
      </div>
    </main>

    <div id="rack808-mount"></div>

    <div id="goblin-mount">
      <div id="mono101-mount"></div>
      <div id="gnasher-mount"></div>
      <div id="guitar-mount"></div>
      <div id="lpg-mount"></div>
      <div id="flute-mount"></div>
      <div id="abdeck-mount"></div>
    </div>

    <section class="play-deck">
      <div id="tracks-mount"></div>
      <div class="deck-tabs">
        <button class="deck-tab active" data-tab="piano">🎹 Keys</button>
        <button class="deck-tab" data-tab="chords" id="tab-chords">✨ Chords 🔒</button>
        <button class="deck-tab" data-tab="seq" id="tab-seq">🔁 Loop 🔒</button>
        <div class="octave-wrap">
          <button id="oct-down" class="btn btn-tiny">−</button>
          <span>Oct <strong id="oct-val">3</strong></span>
          <button id="oct-up" class="btn btn-tiny">+</button>
        </div>
      </div>
      <div class="deck-panel active" id="panel-piano"><div id="piano-keys" class="piano-keys"></div></div>
      <div class="deck-panel" id="panel-chords">
        <div id="chords-locked" class="panel-locked">🔒 Unlock <strong>Chord Pads</strong> (50 🪙) for instant one-finger chords!<button class="btn btn-unlock" data-buy="mode_chords">Unlock (50 🪙)</button></div>
        <div id="chord-pads-grid" class="chord-pads-grid hidden"></div>
      </div>
      <div class="deck-panel" id="panel-seq">
        <div id="seq-locked" class="panel-locked">🔒 Unlock <strong>8-Step Loop Sequencer</strong> (70 🪙) to loop hands-free!<button class="btn btn-unlock" data-buy="mode_seq">Unlock (70 🪙)</button></div>
        <div id="seq-controls" class="hidden">
          <div class="seq-top"><button id="seq-play" class="btn btn-primary">▶ Play</button><label>BPM: <strong id="seq-bpm-val">112</strong> <input type="range" id="seq-bpm" min="60" max="180" value="112" style="width:110px;height:18px;vertical-align:middle;" /></label></div>
          <div id="seq-steps" class="seq-steps"></div>
        </div>
      </div>
    </section>
  </div>

  <div id="tip-sheet" class="tip-sheet hidden">
    <div class="tip-head"><span class="tip-title" id="tip-title">Control</span><button id="tip-close" class="btn btn-tiny">✕</button></div>
    <div id="tip-t1"></div>
    <div id="tip-t2" class="tip-tier2 hidden"></div>
    <div id="tip-t3" class="tip-tier3 hidden"></div>
    <div id="tip-footer" class="tip-footer"></div>
  </div>

  <div id="toast" class="toast hidden"></div>

  <div id="modal-shop" class="modal hidden">
    <div class="modal-card">
      <div class="modal-head"><h2>🛒 Grimble's Shop</h2><div style="display:flex;gap:8px;align-items:center;"><span class="coin-pill">🪙 <span id="shop-coins">20</span></span><button class="btn btn-tiny" data-close="modal-shop">✕</button></div></div>
      <div class="shop-grimble-box"><span style="font-size:24px;">👺</span><p id="shop-grimble-say" style="margin:0;">"Totally legitimate studio gear — fresh off the truck!"</p></div>
      <div class="shop-tabs">
        <button class="shop-tab active" data-cat="modules">Modules</button>
        <button class="shop-tab" data-cat="learning">Tips &amp; Scope</button>
        <button class="shop-tab" data-cat="tools">Modes &amp; WAV</button>
        <button class="shop-tab" data-cat="bends">⚡ Circuit Bends</button>
        <button class="shop-tab" data-cat="skins">5 Skins</button>
        <button class="shop-tab" data-cat="mythic">📜 Secret</button>
      </div>
      <div id="shop-grid" class="shop-grid"></div>
    </div>
  </div>

  <div id="modal-quests" class="modal hidden">
    <div class="modal-card">
      <div class="modal-head"><h2>📜 Sound Quests</h2><button class="btn btn-tiny" data-close="modal-quests">✕</button></div>
      <div id="quests-list" class="quests-list"></div>
    </div>
  </div>

  <div id="modal-blueprints" class="modal hidden">
    <div class="modal-card">
      <div class="modal-head"><h2>📜 SUPER SECRET HARDWARE BLUEPRINTS</h2><button class="btn btn-tiny" data-close="modal-blueprints">✕</button></div>
      <p><strong>CONGRATS, MASTER GOBLIN!</strong> Phase 2 DIY Hardware &amp; Kickstarter Limited Edition preview:</p>
      <ul>
        <li><strong>Brain:</strong> Raspberry Pi Zero 2 W / Pi 4 (or Teensy / Daisy Seed for bare-metal Rust DSP)</li>
        <li><strong>Controls:</strong> 6x Rotary Encoders + 12x Tactile Mechanical Keys</li>
        <li><strong>Screen:</strong> 3.5" IPS Mini Display running KnobGoblin UI + Oscilloscope</li>
        <li><strong>Kickstarter Limited Edition:</strong> Hand-built numbered aluminum/walnut synth for backers!</li>
      </ul>
    </div>
  </div>

  <script>
$dspCommon
$dspMono
$dspBank
$dspGuitar
$dspLpg
$workletLoader
$engine
$drum
$monoEngine
$bankEngine
$guitarEngine
$lpgEngine
$fluteEngine
$abAnalysis
$patch
$recorder
$data
$state
$beta
$controls
$rackUi
$monoUi
$bankUi
$guitarUi
$lpgUi
$fluteUi
$abDeckUi
$tracksUi
$app
  </script>
</body>
</html>
"@

[System.IO.File]::WriteAllText("$root\KnobGoblin-Mobile.html", $html, (New-Object System.Text.UTF8Encoding($false)))
Write-Output "Built $root\KnobGoblin-Mobile.html ($((Get-Item "$root\KnobGoblin-Mobile.html").Length) bytes)"
