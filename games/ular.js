// Ular Tangga (snakes and ladders): rules, board layouts and weighted dice.
// The room (server.js) handles turns, timers, players, three-6s and auto-play.
const crypto = require('crypto');
const { isLucky } = require('./lucky');

const WALK_MS = 170;     // client animation time per square
const JUMP_MS = 900;     // client animation time for a ladder climb or snake slide

// Board sizes: an N x N board finishes on square N*N. `rolls` is about how many rolls
// one player needs to finish, which sets the game length; random boards must land near it.
const SIZES = {
  8:  { label: 'Quick',  desc: '8×8 · short game',     rolls: 24 },
  10: { label: 'Classic', desc: '10×10 · normal game', rolls: 37 },
  12: { label: 'Long',   desc: '12×12 · long game',    rolls: 52 },
};
const DEFAULT_SIZE = 10;

// The board everyone gets by default for each size: [from, to] pairs
const CLASSIC = {
  8: { size: 8,
    ladders: [[5, 19], [15, 46], [23, 54], [27, 43], [45, 61]],
    snakes:  [[56, 25], [55, 42], [52, 17], [39, 13], [38, 11], [33, 18], [20, 8]] },
  10: { size: 10,
    ladders: [[4, 25], [9, 31], [13, 46], [27, 55], [33, 49], [42, 63], [50, 69], [62, 81], [74, 92], [80, 99]],
    snakes:  [[97, 79], [93, 73], [89, 68], [76, 58], [66, 47], [54, 34], [45, 24], [38, 18], [17, 7]] },
  12: { size: 12,
    ladders: [[3, 38], [10, 33], [22, 47], [30, 52], [41, 63], [50, 75], [58, 84], [71, 94], [80, 103], [90, 112],
              [99, 124], [110, 135]],
    snakes:  [[142, 130], [137, 115], [128, 106], [108, 86], [96, 73], [87, 62], [77, 55], [66, 44], [56, 35], [45, 24]] },
};

// ---------- Weighted dice / game modes ----------
// For each face we look at where it would take me (after bounce, ladders and snakes):
//  ladder     - a face that lands on a ladder gets this boost
//  snakeAvoid - a face that lands on a snake loses this fraction of its weight
//  swing      - instead, if I'm ahead of the others, a snake face gets this boost
//  home       - the exact face that reaches the last square gets this boost
//  comeback   - scales the boosts by how far behind (bigger) or ahead (smaller) I am
//  streak     - same number twice in a row: its weight is cut by this fraction (applied by the room)
const MODES = {
  classic:  { label: 'Classic',  desc: 'Fair dice. Pure luck.',
              ladder: 0,   snakeAvoid: 0,   swing: 0,   home: 0,   comeback: 0,   streak: 0 },
  balanced: { label: 'Balanced', desc: 'Ladders a bit likelier, snakes a bit rarer. Whoever is behind gets more help.',
              ladder: 0.5, snakeAvoid: 0.3, swing: 0,   home: 0.5, comeback: 0.6, streak: 0.5 },
  chaos:    { label: 'Chaos',    desc: 'The leader gets pushed onto snakes, whoever is behind gets launched up ladders.',
              ladder: 2.5, snakeAvoid: 0,   swing: 2.5, home: 0.5, comeback: 1.5, streak: 0 },
};

// Lucky players: big ladder and finishing boosts, snakes almost never
const LUCKY = { ladder: 2.5, home: 2.5, snakeFactor: 0.12 };

const finishOf = board => board.size * board.size;
const bounce = (n, F) => n > F ? 2 * F - n : n;

// Average rolls one player needs to finish on this layout (to reject boards that drag or fly by)
function averageRolls(board, runs = 400) {
  const F = finishOf(board), jumps = new Map([...board.ladders, ...board.snakes]);
  let total = 0;
  for (let k = 0; k < runs; k++) {
    let pos = 0, n = 0;
    while (pos !== F && n < 2000) {
      const land = bounce(pos + 1 + Math.floor(Math.random() * 6), F);
      pos = jumps.get(land) ?? land;
      n++;
    }
    total += n;
  }
  return total / runs;
}

// A fresh random N x N layout: about 9 snakes and 9 ladders per 100 squares, no shared squares,
// each spanning at least one row, and a game length within 20% of the size's target
function randomBoard(size = DEFAULT_SIZE) {
  const N = SIZES[size] ? size : DEFAULT_SIZE, F = N * N, target = SIZES[N].rolls;
  const row = n => Math.floor((n - 1) / N);
  const pick = (lo, hi) => lo + crypto.randomInt(hi - lo + 1);
  const count = Math.round(0.09 * F);
  for (let attempt = 0; attempt < 400; attempt++) {
    const used = new Set([1, F]);
    const ladders = [], snakes = [];
    const nL = pick(count - 1, count + 1), nS = pick(count - 1, count + 1);
    for (let t = 0; ladders.length < nL && t < 800; t++) {
      const a = pick(2, F - N - 2), b = a + pick(N - 1, Math.round(3.5 * N));
      if (b > F - 1 || row(a) === row(b) || used.has(a) || used.has(b)) continue;
      used.add(a); used.add(b); ladders.push([a, b]);
    }
    for (let t = 0; snakes.length < nS && t < 800; t++) {
      const h = pick(N + 5, F - 1), tail = h - pick(N - 1, Math.round(4.5 * N));
      if (tail < 2 || row(tail) === row(h) || used.has(h) || used.has(tail)) continue;
      used.add(h); used.add(tail); snakes.push([h, tail]);
    }
    if (ladders.length < nL || snakes.length < nS) continue;
    const board = { size: N, ladders: ladders.sort((x, y) => x[0] - y[0]), snakes: snakes.sort((x, y) => y[0] - x[0]) };
    const avg = averageRolls(board);
    if (avg >= target * 0.8 && avg <= target * 1.2) return board;
  }
  return CLASSIC[N] || CLASSIC[DEFAULT_SIZE];
}

class Ular {
  static id = 'ular';
  static label = 'Ular Tangga';
  static desc = 'Snakes & ladders, 2–6 players';
  static maxPlayers = 6;
  static MODES = MODES;
  static DEFAULT_MODE = 'balanced';
  static CLASSIC = CLASSIC;
  static SIZES = SIZES;
  static DEFAULT_SIZE = DEFAULT_SIZE;
  static randomBoard = randomBoard;
  static averageRolls = averageRolls;
  // The board the next game will use: the room's random layout, or the classic one for its size
  static nextBoard(room) {
    const size = SIZES[room.boardSize] ? room.boardSize : DEFAULT_SIZE;
    return room.boardLayout && room.boardLayout.size === size ? room.boardLayout : CLASSIC[size];
  }
  static boardInfo(board) {
    return {
      board, classicBoard: board === CLASSIC[board.size], boardSize: board.size,
      sizes: Object.entries(SIZES).map(([n, z]) => ({ size: +n, label: z.label, desc: z.desc })),
    };
  }
  static lobbyExtra(room) { return Ular.boardInfo(Ular.nextBoard(room)); }

  constructor(room) {
    this.room = room;
    this.board = Ular.nextBoard(room);
    this.F = finishOf(this.board);
    this.jumps = new Map([...this.board.ladders, ...this.board.snakes]);
  }

  setup() { this.room.players.forEach((p, i) => { p.color = i; p.tokens = this.emptyTokens(); }); }
  emptyTokens() { return [0]; }          // 0 = waiting off the board, 1..N*N = square
  isDone(p) { return p.tokens[0] === this.F; }
  publicExtra() { return Ular.boardInfo(this.board); }

  // Where a roll of d from pos lands (after bouncing off the last square) and ends up (after a ladder/snake)
  dest(pos, d) {
    const land = bounce(pos + d, this.F);
    return { land, end: this.jumps.get(land) ?? land };
  }

  diceWeights(p) {
    const r = this.room;
    const base = MODES[r.mode] || MODES[Ular.DEFAULT_MODE];
    const lucky = isLucky(p);
    const M = lucky ? { ...base, ladder: Math.max(base.ladder, LUCKY.ladder), home: Math.max(base.home, LUCKY.home) } : base;
    const pos = p.tokens[0];
    const opps = r.players.filter(o => o !== p && r.isActive(o));
    const gap = opps.length ? opps.reduce((s, o) => s + o.tokens[0], 0) / opps.length - pos : 0;   // >0: I'm behind
    let scale = M.comeback ? Math.min(3, Math.max(0.2, 1 + M.comeback * gap / (0.4 * this.F))) : 1;
    if (lucky) scale = Math.max(scale, 1);

    const w = [0];
    for (let d = 1; d <= 6; d++) {
      const { land, end } = this.dest(pos, d);
      let x = 1;
      if (end > land) x += M.ladder * scale;
      if (end < land) {
        if (lucky) x *= LUCKY.snakeFactor;
        else if (M.swing && gap < 0) x += M.swing * Math.min(1, -gap / (0.25 * this.F));   // leaders get pushed onto snakes
        else x *= 1 - M.snakeAvoid * Math.min(1, scale);
      }
      if (end === this.F) x += M.home * scale;
      w.push(x);
    }
    return w;
  }

  // Called by the room after a roll (three 6s are already handled there)
  afterRoll(p) { this.room.later(600, () => this.doMove(p)); }

  doMove(p) {
    const r = this.room, d = r.dice, from = p.tokens[0];
    const { land, end } = this.dest(from, d);
    const path = [];
    for (let i = 1; i <= d; i++) path.push(bounce(from + i, this.F));
    p.tokens[0] = end;
    const jump = end > land ? 'ladder' : end < land ? 'snake' : null;
    r.lastMove = { id: ++r.moveId, pid: p.id, token: 0, from, to: end, land, path, jump, captured: [] };

    const finish = () => {
      if (end === this.F) return this.finish(p);
      if (d !== 6) r.nextTurn();          // a 6 rolls again
    };
    const walkMs = path.length * WALK_MS + 150;
    if (!jump) return r.later(walkMs, finish);
    r.later(walkMs, () => {
      r.say(jump === 'ladder' ? `${p.name} climbed a ladder! ${land} → ${end}` : `${p.name} got bitten by a snake! ${land} → ${end}`);
      r.later(JUMP_MS, finish);
    });
  }

  // First to the last square wins; everyone else is ranked by how far they got
  finish(p) {
    const r = this.room;
    r.winners.push(p.id);
    const rest = r.players.filter(x => x !== p && !x.left).sort((a, b) => b.tokens[0] - a.tokens[0]);
    for (const x of rest) r.winners.push(x.id);
    r.endGame();
  }
}

module.exports = Ular;
