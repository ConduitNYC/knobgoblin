/**
 * Run: node tests/verify-808-patch.js
 * No packages needed; audio is a small mock AudioContext that records the
 * node graph and can evaluate AudioParam automation at any time.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/* ---------------- mock Web Audio ---------------- */
class Param {
  constructor(value = 0) { this.value = value; this.events = []; }
  _add(type, v, t, extra) {
    this.events.push({ type, v, t, extra });
    this.events.sort((a, b) => a.t - b.t);
    return this;
  }
  setValueAtTime(v, t) { return this._add('set', v, t); }
  linearRampToValueAtTime(v, t) { return this._add('lin', v, t); }
  exponentialRampToValueAtTime(v, t) {
    assert(v > 0, 'exponential ramp target must be > 0');
    return this._add('exp', v, t);
  }
  setTargetAtTime(v, t, tau) { this.value = v; return this._add('target', v, t, tau); }
  cancelScheduledValues(t) { this.events = this.events.filter((e) => e.t < t); return this; }
  valueAt(time) {
    let v = this.value;
    let t = 0;
    for (let i = 0; i < this.events.length; i++) {
      const e = this.events[i];
      if (e.type === 'lin' || e.type === 'exp') {
        if (time >= e.t) { v = e.v; t = e.t; continue; }
        const k = e.t === t ? 1 : Math.max(0, (time - t) / (e.t - t));
        return e.type === 'lin' ? v + (e.v - v) * k : v * Math.pow(e.v / Math.max(1e-9, v), k);
      }
      if (e.t > time) break;
      if (e.type === 'set') { v = e.v; t = e.t; continue; }
      const next = this.events[i + 1];
      const until = next && next.t <= time ? next.t : time;
      v = e.v + (v - e.v) * Math.exp(-(until - e.t) / e.extra);
      t = until;
    }
    return v;
  }
}

class Node_ {
  constructor(ctx, kind, params = {}) {
    this.context = ctx;
    this.kind = kind;
    this.outputs = new Set();
    Object.keys(params).forEach((k) => { this[k] = new Param(params[k]); });
    ctx.nodes.push(this);
  }
  connect(dest) { this.outputs.add(dest); return dest; }
  disconnect(dest) {
    if (dest === undefined) this.outputs.clear();
    else {
      if (!this.outputs.has(dest)) throw new Error('not connected');
      this.outputs.delete(dest);
    }
  }
  start(t = 0) { this.startedAt = t; }
  stop(t = 0) { this.stopAt = t; }
}

class MockContext {
  constructor() {
    this.currentTime = 0;
    this.sampleRate = 8000;
    this.state = 'running';
    this.nodes = [];
    this.meter = 0;
    this.destination = new Node_(this, 'destination');
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  createGain() { return new Node_(this, 'gain', { gain: 1 }); }
  createOscillator() { return new Node_(this, 'osc', { frequency: 440, detune: 0 }); }
  createBufferSource() { return new Node_(this, 'buffer', { playbackRate: 1 }); }
  createConstantSource() { return new Node_(this, 'constant', { offset: 1 }); }
  createBiquadFilter() { return new Node_(this, 'biquad', { frequency: 350, Q: 1, gain: 0 }); }
  createWaveShaper() { return new Node_(this, 'shaper'); }
  createDelay() { return new Node_(this, 'delay', { delayTime: 0 }); }
  createDynamicsCompressor() {
    return new Node_(this, 'compressor', { threshold: -24, knee: 30, ratio: 12, attack: 0.003, release: 0.25 });
  }
  createAnalyser() {
    const a = new Node_(this, 'analyser');
    a.getFloatTimeDomainData = (buf) => buf.fill(this.meter);
    return a;
  }
  createScriptProcessor() { return new Node_(this, 'script'); }
  createBuffer(ch, len) {
    const data = new Float32Array(len);
    return { getChannelData: () => data };
  }
  advance(t) {
    this.currentTime = t;
    this.nodes.forEach((n) => {
      if (n.stopAt !== undefined && n.stopAt <= t && !n.ended) {
        n.ended = true;
        if (n.onended) n.onended();
      }
    });
  }
}

function reaches(from, to, seen = new Set()) {
  if (from === to) return true;
  if (!from.outputs || seen.has(from)) return false;
  seen.add(from);
  return Array.from(from.outputs).some((n) => reaches(n, to, seen));
}

/* ---------------- loading ---------------- */
const { Drum808Engine, LookaheadClock } = require('../src/audio/808-engine.js');
const { PatchBay } = require('../src/audio/patch-bay.js');

function loadBrowser(files, extra = {}) {
  const store = new Map();
  const sandbox = Object.assign({
    AudioContext: MockContext,
    Blob,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
  }, extra);
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  files.forEach((f) => vm.runInContext(read(f), sandbox, { filename: f }));
  return { KG: sandbox.KnobGoblin, store, sandbox };
}

function drumRig(bpm = 120, swing = 0) {
  const ctx = new MockContext();
  const clock = new LookaheadClock({ getContext: () => ctx, bpm, swing });
  const engine = new Drum808Engine({ clock });
  engine.init(ctx);
  return { ctx, clock, engine };
}

function run(ctx, clock, seconds, stepSize = 0.025) {
  const end = ctx.currentTime + seconds;
  while (ctx.currentTime < end) {
    ctx.advance(ctx.currentTime + stepSize);
    clock.pump();
  }
}

const clearPattern = (engine) =>
  Drum808Engine.VOICES.forEach((v) => engine.pattern[v].fill(0));

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------------- 1. zero UI dependencies ---------------- */
test('808-engine.js and patch-bay.js load in Node with no DOM', () => {
  ['src/audio/808-engine.js', 'src/audio/patch-bay.js'].forEach((f) => {
    assert(!/\bdocument\b/.test(read(f)), `${f} mentions document`);
    const sandbox = { module: { exports: {} } }; // no window, no DOM at all
    vm.runInNewContext(read(f), sandbox, { filename: f });
    assert(Object.keys(sandbox.module.exports).length > 0);
  });
  assert.strictEqual(typeof Drum808Engine, 'function');
  assert.strictEqual(typeof PatchBay, 'function');
});

/* ---------------- 2. hat choke ---------------- */
[60, 180].forEach((bpm) => {
  test(`CH chokes OH and fires onChoke at ${bpm} BPM (sequenced)`, () => {
    const { ctx, clock, engine } = drumRig(bpm, 0);
    clearPattern(engine);
    engine.pattern.OH[0] = 1;
    engine.pattern.CH[1] = 1;
    const chokes = [];
    const hits = [];
    engine.onChoke = (t) => chokes.push(t);
    engine.onHit = (v, t) => hits.push({ v, t });
    clock.setDrums(true);
    run(ctx, clock, 0.6);
    clock.stop();
    const oh = hits.find((h) => h.v === 'OH');
    const ch = hits.find((h) => h.v === 'CH');
    assert(near(ch.t - oh.t, 60 / bpm / 4));
    assert.strictEqual(chokes.length, 1);
    assert(near(chokes[0], ch.t));
    const g = engine.ohVca.gain;
    assert(g.valueAt(ch.t - 0.002) > 0.003, 'open hat still ringing just before');
    assert(g.valueAt(ch.t + 0.005) <= 0.00011, 'silent 5ms after the closed hat');
    assert(g.valueAt(ch.t + 0.1) <= 0.00011, 'stays silent');
  });

  test(`CH chokes a live OH at ${bpm} BPM, including a CH queued ahead`, () => {
    const { ctx, engine } = drumRig(bpm);
    const step = 60 / bpm / 4;
    let chokes = 0;
    engine.onChoke = () => chokes++;
    ctx.advance(1);
    engine.trigger('CH', 0.8, 1 + step); // queued by the sequencer first
    engine.trigger('OH', 0.8, 1); // then the player taps OH
    assert.strictEqual(chokes, 1);
    assert(engine.ohVca.gain.valueAt(1 + step * 0.5) > 0.02);
    assert(engine.ohVca.gain.valueAt(1 + step + 0.005) <= 0.00011);
    ctx.advance(3);
    engine.trigger('CH', 0.8, 3);
    assert.strictEqual(chokes, 1, 'nothing left to choke');
  });
});

test('OH and CH on the same step: the closed hat wins', () => {
  const { ctx, clock, engine } = drumRig(120);
  clearPattern(engine);
  engine.pattern.OH[0] = 1;
  engine.pattern.CH[0] = 1;
  clock.setDrums(true);
  run(ctx, clock, 0.2);
  clock.stop();
  assert(engine.ohVca.gain.valueAt(0.05 + 0.006) <= 0.00011);
});

/* ---------------- 3. clock ---------------- */
test('lookahead clock: exact, non-overlapping timestamps, 60-180 BPM x 0-65% swing', () => {
  [60, 93, 120, 180].forEach((bpm) => {
    [0, 33, 65].forEach((swing) => {
      const ctx = new MockContext();
      const clock = new LookaheadClock({ getContext: () => ctx, bpm, swing });
      const steps = [];
      const notes = [];
      clock.subscribe((tick, time) => steps.push({ tick, time, now: ctx.currentTime }));
      clock.onSynthStep = (index, time) => notes.push({ index, time });
      clock.setSynthLoop(true);
      clock.setDrums(true);
      // uneven wake-ups, like a busy main thread
      for (let i = 0; steps.length < 68; i++) {
        ctx.advance(ctx.currentTime + [0.011, 0.025, 0.07, 0.04][i % 4]);
        clock.pump();
      }
      clock.stop();
      const dur = 60 / bpm / 4;
      const t0 = steps[0].time;
      steps.forEach((s, i) => {
        assert.strictEqual(s.tick, i);
        const swung = i % 2 ? (swing / 100) * dur * 0.5 : 0;
        assert(near(s.time, t0 + i * dur + swung), `${bpm}/${swing} step ${i} jitter`);
        assert(s.time >= s.now - 1e-9, 'never scheduled in the past');
        if (i) assert(s.time - steps[i - 1].time >= dur * 0.67, 'steps must not overlap');
      });
      notes.forEach((n, i) => {
        assert.strictEqual(n.index, i % 8);
        assert(near(n.time, steps[i * 2].time), 'melody locked to every 2nd step');
      });
    });
  });
});

test('limits are clamped and drums/loop toggle independently while staying in phase', () => {
  const ctx = new MockContext();
  const clock = new LookaheadClock({ getContext: () => ctx });
  assert.strictEqual(clock.setBpm(999), 180);
  assert.strictEqual(clock.setBpm(1), 60);
  assert.strictEqual(clock.setSwing(90), 65);
  clock.setBpm(120);
  clock.setSwing(0);
  const notes = [];
  const steps = [];
  clock.subscribe((tick, time) => steps.push({ tick, time }));
  clock.onSynthStep = (index, time) => notes.push({ index, time });
  clock.setDrums(true);
  run(ctx, clock, 0.8);
  clock.setSynthLoop(true); // joins late
  run(ctx, clock, 1.2);
  notes.forEach((n) => {
    const s = steps.find((x) => near(x.time, n.time));
    assert(s && s.tick % 2 === 0 && n.index === (s.tick / 2) % 8);
  });
  clock.setDrums(false);
  assert(clock.running);
  clock.setSynthLoop(false);
  assert(!clock.running);
});

test('a stalled tab skips missed steps instead of bursting them', () => {
  const ctx = new MockContext();
  const clock = new LookaheadClock({ getContext: () => ctx, bpm: 180 });
  let count = 0;
  clock.subscribe(() => count++);
  clock.setDrums(true);
  const before = count;
  ctx.advance(10);
  clock.pump();
  clock.stop();
  assert(count - before <= 3);
});

test('ratchet schedules 1/32 hats and stops cleanly', async () => {
  const { ctx, clock, engine } = drumRig(120);
  assert.strictEqual(engine.startRatchet('CH'), false, 'locked without the bend');
  engine.ratchetEnabled = true;
  const hits = [];
  engine.onHit = (v, t) => hits.push(t);
  assert.strictEqual(engine.startRatchet('CH', 0.8), true);
  for (let i = 0; i < 12; i++) {
    ctx.advance(ctx.currentTime + 0.025);
    await sleep(26);
  }
  engine.stopRatchet();
  assert(hits.length >= 4);
  hits.slice(1).forEach((t, i) => assert(near(t - hits[i], 60 / 120 / 8)));
  assert(engine.ratchetVca.gain.valueAt(ctx.currentTime + 0.01) <= 0.00011);
  const count = hits.length;
  await sleep(60);
  assert.strictEqual(hits.length, count);
});

test('circuit bends: diode curve, bent pitch and kick decay range', () => {
  const { engine } = drumRig();
  engine.setParam('diodeDrive', 0.7);
  assert(!engine.diodeClipShaper.curve, 'no clipping until owned');
  engine.setDiodeClipEnabled(true);
  const c = engine.diodeClipShaper.curve;
  assert(Math.abs(c[c.length - 1]) > Math.abs(c[0]), 'asymmetric');
  engine.setParam('bentPitch', -12);
  assert.strictEqual(engine.pitchRatio(), 1);
  engine.setBentPitchEnabled(true);
  assert(near(engine.pitchRatio(), 0.5));
  assert(near(engine.hatOscs[0].frequency.value, 205.3 / 2));
  engine.setParam('decay', 9);
  assert.strictEqual(engine.params.decay, 1.45);
  engine.kickDecayMod = () => -5;
  assert.strictEqual(engine.kickDecayAt(0), 0.1);
  engine.kickDecayMod = () => 5;
  assert.strictEqual(engine.kickDecayAt(0), 1.45);
  assert.strictEqual(engine.limiter.threshold.value, -6);
  assert.strictEqual(engine.limiter.ratio.value, 12);
});

/* ---------------- 4. patch bay ---------------- */
function fullRig() {
  const { KG } = loadBrowser(['src/audio/synthEngine.js']);
  const synth = new KG.SynthEngine();
  synth.init();
  const clock = new LookaheadClock({ getContext: () => synth.ctx });
  const drum = new Drum808Engine({ clock });
  drum.init(synth.ctx);
  synth.connectDrumBus(drum.outputNode);
  const state = { jumper: false };
  const bay = new PatchBay({ synth, drum, isUnlocked: () => state.jumper });
  bay.attach();
  return { synth, drum, clock, bay, state, ctx: synth.ctx };
}

test('cable limit 2 -> 6 and Jumper Pack gate', () => {
  const { bay, state } = fullRig();
  assert.strictEqual(bay.connect('env_follow', 'synth_cutoff').reason, 'requires_jumper_pack');
  assert(bay.connect('lfo', 'synth_pitch').ok);
  assert(bay.connect('noise', 'hat_cutoff').ok);
  assert.strictEqual(bay.connect('step_cv', 'master_drive').reason, 'limit');
  assert.strictEqual(bay.connect('lfo', 'synth_pitch').reason, 'duplicate');
  state.jumper = true;
  const duck = bay.connect('env_follow', 'synth_cutoff');
  assert(duck.ok);
  assert.strictEqual(duck.cable.depth, -0.75);
  assert(bay.connect('step_cv', 'master_drive').ok);
  assert(bay.connect('lfo', 'kick_decay').ok);
  assert(bay.connect('noise', 'delay_fb').ok);
  assert.strictEqual(bay.cables.length, 6);
  assert.strictEqual(bay.connect('step_cv', 'synth_pitch').reason, 'limit');
  state.jumper = false;
  assert(bay.enforceLimits());
  assert.strictEqual(bay.cables.length, 2);
  assert(!bay.find('env_follow', 'synth_cutoff'));
});

test('audio-rate feedback cycles are blocked', () => {
  const { bay, drum, state } = fullRig();
  state.jumper = true;
  assert(bay.setFollowerTap('master'));
  assert.strictEqual(bay.connect('env_follow', 'hat_cutoff').reason, 'feedback_cycle');
  assert(bay.setFollowerTap('kick'));
  assert(bay.connect('env_follow', 'hat_cutoff').ok);
  assert.strictEqual(bay.setFollowerTap('master'), false, 'cannot switch into a loop');
  assert.strictEqual(bay.tap, 'kick');
  assert(!drum.masterTap.outputs.has(bay.envIn));
});

test('delay feedback is the permitted loop and is clamped to <= 0.85', () => {
  const { bay, synth, state } = fullRig();
  state.jumper = true;
  // pretend the follower listened to the echo: only the delay_fb route may loop
  bay.feedsSources = (to) => (to === 'delay_fb' || to === 'synth_pitch' ? ['env_follow'] : []);
  assert.strictEqual(bay.connect('env_follow', 'synth_pitch').reason, 'feedback_cycle');
  assert(bay.connect('env_follow', 'delay_fb', 1).ok);
  assert(bay.connect('lfo', 'delay_fb', 1).ok);
  assert(bay.find('lfo', 'delay_fb').node.outputs.has(bay.delaySum));
  assert(!bay.find('lfo', 'delay_fb').node.outputs.has(synth.delayFeedback.gain));
  const [clampNode] = Array.from(bay.delaySum.outputs);
  assert.strictEqual(Math.max(...clampNode.curve), 1);
  assert.strictEqual(Math.min(...clampNode.curve), -1);
  assert(clampNode.outputs.has(bay.delayScale));
  assert(bay.delayScale.outputs.has(synth.delayFeedback.gain));
  assert(synth.delayFeedback.gain.value + bay.delayScale.gain.value <= 0.85 + 1e-9);
});

test('connect/disconnect during playback ramps and leaves no orphan nodes', async () => {
  const { bay, synth, clock, ctx, state } = fullRig();
  state.jumper = true;
  clock.setDrums(true);
  synth.noteOn(60);
  const fanOut = () => Object.values(bay.sourceNodes).map((n) => n.outputs.size);
  const baseline = fanOut();
  for (let round = 0; round < 3; round++) {
    ['lfo', 'env_follow', 'step_cv', 'noise'].forEach((from, i) => {
      const to = ['synth_cutoff', 'synth_pitch', 'hat_cutoff', 'master_drive'][i];
      assert(bay.connect(from, to).ok);
    });
    const c = bay.cables[0];
    assert.strictEqual(c.node.gain.valueAt(ctx.currentTime), 0, 'starts silent');
    assert(near(c.node.gain.valueAt(ctx.currentTime + 0.01), c.depth * 3200, 1e-6), '10ms ramp');
    const nodes = bay.cables.map((x) => x.node);
    bay.disconnectAll();
    assert(near(nodes[0].gain.valueAt(ctx.currentTime + 0.01), 0, 1e-6), 'ramps down');
    assert(nodes[0].outputs.size > 0, 'still connected during the fade');
    await sleep(30);
    nodes.forEach((n) => assert.strictEqual(n.outputs.size, 0, 'no orphan gain nodes'));
    assert.deepStrictEqual(fanOut(), baseline, 'sources back to where they started');
    run(ctx, clock, 0.1);
  }
  clock.stop();
});

test('filter gets an audible base while patched, and state round-trips', () => {
  const { bay, synth, ctx, state } = fullRig();
  state.jumper = true;
  assert.strictEqual(synth.filterNode.frequency.value, 20000);
  bay.connect('env_follow', 'synth_cutoff', -0.4);
  assert.strictEqual(synth.filterNode.frequency.value, 2800);
  ctx.meter = 0.8;
  let ducks = 0;
  bay.onDuck = () => ducks++;
  assert.strictEqual(bay.sample().ducking, true);
  assert.strictEqual(ducks, 1);
  const saved = JSON.parse(JSON.stringify(bay.exportState()));
  bay.disconnectAll();
  assert.strictEqual(synth.filterNode.frequency.value, 20000);
  bay.importState(saved);
  assert.deepStrictEqual(bay.exportState(), saved);
});

test('cables patched before audio exists are wired on attach', () => {
  const { KG } = loadBrowser(['src/audio/synthEngine.js']);
  const synth = new KG.SynthEngine();
  const drum = new Drum808Engine({});
  const bay = new PatchBay({ synth, drum });
  assert(bay.connect('lfo', 'synth_pitch').ok);
  assert.strictEqual(synth.ctx, null, 'patching alone must not create audio');
  synth.init();
  drum.init(synth.ctx);
  bay.attach();
  assert(bay.cables[0].node.outputs.has(synth.pitchModBus));
});

/* ---------------- 5. shop, quests, save ---------------- */
test('4 circuit bends and 4 quests work and persist', () => {
  const { KG, store } = loadBrowser(['src/game/gameData.js', 'src/game/gameState.js']);
  const game = new KG.GameState();
  const bends = KG.SHOP_ITEMS.filter((i) => i.category === 'bends');
  assert.deepStrictEqual(
    Array.from(bends, (b) => `${b.id}:${b.price}`),
    ['bend_ratchet:55', 'bend_diode:65', 'bend_pitch:75', 'bend_jumper:90']
  );
  assert.strictEqual(game.buyItem('bend_jumper').reason, 'broke');
  game.state.coins = 1000;
  bends.forEach((b) => assert(game.buyItem(b.id).ok && game.has(b.id)));
  assert.strictEqual(game.state.coins, 1000 - 285);

  [['q_808_choke', 30, 35], ['q_808_patch', 35, 40], ['q_808_sidechain', 55, 65], ['q_808_tape_loop', 50, 60]]
    .forEach(([id, coins, xp]) => {
      const res = game.advanceQuest(id, 1);
      assert.strictEqual(res.completed.reward, coins);
      assert.strictEqual(res.completed.xp, xp);
      assert.strictEqual(game.advanceQuest(id, 1), null, 'pays once');
    });

  game.state.coins = 0;
  for (let i = 0; i < 16; i++) game.recordDrumPadHit();
  assert.strictEqual(game.state.coins, 2);

  const rig = drumRig();
  rig.engine.cycleStep('CB', 3);
  game.state.drum808 = rig.engine.exportState();
  game.state.patchCables = [{ from: 'lfo', to: 'synth_pitch', depth: 0.5 }];
  game.saveCustomPreset('Beat', { detune: 1 }, { drum808: game.state.drum808, patchCables: game.state.patchCables });
  game.save();

  const again = new KG.GameState();
  assert(again.has('bend_diode'));
  assert(again.state.completedQuests.includes('q_808_tape_loop'));
  assert.strictEqual(again.state.patchCables[0].to, 'synth_pitch');
  assert.strictEqual(again.state.customPresets[0].patchCables.length, 1);
  const restored = drumRig().engine;
  restored.importState(again.state.drum808);
  assert.strictEqual(restored.pattern.CB[3], 1);

  // a save from before this update still loads
  store.set('knobgoblin_save_v01', JSON.stringify({ coins: 7, owned: ['skin_playful', 'mode_seq'] }));
  const old = new KG.GameState();
  assert.strictEqual(old.state.coins, 7);
  assert.strictEqual(old.state.drum808, null);
  assert.strictEqual(old.state.patchCables.length, 0);
});

test('every new tooltip has all three tiers', () => {
  const { KG } = loadBrowser(['src/game/gameData.js']);
  ['drum808', 'drumPads', 'stepStrip', 'patchBay'].forEach((k) => {
    ['title', 'tier1', 'tier2', 'tier3'].forEach((f) => assert(KG.TOOLTIPS[k][f], `${k}.${f}`));
  });
});

/* ---------------- 6. mix bus + recorder ---------------- */
test('synth and 808 sum into the recorder bus and produce a valid WAV', async () => {
  const { synth, drum, ctx } = fullRig();
  assert(reaches(drum.outputNode, synth.mainMixBus));
  assert(reaches(drum.outputNode, synth.masterGain));
  assert(reaches(synth.swapGain, synth.masterGain));
  synth.startRecording();
  assert(synth.masterGain.outputs.has(synth.recorderNode));
  const recorder = synth.recorderNode;
  for (let i = 0; i < 9; i++) {
    const block = new Float32Array(4096).fill(0.25);
    recorder.onaudioprocess({ inputBuffer: { getChannelData: () => block } });
  }
  assert(synth.recordedSeconds() > 4);
  const blob = synth.stopRecording(4);
  assert(!synth.masterGain.outputs.has(recorder));
  assert.strictEqual(blob.type, 'audio/wav');
  const buf = Buffer.from(await blob.arrayBuffer());
  assert.strictEqual(buf.toString('ascii', 0, 4), 'RIFF');
  assert.strictEqual(buf.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.strictEqual(buf.readUInt32LE(24), ctx.sampleRate);
  assert.strictEqual(buf.readUInt32LE(40), 4 * ctx.sampleRate * 2, 'exactly 4 seconds');
  assert.strictEqual(buf.length, 44 + buf.readUInt32LE(40));
  assert(buf.readInt16LE(44) > 0);
});

test('unpatched master chain is transparent; voices release the pitch bus', () => {
  const { synth, ctx } = fullRig();
  const curve = synth.masterDriveShaper.curve;
  const out = (v) => 2 * curve[Math.round(((v / 3 + 1) / 2) * (curve.length - 1))];
  [-1.5, -0.45, 0, 0.45, 1.5].forEach((v) => assert(near(out(v), v, 0.002), `level ${v}`));
  assert.strictEqual(synth.masterDrivePreGain.gain.value, 1);

  const idle = synth.pitchModBus.outputs.size;
  synth.noteOn(60);
  synth.playScheduledNote(64, 0.8, 0.1, 0.2);
  assert.strictEqual(synth.pitchModBus.outputs.size, idle + 6);
  synth.noteOff(60);
  ctx.advance(3);
  assert.strictEqual(synth.pitchModBus.outputs.size, idle);
  assert.strictEqual(synth.scheduledVoices.size, 0);
  assert(!synth.isSounding());
});

/* ---------------- runner ---------------- */
(async () => {
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS  ${t.name}`);
    } catch (err) {
      failed++;
      console.log(`FAIL  ${t.name}\n      ${err.stack.split('\n').slice(0, 4).join('\n      ')}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
