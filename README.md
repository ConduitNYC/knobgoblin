# KnobGoblin v0.1

A gamified, learn-by-playing digital synthesizer where twisting knobs, playing notes, and finishing **Sound Quests** earns in-game Synth Coins to spend at **Grimble's Shady Synth Shop**.

## Quick Start
Double-click `index.html` in your browser (Chrome, Edge, or Firefox) — no install or build step required!

## Architecture (Built for Expansion)
- `src/audio/synthEngine.js` — Cleanly isolated Web Audio API subtractive synth engine, live oscilloscope tap, bootleg tape-chew FX, real PCM `.wav` recorder, and Web MIDI hook.
- `src/game/gameData.js` — Tiered tooltips (ELI5 -> Try This -> Nerdy Specs), Shop catalog, 5 Skins, Sound Quests, Presets, and Grimble's dialogue.
- `src/game/gameState.js` — Persistent progression, currency, quests, Free-Jam sandbox toggle, and custom preset storage.
- `src/ui/app.js` — Interactive UI, keyboard/chord-pad/sequencer modes, oscilloscope canvas, scam tape deck gag, and shop modal.
- `styles/main.css` — Core layout + 5 unlockable skins (`playful`, `studio`, `vintage`, `cyberpunk`, `pixel`).

### Goblin-101 mono synth + Gnasher Bank dual filter
Two extra instruments, modelled on a classic single-oscillator mono synth (SH-101 style) and a dual-filter
effect box (Filterbank style). They use original names and artwork only.

- `src/audio/dsp/` — the sound itself as plain per-sample JS with no Web Audio or DOM:
  `dsp-common.js` (PolyBLEP, ADSR, LFO, param specs), `mono101-kernel.js` (VCO + sub + noise into a
  zero-delay 4-pole OTA ladder), `filterbank-kernel.js` (drive into two self-oscillating SVF filters,
  follower / ADSR / LFO). These files are the port target for a future Rust DSP core.
- `src/audio/worklet-loader.js` — ships the kernels' own source into an AudioWorklet as a Blob URL, so it works in
  the single-file mobile build, the Android WebView and iOS. Without AudioWorklet the engines fall back to a simpler
  Web Audio graph and the panel shows a **LITE** badge.
- `src/audio/mono101-engine.js`, `src/audio/filterbank-engine.js` — Web Audio wrappers, arpeggiator,
  100-step sequencer (rests, ties, key transpose), clock-synced LFO and gates. Both run on the 808's lookahead clock.
- `SynthEngine.setInsert()` puts the Gnasher Bank on the KnobGoblin synth, the Goblin-101, the 808 or the master bus.
- `src/audio/patch-bay.js` — new jacks: 101 Env / LFO, Gnasher Follow out; 101 Cutoff / Pitch / PW, Gnasher
  Cutoff / Drive in. Follower loops through the insert are blocked.
- `src/ui/controls.js` (shared knob, fader, switch, phone drawer dock), `src/ui/rack101-ui.js`,
  `src/ui/filterbank-ui.js`, `styles/goblin-racks.css`.
- Shop: **Goblin-101 Mono Synth** (150) and **Gnasher Bank Dual Filter** (160) under Modules; three new quests.
  "Keys play" on the 101 panel chooses which synth the keyboard, chord pads and MIDI play.

## Tests
Node 18+ (no packages):

```bash
node tests/verify-dsp-kernels.js   # pitch, filter tracking, self-oscillation, stability, envelope timing
node tests/verify-101-bank.js      # worklet processors, engines, insert routing, arp/sequencer timing, patch jacks
node tests/verify-808-patch.js     # 808, clock and patch bay
```

## Builds
`build-mobile.ps1` bundles everything into `KnobGoblin-Mobile.html`; `build-apk.ps1` (Android) and
`build-ios-pwa.ps1` (iOS home-screen app) both start from that file.

## Product & Kickstarter Roadmap
1. **v0.1 Prototype (Current):** Playable browser/desktop prototype with modular architecture.
2. **Phase 1 — Desktop App:** Package with **Tauri** (lightweight native app with Rust core). The pure kernels in `src/audio/dsp/` are written to be ported to Rust one function at a time.
3. **Phase 2 — Phone & Tablet:** Touch-friendly mobile build sharing the same UI and engine.
4. **Phase 3 — Commercial Pro & Native Rust Apps:** Paid Desktop & native Rust DSP audio apps to fund ongoing development.
5. **Phase 4 — Kickstarter & Limited-Edition Hardware Synth:** Backer rewards including the **Super Secret Hardware Blueprints** (DIY Raspberry Pi/microcontroller kit) and hand-built, numbered limited-edition physical KnobGoblin synths.

## Recording tracks

Two lanes sit above the keyboard. Press **● 1** or **● 2** and play; press it again to loop the take.
The first take sets the loop length (whole bars, locked to the 808's tempo). Knob, fader and
switch moves made while recording are saved too and replayed. Test: `node tests/verify-tracks.js`.
