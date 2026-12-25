// The field at the top of the page: one plot per day, and the corn on it grows with the ETH players
// spent on seed packs that day. Drawn as small pixel art on a canvas and scaled up by whole pixels.
(function () {
  const TW = 20, TH = 22;   // one plot, in art pixels; plots move apart a little to fill the width
  const SLOTS = 42;         // six weeks
  const LIMITS = [100, 250, 400, 550];  // ETH on seed packs that day; one growth stage per step
  const STAGE_LABELS = ['under 100 ETH', '100 to 250', '250 to 400', '400 to 550', 'over 550 ETH'];

  // corn at five growth stages, 16 art pixels wide, listed top to bottom
  const CORN = [
    `...kk......kk...
     ..klgk....kggk..
     ..kllgk..kgggk..
     ...klgk..kgdk...
     ....kggkkggk....
     .....kkggkk.....
     ......kgdk......`,
    `.......kk.......
     ......klgk......
     ......klgk......
     ..kk..klgk..kk..
     .klgk.klgk.kggk.
     .kllgkklgkkggdk.
     ..kllgklgkggdk..
     ...kkggggggkk...
     .....kkggkk.....
     ..kkk.kggk.kkk..
     .klllkkggkkgggk.
     ..kkggggggggkk..
     ....kkkggkkk....
     ......kgdk......`,
    `.......kk.......
     ......klgk......
     ......klgk......
     ..kk..klgk..kk..
     .klgk.klgk.kggk.
     .kllgkklgkkggdk.
     ..kllgklgkggdk..
     ...kkggggggkk...
     .....kkggkk.....
     .kk...kggk...kk.
     klgk..kggk..kggk
     kllgk.kggk.kggdk
     .kllgkkggkkggdk.
     ..kkggkggkggkk..
     ....kggggggk....
     .....kkggkk.....
     ......kgdk......
     ......kgdk......`,
    `.....y.yy.y.....
     ......yyoy......
     .......kk.......
     ..kk..klgk..kk..
     .klgk.klgk.kggk.
     .kllgkklgkkggdk.
     ..kllgklgkggdk..
     ...kkggggggkk...
     ....kkkggkkkk...
     .kk...kggkyyok..
     klgk..kggkyyokk.
     kllgk.kggkyyogk.
     .kllgkkggkgggdk.
     ..kkggkggkkgkk..
     ....kggggggkk...
     .....kkggkk.....
     ......kgdk......
     ......kgdk......`,
    `....y..yy..y....
     .....y.yy.y.....
     ......yyoy......
     .......kk.......
     ..kk..klgk..kk..
     .klgk.klgk.kggk.
     .kllgkklgkkkkkk.
     ..kllgklgkkyyyok
     ...kkkggkkyYyyok
     .kkkkkkggkyYyyok
     kyyyokkggkyYyyok
     kyYyyokggkyYyyok
     kyYyyokggkgyyogk
     kyYyyokggklgyggk
     kyYyyokggklgggk.
     kgyyogkggkkggk..
     klgyggkggkgkk...
     .klggggggggk....
     ..kkkkkggkk.....
     ......kgdk......
     ......kgdk......`
  ].map((s) => s.split('\n').map((r) => r.trim()));

  const DAY = {
    k: '#1f4a1c', d: '#3b7a24', g: '#5aa52c', l: '#97d13f', y: '#ffcf33', Y: '#fff0a0', o: '#ef9526',
    soil: '#e3984c', speck: '#d5873d', lit: '#eeab62', moundTop: '#cf8048', mound: '#b8683f', moundLow: '#96502f',
    rim: '#3f6d1d', blade: '#a6d653', rail: '#a8483c', railTop: '#cd6f57', wood: '#5a2138'
  };
  const NIGHT = {
    k: '#12281a', d: '#2b5a2a', g: '#437f33', l: '#74a845', y: '#e0b140', Y: '#f3dc92', o: '#c67a2b',
    soil: '#7f4f3a', speck: '#744633', lit: '#8c5a42', moundTop: '#6d4234', mound: '#5b352d', moundLow: '#452724',
    rim: '#1d3320', blade: '#5b8a46', rail: '#7a3a3a', railTop: '#985050', wood: '#2b1226'
  };
  const palette = () => (window.matchMedia('(prefers-color-scheme: dark)').matches ? NIGHT : DAY);
  const stageOf = (eth) => LIMITS.reduce((s, l) => s + (eth >= l ? 1 : 0), 0);
  // fixed scatter, so the soil looks the same on every visit
  const grain = (x, y) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };

  function pen(canvas, w, h, scale) {
    canvas.width = w; canvas.height = h;
    canvas.style.width = w * scale + 'px'; canvas.style.height = h * scale + 'px';
    const g = canvas.getContext('2d');
    return (color, x, y, ww, hh) => { g.fillStyle = color; g.fillRect(x, y, ww || 1, hh || 1); };
  }
  function plot(px, c, x, y) {  // tilled soil; x, y is the top left corner of the tile
    px(c.moundTop, x + 3, y + 16, 14); px(c.mound, x + 2, y + 17, 16, 3); px(c.moundLow, x + 3, y + 20, 14);
  }
  function corn(px, c, x, y, stage) {
    const art = CORN[stage], top = y + 19 - art.length;
    art.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] !== '.') px(c[row[i]], x + 2 + i, top + j); });
  }
  // light soil with a ragged grass edge
  function soil(px, c, x, y, w, h) {
    px(c.soil, x, y, w, h);
    for (let j = 1; j < h - 1; j++) for (let i = 1; i < w - 1; i++) { const v = grain(i, j); if (v > 0.993) px(c.speck, x + i, y + j, 2); else if (v < 0.005) px(c.lit, x + i, y + j); }
    const wave = [0, 0, 1, 1, 2, 1, 0, 1, 1, 0, 0, 1, 2, 2, 1, 0];
    for (let i = -1; i <= w; i++) {
      const a = wave[(i + 16) % 16], b = wave[(i + 21) % 16];
      px(c.rim, x + i, y - 1, 1, a + 1); px(c.rim, x + i, y + h - b, 1, b + 1);
      if (a === 2) px(c.blade, x + i, y - 2, 1, 2);
      if (b === 2) px(c.blade, x + i, y + h - 1, 1, 2);
    }
    for (let j = -1; j <= h; j++) {
      const a = wave[(j + 19) % 16], b = wave[(j + 24) % 16];
      px(c.rim, x - 1, y + j, a + 1); px(c.rim, x + w - b, y + j, b + 1);
    }
  }
  function fence(px, c, w, h) {
    const rail = (y) => { px(c.wood, 2, y, w - 4, 4); px(c.railTop, 2, y + 1, w - 4); px(c.rail, 2, y + 2, w - 4); };
    const post = (x, y) => { px(c.wood, x, y, 5, 10); px(c.rail, x + 1, y + 1, 3, 8); px(c.railTop, x + 1, y + 1, 1, 7); };
    for (const x of [2, w - 5]) { px(c.wood, x - 1, 6, 5, h - 12); px(c.rail, x, 6, 3, h - 12); px(c.railTop, x, 6, 1, h - 12); }
    rail(3); rail(h - 8);
    const n = Math.max(2, Math.round((w - 5) / 26));
    for (let i = 0; i <= n; i++) { const x = Math.round(i * (w - 5) / n); post(x, 0); post(x, h - 11); }
  }

  // el: the box to fill; days: [{date, eth, title, rows}] oldest first, title and rows are for the tooltip
  function draw(el, days) {
    const avail = el.clientWidth, dpr = window.devicePixelRatio || 1;
    if (!avail) return;
    const c = palette();
    const fit = (cols) => Math.min(3, Math.floor(avail * dpr / (cols * TW + 46)) / dpr);  // whole device pixels only
    const cols = fit(14) >= 2 ? 14 : 7, scale = Math.max(1 / dpr, fit(cols));
    const shown = days.slice(-SLOTS), rowsN = SLOTS / cols;
    const w = Math.floor(avail / scale), top = 14, h = rowsN * TH + top + 17;
    const dates = Math.ceil(46 / scale) + 14;            // room for the date in front of every row
    const step = Math.min(TW + 5, Math.floor((w - dates - 16) / cols));
    const left = dates + Math.max(0, Math.floor((w - dates - 16 - cols * step) / 2));

    const old = el.querySelector(':scope > canvas');
    const canvas = old || document.createElement('canvas');
    const px = pen(canvas, w, h, scale);
    soil(px, c, 9, 9, w - 18, h - 20);
    fence(px, c, w, h);
    const spots = [];
    for (let i = 0; i < SLOTS; i++) {
      const x = left + (i % cols) * step + Math.floor((step - TW) / 2), y = top + Math.floor(i / cols) * TH;
      plot(px, c, x, y); spots.push([x, y]);
    }
    shown.forEach((d, i) => { if (d.eth > 0) corn(px, c, spots[i][0], spots[i][1], stageOf(d.eth)); });

    el.replaceChildren(canvas);
    canvas.setAttribute('aria-hidden', 'true');
    for (let r = 0; r < rowsN; r++) {
      const d = shown[r * cols]; if (!d) continue;
      const lab = document.createElement('span'); lab.className = 'field-date'; lab.textContent = H.day(d.date);
      lab.style.top = (spots[r * cols][1] + 11) * scale + 'px'; lab.style.right = `calc(100% - ${(spots[r * cols][0] - 2) * scale}px)`;
      lab.setAttribute('aria-hidden', 'true'); el.appendChild(lab);
    }
    const tip = H.tip(el), marks = [];
    const list = document.createElement('div'); list.setAttribute('role', 'list'); list.setAttribute('aria-label', 'ETH spent on seed packs, one plot per day');
    shown.forEach((d, i) => {
      const m = document.createElement('div'); m.className = 'field-plot'; m.setAttribute('role', 'listitem');
      m.setAttribute('aria-label', d.title + ': ' + d.rows.map((r) => r[1] + ' ' + r[2]).join(', '));
      const [x, y] = spots[i];
      Object.assign(m.style, { left: x * scale + 'px', top: y * scale + 'px', width: TW * scale + 'px', height: TH * scale + 'px' });
      const show = () => tip.show((x + TW / 2) * scale, (y + TH / 2) * scale, d.title, d.rows);
      m.addEventListener('pointerenter', show); m.addEventListener('focus', show);
      m.addEventListener('pointerleave', () => tip.hide()); m.addEventListener('blur', () => tip.hide());
      list.appendChild(m); marks.push(m);
    });
    el.insertBefore(list, el.querySelector(':scope > .yf-tip'));
    H.rove(marks);
  }

  // one small plot per growth stage, with what it stands for
  function legend(el) {
    const c = palette();
    el.replaceChildren(...STAGE_LABELS.map((label, s) => {
      const li = document.createElement('li'), cv = document.createElement('canvas');
      cv.setAttribute('aria-hidden', 'true');
      const px = pen(cv, TW, TH, 2);
      plot(px, c, 0, 0); corn(px, c, 0, 0, s);
      li.append(cv, document.createTextNode(label));
      return li;
    }));
  }
  window.YFField = { draw, legend, SLOTS };
})();
