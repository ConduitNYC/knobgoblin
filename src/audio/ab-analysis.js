/** Level and brightness measurements for the A/B deck. Pure functions. */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const db = (v) => (v > 1e-6 ? 20 * Math.log10(v) : -120);
  const FFT = 2048;

  /* in-place radix-2 FFT */
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const a = (-2 * Math.PI) / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const c = Math.cos(a * k);
          const s = Math.sin(a * k);
          const x = i + k;
          const y = x + len / 2;
          const tr = re[y] * c - im[y] * s;
          const ti = re[y] * s + im[y] * c;
          re[y] = re[x] - tr;
          im[y] = im[x] - ti;
          re[x] += tr;
          im[x] += ti;
        }
      }
    }
  }

  /** Energy-weighted spectral centroid ("brightness") in Hz; 0 for silence. */
  function centroid(samples, sr) {
    let top = 0;
    let total = 0;
    for (let at = 0; at < samples.length; at += FFT) {
      const re = new Float64Array(FFT);
      const im = new Float64Array(FFT);
      for (let i = 0; i < FFT && at + i < samples.length; i++) {
        re[i] = samples[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
      }
      fft(re, im);
      for (let k = 1; k < FFT / 2; k++) {
        const power = re[k] * re[k] + im[k] * im[k];
        top += power * ((k * sr) / FFT);
        total += power;
      }
    }
    return total > 1e-9 ? top / total : 0;
  }

  /** gainDb is the slot's trim, applied to the level readings. */
  function analyze(samples, sr, gainDb = 0) {
    const g = Math.pow(10, gainDb / 20);
    let peak = 0;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i] * g;
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
    const rms = samples.length ? Math.sqrt(sum / samples.length) : 0;
    return {
      seconds: samples.length / sr,
      peakDb: db(peak),
      rmsDb: db(rms),
      crestDb: rms > 1e-6 ? db(peak) - db(rms) : 0,
      brightHz: centroid(samples, sr),
    };
  }

  /** B minus A for every reading. */
  function delta(a, b) {
    return Object.keys(a).reduce((o, k) => ((o[k] = b[k] - a[k]), o), {});
  }

  KG.ABAnalysis = { analyze, delta };
  if (typeof module !== 'undefined' && module.exports) module.exports = KG.ABAnalysis;
})(typeof window !== 'undefined' ? window : globalThis);
