'use strict';
// Echte Kartenkacheln (OpenStreetMap) unter die gezeichnete Route legen.
(function (root) {
  const URL_ = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
  const cache = new Map(), MAX = 220;
  const listeners = [];
  let queued = 0;
  const loaded = () => { if (!queued) queued = setTimeout(() => { queued = 0; listeners.forEach((fn) => fn()); }, 60); };
  function tile(z, x, y) {
    const k = z + '/' + x + '/' + y; let t = cache.get(k);
    if (t && t.bad && Date.now() - t.bad > 30000) { cache.delete(k); t = null; }
    if (t) { cache.delete(k); cache.set(k, t); return t; }
    t = { img: new Image(), ok: false, bad: 0 };
    t.img.onload = () => { t.ok = true; loaded(); };
    t.img.onerror = () => { t.bad = Date.now(); };
    t.img.src = URL_(z, x, y); cache.set(k, t);
    if (cache.size > MAX) cache.delete(cache.keys().next().value);
    return t;
  }
  const tx = (lon, z) => (lon + 180) / 360 * 2 ** z;
  const ty = (lat, z) => { const r = Math.max(-85, Math.min(85, lat)) * Math.PI / 180; return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z; };
  const lonOf = (x, z) => x / 2 ** z * 360 - 180;
  const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;
  // box = {s, n, w, e}, mpp = Meter je Bildpunkt, P2(lat, lon) -> [x, y]
  function draw(g, P2, box, mpp, dim) {
    const lat = (box.s + box.n) / 2;
    let z = Math.round(Math.log2(156543 * Math.cos(lat * Math.PI / 180) / Math.max(0.05, mpp)));
    z = Math.max(3, Math.min(18, z));
    let x0, x1, y0, y1;
    for (;;) { x0 = Math.floor(tx(box.w, z)); x1 = Math.floor(tx(box.e, z)); y0 = Math.floor(ty(box.n, z)); y1 = Math.floor(ty(box.s, z)); if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 64 || z <= 3) break; z--; }
    let shown = 0; const max = 2 ** z;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      if (y < 0 || y >= max) continue;
      const t = tile(z, ((x % max) + max) % max, y); if (!t.ok) continue;
      const a = P2(latOf(y, z), lonOf(x, z)), b = P2(latOf(y, z), lonOf(x + 1, z)), c = P2(latOf(y + 1, z), lonOf(x, z));
      g.save(); g.transform((b[0] - a[0]) / 256, (b[1] - a[1]) / 256, (c[0] - a[0]) / 256, (c[1] - a[1]) / 256, a[0], a[1]); g.drawImage(t.img, 0, 0, 256.7, 256.7); g.restore();
      shown++;
    }
    if (shown && dim) { g.save(); g.fillStyle = dim; g.fillRect(-4000, -4000, 8000, 8000); g.restore(); }
    return shown;
  }
  function credit(g, W, H) {
    const t = '© OpenStreetMap'; g.save(); g.font = '10px sans-serif'; const w = g.measureText(t).width + 8;
    g.fillStyle = '#ffffffcc'; g.fillRect(W - w, H - 14, w, 14); g.fillStyle = '#222'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(t, W - w + 4, H - 7); g.restore();
  }
  root.MapTiles = { draw, credit, onLoad: (fn) => { listeners.push(fn); } };
})(window);
