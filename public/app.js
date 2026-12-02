(() => {
  'use strict';
  const $ = id => document.getElementById(id);

  // ---------- Board geometry (15x15 grid) ----------
  const COLORS = ['red', 'green', 'yellow', 'blue'];
  const HEX = { red: '#e53935', green: '#2e9d48', yellow: '#f6c90e', blue: '#1e7be0' };
  const LIGHT = { red: '#fbd3d2', green: '#cdeed6', yellow: '#fdf1bd', blue: '#cfe3fb' };
  const START = [0, 13, 26, 39];
  const SAFE = [0, 8, 13, 21, 26, 34, 39, 47];

  const rotCell = ([r, c], n) => { for (let i = 0; i < n; i++) [r, c] = [c, 14 - r]; return [r, c]; };
  const rotPt = ([x, y], n) => { for (let i = 0; i < n; i++) [x, y] = [15 - y, x]; return [x, y]; };

  const Q = [[6, 1], [6, 2], [6, 3], [6, 4], [6, 5], [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6], [0, 7], [0, 8]];
  const TRACK = [];
  for (let k = 0; k < 4; k++) for (const cell of Q) TRACK.push(rotCell(cell, k));
  const HOMECOL = [0, 1, 2, 3].map(k => [1, 2, 3, 4, 5].map(c => rotCell([7, c], k)));
  const BASE_SPOTS = [0, 1, 2, 3].map(k => [[2, 2], [4, 2], [2, 4], [4, 4]].map(p => rotPt(p, k)));
  const FINISH = [0, 1, 2, 3].map(k => rotPt([6.6, 7.5], k));
  const center = ([r, c]) => [c + 0.5, r + 0.5];

  function tokenXY(k, prog, i) {
    if (prog === -1) return BASE_SPOTS[k][i];
    if (prog === 56) return FINISH[k];
    if (prog > 50) return center(HOMECOL[k][prog - 51]);
    return center(TRACK[(START[k] + prog) % 52]);
  }

  // ---------- Session / networking ----------
  let session = JSON.parse(localStorage.getItem('ludo.session') || 'null');
  let state = null, pollGen = 0;
  const saveSession = s => { session = s; localStorage.setItem('ludo.session', JSON.stringify(s)); };
  const clearSession = () => { session = null; localStorage.removeItem('ludo.session'); pollGen++; state = null; };

  async function api(path, body) {
    let r;
    try {
      r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch { throw Object.assign(new Error('Network error — is the server running?'), { status: 0 }); }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error || 'Something went wrong'), { status: r.status });
    return j;
  }
  const act = (type, extra = {}) => api('/api/action', { ...session, type, ...extra }).catch(e => toast(e.message));

  // Long-polling loop: each request returns as soon as the game changes.
  // Works through any proxy/tunnel and recovers when the phone wakes up.
  function connect() {
    const gen = ++pollGen;
    let since = -1, fails = 0;
    (async () => {
      while (gen === pollGen && session) {
        try {
          const r = await fetch('/api/poll?' + new URLSearchParams({ ...session, since }), { cache: 'no-store' });
          if (gen !== pollGen) return;
          if (r.status === 404 || r.status === 403) { clearSession(); goHome('That game has ended.'); return; }
          if (!r.ok) throw new Error();
          const j = await r.json();
          if (gen !== pollGen) return;
          fails = 0;
          $('conn').classList.add('hidden');
          if (j.version !== since) { since = j.version; onState(j.state); }
        } catch {
          if (gen !== pollGen) return;
          if (++fails > 1) $('conn').classList.remove('hidden');
          await new Promise(res => setTimeout(res, Math.min(1000 * fails, 4000)));
        }
      }
    })();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && session) connect();
  });

  // ---------- Screens ----------
  function show(id) {
    for (const s of ['home', 'lobby', 'game']) $(s).classList.toggle('hidden', s !== id);
    if (id === 'game') sizeBoard();
  }
  function goHome(msg = '') {
    $('over').classList.add('hidden');
    $('conn').classList.add('hidden');
    history.replaceState(null, '', '/');
    $('homeError').textContent = msg;
    show('home');
  }

  // ---------- Home ----------
  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').toUpperCase();
  $('nameInput').value = localStorage.getItem('ludo.name') || '';
  if (urlRoom) $('codeInput').value = urlRoom;

  function getName() {
    const n = $('nameInput').value.trim();
    if (!n) { $('homeError').textContent = 'Please enter your name first.'; $('nameInput').focus(); return null; }
    localStorage.setItem('ludo.name', n);
    return n;
  }

  $('createBtn').onclick = async () => {
    const name = getName(); if (!name) return;
    $('createBtn').disabled = true;
    try { saveSession(await api('/api/create', { name })); connect(); }
    catch (e) { $('homeError').textContent = e.message; }
    $('createBtn').disabled = false;
  };
  async function join() {
    const name = getName(); if (!name) return;
    const code = $('codeInput').value.trim().toUpperCase();
    if (code.length !== 4) { $('homeError').textContent = 'Enter the 4-letter room code.'; return; }
    $('joinBtn').disabled = true;
    try { saveSession(await api('/api/join', { name, code })); connect(); }
    catch (e) { $('homeError').textContent = e.message; }
    $('joinBtn').disabled = false;
  }
  $('joinBtn').onclick = join;
  $('codeInput').addEventListener('keydown', e => { if (e.key === 'Enter') join(); });
  $('nameInput').addEventListener('keydown', e => { if (e.key === 'Enter') (urlRoom ? join() : $('createBtn').click()); });

  // ---------- Lobby ----------
  const inviteURL = () => `${location.origin}/?room=${state.code}`;
  $('shareBtn').onclick = async () => {
    const url = inviteURL();
    if (navigator.share) { try { await navigator.share({ title: 'Ludo', text: `Join my Ludo game! Code ${state.code}`, url }); return; } catch { return; } }
    try { await navigator.clipboard.writeText(url); toast('Link copied'); }
    catch { const i = $('inviteLink'); i.select(); document.execCommand('copy'); toast('Link copied'); }
  };
  $('startBtn').onclick = () => act('start');
  $('leaveBtn').onclick = async () => { await act('leave'); clearSession(); goHome(); };
  $('againBtn').onclick = () => act('restart');

  function renderLobby() {
    $('lobbyCode').textContent = state.code;
    $('inviteLink').value = inviteURL();
    const ul = $('lobbyPlayers'); ul.innerHTML = '';
    state.players.forEach(p => {
      const li = document.createElement('li');
      const dot = document.createElement('span'); dot.className = 'dot';
      if (p.online) dot.style.background = '#35c46a';
      const nm = document.createElement('span'); nm.textContent = p.name + (p.id === session.pid ? ' (you)' : '');
      const tag = document.createElement('span'); tag.className = 'tag';
      tag.textContent = p.id === state.hostId ? 'host' : (p.online ? '' : 'offline');
      li.append(dot, nm, tag); ul.append(li);
    });
    const isHost = state.hostId === session.pid;

    const box = $('modes'); box.innerHTML = '';
    for (const m of state.modes) {
      const b = document.createElement('button');
      b.className = 'mode' + (m.id === state.mode ? ' on' : '');
      b.disabled = !isHost;
      const t = document.createElement('b'); t.textContent = m.label;
      const d = document.createElement('span'); d.textContent = m.desc;
      b.append(t, d);
      b.onclick = () => { if (m.id !== state.mode) act('mode', { mode: m.id }); };
      box.append(b);
    }

    $('startBtn').classList.toggle('hidden', !isHost);
    $('startBtn').disabled = state.players.length < 2;
    $('lobbyWait').textContent = isHost
      ? (state.players.length < 2 ? 'Waiting for at least one more player…' : `${state.players.length} players ready (max 4)`)
      : 'Waiting for the host to start…';
  }

  // ---------- Board drawing ----------
  const svg = $('board');
  let tokenEls = {};      // "pid:i" -> <g>
  let tokenSig = '';

  function star(cx, cy, R, fill) {
    let pts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? R * 0.45 : R, a = -Math.PI / 2 + i * Math.PI / 5;
      pts.push((cx + r * Math.cos(a)).toFixed(3) + ',' + (cy + r * Math.sin(a)).toFixed(3));
    }
    return `<polygon points="${pts.join(' ')}" fill="${fill}"/>`;
  }

  function buildBoard() {
    let s = `<g id="rot"><rect x="0" y="0" width="15" height="15" fill="#fff"/>`;
    for (let k = 0; k < 4; k++) {
      const col = HEX[COLORS[k]];
      const box = (a, b) => {
        const p1 = rotPt(a, k), p2 = rotPt(b, k);
        return { x: Math.min(p1[0], p2[0]), y: Math.min(p1[1], p2[1]), w: Math.abs(p1[0] - p2[0]), h: Math.abs(p1[1] - p2[1]) };
      };
      const b = box([0, 0], [6, 6]), inner = box([0.8, 0.8], [5.2, 5.2]);
      s += `<rect x="${b.x}" y="${b.y}" width="6" height="6" fill="${col}"/>`;
      s += `<rect x="${inner.x}" y="${inner.y}" width="${inner.w}" height="${inner.h}" rx="0.6" fill="#fff"/>`;
      for (const [x, y] of BASE_SPOTS[k]) s += `<circle cx="${x}" cy="${y}" r="0.62" fill="${LIGHT[COLORS[k]]}" stroke="${col}" stroke-width="0.1"/>`;
      for (const [r, c] of HOMECOL[k]) s += `<rect x="${c}" y="${r}" width="1" height="1" fill="${col}" stroke="#7d8299" stroke-width="0.04"/>`;
      const tri = [[6, 6], [6, 9], [7.5, 7.5]].map(p => rotPt(p, k).join(',')).join(' ');
      s += `<polygon points="${tri}" fill="${col}" stroke="#fff" stroke-width="0.05"/>`;
    }
    TRACK.forEach(([r, c], i) => {
      const k = START.indexOf(i);
      s += `<rect x="${c}" y="${r}" width="1" height="1" fill="${k >= 0 ? HEX[COLORS[k]] : '#fff'}" stroke="#7d8299" stroke-width="0.04"/>`;
      if (SAFE.includes(i)) s += star(c + 0.5, r + 0.5, 0.36, k >= 0 ? 'rgba(255,255,255,.75)' : '#c3c7d9');
    });
    s += `<rect x="0" y="0" width="15" height="15" fill="none" stroke="#7d8299" stroke-width="0.08"/>`;
    s += `<g id="tokens"></g></g>`;
    svg.innerHTML = s;
    tokenEls = {}; tokenSig = '';
  }
  buildBoard();

  function ensureTokens() {
    const sig = state.players.map(p => p.id + p.color + (p.left ? 'x' : '')).join('|');
    if (sig === tokenSig) return;
    tokenSig = sig;
    const layer = svg.querySelector('#tokens');
    layer.innerHTML = ''; tokenEls = {};
    const NS = 'http://www.w3.org/2000/svg';
    for (const p of state.players) {
      if (p.color == null || p.left) continue;
      const hex = HEX[COLORS[p.color]];
      for (let i = 0; i < 4; i++) {
        const g = document.createElementNS(NS, 'g');
        g.setAttribute('class', 'tok');
        g.innerHTML = `<g class="inner">
          <circle class="ring" r="0.5" fill="none" stroke="#1c2040" stroke-width="0.08"/>
          <circle r="0.55" fill="transparent"/>
          <circle cy="0.07" r="0.37" fill="rgba(0,0,0,.28)"/>
          <circle r="0.37" fill="${hex}" stroke="#fff" stroke-width="0.09"/>
          <circle r="0.15" fill="rgba(255,255,255,.6)"/></g>`;
        g.addEventListener('click', () => {
          if (!g.classList.contains('legal')) return;
          clearLegal();
          api('/api/action', { ...session, type: 'move', token: i }).catch(e => { toast(e.message); renderTokens(); });
        });
        layer.appendChild(g);
        tokenEls[p.id + ':' + i] = g;
      }
    }
  }
  const clearLegal = () => Object.values(tokenEls).forEach(g => g.classList.remove('legal'));

  // Animation overrides: "pid:i" -> progress shown while a move animates
  let overrides = {}, animSeq = 0, seenMove = null;

  function renderTokens() {
    if (!state || state.phase === 'lobby') return;
    ensureTokens();
    const me = myPlayer();
    const cur = state.players[state.turn];
    const myMove = state.phase === 'playing' && cur && cur.id === session.pid && !me.auto && state.awaiting && !state.busy;
    const animating = Object.keys(overrides).length > 0;

    const groups = {};
    const items = [];
    for (const p of state.players) {
      if (p.color == null || p.left) continue;
      p.tokens.forEach((t, i) => {
        const key = p.id + ':' + i;
        const prog = key in overrides ? overrides[key] : t;
        const [x, y] = tokenXY(p.color, prog, i);
        const gk = x.toFixed(2) + ',' + y.toFixed(2);
        const it = { key, x, y, gk, legal: myMove && !animating && p.id === me.id && state.legal.includes(i) };
        (groups[gk] = groups[gk] || []).push(it);
        items.push(it);
      });
    }
    const OFF = { 2: [[-.2, 0], [.2, 0]], 3: [[-.2, -.17], [.2, -.17], [0, .2]], 4: [[-.2, -.2], [.2, -.2], [-.2, .2], [.2, .2]] };
    for (const it of items) {
      const g = tokenEls[it.key]; if (!g) continue;
      const grp = groups[it.gk], n = grp.length;
      let dx = 0, dy = 0, sc = 1;
      if (n > 1) {
        const offs = OFF[Math.min(n, 4)], idx = grp.indexOf(it) % offs.length;
        [dx, dy] = offs[idx]; sc = n > 2 ? 0.62 : 0.72;
      }
      g.style.transform = `translate(${it.x}px, ${it.y}px)`;
      g.querySelector('.inner').style.transform = `translate(${dx}px, ${dy}px) scale(${sc})`;
      g.classList.toggle('legal', it.legal);
    }
  }

  function animateMove(m) {
    const seq = ++animSeq;
    const mover = m.pid + ':' + m.token;
    overrides = { [mover]: m.from };
    for (const c of m.captured) overrides[c.pid + ':' + c.token] = c.from;
    const steps = [];
    if (m.from === -1) steps.push(0); else for (let p = m.from + 1; p <= m.to; p++) steps.push(p);
    let i = 0;
    const tick = () => {
      if (seq !== animSeq) return;
      if (i < steps.length) { overrides[mover] = steps[i++]; renderTokens(); setTimeout(tick, 170); }
      else { overrides = {}; renderTokens(); }
    };
    renderTokens();
    setTimeout(tick, 40);
  }

  function sizeBoard() {
    const wrap = $('boardWrap');
    const size = Math.floor(Math.min(wrap.clientWidth, wrap.clientHeight));
    if (size > 0) { svg.style.width = size + 'px'; svg.style.height = size + 'px'; }
  }
  new ResizeObserver(sizeBoard).observe($('boardWrap'));
  window.addEventListener('orientationchange', () => setTimeout(sizeBoard, 300));

  // ---------- Dice ----------
  const FACES = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  const dice = $('dice');
  for (let i = 0; i < 9; i++) dice.appendChild(document.createElement('i'));
  const showFace = n => [...dice.children].forEach((el, i) => el.classList.toggle('on', (FACES[n] || []).includes(i)));
  let seenRoll = null, rolling = false;

  dice.onclick = () => {
    if (!dice.classList.contains('ready')) return;
    dice.classList.remove('ready');
    api('/api/action', { ...session, type: 'roll' }).catch(e => { toast(e.message); renderStatus(); });
  };

  function rollAnimation(final) {
    rolling = true;
    dice.classList.remove('rolling'); void dice.offsetWidth; dice.classList.add('rolling');
    let n = 0;
    const iv = setInterval(() => {
      showFace(1 + Math.floor(Math.random() * 6));
      if (++n >= 7) { clearInterval(iv); showFace(final); rolling = false; dice.classList.remove('rolling'); renderStatus(); }
    }, 65);
  }

  // ---------- Players / status ----------
  const myPlayer = () => state.players.find(p => p.id === session.pid);
  const MEDAL = ['🥇', '🥈', '🥉', '4th'];

  function renderPlayers() {
    const box = $('players'); box.innerHTML = '';
    const cur = state.players[state.turn];
    for (const p of [...state.players].sort((a, b) => a.color - b.color)) {
      const chip = document.createElement('div');
      chip.className = 'chip' + (state.phase === 'playing' && cur && p.id === cur.id ? ' turn' : '') + (p.online && !p.left ? '' : ' off');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = HEX[COLORS[p.color]];
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.id === session.pid ? 'You' : p.name;
      chip.append(dot, nm);
      const home = p.tokens.filter(t => t === 56).length;
      const badge = document.createElement('span'); badge.className = 'badge';
      badge.textContent = p.left ? 'left'
        : p.rank ? MEDAL[p.rank - 1]
        : (home ? `${home}/4` : '') + (p.auto ? ' 🤖' : '') + (p.missed >= state.afkLimit ? ' 💤' : p.online ? '' : ' ⚠︎');
      chip.append(badge);
      box.append(chip);
    }
  }

  function renderStatus() {
    const cur = state.players[state.turn];
    const me = myPlayer();
    const myTurn = state.phase === 'playing' && cur.id === me.id;
    const canRoll = myTurn && !me.auto && !state.awaiting && !state.busy && !rolling;
    dice.style.setProperty('--c', HEX[COLORS[cur.color]]);
    dice.classList.toggle('ready', canRoll);
    dice.classList.toggle('idle', !myTurn);

    let text;
    if (state.phase === 'finished') text = 'Game over';
    else if (me.rank) text = `You finished #${me.rank}! ${cur.name}'s turn`;
    else if (myTurn && me.auto) text = 'Auto-playing your turn…';
    else if (myTurn) text = state.busy || rolling ? '…' : state.awaiting ? 'Tap a glowing token' : 'Your turn — tap the dice';
    else text = `${cur.name}'s turn` + (cur.online ? '' : ' (offline)');
    const mode = state.modes.find(m => m.id === state.mode);
    $('modeTag').textContent = mode ? `${mode.label} dice` : '';
    const st = $('status');
    st.textContent = text;
    st.style.color = myTurn ? HEX[COLORS[cur.color]] : '#fff';

    // Offer "Leave game" once an opponent has missed AFK_LIMIT turns in a row
    const afk = state.phase === 'playing' &&
      state.players.some(p => p.id !== me.id && !p.left && !p.rank && p.missed >= state.afkLimit);
    $('quitBtn').classList.toggle('hidden', !afk);

    const ab = $('autoBtn');
    ab.classList.toggle('hidden', state.phase !== 'playing' || !!me.rank);
    ab.classList.toggle('on', !!me.auto);
    ab.textContent = me.auto ? 'Auto-play ON' : 'Auto-play';
  }

  $('autoBtn').onclick = () => {
    const me = myPlayer();
    act('auto', { on: !me.auto });
  };

  $('quitBtn').onclick = async () => {
    if (!confirm('Leave this game? You will forfeit and the others keep playing.')) return;
    await act('leave');
    clearSession();
    goHome();
  };

  // ---------- Turn timer ring ----------
  let deadline = null;   // local performance.now() time when the current turn runs out
  function tickTimer() {
    const wrap = $('diceWrap'), label = $('timer');
    const live = state && state.phase === 'playing' && deadline !== null;
    if (!live) {
      wrap.style.setProperty('--p', 0);
      label.classList.add('hidden');
      wrap.classList.remove('urgent');
    } else {
      const left = Math.max(0, deadline - performance.now());
      const cur = state.players[state.turn];
      wrap.style.setProperty('--p', (left / state.turnMs).toFixed(4));
      wrap.style.setProperty('--tc', HEX[COLORS[cur.color]]);
      wrap.classList.toggle('urgent', left < 5000);
      label.textContent = Math.ceil(left / 1000);
      label.classList.remove('hidden');
    }
    requestAnimationFrame(tickTimer);
  }
  requestAnimationFrame(tickTimer);

  function renderOver() {
    const over = $('over');
    if (state.phase !== 'finished') { over.classList.add('hidden'); return; }
    over.classList.remove('hidden');
    const ol = $('ranking'); ol.innerHTML = '';
    state.winners.forEach((id, i) => {
      const p = state.players.find(x => x.id === id); if (!p) return;
      const li = document.createElement('li');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = HEX[COLORS[p.color]];
      const nm = document.createElement('span'); nm.textContent = `${MEDAL[i]}  ${p.name}${p.id === session.pid ? ' (you)' : ''}`;
      li.append(dot, nm); ol.append(li);
    });
    for (const p of state.players.filter(x => x.left)) {
      const li = document.createElement('li');
      const dot = document.createElement('span'); dot.className = 'dot'; dot.style.background = HEX[COLORS[p.color]];
      const nm = document.createElement('span'); nm.textContent = `${p.name} — left`;
      li.style.opacity = '.55';
      li.append(dot, nm); ol.append(li);
    }
    const isHost = state.hostId === session.pid;
    $('againBtn').classList.toggle('hidden', !isHost);
    $('againWait').textContent = isHost ? '' : 'Waiting for the host to start a new game…';
  }

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }
  let seenNotice = null;

  // ---------- State handling ----------
  function onState(s) {
    const first = !state;
    state = s;
    deadline = s.timeLeft == null ? null : performance.now() + s.timeLeft;
    if (!myPlayer() || myPlayer().left) { clearSession(); goHome('You left the room.'); return; }
    history.replaceState(null, '', '/?room=' + s.code);

    if (s.phase === 'lobby') {
      $('over').classList.add('hidden');
      seenMove = null; seenRoll = null; overrides = {};
      show('lobby'); renderLobby(); return;
    }

    if ($('game').classList.contains('hidden')) show('game');
    const me = myPlayer();
    svg.querySelector('#rot').setAttribute('transform', `rotate(${(3 - me.color) * 90} 7.5 7.5)`);
    ensureTokens();

    if (s.notice && s.notice.id !== seenNotice) { if (!first) toast(s.notice.text); seenNotice = s.notice.id; }

    if (s.rollId !== seenRoll) {
      if (seenRoll !== null && s.dice) rollAnimation(s.dice); else showFace(s.dice || 6);
      seenRoll = s.rollId;
    }

    const mid = s.lastMove ? s.lastMove.id : null;
    if (mid !== seenMove) {
      if (!first && s.lastMove) animateMove(s.lastMove);
      seenMove = mid;
    }

    renderPlayers();
    renderTokens();
    renderStatus();
    renderOver();
  }

  // ---------- Boot ----------
  if (session && (!urlRoom || urlRoom === session.code)) {
    api('/api/hello', session).then(connect).catch(e => {
      if (e.status === 404 || e.status === 403) { clearSession(); goHome(); }
      else { show('home'); $('homeError').textContent = e.message; }
    });
  } else {
    clearSession();
    show('home');
    if (urlRoom) setTimeout(() => $('nameInput').focus(), 200);
  }
})();
