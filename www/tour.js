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
  // Was man unterwegs sehen möchte
  const KINDS = {
    berge: { icon: '⛰', label: 'Berge', none: 'Berge', q: ['node{at}["natural"~"^(peak|hill)$"]["name"]'] },
    seen: { icon: '🌊', label: 'Seen', none: 'Seen', q: ['nwr{at}["natural"="water"]["name"]["water"!~"^(river|canal|stream|ditch|wastewater)$"]'] },
    wald: { icon: '🌲', label: 'Wälder', none: 'Wälder', q: ['nwr{at}["landuse"="forest"]["name"]', 'nwr{at}["natural"="wood"]["name"]'] },
    burg: { icon: '🏰', label: 'Burgen', none: 'Burgen', q: ['nwr{at}["historic"~"^(castle|manor|ruins|fort)$"]["name"]'] },
    aussicht: { icon: '👀', label: 'Aussicht', none: 'Aussichtspunkte', q: ['node{at}["tourism"="viewpoint"]'] },
    kurven: { icon: '〰', label: 'Kurven', q: [] }
  };
  function kindOf(t) {
    if (t.natural === 'peak' || t.natural === 'hill') return 'berge';
    if (t.natural === 'water') return 'seen';
    if (t.natural === 'wood' || t.landuse === 'forest') return 'wald';
    if (/^(castle|manor|ruins|fort)$/.test(t.historic || '')) return 'burg';
    if (t.tourism === 'viewpoint') return 'aussicht';
    return '';
  }
  // Ideale Punkte auf nahe interessante Ziele legen; im Modus „außerhalb“ Städte meiden
  function snap(points, r, pois, towns, area, want) {
    const used = new Set(), picked = [], wish = want && want.length;
    return points.map((p) => {
      let best = null, bd = r * (wish ? 0.75 : area === 'stadt' ? 0.55 : 0.35);
      pois.forEach((q, i) => {
        if (used.has(i) || (area === 'land' && !wish && towns.some((t) => dist(q, t) < t.r))) return;
        if (picked.some((o) => dist(o, q) < r * 0.3)) return;
        // noch nicht vertretene Wunsch-Arten bevorzugen
        const fresh = wish && q.kind && !picked.some((o) => o.kind === q.kind) ? 0.6 : 1;
        const d = dist(p, q) * (q.w || 1) * fresh; if (d < bd) { bd = d; best = i; }
      });
      if (best != null) { used.add(best); picked.push(pois[best]); return pois[best]; }
      if (area === 'land') { const t = towns.find((x) => dist(p, x) < x.r); if (t) return move(t, Math.atan2((p.lon - t.lon) * Math.cos(t.lat * RAD), p.lat - t.lat) / RAD, t.r * 1.2); }
      return p;
    });
  }
  async function findPois(center, R, area, want, fetchFn) {
    const at = `(around:${Math.round(R)},${center.lat.toFixed(4)},${center.lon.toFixed(4)})`;
    const kinds = (want || []).filter((k) => KINDS[k] && KINDS[k].q.length);
    let q = '[out:json][timeout:20];';
    if (kinds.length) q += kinds.map((k) => '(' + KINDS[k].q.map((x) => x.replace('{at}', at) + ';').join('') + ');out tags center 400;').join('');
    else q += '(' + (area === 'stadt'
      ? `nwr${at}["tourism"~"^(attraction|viewpoint|museum)$"]["name"];nwr${at}["historic"~"^(castle|monument|memorial|city_gate|manor)$"]["name"];way${at}["man_made"="bridge"]["name"];`
      : `node${at}["tourism"="viewpoint"];node${at}["place"="village"];` + (area === 'mix' ? `nwr${at}["historic"="castle"];` : '')) + ');out tags center 250;';
    if (area === 'land') q += `node${at}["place"~"^(city|town)$"];out tags center 80;`;
    const j = await Nav.overpass(q, fetchFn), pois = [], towns = [];
    (j.elements || []).forEach((e) => {
      const t = e.tags || {}, lat = e.lat != null ? e.lat : e.center && e.center.lat, lon = e.lon != null ? e.lon : e.center && e.center.lon;
      if (lat == null) return;
      if (t.place === 'city' || t.place === 'town') { const pop = +t.population || 0; towns.push({ lat, lon, r: pop >= 100000 ? 4000 : pop >= 30000 ? 2500 : 1500 }); return; }
      pois.push({ lat, lon, kind: kindOf(t), name: t.name || (t.tourism === 'viewpoint' ? 'Aussichtspunkt' : ''), w: !kinds.length && (t.tourism === 'viewpoint' || t.historic === 'castle') ? 0.75 : 1 });
    });
    return { pois, towns };
  }
  // Zufällige Richtung: dahin, wo die meisten gewünschten Ziele liegen
  function bestHeading(start, r, pois, want) {
    let best = 0, bs = -1;
    const off = Math.random() * 45;
    for (let k = 0; k < 8; k++) {
      const h = off + k * 45, pts = ring(start, r, h, 3, false);
      const near = pois.filter((q) => pts.some((p) => dist(p, q) < r * 0.8));
      const sc = want.filter((w) => near.some((q) => q.kind === w)).length * 100 + Math.min(60, near.length) + Math.random() * 3;
      if (sc > bs) { bs = sc; best = h; }
    }
    return best % 360;
  }

  // Punkte alle „step“ Meter entlang der Strecke
  function sample(shape, step) {
    const out = [{ lat: shape[0].lat, lon: shape[0].lon }];
    let rest = step;
    for (let i = 1; i < shape.length; i++) {
      const a = shape[i - 1], b = shape[i]; let len = dist(a, b), from = 0;
      while (len - from >= rest) { from += rest; rest = step; const f = from / len; out.push({ lat: a.lat + (b.lat - a.lat) * f, lon: a.lon + (b.lon - a.lon) * f }); }
      rest -= len - from;
    }
    return out;
  }
  // Unsinnige Stellen finden: Stichstraße hin und zurück („spur“) oder Schleife auf dieselbe Stelle („loop“)
  function detours(shape) {
    const S = 20, p = sample(shape, S), n = p.length, out = [];
    for (let k = 2; k < n - 2; k++) {
      if (dist(p[k - 2], p[k + 2]) >= 28) continue;
      let d = 2; while (k - d - 1 >= 0 && k + d + 1 < n && dist(p[k - d - 1], p[k + d + 1]) < 28) d++;
      if (d >= 3) { out.push({ from: (k - d) * S, to: (k + d) * S, type: 'spur' }); k += d; }
    }
    const max = Math.min(3000, n * S * 0.2), cell = (q) => [Math.floor(q.lat / 0.0003), Math.floor(q.lon / 0.0005)], grid = new Map();
    p.forEach((q, i) => { const [x, y] = cell(q), key = x + ':' + y; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(i); });
    for (let i = 0; i < n; i++) {
      const [x, y] = cell(p[i]); let far = -1;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) (grid.get((x + dx) + ':' + (y + dy)) || []).forEach((j) => {
        const along = (j - i) * S;
        if (j > far && along >= 160 && along <= max && dist(p[i], p[j]) < 22) far = j;
      });
      if (far > 0) { out.push({ from: i * S, to: far * S, type: 'loop' }); i = far; }
    }
    out.sort((a, b) => a.from - b.from);
    const merged = [];
    out.forEach((d) => { const l = merged[merged.length - 1]; if (l && d.from <= l.to + S) { l.to = Math.max(l.to, d.to); } else merged.push(Object.assign({}, d)); });
    return merged;
  }
  // Welche Zwischenpunkte verursachen einen Umweg?
  function culprits(shape, vias) {
    const list = detours(shape); if (!list.length) return [];
    const S = 20, p = sample(shape, S), out = [];
    list.forEach((d) => {
      vias.forEach((v, vi) => {
        if (out.some((o) => o.via === vi)) return;
        let near = 1e12;
        for (let i = Math.floor(d.from / S); i <= Math.min(p.length - 1, Math.ceil(d.to / S)); i++) near = Math.min(near, dist(v, p[i]));
        // neuer Punkt: kurz vor der Abzweigung auf der Hauptstrecke
        if (near < 300) out.push({ via: vi, len: d.to - d.from, to: p[Math.max(0, Math.floor((d.from - 80) / S))] });
      });
    });
    return out;
  }
  // Route durch die Punkte rechnen und Sackgassen/Schleifen herausnehmen: Punkt an die Abzweigung schieben, sonst weglassen
  async function cleanRoute(start, vias, fetchFn, co, o) {
    o = o || {};
    let cur = vias.slice(), best = null;
    const moved = new Set(), changed = new Set();
    for (let k = 0; k < 4; k++) {
      let rt;
      try { rt = await Nav.through([start].concat(cur, [start]), fetchFn, co); } catch (e) { if (best) break; throw e; }
      if (o.keep) return { rt, vias: cur, bad: 0, changed: 0 };
      const bad = culprits(rt.shape, cur), m = bad.reduce((n, x) => n + x.len, 0);
      if (!best || m < best.bad) best = { rt, vias: cur.slice(), bad: m, changed: changed.size };
      if (!bad.length) break;
      const drop = new Set();
      bad.forEach((x) => {
        const v = cur[x.via], orig = v.orig || v; changed.add(orig);
        if (moved.has(orig) && o.drop && cur.length - drop.size > 1) drop.add(x.via);
        else { moved.add(orig); cur[x.via] = { lat: x.to.lat, lon: x.to.lon, name: v.name, kind: v.kind, orig }; }
      });
      cur = cur.filter((_, i) => !drop.has(i));
    }
    return best;
  }
  // Fahreinstellungen für den Routenrechner
  function routeOpt(costing, c) {
    if (costing === 'pedestrian') return undefined;
    const opt = { use_highways: c.hw === 'mit' ? 1 : 0, use_ferry: c.ferry === 'mit' ? 0.5 : 0, use_tracks: c.tracks === 'mit' ? 0.5 : 0, use_living_streets: 0 };
    if (costing === 'motorcycle') opt.use_trails = c.tracks === 'mit' ? 0.5 : 0;
    return opt;
  }

  // o: {by:'km'|'zeit', km, min, area:'land'|'stadt'|'mix', heading, ccw, costing, want:[…], hw, ferry, tracks}
  async function loop(start, o, fetchFn, progress) {
    const A = AREA[o.area] || AREA.land, walk = o.costing === 'pedestrian';
    const target = o.by === 'zeit' ? o.min * 60 : o.km * 1000;
    if (!(target > 0)) throw new Error('Bitte Länge oder Dauer angeben');
    const meters = o.by === 'zeit' ? target * (walk ? 4.8 : A.kmh) / 3.6 : target;
    const want = (o.want || []).filter((k) => KINDS[k]), places = want.filter((k) => KINDS[k].q.length), curvy = want.includes('kurven');
    let head = o.heading == null ? (places.length ? null : Math.random() * 360) : o.heading;
    const ccw = o.ccw == null ? Math.random() < 0.5 : o.ccw;
    let r = Math.max(200, Math.min(A.max, meters / (2 * Math.PI * A.f)));
    let found = { pois: [], towns: [] }, offline = false;
    if (progress) progress('Suche interessante Ziele …');
    try {
      const reach = o.area === 'stadt' ? 9000 : 50000;
      found = head == null ? await findPois(start, Math.min(reach, r * 2.4), o.area, places, fetchFn)
        : await findPois(move(start, head, r), Math.min(reach, r * 1.5), o.area, places, fetchFn);
    } catch (_) { offline = true; }
    if (head == null) head = bestHeading(start, r, found.pois, places);
    const co = { costing: o.costing || 'auto', opt: routeOpt(o.costing || 'auto', o) };
    let best = null, err = null;
    const tries = curvy ? 6 : 5;
    for (let k = 0; k < tries; k++) {
      if (progress) progress('Rundkurs rechnen … Versuch ' + (k + 1));
      // nach zwei Fehlversuchen ohne gefundene Ziele, falls diese den Kurs verzerren
      const dir = k >= 3 && o.heading == null ? head + (k - 2) * 40 : head;
      const via = snap(ring(start, r, dir, A.n, ccw), r, k < 3 || places.length ? found.pois : [], found.towns, o.area, places);
      let res = null;
      try { res = await cleanRoute(start, via, fetchFn, co, { drop: true }); } catch (e) { err = e; r *= 0.9; continue; }
      const rt = res.rt, got = o.by === 'zeit' ? rt.dur : rt.len, ratio = target / Math.max(1, got), off = Math.abs(1 - got / target);
      const seen = places.filter((w) => res.vias.some((v) => v.kind === w)).length;
      const score = off + 3 * res.bad / Math.max(1, rt.len) + (res.bad ? 0.15 : 0) + (places.length ? 0.25 * (1 - seen / places.length) : 0)
        + (curvy ? Math.max(0, 0.3 - Nav.curviness(rt).degPerKm / 500) : 0) + (o.hw !== 'mit' && rt.flags && rt.flags.highway ? 0.2 : 0);
      if (!best || score < best.score) {
        best = { rt, off, score, bad: res.bad, names: res.vias.filter((v) => v.name).map((v) => (v.kind ? KINDS[v.kind].icon + ' ' : '') + v.name), heading: head };
      }
      if (off < 0.12 && !res.bad && (!curvy || k >= 2)) break;
      r = Math.max(150, Math.min(A.max, r * Math.max(0.6, Math.min(1.6, ratio))));
    }
    if (!best) throw err || new Error('Kein Rundkurs gefunden');
    const notes = offline ? (places.length ? ['Die Suche nach Zielen war nicht erreichbar. Bitte gleich nochmal versuchen.'] : [])
      : places.filter((w) => !found.pois.some((q) => q.kind === w)).map((w) => 'Keine ' + KINDS[w].none + ' in der Nähe gefunden.');
    if (best.bad) notes.push('Eine Stelle mit Hin und Zurück ließ sich nicht vermeiden. „Andere Variante“ probieren.');
    if (o.hw !== 'mit' && best.rt.flags && best.rt.flags.highway) notes.push('Ein Stück Autobahn ließ sich nicht vermeiden.');
    best.notes = notes;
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

  const pure = { order, ring, snap, detours, culprits, cleanRoute, routeOpt, bestHeading, loop, parsePlan, aiPrompt, resolve, move };
  if (typeof window === 'undefined') { if (typeof module !== 'undefined') module.exports = pure; return; }

  // ================= Oberfläche =================
  let H = null;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const km = (m) => (m / 1000).toFixed(m >= 10000 ? 0 : 1).replace('.', ',') + ' km';
  const dur = (s) => { const m = Math.round(s / 60); return m >= 60 ? Math.floor(m / 60) + ' h ' + (m % 60) + ' min' : m + ' min'; };
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (_) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (_) { return false; } };
  const cfg = () => Object.assign({ by: 'km', km: 40, h: 1, m: 0, area: 'land', dir: 'x', wish: '', back: true, want: [], hw: 'ohne', ferry: 'ohne', tracks: 'ohne', toPoint: false }, load('tachoPlan', {}));
  const DIRS = [['x', 'Zufall', null], ['n', 'Norden', 0], ['o', 'Osten', 90], ['s', 'Süden', 180], ['w', 'Westen', 270]];
  let tab = 'rund', result = null, busy = false, wpts = [];

  function veh() { const v = window.NavUI && NavUI.veh ? NavUI.veh() : 'auto'; return v; }
  const costing = () => (veh() === 'motorrad' ? 'motorcycle' : veh() === 'fuss' ? 'pedestrian' : 'auto');
  function status(t, bad) { const el = $('#tpMsg'); if (el) { el.textContent = t || ''; el.className = bad ? 'bad' : ''; } }
  const close = () => { const s = $('#tpSheet'); if (s) s.hidden = true; };

  const chips = (k, list, cur) => `<div class="tpC">${list.map(([v, t]) => `<button class="tpChip${String(cur) === String(v) ? ' on' : ''}" data-set="${k}" data-v="${v}">${t}</button>`).join('')}</div>`;
  function wishHTML(c) {
    return `<div class="tpL">Unterwegs sehen (mehrere möglich)</div><div class="tpC">${Object.entries(KINDS).map(([k, v]) => `<button class="tpChip${c.want.includes(k) ? ' on' : ''}" data-want="${k}">${v.icon} ${v.label}</button>`).join('')}</div>`;
  }
  const roadHTML = (c) => `<div class="tpL">Autobahn</div>${chips('hw', [['ohne', 'Ohne Autobahn'], ['mit', 'Mit Autobahn']], c.hw)}`
    + `<div class="tpL">Feldwege</div>${chips('tracks', [['ohne', 'Meiden'], ['mit', 'Erlaubt']], c.tracks)}<div class="tpL">Fähren</div>${chips('ferry', [['ohne', 'Meiden'], ['mit', 'Erlaubt']], c.ferry)}`;
  function body() {
    const c = cfg();
    const size = `<div class="tpL">Festlegen nach</div>${chips('by', [['km', 'Kilometern'], ['zeit', 'Zeit']], c.by)}`
      + (c.by === 'km' ? `${chips('km', [15, 30, 50, 80, 120, 200].map((v) => [v, v + ' km']), c.km)}<label class="tpIn">oder genau <input type="number" inputmode="numeric" min="2" max="600" data-in="km" value="${c.km}"> km</label>`
        : `${chips('dauer', [[30, '30 min'], [45, '45 min'], [60, '1 h'], [90, '1½ h'], [120, '2 h'], [180, '3 h']], c.h * 60 + c.m)}<label class="tpIn">oder genau <input type="number" inputmode="numeric" min="0" max="12" data-in="h" value="${c.h}"> Std <input type="number" inputmode="numeric" min="0" max="59" data-in="m" value="${c.m}"> Min</label>`);
    const area = `<div class="tpL">Wo</div>${chips('area', [['land', 'Außerhalb der Stadt'], ['stadt', 'Nur Stadt, interessante Straßen'], ['mix', 'Gemischt']], c.area)}`;
    if (tab === 'rund') {
      return `<button class="act" data-do="pick">📍 Selbst Punkte auf der Karte antippen</button>` + size + area + `<div class="tpL">Richtung</div>${chips('dir', DIRS.map((d) => [d[0], d[1]]), c.dir)}${wishHTML(c)}${roadHTML(c)}<button class="act pri" data-do="loop">🔄 Rundkurs planen</button>` + resultHTML();
    }
    if (tab === 'ki') {
      return size + area + roadHTML(c) + `<label class="tpIn col">Besondere Wünsche<input type="text" data-in="wish" value="${esc(c.wish)}" placeholder="z. B. Seen, Burgen, kein Kopfsteinpflaster"></label>`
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
      + (result.notes || []).map((n) => `<small class="bad">${esc(n)}</small>`).join('')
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
    if (d.want) { const c = cfg(); c.want = c.want.includes(d.want) ? c.want.filter((k) => k !== d.want) : c.want.concat(d.want); store('tachoPlan', c); result = null; return render(); }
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
      const res = await loop(H.here(), { by: c.by, km: c.km, min: c.h * 60 + c.m, area: c.area, heading: DIRS.find((x) => x[0] === c.dir)[2], costing: costing(), want: c.want, hw: c.hw, ferry: c.ferry, tracks: c.tracks }, H.fetch, status);
      result = { rt: res.rt, names: res.names, notes: res.notes, name: 'Rundkurs', loop: true };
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
      const c = cfg(), co = { costing: costing(), opt: routeOpt(costing(), c) };
      const rt = c.back ? (await cleanRoute(here, res.points, H.fetch, co)).rt : await Nav.through([here].concat(res.points), H.fetch, co);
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
    // ohne Filter: Android graut .gpx-Dateien sonst oft aus
    const f = await window.Creator.pickFile(''); if (!f) return;
    try { const text = await f.text(); if (!/<gpx[\s>]/i.test(text)) throw new Error('„' + f.name + '“ ist keine GPX-Datei'); await useGpx(text, f.name.replace(/\.xml$/i, '')); } catch (e) { const m = 'GPX: ' + ((e && e.message) || e); status(m, true); H.toast(m, 6000); }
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
        options: () => { const c = cfg(); return [['hw', 'Autobahn erlaubt', c.hw === 'mit'], ['toPoint', 'Auch in Sackgassen bis zum Punkt', c.toPoint]]; },
        onOption: (k, on) => { const c = cfg(); c[k] = k === 'hw' ? (on ? 'mit' : 'ohne') : on; store('tachoPlan', c); },
        onBuild: async (start, via) => {
          const c = cfg(), co = { costing: costing(), opt: routeOpt(costing(), c) };
          let res;
          try { res = await cleanRoute(start, via, H.fetch, co, { keep: c.toPoint }); }
          catch (_) { throw new Error('Keine Route gefunden. Liegt ein Punkt abseits von Straßen? Bitte verschieben.'); }
          const r = { rt: res.rt, names: [], name: 'Eigener Rundkurs', pick: true, notes: res.changed ? [res.changed + (res.changed === 1 ? ' Punkt lag' : ' Punkte lagen') + ' ungünstig: Die Route führt dort vorbei, ohne zu wenden.'] : [] };
          result = r; tab = 'rund'; render();
          return viewOf(r);
        }
      }
    });
    return 'Tippe die Punkte auf der Karte an.';
  }
  function viewOf(r) {
    return {
      rt: r.rt, name: r.name, note: (r.notes || []).join(' '), fetch: H.fetch, onGo: () => go(r), onEdit: r.pick ? showPicker : null,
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
