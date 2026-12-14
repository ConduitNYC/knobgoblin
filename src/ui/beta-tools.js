/**
 * KnobGoblin beta fixes, shared by the desktop and phone/tablet UIs:
 *   - TakeTray: last recording (play, download, share, where-did-it-go help)
 *   - ABCompare: Before (A) / After (B) sound slots and module bypass
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});

  // Master volume is left out on purpose so A/B never jumps in loudness.
  const SOUND_KEYS = [
    'waveform', 'detune', 'attack', 'decay', 'sustain', 'release',
    'filterCutoff', 'filterResonance', 'subLevel', 'lfoRate', 'lfoDepth',
    'driveAmount', 'delayMix',
  ];

  const MODULES = ['filter', 'sub', 'lfo', 'fx'];

  const IN_APP_UA = /; wv\)|FBAN|FBAV|FB_IAB|Instagram|Line\/|GSA\/|Discord|WhatsApp|Snapchat|Twitter|TikTok|musical_ly/i;

  function isInAppBrowser() {
    if (global.KnobGoblinAndroid || global.navigator.standalone) return false;
    const ua = navigator.userAgent;
    if (IN_APP_UA.test(ua)) return true;
    // iOS WebViews usually leave "Safari/" out of the user agent
    return /iPhone|iPad|iPod/.test(ua) && !/Safari\//.test(ua);
  }

  function blobToBase64(blob, cb) {
    const reader = new FileReader();
    reader.onloadend = () => {
      const str = typeof reader.result === 'string' ? reader.result : '';
      const idx = str.indexOf(',');
      cb(idx >= 0 ? str.slice(idx + 1) : str);
    };
    reader.readAsDataURL(blob);
  }

  function takeName(date) {
    const p = (n) => String(n).padStart(2, '0');
    return `knobgoblin-${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
      `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}.wav`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  /* ------------------------------------------------------------ */

  class TakeTray {
    constructor({ card, toast }) {
      this.toast = toast;
      this.take = null; // { blob, name, url }
      this.player = null;

      this.root = el('div', 'take-tray hidden');
      this.label = el('div', 'take-name');
      const row = el('div', 'take-actions');
      this.playBtn = el('button', 'btn btn-secondary take-play', '▶ Play');
      const dlBtn = el('button', 'btn btn-primary take-download', '⬇ Download .wav');
      this.shareBtn = el('button', 'btn btn-secondary take-share hidden', '↗ Share / Save');
      row.append(this.playBtn, dlBtn, this.shareBtn);
      this.root.append(this.label, row);

      card.querySelector('.tape-actions').after(this.root);
      if (isInAppBrowser()) {
        const tip = el('p', 'mini-note take-webview', "If saving doesn't start, open KnobGoblin in Chrome or Safari.");
        this.root.after(tip);
      }

      this.playBtn.addEventListener('click', () => this.togglePlay());
      dlBtn.addEventListener('click', () => this.download());
      this.shareBtn.addEventListener('click', () => this.share());
    }

    setTake(blob) {
      this.stop();
      if (this.take) {
        const old = this.take.url;
        // give a download that is still starting time to read the old file
        setTimeout(() => URL.revokeObjectURL(old), 30000);
      }
      const name = takeName(new Date());
      this.take = { blob, name, url: URL.createObjectURL(blob) };
      this.label.textContent = `Last take: ${name}`;
      this.root.classList.remove('hidden');

      const file = this.file();
      const hasAndroidShare = !!(global.KnobGoblinAndroid && typeof global.KnobGoblinAndroid.shareWav === 'function');
      const canShare = hasAndroidShare || !!(file && navigator.share && navigator.canShare && navigator.canShare({ files: [file] }));
      this.shareBtn.classList.toggle('hidden', !canShare);
    }

    file() {
      try {
        return new File([this.take.blob], this.take.name, { type: 'audio/wav' });
      } catch (_) {
        return null;
      }
    }

    download() {
      if (!this.take) return;
      if (global.KnobGoblinAndroid && typeof global.KnobGoblinAndroid.saveWav === 'function') {
        const name = this.take.name;
        blobToBase64(this.take.blob, (b64) => {
          const ok = global.KnobGoblinAndroid.saveWav(name, b64);
          this.toast(ok ? `Saved ${name} to Downloads` : 'Could not save .wav — try Share / Save');
        });
        return;
      }
      const a = document.createElement('a');
      a.href = this.take.url;
      a.download = this.take.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.toast(`Saving ${this.take.name} → check your device's Downloads folder`);
    }

    share() {
      if (!this.take) return;
      if (global.KnobGoblinAndroid && typeof global.KnobGoblinAndroid.shareWav === 'function') {
        const name = this.take.name;
        blobToBase64(this.take.blob, (b64) => {
          global.KnobGoblinAndroid.shareWav(name, b64);
        });
        return;
      }
      const file = this.file();
      if (!file) return;
      navigator.share({ files: [file] }).catch((err) => {
        if (err && err.name === 'AbortError') return; // user closed the sheet
        this.toast('Sharing failed. Use Download .wav instead.');
      });
    }

    togglePlay() {
      if (this.player) {
        this.stop();
        return;
      }
      if (!this.take) return;
      const player = new Audio(this.take.url);
      this.player = player;
      this.playBtn.textContent = '■ Stop';
      const done = () => {
        if (this.player === player) this.stop();
      };
      player.addEventListener('ended', done);
      const started = player.play();
      if (started) {
        started.catch(() => {
          if (this.player !== player) return;
          this.stop();
          this.toast("Couldn't play the take here. Try Download .wav.");
        });
      }
    }

    stop() {
      if (this.player) {
        this.player.pause();
        this.player = null;
      }
      this.playBtn.textContent = '▶ Play';
    }
  }

  /* ------------------------------------------------------------ */

  class ABCompare {
    /**
     * showParams(params) must move the sliders/readouts without firing
     * their input events, so switching never counts toward quests.
     */
    constructor({ synth, game, showParams, toast }) {
      this.synth = synth;
      this.game = game;
      this.showParams = showParams;
      this.toast = toast;
      this.active = 'B';
      this.peeking = false;
      this.bypass = { filter: false, sub: false, lfo: false, fx: false };
      this.slots = { A: this.capture(), B: this.capture() };
      this.buildBar();
      this.buildBypass();
      this.paint();
    }

    capture() {
      const params = {};
      SOUND_KEYS.forEach((k) => { params[k] = this.synth.params[k]; });
      return { params, bypass: Object.assign({}, this.bypass) };
    }

    isEnabled(mod) {
      return this.game.has(`mod_${mod}`) && !this.bypass[mod];
    }

    load(slot) {
      this.bypass = Object.assign({}, slot.bypass);
      const next = Object.assign({}, slot.params);
      MODULES.forEach((m) => { next[`${m}Enabled`] = this.isEnabled(m); });
      this.synth.applySound(next);
      this.showParams(slot.params);
      this.paint();
    }

    select(name) {
      if (this.peeking || name === this.active) return;
      this.slots[this.active] = this.capture();
      this.active = name;
      this.load(this.slots[name]);
    }

    setBaseline() {
      if (this.peeking) return;
      const now = this.capture();
      this.slots = { A: now, B: { params: Object.assign({}, now.params), bypass: Object.assign({}, now.bypass) } };
      this.active = 'B';
      this.paint();
      this.toast('This sound is now your Before (A)');
    }

    peekStart() {
      if (this.peeking || this.active === 'A') return;
      this.slots[this.active] = this.capture();
      this.peeking = true;
      this.load(this.slots.A);
    }

    // Anything twisted while holding is discarded: it was only a preview.
    peekEnd() {
      if (!this.peeking) return;
      this.peeking = false;
      this.load(this.slots[this.active]);
    }

    buildBar() {
      const bar = el('section', 'ab-bar');
      this.badge = el('span', 'ab-badge');
      this.btnA = el('button', 'ab-btn', 'A · Before');
      this.btnB = el('button', 'ab-btn', 'B · After');
      this.btnHold = el('button', 'ab-btn ab-hold', 'Hold: hear A');
      const set = el('button', 'ab-btn ab-set', 'Set as A');
      set.title = 'Make the current sound the new Before';
      bar.append(this.badge, this.btnA, this.btnB, this.btnHold, set);

      const workbench = document.querySelector('.workbench');
      workbench.parentNode.insertBefore(bar, workbench);

      this.btnA.addEventListener('click', () => this.select('A'));
      this.btnB.addEventListener('click', () => this.select('B'));
      set.addEventListener('click', () => this.setBaseline());

      this.btnHold.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.btnHold.setPointerCapture(e.pointerId);
        this.peekStart();
      });
      const end = () => this.peekEnd();
      ['pointerup', 'pointercancel', 'lostpointercapture', 'blur'].forEach((n) => this.btnHold.addEventListener(n, end));
      this.btnHold.addEventListener('keydown', (e) => {
        if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
          e.preventDefault();
          this.peekStart();
        }
      });
      this.btnHold.addEventListener('keyup', end);
      this.btnHold.addEventListener('contextmenu', (e) => e.preventDefault());
      global.addEventListener('blur', end);
    }

    buildBypass() {
      this.bypassBtns = {};
      MODULES.forEach((m) => {
        const head = document.querySelector(`[data-requires="mod_${m}"] .module-head`);
        if (!head) return;
        const btn = el('button', 'bypass-btn');
        head.appendChild(btn);
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          if (this.peeking) return;
          this.bypass[m] = !this.bypass[m];
          const next = {};
          next[`${m}Enabled`] = this.isEnabled(m);
          this.synth.applySound(next);
          this.paint();
        });
        this.bypassBtns[m] = btn;
      });
    }

    paint() {
      const shown = this.peeking ? 'A' : this.active;
      this.badge.textContent = shown === 'A' ? 'Hearing A' : 'Hearing B';
      this.badge.dataset.slot = shown;
      this.btnA.classList.toggle('active', shown === 'A');
      this.btnB.classList.toggle('active', shown === 'B');
      this.btnA.setAttribute('aria-pressed', String(shown === 'A'));
      this.btnB.setAttribute('aria-pressed', String(shown === 'B'));
      // stays enabled while peeking so it can receive the release
      this.btnHold.disabled = this.active === 'A';
      Object.keys(this.bypassBtns || {}).forEach((m) => {
        const off = this.bypass[m];
        const btn = this.bypassBtns[m];
        btn.textContent = off ? 'BYPASSED' : 'ON';
        btn.classList.toggle('off', off);
        btn.setAttribute('aria-pressed', String(!off));
        btn.title = off ? 'Turn this module back on' : 'Bypass this module';
      });
    }
  }

  KG.TakeTray = TakeTray;
  KG.ABCompare = ABCompare;
  KG.isInAppBrowser = isInAppBrowser;
})(window);
