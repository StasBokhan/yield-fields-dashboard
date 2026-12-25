// Formatting and chart helpers (d3 v7). Charts follow one set of specs: bars at most 24px wide with a
// 4px rounded data end and square at the baseline, a 2px surface gap between stacked segments,
// 2px lines with a ringed end dot, solid hairline grid, a tooltip on every mark (mouse, touch or keyboard:
// one tab stop per chart, then the arrow keys) and a "Show the numbers" table under each chart, so no value
// depends on hovering. Nothing moves by itself.
(function () {
  const MS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const P = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00Z');
  const ok = (v) => v != null && isFinite(v);
  const num = (v) => (ok(v) ? +v : 0);
  const GAP = 2, RADIUS = 4, MAXBAR = 24;

  const H = {
    P, ok, num,
    day(s) { const d = P(s); return MS[d.getUTCMonth()] + ' ' + d.getUTCDate(); },
    dayY(s) { const d = P(s); return MS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear(); },
    shift(s, n) { const d = P(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); },
    eth(v, unit) {
      if (!ok(v)) return '—';
      const a = Math.abs(v), s = v < 0 ? '−' : '';
      let t;
      if (a >= 10000) t = d3.format(',.0f')(a);
      else if (a >= 1000) t = d3.format(',.0f')(a);
      else if (a >= 100) t = a.toFixed(0);
      else if (a >= 10) t = a.toFixed(1);
      else if (a >= 1) t = a.toFixed(2);
      else if (a === 0) t = '0';
      else t = String(parseFloat(a.toPrecision(a >= 0.01 ? 3 : 2)));
      return s + t + (unit === false ? '' : ' ETH');
    },
    // fixed decimals for table columns so numbers line up
    ethCol(v) {
      if (!ok(v)) return '—';
      const a = Math.abs(v), sg = v < 0 ? '−' : '';
      if (a === 0) return '0';
      if (a >= 100) return sg + d3.format(',.0f')(a);
      if (a >= 10) return sg + a.toFixed(1);
      return sg + a.toFixed(2);
    },
    ethAxis(v) { const a = Math.abs(v); const s = v < 0 ? '−' : ''; return s + (a >= 1000 ? d3.format(',.0f')(a) : a >= 10 ? d3.format(',.0f')(a) : d3.format(',.2~f')(a)); },
    usd(v) {
      if (!ok(v)) return '—';
      const a = Math.abs(v), s = v < 0 ? '−' : '';
      if (a >= 1e9) return s + '$' + (a / 1e9).toFixed(2) + 'B';
      if (a >= 1e6) return s + '$' + (a / 1e6).toFixed(2) + 'M';
      if (a >= 1e4) return s + '$' + (a / 1e3).toFixed(0) + 'K';
      if (a >= 1e3) return s + '$' + (a / 1e3).toFixed(1) + 'K';
      return s + '$' + a.toFixed(0);
    },
    price(v) { return ok(v) ? '$' + (v >= 1 ? v.toFixed(2) : v.toPrecision(3)) : '—'; },
    tokens(v) {
      if (!ok(v)) return '—';
      const a = Math.abs(v), s = v < 0 ? '−' : '';
      if (a >= 1e6) return s + (a / 1e6).toFixed(a >= 1e8 ? 0 : 1) + 'M';
      if (a >= 1e3) return s + (a / 1e3).toFixed(a >= 1e5 ? 0 : 1) + 'K';
      return s + a.toFixed(0);
    },
    int(v) { return ok(v) ? d3.format(',.0f')(v) : '—'; },
    pct(v, d) { return ok(v) ? (v * 100).toFixed(d == null ? 0 : d) + '%' : '—'; },
    signedPct(v) { if (!ok(v)) return '—'; const r = Math.round(v * 100); return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r) + '%'; },
    text(el, s) { el.textContent = s; },
    // what a screen reader says for one mark: the tooltip as a sentence
    say(title, rows) { return title + ': ' + rows.map((r) => r[1] + ' ' + r[2]).join(', '); },
    // one tab stop per chart: the arrow keys, Home and End move between its marks
    rove(nodes) {
      const last = nodes.length - 1;
      nodes.forEach((node, i) => {
        node.setAttribute('tabindex', i === last ? 0 : -1);
        node.addEventListener('keydown', (ev) => {
          const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: last }[ev.key];
          if (to == null) return;
          ev.preventDefault();
          if (!nodes[to]) return;
          nodes.forEach((m, j) => m.setAttribute('tabindex', j === to ? 0 : -1));
          nodes[to].focus();
        });
      });
    },
    // dark or white text, whichever reads better on this fill
    inkOn(el) {
      const [r, g, b] = (getComputedStyle(el).fill.match(/[\d.]+/g) || [0, 0, 0]).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? 'dark' : 'light';
    },

    tip(el) {
      let t = el.querySelector(':scope > .yf-tip');
      if (!t) { t = document.createElement('div'); t.className = 'yf-tip'; t.hidden = true; el.appendChild(t); }
      return {
        // rows: [color or null, value, label]
        show(x, y, title, rows) {
          t.replaceChildren();
          const h = document.createElement('div'); h.className = 'yf-tip-h'; h.textContent = title; t.appendChild(h);
          for (const [color, value, name] of rows) {
            const r = document.createElement('div'); r.className = 'yf-tip-r';
            const k = document.createElement('span'); k.className = 'yf-tip-key'; if (color) k.style.background = color; else k.style.visibility = 'hidden';
            const b = document.createElement('b'); b.textContent = value;
            const n = document.createElement('span'); n.textContent = name;
            r.append(k, b, n); t.appendChild(r);
          }
          t.hidden = false;
          const w = el.clientWidth, tw = t.offsetWidth, th = t.offsetHeight;
          let left = x + 16; if (left + tw > w) left = Math.max(0, x - tw - 16);
          t.style.left = left + 'px'; t.style.top = Math.max(0, Math.min(y - th / 2, el.clientHeight - th)) + 'px';
        },
        hide() { t.hidden = true; }
      };
    },
    measure(svg, texts) {
      const probe = svg.append('text').attr('class', 'yf-axis-label').attr('x', -9999).attr('y', -9999);
      let m = 0;
      for (const s of texts) { probe.text(s); const w = probe.node().getComputedTextLength(); m = Math.max(m, w || String(s).length * 7); }
      probe.remove();
      return m;
    },
    // a rect with rounded corners only on its data end ('top' or 'bottom')
    barPath(x, y, w, h, end) {
      if (h <= 0 || w <= 0) return '';
      const r = Math.min(RADIUS, w / 2, h);
      if (end === 'top') return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
      if (end === 'bottom') return `M${x},${y}H${x + w}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x + r}Q${x},${y + h} ${x},${y + h - r}Z`;
      return `M${x},${y}H${x + w}V${y + h}H${x}Z`;
    },
    xLabels(rows, key, width, fmt, every) {
      const n = Math.max(1, every || Math.ceil(rows.length * 58 / Math.max(1, width)));
      return (d, i) => (i % n === 0 ? fmt(d) : '');
    },

    // stacked columns on a daily axis; series with neg:true are drawn below zero
    bars(el, o) {
      const rows = o.rows, W = Math.max(300, el.clientWidth || 640), Hh = o.height || 260;
      el.replaceChildren();
      if (!rows.length) { const p = document.createElement('p'); p.className = 'yf-note'; p.textContent = 'No data yet.'; el.appendChild(p); return; }
      const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${Hh}`).attr('height', Hh).attr('role', 'group').attr('aria-label', o.aria);
      const pos = o.series.filter((s) => !s.neg), neg = o.series.filter((s) => s.neg);
      const maxP = d3.max(rows, (r) => d3.sum(pos, (s) => num(r[s.key]))) || 0;
      const maxN = d3.max(rows, (r) => d3.sum(neg, (s) => num(r[s.key]))) || 0;
      const y = d3.scaleLinear().domain([-maxN, Math.max(maxP, maxN ? 0 : 1)]).nice(5).range([Hh - 24, 8]);
      const ticks = y.ticks(5);
      const ml = Math.ceil(H.measure(svg, ticks.map(o.yFmt))) + 12;
      const x = d3.scaleBand().domain(rows.map((r) => r[o.x])).range([ml, W - 4]).paddingInner(0.25).paddingOuter(0.1);
      const bw = Math.min(MAXBAR, x.bandwidth()), off = (x.bandwidth() - bw) / 2;
      svg.append('g').attr('class', 'yf-grid').attr('transform', `translate(${ml},0)`)
        .call(d3.axisLeft(y).tickValues(ticks).tickFormat(o.yFmt).tickSize(-(W - ml - 4)).tickPadding(8))
        .call((g) => g.select('.domain').remove());
      svg.append('g').attr('class', 'yf-xaxis').attr('transform', `translate(0,${Hh - 24})`)
        .call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickFormat(H.xLabels(rows, o.x, W - ml, o.xFmt)))
        .call((g) => g.select('.domain').remove());
      const hover = svg.append('rect').attr('class', 'yf-hover').attr('y', 4).attr('height', Hh - 28).attr('width', x.step()).attr('opacity', 0);
      const g = svg.append('g');
      for (const r of rows) {
        const x0 = x(r[o.x]) + off, faded = o.partial && o.partial(r);
        const drawStack = (list, dir) => {
          const vals = list.map((s) => Math.max(0, num(r[s.key])));
          const lastIdx = vals.reduce((li, v, i) => (v > 0 ? i : li), -1);
          let cum = 0;
          list.forEach((s, i) => {
            const v = vals[i]; if (v <= 0) return;
            const a = y(dir * cum), b = y(dir * (cum + v));
            cum += v;
            let top = Math.min(a, b), h = Math.abs(a - b);
            const isEnd = i === lastIdx;
            if (!isEnd) { if (dir > 0) { top += GAP; h -= GAP; } else { h -= GAP; } }
            if (h <= 0.4) return;
            g.append('path').attr('d', H.barPath(x0, top, bw, h, isEnd ? (dir > 0 ? 'top' : 'bottom') : null))
              .style('fill', s.color).attr('opacity', faded ? 0.45 : 1);
          });
        };
        drawStack(pos, 1);
        drawStack(neg, -1);
      }
      if (neg.length) svg.append('line').attr('class', 'yf-baseline').attr('x1', ml).attr('x2', W - 4).attr('y1', y(0)).attr('y2', y(0));
      else svg.append('line').attr('class', 'yf-baseline').attr('x1', ml).attr('x2', W - 4).attr('y1', Hh - 24).attr('y2', Hh - 24);
      const tip = H.tip(el);
      const marks = svg.append('g').selectAll(null).data(rows).join('rect').attr('class', 'yf-mark')
        .attr('x', (r) => x(r[o.x]) - x.step() * x.paddingInner() / 2).attr('width', x.step()).attr('y', 0).attr('height', Hh - 24)
        .attr('fill', 'transparent').attr('role', 'img').attr('aria-label', (r) => H.say(o.tipTitle(r), o.tipRows(r)))
        .on('pointermove focus', function (ev, r) {
          hover.attr('x', x(r[o.x]) - x.step() * x.paddingInner() / 2).attr('opacity', 1);
          const [px, py] = ev.type === 'focus' ? [x(r[o.x]), 40] : d3.pointer(ev, el);
          tip.show(px, py, o.tipTitle(r), o.tipRows(r));
        })
        .on('pointerleave blur', () => { hover.attr('opacity', 0); tip.hide(); });
      H.rove(marks.nodes());
    },

    // lines on a daily axis with a crosshair; null values break a line
    lines(el, o) {
      const rows = o.rows, W = Math.max(300, el.clientWidth || 640), Hh = o.height || 240;
      el.replaceChildren();
      if (!rows.length) { const p = document.createElement('p'); p.className = 'yf-note'; p.textContent = 'No data yet.'; el.appendChild(p); return; }
      const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${Hh}`).attr('height', Hh).attr('role', 'group').attr('aria-label', o.aria);
      const vals = rows.flatMap((r) => o.series.map((s) => r[s.key])).filter(ok);
      const y = d3.scaleLinear().domain([0, d3.max(vals) || 1]).nice(5).range([Hh - 24, 10]);
      const ticks = y.ticks(5);
      const ml = Math.ceil(H.measure(svg, ticks.map(o.yFmt))) + 12;
      const endPad = o.endLabel ? Math.ceil(H.measure(svg, o.series.map((s) => o.endLabel(s, rows)))) + 14 : 12;
      const x = d3.scalePoint().domain(rows.map((r) => r[o.x])).range([ml + 6, W - endPad]);
      svg.append('g').attr('class', 'yf-grid').attr('transform', `translate(${ml},0)`)
        .call(d3.axisLeft(y).tickValues(ticks).tickFormat(o.yFmt).tickSize(-(W - ml - 4)).tickPadding(8))
        .call((g) => g.select('.domain').remove());
      svg.append('g').attr('class', 'yf-xaxis').attr('transform', `translate(0,${Hh - 24})`)
        .call(d3.axisBottom(x).tickSize(0).tickPadding(8).tickFormat(H.xLabels(rows, o.x, W - ml - endPad, o.xFmt)))
        .call((g) => g.select('.domain').remove());
      svg.append('line').attr('class', 'yf-baseline').attr('x1', ml).attr('x2', W - 4).attr('y1', Hh - 24).attr('y2', Hh - 24);
      const cross = svg.append('line').attr('class', 'yf-cross').attr('y1', 8).attr('y2', Hh - 24).attr('opacity', 0);
      for (const s of o.series) {
        const line = d3.line().defined((r) => ok(r[s.key])).x((r) => x(r[o.x])).y((r) => y(r[s.key]));
        svg.append('path').datum(rows).attr('d', line).attr('fill', 'none').style('stroke', s.color).attr('stroke-width', 2)
          .attr('stroke-linejoin', 'round').attr('stroke-linecap', 'round');
        const last = [...rows].reverse().find((r) => ok(r[s.key]));
        if (last) {
          svg.append('circle').attr('class', 'yf-dot').attr('cx', x(last[o.x])).attr('cy', y(last[s.key])).attr('r', 4).style('fill', s.color);
          if (o.endLabel) svg.append('text').attr('class', 'yf-axis-label yf-end-label').attr('x', x(last[o.x]) + 9).attr('y', y(last[s.key]) + 4).text(o.endLabel(s, rows));
        }
      }
      const tip = H.tip(el);
      const step = rows.length > 1 ? x.step() : W;
      const marks = svg.append('g').selectAll(null).data(rows).join('rect').attr('class', 'yf-mark')
        .attr('x', (r) => x(r[o.x]) - step / 2).attr('width', step).attr('y', 0).attr('height', Hh - 24).attr('fill', 'transparent')
        .attr('role', 'img').attr('aria-label', (r) => H.say(o.tipTitle(r), o.tipRows(r)))
        .on('pointermove focus', function (ev, r) {
          cross.attr('x1', x(r[o.x])).attr('x2', x(r[o.x])).attr('opacity', 1);
          const [px, py] = ev.type === 'focus' ? [x(r[o.x]), 40] : d3.pointer(ev, el);
          tip.show(px, py, o.tipTitle(r), o.tipRows(r));
        })
        .on('pointerleave blur', () => { cross.attr('opacity', 0); tip.hide(); });
      H.rove(marks.nodes());
    },

    // one whole split into parts: a 28px bar, shares printed inside when they fit, names in the legend
    segbar(el, o) {
      el.replaceChildren();
      const total = d3.sum(o.parts, (p) => num(p.value));
      const W = Math.max(300, el.clientWidth || 640), Hh = 28;
      const svg = d3.select(el).append('svg').attr('viewBox', `0 0 ${W} ${Hh}`).attr('height', Hh).attr('role', 'group').attr('aria-label', o.aria);
      const parts = o.parts.filter((p) => num(p.value) > 0);
      let x0 = 0;
      const tip = H.tip(el), marks = [];
      parts.forEach((p) => {
        const w = (num(p.value) / (total || 1)) * (W - GAP * (parts.length - 1));
        const g = svg.append('g').attr('class', 'yf-mark yf-seg').attr('role', 'img').attr('aria-label', `${p.name}: ${o.fmt(p.value)}, ${H.pct(p.value / total, 1)} of the total`);
        marks.push(g.node());
        const rect = g.append('rect').attr('x', x0).attr('y', 0).attr('width', Math.max(0, w)).attr('height', Hh).attr('rx', 4).style('fill', p.color);
        const share = H.pct(p.value / total, p.value / total < 0.1 ? 1 : 0);
        const tw = H.measure(svg, [share]);
        if (tw + 16 < w) g.append('text').attr('class', 'yf-seg-label' + (H.inkOn(rect.node()) === 'dark' ? ' yf-seg-dark' : '')).attr('x', x0 + 8).attr('y', Hh / 2 + 4.5).text(share);
        g.on('pointermove focus', (ev) => {
          const [px, py] = ev.type === 'focus' ? [x0 + w / 2, 14] : d3.pointer(ev, el);
          tip.show(px, py + 20, p.name, [[p.color, o.fmt(p.value), H.pct(p.value / total, 1) + ' of the total']]);
        }).on('pointerleave blur', () => tip.hide());
        x0 += w + GAP;
      });
      H.rove(marks);
    },

    // plain table, used for the "Show the numbers" views; with cards: true every row becomes a small card on phones
    table(el, o) {
      el.replaceChildren();
      const wrap = document.createElement('div'); wrap.className = 'yf-tablewrap';
      const t = document.createElement('table'); t.className = 'yf-table' + (o.cards ? ' yf-cards' : '');
      const thead = document.createElement('thead'), tr = document.createElement('tr');
      for (const c of o.columns) { const th = document.createElement('th'); th.scope = 'col'; th.textContent = c.label; if (c.wrap) th.className = 'yf-wrap'; else if (c.left) th.className = 'yf-left'; tr.appendChild(th); }
      thead.appendChild(tr); t.appendChild(thead);
      const tb = document.createElement('tbody');
      for (const r of o.rows) {
        const row = document.createElement('tr');
        if (r._class) row.className = r._class;
        for (const c of o.columns) {
          const td = document.createElement('td');
          if (c.wrap) td.className = 'yf-wrap'; else if (c.left) td.className = 'yf-left';
          const v = c.fmt ? c.fmt(r[c.key], r) : r[c.key];
          if (v instanceof Node) td.appendChild(v); else td.textContent = v == null ? '' : String(v);
          if (o.cards) td.dataset.label = td.textContent ? c.label : '';
          row.appendChild(td);
        }
        tb.appendChild(row);
      }
      t.appendChild(tb); wrap.appendChild(t); el.appendChild(wrap);
    },
    link(href, text) { const a = document.createElement('a'); a.href = href; a.textContent = text; a.rel = 'noopener'; return a; }
  };
  window.H = H;
})();
