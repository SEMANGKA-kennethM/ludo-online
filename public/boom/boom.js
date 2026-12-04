// Boom Boom screen: plays the game locally with BoomCore (instant), and sends every action to the
// server, which replays it with the same engine. Resumes the unfinished game for this device/name.
(() => {
  'use strict';
  const Core = window.BoomCore;
  const N = Core.N;
  const $ = id => document.getElementById(id);

  const deviceId = localStorage.getItem('boom.device') || (() => {
    const d = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem('boom.device', d);
    return d;
  })();

  async function post(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }

  // ---------- State ----------
  let game = null;          // { gid, token, seed, name }
  let st = null;            // engine state
  let sent = 0;             // actions the server has
  let pending = [];         // actions not yet confirmed by the server
  let sending = false;
  let onExit = () => {};
  let best = 0;

  // ---------- Layout ----------
  const grid = $('bbGrid'), wrap = $('bbBoardWrap'), tray = $('bbTray');
  const cells = [];
  for (let i = 0; i < N * N; i++) { const d = document.createElement('div'); d.className = 'bb-cell'; grid.append(d); cells.push(d); }
  let cell = 40;
  const PAD = 4;

  function size() {
    const w = wrap.clientWidth, h = wrap.clientHeight;
    const s = Math.floor(Math.min(w, h));
    if (s <= 0) return;
    grid.style.width = grid.style.height = s + 'px';
    cell = (s - 2 * PAD) / N;       // spacing between cell starts (grid padding is PAD px)
    renderTray();
  }
  new ResizeObserver(size).observe(wrap);

  // ---------- Rendering ----------
  // Block colors (same order as the .c1-.c7 classes in boom.css)
  const HEX = ['', '#ff4d4f', '#ff9f1a', '#ffd21f', '#38c172', '#26b5ff', '#5b6cff', '#c56cf0'];
  let mono = false;

  function renderBoard(preview) {
    // The sign: when these pieces can't all go in without a clear, every block turns one color
    mono = !st.over && !st.stuck && Core.needsClear(st);
    grid.classList.toggle('mono', mono);
    if (mono) grid.style.setProperty('--mono', HEX[1 + (st.setNo * 3 + st.placed) % 7]);
    const hintCells = new Set();
    if (st.hint && st.slots[st.hint.s]) {
      for (const [dr, dc] of Core.PIECES[st.slots[st.hint.s].p].cells) hintCells.add((st.hint.r + dr) * N + st.hint.c + dc);
    }
    for (let i = 0; i < N * N; i++) {
      const v = st.board[i];
      let cls = 'bb-cell' + (v ? ' f c' + v : '');
      if (preview) {
        // the piece's shadow, and the lines it would clear lit up in its color
        if (preview.clear.has(i)) cls = 'bb-cell f wc c' + preview.col;
        else if (preview.cells.has(i)) cls = 'bb-cell f pv c' + preview.col;
      }
      if (hintCells.has(i) && !v) cls += ' hint';
      cells[i].className = cls;
    }
  }

  function pieceEl(slot, size) {
    const p = Core.PIECES[slot.p];
    const el = document.createElement('div');
    el.className = 'bb-piece';
    el.style.width = p.w * size + 'px';
    el.style.height = p.h * size + 'px';
    for (const [r, c] of p.cells) {
      const b = document.createElement('i');
      b.className = 'c' + slot.col;
      b.style.left = c * size + 'px'; b.style.top = r * size + 'px';
      b.style.width = b.style.height = size + 'px';
      el.append(b);
    }
    return el;
  }

  function renderTray() {
    if (!st) return;
    const slotW = tray.clientWidth / 3;
    const small = Math.min(cell * 0.55, (slotW - 12) / 5);
    [...tray.children].forEach((slotDiv, s) => {
      slotDiv.innerHTML = '';
      const slot = st.slots[s];
      slotDiv.classList.toggle('empty', !slot);
      slotDiv.classList.toggle('hinted', !!(st.hint && st.hint.s === s));
      if (!slot) return;
      const el = pieceEl(slot, small);
      el.classList.toggle('nofit', !Core.fitsAnywhere(st.board, slot.p));
      slotDiv.append(el);
    });
  }

  function renderHud() {
    $('bbScore').textContent = st.score.toLocaleString();
    $('bbBest').textContent = Math.max(best, st.score).toLocaleString();
    $('bbLives').textContent = '❤ ' + st.lives;
    $('bbHint').textContent = `💡 Hint (${st.hints})`;
    $('bbHint').disabled = st.hints <= 0 || st.stuck || st.over;
    const combo = $('bbCombo');
    combo.classList.toggle('hidden', st.combo < 2);
    combo.textContent = `Combo ×${st.combo}`;
    // heart behind the score while a combo runs; it fades on the last placement before the combo ends
    const heart = $('bbHeart');
    heart.classList.toggle('on', st.combo >= 1);
    heart.classList.toggle('warn', st.combo >= 1 && st.sinceClear === Core.COMBO_GRACE - 1);
    const mult = $('bbMult');
    mult.classList.toggle('hidden', st.mult < 2);
    mult.textContent = `Board bonus ×${st.mult}`;
    $('bbStuck').classList.toggle('hidden', !(st.stuck && !st.over));
    $('bbLifeBtn').textContent = `❤ Use a life (${st.lives} left)`;
  }

  function render() { renderBoard(); renderTray(); renderHud(); }

  function floatText(text, big, cls = '') {
    const f = document.createElement('div');
    f.className = 'bb-pop' + (big ? ' big' : '') + (cls ? ' ' + cls : '');
    f.textContent = text;
    $('bbFloat').append(f);
    setTimeout(() => f.remove(), big ? 1600 : 1000);
  }

  // Cleared blocks pop on loose copies above the board, so the game never waits for the animation
  function burst(boomed) {
    const wrap = $('bbBoardWrap').getBoundingClientRect();
    for (const [i, col] of boomed) {
      const r = cells[i].getBoundingClientRect();
      const b = document.createElement('div');
      b.className = 'bb-cell f boom bb-burst c' + col;
      Object.assign(b.style, { left: r.left - wrap.left + 'px', top: r.top - wrap.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      $('bbBoardWrap').append(b);
      setTimeout(() => b.remove(), 400);
    }
  }

  // ---------- Actions ----------
  function act(a) {
    const before = st.board.slice();
    const placing = a.t === 'p' ? st.slots[a.s] : null;
    const wasMono = a.t === 'p' && mono;
    const res = Core.apply(st, a);
    if (res.error) { render(); return; }
    pending.push(a);
    flush();
    if (a.t === 'p') {
      // cells that were filled (or just placed) and are now empty were cleared: flash them
      const p = Core.PIECES[placing.p];
      for (const [dr, dc] of p.cells) before[(a.r + dr) * N + a.c + dc] = placing.col;
      const boomed = [];
      for (let i = 0; i < N * N; i++) if (before[i] && !st.board[i]) boomed.push([i, before[i]]);
      render();                                   // the board is ready for the next piece right away
      if (boomed.length) {
        burst(boomed);                            // the clear animation plays on copies laid over it
        if (res.boardClear) floatText(`BOOM BOOM! ×${st.mult}`, true);
        else if (wasMono) floatText('Brilliant Escape!', true, 'escape');
        else if (res.combo > 1) floatText(`Combo ${res.combo}`, true, 'combo');
        floatText(`+${res.gain}`, false, 'gain');
      }
    } else render();
    if (st.over) showOver(null);
  }

  async function flush() {
    if (sending || !pending.length || !game) return;
    sending = true;
    const batch = pending.slice();
    try {
      const r = await post('/api/boom/act', { gid: game.gid, token: game.token, from: sent, actions: batch });
      if (r.gone) {
        // the server lost this game (e.g. it restarted and the N100 hasn't restored it yet): try again shortly
        sending = false;
        setTimeout(flush, 5000);
        return;
      }
      if (r.resync) { load(r.resync); pending = []; }
      else {
        sent += batch.length;
        pending.splice(0, batch.length);
        if (r.over) showOver(r);
      }
    } catch {
      sending = false;
      setTimeout(flush, 2000);
      return;
    }
    sending = false;
    if (pending.length) flush();
  }

  function load(g) {
    game = { gid: g.gid, token: g.token, seed: g.seed, name: g.name };
    st = Core.replay(g.seed, g.actions);
    sent = g.actions.length;
    pending = [];
    $('bbOver').classList.add('hidden');
    render();
  }

  // ---------- Dragging ----------
  let drag = null;
  tray.addEventListener('pointerdown', e => {
    const slotDiv = e.target.closest('.bb-slot');
    if (!slotDiv || !st || st.over) return;
    const s = +slotDiv.dataset.s, slot = st.slots[s];
    if (!slot) return;
    e.preventDefault();
    const ghost = pieceEl(slot, cell);
    ghost.classList.add('bb-ghost');
    document.body.append(ghost);
    const p = Core.PIECES[slot.p];
    const lift = e.pointerType === 'mouse' ? 0 : cell * 1.6;   // keep the piece above the finger
    drag = { s, slot, p, ghost, lift, id: e.pointerId, target: null };
    slotDiv.classList.add('dragging');
    moveDrag(e);
  });

  function moveDrag(e) {
    if (!drag) return;
    const { p, ghost, lift } = drag;
    const x = e.clientX - (p.w * cell) / 2, y = e.clientY - lift - (p.h * cell) / 2;
    ghost.style.transform = `translate(${x}px, ${y}px)`;
    const g = grid.getBoundingClientRect();
    const r = Math.round((y - g.top - PAD) / cell), c = Math.round((x - g.left - PAD) / cell);
    let target = null;
    if (Core.canPlace(st.board, drag.slot.p, r, c)) target = { r, c };
    const key = target ? r + ',' + c : '';
    if (key === drag.key) return;
    drag.key = key; drag.target = target;
    if (!target) { renderBoard(); return; }
    const b = st.board.slice();
    const idx = new Set(p.cells.map(([dr, dc]) => (r + dr) * N + c + dc));
    for (const i of idx) b[i] = drag.slot.col;
    const lines = Core.fullLines(b), clear = new Set();
    for (const i of lines.rows) for (let j = 0; j < N; j++) clear.add(i * N + j);
    for (const i of lines.cols) for (let j = 0; j < N; j++) clear.add(j * N + i);
    renderBoard({ cells: idx, clear, col: drag.slot.col });
  }

  function endDrag(e, cancel) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const d = drag; drag = null;
    d.ghost.remove();
    tray.querySelectorAll('.dragging').forEach(x => x.classList.remove('dragging'));
    if (!cancel && d.target) act({ t: 'p', s: d.s, r: d.target.r, c: d.target.c });
    else render();
  }
  window.addEventListener('pointermove', e => { if (drag && e.pointerId === drag.id) { e.preventDefault(); moveDrag(e); } }, { passive: false });
  window.addEventListener('pointerup', e => endDrag(e, false));
  window.addEventListener('pointercancel', e => endDrag(e, true));

  // ---------- Buttons ----------
  $('bbHint').onclick = () => { if (st && st.hints > 0 && !st.stuck) act({ t: 'h' }); };
  $('bbLifeBtn').onclick = () => act({ t: 'l' });
  $('bbEndBtn').onclick = () => act({ t: 'e' });
  $('bbHome').onclick = () => close();
  $('bbOverHome').onclick = () => close();
  $('bbNew').onclick = () => {
    if (st && !st.over && !confirm('Start a new game? This one ends and its score counts.')) return;
    start(true);
  };
  $('bbAgain').onclick = () => start(true);

  async function showTop(el, name) {
    try {
      const r = await (await fetch('/api/boom/top?name=' + encodeURIComponent(name || ''), { cache: 'no-store' })).json();
      el.innerHTML = '';
      if (!r.top.length) {
        el.innerHTML = r.ready ? '<li class="bb-empty">No scores yet — be the first!</li>' : '<li class="bb-empty">Loading scores…</li>';
      }
      r.top.slice(0, 10).forEach((e, i) => {
        const li = document.createElement('li');
        const mine = name && e.name.trim().toLowerCase() === name.trim().toLowerCase();
        if (mine) li.className = 'me';
        const a = document.createElement('span'); a.textContent = `${i + 1}. ${e.name}`;
        const b = document.createElement('b'); b.textContent = e.best.toLocaleString();
        li.append(a, b); el.append(li);
      });
      if (r.me && r.me.rank > 10) {
        const li = document.createElement('li'); li.className = 'me';
        const a = document.createElement('span'); a.textContent = `${r.me.rank}. ${name}`;
        const b = document.createElement('b'); b.textContent = r.me.best.toLocaleString();
        li.append(a, b); el.append(li);
      }
      return r;
    } catch { el.innerHTML = ''; return null; }
  }

  function showOver(r) {
    const over = $('bbOver');
    over.classList.remove('hidden');
    $('bbFinal').textContent = st.score.toLocaleString();
    $('bbRank').textContent = r && r.rank ? `#${r.rank} on the leaderboard · your best ${r.best.toLocaleString()}` : 'Saving your score…';
    if (r) { best = Math.max(best, r.best || 0); showTop($('bbTop'), game && game.name); }
  }

  async function start(fresh) {
    const name = game ? game.name : localStorage.getItem('ludo.name') || 'Player';
    try {
      const g = await post('/api/boom/start', { name, device: deviceId, fresh });
      load(g);
      if (g.resumed && g.actions.length) floatText('Resumed your game');
    } catch (e) { alert(e.message); }
  }

  function close() {
    $('bbOver').classList.add('hidden');
    $('boom').classList.add('hidden');
    onExit();
  }

  window.BoomDebug = () => st;   // read-only peek for testing (the server checks every move anyway)

  window.Boom = {
    async open(name, exit) {
      onExit = exit || (() => {});
      for (const id of ['home', 'lobby', 'game']) $(id).classList.add('hidden');
      $('boom').classList.remove('hidden');
      game = { name };
      size();
      const r = await showTop(document.createElement('ol'), name);
      best = r && r.me ? r.me.best : 0;
      try {
        const g = await post('/api/boom/start', { name, device: deviceId, fresh: false });
        load(g);
        size();
        if (g.resumed && g.actions.length) floatText('Resumed your game');
      } catch (e) { alert(e.message); close(); }
    },
    showTop,
  };
})();
