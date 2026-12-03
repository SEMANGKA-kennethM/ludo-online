// Ludo online server — no dependencies. Run: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');

// ---------- Game constants ----------
const COLORS = ['red', 'green', 'yellow', 'blue'];
const START = [0, 13, 26, 39];                 // track index where each color enters
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const LAST_TRACK = 50;                          // last progress on the shared track
const HOME = 56;                                // progress when a token is finished
const globalIndex = (k, p) => (START[k] + p) % 52;

// ---------- Turn timer ----------
const TURN_MS = (Number(process.env.TURN_SECONDS) || 20) * 1000;   // time to roll, and again to pick a token
const AFK_LIMIT = 3;        // missed turns in a row before others are offered "Leave game"
// Auto-play waits a random 1.0-3.0 s (0.1 s steps) before each roll or move, so it looks like a person
const autoDelay = () => (10 + Math.floor(Math.random() * 21)) * 100;

// ---------- Weighted dice / game modes ----------
// Every face starts with weight 1, and each rule adds a boost on top:
//  capture  - per number d that lets one of my tokens land on an opponent (not on a safe square)
//  six      - per token I have more in base than my opponents (on average), added to 6
//  safety   - my token has an opponent 1-6 squares behind it: boost numbers that move it
//             onto a safe square or into my home lane
//  home     - a token needs exactly n to finish: boost n
//  comeback - scales all boosts by how far behind (bigger) or ahead (smaller) I am
//  streak   - same number twice in a row: its weight is cut by this fraction
const MODES = {
  classic:  { label: 'Classic',  desc: 'Fair dice. Pure luck.',
              capture: 0,   six: 0,    safety: 0,   home: 0,   comeback: 0,   streak: 0 },
  balanced: { label: 'Balanced', desc: 'Gentle nudges: captures, getting out of base, escaping danger. The leader gets fewer.',
              capture: 0.5, six: 0.35, safety: 0.4, home: 0.4, comeback: 0.5, streak: 0.5 },
  chaos:    { label: 'Chaos',    desc: 'Captures everywhere, huge comebacks. Nobody is safe.',
              capture: 3.2, six: 1.2,  safety: 0,   home: 0.6, comeback: 1.5, streak: 0 },
};
const DEFAULT_MODE = 'balanced';

// ---------- Lucky names ----------
// A player whose name matches (case and spaces ignored) gets better dice in every mode:
// strong capture / escape / finishing boosts, extra 6s while tokens are in base, and
// opponents are much less likely to roll the number that would capture them.
// Set LUCKY_NAMES (comma-separated) in the environment to override the default list.
const LUCKY_NAMES = (process.env.LUCKY_NAMES || 'sayang').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const LUCKY = {
  capture: 2.5, six: 1.0, safety: 1.5, home: 1.5,
  sixPerBaseToken: 0.4,   // extra weight on 6 per token in base
  shieldFactor: 0.25,     // opponents' chance of a number that captures a lucky token is x0.25
};
const isLucky = p => LUCKY_NAMES.includes(String(p.name || '').trim().toLowerCase());

const newId = () => crypto.randomBytes(6).toString('hex');
const newSecret = () => crypto.randomBytes(16).toString('hex');

const rooms = new Map();

function makeCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let code;
  do { code = Array.from({ length: 4 }, () => A[crypto.randomInt(A.length)]).join(''); }
  while (rooms.has(code));
  return code;
}

class Room {
  constructor(code) {
    this.code = code;
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby';
    this.mode = DEFAULT_MODE;
    this.waiters = new Set();   // pending long-poll requests: { res, pid, timer }
    this.lastSeen = {};         // pid -> time of last poll
    this.version = 0;
    this.onlineSig = '';
    this.lastActive = Date.now();
    this.resetGame();
  }

  resetGame() {
    this.turn = 0;
    this.dice = null;
    this.rollId = 0;
    this.awaiting = false;
    this.legal = [];
    this.sixes = 0;
    this.lastMove = null;
    this.moveId = 0;
    this.winners = [];
    this.notice = null;
    this.noticeId = this.noticeId || 0;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopTurnTimer();
    this.turnSeq = 0;
  }

  stopTurnTimer() {
    clearTimeout(this.turnTimer);
    clearTimeout(this.autoTimer);
    this.turnTimer = null;
    this.autoTimer = null;
    this.deadline = null;
    this.turnKey = '';
  }

  // ---------- Auto-play ----------
  setAuto(p, on) {
    if (this.phase !== 'playing') throw new Error('Auto-play works during a game');
    p.auto = !!on;
    if (on) p.missed = 0;
    this.stopTurnTimer();   // re-arm on the next broadcast, so auto kicks in right away
  }

  autoAct() {
    this.autoTimer = null;
    if (this.phase !== 'playing' || this.timer) return;
    const p = this.current();
    if (!p.auto) return;
    // Nobody is watching: pause until someone comes back
    if (!this.players.some(x => !x.left && this.isOnline(x.id))) { this.stopTurnTimer(); return; }
    try {
      if (this.awaiting) this.doMove(p, this.chooseToken(p));
      else this.roll(p.id);
    } catch { /* state changed underneath us; the next broadcast re-arms */ }
    this.broadcast();
  }

  // Is an opponent 1-6 squares behind track position g (and able to reach it)?
  threatenedAt(p, g) {
    return this.players.some(o => o !== p && !o.left && o.tokens.some(q => {
      if (q < 0 || q > LAST_TRACK) return false;
      const behind = (g - globalIndex(o.color, q) + 52) % 52;
      return behind >= 1 && behind <= 6 && q + behind <= LAST_TRACK;
    }));
  }

  // Pick the best legal token for the current dice (used by auto-play)
  chooseToken(p) {
    const d = this.dice;
    let best = this.legal[0], bestScore = -Infinity;
    for (const i of this.legal) {
      const from = p.tokens[i], to = from === -1 ? 0 : from + d;
      const onTrack = t => t >= 0 && t <= LAST_TRACK;
      const safeAt = t => t > LAST_TRACK || SAFE.has(globalIndex(p.color, t));
      let s = to / 10;                                       // small tiebreak: progress
      if (onTrack(to) && !safeAt(to)) {
        const g = globalIndex(p.color, to);
        const capture = this.players.some(o => o !== p && !o.left &&
          o.tokens.some(q => q >= 0 && q <= LAST_TRACK && globalIndex(o.color, q) === g));
        if (capture) s += 100;
        if (this.threatenedAt(p, g)) s -= 35;                // don't walk into danger
      }
      if (to === HOME) s += 80;
      if (from === -1) s += 60;                              // get tokens out of base
      if (to > LAST_TRACK && to < HOME) s += 30;             // into the home lane
      else if (onTrack(to) && safeAt(to)) s += 20;           // onto a safe square
      if (onTrack(from) && !safeAt(from) && this.threatenedAt(p, globalIndex(p.color, from))) {
        s += safeAt(to) ? 40 : 15;                           // escape a threat
      }
      if (s > bestScore) { bestScore = s; best = i; }
    }
    return best;
  }

  // (Re)start the turn clock whenever the game starts waiting on a new action
  armTurnTimer() {
    const waiting = this.phase === 'playing' && !this.timer;
    const key = waiting ? `${this.turnSeq}:${this.turn}:${this.rollId}:${this.moveId}:${this.awaiting}` : '';
    if (key === this.turnKey) return;
    this.stopTurnTimer();
    this.turnKey = key;
    if (!waiting) return;
    this.deadline = Date.now() + TURN_MS;
    this.turnTimer = setTimeout(() => this.turnTimedOut(), TURN_MS);
    if (this.current().auto) this.autoTimer = setTimeout(() => this.autoAct(), autoDelay());
  }

  turnTimedOut() {
    this.turnTimer = null;
    if (this.phase !== 'playing' || this.timer) return;
    // Nobody is watching: pause the clock; it restarts when someone comes back
    if (!this.players.some(p => !p.left && this.isOnline(p.id))) { this.stopTurnTimer(); return; }
    const p = this.current();
    p.missed = (p.missed || 0) + 1;
    this.say(`${p.name} ran out of time — turn skipped`);
    this.nextTurn();
    this.broadcast();
  }

  addPlayer(name) {
    const p = { id: newId(), secret: newSecret(), name, color: null, tokens: [-1, -1, -1, -1], missed: 0, left: false };
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    return p;
  }

  auth(pid, secret) {
    const p = this.players.find(x => x.id === pid);
    return p && p.secret === secret ? p : null;
  }

  isOnline(pid) {
    for (const w of this.waiters) if (w.pid === pid) return true;
    return Date.now() - (this.lastSeen[pid] || 0) < 8000;
  }

  // Broadcast if someone's online/offline status changed (called periodically and on polls)
  checkOnline() {
    const sig = this.players.map(p => this.isOnline(p.id) ? 1 : 0).join('');
    if (sig !== this.onlineSig) { this.onlineSig = sig; this.broadcast(); }
  }

  reply(w) {
    clearTimeout(w.timer);
    this.waiters.delete(w);
    if (!w.res.writableEnded && !w.res.destroyed) {
      sendJSON(w.res, 200, { version: this.version, state: this.publicState(w.pid) });
    }
  }

  poll(res, pid, since) {
    this.lastSeen[pid] = Date.now();
    this.lastActive = Date.now();
    const w = { res, pid, timer: null };
    if (since !== this.version) return this.reply(w);
    w.timer = setTimeout(() => this.reply(w), 20000);
    this.waiters.add(w);
    res.on('close', () => { clearTimeout(w.timer); this.waiters.delete(w); });
    this.checkOnline();
  }

  say(text) { this.notice = { id: ++this.noticeId, text }; }

  // Each player only sees their own auto-play flag
  publicState(viewerPid) {
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      players: this.players.map(p => ({
        id: p.id, name: p.name, color: p.color, tokens: p.tokens,
        online: this.isOnline(p.id),
        rank: this.winners.indexOf(p.id) + 1 || null,
        missed: p.missed, left: p.left, auto: p.id === viewerPid && !!p.auto,
      })),
      mode: this.mode,
      modes: Object.entries(MODES).map(([id, m]) => ({ id, label: m.label, desc: m.desc })),
      timeLeft: this.deadline ? Math.max(0, this.deadline - Date.now()) : null,
      turnMs: TURN_MS,
      afkLimit: AFK_LIMIT,
      turn: this.turn,
      dice: this.dice,
      rollId: this.rollId,
      awaiting: this.awaiting,
      busy: !!this.timer,
      legal: this.legal,
      lastMove: this.lastMove,
      winners: this.winners,
      notice: this.notice,
    };
  }

  broadcast() {
    this.version++;
    this.armTurnTimer();
    for (const w of [...this.waiters]) this.reply(w);
  }

  later(ms, fn) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; fn(); this.broadcast(); }, ms);
  }

  start(pid) {
    if (pid !== this.hostId) throw new Error('Only the host can start');
    if (this.players.length < 2) throw new Error('Need at least 2 players');
    const layouts = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
    const order = layouts[this.players.length];
    this.players.forEach((p, i) => { p.color = order[i]; p.tokens = [-1, -1, -1, -1]; p.missed = 0; p.left = false; p.recentRolls = []; p.auto = false; });
    this.resetGame();
    this.phase = 'playing';
    this.turn = crypto.randomInt(this.players.length);
    this.say(`${this.players[this.turn].name} goes first`);
  }

  current() { return this.players[this.turn]; }
  isDone(p) { return p.tokens.every(t => t === HOME); }
  isActive(p) { return !p.left && !this.isDone(p); }

  // Face weights for player p's next roll under the room's game mode
  diceWeights(p) {
    const base = MODES[this.mode] || MODES[DEFAULT_MODE];
    const lucky = isLucky(p);
    // Lucky players get at least the LUCKY boosts, whatever the mode
    const M = lucky
      ? Object.fromEntries(Object.keys(base).map(k => [k, typeof base[k] === 'number' ? Math.max(base[k], LUCKY[k] ?? 0) : base[k]]))
      : base;
    const boost = [0, 0, 0, 0, 0, 0, 0];
    const opps = this.players.filter(o => o !== p && !o.left);
    const onTrack = t => t >= 0 && t <= LAST_TRACK;

    // capture: numbers that land one of my tokens on an opponent
    // (non-lucky players get no help capturing a lucky player's tokens)
    const targets = new Set();
    for (const o of opps) for (const q of o.tokens) {
      if (!lucky && isLucky(o)) continue;
      if (onTrack(q) && !SAFE.has(globalIndex(o.color, q))) targets.add(globalIndex(o.color, q));
    }
    const hits = new Set();
    for (const t of p.tokens) if (onTrack(t)) {
      for (let d = 1; d <= 6; d++) if (t + d <= LAST_TRACK && targets.has(globalIndex(p.color, t + d))) hits.add(d);
    }
    for (const d of hits) boost[d] += M.capture;

    // six: more tokens stuck in base than opponents (skipped after two 6s: no three-6s trap)
    if (opps.length && this.sixes < 2) {
      const inBase = pl => pl.tokens.filter(t => t === -1).length;
      const diff = inBase(p) - opps.reduce((s, o) => s + inBase(o), 0) / opps.length;
      if (diff > 0) boost[6] += M.six * diff;
      if (lucky) boost[6] += LUCKY.sixPerBaseToken * inBase(p);   // lucky: any token in base helps
    }

    // safety: a token with an opponent 1-6 squares behind it can escape to a safe square / home lane
    if (M.safety) {
      const escapes = new Set();
      for (const t of p.tokens) {
        if (!onTrack(t) || SAFE.has(globalIndex(p.color, t))) continue;
        const g = globalIndex(p.color, t);
        const threatened = opps.some(o => o.tokens.some(q => {
          if (!onTrack(q)) return false;
          const behind = (g - globalIndex(o.color, q) + 52) % 52;
          return behind >= 1 && behind <= 6 && q + behind <= LAST_TRACK;
        }));
        if (!threatened) continue;
        for (let d = 1; d <= 6; d++) {
          const to = t + d;
          if (to > HOME) continue;
          if (to > LAST_TRACK || SAFE.has(globalIndex(p.color, to))) escapes.add(d);
        }
      }
      for (const d of escapes) boost[d] += M.safety;
    }

    // home: exact number needed to finish a token
    if (M.home) {
      const need = new Set(p.tokens.filter(t => t >= 0 && HOME - t >= 1 && HOME - t <= 6).map(t => HOME - t));
      for (const d of need) boost[d] += M.home;
    }

    // comeback: behind -> bigger boosts, ahead -> smaller (progress = squares travelled)
    let scale = 1;
    if (M.comeback && opps.length) {
      const score = pl => pl.tokens.reduce((s, t) => s + (t + 1), 0);
      const gap = opps.reduce((s, o) => s + score(o), 0) / opps.length - score(p);   // >0 means I'm behind
      scale = Math.min(2.5, Math.max(0.2, 1 + M.comeback * gap / 60));
    }
    if (lucky) scale = Math.max(scale, 1);   // lucky players keep full boosts even when leading

    const w = boost.map((b, d) => d === 0 ? 0 : 1 + b * scale);

    // Rolling against a lucky player: numbers that would capture their tokens are much less likely
    if (!lucky) {
      for (const o of opps) {
        if (!isLucky(o)) continue;
        for (const q of o.tokens) {
          if (!onTrack(q) || SAFE.has(globalIndex(o.color, q))) continue;
          const g = globalIndex(o.color, q);
          for (const t of p.tokens) if (onTrack(t)) {
            for (let d = 1; d <= 6; d++) {
              if (t + d <= LAST_TRACK && globalIndex(p.color, t + d) === g) w[d] *= LUCKY.shieldFactor;
            }
          }
        }
      }
    }

    // streak: the same number twice in a row becomes less likely a third time
    const [x, y] = p.recentRolls || [];
    if (M.streak && x && x === y) w[x] *= 1 - M.streak;
    return w;
  }

  weightedRoll(p) {
    const w = this.diceWeights(p);
    const total = w.reduce((a, b) => a + b, 0);
    let r = (crypto.randomInt(1e9) / 1e9) * total;
    for (let d = 1; d <= 6; d++) { r -= w[d]; if (r < 0) return d; }
    return 6;
  }

  endGame() {
    this.phase = 'finished';
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.stopTurnTimer();
    const w = this.players.find(x => x.id === this.winners[0]);
    this.say(w ? `${w.name} wins!` : 'Game over');
  }

  leaveGame(p) {
    if (p.left) return;
    p.left = true;
    if (this.phase !== 'playing') return;
    p.tokens = [-1, -1, -1, -1];
    this.say(`${p.name} left the game`);
    if (this.hostId === p.id) this.hostId = (this.players.find(x => !x.left) || {}).id || null;
    const active = this.players.filter(x => this.isActive(x));
    if (active.length <= 1) {
      if (active.length === 1) this.winners.push(active[0].id);
      this.endGame();
      return;
    }
    if (this.current() === p) {
      if (this.timer) { clearTimeout(this.timer); this.timer = null; }
      this.nextTurn();
    }
  }

  legalMoves(p, dice) {
    const res = [];
    p.tokens.forEach((t, i) => {
      if (t === -1) { if (dice === 6) res.push(i); }
      else if (t < HOME && t + dice <= HOME) res.push(i);
    });
    return res;
  }

  nextTurn() {
    this.sixes = 0;
    this.awaiting = false;
    this.legal = [];
    this.turnSeq++;
    const n = this.players.length;
    for (let s = 1; s <= n; s++) {
      const idx = (this.turn + s) % n;
      if (this.isActive(this.players[idx])) { this.turn = idx; return; }
    }
  }

  roll(pid) {
    if (this.phase !== 'playing') throw new Error('Game not running');
    const p = this.current();
    if (p.id !== pid) throw new Error('Not your turn');
    if (this.awaiting || this.timer) throw new Error('Wait a moment');

    p.missed = 0;
    this.dice = this.weightedRoll(p);
    p.recentRolls = [this.dice, ...(p.recentRolls || [])].slice(0, 2);
    this.rollId++;
    if (this.dice === 6) this.sixes++; else this.sixes = 0;

    if (this.sixes === 3) {
      this.say(`${p.name} rolled three 6s — turn lost`);
      this.later(1300, () => this.nextTurn());
      return;
    }
    const legal = this.legalMoves(p, this.dice);
    if (legal.length === 0) {
      if (this.dice === 6) {
        this.say(`No moves — ${p.name} rolls again`);
        this.later(1100, () => {});
      } else {
        this.say(`No moves for ${p.name}`);
        this.later(1100, () => this.nextTurn());
      }
      return;
    }
    this.awaiting = true;
    this.legal = legal;
    // Auto-move when every option is equivalent (e.g. one token, or all in base)
    const distinct = new Set(legal.map(i => p.tokens[i]));
    if (distinct.size === 1) {
      this.later(650, () => this.doMove(p, legal[0]));
    }
  }

  move(pid, ti) {
    if (this.phase !== 'playing') throw new Error('Game not running');
    const p = this.current();
    if (p.id !== pid) throw new Error('Not your turn');
    if (!this.awaiting || this.timer) throw new Error('Roll first');
    if (!this.legal.includes(ti)) throw new Error('That token cannot move');
    p.missed = 0;
    this.doMove(p, ti);
  }

  doMove(p, ti) {
    const from = p.tokens[ti];
    const to = from === -1 ? 0 : from + this.dice;
    p.tokens[ti] = to;

    const captured = [];
    if (to <= LAST_TRACK) {
      const g = globalIndex(p.color, to);
      if (!SAFE.has(g)) {
        for (const op of this.players) {
          if (op === p || op.left) continue;
          op.tokens.forEach((q, j) => {
            if (q >= 0 && q <= LAST_TRACK && globalIndex(op.color, q) === g) {
              op.tokens[j] = -1;
              captured.push({ pid: op.id, token: j, from: q });
            }
          });
        }
      }
    }
    this.lastMove = { id: ++this.moveId, pid: p.id, token: ti, from, to, captured };
    this.awaiting = false;
    this.legal = [];

    if (captured.length) {
      const names = [...new Set(captured.map(c => this.players.find(x => x.id === c.pid).name))];
      this.say(`${p.name} captured ${names.join(' & ')}!`);
    } else if (to === HOME) {
      this.say(`${p.name} brought a token home!`);
    }

    if (this.isDone(p)) {
      this.winners.push(p.id);
      const active = this.players.filter(x => this.isActive(x));
      if (active.length <= 1) {
        if (active.length === 1) this.winners.push(active[0].id);
        this.endGame();
        return;
      }
      this.say(`${p.name} finished in place #${this.winners.length}!`);
      this.nextTurn();
      return;
    }

    const extra = this.dice === 6 || captured.length > 0 || to === HOME;
    if (!extra) this.nextTurn();
  }
}

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon',
};

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', ch => { data += ch; if (data.length > 10000) { reject(new Error('Too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Bad JSON')); } });
  });
}

const cleanName = n => String(n || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 16) || 'Player';

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) {
      // unknown paths fall back to the app (so /?room=XXXX style links always work)
      return fs.readFile(path.join(PUBLIC, 'index.html'), (e2, b2) => {
        if (e2) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
        res.end(b2);
      });
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname;

  try {
    // Long-poll: returns the state as soon as its version differs from `since` (or after ~20s)
    if (req.method === 'GET' && route === '/api/poll') {
      const q = url.searchParams;
      const room = rooms.get(String(q.get('code') || '').toUpperCase());
      const player = room && room.auth(q.get('pid'), q.get('secret'));
      if (!player) return sendJSON(res, 404, { error: 'Room or player not found' });
      res.on('error', () => {});
      return room.poll(res, player.id, Number(q.get('since')));
    }

    if (req.method === 'POST' && route.startsWith('/api/')) {
      const body = await readBody(req);

      if (route === '/api/create') {
        const room = new Room(makeCode());
        rooms.set(room.code, room);
        const p = room.addPlayer(cleanName(body.name));
        return sendJSON(res, 200, { code: room.code, pid: p.id, secret: p.secret });
      }

      const room = rooms.get(String(body.code || '').toUpperCase().trim());
      if (!room) return sendJSON(res, 404, { error: 'Room not found. Check the code.' });
      room.lastActive = Date.now();

      if (route === '/api/join') {
        if (room.phase !== 'lobby') return sendJSON(res, 400, { error: 'That game has already started.' });
        if (room.players.length >= 4) return sendJSON(res, 400, { error: 'Room is full (4 players).' });
        const p = room.addPlayer(cleanName(body.name));
        room.broadcast();
        return sendJSON(res, 200, { code: room.code, pid: p.id, secret: p.secret });
      }

      const player = room.auth(body.pid, body.secret);
      if (!player) return sendJSON(res, 403, { error: 'You are not in this room.' });

      if (route === '/api/hello') return sendJSON(res, 200, { ok: true });

      if (route === '/api/action') {
        switch (body.type) {
          case 'start': room.start(player.id); break;
          case 'roll': room.roll(player.id); break;
          case 'auto': room.setAuto(player, body.on); break;
          case 'mode':
            if (player.id !== room.hostId) throw new Error('Only the host can change the mode');
            if (room.phase !== 'lobby') throw new Error('Change the mode before starting');
            if (!MODES[body.mode]) throw new Error('Unknown mode');
            room.mode = body.mode;
            break;
          case 'move': room.move(player.id, Number(body.token)); break;
          case 'restart':
            if (player.id !== room.hostId) throw new Error('Only the host can restart');
            room.phase = 'lobby'; room.resetGame();
            room.players = room.players.filter(p => !p.left);   // players who left are dropped
            room.players.forEach(p => { p.tokens = [-1, -1, -1, -1]; p.color = null; p.missed = 0; });
            break;
          case 'leave':
            if (room.phase === 'lobby') {
              room.players = room.players.filter(p => p.id !== player.id);
              if (room.hostId === player.id) room.hostId = room.players[0]?.id || null;
            } else {
              room.leaveGame(player);   // mid-game: forfeit; the others play on
            }
            break;
          default: throw new Error('Unknown action');
        }
        room.broadcast();
        if (room.players.every(p => p.left)) { room.stopTurnTimer(); rooms.delete(room.code); }
        return sendJSON(res, 200, { ok: true });
      }
      return sendJSON(res, 404, { error: 'Unknown endpoint' });
    }

    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, route);
    res.writeHead(405); res.end();
  } catch (e) {
    sendJSON(res, 400, { error: e.message || 'Error' });
  }
});

module.exports = { Room, MODES };
if (require.main !== module) return;   // loaded by a test: don't start the server

// Notice players going offline (their polls stop arriving)
setInterval(() => { for (const room of rooms.values()) room.checkOnline(); }, 4000);

// Remove idle rooms (no one connected for 3 hours)
setInterval(() => {
  const cutoff = Date.now() - 3 * 3600 * 1000;
  for (const [code, room] of rooms) {
    if (room.waiters.size === 0 && room.lastActive < cutoff) {
      room.stopTurnTimer();
      if (room.timer) clearTimeout(room.timer);
      rooms.delete(code);
    }
  }
}, 10 * 60 * 1000);

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Ludo server running!\n`);
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Same Wi-Fi (phone): http://${a.address}:${PORT}`);
    }
  }
  console.log(`\n  For friends elsewhere, run start-online.bat (uses a Cloudflare tunnel).\n`);
});
