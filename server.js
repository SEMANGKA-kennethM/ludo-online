// Ludo & Ular Tangga online server — no dependencies. Run: node server.js
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC = path.join(__dirname, 'public');

// ---------- Games ----------
const Ludo = require('./games/ludo');
const Ular = require('./games/ular');
const GAMES = { ludo: Ludo, ular: Ular };
const DEFAULT_GAME = 'ludo';

// Boom Boom (solo block puzzle) keeps its games and leaderboard here. The N100 at home pulls a copy
// through /api/sync (protected by SYNC_TOKEN) and pushes it back after a restart.
const { BoomStore } = require('./games/boom');
const boom = new BoomStore();
const SYNC_TOKEN = process.env.SYNC_TOKEN || '';
if (!SYNC_TOKEN) boom.restored = true;   // no N100 sync configured: nothing to wait for

// ---------- Turn timer ----------
const TURN_MS = (Number(process.env.TURN_SECONDS) || 20) * 1000;   // time to roll, and again to pick a token
const AFK_LIMIT = 3;        // missed turns in a row before others are offered "Leave game"
// Auto-play waits a random 1.0-3.0 s (0.1 s steps) before each roll or move, so it looks like a person
const autoDelay = () => (10 + Math.floor(Math.random() * 21)) * 100;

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
  constructor(code, gameId) {
    this.code = code;
    this.players = [];
    this.hostId = null;
    this.phase = 'lobby';
    this.gameId = GAMES[gameId] ? gameId : DEFAULT_GAME;
    this.mode = GAMES[this.gameId].DEFAULT_MODE;
    this.game = null;           // rules for the game in progress (created on start)
    this.boardLayout = null;    // Ular Tangga random layout for the next game (null = classic)
    this.boardSize = Ular.DEFAULT_SIZE;   // Ular Tangga board size (8, 10 or 12)
    this.waiters = new Set();   // pending long-poll requests: { res, pid, timer }
    this.lastSeen = {};         // pid -> time of last poll
    this.version = 0;
    this.onlineSig = '';
    this.lastActive = Date.now();
    this.resetGame();
  }

  get G() { return GAMES[this.gameId]; }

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

  // ---------- Game choice (lobby) ----------
  setGame(id) {
    const G = GAMES[id];
    if (!G) throw new Error('Unknown game');
    if (this.phase !== 'lobby') throw new Error('Change the game before starting');
    if (this.players.length > G.maxPlayers) throw new Error(`${G.label} is for up to ${G.maxPlayers} players`);
    if (id === this.gameId) return;
    this.gameId = id;
    this.mode = G.DEFAULT_MODE;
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
      if (this.awaiting) this.game.doMove(p, this.game.chooseToken(p));
      else this.roll(p.id);
    } catch { /* state changed underneath us; the next broadcast re-arms */ }
    this.broadcast();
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
    const p = { id: newId(), secret: newSecret(), name, color: null, tokens: [], missed: 0, left: false };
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
    const G = this.G;
    const inGame = this.phase !== 'lobby' && this.game;
    return {
      code: this.code,
      phase: this.phase,
      hostId: this.hostId,
      game: this.gameId,
      games: Object.values(GAMES).map(g => ({ id: g.id, label: g.label, desc: g.desc, max: g.maxPlayers })),
      maxPlayers: G.maxPlayers,
      players: this.players.map(p => ({
        id: p.id, name: p.name, color: p.color, tokens: p.tokens,
        online: this.isOnline(p.id),
        rank: this.winners.indexOf(p.id) + 1 || null,
        missed: p.missed, left: p.left, auto: p.id === viewerPid && !!p.auto,
      })),
      mode: this.mode,
      modes: Object.entries(G.MODES).map(([id, m]) => ({ id, label: m.label, desc: m.desc })),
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
      ...(inGame ? this.game.publicExtra() : G.lobbyExtra(this)),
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
    const G = this.G;
    if (this.players.length > G.maxPlayers) throw new Error(`${G.label} is for up to ${G.maxPlayers} players`);
    this.resetGame();
    this.game = new G(this);
    this.players.forEach(p => { p.missed = 0; p.left = false; p.recentRolls = []; p.auto = false; });
    this.game.setup();
    this.phase = 'playing';
    this.turn = crypto.randomInt(this.players.length);
    this.say(`${this.players[this.turn].name} goes first`);
  }

  current() { return this.players[this.turn]; }
  isActive(p) { return !p.left && !this.game.isDone(p); }

  // Face weights come from the game; the no-streaks rule is shared
  weightedRoll(p) {
    const w = this.game.diceWeights(p);
    const M = this.G.MODES[this.mode] || {};
    const [x, y] = p.recentRolls || [];
    if (M.streak && x && x === y) w[x] *= 1 - M.streak;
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
    p.tokens = this.game.emptyTokens();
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
    this.game.afterRoll(p);
  }

  move(pid, ti) {
    if (this.phase !== 'playing') throw new Error('Game not running');
    const p = this.current();
    if (p.id !== pid) throw new Error('Not your turn');
    if (!this.awaiting || this.timer) throw new Error('Roll first');
    if (!this.legal.includes(ti)) throw new Error('That token cannot move');
    p.missed = 0;
    this.game.doMove(p, ti);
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

function readBody(req, limit = 10000) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', ch => { data += ch; if (data.length > limit) { reject(new Error('Too large')); req.destroy(); } });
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

    // ---------- Boom Boom (solo) ----------
    if (route.startsWith('/api/boom/')) {
      if (req.method === 'GET' && route === '/api/boom/top') return sendJSON(res, 200, boom.top(url.searchParams.get('name')));
      if (req.method !== 'POST') return sendJSON(res, 405, { error: 'Use POST' });
      const body = await readBody(req, 50000);
      if (route === '/api/boom/start') {
        return sendJSON(res, 200, boom.start(cleanName(body.name), String(body.device || '').slice(0, 40), !!body.fresh));
      }
      if (route === '/api/boom/act') {
        return sendJSON(res, 200, boom.act(String(body.gid), String(body.token), Number(body.from), body.actions));
      }
      return sendJSON(res, 404, { error: 'Unknown endpoint' });
    }

    // ---------- Sync for the N100 (pull a copy; push it back after a restart) ----------
    if (route.startsWith('/api/sync/')) {
      if (!SYNC_TOKEN || req.headers.authorization !== 'Bearer ' + SYNC_TOKEN) return sendJSON(res, 404, { error: 'Not found' });
      if (req.method === 'GET' && route === '/api/sync/export') {
        const q = url.searchParams;
        if (q.get('boot') === boom.bootId && Number(q.get('rev')) === boom.rev) { res.writeHead(204); return res.end(); }
        return sendJSON(res, 200, { bootId: boom.bootId, rev: boom.rev, restored: boom.restored, data: boom.exportData() });
      }
      if (req.method === 'POST' && route === '/api/sync/import') {
        const body = await readBody(req, 50 * 1024 * 1024);
        return sendJSON(res, 200, { ok: true, ...boom.importData(body), bootId: boom.bootId, rev: boom.rev });
      }
      if (req.method === 'POST' && route === '/api/sync/remove') {   // admin: drop a name (test runs, rude names)
        const body = await readBody(req);
        return sendJSON(res, 200, { ok: true, ...boom.remove(body.name) });
      }
      return sendJSON(res, 404, { error: 'Not found' });
    }

    if (req.method === 'POST' && route.startsWith('/api/')) {
      const body = await readBody(req);

      if (route === '/api/create') {
        const room = new Room(makeCode(), body.game);
        rooms.set(room.code, room);
        const p = room.addPlayer(cleanName(body.name));
        return sendJSON(res, 200, { code: room.code, pid: p.id, secret: p.secret });
      }

      const room = rooms.get(String(body.code || '').toUpperCase().trim());
      if (!room) return sendJSON(res, 404, { error: 'Room not found. Check the code.' });
      room.lastActive = Date.now();

      if (route === '/api/join') {
        if (room.phase !== 'lobby') return sendJSON(res, 400, { error: 'That game has already started.' });
        const max = room.G.maxPlayers;
        if (room.players.length >= max) return sendJSON(res, 400, { error: `Room is full (${max} players).` });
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
            if (!room.G.MODES[body.mode]) throw new Error('Unknown mode');
            room.mode = body.mode;
            break;
          case 'game':
            if (player.id !== room.hostId) throw new Error('Only the host can change the game');
            room.setGame(body.game);
            break;
          case 'board':   // Ular Tangga layout for the next game: classic or a fresh random one
            if (player.id !== room.hostId) throw new Error('Only the host can change the board');
            if (room.phase === 'playing') throw new Error('Change the board between games');
            room.boardLayout = body.layout === 'classic' ? null : Ular.randomBoard(room.boardSize);
            break;
          case 'size':    // Ular Tangga board size; switches to that size's classic board
            if (player.id !== room.hostId) throw new Error('Only the host can change the board');
            if (room.phase === 'playing') throw new Error('Change the board between games');
            if (!Ular.SIZES[body.size]) throw new Error('Unknown board size');
            room.boardSize = Number(body.size);
            room.boardLayout = null;
            break;
          case 'move': room.move(player.id, Number(body.token)); break;
          case 'restart':
            if (player.id !== room.hostId) throw new Error('Only the host can restart');
            if (body.shuffle) room.boardLayout = Ular.randomBoard(room.boardSize);
            room.phase = 'lobby'; room.resetGame();
            room.players = room.players.filter(p => !p.left);   // players who left are dropped
            room.players.forEach(p => { p.tokens = []; p.color = null; p.missed = 0; });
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

module.exports = { Room, GAMES };
if (require.main !== module) return;   // loaded by a test: don't start the server

// Notice players going offline (their polls stop arriving)
setInterval(() => { for (const room of rooms.values()) room.checkOnline(); }, 4000);

// Drop Boom Boom games nobody has touched in 30 days (they count on the leaderboard)
setInterval(() => boom.cleanup(), 6 * 3600 * 1000);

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
  console.log(`\n  Ludo & Ular Tangga server running!\n`);
  console.log(`  On this computer:   http://localhost:${PORT}`);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Same Wi-Fi (phone): http://${a.address}:${PORT}`);
    }
  }
  console.log(`\n  For friends elsewhere, run start-online.bat (uses a Cloudflare tunnel).\n`);
});
