// Boom Boom game engine: 8x8 block puzzle. The same file runs in the browser (window.BoomCore)
// and on the server (require), so the server can replay a game's moves and trust the score.
// Everything random comes from a seeded generator kept in the state, so a seed plus the list
// of actions always rebuilds exactly the same game.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BoomCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const N = 8, CELLS = N * N;
  const COLORS = 7;                                   // block colors 1..7 (0 = empty)
  // Clear points by lines cleared in one placement (6+ = last), multiplied by the combo.
  // Matched to real play: a 2-line clear scored +143 at combo 2 and +714 at combo 9.
  const LINE_POINTS = [0, 40, 78, 120, 165, 210, 260];
  const COMBO_GRACE = 3;                              // placements in a row without a clear that end a combo
  const BOARD_CLEAR_BONUS = 360;
  const START_HINTS = 3, START_LIVES = 5;
  const RAMP_PLACEMENTS = 150;                        // difficulty reaches its maximum after this many placements

  // ---------- Pieces ----------
  // Shapes as text rows ('#' = block). Each orientation is its own piece (no rotating in play).
  // tier: 0 easy filler ... 3 hardest. Families are picked by tier weight, then an orientation.
  // rare: extra weight factor for families that should show up less often (the diagonals: 1/5 as often).
  const FAMILIES = [
    { name: 'single',   tier: 0, shapes: [['#']] },
    { name: 'line2',    tier: 0, shapes: [['##'], ['#', '#']] },
    { name: 'line3',    tier: 0, shapes: [['###'], ['#', '#', '#']] },
    { name: 'line4',    tier: 1, shapes: [['####'], ['#', '#', '#', '#']] },
    { name: 'line5',    tier: 2, shapes: [['#####'], ['#', '#', '#', '#', '#']] },
    { name: 'square2',  tier: 0, shapes: [['##', '##']] },
    { name: 'square3',  tier: 3, shapes: [['###', '###', '###']] },
    { name: 'rect',     tier: 2, shapes: [['###', '###'], ['##', '##', '##']] },
    { name: 'corner3',  tier: 0, shapes: [['##', '#.'], ['##', '.#'], ['#.', '##'], ['.#', '##']] },
    { name: 'L4',       tier: 1, shapes: [['#.', '#.', '##'], ['.#', '.#', '##'], ['##', '#.', '#.'], ['##', '.#', '.#'],
                                          ['###', '#..'], ['###', '..#'], ['#..', '###'], ['..#', '###']] },
    { name: 'corner5',  tier: 2, shapes: [['###', '#..', '#..'], ['###', '..#', '..#'], ['#..', '#..', '###'], ['..#', '..#', '###']] },
    { name: 'T',        tier: 1, shapes: [['###', '.#.'], ['.#.', '###'], ['#.', '##', '#.'], ['.#', '##', '.#']] },
    { name: 'SZ',       tier: 1, shapes: [['.##', '##.'], ['##.', '.##'], ['#.', '##', '.#'], ['.#', '##', '#.']] },
    { name: 'diag2',    tier: 1, rare: 0.2, shapes: [['#.', '.#'], ['.#', '#.']] },
    { name: 'diag3',    tier: 2, rare: 0.2, shapes: [['#..', '.#.', '..#'], ['..#', '.#.', '#..']] },
  ];
  const PIECES = [];          // id -> { id, family, tier, cells: [[r,c]...], h, w }
  FAMILIES.forEach((f, fi) => {
    f.ids = [];
    for (const rows of f.shapes) {
      const cells = [];
      rows.forEach((row, r) => [...row].forEach((ch, c) => { if (ch === '#') cells.push([r, c]); }));
      const p = { id: PIECES.length, family: fi, tier: f.tier, cells, h: rows.length, w: rows[0].length };
      PIECES.push(p); f.ids.push(p.id);
    }
  });
  const SINGLE = FAMILIES[0].ids[0];

  // ---------- Random numbers (mulberry32, state kept in st.rng) ----------
  function rand(st) {
    st.rng = (st.rng + 0x6D2B79F5) >>> 0;
    let t = st.rng;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const randInt = (st, n) => Math.floor(rand(st) * n);

  // ---------- Board helpers ----------
  function canPlace(board, pid, r, c) {
    const p = PIECES[pid];
    if (r < 0 || c < 0 || r + p.h > N || c + p.w > N) return false;
    for (const [dr, dc] of p.cells) if (board[(r + dr) * N + c + dc]) return false;
    return true;
  }
  function fitsAnywhere(board, pid) {
    const p = PIECES[pid];
    for (let r = 0; r + p.h <= N; r++) for (let c = 0; c + p.w <= N; c++) if (canPlace(board, pid, r, c)) return true;
    return false;
  }
  // Full rows and columns on a board
  function fullLines(board) {
    const rows = [], cols = [];
    for (let i = 0; i < N; i++) {
      let fr = true, fc = true;
      for (let j = 0; j < N; j++) { if (!board[i * N + j]) fr = false; if (!board[j * N + i]) fc = false; }
      if (fr) rows.push(i);
      if (fc) cols.push(i);
    }
    return { rows, cols };
  }
  // Put a piece down (color v) and clear full lines; returns the cleared lines. Mutates board.
  function putAndClear(board, pid, r, c, v) {
    for (const [dr, dc] of PIECES[pid].cells) board[(r + dr) * N + c + dc] = v;
    const lines = fullLines(board);
    for (const i of lines.rows) for (let j = 0; j < N; j++) board[i * N + j] = 0;
    for (const i of lines.cols) for (let j = 0; j < N; j++) board[j * N + i] = 0;
    return lines;
  }

  // Can every piece in `ids` be placed, in some order? clears=false means without any line clearing
  // (the board only fills up). `budget` caps the search so it always stays quick.
  function canPlaceAll(board, ids, clears, budget = { n: 60000 }) {
    if (ids.length === 0) return true;
    const tried = new Set();
    for (let k = 0; k < ids.length; k++) {
      const pid = ids[k];
      if (tried.has(pid)) continue;            // same piece twice: one order is enough
      tried.add(pid);
      const rest = ids.slice(0, k).concat(ids.slice(k + 1));
      const p = PIECES[pid];
      for (let r = 0; r + p.h <= N; r++) for (let c = 0; c + p.w <= N; c++) {
        if (!canPlace(board, pid, r, c)) continue;
        if (--budget.n < 0) return false;
        const b = board.slice();
        if (clears) putAndClear(b, pid, r, c, 1);
        else for (const [dr, dc] of p.cells) b[(r + dr) * N + c + dc] = 1;
        if (canPlaceAll(b, rest, clears, budget)) return true;
      }
    }
    return false;
  }
  const solvable = (board, ids) => canPlaceAll(board, ids, true);
  const directFit = (board, ids) => canPlaceAll(board, ids, false);

  // ---------- Dealing ----------
  const difficulty = st => Math.min(1, st.placed / RAMP_PLACEMENTS);

  function pickPiece(st, d, easy) {
    // tier weights shift from small pieces toward big/awkward ones as the game goes on
    const tierW = easy ? [1.4, 1.0, 0, 0] : [1.2 - 0.6 * d, 1.0, 0.45 + 0.65 * d, 0.15 + 0.5 * d];
    let total = 0;
    const w = f => tierW[f.tier] * (f.rare || 1);
    for (const f of FAMILIES) total += w(f);
    let x = rand(st) * total;
    let fam = FAMILIES[0];
    for (const f of FAMILIES) { x -= w(f); if (x < 0) { fam = f; break; } }
    return fam.ids[randInt(st, fam.ids.length)];
  }

  // A piece that would clear a line right now, if there is one (the early-game helper)
  function lineMaker(st) {
    const opts = [];
    for (const p of PIECES) {
      for (let r = 0; r + p.h <= N; r++) for (let c = 0; c + p.w <= N; c++) {
        if (!canPlace(st.board, p.id, r, c)) continue;
        const b = st.board.slice();
        const l = putAndClear(b, p.id, r, c, 1);
        if (l.rows.length + l.cols.length) { opts.push(p.id); r = N; break; }
      }
    }
    return opts.length ? opts[randInt(st, opts.length)] : null;
  }

  // Deal 3 new pieces. Normal deals are always placeable in some order (maybe needing clears from
  // the first pieces); later in the game more deals need those clears. Easy deals (a life) fit directly.
  function deal(st, easy) {
    const d = difficulty(st);
    let ids = null;
    for (let attempt = 0; attempt < 80 && !ids; attempt++) {
      const pick = [];
      for (let k = 0; k < 3; k++) {
        if (!easy && k === 0 && rand(st) < 0.3 * (1 - d)) { const m = lineMaker(st); if (m !== null) { pick.push(m); continue; } }
        pick.push(pickPiece(st, d, easy));
      }
      if (easy) { if (directFit(st.board, pick)) ids = pick; continue; }
      if (!solvable(st.board, pick)) continue;
      if (!directFit(st.board, pick) && rand(st) > 0.15 + 0.6 * d) continue;
      ids = pick;
    }
    if (!ids) {
      // Board is nearly full: fall back to the smallest pieces that still work
      const small = FAMILIES.filter(f => f.tier === 0).flatMap(f => f.ids);
      for (let attempt = 0; attempt < 40 && !ids; attempt++) {
        const pick = [0, 1, 2].map(() => small[randInt(st, small.length)]);
        if (solvable(st.board, pick)) ids = pick;
      }
      if (!ids) ids = [SINGLE, SINGLE, SINGLE];
    }
    st.slots = ids.map(p => ({ p, col: 1 + randInt(st, COLORS) }));
    st.setNo++;
  }

  // ---------- Game ----------
  function create(seed) {
    const st = {
      v: 1, seed: seed >>> 0, rng: seed >>> 0, board: new Array(CELLS).fill(0), slots: [null, null, null],
      score: 0, combo: 0, sinceClear: 0, mult: 1, boardClears: 0, placed: 0, setNo: 0,
      hints: START_HINTS, lives: START_LIVES, stuck: false, over: false, start: 'empty', hint: null,
    };
    // Start on an empty board, or with some blocks already scattered in one color (never a full line)
    if (rand(st) < 0.5) {
      st.start = 'scatter';
      const col = 1 + randInt(st, COLORS);
      const target = 10 + randInt(st, 10);
      let filled = 0;
      const scatterIds = ['single', 'line2', 'line3', 'square2', 'corner3', 'L4', 'T']
        .flatMap(name => FAMILIES.find(f => f.name === name).ids);
      for (let tries = 0; tries < 200 && filled < target; tries++) {
        const id = scatterIds[randInt(st, scatterIds.length)];
        const p = PIECES[id];
        const r = randInt(st, N - p.h + 1), c = randInt(st, N - p.w + 1);
        if (!canPlace(st.board, id, r, c)) continue;
        const b = st.board.slice();
        for (const [dr, dc] of p.cells) b[(r + dr) * N + c + dc] = col;
        const l = fullLines(b);
        if (l.rows.length || l.cols.length) continue;
        st.board = b; filled += p.cells.length;
      }
    }
    deal(st, false);
    return st;
  }

  const clone = st => JSON.parse(JSON.stringify(st));
  const remaining = st => st.slots.filter(Boolean).map(s => s.p);
  const isStuck = st => !remaining(st).some(pid => fitsAnywhere(st.board, pid));

  // The sign: the pieces left can't all go in without clearing a line first
  const needsClear = st => !st.over && !directFit(st.board, remaining(st));

  // Best move for the hint: keep the rest placeable, clear lines, keep the board open
  function bestMove(st) {
    let best = null, bestScore = -Infinity;
    st.slots.forEach((slot, s) => {
      if (!slot) return;
      const p = PIECES[slot.p];
      const rest = st.slots.filter((x, k) => x && k !== s).map(x => x.p);
      for (let r = 0; r + p.h <= N; r++) for (let c = 0; c + p.w <= N; c++) {
        if (!canPlace(st.board, slot.p, r, c)) continue;
        const b = st.board.slice();
        const l = putAndClear(b, slot.p, r, c, 1);
        const lines = l.rows.length + l.cols.length;
        let score = lines * 60 + p.cells.length;
        if (canPlaceAll(b, rest, true, { n: 8000 })) score += 1000;
        // openness: empty cells and how many of the bigger shapes could still fit
        let empty = 0; for (const v of b) if (!v) empty++;
        score += empty * 0.5;
        if (fitsAnywhere(b, FAMILIES[6].ids[0])) score += 25;     // 3x3 still fits
        if (fitsAnywhere(b, FAMILIES[4].ids[0])) score += 8;
        if (fitsAnywhere(b, FAMILIES[4].ids[1])) score += 8;
        if (score > bestScore) { bestScore = score; best = { s, r, c }; }
      }
    });
    return best;
  }

  // Apply one action. a = { t: 'p', s, r, c } place | { t: 'h' } hint | { t: 'l' } use a life | { t: 'e' } end game.
  // Returns details for animation, or { error }.
  function apply(st, a) {
    if (st.over) return { error: 'Game over' };
    if (a.t === 'p') {
      const slot = st.slots[a.s];
      if (!slot) return { error: 'No piece there' };
      if (!canPlace(st.board, slot.p, a.r, a.c)) return { error: 'Does not fit' };
      const p = PIECES[slot.p];
      const lines = putAndClear(st.board, slot.p, a.r, a.c, slot.col);
      const n = lines.rows.length + lines.cols.length;
      let gain = p.cells.length, linePts = 0, boardClear = false;
      if (n) {
        st.combo += 1;
        st.sinceClear = 0;
        linePts = LINE_POINTS[Math.min(n, 6)] * st.combo;
        gain += linePts;
        boardClear = st.board.every(v => !v);
        if (boardClear) gain += BOARD_CLEAR_BONUS;
      }
      else if (++st.sinceClear >= COMBO_GRACE) st.combo = 0;   // 3 placements without a clear end the combo
      gain *= st.mult;
      if (boardClear) { st.mult += 1; st.boardClears += 1; }
      st.score += gain;
      st.placed += 1;
      st.slots[a.s] = null;
      st.hint = null;
      let dealt = false;
      if (st.slots.every(x => !x)) {
        deal(st, false);
        dealt = true;
      }
      st.stuck = isStuck(st);
      if (st.stuck && st.lives === 0) st.over = true;
      return { lines, gain, boardClear, dealt, combo: st.combo };
    }
    if (a.t === 'h') {
      if (st.hints <= 0) return { error: 'No hints left' };
      st.hints -= 1;
      st.hint = bestMove(st);
      return { hint: st.hint };
    }
    if (a.t === 'l') {
      if (!st.stuck) return { error: 'You can still move' };
      if (st.lives <= 0) return { error: 'No lives left' };
      st.lives -= 1;
      st.hint = null;
      deal(st, true);
      st.stuck = isStuck(st);
      if (st.stuck && st.lives === 0) st.over = true;
      return { dealt: true };
    }
    if (a.t === 'e') { st.over = true; return {}; }
    return { error: 'Unknown action' };
  }

  function replay(seed, actions) {
    const st = create(seed);
    for (const a of actions) { const r = apply(st, a); if (r.error) throw new Error(r.error); }
    return st;
  }

  return {
    N, COLORS, PIECES, FAMILIES, LINE_POINTS, COMBO_GRACE, START_HINTS, START_LIVES,
    create, clone, apply, replay, canPlace, fitsAnywhere, fullLines, putAndClear,
    solvable, directFit, needsClear, isStuck, bestMove, remaining, difficulty,
  };
});
