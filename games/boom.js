// Boom Boom on the server: solo games, resume, the name-based leaderboard, and the sync API
// the N100 uses to keep the permanent copy (and to restore everything after Render restarts).
const crypto = require('crypto');
const Core = require('../public/boom/core.js');

const nameKey = n => String(n || '').trim().toLowerCase();
const STALE_MS = 30 * 24 * 3600 * 1000;      // unfinished games are dropped after 30 days untouched

class BoomStore {
  constructor() {
    this.games = new Map();        // gid -> { gid, token, name, devices, seed, actions, state, updated }
    this.board = new Map();        // name key -> { name, best, games, updated }
    this.rev = 0;                  // bumps on every change (the N100 only downloads when it moved)
    this.bootId = crypto.randomBytes(6).toString('hex');
    this.restored = false;         // has the N100 pushed its copy into this server process yet?
  }

  touch() { this.rev++; }

  findOpen(name, device) {
    let byName = null;
    for (const g of this.games.values()) {
      if (device && g.devices.includes(device)) return g;
      if (!byName && nameKey(g.name) === nameKey(name)) byName = g;
    }
    return byName;
  }

  // Start a game, or resume the unfinished one for this device / name. fresh = abandon it and start over.
  start(name, device, fresh) {
    const open = this.findOpen(name, device);
    if (open && !fresh) {
      if (device && !open.devices.includes(device)) open.devices = [...open.devices, device].slice(-5);
      open.name = name;
      return { ...this.view(open), resumed: true };
    }
    if (open) this.finish(open);
    const g = {
      gid: crypto.randomBytes(6).toString('hex'), token: crypto.randomBytes(12).toString('hex'),
      name, devices: device ? [device] : [], seed: crypto.randomInt(2 ** 31), actions: [], updated: Date.now(),
    };
    g.state = Core.create(g.seed);
    this.games.set(g.gid, g);
    this.touch();
    return { ...this.view(g), resumed: false };
  }

  view(g) { return { gid: g.gid, token: g.token, seed: g.seed, actions: g.actions, name: g.name }; }

  // Apply the client's next actions (from = how many the client thinks we already have)
  act(gid, token, from, actions) {
    const g = this.games.get(gid);
    if (!g || g.token !== token) return { gone: true };
    if (from !== g.actions.length || !Array.isArray(actions)) return { resync: this.view(g) };
    for (const raw of actions.slice(0, 50)) {
      const a = { t: raw.t };
      if (a.t === 'p') Object.assign(a, { s: raw.s | 0, r: raw.r | 0, c: raw.c | 0 });
      const res = Core.apply(g.state, a);
      if (res.error) return { resync: this.view(g) };
      g.actions.push(a);
    }
    g.updated = Date.now();
    this.touch();
    if (g.state.over) return { over: true, ...this.finish(g) };
    return { ok: true, n: g.actions.length, score: g.state.score };
  }

  // Record a finished (or abandoned) game on the leaderboard and drop it
  finish(g) {
    this.games.delete(g.gid);
    const score = g.state.score, key = nameKey(g.name);
    if (!key) return { score };
    const e = this.board.get(key) || { name: g.name, best: 0, games: 0, updated: 0 };
    e.games += 1;
    if (score >= e.best) { e.best = score; e.name = g.name; }
    e.updated = Date.now();
    this.board.set(key, e);
    this.touch();
    return { score, best: e.best, rank: this.rankOf(key) };
  }

  sorted() { return [...this.board.values()].sort((a, b) => b.best - a.best || a.updated - b.updated); }
  rankOf(key) { return this.sorted().findIndex(e => nameKey(e.name) === key) + 1 || null; }

  top(name, limit = 20) {
    const list = this.sorted();
    const key = nameKey(name);
    const i = list.findIndex(e => nameKey(e.name) === key);
    return {
      top: list.slice(0, limit).map(e => ({ name: e.name, best: e.best })),
      me: i >= 0 ? { rank: i + 1, best: list[i].best } : null,
      ready: this.restored,
    };
  }

  cleanup() {
    const cutoff = Date.now() - STALE_MS;
    for (const g of this.games.values()) if (g.updated < cutoff) this.finish(g);
  }

  // Admin: remove a name from the leaderboard along with its unfinished games
  remove(name) {
    const key = nameKey(name);
    const removed = this.board.delete(key);
    let games = 0;
    for (const g of [...this.games.values()]) if (nameKey(g.name) === key) { this.games.delete(g.gid); games++; }
    if (removed || games) this.touch();
    return { removed, games };
  }

  // ---------- Sync with the N100 ----------
  exportData() {
    return {
      leaderboard: [...this.board.values()],
      games: [...this.games.values()].map(g => ({
        gid: g.gid, token: g.token, name: g.name, devices: g.devices, seed: g.seed, actions: g.actions, updated: g.updated,
      })),
    };
  }

  // Merge the N100's copy: best scores win, and unfinished games come back if we don't have a longer one
  importData(data) {
    let games = 0, names = 0;
    for (const e of (data && data.leaderboard) || []) {
      const key = nameKey(e.name);
      if (!key) continue;
      const cur = this.board.get(key);
      if (!cur || e.best > cur.best) {
        this.board.set(key, { name: e.name, best: e.best | 0, games: Math.max(e.games | 0, cur ? cur.games : 0), updated: e.updated || Date.now() });
        names++;
      }
    }
    for (const s of (data && data.games) || []) {
      const cur = this.games.get(s.gid);
      if (cur && cur.actions.length >= s.actions.length) continue;
      try {
        const state = Core.replay(s.seed, s.actions);
        const g = { ...s, devices: s.devices || (s.device ? [s.device] : []), state };
        if (state.over) { this.finish(g); continue; }
        this.games.set(g.gid, g);
        games++;
      } catch { /* a game that no longer replays (engine changed) is skipped */ }
    }
    this.restored = true;
    this.touch();
    return { names, games };
  }
}

module.exports = { BoomStore, nameKey };
