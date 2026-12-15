/**
 * Run: node tests/verify-101-bank.js
 * Goblin-101 + Gnasher Bank engines, AudioWorklet processors, insert routing,
 * arp / sequencer timing and the new patch-bay jacks. No packages: Web Audio
 * and the AudioWorklet global scope are small mocks.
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
// values from the vm sandbox have other prototypes: compare as plain JSON
const same = (a, b, msg) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), msg);

/* ---------------- mock Web Audio ---------------- */
class Param {
  constructor(value = 0) { this.value = value; this.events = []; }
  _add(type, v, t) { this.events.push({ type, v, t }); return this; }
  setValueAtTime(v, t) { return this._add('set', v, t); }
  linearRampToValueAtTime(v, t) { return this._add('lin', v, t); }
  exponentialRampToValueAtTime(v, t) { return this._add('exp', v, t); }
  setTargetAtTime(v, t) { this.value = v; return this._add('target', v, t); }
  cancelScheduledValues() { return this; }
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
  start() {}
  stop() {}
}

class MockContext {
  constructor({ worklet = true } = {}) {
    this.currentTime = 0;
    this.sampleRate = 48000;
    this.state = 'running';
    this.nodes = [];
    this.destination = new Node_(this, 'destination');
    this.modules = [];
    if (worklet) this.audioWorklet = { addModule: (url) => { this.modules.push(url); return Promise.resolve(); } };
  }
  resume() { return Promise.resolve(); }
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
    a.getFloatTimeDomainData = (buf) => buf.fill(0);
    return a;
  }
  createScriptProcessor() { return new Node_(this, 'script'); }
  createBuffer(ch, len) {
    const data = new Float32Array(len);
    return { getChannelData: () => data };
  }
}

const WORKLET_PARAMS = {
  'kg-mono101': ['pitchMod', 'cutoffMod', 'pwMod'],
  'kg-gnasher': ['cut1Mod', 'cut2Mod', 'driveMod'],
};

class MockWorkletNode extends Node_ {
  constructor(ctx, name, options) {
    super(ctx, `worklet:${name}`);
    this.name = name;
    this.options = options;
    this.parameters = new Map(WORKLET_PARAMS[name].map((p) => [p, new Param(0)]));
    this.port = { messages: [], postMessage: (m) => this.port.messages.push(m) };
    this.outputIndex = new Map();
  }
  connect(dest, out = 0) { this.outputIndex.set(dest, out); return super.connect(dest); }
  sent(type) { return this.port.messages.filter((m) => m.type === type); }
}

function reaches(from, to, seen = new Set()) {
  if (from === to) return true;
  if (!from.outputs || seen.has(from)) return false;
  seen.add(from);
  return Array.from(from.outputs).some((n) => reaches(n, to, seen));
}

/* ---------------- loading ---------------- */
const AUDIO_FILES = [
  'src/audio/dsp/dsp-common.js',
  'src/audio/dsp/mono101-kernel.js',
  'src/audio/dsp/filterbank-kernel.js',
  'src/audio/worklet-loader.js',
  'src/audio/synthEngine.js',
  'src/audio/808-engine.js',
  'src/audio/patch-bay.js',
  'src/audio/mono101-engine.js',
  'src/audio/filterbank-engine.js',
];

function loadBrowser(files = AUDIO_FILES, { worklet = true } = {}) {
  const store = new Map();
  const sandbox = {
    AudioContext: function () { return new MockContext({ worklet }); },
    Blob,
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL: () => {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
  };
  if (worklet) sandbox.AudioWorkletNode = MockWorkletNode;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  files.forEach((f) => vm.runInContext(read(f), sandbox, { filename: f }));
  return { KG: sandbox.KnobGoblin, sandbox };
}

/** Full rig: synth + clock + 808 + Goblin-101 + Gnasher + patch bay, all ready. */
async function rig({ worklet = true, bpm = 120 } = {}) {
  const { KG } = loadBrowser(AUDIO_FILES, { worklet });
  const synth = new KG.SynthEngine();
  synth.init();
  const ctx = synth.ctx;
  const clock = new KG.LookaheadClock({ getContext: () => ctx, bpm });
  const drum = new KG.Drum808Engine({ clock });
  drum.init(ctx);
  synth.connectDrumBus(drum.outputNode);
  const mono = new KG.Mono101Engine({ clock });
  const bank = new KG.FilterBankEngine({ clock });
  const state = { jumper: true };
  const bay = new KG.PatchBay({ synth, drum, mono, bank, isUnlocked: () => state.jumper });
  bay.attach();
  await Promise.all([mono.init(ctx), bank.init(ctx)]);
  synth.connectInstrumentBus('mono', mono.outputNode);
  return { KG, synth, ctx, clock, drum, mono, bank, bay, state };
}

function run(ctx, clock, seconds, stepSize = 0.01) {
  const end = ctx.currentTime + seconds;
  while (ctx.currentTime < end - 1e-9) {
    ctx.currentTime += stepSize;
    clock.pump();
  }
}

/* ---------------- fake AudioWorkletGlobalScope ---------------- */
function workletScope(source, sampleRate = 48000) {
  const registry = {};
  class AudioWorkletProcessor {
    constructor() {
      this.port = { onmessage: null, sent: [], postMessage(m) { this.sent.push(m); } };
    }
  }
  const scope = {
    sampleRate,
    currentFrame: 0,
    AudioWorkletProcessor,
    registerProcessor: (name, cls) => { registry[name] = cls; },
  };
  vm.createContext(scope);
  vm.runInContext(source, scope);
  const make = (name, params) => new registry[name]({ processorOptions: { params } });
  const send = (proc, data) => proc.port.onmessage({ data });
  /** Run blocks of 128 frames, advancing currentFrame like the real scope. */
  const blocks = (proc, count, { inputs = [[]], outputs = 1 } = {}) => {
    const out = [];
    for (let b = 0; b < count; b++) {
      const outs = Array.from({ length: outputs }, () => [new Float32Array(128)]);
      const params = {};
      const ins = inputs.map((ch) => ch.map((buf) => buf.subarray(b * 128, b * 128 + 128)));
      proc.process(ins, outs, params);
      out.push(outs);
      scope.currentFrame += 128;
    }
    return out;
  };
  return { registry, scope, make, send, blocks };
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------------- 1. worklet ---------------- */
test('worklet source registers both processors in a bare AudioWorkletGlobalScope', () => {
  const { KG } = loadBrowser();
  const { registry } = workletScope(KG.goblinWorkletSource());
  same(Object.keys(registry).sort(), ['kg-gnasher', 'kg-mono101']);
  same(registry['kg-mono101'].parameterDescriptors.map((d) => d.name), WORKLET_PARAMS['kg-mono101']);
});

test('mono processor: a note timed at t starts on frame round(t * sampleRate)', () => {
  const { KG } = loadBrowser();
  const w = workletScope(KG.goblinWorkletSource());
  const proc = w.make('kg-mono101', { vcaMode: 0, attack: 0.002 });
  w.send(proc, [{ type: 'on', note: 60, time: 300 / 48000 }, { type: 'param', id: 'res', value: 0.1 }]);
  const out = w.blocks(proc, 4, { outputs: 3 });
  const env = Float32Array.from(out.flatMap((o) => Array.from(o[1][0])));
  const audio = Float32Array.from(out.flatMap((o) => Array.from(o[0][0])));
  assert.strictEqual(env[299], 0);
  assert(env[300] > 0, 'envelope opens on frame 300');
  assert(audio.slice(300).some((v) => Math.abs(v) > 0.01), 'audio follows');
  assert.strictEqual(proc.k.p.res, 0.1);
  assert(out[3][2][0].some((v) => v !== 0), 'lfo output runs');
  w.send(proc, { type: 'dispose' });
  assert.strictEqual(proc.process([], [[new Float32Array(128)], [new Float32Array(128)], [new Float32Array(128)]], {}), false);
});

test('gnasher processor filters its input and reports the follower', () => {
  const { KG } = loadBrowser();
  const w = workletScope(KG.goblinWorkletSource());
  const proc = w.make('kg-gnasher', { mix: 1 });
  const input = new Float32Array(128 * 40).map((_, i) => 0.5 * Math.sin(i * 0.05));
  const out = w.blocks(proc, 40, { inputs: [[input]], outputs: 2 });
  const last = out[39];
  assert(last[0][0].some((v) => Math.abs(v) > 0.01), 'audio out');
  assert(last[1][0][127] > 0.1, 'follower tracks the input');
  // no input connected at all is silence, not an error
  const quiet = w.blocks(w.make('kg-gnasher', {}), 2, { inputs: [[]], outputs: 2 });
  assert(quiet[1][0][0].every((v) => Math.abs(v) < 1e-3));
});

/* ---------------- 2. engines ---------------- */
test('Goblin-101 engine builds a 3-output worklet node and wires the patch inputs', async () => {
  const { mono, ctx } = await rig();
  assert(!mono.lite);
  assert.strictEqual(mono.node.name, 'kg-mono101');
  same(mono.node.options.outputChannelCount, [1, 1, 1]);
  assert.strictEqual(mono.node.outputIndex.get(mono.envOut), 1);
  assert.strictEqual(mono.node.outputIndex.get(mono.lfoOut), 2);
  assert(mono.cutoffIn.outputs.has(mono.node.parameters.get('cutoffMod')));
  assert(mono.pitchIn.outputs.has(mono.node.parameters.get('pitchMod')));
  assert.strictEqual(ctx.modules.length, 1, 'one module load shared by both engines');
  assert(mono.setParam('cutoff', 3));
  same(mono.node.sent('param').pop(), { type: 'param', id: 'cutoff', value: 1 });
  assert.strictEqual(mono.setParam('bogus', 1), false);
});

test('without AudioWorklet both engines fall back to a lite Web Audio graph', async () => {
  const { mono, bank, synth } = await rig({ worklet: false });
  assert(mono.lite && bank.lite);
  mono.keyDown(60);
  mono.keyUp(60);
  mono.setParam('cutoff', 0.2);
  bank.setParam('mode1', 2);
  assert.strictEqual(bank.liteNodes.f1.type, 'highpass');
  assert(reaches(mono.outputNode, synth.masterGain));
});

test('Gnasher input passes straight through until its DSP is ready', async () => {
  const { KG } = loadBrowser();
  const synth = new KG.SynthEngine();
  synth.init();
  const bank = new KG.FilterBankEngine({});
  const p = bank.init(synth.ctx);
  assert(reaches(bank.input, bank.output), 'bypass while loading');
  await p;
  assert(!bank.input.outputs.has(bank.pass));
  assert(bank.input.outputs.has(bank.node));
  assert.strictEqual(bank.node.outputIndex.get(bank.followOut), 1);
});

/* ---------------- 3. insert routing ---------------- */
test('insert moves the Gnasher between buses and restores them', async () => {
  const { synth, drum, mono, bank } = await rig();
  const fx = { input: bank.input, output: bank.output };
  const via = (busId) => synth.buses[busId].route.outputs.has(bank.input);
  synth.setInsert('808', fx);
  await sleep(20);
  assert(via('808') && !via('synth') && !via('mono'));
  assert(bank.output.outputs.has(synth.mainMixBus));
  assert(reaches(drum.outputNode, synth.masterGain), '808 still reaches the master');

  synth.setInsert('master', fx);
  await sleep(20);
  assert(via('master') && !via('808'));
  assert(bank.output.outputs.has(synth.masterDrivePreGain));
  assert(synth.buses['808'].route.outputs.has(synth.mainMixBus), '808 restored');

  synth.setInsert('mono', fx);
  synth.setInsert('synth', fx);
  synth.setInsert('808', fx);
  await sleep(20);
  assert(via('808') && !via('synth') && !via('mono') && !via('master'), 'rapid switching settles on the last');

  synth.setInsert('off');
  await sleep(20);
  assert.strictEqual(bank.output.outputs.size, 0);
  Object.values(synth.buses).forEach((b) => assert(b.route.outputs.has(b.dest)));
  assert(reaches(mono.outputNode, synth.masterGain));
});

test('an insert chosen before a bus exists is applied when the bus joins', async () => {
  const { KG } = loadBrowser();
  const synth = new KG.SynthEngine();
  synth.init();
  const bank = new KG.FilterBankEngine({});
  const mono = new KG.Mono101Engine({});
  await Promise.all([bank.init(synth.ctx), mono.init(synth.ctx)]);
  synth.setInsert('mono', { input: bank.input, output: bank.output });
  await sleep(20);
  synth.connectInstrumentBus('mono', mono.outputNode);
  assert(synth.buses.mono.route.outputs.has(bank.input));
  assert(bank.output.outputs.has(synth.mainMixBus));
});

/* ---------------- 4. arp + sequencer ---------------- */
const onsOf = (mono) => mono.node.sent('on').map((m) => ({ note: m.note, time: m.time }));

test('arp up / up-down / down walk the held notes on 16th steps of the shared clock', async () => {
  const { mono, ctx, clock } = await rig({ bpm: 120 });
  const step = 60 / 120 / 4;
  mono.setArp(1);
  mono.keyDown(64);
  assert(clock.running, 'holding a note starts the clock');
  [60, 67].forEach((n) => mono.keyDown(n));
  mono.node.port.messages.length = 0; // steps already in the lookahead saw only the first key
  run(ctx, clock, 0.75);
  const ons = onsOf(mono);
  same(ons.slice(0, 4).map((o) => o.note), [64, 67, 60, 64], 'keeps its place in the up walk as the chord grows');
  for (let i = 1; i < 4; i++) assert(near(ons[i].time - ons[i - 1].time, step, 1e-9));
  const offs = mono.node.sent('off');
  assert(near(offs[0].time - ons[0].time, step * 0.5, 1e-9), 'half-step gate');

  mono.setArp(2);
  mono.setArpOctaves(2);
  same(mono.arpPattern(), [60, 64, 67, 72, 76, 79, 76, 72, 67, 64]);
  mono.setArp(3);
  mono.setArpOctaves(1);
  same(mono.arpPattern(), [67, 64, 60]);

  [64, 60, 67].forEach((n) => mono.keyUp(n));
  run(ctx, clock, 0.2);
  assert(!clock.running, 'releasing every key frees the clock');
  assert(mono.node.sent('allOff').length > 0);
});

test('arp latch keeps playing after the keys are let go; a new chord replaces it', async () => {
  const { mono, clock } = await rig();
  mono.setArp(1);
  mono.setLatch(true);
  [60, 63].forEach((n) => mono.keyDown(n));
  [60, 63].forEach((n) => mono.keyUp(n));
  assert(clock.running);
  same(mono.arpPattern(), [60, 63]);
  mono.keyDown(70);
  same(mono.arpPattern(), [70]);
  mono.setArp(0);
  mono.keyUp(70);
  assert(!clock.running);
});

test('sequencer: record notes, rests and ties, then play them back in time', async () => {
  const { mono, ctx, clock, KG } = await rig({ bpm: 120 });
  const step = 0.125;
  mono.setRecording(true);
  mono.keyDown(60); mono.keyUp(60);
  assert(mono.addRest());
  mono.keyDown(62); mono.keyUp(62);
  assert(mono.addTie());
  mono.keyDown(64); mono.keyUp(64);
  mono.setRecording(false);
  assert.strictEqual(mono.exportState().steps, '60 r 62~ 64');
  mono.node.port.messages.length = 0;

  assert(mono.startSeq());
  assert(clock.running);
  run(ctx, clock, 0.45);
  const msgs = mono.node.port.messages.filter((m) => m.type === 'on' || m.type === 'off');
  const t0 = msgs[0].time;
  const at = (type, note) => msgs.filter((m) => m.type === type && m.note === note).map((m) => +(m.time - t0).toFixed(6));
  same(at('on', 60).slice(0, 1), [0]);
  same(at('off', 60).slice(0, 1), [step / 2]);
  same(at('on', 62).slice(0, 1), [2 * step]);
  same(at('on', 64).slice(0, 1), [3 * step]);
  same(at('off', 62).slice(0, 1), [3 * step], 'tie holds 62 into 64 (legato)');

  assert.strictEqual(mono.keyDown(65), 'transposed');
  run(ctx, clock, 0.5);
  assert(onsOf(mono).some((o) => o.note === 65), 'C -> F transposes 60 up to 65');

  mono.stopSeq();
  assert(!clock.running);
  const saved = JSON.parse(JSON.stringify(mono.exportState()));
  const copy = new KG.Mono101Engine({});
  copy.importState(saved);
  same(copy.exportState(), saved);
});

test('sequencer is capped at 100 steps and the 808 keeps the clock when the seq stops', async () => {
  const { mono, clock } = await rig();
  mono.setRecording(true);
  for (let i = 0; i < 120; i++) mono.keyDown(48 + (i % 12));
  assert.strictEqual(mono.seq.steps.length, 100);
  mono.setRecording(false);
  clock.setDrums(true);
  mono.startSeq();
  mono.stopSeq();
  assert(clock.running, 'drums still running');
  clock.setDrums(false);
  assert(!clock.running);
});

/* ---------------- 5. Gnasher clock features ---------------- */
test('Gnasher: clock gate in GATE mode and LFO sync follow the tempo', async () => {
  const { bank, ctx, clock } = await rig({ bpm: 120 });
  bank.setParam('envTrig', 1);
  bank.setGateTicks(4);
  bank.setLfoSync(3); // 1/4 note per cycle
  clock.setDrums(true);
  run(ctx, clock, 1.02);
  clock.setDrums(false);
  const gates = bank.node.sent('gate');
  const opens = gates.filter((g) => g.on).map((g) => g.time);
  for (let i = 1; i < opens.length; i++) assert(near(opens[i] - opens[i - 1], 0.5, 1e-9), 'one gate per beat');
  assert(near(bank.params.lfoRate, 2, 1e-9), '120 BPM quarter = 2 Hz');
  assert(bank.node.sent('lfoReset').length >= 2);
  bank.setParam('envTrig', 0);
  bank.node.port.messages.length = 0;
  bank.keyGate(true);
  assert.strictEqual(bank.node.sent('gate').length, 0, 'keys only gate in GATE mode');
});

/* ---------------- 6. patch bay ---------------- */
test('new jacks wire to the Goblin-101 and Gnasher inputs with their scales', async () => {
  const { bay, mono, bank } = await rig();
  const a = bay.connect('mono_env', 'bank_cut', 0.5);
  assert(a.ok);
  assert(mono.envOut.outputs.has(a.cable.node));
  assert(a.cable.node.outputs.has(bank.cutIn));
  assert.strictEqual(a.cable.node.gain.events.pop().v, 0.5 * 3);
  const b = bay.connect('lfo', 'mono_pitch', 1);
  assert(b.cable.node.outputs.has(mono.pitchIn));
  assert(reaches(bank.cutIn, bank.node.parameters.get('cut1Mod')));
  assert(reaches(bank.cutIn, bank.node.parameters.get('cut2Mod')));
});

test('follower loops through the insert are blocked, and so is moving into one', async () => {
  const { bay, synth, bank } = await rig();
  const fx = { input: bank.input, output: bank.output };
  synth.setInsert('mono', fx);
  assert.strictEqual(bay.connect('bank_follow', 'mono_cutoff').reason, 'feedback_cycle');
  assert(bay.connect('bank_follow', 'hat_cutoff').ok, '808 is not in the loop while the insert is on the 101');
  assert.strictEqual(bay.canInsert('808'), false);
  assert.strictEqual(bay.canInsert('master'), false);
  assert(bay.canInsert('synth'));
  synth.setInsert('808', fx);
  bay.disconnectAll();
  assert(bay.connect('bank_follow', 'mono_cutoff').ok);
  assert(bay.connect('bank_follow', 'bank_cut').ok, 'the follower listens before the filters: no loop');
});

test('a rig without the new engines refuses their jacks', () => {
  const { KG } = loadBrowser();
  const synth = new KG.SynthEngine();
  const drum = new KG.Drum808Engine({});
  const bay = new KG.PatchBay({ synth, drum, isUnlocked: () => true });
  assert.strictEqual(bay.connect('mono_env', 'synth_cutoff').reason, 'unknown_jack');
  assert.strictEqual(bay.connect('lfo', 'bank_cut').reason, 'unknown_jack');
  assert(bay.connect('lfo', 'synth_cutoff').ok);
});

/* ---------------- 7. game data ---------------- */
test('new tooltips have all tiers; shop items and quests exist; saves start empty', () => {
  const { KG, sandbox } = loadBrowser(['src/game/gameData.js', 'src/game/gameState.js']);
  ['mono101', 'mono101Vco', 'mono101Mixer', 'mono101Vcf', 'mono101Vca', 'mono101Env', 'mono101Mod', 'mono101Glide',
    'mono101Seq', 'gnasher', 'gnasherInput', 'gnasherFilters', 'gnasherRouting', 'gnasherMod', 'gnasherEnv',
    'gnasherLfo', 'gnasherOut'].forEach((k) => {
    ['title', 'tier1', 'tier2', 'tier3'].forEach((f) => assert(KG.TOOLTIPS[k] && KG.TOOLTIPS[k][f], `${k}.${f}`));
  });
  ['rack_101', 'fx_gnasher'].forEach((id) => assert(KG.SHOP_ITEMS.find((i) => i.id === id && i.category === 'modules'), id));
  ['q_101_squelch', 'q_101_arp', 'q_gnasher_follow'].forEach((id) => assert(KG.QUESTS.find((q) => q.id === id), id));
  const game = new KG.GameState();
  assert.strictEqual(game.state.mono101, null);
  assert.strictEqual(game.state.gnasher, null);
  assert(!game.has('rack_101'));
  game.state.freeJam = true;
  assert(game.has('rack_101') && game.has('fx_gnasher'), 'Free-Jam unlocks both');
  assert(sandbox.window === sandbox);
});

test('every UI tooltip key used by the new panels exists', () => {
  const { KG } = loadBrowser(['src/game/gameData.js']);
  ['src/ui/rack101-ui.js', 'src/ui/filterbank-ui.js'].forEach((f) => {
    const src = read(f);
    const keys = new Set();
    src.replace(/this\.section\('[^']*', '([a-zA-Z0-9]+)'/g, (_, k) => keys.add(k));
    src.replace(/'data-tip', '([a-zA-Z0-9]+)'/g, (_, k) => keys.add(k));
    assert(keys.size > 5, `${f} tip keys found`);
    keys.forEach((k) => assert(KG.TOOLTIPS[k], `${f}: ${k}`));
  });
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
      console.log(`FAIL  ${t.name}\n      ${err.message.split("\n").slice(0, 14).join("\n      ")}`);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  process.exit(failed ? 1 : 0);
})();
