// Page runtime: loads the snapshot from data/, shows it, then keeps it live from Robinhood Chain
// (js/yf-chain.js) and DexScreener, re-checking every 15 minutes, or sooner when the chain did not answer.
(function () {
  const REFRESH_MS = 15 * 60 * 1000;
  const RETRY_MS = 90 * 1000;
  const POOL_ID = '0x95e6a0b5dec1f0a5c8d5b84ae746a8bd5b01008ea662459accf1f8c7c4da391d';
  const EXPLORER = 'https://robinhoodchain.blockscout.com/address/';
  const LAUNCH = '2026-12-02';
  const PACKS_START = '2026-11-20';
  const TIERS = ['bronze', 'silver', 'gold', 'platinum', 'diamond'];
  const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond'];
  // a colour belongs to a thing, whichever chart it is in (css/farm.css)
  const C = {
    coop: 'var(--coop)', tax: 'var(--tax)', deeds: 'var(--deeds)', pigs: 'var(--pigs)', farmer: 'var(--farmer)', players: 'var(--players)',
    team: 'var(--team)', burned: 'var(--burned)', tiers: ['var(--t1)', 'var(--t2)', 'var(--t3)', 'var(--t4)', 'var(--t5)']
  };
  const $ = (id) => document.getElementById(id);
  const n = (v) => (v == null || !isFinite(v) ? 0 : +v);

  const app = { snap: null, live: null, rows: [], state: {}, market: {}, status: { mode: 'loading' }, busy: false };

  async function loadJson(path) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(path, { cache: 'no-cache' });
        if (!res.ok) throw new Error(path + ': HTTP ' + res.status);
        return await res.json();
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, 700 * 2 ** attempt));
      }
    }
  }

  // ------------------------------------------------------------------ numbers derived from the daily rows
  function derive() {
    const rows = app.rows.map((r) => Object.assign({}, r));
    const st = Object.assign({}, app.state);
    const mk = app.market || {};
    const todayUtc = new Date().toISOString().slice(0, 10);
    const last = rows[rows.length - 1];
    if (last && last.date === todayUtc && mk.eth_usd) last.eth_usd = mk.eth_usd;
    for (const r of rows) {
      r.fee_dues = n(r.dues_coop) + n(r.dues_team);
      r.fee_tax = n(r.fwd_base) + n(r.fwd_surge) + n(r.fwd_launch);
      r.item_fees = r.eth_usd ? (n(r.items_usdg) + n(r.market_usdg)) / r.eth_usd : 0;  // paid in USDG, counted in ETH
      r.fee_roy = n(r.roy_team) + n(r.roy_coop) + n(r.roy_deeds) + r.item_fees;
      r.fee_items = n(r.pigs_eth) + n(r.fertdecks_eth);
      r.fee_total = r.fee_dues + r.fee_tax + r.fee_roy + r.fee_items;
      r.to_coop = n(r.dues_coop) + n(r.pigfee_coop) + n(r.split_coop) + n(r.fwd_surge) + n(r.roy_coop);
      r.to_safe = n(r.fwd_launch) - n(r.safe_to_deeds);
      r.to_deeds = n(r.split_deeds) + n(r.roy_deeds) + n(r.fertdecks_eth) + n(r.safe_to_deeds);
      r.to_team = n(r.split_team) + n(r.roy_team) + n(r.pigfee_team) + n(r.dues_team) + r.item_fees;
      const burned = n(r.buyback_yield) - n(r.coop_to_truffles) - n(r.coop_to_deeds);
      r.burned = burned > 1 ? burned : 0;  // the rest is rounding
      r.payout = n(r.broker_paid) + n(r.farmer_eth);
      r.buys = n(r.buy_eth_farmer) + n(r.buy_eth_coop) + n(r.buy_eth_traders);
      r.net_flow = r.buys - n(r.sell_eth_traders);
      r.returning = Math.max(0, n(r.players_active) - n(r.players_new));
      r.price_usd = r.price_eth != null && r.eth_usd ? r.price_eth * r.eth_usd : null;
      r.partial = r === last;
    }
    if (last && last.date === todayUtc && mk.price_usd) last.price_usd = mk.price_usd;
    const sum = (k, list) => (list || rows).reduce((a, r) => a + n(r[k]), 0);
    const usd = (k, list) => (list || rows).reduce((a, r) => a + n(r[k]) * n(r.eth_usd), 0);
    const complete = rows.filter((r) => !r.partial);
    const w1 = complete.slice(-7), w0 = complete.slice(-14, -7);
    const k = {
      last, rows, complete, w1, w0,
      packs: sum('packs_eth'), packs_usd: usd('packs_eth'), packs_qty: sum('packs_qty'), players: sum('players_new'),
      payout: sum('payout'), broker: sum('broker_paid'), farmer: sum('farmer_eth'),
      fees: sum('fee_total'), fees_usd: usd('fee_total'), dues: sum('fee_dues'), tax: sum('fee_tax'), roy: sum('fee_roy'), items: sum('fee_items'),
      to_coop: sum('to_coop'), to_safe: sum('to_safe'), to_deeds: sum('to_deeds'), to_team: sum('to_team'),
      to_coop_usd: usd('to_coop'), to_safe_usd: usd('to_safe'), to_deeds_usd: usd('to_deeds'), to_team_usd: usd('to_team'),
      buyback: sum('buyback_eth'), buyback_usd: usd('buyback_eth'), buyback_yield: sum('buyback_yield'),
      to_truffles: sum('coop_to_truffles'), to_staked: sum('coop_to_deeds'), burned: sum('burned'),
      buy_farmer: sum('buy_eth_farmer'), buy_coop: sum('buy_eth_coop'), buy_traders: sum('buy_eth_traders'), sell_traders: sum('sell_eth_traders'),
      deed_sale: st.deed_sale_eth, mint_paid: sum('mint_paid'), mint_usd: usd('mint_paid'),
      vault: st.vault_eth, release: st.coop_release_bps, cornhub: st.cornhub_eth
    };
    k.deed_sale_usd = k.mint_paid ? k.mint_usd * (k.deed_sale / k.mint_paid) : null;
    k.buys = k.buy_farmer + k.buy_coop + k.buy_traders;
    k.net_flow = k.buys - k.sell_traders;
    k.game_share = k.buys ? (k.buy_farmer + k.buy_coop) / k.buys : null;
    k.coop_seed = n(k.vault) + k.buyback - k.to_coop;  // money that reached the Co-op without an event
    k.price_usd = mk.price_usd || (last && last.price_usd);
    k.supply = st.yield_supply || 1e8;
    k.fdv = mk.fdv_usd || (k.price_usd ? k.price_usd * k.supply : null);
    // the last 7 full days against the 7 before
    const win = (list) => ({
      packs: sum('packs_eth', list), fees: sum('fee_total', list), buyback: sum('buyback_eth', list),
      players: list.length ? sum('players_active', list) / list.length : null, net: sum('net_flow', list), burned: sum('burned', list),
      payout: sum('payout', list), sells: sum('sell_eth_traders', list), newp: sum('players_new', list)
    });
    k.week = win(w1); k.prev = win(w0);
    k.week_from = w1.length ? w1[0].date : null; k.week_to = w1.length ? w1[w1.length - 1].date : null;
    return k;
  }

  // ------------------------------------------------------------------ rendering
  function setText(id, s) { const el = $(id); if (el) el.textContent = s; }
  function setParts(id, parts) {
    // parts: strings, or [text, 'b'] for bold, or [text, 'nb'] to keep a name on one line
    const el = $(id); if (!el) return;
    el.replaceChildren();
    for (const p of parts) {
      if (typeof p === 'string') el.appendChild(document.createTextNode(p));
      else { const t = document.createElement(p[1] === 'b' ? 'b' : 'span'); if (p[1] !== 'b') t.className = 'nb'; t.textContent = p[0]; el.appendChild(t); }
    }
  }
  const delta = (a, b) => (b ? (a - b) / b : null);
  const deltaPart = (a, b) => { const d = delta(a, b); if (d == null) return ['—', '']; const r = Math.round(d * 100); return [H.signedPct(d), r > 0 ? 'up' : r < 0 ? 'down' : '']; };
  const ethUsd = (eth, usd) => H.eth(eth) + (usd ? ' (' + H.usd(usd) + ')' : '');

  function renderStatus() {
    const s = app.status, el = $('status');
    const utc = (ts) => { const d = new Date(ts * 1000); return H.day(d.toISOString()) + ', ' + d.toISOString().slice(11, 16) + ' UTC'; };
    const upTo = s.ts || (app.snap && app.snap.chain.end_ts);
    let t = 'Numbers up to ' + utc(upTo);
    if (s.mode === 'loading') t += ', reading newer blocks…';
    else if (s.mode === 'live') t += ', block ' + H.int(s.block) + '. The page checks again every 15 minutes.';
    else t += '. Robinhood Chain is not answering right now; newer blocks are added as soon as it does.';
    if (app.market && app.market.dexError && s.mode !== 'loading') t += ' DexScreener is not answering either, so the price is the last on-chain trade.';
    el.textContent = t;
  }

  function renderField(k) {
    const rows = from(k.rows, PACKS_START);
    YFField.draw($('field'), rows.map((r) => ({
      date: r.date, eth: n(r.packs_eth), title: tipDay(r),
      rows: [[null, H.eth(r.packs_eth), 'on seed packs'], [null, H.int(r.packs_qty), 'packs'], [null, H.int(r.pack_buyers), 'buyers']]
    })));
    setText('field-note', (rows.length > YFField.SLOTS ? 'One plot is one day, for the last six weeks.' : 'One plot is one day, from the first day of seed pack sales until today.') +
      ' The more ETH players spent on packs that day, the taller the corn.');
  }

  function renderKpis(k) {
    setParts('lede', [
      'Since seed packs went on sale on Nov 20, players have spent ', [ethUsd(k.packs, k.packs_usd), 'b'], ' on them and got ',
      [H.pct(k.payout / k.packs), 'b'], ' of it back by selling crops. The game collected ', [ethUsd(k.fees, k.fees_usd), 'b'],
      ' in fees, and ', [H.pct(k.to_coop / k.fees), 'b'], ' of that went to the ', ['Farmers Co-op', 'nb'], ', which spends it on $YIELD every day.'
    ]);
    setText('k-packs', H.eth(k.packs));
    setText('k-packs-sub', `${H.usd(k.packs_usd)} at each day’s ETH price, for ${H.int(k.packs_qty)} packs.`);
    setText('k-payout', H.eth(k.payout));
    setText('k-payout-sub', `${H.pct(k.payout / k.packs)} of pack spending: ${H.eth(k.broker)} from the Broker, and $YIELD worth ${H.eth(k.farmer)} from the Farmer.`);
    setText('k-fees', H.eth(k.fees));
    setText('k-fees-sub', `${H.usd(k.fees_usd)}. Co-op Dues on crop sales are ${H.pct(k.dues / k.fees)} of it, $YIELD taxes ${H.pct(k.tax / k.fees)}.`);
    setText('k-team', H.eth(k.to_team));
    setText('k-team-sub', `${H.pct(k.to_team / k.fees, 1)} of all fees, or ${H.usd(k.to_team_usd)}. The October deed sale is separate.`);
    setText('k-coop', H.eth(k.buyback));
    setText('k-coop-sub', `${H.tokens(k.buyback_yield)} $YIELD bought. The fund still holds ${H.eth(k.vault)} and spends ${H.pct(n(k.release) / 10000, 1)} of it a day.`);
    const mk = app.market || {};
    setText('k-price', H.price(k.price_usd));
    let price = `The whole supply is worth ${H.usd(k.fdv)} at this price`;
    if (mk.change_24h != null && isFinite(mk.change_24h)) price += `, ${mk.change_24h >= 0 ? 'up' : 'down'} ${Math.abs(mk.change_24h).toFixed(1)}% in 24 hours`;
    price += '.';
    if (mk.volume_24h_usd) price += ` 24-hour volume: ${H.usd(mk.volume_24h_usd)}.`;
    setText('k-price-sub', price);

    // last 7 full days
    const dl = $('week'); dl.replaceChildren();
    const item = (label, value, d) => {
      const div = document.createElement('div');
      const dt = document.createElement('dt'); dt.textContent = label;
      const dd = document.createElement('dd'); dd.textContent = value;
      if (d) { const s = document.createElement('span'); s.className = d[1] === 'up' ? 'yf-up' : d[1] === 'down' ? 'yf-down' : ''; s.textContent = ' ' + d[0]; dd.appendChild(s); }
      div.append(dt, dd); dl.appendChild(div);
    };
    const w = k.week, p = k.prev;
    setText('h-week', 'Last 7 full days' + (k.week_from ? ', ' + H.day(k.week_from) + ' to ' + H.day(k.week_to) : ''));
    item('Spent on packs', H.eth(w.packs), deltaPart(w.packs, p.packs));
    item('Paid back for crops', H.eth(w.payout), deltaPart(w.payout, p.payout));
    item('Fees collected', H.eth(w.fees), deltaPart(w.fees, p.fees));
    item('Co-op buybacks', H.eth(w.buyback), deltaPart(w.buyback, p.buyback));
    item('Paying wallets per day', H.int(w.players), deltaPart(w.players, p.players));
    item('New wallets', H.int(w.newp), deltaPart(w.newp, p.newp));
    item('Net ETH into $YIELD', H.eth(w.net), null);
    item('$YIELD burned', H.tokens(w.burned), p.burned ? deltaPart(w.burned, p.burned) : null);
  }

  function from(rows, date, key) {
    const start = rows.findIndex((r) => r.date >= date && (!key || n(r[key]) > 0));
    return start < 0 ? [] : rows.slice(start);
  }
  const tipDay = (r) => H.dayY(r.date) + (r.partial ? ' (today, so far)' : '');

  function renderRevenue(k) {
    const rows = from(k.rows, '2026-10-01', 'fee_total');
    const series = [
      { key: 'fee_dues', name: 'Co-op Dues', color: C.coop }, { key: 'fee_tax', name: '$YIELD taxes', color: C.tax },
      { key: 'fee_roy', name: 'royalties, marketplace', color: C.deeds }, { key: 'fee_items', name: 'pigs, Fert Decks', color: C.pigs }
    ];
    setParts('n-fees-lede', ['Players pay a small cut when they sell crops and trade $YIELD. ', [H.pct(k.to_coop / k.fees), 'b'], ' of all fees went to the ', ['Farmers Co-op', 'nb'], ', ',
      [H.pct(k.to_deeds / k.fees), 'b'], ' to deed holders and ', [H.pct(k.to_team / k.fees), 'b'], ' to the team.']);
    H.bars($('c-fees'), {
      rows, x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, aria: 'Daily fees in ETH by source',
      tipTitle: tipDay,
      tipRows: (r) => [...series.map((s) => [s.color, H.eth(r[s.key]), s.name]), [null, H.eth(r.fee_total), 'in total'], [null, H.usd(r.fee_total * n(r.eth_usd)), 'in dollars']]
    });
    const top = k.complete.reduce((a, r) => (n(r.fee_total) > n(a && a.fee_total) ? r : a), null);
    setParts('n-fees', [
      'The busiest day was ', [top ? H.day(top.date) : '—', 'b'], ' with ', [top ? H.eth(top.fee_total) : '—', 'b'],
      '. The royalties on Nov 28 are from all deed resales since October, paid in on one day. Co-op Dues were cut on Dec 11 and the $YIELD taxes on Dec 18. Today is drawn fainter because it is not over.'
    ]);
    H.table($('t-fees'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [
        { key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'fee_dues', label: 'Co-op Dues', fmt: H.ethCol }, { key: 'fee_tax', label: '$YIELD taxes', fmt: H.ethCol },
        { key: 'fee_roy', label: 'Royalties, marketplace', fmt: H.ethCol }, { key: 'fee_items', label: 'Pigs, Fert Decks', fmt: H.ethCol },
        { key: 'fee_total', label: 'Total ETH', fmt: H.ethCol }, { key: 'fee_total', label: 'Total $', fmt: (v, r) => H.usd(v * n(r.eth_usd)) }
      ]
    });

    const parts = [
      { name: 'Farmers Co-op', value: k.to_coop, usd: k.to_coop_usd, color: C.coop, how: 'Co-op Dues, Truffle Pigs, 55% of the base $YIELD taxes, all of the extra sell tax, 2.25 of the 5% deed royalty' },
      { name: 'Deed holders’ Root Cellars', value: k.to_deeds, usd: k.to_deeds_usd, color: C.deeds, how: 'Fert Decks, 35% of the base taxes, 2.25 of the 5% deed royalty, 40% of the launch tax' },
      { name: 'Treasury Safe', value: k.to_safe, usd: k.to_safe_usd, color: C.tax, how: '60% of the launch tax, reserved for the Co-op' },
      { name: 'Team', value: k.to_team, usd: k.to_team_usd, color: C.team, how: '10% of the base taxes, 0.5 of the 5% deed royalty, the 5% on item and Fertilizer sales, the first 223 pig payments' }
    ];
    H.segbar($('c-dest'), { parts, fmt: (v) => H.eth(v), aria: 'Share of all fees by destination' });
    H.table($('t-dest'), {
      cards: true,
      rows: [...parts, { name: 'Total', value: k.fees, usd: k.fees_usd, how: '', _class: 'yf-total' }],
      columns: [
        { key: 'name', label: 'Goes to' }, { key: 'value', label: 'ETH', fmt: H.ethCol }, { key: 'usd', label: 'Dollars', fmt: (v) => H.usd(v) },
        { key: 'value', label: 'Share', fmt: (v) => H.pct(v / k.fees, 1) }, { key: 'how', label: 'From', wrap: true }
      ]
    });
    const burnedDeeds = k.rows.reduce((a, r) => a + n(r.deed_burns), 0);
    setParts('n-dest', [
      'A Root Cellar is ETH set aside for a deed and paid out when its holder burns the deed: ',
      [H.eth(k.rows.reduce((a, r) => a + n(r.deed_burn_eth), 0)), 'b'], ' so far, for ', [H.int(burnedDeeds), 'b'], ' deeds.'
    ]);

    const st = app.state;
    const pct = (b) => { if (b == null) return '—'; let s = (b / 100).toFixed(2); s = s.replace(/0+$/, '').replace(/\.$/, ''); return s + '%'; };
    H.table($('t-schedule'), {
      cards: true,
      rows: [
        { fee: 'Selling crops to the Farmer, for $YIELD', now: pct(st.farmer_fee_bps), before: '6% until Dec 11', to: 'Farmers Co-op' },
        { fee: 'Selling crops to the Broker, for ETH', now: pct(st.broker_fee_bps), before: '8% until Dec 11', to: 'Farmers Co-op' },
        { fee: 'Buying $YIELD', now: pct(st.buy_tax_bps), before: '2% until Dec 18; from 90% down to 2% in the first 6 hours', to: '55% Co-op, 35% deeds, 10% team' },
        { fee: 'Selling $YIELD', now: pct(st.sell_tax_bps) + (n(st.sell_tax_now_bps) > n(st.sell_tax_bps) ? ', right now ' + pct(st.sell_tax_now_bps) : ''), before: `3% until Dec 18; heavy selling can push it up to ${pct(st.max_sell_tax_bps)}`, to: 'like the buy tax; the extra goes to the Co-op' },
        { fee: 'Truffle Pig, once per plot', now: H.eth(st.pig_fee_eth), before: 'on sale since Nov 27', to: 'Farmers Co-op' },
        { fee: 'Fert Deck, once per deed', now: '0.01 ETH', before: 'since Nov 3', to: 'Root Cellars' },
        { fee: 'Royalty when a deed is resold', now: '5%', before: '', to: '2.25% Co-op, 2.25% deeds, 0.5% team' },
        { fee: 'Royalty when an item is resold', now: '5% in USDG', before: '', to: 'Team wallet' },
        { fee: 'Fertilizer sold on the marketplace', now: '5% in USDG', before: 'open since Dec 23', to: 'Team wallet (the docs say Treasury)' },
        { fee: 'Claiming Co-op Rewards or truffles', now: '10% of new rewards', before: '', to: 'other active players, so it is not counted as a fee' }
      ],
      columns: [{ key: 'fee', label: 'For', wrap: true }, { key: 'now', label: 'Now', left: true }, { key: 'before', label: 'Before, and limits', wrap: true }, { key: 'to', label: 'Goes to', wrap: true }]
    });
  }

  function renderFlows(k) {
    const rows = from(k.rows, LAUNCH), launch = rows[0] || {};
    const series = [
      { key: 'buy_eth_farmer', name: 'Farmer buys', color: C.farmer }, { key: 'buy_eth_coop', name: 'Co-op buys', color: C.coop },
      { key: 'buy_eth_traders', name: 'trader buys', color: C.players }, { key: 'sell_eth_traders', name: 'trader sells', color: C.players, neg: true }
    ];
    H.bars($('c-flow'), {
      rows: rows.slice(1), x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, height: 300, aria: 'ETH into and out of the YIELD pool per day',
      tipTitle: tipDay,
      tipRows: (r) => [...series.map((s) => [s.color, (s.neg ? '−' : '') + H.eth(r[s.key]), s.name]), [null, (r.net_flow > 0 ? '+' : '') + H.eth(r.net_flow), 'net into $YIELD']]
    });
    setParts('n-flow-lede', [
      'Since trading opened on Dec 2, ', [H.eth(k.buys), 'b'], ' went into $YIELD and ', [H.eth(k.sell_traders), 'b'], ' came out, so ',
      [(k.net_flow > 0 ? '+' : '') + H.eth(k.net_flow), 'b'], ' stayed in the pool. ', [H.pct(k.game_share), 'b'],
      ' of the buying was the game itself: the Farmer, who buys $YIELD to pay for crops, and the ', ['Farmers Co-op', 'nb'], '.'
    ]);
    setParts('n-flow', [
      'Launch day is left out because it would flatten every other bar: on Dec 2 the Farmer bought for ', [H.eth(launch.buy_eth_farmer), 'b'], ', and traders bought for ',
      H.eth(launch.buy_eth_traders), ' and sold for ', [H.eth(launch.sell_eth_traders), 'b'],
      '. Traders are all wallets and routers other than the game itself; much of their selling is farmers cashing out the $YIELD they were paid. Taxes are counted under fees.'
    ]);
    H.table($('t-flow'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [
        { key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'buy_eth_farmer', label: 'Farmer buys', fmt: H.ethCol }, { key: 'buy_eth_coop', label: 'Co-op buys', fmt: H.ethCol },
        { key: 'buy_eth_traders', label: 'Trader buys', fmt: H.ethCol }, { key: 'sell_eth_traders', label: 'Trader sells', fmt: H.ethCol },
        { key: 'net_flow', label: 'Net ETH', fmt: (v) => (v > 0 ? '+' : '') + H.ethCol(v) },
        { key: 'trader_buys_n', label: 'Buy trades', fmt: H.int }, { key: 'trader_sells_n', label: 'Sell trades', fmt: H.int }
      ]
    });

    let cum = 0;
    const cumRows = rows.map((r) => { cum += n(r.net_flow); return { date: r.date, cum_net: cum, net_flow: r.net_flow, partial: r.partial }; });
    H.lines($('c-cum'), {
      rows: cumRows, x: 'date', series: [{ key: 'cum_net', name: 'Net ETH in $YIELD', color: C.players }], yFmt: H.ethAxis, xFmt: H.day,
      aria: 'Running total of net ETH into YIELD since launch', endLabel: (s, rs) => H.eth(rs[rs.length - 1].cum_net),
      tipTitle: tipDay, tipRows: (r) => [[C.players, H.eth(r.cum_net), 'net since launch'], [null, (r.net_flow > 0 ? '+' : '') + H.eth(r.net_flow), 'that day']]
    });
    H.table($('t-cum'), {
      rows: [...cumRows].reverse(),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'net_flow', label: 'Net that day', fmt: (v) => (v > 0 ? '+' : '') + H.ethCol(v) }, { key: 'cum_net', label: 'Running total', fmt: H.ethCol }]
    });
    const buyerParts = [
      { name: 'Farmer', value: k.buy_farmer, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_farmer), 0), color: C.farmer },
      { name: 'Farmers Co-op', value: k.buy_coop, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_coop), 0), color: C.coop },
      { name: 'Traders', value: k.buy_traders, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_traders), 0), color: C.players }
    ];
    H.segbar($('c-buyers'), { parts: buyerParts, fmt: (v) => H.eth(v), aria: 'Share of all ETH spent buying YIELD, by buyer' });
    const sold = k.rows.reduce((a, r) => a + n(r.sell_yield_traders), 0);
    H.table($('t-buyers'), {
      rows: [...buyerParts, { name: 'Traders sold', value: -k.sell_traders, yld: -sold, _class: '' }, { name: 'Net', value: k.net_flow, yld: buyerParts.reduce((a, p) => a + p.yld, 0) - sold, _class: 'yf-total' }],
      columns: [{ key: 'name', label: 'Buyer' }, { key: 'value', label: 'ETH', fmt: H.ethCol }, { key: 'value', label: 'Share of buys', fmt: (v, r) => (r.color ? H.pct(v / k.buys, 1) : '') },
        { key: 'yld', label: '$YIELD', fmt: H.tokens }]
    });

    H.lines($('c-price'), {
      rows, x: 'date', series: [{ key: 'price_usd', name: '$YIELD price', color: C.tax }], yFmt: (v) => '$' + d3.format('.3~f')(v), xFmt: H.day,
      aria: 'YIELD price in dollars at the end of each day', endLabel: (s, rs) => H.price(rs[rs.length - 1].price_usd),
      tipTitle: tipDay, tipRows: (r) => [[C.tax, H.price(r.price_usd), 'per $YIELD'], [null, r.price_eth ? r.price_eth.toPrecision(3) + ' ETH' : '—', 'in ETH'], [null, H.usd(r.price_usd * (app.state.yield_supply || 1e8)), 'for the whole supply']]
    });
    H.table($('t-price'), {
      rows: [...rows].reverse(),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (now)' : '') }, { key: 'price_usd', label: 'Price $', fmt: H.price },
        { key: 'price_eth', label: 'Price in ETH', fmt: (v) => (v ? v.toPrecision(3) : '—') }, { key: 'eth_usd', label: 'ETH $', fmt: (v) => H.usd(v) }]
    });

    const st = app.state, MINTED = 1e8;
    const burned = MINTED - (st.yield_supply || MINTED);
    const holders = [
      { who: 'Treasury Safe', amt: st.safe_yield },
      { who: 'Truffle Pool, waiting to be paid out', amt: st.truffle_yield },
      { who: 'Uniswap pool', amt: st.pool_yield },
      { who: 'Deed staking: Co-op Rewards, the Silo, $YIELD locked in deeds', amt: st.staking_yield },
      { who: 'Team wallet', amt: st.team_yield },
      { who: 'Burned for good', amt: burned }
    ].filter((h) => n(h.amt) >= 1);
    const known = holders.reduce((a, h) => a + n(h.amt), 0);
    holders.unshift({ who: 'Players, traders and everyone else', amt: MINTED - known });
    holders.push({ who: 'Minted in total', amt: MINTED, _class: 'yf-total' });
    H.table($('t-supply'), { rows: holders, columns: [{ key: 'who', label: 'Held by', wrap: true }, { key: 'amt', label: '$YIELD', fmt: H.tokens }, { key: 'amt', label: 'Share', fmt: (v) => H.pct(v / MINTED, 1) }] });
    setText('n-supply', 'On Dec 21 the team moved 20M from the Uniswap pool and the team wallet’s 10M to the Treasury Safe. The docs keep the 20M for community rewards and say it is never sold. Balances are read from the token contract.');
  }

  function renderSpending(k) {
    const rows = from(k.rows, PACKS_START);
    const series = TIERS.map((t, i) => ({ key: 'packs_eth_' + t, name: TIER_NAMES[i], color: C.tiers[i] }));
    H.bars($('c-packs'), {
      rows, x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, aria: 'ETH spent on seed packs per day by pack',
      tipTitle: tipDay,
      tipRows: (r) => [...[...series].reverse().map((s) => [s.color, H.eth(r[s.key]), s.name]), [null, H.eth(r.packs_eth), 'in total'], [null, H.int(r.packs_qty), 'packs'], [null, H.int(r.pack_buyers), 'buyers']]
    });
    const tierTot = TIERS.map((t) => k.rows.reduce((a, r) => a + n(r['packs_eth_' + t]), 0));
    const big = d3.maxIndex(tierTot);
    setParts('n-packs', [[TIER_NAMES[big], 'b'], ' packs take the most money: ', [H.pct(tierTot[big] / k.packs), 'b'],
      ' of all pack spending. Nov 27 and Dec 1 to 2 were the rushes before and at launch.']);
    H.table($('t-packs'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        ...TIERS.map((t, i) => ({ key: 'packs_eth_' + t, label: TIER_NAMES[i], fmt: H.ethCol })),
        { key: 'packs_eth', label: 'Total ETH', fmt: H.ethCol }, { key: 'packs_qty', label: 'Packs', fmt: H.int }, { key: 'pack_buyers', label: 'Buyers', fmt: H.int }]
    });

    const done = rows.filter((r) => !r.partial);
    H.lines($('c-payout'), {
      rows: done, x: 'date', series: [{ key: 'packs_eth', name: 'Spent on packs', color: C.players }, { key: 'payout', name: 'Paid back for crops', color: C.farmer }],
      yFmt: H.ethAxis, xFmt: H.day, aria: 'Pack spending and crop payouts per day', tipTitle: tipDay,
      tipRows: (r) => [[C.players, H.eth(r.packs_eth), 'spent on packs'], [C.farmer, H.eth(r.payout), 'paid back'], [null, H.eth(r.broker_paid), 'of it by the Broker'], [null, H.eth(r.farmer_eth), 'of it by the Farmer'], [null, H.eth(r.fee_dues), 'kept as Co-op Dues']]
    });
    H.table($('t-payout'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'packs_eth', label: 'Packs', fmt: H.ethCol }, { key: 'broker_paid', label: 'Broker ETH', fmt: H.ethCol },
        { key: 'farmer_eth', label: 'Farmer $YIELD (ETH)', fmt: H.ethCol }, { key: 'payout', label: 'Paid back', fmt: H.ethCol },
        { key: 'fee_dues', label: 'Dues kept', fmt: H.ethCol }]
    });
    setParts('n-players', ['Wallets that bought a pack or a Truffle Pig, or sold crops, that day; ', [H.int(k.players), 'b'], ' different ones so far. One person can use several wallets.']);
    H.bars($('c-players'), {
      rows, x: 'date', series: [{ key: 'returning', name: 'Returning', color: C.players }, { key: 'players_new', name: 'New', color: C.tax }],
      yFmt: (v) => d3.format(',')(v), xFmt: H.day, partial: (r) => r.partial, aria: 'Paying wallets per day', tipTitle: tipDay,
      tipRows: (r) => [[C.players, H.int(r.returning), 'returning'], [C.tax, H.int(r.players_new), 'new'], [null, H.int(r.players_active), 'in total'], [null, H.int(r.pack_buyers), 'bought packs']]
    });
    H.table($('t-players'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'players_active', label: 'Paying wallets', fmt: H.int },
        { key: 'players_new', label: 'New', fmt: H.int }, { key: 'pack_buyers', label: 'Bought packs', fmt: H.int }, { key: 'pigs_n', label: 'Pigs bought', fmt: H.int }]
    });
  }

  function renderCoop(k) {
    const rows = from(k.rows, '2026-11-25', 'to_coop').filter((r) => !r.partial);
    setParts('n-coop-lede', ['The Co-op collects most of the fees and buys $YIELD with them in small steps all day. It holds ', [H.eth(k.vault), 'b'], ' and spends ',
      [H.pct(n(k.release) / 10000, 1), 'b'], ' of that a day. So far it has bought ', [H.tokens(k.buyback_yield) + ' $YIELD', 'b'], ' for ', [H.eth(k.buyback), 'b'], '.']);
    H.lines($('c-coop'), {
      rows, x: 'date', series: [{ key: 'to_coop', name: 'Money in', color: C.coop }, { key: 'buyback_eth', name: 'Spent on buybacks', color: C.deeds }],
      yFmt: H.ethAxis, xFmt: H.day, aria: 'Money into the Farmers Co-op and ETH spent on buybacks per day', tipTitle: tipDay,
      tipRows: (r) => [[C.coop, H.eth(r.to_coop), 'money in'], [C.deeds, H.eth(r.buyback_eth), 'spent on buybacks'], [null, H.tokens(r.buyback_yield), '$YIELD bought'],
        [null, H.eth(r.dues_coop), 'in from dues'], [null, H.eth(n(r.split_coop) + n(r.fwd_surge)), 'in from taxes'], [null, H.eth(r.roy_coop), 'in from royalties'], [null, H.eth(r.pigfee_coop), 'in from pigs']]
    });
    setParts('n-coop', [
      'Finished UTC days only. The launch seed is not in this chart, because it was not a fee: the team wallet sent ', [H.eth(k.coop_seed), 'b'],
      ' (about $300K) straight to the Co-op on Dec 1. The docs put the whole seed at $550K, $300K of it on day one.'
    ]);
    H.segbar($('c-bought'), {
      parts: [{ name: 'Truffle Pool', value: k.to_truffles, color: C.team }, { name: 'Staked deeds', value: k.to_staked, color: C.deeds }, { name: 'Burned', value: k.burned, color: C.burned }],
      fmt: (v) => H.tokens(v) + ' $YIELD', aria: 'What happened to the $YIELD the Co-op bought'
    });
    setParts('n-bought', [[H.tokens(k.to_truffles), 'b'], ' went to truffles, ', [H.tokens(k.to_staked), 'b'], ' to staked deeds and ', [H.tokens(k.burned), 'b'],
      ' was burned. Since Dec 18 the split is 63%, 27% and 10%. Before that it was 70% and 30%, with nothing burned.']);
    H.table($('t-coop'), {
      rows: [...from(k.rows, '2026-11-25', 'to_coop')].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'to_coop', label: 'Money in', fmt: H.ethCol },
        { key: 'dues_coop', label: 'Dues', fmt: H.ethCol }, { key: 'fwd_surge', label: 'Extra sell tax', fmt: H.ethCol },
        { key: 'split_coop', label: 'Base tax share', fmt: H.ethCol }, { key: 'roy_coop', label: 'Royalties', fmt: H.ethCol },
        { key: 'buyback_eth', label: 'Buybacks', fmt: H.ethCol }, { key: 'buyback_yield', label: '$YIELD bought', fmt: H.tokens },
        { key: 'burned', label: '$YIELD burned', fmt: (v) => (v ? H.tokens(v) : '0') }]
    });
  }

  function renderDeeds(k) {
    const st = app.state, GTD = 2338, AUCTION = 975, TEAM = 20, GTD_PRICE = 0.1;
    const col = (v) => (v == null ? '' : v.toFixed(1));
    H.table($('t-deeds'), {
      rows: [
        { what: 'Guaranteed whitelist, Oct 12 and 13', deeds: GTD, price: '0.1 ETH', eth: GTD * GTD_PRICE },
        { what: 'Dutch auction, Oct 13', deeds: AUCTION, price: n(st.deed_final_price_eth).toFixed(4) + ' ETH', eth: AUCTION * n(st.deed_final_price_eth) },
        { what: 'Kept by the team', deeds: TEAM, price: 'not sold', eth: 0 },
        { what: 'All Founding Deeds', deeds: GTD + AUCTION + TEAM, price: '', eth: st.deed_sale_eth, _class: 'yf-total' }
      ],
      columns: [{ key: 'what', label: 'Sold in', wrap: true }, { key: 'deeds', label: 'Deeds', fmt: H.int }, { key: 'price', label: 'Price' }, { key: 'eth', label: 'ETH raised', fmt: (v) => d3.format(',')(+col(v)) }]
    });
    setParts('n-deeds', ['That is about ', [H.usd(k.deed_sale_usd), 'b'], ' at the ETH price of those two days. The deeds contract’s own withdrawal counter shows the same ',
      [d3.format(',.1f')(st.deed_sale_eth) + ' ETH', 'b'], ', all of it paid to the team wallet. The Farmers Co-op got its ', [H.eth(k.coop_seed), 'b'], ' launch seed out of this money.']);
  }

  function renderTables(k) {
    const rows = from(k.rows, PACKS_START).slice().reverse();
    H.table($('t-days'), {
      rows: rows.map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'players_active', label: 'Paying wallets', fmt: H.int }, { key: 'packs_eth', label: 'Packs ETH', fmt: H.ethCol },
        { key: 'payout', label: 'Paid back', fmt: H.ethCol }, { key: 'fee_total', label: 'Fees', fmt: H.ethCol },
        { key: 'to_team', label: 'Team cut', fmt: H.ethCol }, { key: 'buyback_eth', label: 'Co-op buys', fmt: H.ethCol },
        { key: 'net_flow', label: 'Net into $YIELD', fmt: (v) => (v > 0 ? '+' : '') + H.ethCol(v) }, { key: 'price_usd', label: '$YIELD', fmt: H.price }]
    });
    const events = app.snap.events.map((e) => ({ date: e.date, what: e.what, source: e.source }));
    for (const p of app.snap.params) events.push({ date: p.date, what: p.what + ': ' + p.value, source: 'on-chain setting' });
    events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    H.table($('t-timeline'), { cards: true, rows: events, columns: [{ key: 'date', label: 'Day', fmt: H.dayY }, { key: 'what', label: 'What happened', wrap: true }, { key: 'source', label: 'Source', left: true }] });
    H.table($('t-contracts'), {
      cards: true,
      rows: app.snap.contracts,
      columns: [{ key: 'name', label: 'Contract' }, { key: 'role', label: 'What it does', wrap: true },
        { key: 'address', label: 'Address', fmt: (v) => { const a = H.link(EXPLORER + v, v.slice(0, 6) + '…' + v.slice(-4)); a.title = v; return a; } }]
    });
  }

  function render() {
    if (!app.rows.length) return;
    const k = derive();
    renderStatus();
    renderField(k);
    renderKpis(k);
    renderRevenue(k);
    renderFlows(k);
    renderSpending(k);
    renderCoop(k);
    renderDeeds(k);
    renderTables(k);
  }

  // open the drawer a link points to, and go there once the page has its final height
  function goToHash() {
    const el = location.hash.length > 1 && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (!el) return;
    const drawer = el.closest('details');
    if (drawer) drawer.open = true;
    el.scrollIntoView();
  }

  let nextCheck;
  function checkAgainIn(ms) { clearTimeout(nextCheck); nextCheck = setTimeout(refresh, ms); }

  async function refresh() {
    if (app.busy) return;
    app.busy = true;
    try {
      const [chain, market] = await Promise.allSettled([app.live.refresh(), YFChain.market(POOL_ID)]);
      if (market.status === 'fulfilled') app.market = market.value;
      if (chain.status === 'fulfilled') {
        app.rows = chain.value.rows;
        Object.assign(app.state, chain.value.state);
        app.status = { mode: 'live', block: chain.value.latestBlock, ts: chain.value.latestTs, checkedAt: new Date() };
      } else {
        console.warn('Robinhood Chain did not answer', chain.reason);
        app.status = Object.assign({}, app.status, { mode: 'waiting', checkedAt: new Date() });
      }
      render();
    } finally {
      app.busy = false;
      checkAgainIn(app.status.mode === 'live' ? REFRESH_MS : RETRY_MS);
    }
  }

  async function boot() {
    YFField.draw($('field'), []);
    YFField.legend($('field-key'));
    try {
      const [daily, chain, players, state, params, contracts, events] = await Promise.all(
        ['daily', 'chain', 'players', 'state', 'params', 'contracts', 'events'].map((f) => loadJson('data/' + f + '.json')));
      app.snap = { daily: daily.rows, chain, players: players.rows, state: state.rows[0], params: params.rows, contracts: contracts.rows, events: events.rows, meta: daily.meta };
      app.rows = daily.rows.map((r) => Object.assign({}, r));
      app.state = Object.assign({}, state.rows[0]);
      render();
      goToHash();
    } catch (e) {
      console.error(e);
      setText('lede', 'The numbers did not load. Reload the page to try again.');
      setText('status', e.message);
      return;
    }
    if (document.fonts && document.fonts.status !== 'loaded') document.fonts.ready.then(render);
    app.live = YFChain.create(app.snap);
    await refresh();
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && app.status.checkedAt && Date.now() - app.status.checkedAt.getTime() > REFRESH_MS) refresh();
    });
  }
  window.addEventListener('hashchange', goToHash);
  // redraw for a new width (phones also fire "resize" when their address bar hides) or a new colour scheme
  let timer, width = window.innerWidth;
  const redraw = () => { YFField.legend($('field-key')); if (app.rows.length) render(); else YFField.draw($('field'), []); };
  window.addEventListener('resize', () => { if (window.innerWidth === width) return; width = window.innerWidth; clearTimeout(timer); timer = setTimeout(redraw, 150); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', redraw);
  document.addEventListener('DOMContentLoaded', boot);
  window.YFApp = app;
})();
