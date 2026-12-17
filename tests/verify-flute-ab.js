'use strict';
const assert = require('assert');
const { analyze, delta } = require('../src/audio/ab-analysis.js');
const { FluteEngine } = require('../src/audio/flute-engine.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log('PASS  ' + name);
}
const SR = 48000;
const sine = (hz, amp) => Float32Array.from({ length: SR }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));
const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

test('A/B readings: level, brightness, trim and delta', () => {
  const a = analyze(sine(440, 0.5), SR);
  const b = analyze(sine(880, 0.25), SR);
  near(a.peakDb, -6.02, 0.1);
  near(a.rmsDb, -9.03, 0.1);
  near(a.brightHz, 440, 30);
  const d = delta(a, b);
  near(d.rmsDb, -6.02, 0.1);
  near(d.brightHz, 440, 40);
  near(analyze(sine(880, 0.25), SR, 6.02).rmsDb, a.rmsDb, 0.1);
});

test('silence gives finite readings', () => {
  Object.values(analyze(new Float32Array(100), SR)).forEach((v) => assert.ok(Number.isFinite(v)));
});

test('flute clamps and round-trips settings', () => {
  const f = new FluteEngine();
  f.setParam('breath', 9);
  assert.strictEqual(f.params.breath, 1);
  assert.strictEqual(f.setParam('nope', 1), false);
  const g = new FluteEngine();
  g.importState(f.exportState());
  assert.deepStrictEqual(g.exportState(), f.exportState());
});

console.log(`\n${passed}/3 passed`);
