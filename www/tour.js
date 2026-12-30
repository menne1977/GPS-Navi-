/* Tour planen: Rundkurs nach Kilometern oder Zeit, GPX-/Track-Import mit Wegpunkten, Tour mit KI planen und einfügen.
   Reine Logik oben (läuft auch in Node für Tests), Oberfläche darunter. */
(function (root) {
  'use strict';
  const Nav = root.Nav || (typeof require !== 'undefined' ? require('./nav.js') : null);
  const RAD = Math.PI / 180;
  // Punkt in m Metern Entfernung, Richtung deg (0 = Norden)
  const move = (p, deg, m) => ({ lat: p.lat + Math.cos(deg * RAD) * m / 111320, lon: p.lon + Math.sin(deg * RAD) * m / (111320 * Math.cos(p.lat * RAD)) });
  const dist = (a, b) => Nav.hav(a.lat, a.lon, b.lat, b.lon);

  const AREA = {
    land: { f: 1.35, kmh: 55, n: 3, max: 60000 },
    stadt: { f: 1.5, kmh: 28, n: 5, max: 9000 },
    mix: { f: 1.35, kmh: 45, n: 3, max: 45000 }
  };
  // Zwischenpunkte auf einem Kreis, der durch den Startpunkt geht
  function ring(start, r, heading, n, ccw) {
    const c = move(start, heading, r), out = [];
    for (let k = 1; k <= n; k++) out.push(move(c, heading + 180 + (ccw ? -1 : 1) * k * 360 / (n + 1), r));
    return out;
  }
  // Ideale Punkte auf nahe interessante Ziele legen; im Modus „außerhalb“ Städte meiden
  function snap(points, r, pois, towns, area) {
    const used = new Set();
    return points.map((p) => {
      let best = null, bd = r * (area === 'stadt' ? 0.55 : 0.35);
      pois.forEach((q, i) => {
        if (used.has(i) || (area === 'land' && towns.some((t) => dist(q, t) < t.r))) return;
        const d = dist(p, q) * (q.w || 1); if (d < bd) { bd = d; best = i; }
      });
      if (best != null) { used.add(best); return pois[best]; }
      if (area === 'land') { const t = towns.find((x) => dist(p, x) < x.r); if (t) return move(t, Math.atan2((p.lon - t.lon) * Math.cos(t.lat * RAD), p.lat - t.lat) / RAD, t.r * 1.2); }
      return p;
    });
  }
  async function findPois(start, r, heading, area, fetchFn) {
    const c = move(start, heading, r), R = Math.round(Math.min(area === 'stadt' ? 9000 : 50000, r * 1.5));
    const at = `(around:${R},${c.lat.toFixed(4)},${c.lon.toFixed(4)})`;
    const want = area === 'stadt'
      ? `nwr${at}["tourism"~"^(attraction|viewpoint|museum)$"]["name"];nwr${at}["historic"~"^(castle|monument|memorial|city_gate|manor)$"]["name"];way${at}["man_made"="bridge"]["name"];`
      : `node${at}["tourism"="viewpoint"];node${at}["place"="village"];` + (area === 'mix' ? `nwr${at}["historic"="castle"];` : '');
    const q = `[out:json][timeout:20];(${want});out tags center 250;` + (area === 'land' ? `node${at}["place"~"^(city|town)$"];out tags center 80;` : '');
    const j = await Nav.overpass(q, fetchFn), pois = [], towns = [];
    (j.elements || []).forEach((e) => {
      const t = e.tags || {}, lat = e.lat != null ? e.lat : e.center && e.center.lat, lon = e.lon != null ? e.lon : e.center && e.center.lon;
      if (lat == null) return;
      if (t.place === 'city' || t.place === 'town') { const pop = +t.population || 0; towns.push({ lat, lon, r: pop >= 100000 ? 4000 : pop >= 30000 ? 2500 : 1500 }); return; }
      pois.push({ lat, lon, name: t.name || (t.tourism === 'viewpoint' ? 'Aussichtspunkt' : ''), w: t.tourism === 'viewpoint' || t.historic === 'castle' ? 0.75 : 1 });
    });
    return { pois, towns };
  }
  // o: {by:'km'|'zeit', km, min, area:'land'|'stadt'|'mix', heading, ccw, costing}
  async function loop(start, o, fetchFn, progress) {
    const A = AREA[o.area] || AREA.land, walk = o.costing === 'pedestrian';
    const target = o.by === 'zeit' ? o.min * 60 : o.km * 1000;
    if (!(target > 0)) throw new Error('Bitte Länge oder Dauer angeben');
    const meters = o.by === 'zeit' ? target * (walk ? 4.8 : A.kmh) / 3.6 : target;
    const head = o.heading == null ? Math.random() * 360 : o.heading, ccw = o.ccw == null ? Math.random() < 0.5 : o.ccw;
    let r = Math.max(200, Math.min(A.max, meters / (2 * Math.PI * A.f)));
    let found = { pois: [], towns: [] };
    if (progress) progress('Suche interessante Ziele …');
    try { found = await findPois(start, r, head, o.area, fetchFn); } catch (_) { /* ohne Ziele weiter */ }
    const opt = walk ? {} : Object.assign({ use_highways: 0 }, o.costing === 'motorcycle' ? { use_trails: 0.1 } : {});
    let best = null, err = null;
    for (let k = 0; k < 5; k++) {
      if (progress) progress('Rundkurs rechnen … Versuch ' + (k + 1));
      // nach zwei Fehlversuchen ohne gefundene Ziele, falls diese den Kurs verzerren
      const via = snap(ring(start, r, head, A.n, ccw), r, k < 3 ? found.pois : [], found.towns, o.area);
      let rt = null;
      try { rt = await Nav.through([start].concat(via, [start]), fetchFn, { costing: o.costing || 'auto', opt }); } catch (e) { err = e; r *= 0.9; continue; }
      const got = o.by === 'zeit' ? rt.dur : rt.len, ratio = target / Math.max(1, got), off = Math.abs(1 - got / target);
      if (!best || off < best.off) best = { rt, off, names: via.map((v) => v.name).filter(Boolean), heading: head };
      if (off < 0.1) break;
      r = Math.max(150, Math.min(A.max, r * Math.max(0.6, Math.min(1.6, ratio))));
    }
    if (!best) throw err || new Error('Kein Rundkurs gefunden');
    return best;
  }

  // Antwort einer KI oder eigene Liste lesen: GPX, JSON oder eine Zeile je Punkt („Name“ oder „51.5, 7.1“)
  function parsePlan(text) {
    const t = String(text || '').trim();
    if (/<gpx[\s>]/i.test(t)) return { gpx: t };
    const fix = (p) => {
      if (typeof p === 'string') p = { name: p };
      const lat = parseFloat(p.lat != null ? p.lat : p.latitude), lon = parseFloat(p.lon != null ? p.lon : p.lng != null ? p.lng : p.longitude);
      return { name: String(p.name || p.ort || '').trim(), lat: isFinite(lat) && Math.abs(lat) <= 90 ? lat : null, lon: isFinite(lon) && Math.abs(lon) <= 180 ? lon : null };
    };
    const a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) {
      let j = null; try { j = JSON.parse(t.slice(a, b + 1).replace(/,\s*([}\]])/g, '$1')); } catch (_) { throw new Error('Das JSON ist unvollständig. Bitte die ganze Antwort kopieren.'); }
      const list = j.punkte || j.points || j.stops || j.waypoints;
      if (!Array.isArray(list)) throw new Error('Keine Punkte gefunden');
      return { name: String(j.name || ''), points: list.map(fix).filter((p) => p.name || p.lat != null) };
    }
    const points = t.split(/\n+/).map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(-?\d{1,2}\.\d+)\s*[,; ]\s*(-?\d{1,3}\.\d+)$/);
      return m ? fix({ lat: m[1], lon: m[2] }) : fix(l);
    });
    return { name: '', points };
  }
  function aiPrompt(o) {
    const size = o.by === 'zeit' ? 'etwa ' + (o.min >= 60 ? Math.floor(o.min / 60) + ' Stunden ' : '') + (o.min % 60 ? (o.min % 60) + ' Minuten ' : '') + 'Fahrzeit' : 'etwa ' + o.km + ' km';
    const area = { land: 'außerhalb der Städte, schöne kurvige Landstraßen', stadt: 'nur innerhalb der Stadt, über interessante Straßen und Sehenswürdigkeiten', mix: 'Stadt und Land gemischt' }[o.area];
    return `Plane mir eine Rundtour mit ${o.veh === 'motorrad' ? 'dem Motorrad' : o.veh === 'fuss' ? 'zu Fuß' : 'dem Auto'}: ${size}, ${area}.`
      + (o.start ? ` Start und Ziel: ${o.start.lat.toFixed(4)}, ${o.start.lon.toFixed(4)}.` : ' Start und Ziel: (bitte hier eintragen).')
      + (o.wish ? ' Wunsch: ' + o.wish + '.' : '')
      + '\nAntworte NUR mit JSON in genau dieser Form, ohne Erklärung:\n{"name":"Name der Tour","punkte":[{"name":"Ort, Straße oder Sehenswürdigkeit mit Stadt","lat":51.0000,"lon":7.0000}]}\n'
      + 'Gib 4 bis 12 Zwischenpunkte in Fahrreihenfolge an (ohne Start und Ziel). Nenne nur Orte, die es wirklich gibt.';
  }
  // Namen über die Ortssuche auflösen; Koordinaten der KI nur, wenn sie zum Namen passen oder die Suche nichts findet
  async function resolve(points, near, fetchFn, progress) {
    const out = [], missing = [];
    for (let i = 0; i < Math.min(points.length, 20); i++) {
      const p = points[i]; if (progress) progress('Suche Punkt ' + (i + 1) + ' von ' + points.length + ' …');
      let hit = null;
      if (p.name) { try { hit = (await Nav.geocode(p.name, p.lat != null ? p : near, fetchFn))[0] || null; } catch (_) { /* egal */ } }
      if (hit && (p.lat == null || dist(hit, p) < 15000)) out.push({ lat: hit.lat, lon: hit.lon, name: p.name });
      else if (p.lat != null) out.push({ lat: p.lat, lon: p.lon, name: p.name });
      else missing.push(p.name);
    }
    return { points: out, missing };
  }

  // Angetippte Punkte zu einer möglichst kurzen Runde ordnen (nächster Nachbar, dann Überkreuzungen auflösen)
  function order(start, pts) {
    const rest = pts.slice(), path = [];
    let cur = start;
    while (rest.length) { let bi = 0; rest.forEach((q, i) => { if (dist(cur, q) < dist(cur, rest[bi])) bi = i; }); cur = rest.splice(bi, 1)[0]; path.push(cur); }
    const all = [start].concat(path, [start]);
    for (let again = true, n = 0; again && n < 30; n++) {
      again = false;
      for (let i = 1; i < all.length - 2; i++) for (let j = i + 1; j < all.length - 1; j++) {
        if (dist(all[i - 1], all[j]) + dist(all[i], all[j + 1]) < dist(all[i - 1], all[i]) + dist(all[j], all[j + 1]) - 1) { all.splice(i, j - i + 1, ...all.slice(i, j + 1).reverse()); again = true; }
      }
    }
    return all.slice(1, -1);
  }

  const pure = { order, ring, snap, loop, parsePlan, aiPrompt, resolve, move };
  if (typeof window === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ================= Oberfläche =================
  let H = null;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const km = (m) => (m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',') + ' km';
  const dur = (s) => { const m = Math.round(s / 60); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } };
  const cfg = () => Object.assign({ by: 'km', km: 40, h: 1, m: 0, area: 'land', dir: 'x', wish: '', back: true }, load('tachoPlan', {}));
  const DIRS = [['x', 'Zufall', null], ['n', 'Norden', 0], ['o', 'Osten', 90], ['s', 'Süden', 180], ['w', 'Westen', 270]];
  let tab = 'rund', result = null, busy = false, wpts = [];

  function veh() { const v = window.NavUI && NavUI.veh ? NavUI.veh() : 'auto'; return v; }
  const costing = () => (veh() === 'motorrad' ? 'motorcycle' : veh() === 'fuss' ? 'pedestrian' : 'auto');
  function status(t, bad) { const el = $('#tpMsg'); if (el) { el.textContent = t || ''; el.className = bad ? 'bad' : ''; } }
  const close = () => { const s = $('#tpSheet'); if (s) s.hidden = true; };

  const chips = (k, list, cur) => `<div class="tpC">${list.map(([v, t]) => `<button class="tpChip${String(cur) === String(v) ? ' on' : ''}" data-set="${k}" data-v="${v}">${t}</button>`).join('')}</div>`;
  function body() {
    const c = cfg();
    const size = `<div class="tpL">Festlegen nach</div>${chips('by', [['km', 'Kilometern'], ['zeit', 'Zeit']], c.by)}`
      + (c.by === 'km' ? `${chips('km', [15, 30, 50, 80, 120, 200].map((v) => [v, v + ' km']), c.km)}<label class="tpIn">oder genau <input type="number" inputmode="numeric" min="2" max="600" data-in="km" value="${c.km}"> km</label>`
        : `${chips('dauer', [[30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1½ h'], [120, '2 h'], [180, '3 h']], c.h * 60 + c.m)}<label class="tpIn">oder genau <input type="number" inputmode="numeric" min="0" max="12" data-in="h" value="${c.h}"> Std <input type="number" inputmode="numeric" min="0" max="59" data-in="m" value="${c.m}"> Min</label>`);
    const area = `<div class="tpL">Wo</div>${chips('area', [['land', 'Außerhalb der Stadt'], ['stadt', 'Nur Stadt, interessante Straßen'], ['mix', 'Gemischt']], c.area)}`;
    if (tab === 'rund') {
      return `<button class="act" data-do="pick">📍 Selbst Punkte auf der Karte antippen</button>` + size + area + `<div class="tpL">Richtung</div>${chips('dir', DIRS.map((d) => [d[0], d[1]]), c.dir)}<button class="act pri" data-do="loop">🔄 Rundkurs planen</button>` + resultHTML();
    }
    if (tab === 'ki') {
      return size + area + `<label class="tpIn col">Besondere Wünsche<input type="text" data-in="wish" value="${esc(c.wish)}" placeholder="z. B. Seen, Burgen, kein Kopfsteinpflaster"></label>`
        + `<button class="act" data-do="copy">1. Text für die KI kopieren</button><div class="tpHint">In ChatGPT, Claude o. Ä. einfügen. Der Text enthält deinen Standort.</div>`
        + `<textarea id="tpPaste" rows="6" placeholder="2. Antwort der KI hier einfügen (oder selbst eine Zeile je Ort, oder GPX-Text)"></textarea>`
        + `<label class="tpIn"><input type="checkbox" data-in="back" ${c.back ? 'checked' : ''}> Am Ende zurück zum Start</label><button class="act pri" data-do="paste">3. Tour erstellen</button>` + resultHTML();
    }
    const saved = load('tachoImports', []);
    return `<button class="act pri" data-do="file">📥 GPX-Datei wählen</button><div class="tpHint">Touren, Tracks (auch Offroad) und Wegpunkte aus Komoot, Calimoto, BaseCamp und anderen Planern. Tracks werden genau so gefahren, wie sie gezeichnet sind.</div>`
      + (wpts.length ? `<div class="tpL">Wegpunkte (antippen = hinfahren)</div>` + wpts.map((w, i) => `<button class="tpRow" data-wpt="${i}">📍 ${esc(w.name || 'Punkt ' + (i + 1))}</button>`).join('') : '')
      + (saved.length ? `<div class="tpL">Gespeicherte Touren</div>` + saved.map((s, i) => `<div class="tpSaved"><button class="tpRow" data-load="${i}"><b>${esc(s.n)}</b><small>${km(s.len)}${s.w && s.w.length ? ' · ' + s.w.length + ' Wegpunkte' : ''}</small></button><button data-see="${i}" aria-label="Auf Karte ansehen">🗺</button><button data-rev="${i}" aria-label="Rückwärts fahren">⇄</button><button data-del="${i}" aria-label="Löschen">🗑</button></div>`).join('') : '');
  }
  function resultHTML() {
    if (!result) return '';
    const r = result.rt, c = cfg(), want = c.by === 'km' ? c.km * 1000 : (c.h * 60 + c.m) * 60, got = c.by === 'km' ? r.len : r.dur;
    return `<div class="tpRes"><b>${km(r.len)} · ${dur(r.dur)}</b>${result.loop && want && Math.abs(got / want - 1) > 0.15 ? '<small class="bad">Weicht vom Wunsch ab – „Andere Variante“ probieren.</small>' : ''}`
      + `<canvas id="tpMap"></canvas>${result.names.length ? `<small>Vorbei an: ${esc(result.names.join(', '))}</small>` : ''}`
      + `<button class="act pri" data-do="map">🗺 Auf Karte ansehen (Richtung &amp; Orte)</button><button class="act" data-do="go">▶ Losfahren</button>${result.loop ? '<button class="act" data-do="loop">Andere Variante</button>' : ''}</div>`;
  }
  function drawMap() {
    const cv = $('#tpMap'); if (!cv || !result) return;
    window.RouteMap.mini(cv, result.rt);
    cv.onclick = showMap;
  }
  function showMap() { if (result) window.RouteMap.open(viewOf(result)); }
  function render() {
    const s = $('#tpSheet'); if (!s) return;
    const box = s.querySelector('.tpBox'), top = box.scrollTop;
    $('#tpTabs').innerHTML = [['rund', 'Rundkurs'], ['ki', 'Mit KI'], ['gpx', 'GPX / Tracks']].map(([v, t]) => `<button class="${tab === v ? 'on' : ''}" data-tab="${v}">${t}</button>`).join('');
    $('#tpBody').innerHTML = body(); box.scrollTop = top; drawMap();
  }
  function open(which) {
    let s = $('#tpSheet');
    if (!s) {
      s = document.createElement('div'); s.id = 'tpSheet';
      s.innerHTML = '<div class="tpBox"><div class="tpHead"><b>Tour planen</b><button data-do="x" aria-label="Schließen">✕</button></div><div id="tpTabs"></div><div id="tpBody"></div><div id="tpMsg"></div></div>';
      document.body.appendChild(s);
      s.addEventListener('click', onClick); s.addEventListener('change', onChange);
    }
    if (which && which !== tab) { tab = which; result = null; }
    status(''); s.hidden = false; render();
  }
  function onChange(e) {
    const k = e.target.dataset && e.target.dataset.in; if (!k) return;
    const c = cfg(); c[k] = e.target.type === 'checkbox' ? e.target.checked : k === 'wish' ? e.target.value : Math.max(0, +e.target.value || 0);
    store('tachoPlan', c);
  }
  function onClick(e) {
    if (e.target.id === 'tpSheet') return close();
    const t = e.target.closest('button'); if (!t) return;
    const d = t.dataset;
    if (d.do === 'x') return close();
    if (d.tab) { tab = d.tab; result = null; status(''); return render(); }
    if (d.set) { const c = cfg(); if (d.set === 'dauer') { c.h = Math.floor(+d.v / 60); c.m = +d.v % 60; } else c[d.set] = d.set === 'km' ? +d.v : d.v; store('tachoPlan', c); result = null; return render(); }
    if (d.do === 'loop') return planLoop();
    if (d.do === 'go') return go(result);
    if (d.do === 'map') return showMap();
    if (d.do === 'pick') return showPicker();
    if (d.do === 'copy') return copyPrompt();
    if (d.do === 'paste') return fromText($('#tpPaste').value);
    if (d.do === 'file') return importFile();
    if (d.wpt != null) { const w = wpts[+d.wpt]; close(); return H.navigate({ lat: w.lat, lon: w.lon, name: w.name || 'Wegpunkt' }); }
    const saved = load('tachoImports', []);
    if (d.see != null) return seeSaved(saved[+d.see]);
    if (d.load != null || d.rev != null) return driveSaved(saved[+(d.load != null ? d.load : d.rev)], d.rev != null);
    if (d.del != null && window.confirm('„' + saved[+d.del].n + '“ löschen?')) { saved.splice(+d.del, 1); store('tachoImports', saved); render(); }
  }
  async function run(fn) {
    if (busy) return 'Ich rechne schon.';
    if (!H.here()) { status('Noch kein Standort. Bitte kurz warten.', true); return 'Noch kein Standort.'; }
    busy = true;
    try { return await fn(); } catch (e) { const m = (e && e.message) || String(e); status(m, true); H.toast(m, 6000); return m; } finally { busy = false; }
  }
  function planLoop() {
    return run(async () => {
      const c = cfg(); result = null; render();
      const res = await loop(H.here(), { by: c.by, km: c.km, min: c.h * 60 + c.m, area: c.area, heading: DIRS.find((x) => x[0] === c.dir)[2], costing: costing() }, H.fetch, status);
      result = { rt: res.rt, names: res.names, name: 'Rundkurs', loop: true };
      status(''); render(); const el = document.querySelector('.tpRes'); if (el) el.scrollIntoView({ block: 'nearest' });
      return 'Rundkurs mit ' + km(res.rt.len) + ', etwa ' + dur(res.rt.dur) + '. Tippe auf Losfahren.';
    });
  }
  async function copyPrompt() {
    const c = cfg(), text = aiPrompt({ by: c.by, km: c.km, min: c.h * 60 + c.m, area: c.area, wish: c.wish, veh: veh(), start: H.here() });
    try { await navigator.clipboard.writeText(text); status('Text kopiert. Jetzt in deiner KI einfügen.'); }
    catch (_) { const p = $('#tpPaste'); p.value = text; p.select(); status('Kopieren nicht möglich: Text steht im Feld, bitte von Hand kopieren.', true); }
  }
  function fromText(text) {
    return run(async () => {
      const plan = parsePlan(text);
      if (plan.gpx) return useGpx(plan.gpx, 'KI-Tour');
      if (!plan.points.length) throw new Error('Bitte erst die Antwort einfügen.');
      const here = H.here(), res = await resolve(plan.points, here, H.fetch, status);
      if (!res.points.length) throw new Error('Keinen der Orte gefunden.');
      status('Route rechnen …');
      const all = [here].concat(res.points, cfg().back ? [here] : []);
      const rt = await Nav.through(all, H.fetch, { costing: costing(), opt: {} });
      result = { rt, names: res.points.map((p) => p.name).filter(Boolean), name: plan.name || 'KI-Tour' };
      render(); status(res.missing.length ? 'Nicht gefunden: ' + res.missing.join(', ') : '', !!res.missing.length);
      return 'Tour fertig.';
    });
  }
  function go(r) {
    if (!r) return; close();
    const sh = r.rt.shape, last = sh[sh.length - 1];
    return window.NavPlus.startRoute({ rt: r.rt, start: sh[0], dest: { name: r.name, lat: last.lat, lon: last.lon } }, r.name);
  }

  // ----- GPX / Tracks -----
  function thin(pts, max) { const s = Math.ceil(pts.length / max); return pts.filter((p, i) => i % s === 0 || i === pts.length - 1).map((p) => [+p.lat.toFixed(5), +p.lon.toFixed(5)]); }
  async function useGpx(text, fallback) {
    const g = window.NavPlus.gpxParse(text); wpts = g.wpts || [];
    const name = g.name || String(fallback || 'Tour').replace(/\.gpx$/i, '');
    if (g.pts.length < 2) { if (!wpts.length) throw new Error('Keine Strecke in der Datei gefunden'); tab = 'gpx'; open(); status(wpts.length + ' Wegpunkt(e) geladen.'); return 'Wegpunkte geladen.'; }
    let rt, start;
    if (g.kind === 'wpt') { status('Route durch die Wegpunkte …'); rt = await Nav.through([H.here()].concat(g.pts.slice(0, 18)), H.fetch, { costing: costing(), opt: {} }); start = rt.shape[0]; }
    else { const r = window.NavPlus.routeFromPoints(g.pts, name); rt = r.rt; start = r.start; }
    const saved = load('tachoImports', []).filter((s) => s.n !== name);
    saved.unshift({ n: name, len: Math.round(rt.len), pts: thin(rt.shape, 1500), w: wpts.slice(0, 50) });
    if (!store('tachoImports', saved.slice(0, 12))) store('tachoImports', saved.slice(0, 3));
    const last = rt.shape[rt.shape.length - 1];
    close();
    return window.NavPlus.startRoute({ rt, start, dest: { name, lat: last.lat, lon: last.lon } }, name);
  }
  async function importFile() {
    const f = await window.Creator.pickFile('.gpx,application/gpx+xml,application/xml,text/xml'); if (!f) return;
    try { await useGpx(await f.text(), f.name); } catch (e) { const m = 'GPX: ' + ((e && e.message) || e); status(m, true); H.toast(m, 6000); }
  }
  function driveSaved(s, reverse) {
    if (!s) return;
    const pts = s.pts.map((p) => ({ lat: p[0], lon: p[1] })); if (reverse) pts.reverse();
    wpts = s.w || [];
    const r = window.NavPlus.routeFromPoints(pts, s.n); close();
    return window.NavPlus.startRoute(r, s.n + (reverse ? ' (rückwärts)' : ''));
  }

  // Wegpunkte auf der Karte antippen, daraus einen Rundkurs bauen
  function showPicker() {
    const p = load('tachoPick', { pts: [], sort: true });
    window.RouteMap.open({
      fetch: H.fetch,
      pick: {
        points: p.pts, sort: p.sort, start: H.here(), order,
        onChange: (pts, sort) => store('tachoPick', { pts, sort }),
        onBuild: async (start, via) => {
          const c = costing(), opt = c === 'pedestrian' ? undefined : Object.assign({ use_highways: 0 }, c === 'motorcycle' ? { use_trails: 0.1 } : {});
          let rt;
          try { rt = await Nav.through([start].concat(via, [start]), H.fetch, { costing: c, opt }); }
          catch (_) { throw new Error('Keine Route gefunden. Liegt ein Punkt abseits von Straßen? Bitte verschieben.'); }
          const r = { rt, names: [], name: 'Eigener Rundkurs', pick: true };
          result = r; tab = 'rund'; render();
          return viewOf(r);
        }
      }
    });
    return 'Tippe die Punkte auf der Karte an.';
  }
  function viewOf(r) {
    return {
      rt: r.rt, name: r.name, fetch: H.fetch, onGo: () => go(r), onEdit: r.pick ? showPicker : null,
      onAlt: r.loop ? async () => { await planLoop(); return result && result !== r ? viewOf(result) : null; } : null
    };
  }

  function seeSaved(s) {
    if (!s) return;
    const r = window.NavPlus.routeFromPoints(s.pts.map((p) => ({ lat: p[0], lon: p[1] })), s.n);
    window.RouteMap.open({ rt: r.rt, name: s.n, fetch: H.fetch, onGo: () => driveSaved(s, false) });
  }

  // Sprachbefehl „Rundkurs 50 Kilometer“ / „Rundkurs 2 Stunden“
  function voice(a) {
    const c = cfg();
    if (a.km) { c.by = 'km'; c.km = a.km; } else if (a.min) { c.by = 'zeit'; c.h = Math.floor(a.min / 60); c.m = a.min % 60; }
    store('tachoPlan', c); open('rund');
    return a.km || a.min ? planLoop() : Promise.resolve('Wähle Länge oder Zeit.');
  }

  function init(h) { H = h; }
  root.TourPlan = Object.assign({ init, open, close, voice, importFile }, pure);
})(typeof window !== 'undefined' ? window : globalThis);
