/**
 * Verification tests for Goblin Shredder (guitar-kernel.js, guitar-engine.js,
 * worklet-loader.js kg-guitar processor, and patch-bay.js guitar jacks).
 * Run with: node tests/verify-guitar.js
 */
'use strict';

const assert = require('assert');
const vm = require('vm');
const path = require('path');

const root = path.resolve(__dirname, '..');
require(path.join(root, 'src/audio/dsp/dsp-common.js'));
require(path.join(root, 'src/audio/dsp/mono101-kernel.js'));
require(path.join(root, 'src/audio/dsp/filterbank-kernel.js'));
const { GuitarKernel } = require(path.join(root, 'src/audio/dsp/guitar-kernel.js'));
const { workletSource } = require(path.join(root, 'src/audio/worklet-loader.js'));
const { GuitarEngine } = require(path.join(root, 'src/audio/guitar-engine.js'));
const { PatchBay } = require(path.join(root, 'src/audio/patch-bay.js'));

const SR = 48000;
let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

function rms(buf, from = 0, to = buf.length) {
  let sum = 0;
  for (let i = from; i < to; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, to - from));
}

function peak(buf) {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const a = Math.abs(buf[i]);
    if (a > m) m = a;
  }
  return m;
}

/** Autocorrelation pitch estimator in Hz over a steady window. */
function estimateHz(buf, sr, minHz, maxHz) {
  const minLag = Math.floor(sr / maxHz);
  const maxLag = Math.min(Math.ceil(sr / minHz), Math.floor(buf.length / 2));
  let bestLag = minLag;
  let bestCorr = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let c = 0;
    for (let i = 0; i < buf.length - lag; i++) c += buf[i] * buf[i + lag];
    if (c > bestCorr) {
      bestCorr = c;
      bestLag = lag;
    }
  }
  return sr / bestLag;
}

console.log('Goblin Shredder DSP & Engine verification:');

test('Karplus-Strong pluck rings at accurate pitch (A3 = 220 Hz, E2 = 82.4 Hz)', () => {
  for (const [midi, expectedHz] of [[57, 220], [40, 82.41], [64, 329.63]]) {
    const k = new GuitarKernel(SR, 42);
    k.setParam('synthMix', 0);
    k.setParam('fuzz', 0);
    k.setParam('body', 0);
    k.setParam('filterCut', 0.95);
    k.setParam('decay', 0.9);
    k.pluck(midi, 0.95, 0);
    const out = new Float32Array(SR * 0.4);
    k.process(out, out.length);
    const slice = out.subarray(Math.floor(SR * 0.08), Math.floor(SR * 0.28));
    const hz = estimateHz(slice, SR, expectedHz * 0.7, expectedHz * 1.4);
    const cents = Math.abs(1200 * Math.log2(hz / expectedHz));
    assert(cents < 25, `MIDI ${midi} pitch off: got ${hz.toFixed(1)} Hz vs ${expectedHz} Hz (${cents.toFixed(1)} cents)`);
  }
});

test('Palm mute damps string decay significantly faster than open sustain', () => {
  const run = (palmMute) => {
    const k = new GuitarKernel(SR, 99);
    k.setParam('synthMix', 0);
    k.setParam('fuzz', 0);
    k.setParam('decay', 0.85);
    k.setParam('palmMute', palmMute);
    k.pluck(45, 0.95, 1);
    const out = new Float32Array(SR * 0.5);
    k.process(out, out.length);
    return rms(out, Math.floor(SR * 0.25), out.length);
  };
  const openTail = run(0);
  const mutedTail = run(0.9);
  assert(openTail > mutedTail * 3, `Expected open tail (${openTail}) >> muted tail (${mutedTail})`);
});

test('Hybrid synth layer (+1 OCT) shifts energy up and blends cleanly', () => {
  const k = new GuitarKernel(SR, 7);
  k.setParam('synthMix', 0.95);
  k.setParam('octMode', 2); // +1 OCT
  k.setParam('fuzz', 0);
  k.setParam('filterCut', 0.9);
  k.pluck(57, 0.9, 0); // A3 -> +1 OCT = 440 Hz
  const out = new Float32Array(SR * 0.25);
  k.process(out, out.length);
  assert(rms(out) > 0.05, 'Synth layer produced too little signal');
  const slice = out.subarray(Math.floor(SR * 0.04), Math.floor(SR * 0.2));
  const hz = estimateHz(slice, SR, 350, 520);
  const cents = Math.abs(1200 * Math.log2(hz / 440));
  assert(cents < 30, `Octave synth pitch off: ${hz.toFixed(1)} Hz vs 440 Hz`);
});

test('6-voice polyphonic chord strum stays bounded below ceiling (no NaN/clipping)', () => {
  const k = new GuitarKernel(SR, 123);
  k.setParam('fuzz', 1);
  k.setParam('synthMix', 0.7);
  k.setParam('filterRes', 0.92);
  k.setParam('volume', 1);
  [40, 47, 52, 55, 59, 64].forEach((n, i) => k.schedule({ type: 'pluck', note: n, vel: 1, string: i }, i * 600));
  const out = new Float32Array(SR * 0.5);
  const env = new Float32Array(SR * 0.5);
  k.process(out, out.length, null, env);
  for (let i = 0; i < out.length; i++) {
    assert(Number.isFinite(out[i]), `Non-finite output at sample ${i}`);
    assert(Math.abs(out[i]) < 0.99, `Output exceeded ceiling at sample ${i}: ${out[i]}`);
  }
  assert(peak(env) > 0.2, `Expected envelope follower CV output > 0.2, got ${peak(env)}`);
});

test('Whammy shifts pitch up by +12 semitones', () => {
  const k = new GuitarKernel(SR, 55);
  k.setParam('synthMix', 0);
  k.setParam('fuzz', 0);
  k.setParam('filterCut', 0.95);
  k.setParam('whammy', 12);
  k.pluck(57, 0.95, 0); // 220 Hz * 2 = 440 Hz
  const out = new Float32Array(SR * 0.3);
  k.process(out, out.length);
  const slice = out.subarray(Math.floor(SR * 0.08), Math.floor(SR * 0.24));
  const hz = estimateHz(slice, SR, 350, 520);
  const cents = Math.abs(1200 * Math.log2(hz / 440));
  assert(cents < 30, `Whammy +12st pitch off: ${hz.toFixed(1)} Hz`);
});

test('workletSource registers kg-guitar processor cleanly inside AudioWorkletGlobalScope', () => {
  const registered = {};
  const sandbox = {
    sampleRate: SR,
    currentFrame: 0,
    AudioWorkletProcessor: class {
      constructor() { this.port = { onmessage: null }; }
    },
    registerProcessor(name, cls) { registered[name] = cls; },
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(workletSource(), sandbox);
  assert(typeof registered['kg-guitar'] === 'function', 'kg-guitar processor not registered');
  const proc = new registered['kg-guitar']({ processorOptions: { params: { fuzz: 0.5 } } });
  proc.port.onmessage({ data: { type: 'pluck', note: 52, vel: 0.9, string: 0 } });
  const audio = new Float32Array(128);
  const env = new Float32Array(128);
  const alive = proc.process([], [[audio], [env]], { pitchMod: [0], cutoffMod: [0], fuzzMod: [0] });
  assert.strictEqual(alive, true);
  assert(peak(audio) > 0.01, 'Worklet processor produced silence after pluck');
});

test('GuitarEngine tunings, chord voicings, strum stagger, and export/import', () => {
  const eng = new GuitarEngine();
  assert.deepStrictEqual(eng.stringNotes(), [40, 45, 50, 55, 59, 64]); // STD + OPEN
  eng.setTuning(1); // DROP D
  assert.strictEqual(eng.stringNotes()[0], 38);
  eng.setChord(1); // Em: [0, 2, 2, 0, 0, 0]
  assert.deepStrictEqual(eng.stringNotes(), [38, 47, 52, 55, 59, 64]);
  eng.setParam('fuzz', 0.8);
  eng.setStrumMode(3);
  const snap = eng.exportState();
  const eng2 = new GuitarEngine();
  eng2.importState(snap);
  assert.strictEqual(eng2.tuning, 1);
  assert.strictEqual(eng2.chord, 1);
  assert.strictEqual(eng2.strumMode, 3);
  assert.strictEqual(eng2.params.fuzz, 0.8);
});

test('PatchBay exposes Shredder jacks and blocks Gnasher feedback loops on guitar bus', () => {
  const fakeSynth = { insert: { id: 'guitar' } };
  const bay = new PatchBay({
    synth: fakeSynth,
    drum: {},
    bank: {},
    guitar: {},
    isUnlocked: () => true,
  });
  assert(bay.hasJack('guitar_env'), 'Missing guitar_env source');
  assert(bay.hasJack('guitar_pitch'), 'Missing guitar_pitch destination');
  assert(bay.hasJack('guitar_cutoff'), 'Missing guitar_cutoff destination');
  assert(bay.hasJack('guitar_fuzz'), 'Missing guitar_fuzz destination');

  // Connecting bank_follow -> guitar_cutoff while Gnasher is inserted on guitar must be blocked
  const loopRes = bay.connect('bank_follow', 'guitar_cutoff');
  assert.strictEqual(loopRes.ok, false);
  assert.strictEqual(loopRes.reason, 'feedback_cycle');

  // Connecting lfo -> guitar_pitch is allowed
  const okRes = bay.connect('lfo', 'guitar_pitch', 0.5);
  assert.strictEqual(okRes.ok, true);
});

console.log(`\nAll ${passed} Goblin Shredder tests passed!`);
