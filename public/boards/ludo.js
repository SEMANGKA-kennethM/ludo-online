// Ludo board: 15x15 grid, rotated so your color sits at the bottom-left
(() => {
  const { COLORS, HEX, LIGHT } = window.PALETTE;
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

  function star(cx, cy, R, fill) {
    const pts = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? R * 0.45 : R, a = -Math.PI / 2 + i * Math.PI / 5;
      pts.push((cx + r * Math.cos(a)).toFixed(3) + ',' + (cy + r * Math.sin(a)).toFixed(3));
    }
    return `<polygon points="${pts.join(' ')}" fill="${fill}"/>`;
  }

  function build() {
    let s = `<g class="rot"><rect x="0" y="0" width="15" height="15" fill="#fff"/>`;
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
    s += `<g class="tokens"></g></g>`;
    return s;
  }

  window.BOARDS.ludo = {
    view: () => [15, 15],
    tokens: 4,
    key: () => 'ludo',
    build,
    rotation: me => `rotate(${(3 - me.color) * 90} 7.5 7.5)`,
    xy: (p, prog, i) => tokenXY(p.color, prog, i),
    // Animation frames for the moving token: one square at a time
    frames(m) {
      const steps = m.from === -1 ? [0] : Array.from({ length: m.to - m.from }, (_, k) => m.from + 1 + k);
      return steps.map(prog => ({ prog, ms: 170 }));
    },
    badge(p) { const home = p.tokens.filter(t => t === 56).length; return home ? `${home}/4` : ''; },
  };
})();
