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

## Product & Kickstarter Roadmap
1. **v0.1 Prototype (Current):** Playable browser/desktop prototype with modular architecture.
2. **Phase 1 — Desktop App:** Package with **Tauri** (lightweight native app with Rust core).
3. **Phase 2 — Phone & Tablet:** Touch-friendly mobile build sharing the same UI and engine.
4. **Phase 3 — Commercial Pro & Native Rust Apps:** Paid Desktop & native Rust DSP audio apps to fund ongoing development.
5. **Phase 4 — Kickstarter & Limited-Edition Hardware Synth:** Backer rewards including the **Super Secret Hardware Blueprints** (DIY Raspberry Pi/microcontroller kit) and hand-built, numbered limited-edition physical KnobGoblin synths.
