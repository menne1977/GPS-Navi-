/* HUD: Anzeige zum Spiegeln in der Windschutzscheibe, mit Korrektur für die schräge Scheibe. */
(function () {
  'use strict';
  const DEF = { mirror: 'v', tiltX: 0, tiltY: 0, rot: 0, stretch: 100, size: 100, x: 0, y: 0, color: '#4dff88', limit: true, navi: true, street: true, clock: false, grid: false };
  const COLORS = [['#4dff88', 'Grün'], ['#ffffff', 'Weiß'], ['#ffd23f', 'Gelb'], ['#38e8ff', 'Cyan'], ['#ff9f43', 'Orange']];
  const SLIDERS = [['tiltX', 'Neigung oben/unten (schräge Scheibe)', -60, 60, '°'], ['tiltY', 'Neigung links/rechts', -45, 45, '°'], ['rot', 'Drehen', -20, 20, '°'],
    ['stretch', 'Höhe strecken', 60, 220, ' %'], ['size', 'Größe', 50, 150, ' %'], ['x', 'Nach links / rechts', -40, 40, ' %'], ['y', 'Nach oben / unten', -40, 40, ' %']];
  let api = null, el = null, timer = 0, lock = null, lastIcon = '';
  const $ = (s) => el.querySelector(s);
  const read = () => { try { return Object.assign({}, DEF, JSON.parse(localStorage.getItem('tachoHud')) || {}); } catch (_) { return Object.assign({}, DEF); } };
  let c = read();
  const write = () => { try { localStorage.setItem('tachoHud', JSON.stringify(c)); } catch (_) { /* egal */ } };

  function transform(o) {
    const sx = (o.mirror === 'h' ? -1 : 1) * o.size / 100, sy = (o.mirror === 'v' ? -1 : 1) * o.size / 100 * o.stretch / 100;
    return `translate(${o.x}vw,${o.y}vh) perspective(900px) rotateX(${o.tiltX}deg) rotateY(${o.tiltY}deg) rotate(${o.rot}deg) scale(${sx},${sy})`;
  }
  function apply() {
    $('.hudView').style.transform = transform(c);
    el.style.setProperty('--hc', c.color);
    $('.hudGrid').hidden = !c.grid; $('.hudLim').hidden = !c.limit; $('.hudNav').dataset.off = c.navi ? '' : '1'; $('.hudStreet').hidden = !c.street; $('.hudClock').hidden = !c.clock;
  }
  function panel() {
    const chip = (k, v, t) => `<button class="hudChip${c[k] === v ? ' on' : ''}" data-k="${k}" data-v="${v}">${t}</button>`;
    const box = $('.hudSet');
    box.innerHTML = `<div class="hudHead"><b>HUD einstellen</b><button data-hud="hide">Fertig</button></div>
      <div class="hudL">Spiegeln</div><div class="hudC">${chip('mirror', 'v', 'Oben/unten (Handy liegt auf dem Armaturenbrett)')}${chip('mirror', 'h', 'Links/rechts')}${chip('mirror', 'n', 'Aus')}</div>
      ${SLIDERS.map(([k, t, a, b, u]) => `<label class="hudSl">${t} <output>${c[k]}${u}</output><input type="range" min="${a}" max="${b}" value="${c[k]}" data-k="${k}" data-u="${u}"></label>`).join('')}
      <div class="hudL">Farbe</div><div class="hudC">${COLORS.map(([v, t]) => `<button class="hudChip${c.color === v ? ' on' : ''}" data-k="color" data-v="${v}" style="color:${v}">${t}</button>`).join('')}</div>
      <div class="hudL">Anzeigen</div>${[['limit', 'Tempolimit'], ['navi', 'Navi-Pfeil und Entfernung'], ['street', 'Straßenname'], ['clock', 'Uhrzeit'], ['grid', 'Gitter zum Einstellen der Scheibe']].map(([k, t]) => `<label class="hudCk"><input type="checkbox" data-k="${k}" ${c[k] ? 'checked' : ''}> ${t}</label>`).join('')}
      <button class="hudChip" data-hud="reset">Alles zurücksetzen</button>`;
  }
  function tick() {
    const a = api(); if (!a) return;
    const num = (k) => { const v = a.get(k); return v && v.n != null ? v.n : null; };
    const txt = (k) => { const v = a.get(k); return v && v.t != null ? v.t : ''; };
    const sp = num('speed'), kmh = num('kmh'), lim = a.limitKmh, shown = num('limit');
    $('.hudSpeed b').textContent = sp == null ? '0' : Math.round(sp);
    $('.hudSpeed small').textContent = a.fu && Math.abs(a.fu - 1) > 0.01 ? 'mph' : 'km/h';
    const over = lim && kmh != null ? kmh - lim : 0;
    $('.hudSpeed').dataset.warn = over >= 10 ? 'r' : over >= 1 ? 'o' : '';
    $('.hudLim').textContent = shown == null ? '–' : Math.round(shown);
    $('.hudStreet').textContent = txt('roadname').replace('–', '');
    $('.hudClock').textContent = txt('clock');
    const n = a.nav, box = $('.hudNav');
    box.hidden = !c.navi || !n;
    if (n) {
      const ic = a.navIcon(n, { style: 'klassisch', col: c.color }); if (ic !== lastIcon) { lastIcon = ic; $('.hudNav i').innerHTML = ic; }
      $('.hudNav b').textContent = window.Nav.fmtDist(n.dNext);
      $('.hudNav small').textContent = n.street || '';
      $('.hudNav em').textContent = n.then ? 'danach in ' + window.Nav.fmtDist(n.then.d) : '';
    }
  }
  async function keepAwake() { try { if (navigator.wakeLock && !lock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } } catch (_) { /* egal */ } }
  function build() {
    el = document.createElement('div'); el.id = 'hud'; el.hidden = true;
    el.innerHTML = `<div class="hudView"><div class="hudGrid"></div>
        <div class="hudMain"><div class="hudSpeed"><b>0</b><small>km/h</small></div><div class="hudLim">–</div></div>
        <div class="hudNav"><i></i><span><b></b><small></small><em></em></span></div>
        <div class="hudFoot"><span class="hudStreet"></span><span class="hudClock"></span></div></div>
      <div class="hudBtns"><button data-hud="set" aria-label="Einstellungen">⚙</button><button data-hud="x" aria-label="HUD schließen">✕</button></div>
      <div class="hudSet" hidden></div>`;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => {
      const t = e.target.closest('button'); if (!t) return; const d = t.dataset;
      if (d.hud === 'x') return close();
      if (d.hud === 'set') { panel(); $('.hudSet').hidden = !$('.hudSet').hidden; return; }
      if (d.hud === 'hide') { $('.hudSet').hidden = true; return; }
      if (d.hud === 'reset') { c = Object.assign({}, DEF); } else if (d.k) c[d.k] = d.v; else return;
      write(); apply(); panel();
    });
    el.addEventListener('input', (e) => {
      const k = e.target.dataset.k; if (!k) return;
      c[k] = e.target.type === 'checkbox' ? e.target.checked : +e.target.value;
      if (e.target.type === 'range') e.target.parentNode.querySelector('output').textContent = c[k] + e.target.dataset.u;
      write(); apply(); tick();
    });
    document.addEventListener('visibilitychange', () => { if (!el.hidden && document.visibilityState === 'visible') keepAwake(); });
  }
  function open() { if (!api) return; if (!el) build(); c = read(); el.hidden = false; $('.hudSet').hidden = true; lastIcon = ''; apply(); tick(); clearInterval(timer); timer = setInterval(tick, 200); keepAwake(); }
  function close() { if (!el) return; el.hidden = true; clearInterval(timer); if (lock) { lock.release().catch(() => {}); lock = null; } }
  window.Hud = { init: (getApi) => { api = getApi; }, open, close, transform, isOpen: () => !!el && !el.hidden };
})();
