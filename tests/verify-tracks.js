/* node tests/verify-tracks.js */
'use strict';
const assert = require('assert');
const { TrackRecorder } = require('../src/audio/track-recorder.js');

function rig() {
  const ctx = { currentTime: 0 };
  const holds = new Set();
  let listener = null;
  const clock = {
    tick: 0,
    nextStepTime: 0,
    stepDuration: () => 0.125,
    subscribe: (fn) => (listener = fn),
    setHold: (id, on) => (on ? holds.add(id) : holds.delete(id)),
  };
  const log = [];
  const rec = new TrackRecorder({
    clock,
    getContext: () => ctx,
    play: {
      noteOn: (e) => log.push(['on', e.track, e.note, e.target]),
      noteOff: (e) => log.push(['off', e.track, e.note]),
      param: (e) => log.push(['param', e.key, e.value]),
    },
  });
  // run the clock up to `steps`, firing playback timers immediately
  const run = (steps) => {
    const real = global.setTimeout;
    let queue = [];
    global.setTimeout = (fn) => queue.push(fn);
    while (clock.tick < steps) {
      const time = clock.nextStepTime;
      ctx.currentTime = time;
      clock.tick += 1;
      clock.nextStepTime += 0.125;
      listener(clock.tick - 1, time, 0.125);
      queue.splice(0).forEach((fn) => fn());
    }
    global.setTimeout = real;
  };
  return { rec, run, log, holds, clock, ctx };
}

const tests = {
  'first take sets a whole-bar loop and replays on each pass'() {
    const { rec, run, log } = rig();
    rec.record(0);
    run(4);
    rec.noteOn(60, 0.8, 'kg');
    run(8);
    rec.noteOff(60);
    run(20);
    rec.record(0);
    assert.strictEqual(rec.loopSteps, 32);
    assert.strictEqual(log.length, 0);
    run(48);
    assert.deepStrictEqual(log, [['on', 0, 60, 'kg'], ['off', 0, 60]]);
  },
  'second track overdubs inside the same loop'() {
    const { rec, run, log } = rig();
    rec.record(0);
    run(2);
    rec.noteOn(48, 0.8, 'mono');
    rec.noteOff(48);
    rec.record(0);
    assert.strictEqual(rec.loopSteps, 16);
    run(22);
    rec.record(1);
    rec.noteOn(72, 0.8, 'kg');
    run(24);
    rec.noteOff(72);
    rec.record(1);
    log.length = 0;
    run(48);
    assert.deepStrictEqual(log.filter((l) => l[0] === 'on').map((l) => l.slice(1)), [[0, 48, 'mono'], [1, 72, 'kg']]);
  },
  'parameter moves replay, starting from the old value'() {
    const { rec, run, log } = rig();
    rec.record(0);
    run(4);
    rec.param('kg', 'filterCutoff', 500, 2000);
    rec.record(0);
    log.length = 0;
    run(32);
    assert.deepStrictEqual(log, [['param', 'kg.filterCutoff', 2000], ['param', 'kg.filterCutoff', 500]].map((x) => x));
  },
  'moves made by playback are not recorded'() {
    const { rec, run } = rig();
    rec.record(0);
    run(2);
    rec.applying = true;
    rec.param('kg', 'subLevel', 1, 0);
    assert.strictEqual(rec.tracks[0].events.length, 0);
  },
  'stop releases held notes and lets the clock go'() {
    const { rec, run, log, holds } = rig();
    rec.record(0);
    run(1);
    rec.noteOn(60, 0.8, 'kg');
    run(12);
    rec.noteOff(60);
    rec.record(0);
    run(20);
    rec.stop();
    assert.deepStrictEqual(log.map((l) => l[0]), ['on', 'off']);
    assert.strictEqual(holds.size, 0);
  },
  'a note held when the take ends is closed'() {
    const { rec, run } = rig();
    rec.record(0);
    run(3);
    rec.noteOn(64, 0.8, 'kg');
    rec.stop();
    assert.deepStrictEqual(rec.tracks[0].events.map((e) => e.type), ['on', 'off']);
  },
  'waits for the bar line when the clock is already running'() {
    const { rec, run, clock } = rig();
    run(5);
    rec.record(0);
    run(12);
    assert.strictEqual(rec.position(), null);
    run(18);
    assert.strictEqual(rec.origin, 16);
    assert.ok(clock.tick === 18);
  },
  'clearing both tracks resets the loop; state round-trips'() {
    const { rec, run } = rig();
    rec.record(0);
    run(2);
    rec.noteOn(60, 0.8, 'kg');
    rec.noteOff(60);
    rec.stop();
    const copy = rig().rec;
    copy.importState(JSON.parse(JSON.stringify(rec.exportState())));
    assert.strictEqual(copy.loopSteps, 16);
    assert.strictEqual(copy.tracks[0].events.length, 2);
    copy.clear(0);
    assert.strictEqual(copy.loopSteps, 0);
  },
};

let passed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    console.log(`FAIL  ${name}\n      ${err.message}`);
  }
}
console.log(`\n${passed}/${Object.keys(tests).length} passed`);
process.exit(passed === Object.keys(tests).length ? 0 : 1);
