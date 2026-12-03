// Ludo: rules, weighted dice and auto-play. The room (server.js) handles turns, timers and players.
const { isLucky } = require('./lucky');

const START = [0, 13, 26, 39];                 // track index where each color enters
const SAFE = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const LAST_TRACK = 50;                          // last progress on the shared track
const HOME = 56;                                // progress when a token is finished
const globalIndex = (k, p) => (START[k] + p) % 52;

// ---------- Weighted dice / game modes ----------
// Every face starts with weight 1, and each rule adds a boost on top:
//  capture  - per number d that lets one of my tokens land on an opponent (not on a safe square)
//  six      - per token I have more in base than my opponents (on average), added to 6
//  safety   - my token has an opponent 1-6 squares behind it: boost numbers that move it
//             onto a safe square or into my home lane
//  home     - a token needs exactly n to finish: boost n
//  comeback - scales all boosts by how far behind (bigger) or ahead (smaller) I am
//  streak   - same number twice in a row: its weight is cut by this fraction (applied by the room)
const MODES = {
  classic:  { label: 'Classic',  desc: 'Fair dice. Pure luck.',
              capture: 0,   six: 0,    safety: 0,   home: 0,   comeback: 0,   streak: 0 },
  balanced: { label: 'Balanced', desc: 'Gentle nudges: captures, getting out of base, escaping danger. The leader gets fewer.',
              capture: 0.5, six: 0.35, safety: 0.4, home: 0.4, comeback: 0.5, streak: 0.5 },
  chaos:    { label: 'Chaos',    desc: 'Captures everywhere, huge comebacks. Nobody is safe.',
              capture: 3.2, six: 1.2,  safety: 0,   home: 0.6, comeback: 1.5, streak: 0 },
};

// Lucky players: strong capture / escape / finishing boosts, extra 6s while tokens are in base,
// and opponents are much less likely to roll the number that would capture them.
const LUCKY = {
  capture: 2.5, six: 1.0, safety: 1.5, home: 1.5,
  sixPerBaseToken: 0.4,   // extra weight on 6 per token in base
  shieldFactor: 0.25,     // opponents' chance of a number that captures a lucky token is x0.25
};

class Ludo {
  static id = 'ludo';
  static label = 'Ludo';
  static desc = '2–4 players';
  static maxPlayers = 4;
  static MODES = MODES;
  static DEFAULT_MODE = 'balanced';
  static lobbyExtra() { return {}; }

  constructor(room) { this.room = room; }

  setup() {
    const layouts = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
    const order = layouts[this.room.players.length];
    this.room.players.forEach((p, i) => { p.color = order[i]; p.tokens = this.emptyTokens(); });
  }

  emptyTokens() { return [-1, -1, -1, -1]; }
  isDone(p) { return p.tokens.every(t => t === HOME); }
  publicExtra() { return {}; }

  // Is an opponent 1-6 squares behind track position g (and able to reach it)?
  threatenedAt(p, g) {
    return this.room.players.some(o => o !== p && !o.left && o.tokens.some(q => {
      if (q < 0 || q > LAST_TRACK) return false;
      const behind = (g - globalIndex(o.color, q) + 52) % 52;
      return behind >= 1 && behind <= 6 && q + behind <= LAST_TRACK;
    }));
  }

  // Pick the best legal token for the current dice (used by auto-play)
  chooseToken(p) {
    const r = this.room, d = r.dice;
    let best = r.legal[0], bestScore = -Infinity;
    for (const i of r.legal) {
      const from = p.tokens[i], to = from === -1 ? 0 : from + d;
      const onTrack = t => t >= 0 && t <= LAST_TRACK;
      const safeAt = t => t > LAST_TRACK || SAFE.has(globalIndex(p.color, t));
      let s = to / 10;                                       // small tiebreak: progress
      if (onTrack(to) && !safeAt(to)) {
        const g = globalIndex(p.color, to);
        const capture = r.players.some(o => o !== p && !o.left &&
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

  // Face weights for player p's next roll under the room's game mode
  diceWeights(p) {
    const r = this.room;
    const base = MODES[r.mode] || MODES[Ludo.DEFAULT_MODE];
    const lucky = isLucky(p);
    // Lucky players get at least the LUCKY boosts, whatever the mode
    const M = lucky
      ? Object.fromEntries(Object.keys(base).map(k => [k, typeof base[k] === 'number' ? Math.max(base[k], LUCKY[k] ?? 0) : base[k]]))
      : base;
    const boost = [0, 0, 0, 0, 0, 0, 0];
    const opps = r.players.filter(o => o !== p && !o.left);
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
    if (opps.length && r.sixes < 2) {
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
    return w;
  }

  legalMoves(p, dice) {
    const res = [];
    p.tokens.forEach((t, i) => {
      if (t === -1) { if (dice === 6) res.push(i); }
      else if (t < HOME && t + dice <= HOME) res.push(i);
    });
    return res;
  }

  // Called by the room after a roll (three 6s are already handled there)
  afterRoll(p) {
    const r = this.room;
    const legal = this.legalMoves(p, r.dice);
    if (legal.length === 0) {
      if (r.dice === 6) {
        r.say(`No moves — ${p.name} rolls again`);
        r.later(1100, () => {});
      } else {
        r.say(`No moves for ${p.name}`);
        r.later(1100, () => r.nextTurn());
      }
      return;
    }
    r.awaiting = true;
    r.legal = legal;
    // Auto-move when every option is equivalent (e.g. one token, or all in base)
    const distinct = new Set(legal.map(i => p.tokens[i]));
    if (distinct.size === 1) {
      r.later(650, () => this.doMove(p, legal[0]));
    }
  }

  doMove(p, ti) {
    const r = this.room;
    const from = p.tokens[ti];
    const to = from === -1 ? 0 : from + r.dice;
    p.tokens[ti] = to;

    const captured = [];
    if (to <= LAST_TRACK) {
      const g = globalIndex(p.color, to);
      if (!SAFE.has(g)) {
        for (const op of r.players) {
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
    r.lastMove = { id: ++r.moveId, pid: p.id, token: ti, from, to, captured };
    r.awaiting = false;
    r.legal = [];

    if (captured.length) {
      const names = [...new Set(captured.map(c => r.players.find(x => x.id === c.pid).name))];
      r.say(`${p.name} captured ${names.join(' & ')}!`);
    } else if (to === HOME) {
      r.say(`${p.name} brought a token home!`);
    }

    if (this.isDone(p)) {
      r.winners.push(p.id);
      const active = r.players.filter(x => r.isActive(x));
      if (active.length <= 1) {
        if (active.length === 1) r.winners.push(active[0].id);
        r.endGame();
        return;
      }
      r.say(`${p.name} finished in place #${r.winners.length}!`);
      r.nextTurn();
      return;
    }

    const extra = r.dice === 6 || captured.length > 0 || to === HOME;
    if (!extra) r.nextTurn();
  }
}

module.exports = Ludo;
