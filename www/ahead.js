/* Straßen-Vorschau: kleines Fenster mit dem Straßenverlauf voraus, Kurven sind farbig markiert.
   Grundlage ist die berechnete Route (Kartendaten), keine Kamera. */
(function (root) {
  'use strict';
  const RAD = Math.PI / 180, wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  // Punkt der Route bei Meter s
  function at(rt, s) {
    const c = rt.cum, n = rt.shape.length - 1; s = Math.max(0, Math.min(c[n], s));
    let a = 0, b = n; while (b - a > 1) { const m = (a + b) >> 1; if (c[m] <= s) a = m; else b = m; }
    const L = c[b] - c[a], t = L > 0 ? (s - c[a]) / L : 0, A = rt.shape[a], B = rt.shape[b];
    return { lat: A.lat + (B.lat - A.lat) * t, lon: A.lon + (B.lon - A.lon) * t };
  }
  // Route ab Meter s0 in Metern relativ zu s0 (x = Ost, y = Nord), alle ds Meter
  function sample(rt, s0, back, len, ds) {
    const o = at(rt, s0), k = 111320 * Math.cos(o.lat * RAD), end = rt.cum[rt.cum.length - 1], out = [];
    for (let s = Math.max(0, s0 - back); s <= Math.min(end, s0 + len) + 0.01; s += ds) { const p = at(rt, s); out.push({ s, x: (p.lon - o.lon) * k, y: (p.lat - o.lat) * 111320 }); }
    return out;
  }
  const TURN = { right: 1, sharp_right: 1, slight_right: 1, left: 1, sharp_left: 1, slight_left: 1, roundabout: 1, ramp: 1, uturn: 1, merge: 1 };
  // Kurven zwischen s0 und s0+len: [{ s, e, dir: 1 rechts / -1 links, ang (Grad), r (m), turn: Abbiege-Art oder null }]
  function curves(rt, s0, len) {
    const D = 10, W = 2, p = sample(rt, s0, 40, len + 60, D); if (p.length < 8) return [];
    const h = []; for (let i = 0; i < p.length - 1; i++) h.push(Math.atan2(p[i + 1].x - p[i].x, p[i + 1].y - p[i].y));
    const step = []; for (let i = 1; i < h.length; i++) step.push(wrap(h[i] - h[i - 1])); // Knick am Punkt i
    const kk = step.map((_, i) => { let a = 0; for (let j = Math.max(0, i - W); j <= Math.min(step.length - 1, i + W); j++) a += step[j]; return a / ((2 * W + 1) * D); });
    const raw = []; let c = null;
    kk.forEach((k, i) => { const on = Math.abs(k) > 1 / 420, d = Math.sign(k); if (on && c && c.d === d && i - c.b <= 3) { c.b = i; c.m = Math.max(c.m, Math.abs(k)); } else if (on) { c = { a: i, b: i, d, m: Math.abs(k) }; raw.push(c); } });
    const out = [];
    for (const q of raw) {
      let ang = 0; for (let j = Math.max(0, q.a - W); j <= Math.min(step.length - 1, q.b + W); j++) ang += step[j];
      ang = Math.abs(ang) / RAD; if (ang < 16) continue;
      let s = p[q.a + 1].s, e = p[q.b + 1].s; if (e - s >= 40) { s += D * W; e -= D * W; } if (e < s0) continue; // Fensterbreite wieder abziehen
      const st = (rt.steps || []).find((x) => TURN[x.kind] && x.at > s - 25 && x.at < e + 25);
      out.push({ s, e: Math.max(e, s + D), dir: q.d, ang, r: 1 / q.m, turn: st ? st.kind : null });
    }
    return out;
  }
  const level = (c) => (c.turn ? 0 : c.r < 60 ? 3 : c.r < 160 ? 2 : 1);
  const COL = ['#5fb4ff', '#ffd23f', '#ff9f1a', '#ff4a3d'], NAME = ['Abbiegen', 'Leichte Kurve', 'Kurve', 'Scharfe Kurve'];
  const label = (c) => (c.turn === 'roundabout' ? 'Kreisverkehr' : c.turn === 'ramp' || c.turn === 'merge' ? 'Auf-/Abfahrt' : NAME[level(c)]);

  // Zeichnen: Straße in leichter Schrägsicht, eigene Position unten
  function draw(cv, rt, along, sp) {
    const r = cv.getBoundingClientRect(), dpr = Math.min(2, root.devicePixelRatio || 1), W = Math.round(r.width * dpr), H = Math.round(r.height * dpr); if (W < 30 || H < 24) return null;
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext('2d'), want = Math.max(280, Math.min(800, sp * 18)); cv._L = cv._L ? cv._L + (want - cv._L) * 0.05 : want;
    const L = cv._L, ds = 6, p = sample(rt, along, 0, L, ds), cs = curves(rt, along, L);
    const a = at(rt, along - 6), b = at(rt, along + 14), hd = Math.atan2((b.lon - a.lon) * Math.cos(a.lat * RAD), b.lat - a.lat);
    cv._h = cv._h == null ? hd : cv._h + wrap(hd - cv._h) * 0.25;
    const sn = Math.sin(cv._h), cn = Math.cos(cv._h), C = L * 0.75, big = Math.max(11 * dpr, Math.min(H * 0.17, W * 0.115)), top = big * 1.4 + H * 0.08, bot = H * 0.97, qL = C / (L + C), px = Math.min(W, H * 2) / (L * 0.62), hw = Math.min(W, H * 2) * 0.07 / px;
    const P = (x, y) => { const lx = x * cn - y * sn, ly = x * sn + y * cn, q = C / Math.max(C * 0.3, ly + C); return [W / 2 + lx * q * px, bot - (bot - top) * (1 - q) / (1 - qL), ly + C > C * 0.3]; };
    let G = g.createLinearGradient(0, 0, 0, H); G.addColorStop(0, '#0c1f1c'); G.addColorStop(1, '#1f4431'); g.fillStyle = G; g.fillRect(0, 0, W, H);
    const N = p.length, q = p.map((t, i) => { const u = p[Math.max(0, i - 1)], v = p[Math.min(N - 1, i + 1)], dx = v.x - u.x, dy = v.y - u.y, l = Math.hypot(dx, dy) || 1, nx = dy / l, ny = -dx / l; const m = (o) => P(t.x + nx * o, t.y + ny * o); return { s: t.s, l: m(-hw), r: m(hw), a: m(-hw * 1.25), b: m(hw * 1.25), c1: m(-hw * 0.09), c2: m(hw * 0.09) }; });
    const quad = (A, B, k1, k2, col) => { if (!A[k1][2] || !B[k1][2]) return; g.fillStyle = col; g.beginPath(); g.moveTo(A[k1][0], A[k1][1]); g.lineTo(A[k2][0], A[k2][1]); g.lineTo(B[k2][0], B[k2][1]); g.lineTo(B[k1][0], B[k1][1]); g.closePath(); g.fill(); if (k1 !== 'c1') { g.strokeStyle = col; g.lineWidth = 1.3; g.stroke(); } };
    for (let i = N - 2; i >= 0; i--) { const s = q[i].s, c = cs.find((z) => s >= z.s - ds && s <= z.e + ds); quad(q[i], q[i + 1], 'a', 'b', c ? COL[level(c)] : '#dfe7f2'); }
    for (let i = N - 2; i >= 0; i--) quad(q[i], q[i + 1], 'l', 'r', '#39465c');
    for (let i = N - 2; i >= 0; i--) if ((q[i].s % 36) < 18) quad(q[i], q[i + 1], 'c1', 'c2', '#ffffff');
    // eigenes Symbol
    const z = H * 0.075; g.save(); g.translate(W / 2, bot - z * 0.9); g.beginPath(); g.moveTo(0, -z * 1.2); g.lineTo(z, z); g.lineTo(0, z * 0.5); g.lineTo(-z, z); g.closePath(); g.fillStyle = '#7cc0ff'; g.strokeStyle = '#04101f'; g.lineWidth = Math.max(1.5, H * 0.014); g.stroke(); g.fill(); g.restore();
    // Hinweis: nächste Kurve mit Entfernung
    const c = cs[0], dist = c ? Math.max(0, c.s - along) : 0, sm = big * 0.72;
    const t1 = c ? (c.dir > 0 ? '↱ ' : '↰ ') + (dist < 15 ? 'jetzt' : Math.round(dist / 10) * 10 + ' m') : '↑ frei', t2 = c ? label(c) : '';
    g.font = '800 ' + big + 'px sans-serif'; const w1 = g.measureText(t1).width; g.font = '700 ' + sm + 'px sans-serif'; const w2 = t2 ? g.measureText(t2).width : 0, one = w1 + w2 + big * 1.1 < W;
    g.fillStyle = 'rgba(5,12,24,.78)'; g.fillRect(0, 0, W, big * (t2 && !one ? 2.25 : 1.4)); g.textBaseline = 'middle'; g.textAlign = 'left';
    g.fillStyle = c ? COL[level(c)] : '#3ef08a'; g.font = '800 ' + big + 'px sans-serif'; g.fillText(t1, big * 0.35, big * 0.72);
    if (t2) { g.fillStyle = '#fff'; g.font = '700 ' + sm + 'px sans-serif'; if (one) { g.textAlign = 'right'; g.fillText(t2, W - big * 0.35, big * 0.74); } else g.fillText(t2, big * 0.35, big * 1.7); }
    return cs;
  }
  root.Ahead = { draw, curves, at, sample, level, label };
})(typeof window !== 'undefined' ? window : globalThis);
