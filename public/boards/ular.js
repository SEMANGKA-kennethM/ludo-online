// Ular Tangga board: N x N squares (1 bottom-left, snaking up to N*N), plus a START strip below
(() => {
  const { COLORS, HEX } = window.PALETTE;
  const SNAKE_COLORS = ['#2e9d48', '#8e44d6', '#e53935', '#0f8b8d', '#e67e22', '#1e7be0'];
  const r3 = n => +n.toFixed(3);

  // Board size of the current layout; set by build() and the helpers below
  let N = 10;
  const sizeOf = state => (state.board && state.board.size) || 10;

  // Center of square n (1..N*N)
  function sq(n) {
    const i = n - 1, row = Math.floor(i / N), col = row % 2 === 0 ? i % N : N - 1 - (i % N);
    return [col + 0.5, N - 1 - row + 0.5];
  }
  const startXY = color => [1.6 + color * (N - 2.2) / 5, N + 0.5];

  // A snake is a cubic curve from its head to its tail, bending one way or the other
  function snakeCurve(head, tail, idx) {
    const p0 = sq(head), p3 = sq(tail);
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], len = Math.hypot(vx, vy);
    const nx = -vy / len, ny = vx / len;
    const amp = Math.min(1.1, len * 0.22) * (idx % 2 ? 1 : -1);
    const c1 = [p0[0] + vx * 0.3 + nx * amp, p0[1] + vy * 0.3 + ny * amp];
    const c2 = [p0[0] + vx * 0.7 - nx * amp, p0[1] + vy * 0.7 - ny * amp];
    const at = t => {
      const u = 1 - t;
      return [0, 1].map(k => u * u * u * p0[k] + 3 * u * u * t * c1[k] + 3 * u * t * t * c2[k] + t * t * t * p3[k]);
    };
    return { p0, c1, c2, p3, at };
  }

  function drawLadder([a, b]) {
    const p0 = sq(a), p1 = sq(b);
    const vx = p1[0] - p0[0], vy = p1[1] - p0[1], len = Math.hypot(vx, vy);
    const nx = -vy / len * 0.17, ny = vx / len * 0.17;
    let s = '';
    const rungs = Math.max(2, Math.floor(len / 0.34));
    for (let k = 0; k < rungs; k++) {
      const t = (k + 0.5) / rungs, x = p0[0] + vx * t, y = p0[1] + vy * t;
      s += `<line x1="${r3(x - nx)}" y1="${r3(y - ny)}" x2="${r3(x + nx)}" y2="${r3(y + ny)}" stroke="#c48a4a" stroke-width="0.06"/>`;
    }
    for (const sgn of [-1, 1]) {
      s += `<line x1="${r3(p0[0] + sgn * nx)}" y1="${r3(p0[1] + sgn * ny)}" x2="${r3(p1[0] + sgn * nx)}" y2="${r3(p1[1] + sgn * ny)}"
        stroke="#7a4a1e" stroke-width="0.08" stroke-linecap="round"/>`;
    }
    return `<g opacity="0.92">${s}</g>`;
  }

  function drawSnake([head, tail], idx) {
    const { p0, c1, c2, p3 } = snakeCurve(head, tail, idx);
    const col = SNAKE_COLORS[idx % SNAKE_COLORS.length];
    const d = `M${r3(p0[0])},${r3(p0[1])} C${r3(c1[0])},${r3(c1[1])} ${r3(c2[0])},${r3(c2[1])} ${r3(p3[0])},${r3(p3[1])}`;
    // eyes look back along the body
    const dx = c1[0] - p0[0], dy = c1[1] - p0[1], dl = Math.hypot(dx, dy) || 1;
    const fx = -dx / dl, fy = -dy / dl, sx = -fy, sy = fx;
    const eye = k => {
      const ex = p0[0] + fx * 0.06 + sx * 0.1 * k, ey = p0[1] + fy * 0.06 + sy * 0.1 * k;
      return `<circle cx="${r3(ex)}" cy="${r3(ey)}" r="0.065" fill="#fff"/><circle cx="${r3(ex + fx * 0.02)}" cy="${r3(ey + fy * 0.02)}" r="0.032" fill="#111"/>`;
    };
    const tongue = `<path d="M${r3(p0[0] + fx * 0.2)},${r3(p0[1] + fy * 0.2)} l${r3(fx * 0.14 + sx * 0.06)},${r3(fy * 0.14 + sy * 0.06)} M${r3(p0[0] + fx * 0.2)},${r3(p0[1] + fy * 0.2)} l${r3(fx * 0.14 - sx * 0.06)},${r3(fy * 0.14 - sy * 0.06)}" stroke="#d81b60" stroke-width="0.03" fill="none"/>`;
    return `<g opacity="0.93">
      <path d="${d}" stroke="rgba(0,0,0,.25)" stroke-width="0.3" fill="none" stroke-linecap="round" transform="translate(0.03 0.05)"/>
      <path d="${d}" stroke="${col}" stroke-width="0.26" fill="none" stroke-linecap="round"/>
      <path d="${d}" stroke="rgba(255,255,255,.45)" stroke-width="0.1" fill="none" stroke-dasharray="0.12 0.16"/>
      ${tongue}
      <ellipse cx="${r3(p0[0])}" cy="${r3(p0[1])}" rx="0.22" ry="0.22" fill="${col}" stroke="rgba(0,0,0,.25)" stroke-width="0.02"/>
      ${eye(-1)}${eye(1)}</g>`;
  }

  function build(state) {
    const board = state.board;
    N = sizeOf(state);
    const F = N * N;
    let s = `<g class="rot"><rect x="0" y="0" width="${N}" height="${N + 1}" fill="#fff"/>`;
    const tint = ['#fff6e0', '#e8f6ec', '#e7f0fd', '#f6ebfb', '#fdeceb'];
    for (let n = 1; n <= F; n++) {
      const [cx, cy] = sq(n), row = Math.floor((n - 1) / N);
      const fill = n === F ? '#ffd54f' : (n + row) % 2 ? tint[row % 5] : '#ffffff';
      s += `<rect x="${cx - 0.5}" y="${cy - 0.5}" width="1" height="1" fill="${fill}" stroke="#d5d8e6" stroke-width="0.02"/>`;
      s += `<text x="${r3(cx - 0.43)}" y="${r3(cy - 0.24)}" font-size="${n > 99 ? 0.2 : 0.24}" font-weight="700" fill="#8a8fa8" font-family="system-ui,sans-serif">${n}</text>`;
    }
    const [fx, fy] = sq(F);
    s += `<text x="${fx + 0.08}" y="${fy + 0.3}" font-size="0.42" text-anchor="middle">🏁</text>`;
    for (const l of board.ladders) s += drawLadder(l);
    board.snakes.forEach((sn, i) => { s += drawSnake(sn, i); });
    s += `<rect x="0" y="0" width="${N}" height="${N}" fill="none" stroke="#7d8299" stroke-width="0.06"/>`;
    s += `<rect x="0" y="${N}" width="${N}" height="1" fill="#eef0f8"/>`;
    s += `<text x="0.15" y="${N + 0.6}" font-size="0.28" font-weight="800" fill="#6b7090" font-family="system-ui,sans-serif">START</text>`;
    s += `<g class="tokens"></g></g>`;
    return s;
  }

  window.BOARDS.ular = {
    view: state => [sizeOf(state), sizeOf(state) + 1],
    tokens: 1,
    key: state => 'ular:' + JSON.stringify(state.board),
    build,
    rotation: () => '',
    xy: (p, prog) => prog === 0 ? startXY(p.color) : sq(prog),
    // Walk square by square (bouncing back from 100), then climb the ladder or ride the snake down
    frames(m, state) {
      const f = m.path.map(prog => ({ prog, ms: 170 }));
      if (m.jump === 'ladder') f.push({ prog: m.to, ms: 850, ease: 'ease-in-out' });
      if (m.jump === 'snake') {
        const idx = state.board.snakes.findIndex(([h]) => h === m.land);
        const c = snakeCurve(m.land, m.to, idx);
        for (let k = 1; k <= 12; k++) f.push({ xy: c.at(k / 12), ms: 70, ease: 'linear' });
        f.push({ prog: m.to, ms: 30 });
      }
      return f;
    },
    badge: p => p.tokens[0] ? `${p.tokens[0]}` : '',
  };
})();
