/* Touren-Aufzeichnung: Tagesstrecke (jeden Tag eine eigene Tour), Gesamtstrecke (alles zusammen)
   und Höhenverlauf, jeweils einzeln an- und ausschaltbar. Alles bleibt nur auf dem Gerät (IndexedDB). */
(function (root) {
  'use strict';
  const OKEY = 'tachoTour', OLD = 'tachoTrack', SEGN = 400, GAP_T = 180000, GAP_D = 300;
  const opt = { day: false, total: false, alt: false };
  try { Object.assign(opt, JSON.parse(localStorage.getItem(OKEY) || '{}')); } catch (_) { /* Standard */ }
  const saveOpt = () => { try { localStorage.setItem(OKEY, JSON.stringify(opt)); } catch (_) { /* voll */ } };
  const hav = (a, b, c, d) => { const R = 6371000, r = Math.PI / 180, x = (c - a) * r, y = (d - b) * r, h = Math.sin(x / 2) ** 2 + Math.cos(a * r) * Math.cos(c * r) * Math.sin(y / 2) ** 2; return 2 * R * Math.asin(Math.min(1, Math.sqrt(h))); };
  const dayId = (t) => { const d = new Date(t); return 'd' + d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // ---------- Speicher ----------
  let dbp = null, err = '';
  const db = () => dbp || (dbp = new Promise((res, rej) => {
    const q = indexedDB.open('tacho-touren', 1);
    q.onupgradeneeded = () => { q.result.createObjectStore('meta', { keyPath: 'id' }); q.result.createObjectStore('seg', { keyPath: 'k' }); };
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  }));
  const tx = (mode, fn) => db().then((d) => new Promise((res, rej) => { const t = d.transaction(['meta', 'seg'], mode); const q = fn(t.objectStore('meta'), t.objectStore('seg')); t.oncomplete = () => res(q && q.result); t.onerror = t.onabort = () => rej(t.error); }));
  const range = (id) => IDBKeyRange.bound(id + '#', id + '#\uffff');
  const segKey = (id, n) => id + '#' + String(n).padStart(6, '0');

  // ---------- Ein Aufzeichner (Tag oder Gesamt) ----------
  // Punkt: [Breite, Länge, Höhe oder null, km/h, Zeit ms, 1 = Lücke davor]
  class Rec {
    constructor(id, geo) { this.id = id; this.geo = geo; this.ok = false; this.reset(); this.ready = this.load(); }
    reset() { this.m = { id: this.id, n: 0, dist: 0, mov: 0, vmax: 0, up: 0, down: 0, amin: null, amax: null, t0: 0, t1: 0, last: null, lg: null, ema: null, ref: null, seg: 0, brk: false }; this.seg = []; this.dirty = 0; this.savedAt = 0; this.pr = 0; }
    async load() {
      try {
        const m = await tx('readonly', (a) => a.get(this.id));
        if (m) { this.m = m; const s = await tx('readonly', (_, b) => b.get(segKey(this.id, m.seg))); this.seg = s ? s.p : []; }
      } catch (e) { err = 'Speicher nicht verfügbar'; }
      this.ok = true;
    }
    add(lat, lon, alt, v, t) {
      if (!this.ok) return; const m = this.m, l = m.last;
      const dt = this.pr ? t - this.pr : 0; if (this.pr && dt <= 0) return; this.pr = t;
      let d = 0, brk = m.brk || !l;
      if (l) { d = hav(l[0], l[1], lat, lon); if (t - l[2] > GAP_T && d > GAP_D) brk = true; }
      if (v >= 3 && dt < GAP_T) m.mov += dt;
      if (v > m.vmax && v < 330) m.vmax = v;
      if (brk) { m.ema = null; m.ref = null; }
      if (alt != null && v >= 3) {
        m.ema = m.ema == null ? alt : m.ema + (alt - m.ema) * 0.2; if (m.ref == null) m.ref = m.ema;
        // erst ab 4 m Unterschied zählen, sonst summiert sich das GPS-Rauschen
        const q = m.ema - m.ref; if (q >= 4) { m.up += q; m.ref = m.ema; } else if (q <= -4) { m.down -= q; m.ref = m.ema; }
        if (m.amin == null || m.ema < m.amin) m.amin = m.ema; if (m.amax == null || m.ema > m.amax) m.amax = m.ema;
      }
      if (!brk) { if (d < 12 || (v < 3 && d < 30)) return; m.dist += d; }
      m.last = [lat, lon, t]; m.t1 = t; if (!m.t0) m.t0 = t; m.brk = false;
      if (brk || !m.lg || hav(m.lg[0], m.lg[1], lat, lon) >= this.geo) {
        if (this.seg.length >= SEGN) { this.save(); m.seg++; this.seg = []; }
        const p = [+lat.toFixed(6), +lon.toFixed(6), alt == null || m.ema == null ? null : Math.round(m.ema * 10) / 10, Math.round(v || 0), t]; if (brk) p.push(1);
        this.seg.push(p); m.n++; m.lg = [lat, lon];
      }
      if (++this.dirty >= 10 || t - this.savedAt > 15000) { this.savedAt = t; this.save(); }
    }
    save() {
      if (!this.ok || !this.m.n) return Promise.resolve(); this.dirty = 0;
      const m = JSON.parse(JSON.stringify(this.m)), k = segKey(this.id, m.seg), p = this.seg.slice();
      return tx('readwrite', (a, b) => { a.put(m); b.put({ k, p }); }).then(() => { err = ''; }, () => { err = 'Speichern nicht möglich (Speicher voll?)'; });
    }
  }
  let day = null, total = null;
  const ensure = (t) => { const id = dayId(t || Date.now()); if (!day || day.id !== id) { if (day) day.save(); day = new Rec(id, 12); } if (!total) total = new Rec('total', 40); };

  function add(lat, lon, alt, v, t, acc) {
    if ((!opt.day && !opt.total) || lat == null || (acc != null && acc > 40)) return;
    ensure(t); const a = opt.alt ? alt : null;
    if (opt.day) day.add(lat, lon, a, v || 0, t); if (opt.total) total.add(lat, lon, a, v || 0, t);
  }
  // Schalter: k = day | total | alt
  function set(k, on) {
    if (!(k in opt)) return; ensure(); opt[k] = !!on;
    const cut = (r) => { r.pr = 0; if (r.m.last) r.m.brk = true; };
    if (k === 'day' || k === 'total') { const r = k === 'day' ? day : total; if (!on) r.save(); r.ready.then(() => cut(r)); if (!on && !opt.day && !opt.total) opt.alt = false; }
    if (k === 'alt') { [day, total].forEach((r) => { r.m.ema = null; r.m.ref = null; }); if (on && !opt.day && !opt.total) { opt.day = true; cut(day); } }
    saveOpt();
  }
  const flush = () => Promise.all([day && day.save(), total && total.save()]);
  if (typeof document !== 'undefined') { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); }); root.addEventListener('pagehide', flush); }

  // ---------- Lesen, Löschen ----------
  const recOf = (id) => (day && day.id === id ? day : total && id === 'total' ? total : null);
  async function list() { await flush(); const a = (await tx('readonly', (m) => m.getAll())) || []; return a.filter((m) => m.n > 1).sort((x, y) => (x.id === 'total' ? -1 : y.id === 'total' ? 1 : x.id < y.id ? 1 : -1)); }
  async function get(id) {
    const r = recOf(id); if (r) { await r.ready; await r.save(); }
    const meta = await tx('readonly', (m) => m.get(id)); if (!meta) return null;
    const segs = await tx('readonly', (_, s) => s.getAll(range(id))); const pts = []; for (const s of segs || []) for (const p of s.p) pts.push(p);
    return { meta, pts };
  }
  async function del(id) { const r = recOf(id); if (r) { await r.ready; r.reset(); } await tx('readwrite', (m, s) => { m.delete(id); s.delete(range(id)); }); }
  async function wipe() { opt.day = opt.total = opt.alt = false; saveOpt(); if (day) day.reset(); if (total) total.reset(); try { await tx('readwrite', (m, s) => { m.clear(); s.clear(); }); } catch (_) { /* egal */ } }

  // Frühere Einzel-Aufzeichnung (localStorage) als Tagestouren übernehmen
  async function migrate() {
    let x = null; try { x = JSON.parse(localStorage.getItem(OLD) || 'null'); } catch (_) { /* kaputt */ }
    if (!x || !Array.isArray(x.pts)) return;
    try {
      const by = {}; for (const p of x.pts) (by[dayId(p[4])] = by[dayId(p[4])] || []).push(p);
      for (const id of Object.keys(by)) {
        if (by[id].length < 2) continue; const r = day && day.id === id ? day : new Rec(id, 12); await r.ready; if (r.m.n) continue;
        for (const p of by[id]) r.add(p[0], p[1], p[2], p[3], p[4]); r.pr = 0; await r.save(); if (err) return;
      }
      localStorage.removeItem(OLD); if (x.on && !localStorage.getItem(OKEY)) { opt.day = opt.alt = true; saveOpt(); }
    } catch (_) { /* beim nächsten Start erneut */ }
  }
  if (typeof indexedDB !== 'undefined' && typeof document !== 'undefined') { ensure(); migrate(); }

  // ---------- Auswertung und Bild ----------
  const fmtT = (ms) => { const m = Math.round(ms / 60000), h = Math.floor(m / 60); return h ? h + ' h ' + String(m % 60).padStart(2, '0') + ' min' : m + ' min'; };
  const f1 = (n) => n.toFixed(1).replace('.', ',');
  const spdCol = (v) => v < 50 ? '#38bdf8' : v < 100 ? '#3ddc97' : v < 130 ? '#ffd23c' : v < 180 ? '#ff9f1a' : '#ff3b30';
  const title = (m) => (m.id === 'total' ? 'Gesamtstrecke' : 'Tour vom ' + new Date(m.t0).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  function profile(p) {
    const cum = [0]; let gmax = null, j = 0;
    for (let i = 1; i < p.length; i++) {
      cum.push(cum[i - 1] + (p[i][5] ? 0 : hav(p[i - 1][0], p[i - 1][1], p[i][0], p[i][1])));
      if (p[i][5]) j = i;
      while (j < i - 1 && cum[i] - cum[j + 1] >= 100) j++;
      if (p[i][2] != null && p[j][2] != null && cum[i] - cum[j] >= 100) { const g = (p[i][2] - p[j][2]) / (cum[i] - cum[j]) * 100; if (Math.abs(g) < 30 && (gmax == null || g > gmax)) gmax = g; }
    }
    return { cum, gmax };
  }
  function image(tour) {
    const m = tour.meta, p = tour.pts; if (p.length < 2) return null;
    const W = 1080, H = 1640, c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), { cum, gmax } = profile(p);
    const gr = g.createLinearGradient(0, 0, 0, H); gr.addColorStop(0, '#12203a'); gr.addColorStop(1, '#05080e'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    const D = (t, o) => new Date(t).toLocaleDateString('de-DE', o), Z = (t) => new Date(t).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    g.fillStyle = '#fff'; g.font = '800 54px sans-serif'; g.textAlign = 'left'; g.fillText(m.id === 'total' ? 'Gesamtstrecke' : 'Tagestour', 50, 88);
    g.fillStyle = '#8fa4be'; g.font = '600 32px sans-serif';
    g.fillText(m.id === 'total' ? D(m.t0) + ' bis ' + D(m.t1) : D(m.t0, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ', ' + Z(m.t0) + ' bis ' + Z(m.t1) + ' Uhr', 50, 136);
    const panel = (x, y, w, h) => { g.fillStyle = '#0a1220'; g.beginPath(); g.roundRect(x, y, w, h, 26); g.fill(); g.strokeStyle = '#27406a'; g.lineWidth = 2; g.stroke(); };
    // Strecke, nach Tempo gefärbt
    const mx = 50, my = 165, mw = W - 100, mh = 620; panel(mx, my, mw, mh);
    let la0 = 90, la1 = -90, lo0 = 180, lo1 = -180;
    for (const q of p) { la0 = Math.min(la0, q[0]); la1 = Math.max(la1, q[0]); lo0 = Math.min(lo0, q[1]); lo1 = Math.max(lo1, q[1]); }
    const k = Math.cos((la0 + la1) / 2 * Math.PI / 180), wx = Math.max(1e-5, (lo1 - lo0) * k), wy = Math.max(1e-5, la1 - la0), pad = 55;
    const sc = Math.min((mw - 2 * pad) / wx, (mh - 2 * pad) / wy), ox = mx + (mw - wx * sc) / 2, oy = my + (mh - wy * sc) / 2;
    const X = (q) => ox + (q[1] - lo0) * k * sc, Y = (q) => oy + (la1 - q[0]) * sc;
    g.lineCap = g.lineJoin = 'round'; g.lineWidth = m.id === 'total' ? 5 : 9;
    let col = null, lx = 0, ly = 0;
    for (let i = 1; i < p.length; i++) {
      if (p[i][5]) { if (col) g.stroke(); col = null; continue; }
      const cc = spdCol(p[i][3]); if (cc !== col) { if (col) g.stroke(); col = cc; g.strokeStyle = cc; g.beginPath(); lx = X(p[i - 1]); ly = Y(p[i - 1]); g.moveTo(lx, ly); }
      const x = X(p[i]), y = Y(p[i]); if (Math.abs(x - lx) + Math.abs(y - ly) > 1.5 || i === p.length - 1) { g.lineTo(x, y); lx = x; ly = y; }
    }
    if (col) g.stroke();
    const dot = (q, cc, t) => { g.fillStyle = cc; g.strokeStyle = '#fff'; g.lineWidth = 4; g.beginPath(); g.arc(X(q), Y(q), 14, 0, 7); g.fill(); g.stroke(); g.font = '700 26px sans-serif'; const r = X(q) > W - 200; g.textAlign = r ? 'right' : 'left'; g.lineWidth = 6; g.strokeStyle = '#0a1220'; g.strokeText(t, X(q) + (r ? -24 : 24), Y(q) + 9); g.fillStyle = '#fff'; g.fillText(t, X(q) + (r ? -24 : 24), Y(q) + 9); };
    if (m.id !== 'total') { const near = Math.hypot(X(p[0]) - X(p[p.length - 1]), Y(p[0]) - Y(p[p.length - 1])) < 40; dot(p[p.length - 1], '#ff3b30', near ? '' : 'Ende'); dot(p[0], '#3ddc97', near ? 'Start und Ende' : 'Start'); }
    // Werte
    const bw = (W - 100 - 40) / 3, bh = 130, hasA = m.amin != null;
    const box = (i, r, lab, val, unit, cc) => {
      const x = 50 + i * (bw + 20), y = 805 + r * (bh + 16); panel(x, y, bw, bh); g.textAlign = 'left';
      g.fillStyle = '#8fa4be'; g.font = '700 24px sans-serif'; g.fillText(lab, x + 22, y + 40);
      let fs = 50; do { g.font = '800 ' + fs + 'px sans-serif'; fs -= 2; } while (g.measureText(val).width > bw - 50 - (unit ? 26 * unit.length * 0.62 + 8 : 0) && fs > 22);
      g.fillStyle = cc; g.fillText(val, x + 22, y + 100); const w = g.measureText(val).width; if (unit) { g.font = '600 26px sans-serif'; g.fillStyle = '#8fa4be'; g.fillText(unit, x + 30 + w, y + 100); }
    };
    const km = m.dist / 1000;
    box(0, 0, 'STRECKE', km < 1000 ? f1(km) : Math.round(km).toLocaleString('de-DE'), 'km', '#3ddc97'); box(1, 0, 'FAHRZEIT', fmtT(m.mov), '', '#ffd23f');
    box(2, 0, 'HÖCHSTTEMPO', String(Math.round(m.vmax)), 'km/h', '#ff9f1a');
    box(0, 1, 'Ø TEMPO', m.mov > 60000 ? String(Math.round(km / (m.mov / 3600000))) : '–', 'km/h', '#38bdf8');
    box(1, 1, 'BERGAUF', hasA ? Math.round(m.up).toLocaleString('de-DE') : '–', hasA ? 'm' : '', '#3ddc97'); box(2, 1, 'BERGAB', hasA ? Math.round(m.down).toLocaleString('de-DE') : '–', hasA ? 'm' : '', '#ff6b6b');
    box(0, 2, 'TIEFSTER PUNKT', hasA ? String(Math.round(m.amin)) : '–', hasA ? 'm' : '', '#ffffff'); box(1, 2, 'HÖCHSTER PUNKT', hasA ? String(Math.round(m.amax)) : '–', hasA ? 'm' : '', '#ffffff');
    box(2, 2, 'MAX. STEIGUNG', gmax == null ? '–' : f1(gmax), gmax == null ? '' : '%', '#ffd23f');
    // Höhenverlauf
    const px = 50, py = 1250, pw = W - 100, ph = 350; panel(px, py, pw, ph);
    g.fillStyle = '#fff'; g.font = '700 28px sans-serif'; g.textAlign = 'left'; g.fillText('Höhenverlauf', px + 24, py + 42);
    const gx = px + 110, gw = pw - 140, gy = py + 70, gh = ph - 130, tot = cum[cum.length - 1] || 1, xi = (i) => gx + gw * cum[i] / tot;
    let a0 = Infinity, a1 = -Infinity; for (const q of p) if (q[2] != null) { a0 = Math.min(a0, q[2]); a1 = Math.max(a1, q[2]); }
    g.font = '600 24px sans-serif';
    if (a1 >= a0) {
      const mid = (a0 + a1) / 2, sp = Math.max(20, (a1 - a0) * 1.1); a0 = mid - sp / 2; a1 = mid + sp / 2; const yv = (a) => gy + gh * (1 - (a - a0) / (a1 - a0));
      for (let i = 0; i <= 2; i++) { const a = a0 + (a1 - a0) * i / 2; g.strokeStyle = '#27406a'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(gx, yv(a)); g.lineTo(gx + gw, yv(a)); g.stroke(); g.fillStyle = '#8fa4be'; g.textAlign = 'right'; g.fillText(Math.round(a) + ' m', gx - 12, yv(a) + 8); }
      const fill = g.createLinearGradient(0, gy, 0, gy + gh); fill.addColorStop(0, 'rgba(61,220,151,.55)'); fill.addColorStop(1, 'rgba(61,220,151,.05)');
      let run = []; const out = () => { if (run.length > 1) { g.beginPath(); run.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.strokeStyle = '#3ddc97'; g.lineWidth = 4; g.stroke(); g.lineTo(run[run.length - 1][0], gy + gh); g.lineTo(run[0][0], gy + gh); g.closePath(); g.fillStyle = fill; g.fill(); } run = []; };
      p.forEach((q, i) => { if (q[2] == null) return out(); if (q[5]) out(); const x = xi(i), y = yv(q[2]), l = run[run.length - 1]; if (!l || Math.abs(x - l[0]) + Math.abs(y - l[1]) > 1.2 || i === p.length - 1) run.push([x, y]); }); out();
    } else { g.fillStyle = '#8fa4be'; g.textAlign = 'center'; g.fillText('Höhe wurde nicht aufgezeichnet', px + pw / 2, py + ph / 2 + 10); }
    g.fillStyle = '#8fa4be'; for (let i = 0; i <= 4; i++) { g.textAlign = i === 4 ? 'right' : i ? 'center' : 'left'; const v = m.dist / 1000 * i / 4; g.fillText((m.dist < 40000 ? f1(v) : Math.round(v)) + ' km', gx + gw * i / 4, py + ph - 20); }
    return c;
  }
  const toPoints = (pts) => pts.map((q) => ({ lat: q[0], lon: q[1], ele: q[2], t: q[4] }));
  const climb = () => (opt.alt && opt.day && day && day.m.amin != null ? { up: day.m.up, down: day.m.down } : null);
  root.Track = { add, set, get opt() { return Object.assign({}, opt); }, get on() { return opt.day || opt.total; }, get err() { return err; }, ready: () => { ensure(); return Promise.all([day.ready, total.ready]); }, today: () => { ensure(); return day.m; }, totalM: () => { ensure(); return total.m; }, dayId, list, get, del, wipe, flush, image, title, toPoints, climb, fmtT, f1, hav };
})(typeof window !== 'undefined' ? window : globalThis);
