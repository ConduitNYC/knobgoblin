/**
 * KnobGoblin shared hardware-style controls: knob, fader, switch, and the
 * phone/tablet drawer dock. Used by the 808 rack, Goblin-101 and Gnasher Bank.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const DOUBLE_TAP_MS = 320;

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const pct = (v) => `${Math.round(v * 100)}%`;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  function button(className, text, onClick) {
    const b = el('button', className, text);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }

  /* Vertical-drag rotary knob with slider semantics */
  function makeKnob({ label, min, max, step, value, def, fmt, onInput, onLocked }) {
    const root = el('div', 'kg-knob');
    const dial = el('div', 'kg-dial');
    dial.tabIndex = 0;
    dial.setAttribute('role', 'slider');
    dial.setAttribute('aria-label', label);
    dial.setAttribute('aria-valuemin', min);
    dial.setAttribute('aria-valuemax', max);
    dial.append(el('span', 'kg-pointer'));
    const name = el('span', 'kg-knob-label', label);
    const read = el('span', 'kg-knob-val');
    root.append(dial, name, read);

    let current = value;
    let locked = false;
    let drag = null;
    let lastTap = 0;
    let defaultValue = def;

    const paint = () => {
      const t = (current - min) / (max - min);
      dial.style.setProperty('--angle', `${-135 + t * 270}deg`);
      dial.setAttribute('aria-valuenow', Math.round(current * 100) / 100);
      dial.setAttribute('aria-valuetext', locked ? 'locked' : fmt(current));
      read.textContent = locked ? '🔒' : fmt(current);
    };

    const apply = (v) => {
      const next = clamp(Math.round(v / step) * step, min, max);
      if (next === current) return;
      current = next;
      paint();
      onInput(current);
    };

    dial.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (locked) {
        if (onLocked) onLocked();
        return;
      }
      dial.focus({ preventScroll: true });
      const now = Date.now();
      if (now - lastTap < DOUBLE_TAP_MS) {
        lastTap = 0;
        apply(defaultValue);
        return;
      }
      lastTap = now;
      dial.setPointerCapture(e.pointerId);
      drag = { id: e.pointerId, y: e.clientY, from: current };
    });
    dial.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      const dy = drag.y - e.clientY;
      if (Math.abs(dy) > 4) lastTap = 0;
      apply(drag.from + (dy / 150) * (max - min));
    });
    const end = () => { drag = null; };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => dial.addEventListener(n, end));
    dial.addEventListener('keydown', (e) => {
      const nudge = Math.max(step, (max - min) / 50);
      const moves = {
        ArrowUp: current + nudge, ArrowRight: current + nudge,
        ArrowDown: current - nudge, ArrowLeft: current - nudge,
        Home: min, End: max,
      };
      if (!(e.key in moves)) return;
      e.preventDefault();
      if (locked) { if (onLocked) onLocked(); return; }
      apply(moves[e.key]);
    });

    paint();
    return {
      el: root,
      set(v) { current = clamp(v, min, max); paint(); },
      setDefault(v) { defaultValue = v; },
      setLocked(on) {
        locked = on;
        root.classList.toggle('locked', on);
        dial.setAttribute('aria-disabled', String(on));
        paint();
      },
    };
  }

  /* Vertical fader: drag anywhere on the track, double-tap for the default */
  function makeFader({ label, min, max, step, value, def, fmt, onInput, onLocked, short }) {
    const root = el('div', 'kg-fader');
    const track = el('div', 'kg-fader-track');
    track.tabIndex = 0;
    track.setAttribute('role', 'slider');
    track.setAttribute('aria-label', label);
    track.setAttribute('aria-orientation', 'vertical');
    track.setAttribute('aria-valuemin', min);
    track.setAttribute('aria-valuemax', max);
    const fill = el('span', 'kg-fader-fill');
    const cap = el('span', 'kg-fader-cap');
    track.append(fill, cap);
    const name = el('span', 'kg-fader-label', short || label);
    const read = el('span', 'kg-fader-val');
    root.append(read, track, name);

    let current = value;
    let locked = false;
    let drag = null;
    let lastTap = 0;
    let defaultValue = def;

    const paint = () => {
      const t = (current - min) / (max - min);
      root.style.setProperty('--pos', String(clamp(t, 0, 1)));
      track.setAttribute('aria-valuenow', Math.round(current * 1000) / 1000);
      track.setAttribute('aria-valuetext', locked ? 'locked' : fmt(current));
      read.textContent = locked ? '🔒' : fmt(current);
    };
    const apply = (v) => {
      const next = clamp(Math.round(v / step) * step, min, max);
      if (next === current) return;
      current = next;
      paint();
      onInput(current);
    };
    const fromY = (y) => {
      const r = track.getBoundingClientRect();
      return min + clamp((r.bottom - y) / r.height, 0, 1) * (max - min);
    };

    track.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (locked) {
        if (onLocked) onLocked();
        return;
      }
      track.focus({ preventScroll: true });
      const now = Date.now();
      if (now - lastTap < DOUBLE_TAP_MS) {
        lastTap = 0;
        apply(defaultValue);
        return;
      }
      lastTap = now;
      track.setPointerCapture(e.pointerId);
      // grab the cap where it is (no jump) unless the press lands away from it
      const capRect = cap.getBoundingClientRect();
      const onCap = e.clientY >= capRect.top - 6 && e.clientY <= capRect.bottom + 6;
      drag = { id: e.pointerId, y: e.clientY, from: current, relative: onCap };
      if (!onCap) apply(fromY(e.clientY));
    });
    track.addEventListener('pointermove', (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      if (Math.abs(drag.y - e.clientY) > 4) lastTap = 0;
      if (drag.relative) {
        const h = track.getBoundingClientRect().height || 100;
        apply(drag.from + ((drag.y - e.clientY) / h) * (max - min));
      } else {
        apply(fromY(e.clientY));
      }
    });
    const end = () => { drag = null; };
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((n) => track.addEventListener(n, end));
    track.addEventListener('keydown', (e) => {
      const nudge = Math.max(step, (max - min) / 50);
      const moves = {
        ArrowUp: current + nudge, ArrowRight: current + nudge,
        ArrowDown: current - nudge, ArrowLeft: current - nudge,
        PageUp: current + nudge * 5, PageDown: current - nudge * 5,
        Home: min, End: max,
      };
      if (!(e.key in moves)) return;
      e.preventDefault();
      if (locked) { if (onLocked) onLocked(); return; }
      apply(moves[e.key]);
    });

    paint();
    return {
      el: root,
      set(v) { current = clamp(v, min, max); paint(); },
      setDefault(v) { defaultValue = v; },
      setLocked(on) {
        locked = on;
        root.classList.toggle('locked', on);
        track.setAttribute('aria-disabled', String(on));
        paint();
      },
    };
  }

  /* Row of exclusive buttons (a hardware selector switch) */
  function makeSwitch({ label, options, value, onInput, className }) {
    const root = el('div', `kg-switch ${className || ''}`.trim());
    root.setAttribute('role', 'radiogroup');
    root.setAttribute('aria-label', label);
    if (label) root.append(el('small', 'kg-switch-label', label));
    const row = el('div', 'kg-switch-row');
    root.append(row);
    let current = value;
    const btns = options.map((opt, i) => {
      const v = opt.value === undefined ? i : opt.value;
      const b = button('hw-btn kg-switch-btn', opt.label === undefined ? String(opt) : opt.label, () => {
        if (current === v) return;
        current = v;
        paint();
        onInput(v);
      });
      b.setAttribute('role', 'radio');
      b.dataset.value = String(v);
      if (opt.title) b.title = opt.title;
      row.append(b);
      return { b, v };
    });
    const paint = () => btns.forEach(({ b, v }) => {
      b.classList.toggle('on', v === current);
      b.setAttribute('aria-checked', String(v === current));
    });
    paint();
    return {
      el: root,
      set(v) { current = v; paint(); },
      get value() { return current; },
    };
  }

  /*
   * Phone drawers: every rack registers its panels here; one dock at the
   * bottom holds all their buttons and only one drawer is open at a time.
   */
  const drawers = {
    items: {},
    current: null,
    dockEl: null,
    dock() {
      if (!this.dockEl) {
        this.dockEl = el('div', 'kg-dock');
        document.body.append(this.dockEl);
      }
      return this.dockEl;
    },
    /** name -> body class kg-<name>-open. onChange(open) runs on every change. */
    register(name, label, onChange, className) {
      const btn = button(`kg-dock-btn ${className || ''}`.trim(), label, () => this.toggle(name));
      btn.setAttribute('aria-expanded', 'false');
      this.dock().append(btn);
      this.items[name] = { btn, onChange: onChange || (() => {}) };
      return btn;
    },
    toggle(name) {
      this.open(this.current === name ? null : name);
    },
    open(name) {
      this.current = name && this.items[name] ? name : null;
      Object.keys(this.items).forEach((n) => {
        const on = n === this.current;
        const item = this.items[n];
        document.body.classList.toggle(`kg-${n}-open`, on);
        item.btn.setAttribute('aria-expanded', String(on));
        item.btn.classList.toggle('active', on);
        item.onChange(on);
      });
    },
  };

  KG.UIControls = { clamp, pct, el, button, makeKnob, makeFader, makeSwitch, drawers, DOUBLE_TAP_MS };
})(window);
