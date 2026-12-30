/* Strecke ansehen und Wegpunkte antippen: große Karte mit Städtenamen, Fahrtrichtung (Pfeile, Farbverlauf), Orte in Fahrreihenfolge,
   Abbiegungen und „Abspielen“, um eine Tour vor dem Losfahren zu beurteilen. */
(function (root) {
  'use strict';
  const RAD = Math.PI / 180, EARTH = 40075016;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const km = (m) => (m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',') + ' km';
  // Web-Mercator, Werte 0..1
  const wx = (lon) => (lon + 180) / 360;
  const wy = (lat) => (1 - Math.log(Math.tan(lat * RAD) + 1 / Math.cos(lat * RAD)) / Math.PI) / 2;
  const lonOf = (x) => x * 360 - 180;
  const latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / RAD;
  // Farbverlauf Anfang (grün) → Mitte (blau) → Ende (violett)
  const STOPS = [[22, 163, 74], [37, 99, 235], [147, 51, 234]];
  function colorAt(f) {
    const t = Math.max(0, Math.min(1, f)) * 2, i = Math.min(1, Math.floor(t)), k = t - i;
    return 'rgb(' + STOPS[i].map((v, n) => Math.round(v + (STOPS[i + 1][n] - v) * k)).join(',') + ')';
  }

  // Richtungspfeile entlang einer Bildschirm-Linie
  function arrows(g, xy, W, H, gap) {
    let acc = gap * 0.6;
    for (let i = 1; i < xy.length; i++) {
      const dx = xy[i][0] - xy[i - 1][0], dy = xy[i][1] - xy[i - 1][1], L = Math.hypot(dx, dy);
      if (!L) continue;
      while (acc <= L) {
        const x = xy[i - 1][0] + dx * acc / L, y = xy[i - 1][1] + dy * acc / L; acc += gap;
        if (x < -10 || y < -10 || x > W + 10 || y > H + 10) continue;
        g.save(); g.translate(x, y); g.rotate(Math.atan2(dy, dx));
        g.beginPath(); g.moveTo(-4, -6); g.lineTo(4, 0); g.lineTo(-4, 6);
        g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#000a'; g.lineWidth = 4.5; g.stroke(); g.strokeStyle = '#fff'; g.lineWidth = 2.4; g.stroke();
        g.restore();
      }
      acc -= L;
    }
  }

  // Punkt nach m Metern auf der Strecke
  function at(rt, m) {
    const c = rt.cum, n = rt.shape.length - 1;
    let lo = 0, hi = n;
    while (lo < hi - 1) { const mid = (lo + hi) >> 1; if (c[mid] <= m) lo = mid; else hi = mid; }
    const a = rt.shape[lo], b = rt.shape[hi], f = c[hi] > c[lo] ? Math.max(0, Math.min(1, (m - c[lo]) / (c[hi] - c[lo]))) : 0;
    return { lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f };
  }

  // Orte an der Strecke in Fahrreihenfolge (aus OpenStreetMap)
  function orderPlaces(rt, elements) {
    const hav = root.Nav.hav, found = [];
    (elements || []).forEach((e) => {
      const t = e.tags || {}; if (!t.name || e.lat == null) return;
      const big = t.place === 'city' || t.place === 'town', limit = big ? 3000 : 1000;
      let first = null, best = 1e12;
      // erster Durchgang in der Nähe zählt, darin der nächste Punkt
      for (let i = 0; i < rt.shape.length; i++) {
        const d = hav(e.lat, e.lon, rt.shape[i].lat, rt.shape[i].lon);
        if (d <= limit) { if (d < best) { best = d; first = i; } } else if (first != null) break;
      }
      if (first != null) found.push({ name: t.name, at: rt.cum[first], big, off: best, rank: big ? 0 : t.place === 'village' ? 1 : 2, lat: e.lat, lon: e.lon });
    });
    found.sort((a, b) => a.at - b.at);
    const out = [], seen = new Set();
    found.forEach((p) => { if (!seen.has(p.name)) { seen.add(p.name); out.push(p); } });
    // zu viele: Städte behalten, kleine Ortsteile dicht nebeneinander weglassen
    const gap = Math.max(700, rt.len / 30);
    return out.filter((p, i) => p.big || !out.some((q, j) => j !== i && Math.abs(q.at - p.at) < gap && (q.rank < p.rank || (q.rank === p.rank && j < i))));
  }
  async function places(rt, fetchFn) {
    const step = Math.max(600, rt.len / 120), pts = [];
    for (let m = 0; m < rt.len; m += step) pts.push(at(rt, m));
    pts.push(rt.shape[rt.shape.length - 1]);
    const line = pts.map((p) => p.lat.toFixed(4) + ',' + p.lon.toFixed(4)).join(',');
    const q = `[out:json][timeout:20];(node(around:3000,${line})["place"~"^(city|town)$"];node(around:1000,${line})["place"~"^(village|suburb)$"];);out body 250;`;
    const j = await root.Nav.overpass(q, fetchFn);
    return orderPlaces(rt, j.elements);
  }

  const pure = { colorAt, at, orderPlaces };
  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ================= Oberfläche =================
  const $ = (s) => document.querySelector(s);
  let el = null, S = null, open_ = false, closing = false, pending = null, raf = 0, anim = 0;
  const cache = new WeakMap();

  function build() {
    el = document.createElement('div'); el.id = 'rmap'; el.hidden = true;
    el.innerHTML = '<div class="rmHead"><button data-rm="x" aria-label="Zurück">←</button><div class="rmT"><b></b><small></small></div><button data-rm="edit">✏️ Punkte</button><button data-rm="alt">🔄 Andere</button><button class="pri" data-rm="go">▶ Losfahren</button></div>'
      + '<div class="rmBody"><div class="rmMap"><canvas></canvas><div class="rmNow" hidden></div>'
      + '<div class="rmZoom"><button data-rm="in" aria-label="Größer">＋</button><button data-rm="out" aria-label="Kleiner">−</button><button data-rm="all" aria-label="Ganze Strecke">⤢</button></div>'
      + '<button class="rmPlay" data-rm="play">▶ Strecke abspielen</button></div>'
      + '<div class="rmSide"><div class="rmTabs"><button data-rm="orte">Orte</button><button data-rm="turns">Abbiegungen</button></div><div class="rmList"></div><div class="rmPick"></div></div></div>';
    document.body.appendChild(el);
    el.addEventListener('click', onClick);
    el.addEventListener('change', (e) => { if (e.target.dataset.opt && S.pick && S.o.pick.onOption) S.o.pick.onOption(e.target.dataset.opt, e.target.checked); if (e.target.dataset.rm === 'sort' && S.pick) { S.pick.sort = e.target.checked; pickList(); redraw(); } });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.rmQ')) search(); });
    const cv = el.querySelector('canvas'); gestures(cv);
    if (root.ResizeObserver) new ResizeObserver(() => { if (open_) { if (S.fitted && !S.pick) fit(); redraw(); } }).observe(el.querySelector('.rmMap'));
    if (root.MapTiles) root.MapTiles.onLoad(() => { if (open_) redraw(); });
    root.addEventListener('popstate', () => {
      if (closing) { closing = false; const f = pending; pending = null; if (f) f(); return; }
      if (open_) hide();
    });
  }

  // o: {rt, name, loop, fetch, onGo(), onAlt() -> Promise<{rt}> }
  function open(o) {
    if (!el) build();
    stopPlay();
    const pick = o.pick ? { pts: o.pick.points.slice(), start: o.pick.start, sort: o.pick.sort !== false, busy: false, msg: '' } : null;
    S = { pick, o, rt: o.rt, cx: 0.5, cy: 0.5, sc: 1, fitted: true, tab: S ? S.tab : 'orte', places: (o.rt && cache.get(o.rt)) || null, placeErr: false, mark: null, car: null };
    el.hidden = false;
    if (!open_) { open_ = true; try { history.pushState({ rmap: 1 }, ''); } catch (_) { /* egal */ } }
    const q = (k) => el.querySelector(k);
    q('[data-rm=alt]').hidden = !!pick || !o.onAlt; q('[data-rm=edit]').hidden = !!pick || !o.onEdit; q('.rmHead [data-rm=go]').hidden = !!pick;
    q('.rmTabs').hidden = !!pick; q('.rmList').hidden = !!pick; q('.rmPick').hidden = !pick; q('.rmPlay').hidden = !!pick; q('[data-rm=all]').hidden = !!pick && !pick.pts.length && !pick.start;
    if (pick) {
      q('.rmT b').textContent = 'Eigener Rundkurs'; q('.rmT small').textContent = 'Tippen = Punkt setzen oder löschen';
      pickStart(); pickList(); redraw(); return;
    }
    q('.rmT b').textContent = (o.name || 'Strecke') + ' · ' + km(o.rt.len);
    q('.rmT small').textContent = (o.rt.dur ? 'etwa ' + root.Nav.fmtTime(o.rt.dur) + ' · ' : '') + 'grün = Anfang, violett = Ende';
    fit(); list(); redraw();
    const now = q('.rmNow');
    if (o.note) { now.innerHTML = '<span>' + esc(o.note) + '</span>'; now.hidden = false; const me = S; setTimeout(() => { if (S === me && !anim) now.hidden = true; }, 6000); }
    if (!S.places) loadPlaces(o.rt);
  }

  // ----- Wegpunkte antippen -----
  const MAXP = 18;
  function pickStart() {
    const p = S.pick, c = p.start || p.pts[0] || { lat: 51.2, lon: 9.5 }, { W, H } = size();
    S.cx = wx(c.lon); S.cy = wy(c.lat); S.fitted = false;
    const span = (p.start || p.pts.length ? 25000 : 600000) / (EARTH * Math.cos(c.lat * RAD));
    S.sc = clampSc(Math.max(W, H) / span);
    if (p.pts.length) fitPick();
  }
  function fitPick() {
    const p = S.pick, all = (p.start ? [p.start] : []).concat(p.pts); if (!all.length) return;
    const { W, H } = size(); let a = 1, b = 0, c = 1, d = 0;
    all.forEach((q) => { const x = wx(q.lon), y = wy(q.lat); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y); });
    S.cx = (a + b) / 2; S.cy = (c + d) / 2;
    if (all.length > 1) S.sc = clampSc(Math.min((W - 90) / Math.max(1e-9, b - a), (H - 90) / Math.max(1e-9, d - c)));
    S.fitted = false;
  }
  // Startpunkt und Reihenfolge, wie gefahren wird
  function plan() {
    const p = S.pick, start = p.start || p.pts[0], rest = p.start ? p.pts : p.pts.slice(1);
    return { start, via: start && p.sort && p.order ? p.order(start, rest) : rest };
  }
  function pickList() {
    const p = S.pick, box = el.querySelector('.rmPick'); p.order = S.o.pick.order;
    const { start, via } = plan(), hav = root.Nav.hav;
    let air = 0, last = start; via.concat(start ? [start] : []).forEach((q) => { air += hav(last.lat, last.lon, q.lat, q.lon); last = q; });
    const need = p.start ? 1 : 2, term = box.querySelector('.rmQ') ? box.querySelector('.rmQ').value : '';
    box.innerHTML = `<button class="pri rmBuild" data-rm="build" ${p.pts.length < need || p.busy ? 'disabled' : ''}>${p.busy ? 'Rechne …' : '🔁 Rundkurs bauen'}</button>`
      + `<div class="rmInfo">${p.pts.length ? p.pts.length + (p.pts.length === 1 ? ' Punkt' : ' Punkte') + ' · grob ' + km(air * 1.3) : 'Tippe auf die Karte, wo du vorbeifahren willst.'}${p.start ? '' : '<br>Kein GPS: Der erste Punkt ist der Start.'}</div>`
      + (p.msg ? `<div class="rmMsg">${esc(p.msg)}</div>` : '')
      + `<div class="rmTwo"><button data-rm="undo">↶ Zurück</button><button data-rm="clear">🗑 Alle</button></div>`
      + `<label class="rmCk"><input type="checkbox" data-rm="sort" ${p.sort ? 'checked' : ''}> Reihenfolge automatisch</label>`
      + (S.o.pick.options ? S.o.pick.options().map(([k, t, on]) => `<label class="rmCk"><input type="checkbox" data-opt="${k}" ${on ? 'checked' : ''}> ${t}</label>`).join('') : '')
      + `<div class="rmFind"><input class="rmQ" type="search" placeholder="Ort suchen" value="${esc(term)}"><button data-rm="find" aria-label="Suchen">🔍</button></div>`
      + via.map((q, i) => `<div class="rmPt"><button class="rmGoPt" data-pt="${p.pts.indexOf(q)}"><i>${i + 1}</i>${esc(q.name || 'Punkt ' + (i + 1))}</button><button data-del="${p.pts.indexOf(q)}" aria-label="Löschen">✕</button></div>`).join('');
    if (S.o.pick.onChange) S.o.pick.onChange(p.pts, p.sort);
  }
  function tap(x, y) {
    const p = S && S.pick; if (!p || p.busy) return;
    const { W, H } = size(), wxp = S.cx + (x - W / 2) / S.sc, wyp = S.cy + (y - H / 2) / S.sc;
    const hit = p.pts.findIndex((q) => Math.hypot((wx(q.lon) - wxp) * S.sc, (wy(q.lat) - wyp) * S.sc) < 22);
    p.msg = '';
    if (hit >= 0) p.pts.splice(hit, 1);
    else if (p.pts.length >= MAXP) p.msg = 'Mehr als ' + MAXP + ' Punkte gehen nicht.';
    else p.pts.push({ lat: latOf(wyp), lon: lonOf(wxp) });
    el.querySelector('[data-rm=all]').hidden = !p.pts.length && !p.start;
    pickList(); redraw();
  }
  async function search() {
    const p = S.pick, inp = el.querySelector('.rmQ'), text = inp && inp.value.trim(); if (!text) return;
    inp.blur();
    const here = S;
    try {
      const hit = (await root.Nav.geocode(text, p.start || { lat: latOf(S.cy), lon: lonOf(S.cx) }, S.o.fetch))[0];
      if (S !== here) return;
      if (!hit) p.msg = 'Ort nicht gefunden.';
      else { p.msg = 'Gefunden: ' + String(hit.name || text).split(',')[0] + '. Zum Setzen auf die Karte tippen.'; S.cx = wx(hit.lon); S.cy = wy(hit.lat); S.sc = clampSc(256 * 2 ** 13); S.mark = { lat: hit.lat, lon: hit.lon }; }
    } catch (_) { p.msg = 'Suche nicht erreichbar.'; }
    pickList(); redraw();
  }
  async function buildLoop() {
    const p = S.pick, here = S; if (!p || p.busy) return;
    const { start, via } = plan(); if (!start || !via.length) return;
    p.busy = true; p.msg = ''; pickList();
    try {
      const next = await S.o.pick.onBuild(start, via);
      if (S !== here || !open_) return;
      open(Object.assign({ fetch: S.o.fetch }, next));
    } catch (e) { p.busy = false; p.msg = (e && e.message) || 'Keine Route gefunden.'; if (S === here) pickList(); }
  }
  function drawPick(g, W, H) {
    const P = (lat, lon) => [W / 2 + (wx(lon) - S.cx) * S.sc, H / 2 + (wy(lat) - S.cy) * S.sc];
    const tiles = base(g, S, P, W, H), p = S.pick, { start, via } = plan();
    if (start && via.length) {
      g.setLineDash([8, 8]); g.strokeStyle = '#1d4ed8'; g.lineWidth = 3; g.beginPath();
      [start].concat(via, [start]).forEach((q, i) => { const [x, y] = P(q.lat, q.lon); if (i) g.lineTo(x, y); else g.moveTo(x, y); }); g.stroke(); g.setLineDash([]);
    }
    if (S.mark) { const [x, y] = P(S.mark.lat, S.mark.lon); g.strokeStyle = '#dc2626'; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 14, 0, 7); g.stroke(); }
    via.forEach((q, i) => { const [x, y] = P(q.lat, q.lon); g.fillStyle = '#1d4ed8'; g.beginPath(); g.arc(x, y, 14, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.fillStyle = '#fff'; g.font = 'bold 14px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), x, y + 1); });
    if (start) { const [x, y] = P(start.lat, start.lon); g.fillStyle = '#15803d'; g.beginPath(); g.arc(x, y, 10, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); pill(g, x, y + 23, 'Start + Ziel', '#15803d', '#fff', 'bold 13px sans-serif'); }
    if (tiles && root.MapTiles) root.MapTiles.credit(g, W, H);
  }

  function loadPlaces(rt) {
    if (!S.o.fetch) return;
    places(rt, S.o.fetch).then((p) => { cache.set(rt, p); if (S.rt === rt) { S.places = p; list(); redraw(); } })
      .catch(() => { if (S.rt === rt) { S.placeErr = true; list(); } });
  }
  function hide() { stopPlay(); open_ = false; if (el) el.hidden = true; }
  function close(then) {
    if (!open_) { if (then) then(); return; }
    hide();
    if (history.state && history.state.rmap) { closing = true; pending = then || null; history.back(); } else if (then) then();
  }

  function size() { const r = el.querySelector('.rmMap').getBoundingClientRect(); return { W: Math.max(50, r.width), H: Math.max(50, r.height) }; }
  function fit() {
    const { W, H } = size(); let a = 1, b = 0, c = 1, d = 0;
    S.rt.shape.forEach((p) => { const x = wx(p.lon), y = wy(p.lat); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y); });
    S.cx = (a + b) / 2; S.cy = (c + d) / 2; S.sc = Math.min((W - 90) / Math.max(1e-9, b - a), (H - 90) / Math.max(1e-9, d - c)); S.fitted = true;
  }
  const clampSc = (v) => Math.max(256 * 2 ** 4, Math.min(256 * 2 ** 17, v));
  function zoom(f, px, py) {
    const { W, H } = size(); if (px == null) { px = W / 2; py = H / 2; }
    const x = S.cx + (px - W / 2) / S.sc, y = S.cy + (py - H / 2) / S.sc;
    S.sc = clampSc(S.sc * f); S.cx = x - (px - W / 2) / S.sc; S.cy = y - (py - H / 2) / S.sc; S.fitted = false; redraw();
  }
  function gestures(cv) {
    const pts = new Map(); let pinch = 0, down = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    cv.addEventListener('pointerdown', (e) => { const first = pos(e); down = pts.size ? null : { x: first.x, y: first.y }; pts.set(e.pointerId, first); pinch = 0; try { cv.setPointerCapture(e.pointerId); } catch (_) { /* egal */ } });
    cv.addEventListener('pointermove', (e) => {
      const old = pts.get(e.pointerId); if (!old) return;
      const p = pos(e); pts.set(e.pointerId, p);
      if (down && Math.hypot(p.x - down.x, p.y - down.y) > 10) down = null;
      if (down) { pts.set(e.pointerId, old); return; }
      if (pts.size === 1) { S.cx -= (p.x - old.x) / S.sc; S.cy -= (p.y - old.y) / S.sc; S.fitted = false; redraw(); return; }
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch > 0 && d > 0) zoom(d / pinch, (a.x + b.x) / 2, (a.y + b.y) / 2);
      pinch = d;
    });
    const up = (e) => { pts.delete(e.pointerId); pinch = 0; };
    cv.addEventListener('pointerup', (e) => { const t = down; down = null; up(e); if (t) tap(t.x, t.y); });
    cv.addEventListener('pointercancel', (e) => { down = null; up(e); });
    cv.addEventListener('wheel', (e) => { e.preventDefault(); const p = pos(e); zoom(e.deltaY < 0 ? 1.25 : 0.8, p.x, p.y); }, { passive: false });
  }

  function redraw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); }

  function base(g, view, P, W, H) {
    g.fillStyle = '#e8e6df'; g.fillRect(0, 0, W, H);
    if (!root.MapTiles) return 0;
    const box = { w: lonOf(view.cx - W / 2 / view.sc), e: lonOf(view.cx + W / 2 / view.sc), n: latOf(view.cy - H / 2 / view.sc), s: latOf(view.cy + H / 2 / view.sc) };
    return root.MapTiles.draw(g, P, box, EARTH * Math.cos((box.n + box.s) / 2 * RAD) / view.sc);
  }
  // Karte + Strecke auf eine Leinwand zeichnen; auch für die kleine Vorschau
  function paint(g, rt, view, W, H, extra) {
    const P = (lat, lon) => [W / 2 + (wx(lon) - view.cx) * view.sc, H / 2 + (wy(lat) - view.cy) * view.sc];
    const tiles = base(g, view, P, W, H);
    const xy = []; let last = null; const at_ = [];
    rt.shape.forEach((p, i) => { const q = P(p.lat, p.lon); if (!last || Math.hypot(q[0] - last[0], q[1] - last[1]) >= 2 || i === rt.shape.length - 1) { xy.push(q); at_.push(rt.cum[i]); last = q; } });
    const line = (from, to) => { g.beginPath(); for (let i = from; i <= to; i++) { if (i === from) g.moveTo(xy[i][0], xy[i][1]); else g.lineTo(xy[i][0], xy[i][1]); } g.stroke(); };
    const w = extra && extra.small ? 4 : 6;
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#ffffff'; g.lineWidth = w + 4; line(0, xy.length - 1);
    g.lineWidth = w;
    const N = 48; let from = 0;
    for (let k = 1; k <= N && from < xy.length - 1; k++) {
      let to = from; while (to < xy.length - 1 && at_[to] < rt.len * k / N) to++;
      if (k === N) to = xy.length - 1;
      if (to > from) { g.strokeStyle = colorAt((k - 0.5) / N); line(from, to); from = to; }
    }
    arrows(g, xy, W, H, extra && extra.small ? 46 : 70);
    return { P, tiles };
  }
  function pill(g, x, y, text, bg, fg, font) {
    g.font = font || 'bold 12px sans-serif'; const w = g.measureText(text).width + 12;
    g.fillStyle = bg; g.beginPath(); if (g.roundRect) g.roundRect(x - w / 2, y - 10, w, 20, 10); else g.rect(x - w / 2, y - 10, w, 20); g.fill();
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x, y + 1);
    return w;
  }
  function draw() {
    if (!open_ || !S) return;
    const cv = el.querySelector('canvas'), { W, H } = size(), d = Math.min(2.5, root.devicePixelRatio || 1);
    if (cv.width !== Math.round(W * d) || cv.height !== Math.round(H * d)) { cv.width = Math.round(W * d); cv.height = Math.round(H * d); }
    const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0);
    if (S.pick) return drawPick(g, W, H);
    const rt = S.rt, { P, tiles } = paint(g, rt, S, W, H);
    // Kilometer-Marken
    const step = [1, 2, 5, 10, 20, 50, 100].find((v) => rt.len / 1000 / v <= 9) || 200;
    for (let k = step; k * 1000 < rt.len - step * 300; k += step) { const p = at(rt, k * 1000), [x, y] = P(p.lat, p.lon); pill(g, x, y, k + ' km', '#111c', '#fff', 'bold 11px sans-serif'); }
    // Orte mit Nummer in Fahrreihenfolge; Namen nur, wo sie sich nicht überdecken
    const used = [];
    (S.places || []).forEach((p, i) => {
      const q = at(rt, p.at), [x, y] = P(q.lat, q.lon); if (x < 0 || y < 0 || x > W || y > H) return;
      g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, 9, 0, 7); g.fill(); g.strokeStyle = '#111'; g.lineWidth = 2; g.stroke();
      g.fillStyle = '#111'; g.font = 'bold 11px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), x, y + 0.5);
      g.font = 'bold 13px sans-serif'; const w = g.measureText(p.name).width + 12, box = [x - w / 2, y - 33, x + w / 2, y - 13];
      if (!used.some((u) => box[0] < u[2] && box[2] > u[0] && box[1] < u[3] && box[3] > u[1])) { used.push(box); pill(g, x, y - 23, p.name, '#fffffff0', '#111', 'bold 13px sans-serif'); }
    });
    // Start und Ziel
    const s0 = rt.shape[0], e0 = rt.shape[rt.shape.length - 1], round = root.Nav.hav(s0.lat, s0.lon, e0.lat, e0.lon) < 300;
    const flag = (p, text, bg) => { const [x, y] = P(p.lat, p.lon); g.fillStyle = bg; g.beginPath(); g.arc(x, y, 8, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); pill(g, x, y + 21, text, bg, '#fff', 'bold 13px sans-serif'); };
    if (!round) flag(e0, 'Ziel', '#9333ea');
    flag(s0, round ? 'Start + Ziel' : 'Start', '#15803d');
    if (S.mark) { const [x, y] = P(S.mark.lat, S.mark.lon); g.strokeStyle = '#dc2626'; g.lineWidth = 4; g.beginPath(); g.arc(x, y, 17, 0, 7); g.stroke(); }
    if (S.car) {
      const [x, y] = P(S.car.lat, S.car.lon), [x2, y2] = P(S.car.next.lat, S.car.next.lon);
      g.save(); g.translate(x, y); g.rotate(Math.atan2(y2 - y, x2 - x));
      g.fillStyle = '#dc2626'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.moveTo(16, 0); g.lineTo(-11, -11); g.lineTo(-5, 0); g.lineTo(-11, 11); g.closePath(); g.stroke(); g.fill(); g.restore();
    }
    if (tiles && root.MapTiles) root.MapTiles.credit(g, W, H);
  }

  const turns = () => (S.rt.steps || []).filter((s) => s.kind !== 'depart');
  function list() {
    el.querySelectorAll('.rmTabs button').forEach((b) => b.classList.toggle('on', b.dataset.rm === S.tab));
    const box = el.querySelector('.rmList');
    const row = (i, ico, title, sub) => `<button class="rmRow" data-at="${i}"><i>${ico}</i><span><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>`;
    if (S.tab === 'turns') {
      box.innerHTML = turns().map((s) => row(Math.round(s.at), root.Nav.icon(s, { style: 'klassisch' }), s.text || s.street || 'weiter', 'nach ' + km(s.at))).join('') || '<div class="rmHint">Keine Abbiegungen vorhanden.</div>';
      return;
    }
    let h = row(0, '🟢', 'Start', km(0));
    if (S.places) h += S.places.map((p, i) => row(Math.round(p.at), i + 1, p.name, 'bei ' + km(p.at))).join('') || '<div class="rmHint">Keine Orte an der Strecke gefunden.</div>';
    else h += S.placeErr ? '<div class="rmHint">Ortsliste nicht erreichbar. Die Städtenamen stehen auch auf der Karte.<button class="rmRetry" data-rm="retry">Nochmal versuchen</button></div>' : '<div class="rmHint">Orte werden gesucht …</div>';
    box.innerHTML = h + row(Math.round(S.rt.len), '🏁', 'Ziel', km(S.rt.len));
  }
  function jump(m) {
    stopPlay(); const p = at(S.rt, m);
    S.mark = p; S.cx = wx(p.lon); S.cy = wy(p.lat); S.sc = Math.max(S.sc, 256 * 2 ** 14); S.fitted = false; redraw();
  }

  // ----- Abspielen: Pfeil fährt die Strecke ab, Karte folgt -----
  function stopPlay() {
    if (anim) cancelAnimationFrame(anim); anim = 0;
    if (!el) return;
    el.querySelector('.rmPlay').textContent = '▶ Strecke abspielen'; el.querySelector('.rmNow').hidden = true;
    if (S) S.car = null;
  }
  function play() {
    if (anim) { stopPlay(); redraw(); return; }
    const rt = S.rt, secs = Math.max(20, Math.min(90, rt.len / 1000)), speed = rt.len / secs, st = turns();
    let m = 0, last = null;
    S.mark = null; S.fitted = false; S.sc = clampSc(256 * 2 ** 13.6);
    el.querySelector('.rmPlay').textContent = '⏸ Stopp';
    const now = el.querySelector('.rmNow'); now.hidden = false;
    const tick = (t) => {
      if (last != null) m += speed * Math.min(0.1, (t - last) / 1000);
      last = t;
      const p = at(rt, m);
      S.car = { lat: p.lat, lon: p.lon, next: at(rt, Math.min(rt.len, m + 60)) };
      if (m + 60 > rt.len) S.car.next = { lat: 2 * p.lat - at(rt, m - 60).lat, lon: 2 * p.lon - at(rt, m - 60).lon };
      S.cx = wx(p.lon); S.cy = wy(p.lat);
      const place = (S.places || []).filter((q) => q.at <= m + 300).pop(), turn = st.find((s) => s.at > m + 5);
      const text = `<b>${km(Math.min(m, rt.len))} von ${km(rt.len)}</b>${place ? '<span>📍 ' + esc(place.name) + '</span>' : ''}${turn ? '<span>' + esc(turn.text || '') + '</span>' : ''}`;
      if (now.innerHTML !== text) now.innerHTML = text;
      draw();
      if (m >= rt.len) { stopPlay(); fit(); redraw(); return; }
      anim = requestAnimationFrame(tick);
    };
    anim = requestAnimationFrame(tick);
  }

  async function other(btn) {
    stopPlay(); btn.disabled = true; btn.textContent = 'Rechne …';
    try {
      const o = await S.o.onAlt();
      if (o && o.rt && open_) open(Object.assign({}, S.o, o));
      else if (open_) { const now = el.querySelector('.rmNow'); now.innerHTML = '<span>Gerade keine andere Variante gefunden.</span>'; now.hidden = false; setTimeout(() => { if (!anim) now.hidden = true; }, 3500); }
    } finally { btn.disabled = false; btn.textContent = '🔄 Andere'; }
  }
  function onClick(e) {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.at != null) return jump(+t.dataset.at);
    if (S.pick) {
      const p = S.pick;
      if (t.dataset.del != null) { p.pts.splice(+t.dataset.del, 1); pickList(); return redraw(); }
      if (t.dataset.pt != null) { const q = p.pts[+t.dataset.pt]; S.cx = wx(q.lon); S.cy = wy(q.lat); return redraw(); }
      if (t.dataset.rm === 'undo') { p.pts.pop(); p.msg = ''; pickList(); return redraw(); }
      if (t.dataset.rm === 'clear') { p.pts.length = 0; p.msg = ''; S.mark = null; pickList(); return redraw(); }
      if (t.dataset.rm === 'build') return buildLoop();
      if (t.dataset.rm === 'find') return search();
      if (t.dataset.rm === 'all') { fitPick(); return redraw(); }
    }
    const k = t.dataset.rm;
    if (k === 'x') return close();
    if (k === 'go') { const f = S.o.onGo; return close(f); }
    if (k === 'edit') return S.o.onEdit();
    if (k === 'alt') return other(t);
    if (k === 'in') { stopPlay(); return zoom(1.6); }
    if (k === 'out') { stopPlay(); return zoom(0.625); }
    if (k === 'all') { stopPlay(); S.mark = null; fit(); return redraw(); }
    if (k === 'play') return play();
    if (k === 'retry') { S.placeErr = false; list(); return loadPlaces(S.rt); }
    if (k === 'orte' || k === 'turns') { S.tab = k; list(); }
  }

  // kleine Vorschau (ganze Strecke) in eine vorhandene Leinwand
  const minis = new Set(); let miniHook = false;
  function mini(cv, rt) {
    const W = cv.clientWidth || 300, H = cv.clientHeight || 190, d = Math.min(2, root.devicePixelRatio || 1);
    cv.width = W * d; cv.height = H * d; const g = cv.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0);
    let a = 1, b = 0, c = 1, e = 0;
    rt.shape.forEach((p) => { const x = wx(p.lon), y = wy(p.lat); a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); e = Math.max(e, y); });
    const view = { cx: (a + b) / 2, cy: (c + e) / 2, sc: Math.min((W - 30) / Math.max(1e-9, b - a), (H - 30) / Math.max(1e-9, e - c)) };
    const { P, tiles } = paint(g, rt, view, W, H, { small: true });
    const [x, y] = P(rt.shape[0].lat, rt.shape[0].lon); g.fillStyle = '#15803d'; g.beginPath(); g.arc(x, y, 7, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke();
    if (tiles && root.MapTiles) root.MapTiles.credit(g, W, H);
    cv._rt = rt; minis.add(cv);
    if (!miniHook && root.MapTiles) {
      miniHook = true;
      root.MapTiles.onLoad(() => minis.forEach((c2) => { if (!c2.isConnected) minis.delete(c2); else if (c2.offsetParent !== null || c2.getClientRects().length) mini(c2, c2._rt); }));
    }
  }

  root.RouteMap = Object.assign({ open, close: () => close(), isOpen: () => open_ || closing, mini, arrows }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
