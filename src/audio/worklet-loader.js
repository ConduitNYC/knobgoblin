/**
 * Loads the Goblin-101 and Gnasher Bank DSP into an AudioWorklet.
 *
 * The worklet module is built from the kernels' own source text
 * (Function.prototype.toString) and handed over as a Blob URL, so it works from
 * file://, inside the single-file mobile build, in the Android WebView and on iOS
 * without serving any extra files.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  /* ---- These two functions run inside the AudioWorkletGlobalScope, never here. ---- */

  function monoProcessor() {
    class KGMono101Processor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'pitchMod', defaultValue: 0, minValue: -9600, maxValue: 9600, automationRate: 'a-rate' },
          { name: 'cutoffMod', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' },
          { name: 'pwMod', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'a-rate' },
        ];
      }
      constructor(options) {
        super();
        this.k = new globalThis.KGDSP.Mono101Kernel(sampleRate);
        const init = (options && options.processorOptions && options.processorOptions.params) || {};
        Object.keys(init).forEach((id) => this.k.setParam(id, init[id]));
        this.mods = { pitch: null, cutoff: null, pw: null };
        this.alive = true;
        this.port.onmessage = (e) => {
          const list = Array.isArray(e.data) ? e.data : [e.data];
          list.forEach((m) => this.handle(m));
        };
      }
      handle(m) {
        if (!m) return;
        if (m.type === 'param') this.k.setParam(m.id, m.value);
        else if (m.type === 'dispose') this.alive = false;
        else {
          const at = m.time ? Math.round(m.time * sampleRate) : currentFrame;
          this.k.schedule({ type: m.type, note: m.note }, Math.max(currentFrame, at));
        }
      }
      process(inputs, outputs, parameters) {
        const out = outputs[0] && outputs[0][0];
        if (!out) return this.alive;
        this.k.frame = currentFrame;
        this.mods.pitch = parameters.pitchMod;
        this.mods.cutoff = parameters.cutoffMod;
        this.mods.pw = parameters.pwMod;
        this.k.process(out, out.length, this.mods, outputs[1] && outputs[1][0], outputs[2] && outputs[2][0]);
        return this.alive;
      }
    }
    registerProcessor('kg-mono101', KGMono101Processor);
  }

  function bankProcessor() {
    class KGGnasherProcessor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'cut1Mod', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' },
          { name: 'cut2Mod', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' },
          { name: 'driveMod', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'a-rate' },
        ];
      }
      constructor(options) {
        super();
        this.k = new globalThis.KGDSP.FilterBankKernel(sampleRate);
        const init = (options && options.processorOptions && options.processorOptions.params) || {};
        Object.keys(init).forEach((id) => this.k.setParam(id, init[id]));
        this.mods = { cut1: null, cut2: null, drive: null };
        this.alive = true;
        this.port.onmessage = (e) => {
          const list = Array.isArray(e.data) ? e.data : [e.data];
          list.forEach((m) => this.handle(m));
        };
      }
      handle(m) {
        if (!m) return;
        if (m.type === 'param') this.k.setParam(m.id, m.value);
        else if (m.type === 'dispose') this.alive = false;
        else {
          const at = m.time ? Math.round(m.time * sampleRate) : currentFrame;
          this.k.schedule({ type: m.type, on: m.on }, Math.max(currentFrame, at));
        }
      }
      process(inputs, outputs, parameters) {
        const out = outputs[0] && outputs[0][0];
        if (!out) return this.alive;
        const input = inputs[0] && inputs[0][0];
        this.k.frame = currentFrame;
        this.mods.cut1 = parameters.cut1Mod;
        this.mods.cut2 = parameters.cut2Mod;
        this.mods.drive = parameters.driveMod;
        this.k.process(input || null, out, out.length, this.mods, outputs[1] && outputs[1][0]);
        return this.alive;
      }
    }
    registerProcessor('kg-gnasher', KGGnasherProcessor);
  }

  function guitarProcessor() {
    class KGGuitarProcessor extends AudioWorkletProcessor {
      static get parameterDescriptors() {
        return [
          { name: 'pitchMod', defaultValue: 0, minValue: -9600, maxValue: 9600, automationRate: 'a-rate' },
          { name: 'cutoffMod', defaultValue: 0, minValue: -12, maxValue: 12, automationRate: 'a-rate' },
          { name: 'fuzzMod', defaultValue: 0, minValue: -1, maxValue: 1, automationRate: 'a-rate' },
        ];
      }
      constructor(options) {
        super();
        this.k = new globalThis.KGDSP.GuitarKernel(sampleRate);
        const init = (options && options.processorOptions && options.processorOptions.params) || {};
        Object.keys(init).forEach((id) => this.k.setParam(id, init[id]));
        this.mods = { pitch: null, cutoff: null, fuzz: null };
        this.alive = true;
        this.port.onmessage = (e) => {
          const list = Array.isArray(e.data) ? e.data : [e.data];
          list.forEach((m) => this.handle(m));
        };
      }
      handle(m) {
        if (!m) return;
        if (m.type === 'param') this.k.setParam(m.id, m.value);
        else if (m.type === 'dispose') this.alive = false;
        else {
          const at = m.time ? Math.round(m.time * sampleRate) : currentFrame;
          this.k.schedule({ type: m.type, note: m.note, vel: m.vel, string: m.string }, Math.max(currentFrame, at));
        }
      }
      process(inputs, outputs, parameters) {
        const out = outputs[0] && outputs[0][0];
        if (!out) return this.alive;
        this.k.frame = currentFrame;
        this.mods.pitch = parameters.pitchMod;
        this.mods.cutoff = parameters.cutoffMod;
        this.mods.fuzz = parameters.fuzzMod;
        this.k.process(out, out.length, this.mods, outputs[1] && outputs[1][0]);
        return this.alive;
      }
    }
    registerProcessor('kg-guitar', KGGuitarProcessor);
  }

  function lpgProcessor() {
    class KGLpgProcessor extends AudioWorkletProcessor {
      constructor(options) {
        super();
        this.k = new globalThis.KGDSP.LpgKernel(sampleRate);
        const init = (options && options.processorOptions && options.processorOptions.params) || {};
        Object.keys(init).forEach((id) => this.k.setParam(id, init[id]));
        this.port.onmessage = (e) => {
          const m = e.data;
          if (!m) return;
          if (m.type === 'param') this.k.setParam(m.id, m.value);
          else {
            const at = m.time ? Math.round(m.time * sampleRate) : currentFrame;
            this.k.schedule({ type: m.type, vel: m.vel, hz: m.hz }, Math.max(currentFrame, at));
          }
        };
      }
      process(inputs, outputs) {
        const out = outputs[0] && outputs[0][0];
        if (!out) return true;
        this.k.frame = currentFrame;
        this.k.process(out, out.length);
        return true;
      }
    }
    registerProcessor('kg-lpg', KGLpgProcessor);
  }

  /* ---------------------------------------------------------------------------- */

  function workletSource() {
    const D = KG.DSP;
    const defs = [D.defineDspCommon, D.defineMono101Kernel, D.defineFilterBankKernel];
    const procs = [`(${monoProcessor.toString()})();`, `(${bankProcessor.toString()})();`];
    if (D.defineGuitarKernel) {
      defs.push(D.defineGuitarKernel);
      procs.push(`(${guitarProcessor.toString()})();`);
    }
    if (D.defineLpgKernel) {
      defs.push(D.defineLpgKernel);
      procs.push(`(${lpgProcessor.toString()})();`);
    }
    return defs
      .map((fn) => `(${fn.toString()})(globalThis);`)
      .concat(procs)
      .join('\n');
  }

  const loads = typeof WeakMap === 'function' ? new WeakMap() : new Map();

  /** Resolves once both processors are registered on this context (shared, loads once). */
  function loadGoblinWorklets(ctx) {
    if (loads.has(ctx)) return loads.get(ctx);
    let p;
    if (!ctx.audioWorklet || typeof global.AudioWorkletNode !== 'function' || !global.Blob || !global.URL) {
      p = Promise.reject(new Error('AudioWorklet not available'));
    } else {
      const url = global.URL.createObjectURL(new global.Blob([workletSource()], { type: 'application/javascript' }));
      p = ctx.audioWorklet.addModule(url).then(
        () => global.URL.revokeObjectURL(url),
        (err) => {
          global.URL.revokeObjectURL(url);
          throw err;
        }
      );
    }
    loads.set(ctx, p);
    return p;
  }

  KG.loadGoblinWorklets = loadGoblinWorklets;
  KG.goblinWorkletSource = workletSource;

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { loadGoblinWorklets, workletSource };
  }
})(typeof window !== 'undefined' ? window : globalThis);
