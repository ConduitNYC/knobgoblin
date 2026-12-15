/**
 * Run: node tests/verify-dsp-kernels.js
 * Pure maths checks for the Goblin-101 and Gnasher Bank kernels. No packages,
 * no Web Audio: the kernels are plain JS, exactly as they run in the AudioWorklet.
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const { common } = require('../src/audio/dsp/dsp-common.js');
const { Mono101Kernel, defineMono101Kernel } = require('../src/audio/dsp/mono101-kernel.js');
const { FilterBankKernel, defineFilterBankKernel } = require('../src/audio/dsp/filterbank-kernel.js');
const { defineDspCommon } = require('../src/audio/dsp/dsp-common.js');

const SR = 48000;
const cents = (a, b) => 1200 * Math.log2(a / b);

/* ---------------- helpers ---------------- */
function render(kernel, seconds, opts = {}) {
  const n = Math.round(seconds * SR);
  const out = new Float32Array(n);
  const env = opts.env ? new Float32Array(n) : null;
  const block = 128;
  for (let i = 0; i < n; i += block) {
    const len = Math.min(block, n - i);
    const o = out.subarray(i, i + len);
    kernel.process(o, len, opts.mods, env && env.subarray(i, i + len));
  }
  return { out, env };
}

function renderBank(kernel, input, opts = {}) {
  const n = input.length;
  const out = new Float32Array(n);
  const follow = new Float32Array(n);
  for (let i = 0; i < n; i += 128) {
    const len = Math.min(128, n - i);
    kernel.process(input.subarray(i, i + len), out.subarray(i, i + len), len, opts.mods, follow.subarray(i, i + len));
  }
  return { out, follow };
}

/** Frequency from upward zero crossings (linear interpolation), after a DC removal. */
function measureFreq(buf, from = 0) {
  const x = buf.subarray(from);
  let mean = 0;
  for (let i = 0; i < x.length; i++) mean += x[i];
  mean /= x.length;
  let first = -1;
  let last = -1;
  let count = 0;
  for (let i = 1; i < x.length; i++) {
    const a = x[i - 1] - mean;
    const b = x[i] - mean;
    if (a < 0 && b >= 0) {
      const t = i - 1 + a / (a - b);
      if (first < 0) first = t;
      else count++;
      last = t;
    }
  }
  assert(count > 4, 'signal does not oscillate');
  return (count * SR) / (last - first);
}

const rms = (buf, from = 0) => {
  let s = 0;
  for (let i = from; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / (buf.length - from));
};
const db = (r) => 20 * Math.log10(r);

function openVoice(k) {
  // filter wide open and static, VCA follows the gate
  [['cutoff', 1], ['res', 0], ['envMod', 0], ['kybd', 0], ['vcaMode', 1], ['saw', 0], ['sub', 0]]
    .forEach(([id, v]) => k.setParam(id, v));
}

function selfOscVoice(k, hz) {
  openVoice(k);
  k.setParam('cutoff', common.hzToNorm(hz));
  k.setParam('res', 1);
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

/* ---------------- loading ---------------- */
test('kernels are self-contained: their source runs in a bare scope (as in the worklet)', () => {
  ['src/audio/dsp/dsp-common.js', 'src/audio/dsp/mono101-kernel.js', 'src/audio/dsp/filterbank-kernel.js']
    .forEach((f) => assert(!/\b(document|window\.|AudioContext)\b/.test(read(f).replace(/typeof window/g, '')), `${f} touches the browser`));
  const scope = {};
  const src = [defineDspCommon, defineMono101Kernel, defineFilterBankKernel]
    .map((fn) => `(${fn.toString()})(globalThis);`).join('\n');
  vm.runInNewContext(src, scope);
  const k = new scope.KGDSP.Mono101Kernel(SR);
  k.noteOn(60);
  const out = new Float32Array(256);
  k.process(out, 256);
  assert(out.some((v) => v !== 0), 'kernel made sound in a bare scope');
  assert(new scope.KGDSP.FilterBankKernel(SR));
});

test('param specs: clamp, step, exp taper round-trip', () => {
  const k = new Mono101Kernel(SR);
  assert(k.setParam('res', 7));
  assert.strictEqual(k.p.res, 1);
  k.setParam('range', 2.4);
  assert.strictEqual(k.p.range, 2);
  assert.strictEqual(k.setParam('nope', 1), false);
  assert.strictEqual(k.setParam('cutoff', NaN), false);
  const spec = Mono101Kernel.SPECS.attack;
  [0.0015, 0.01, 0.5, 4].forEach((v) => assert(Math.abs(common.fromNorm(spec, common.toNorm(spec, v)) - v) < 1e-9));
});

/* ---------------- VCO ---------------- */
[[0, 220], [1, 440], [2, 880], [3, 1760]].forEach(([range, hz]) => {
  test(`VCO pitch is within 1 cent: A4 on range ${["16'", "8'", "4'", "2'"][range]} = ${hz} Hz`, () => {
    const k = new Mono101Kernel(SR);
    openVoice(k);
    k.setParam('saw', 1);
    k.setParam('range', range);
    k.noteOn(69);
    const { out } = render(k, 1);
    const f = measureFreq(out, 2400);
    assert(Math.abs(cents(f, hz)) < 1, `${f.toFixed(3)} Hz`);
  });
});

test('pulse wave tracks pitch and its width moves with PW', () => {
  const k = new Mono101Kernel(SR);
  openVoice(k);
  k.setParam('pulse', 1);
  k.setParam('pwSource', 1);
  k.noteOn(57);
  const duty = (pw) => {
    k.setParam('pw', pw);
    const { out } = render(k, 0.5);
    let hi = 0;
    for (let i = 4800; i < out.length; i++) if (out[i] > 0) hi++;
    return hi / (out.length - 4800);
  };
  const f = measureFreq(render(k, 0.5).out, 2400);
  assert(Math.abs(cents(f, 220)) < 1, `${f} Hz`);
  assert(Math.abs(duty(0) - 0.5) < 0.03, 'pw 0 = square');
  assert(Math.abs(duty(1) - 0.05) < 0.03, 'pw 1 = thin pulse');
});

[[0, 220], [1, 110], [2, 110]].forEach(([mode, hz]) => {
  test(`sub oscillator mode ${mode} sits at ${hz} Hz under A4`, () => {
    const k = new Mono101Kernel(SR);
    openVoice(k);
    k.setParam('sub', 1);
    k.setParam('subMode', mode);
    k.noteOn(69);
    const { out } = render(k, 1);
    const f = measureFreq(out, 2400);
    assert(Math.abs(cents(f, hz)) < 1, `${f} Hz`);
  });
});

/* ---------------- VCF ---------------- */
[250, 1000, 4000].forEach((hz) => {
  test(`VCF self-oscillates at the cutoff (${hz} Hz, within 3%)`, () => {
    const k = new Mono101Kernel(SR);
    selfOscVoice(k, hz);
    k.noteOn(60);
    const { out } = render(k, 1);
    const f = measureFreq(out, SR / 2);
    assert(Math.abs(f / hz - 1) < 0.03, `${f.toFixed(1)} Hz`);
    assert(rms(out, SR / 2) > 0.05, 'audible');
  });
});

test('keyboard follow 100% moves the filter one octave per octave', () => {
  const freqAt = (note) => {
    const k = new Mono101Kernel(SR);
    selfOscVoice(k, 500);
    k.setParam('kybd', 1);
    k.noteOn(note);
    return measureFreq(render(k, 1).out, SR / 2);
  };
  const ratio = freqAt(72) / freqAt(60);
  assert(Math.abs(ratio / 2 - 1) < 0.03, `ratio ${ratio}`);
});

test('VCF low-pass: closing the cutoff darkens a saw by > 20 dB above it', () => {
  const k = new Mono101Kernel(SR);
  openVoice(k);
  k.setParam('saw', 1);
  k.noteOn(81); // 880 Hz
  const open = rms(render(k, 0.5).out, 4800);
  k.setParam('cutoff', common.hzToNorm(150));
  const closed = rms(render(k, 0.5).out, 4800);
  assert(db(closed / open) < -20, `${db(closed / open).toFixed(1)} dB`);
});

test('mono101: 10 s of max resonance, drive and noise stays finite, bounded, denormal-free', () => {
  const k = new Mono101Kernel(SR, 5);
  [['saw', 1], ['pulse', 1], ['sub', 1], ['noise', 1], ['res', 1], ['envMod', 1], ['lfoMod', 1],
    ['lfoWave', 2], ['lfoRate', 30], ['vibrato', 1], ['volume', 1], ['pwSource', 0], ['pw', 1]]
    .forEach(([id, v]) => k.setParam(id, v));
  let peak = 0;
  for (let s = 0; s < 10; s++) {
    k.noteOn(s % 2 ? 36 : 96);
    const { out } = render(k, 1, { mods: { cutoff: 3, pitch: 1200 } });
    out.forEach((v) => {
      assert(Number.isFinite(v));
      peak = Math.max(peak, Math.abs(v));
    });
  }
  assert(peak <= 0.9801, `peak ${peak}`);
  k.allOff();
  render(k, 3);
  k.s.forEach((v) => assert(v === 0 || Math.abs(v) > 1e-30, 'no denormal states'));
});

/* ---------------- control ---------------- */
test('portamento reaches the new note in the set glide time', () => {
  const k = new Mono101Kernel(SR);
  openVoice(k);
  k.setParam('porta', 1);
  k.setParam('glide', 0.5);
  k.noteOn(60);
  render(k, 0.1);
  k.noteOn(72);
  render(k, 0.45);
  assert(k.current < 71.88, `already at ${k.current} after 0.45 s`);
  render(k, 0.1);
  assert(k.current >= 71.88, `only at ${k.current} after 0.55 s`);
});

test('auto portamento glides only between overlapping (legato) notes', () => {
  const k = new Mono101Kernel(SR);
  k.setParam('porta', 2);
  k.setParam('glide', 1);
  k.noteOn(60);
  k.noteOff(60);
  render(k, 0.05);
  k.noteOn(72);
  render(k, 0.01);
  assert.strictEqual(k.current, 72, 'detached note jumps');
  k.noteOn(60);
  render(k, 0.01);
  assert(k.current > 60.5, 'legato note glides');
});

test('last-note priority: releasing the top note falls back to the held one', () => {
  const k = new Mono101Kernel(SR);
  k.noteOn(60);
  k.noteOn(67);
  assert.strictEqual(k.target, 67);
  k.noteOff(67);
  assert.strictEqual(k.target, 60);
  assert(k.gate);
  k.noteOff(60);
  assert(!k.gate);
});

test('ADSR: attack, decay and release take the set times', () => {
  const k = new Mono101Kernel(SR);
  [['attack', 0.1], ['decay', 0.2], ['sustain', 0.5], ['release', 0.3]].forEach(([id, v]) => k.setParam(id, v));
  k.noteOn(60);
  const { env } = render(k, 0.5, { env: true });
  const peakAt = env.findIndex((v) => v >= 1) / SR;
  assert(Math.abs(peakAt - 0.1) < 0.002, `attack peak at ${peakAt}`);
  const atDecay = env[Math.round(0.3 * SR)];
  assert(Math.abs(atDecay - 0.5) < 0.006, `decay ${atDecay}`);
  k.noteOff(60);
  const rel = render(k, 0.31, { env: true }).env;
  assert(rel[rel.length - 1] < 0.5 * 0.011, `release left ${rel[rel.length - 1]}`);
});

test('gate mode does not retrigger the envelope on legato notes; gate+trig does', () => {
  ['gate', 'trig'].forEach((mode) => {
    const k = new Mono101Kernel(SR);
    k.setParam('envTrig', mode === 'gate' ? 1 : 0);
    [['attack', 0.01], ['decay', 0.05], ['sustain', 0.2]].forEach(([id, v]) => k.setParam(id, v));
    k.noteOn(60);
    render(k, 0.3);
    k.noteOn(62);
    const { env } = render(k, 0.02, { env: true });
    const max = Math.max(...env);
    if (mode === 'gate') assert(max < 0.21, 'no retrigger');
    else assert(max > 0.9, 'retriggered');
  });
});

test('scheduled notes start on the exact frame', () => {
  const k = new Mono101Kernel(SR);
  k.setParam('vcaMode', 0);
  k.schedule({ type: 'on', note: 60 }, 1000);
  k.schedule({ type: 'off', note: 60 }, 3000);
  const { env } = render(k, 0.1, { env: true });
  assert.strictEqual(env[999], 0);
  assert(env[1000] > 0);
  assert.strictEqual(k.gate, false);
  assert(env[3001] < env[2999]);
});

/* ---------------- Gnasher Bank ---------------- */
const sine = (hz, seconds, amp = 0.1) => {
  const n = Math.round(seconds * SR);
  const b = new Float32Array(n);
  for (let i = 0; i < n; i++) b[i] = amp * Math.sin((2 * Math.PI * hz * i) / SR);
  return b;
};

function cleanBank(params = {}) {
  const k = new FilterBankKernel(SR);
  const base = { drive: 0, envAmt: 0, followAmt: 0, lfoAmt: 0, routing: 0, cut2: 1, res2: 0, mode2: 0, interDrive: 0, res1: 0 };
  Object.entries(Object.assign(base, params)).forEach(([id, v]) => assert(k.setParam(id, v), id));
  return k;
}

test('bank LP and HP modes pass and stop the right sides (24 dB)', () => {
  const gain = (mode, hz) => {
    const k = cleanBank({ mode1: mode, cut1: common.hzToNorm(1000) });
    const input = sine(hz, 0.5);
    const { out } = renderBank(k, input);
    return db(rms(out, 4800) / rms(input, 4800));
  };
  const lpPass = gain(0, 100);
  const lpStop = gain(0, 8000);
  const hpPass = gain(2, 8000);
  const hpStop = gain(2, 100);
  assert(lpStop - lpPass < -40, `LP ${lpPass.toFixed(1)} / ${lpStop.toFixed(1)}`);
  assert(hpStop - hpPass < -40, `HP ${hpPass.toFixed(1)} / ${hpStop.toFixed(1)}`);
});

test('bank band-pass peaks at the cutoff; notch cuts it', () => {
  const at = (mode, hz) => {
    const k = cleanBank({ mode1: mode, cut1: common.hzToNorm(1000), res1: 0.5 });
    const input = sine(hz, 0.4);
    return rms(renderBank(k, input).out, 4800) / rms(input, 4800);
  };
  assert(at(1, 1000) > at(1, 250) * 3, 'BP peak');
  assert(at(3, 1000) < at(3, 250) * 0.2, 'notch dip');
});

[300, 1500].forEach((hz) => {
  test(`bank filter self-oscillates at the cutoff (${hz} Hz, within 3%)`, () => {
    const k = cleanBank({ mode1: 1, cut1: common.hzToNorm(hz), res1: 1 });
    const { out } = renderBank(k, new Float32Array(SR));
    const f = measureFreq(out, SR / 2);
    assert(Math.abs(f / hz - 1) < 0.03, `${f.toFixed(1)} Hz`);
  });
});

test('bank: 10 s of max drive, resonance and inter-stage drive stays finite and bounded', () => {
  [0, 1, 2].forEach((routing) => {
    const k = new FilterBankKernel(SR, 9);
    [['drive', 1], ['res1', 1], ['res2', 1], ['interDrive', 1], ['routing', routing], ['envAmt', 1],
      ['followAmt', -1], ['lfoAmt', 1], ['lfoRate', 20], ['lfoWave', 3], ['output', 1]]
      .forEach(([id, v]) => k.setParam(id, v));
    const rng = new common.Rng(3);
    const input = new Float32Array(10 * SR);
    for (let i = 0; i < input.length; i++) input[i] = rng.next() * (i % 24000 < 12000 ? 1 : 0.01);
    const { out } = renderBank(k, input, { mods: { cut1: 3, cut2: -3, drive: 1 } });
    let peak = 0;
    out.forEach((v) => {
      assert(Number.isFinite(v));
      peak = Math.max(peak, Math.abs(v));
    });
    assert(peak <= 0.9801, `routing ${routing} peak ${peak}`);
  });
});

test('envelope follower opens the ADSR on loud input and lets go in silence', () => {
  const k = cleanBank({ envAmt: 1, envTrig: 0, threshold: 0.2, sustain: 1, release: 0.05 });
  const input = new Float32Array(SR);
  input.set(sine(200, 0.3, 0.8), 0);
  const { follow } = renderBank(k, input);
  assert(follow[Math.round(0.2 * SR)] > 0.3, 'follower up while loud');
  assert(follow[SR - 1] < 0.01, 'follower down in silence');
  assert.strictEqual(k.gate, false);
  assert(k.env.value < 0.01);
});

test('external gate events drive the bank envelope only in gate mode', () => {
  const k = cleanBank({ envTrig: 1, sustain: 1 });
  k.schedule({ type: 'gate', on: true }, 100);
  renderBank(k, new Float32Array(2000));
  assert(k.gate);
  k.setParam('envTrig', 0);
  assert(!k.gate, 'switching mode drops the gate');
});

test('mix 0 is a clean bypass through the output level', () => {
  const k = cleanBank({ mix: 0, output: 0.5, drive: 1 });
  const input = sine(440, 0.1, 0.5);
  const { out } = renderBank(k, input);
  for (let i = 0; i < input.length; i++) assert(Math.abs(out[i] - input[i] * 0.7) < 1e-6);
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
