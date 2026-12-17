'use strict';
const assert = require('assert');
const { LpgKernel } = require('../src/audio/dsp/lpg-kernel.js');
const { LpgEngine } = require('../src/audio/lpg-engine.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS  ' + name);
}
const SR = 48000;
function render(k, secs) {
  const out = new Float32Array(Math.round(SR * secs));
  k.process(out, out.length);
  return out;
}
const peak = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

test('every mode: silent until struck, bounded, finite, decays away', () => {
  [0, 1, 2].forEach((mode) => {
    const k = new LpgKernel(SR);
    k.setParam('lpgMode', mode);
    assert.ok(peak(render(k, 0.5)) < 1e-6, 'idle drone in mode ' + mode);
    k.strike(1, 110);
    const hit = render(k, 0.2);
    assert.ok(hit.every(Number.isFinite));
    assert.ok(peak(hit) > 0.05 && peak(hit) <= 1, 'peak ' + peak(hit));
    render(k, 5);
    assert.ok(peak(render(k, 0.2)) < 0.01, 'tail in mode ' + mode);
  });
});

test('extreme settings stay finite', () => {
  const k = new LpgKernel(SR);
  Object.entries({ pitch: 440, modRatio: 6, fmIndex: 8, fold: 8, res: 0.85, cutoff: 1, volume: 1, lfoRate: 12, lfoDepth: 1 })
    .forEach(([id, v]) => assert.ok(k.setParam(id, v), id));
  for (let i = 0; i < 16; i++) {
    k.strike(1.5, 4000);
    const out = render(k, 0.05);
    assert.ok(out.every(Number.isFinite) && peak(out) <= 1);
  }
});

test('sequencer strikes on clock steps only while running, and holds the clock', () => {
  const sent = [];
  const holds = [];
  const clock = { subscribe() {}, setHold: (id, on) => holds.push([id, on]) };
  const e = new LpgEngine({ clock, random: () => 0 });
  e.ctx = { currentTime: 0 };
  e.node = { port: { postMessage: (m) => sent.push(m) } };
  for (let t = 0; t < 8; t++) e.scheduleStep(t, t);
  assert.strictEqual(sent.length, 0);
  e.setRunning(true);
  for (let t = 0; t < 8; t++) e.scheduleStep(t, t);
  assert.strictEqual(sent.length, e.steps.filter((s) => s.on).length);
  e.setRunning(false);
  assert.deepStrictEqual(holds, [['lpg', true], ['lpg', false]]);
});

test('state round-trips and bad values are rejected', () => {
  const a = new LpgEngine();
  a.setParam('fold', 5);
  a.mutate();
  const b = new LpgEngine();
  b.importState(JSON.parse(JSON.stringify(a.exportState())));
  assert.deepStrictEqual(b.exportState(), a.exportState());
  assert.strictEqual(b.setParam('nope', 1), false);
});

console.log(`\n${passed}/4 passed`);
