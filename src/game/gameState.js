/**
 * KnobGoblin Game State & Progression Manager
 * Persists coins, XP, unlocks, quests, active skin, and custom presets in localStorage.
 */
(function (global) {
  'use strict';

  const KG = (global.KnobGoblin = global.KnobGoblin || {});
  const STORAGE_KEY = 'knobgoblin_save_v01';

  const DEFAULT_STATE = {
    coins: 20,
    xp: 0,
    level: 1,
    owned: ['skin_playful'],
    activeSkin: 'playful',
    freeJam: false,
    scamTriggered: false,
    discoveredTooltips: [],
    notesPlayed: 0,
    questProgress: {},
    completedQuests: [],
    customPresets: [],
    drum808: null,
    patchCables: [],
    mono101: null,
    gnasher: null,
    guitar: null,
    drumPadHits: 0,
  };

  class GameState {
    constructor() {
      this.state = this._load();
      this.listeners = [];
    }

    _load() {
      try {
        const raw = global.localStorage.getItem(STORAGE_KEY);
        if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
        const parsed = JSON.parse(raw);
        return Object.assign(JSON.parse(JSON.stringify(DEFAULT_STATE)), parsed);
      } catch (_) {
        return JSON.parse(JSON.stringify(DEFAULT_STATE));
      }
    }

    save() {
      try {
        global.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch (_) {}
      this.listeners.forEach((fn) => fn(this.state));
    }

    subscribe(fn) {
      this.listeners.push(fn);
    }

    reset() {
      this.state = JSON.parse(JSON.stringify(DEFAULT_STATE));
      this.save();
    }

    has(itemId) {
      if (this.state.freeJam && itemId !== 'mythic_blueprints') return true;
      return this.state.owned.includes(itemId);
    }

    isOwnedRaw(itemId) {
      return this.state.owned.includes(itemId);
    }

    addRewards(coins, xp = 0) {
      let leveledUp = false;
      this.state.coins += coins;
      this.state.xp += xp;
      const needed = this.state.level * 100;
      if (this.state.xp >= needed) {
        this.state.xp -= needed;
        this.state.level += 1;
        this.state.coins += 25; // level-up bonus!
        leveledUp = true;
      }
      this.save();
      return { leveledUp, level: this.state.level };
    }

    buyItem(itemId) {
      const item = KG.SHOP_ITEMS.find((i) => i.id === itemId);
      if (!item) return { ok: false, reason: 'missing' };
      if (this.isOwnedRaw(itemId)) {
        if (item.skinKey) {
          this.state.activeSkin = item.skinKey;
          this.save();
        }
        return { ok: true, alreadyOwned: true, item };
      }
      if (this.state.coins < item.price) {
        return { ok: false, reason: 'broke', item };
      }
      this.state.coins -= item.price;
      this.state.owned.push(itemId);
      if (item.skinKey) {
        this.state.activeSkin = item.skinKey;
      }
      this.save();
      return { ok: true, item };
    }

    setSkin(skinKey) {
      this.state.activeSkin = skinKey;
      this.save();
    }

    toggleFreeJam() {
      this.state.freeJam = !this.state.freeJam;
      this.save();
      return this.state.freeJam;
    }

    recordTooltipHover(controlKey) {
      if (!this.state.discoveredTooltips.includes(controlKey)) {
        this.state.discoveredTooltips.push(controlKey);
        this.addRewards(3, 5);
        return this.advanceQuest('q_hover_curious', this.state.discoveredTooltips.length);
      }
      return null;
    }

    recordNotePlayed() {
      this.state.notesPlayed += 1;
      // Earn 1 coin every 3 notes played so jamming always feels rewarding
      if (this.state.notesPlayed % 3 === 0) {
        this.addRewards(2, 3);
      } else {
        this.save();
      }
      return this.advanceQuest('q_first_notes', this.state.notesPlayed);
    }

    // Manual pad hits only: a slow coin drip, 1 coin per 8 hits
    recordDrumPadHit() {
      this.state.drumPadHits += 1;
      if (this.state.drumPadHits % 8 === 0) this.addRewards(1, 2);
      else this.save();
    }

    advanceQuest(questId, value) {
      if (this.state.completedQuests.includes(questId)) return null;
      const q = KG.QUESTS.find((x) => x.id === questId);
      if (!q) return null;
      this.state.questProgress[questId] = Math.min(q.target, Math.max(this.state.questProgress[questId] || 0, value));
      if (this.state.questProgress[questId] >= q.target) {
        this.state.completedQuests.push(questId);
        const res = this.addRewards(q.reward, q.xp);
        return { completed: q, leveledUp: res.leveledUp };
      }
      this.save();
      return null;
    }

    // rack = optional { drum808, patchCables } snapshot
    saveCustomPreset(name, params, rack) {
      const preset = {
        id: 'cp_' + Date.now(),
        name: name.trim() || 'My Patch',
        params: JSON.parse(JSON.stringify(params)),
      };
      if (rack) Object.assign(preset, JSON.parse(JSON.stringify(rack)));
      this.state.customPresets.push(preset);
      this.save();
    }
  }

  KG.GameState = GameState;
})(window);
