// Page runtime: loads the snapshot from data/, shows it, then keeps it live from Robinhood Chain
// (js/yf-chain.js) and DexScreener, re-checking every 15 minutes.
(function () {
  const REFRESH_MS = 15 * 60 * 1000;
  const POOL_ID = '0x95e6a0b5dec1f0a5c8d5b84ae746a8bd5b01008ea662459accf1f8c7c4da391d';
  const EXPLORER = 'https://robinhoodchain.blockscout.com/address/';
  const LAUNCH = '2026-12-02';
  const PACKS_START = '2026-11-20';
  const TIERS = ['bronze', 'silver', 'gold', 'platinum', 'diamond'];
  const TIER_NAMES = ['Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond'];
  const C = { s1: 'var(--s1)', s2: 'var(--s2)', s3: 'var(--s3)', s4: 'var(--s4)', t: ['var(--t1)', 'var(--t2)', 'var(--t3)', 'var(--t4)', 'var(--t5)'] };
  const $ = (id) => document.getElementById(id);
  const n = (v) => (v == null || !isFinite(v) ? 0 : +v);

  const app = { snap: null, live: null, rows: [], state: {}, market: {}, status: { mode: 'loading' }, busy: false };

  async function loadJson(path) {
    const res = await fetch(path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(path + ': HTTP ' + res.status);
    return res.json();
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
      r.fee_roy = n(r.roy_team) + n(r.roy_coop) + n(r.roy_deeds);
      r.fee_items = n(r.pigs_eth) + n(r.fertdecks_eth);
      r.fee_total = r.fee_dues + r.fee_tax + r.fee_roy + r.fee_items;
      r.to_coop = n(r.dues_coop) + n(r.pigfee_coop) + n(r.split_coop) + n(r.fwd_surge) + n(r.roy_coop);
      r.to_safe = n(r.fwd_launch) - n(r.safe_to_deeds);
      r.to_deeds = n(r.split_deeds) + n(r.roy_deeds) + n(r.fertdecks_eth) + n(r.safe_to_deeds);
      r.to_team = n(r.split_team) + n(r.roy_team) + n(r.pigfee_team) + n(r.dues_team);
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
      buy_farmer: sum('buy_eth_farmer'), buy_coop: sum('buy_eth_coop'), buy_traders: sum('buy_eth_traders'), sell_traders: sum('sell_eth_traders'),
      deed_sale: st.deed_sale_eth, mint_paid: sum('mint_paid'), mint_usd: usd('mint_paid'),
      vault: st.vault_eth, release: st.coop_release_bps, cornhub: st.cornhub_eth
    };
    k.deed_sale_usd = k.mint_paid ? k.mint_usd * (k.deed_sale / k.mint_paid) : null;
    k.buys = k.buy_farmer + k.buy_coop + k.buy_traders;
    k.net_flow = k.buys - k.sell_traders;
    k.game_share = k.buys ? (k.buy_farmer + k.buy_coop) / k.buys : null;
    k.coop_seed = n(k.vault) + k.buyback - k.to_coop;  // money that reached the Co-op without an event
    k.coop_daily = n(k.vault) * n(k.release) / 10000;
    k.price_usd = mk.price_usd || (last && last.price_usd);
    k.supply = st.yield_supply || 1e8;
    k.fdv = mk.fdv_usd || (k.price_usd ? k.price_usd * k.supply : null);
    // the last 7 full days against the 7 before
    const win = (list) => ({
      packs: sum('packs_eth', list), fees: sum('fee_total', list), buyback: sum('buyback_eth', list),
      players: list.length ? sum('players_active', list) / list.length : null, net: sum('net_flow', list),
      payout: sum('payout', list), sells: sum('sell_eth_traders', list), newp: sum('players_new', list)
    });
    k.week = win(w1); k.prev = win(w0);
    k.week_from = w1.length ? w1[0].date : null; k.week_to = w1.length ? w1[w1.length - 1].date : null;
    return k;
  }

  // ------------------------------------------------------------------ rendering
  function setText(id, s) { const el = $(id); if (el) el.textContent = s; }
  function setParts(id, parts) {
    // parts: strings, or [text, 'b'] for bold, or [text, 'up'|'down'] for a colored delta
    const el = $(id); if (!el) return;
    el.replaceChildren();
    for (const p of parts) {
      if (typeof p === 'string') el.appendChild(document.createTextNode(p));
      else { const t = document.createElement(p[1] === 'b' ? 'b' : 'span'); if (p[1] !== 'b') t.className = p[1] === 'up' ? 'yf-up' : p[1] === 'down' ? 'yf-down' : ''; t.textContent = p[0]; el.appendChild(t); }
    }
  }
  const delta = (a, b) => (b ? (a - b) / b : null);
  const deltaPart = (a, b) => { const d = delta(a, b); if (d == null) return ['—', '']; const r = Math.round(d * 100); return [H.signedPct(d), r > 0 ? 'up' : r < 0 ? 'down' : '']; };
  const ethUsd = (eth, usd) => H.eth(eth) + (usd ? ' (' + H.usd(usd) + ')' : '');

  function renderStatus() {
    const s = app.status, el = $('status');
    const fmtUtc = (ts) => { const d = new Date(ts * 1000); return H.day(d.toISOString()) + ', ' + d.toISOString().slice(11, 16) + ' UTC'; };
    const at = s.checkedAt ? s.checkedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    let t;
    if (s.mode === 'loading') t = 'Loading the snapshot and reading new blocks from Robinhood Chain…';
    else if (s.mode === 'live') t = `Live from Robinhood Chain up to block ${H.int(s.block)} (${fmtUtc(s.ts)}), checked at ${at} your time and again every 15 minutes.`;
    else if (s.mode === 'stale') t = `Live from Robinhood Chain up to block ${H.int(s.block)} (${fmtUtc(s.ts)}); the check at ${at} failed${s.error ? ' (' + s.error + ')' : ''}, trying again every 15 minutes.`;
    else t = `Robinhood Chain could not be reached at ${at}${s.error ? ' (' + s.error + ')' : ''}, so this is the saved snapshot up to ${app.snap ? fmtUtc(app.snap.chain.end_ts) : '—'}. Trying again every 15 minutes.`;
    if (app.market && app.market.dexError && s.mode !== 'loading') t += ' DexScreener did not answer, so the price is the last on-chain trade.';
    el.textContent = t;
    el.classList.toggle('is-error', s.mode === 'snapshot' || s.mode === 'stale');
  }

  function renderKpis(k) {
    setParts('lede', [
      'Since seed packs went on sale on Nov 20, players have spent ', [ethUsd(k.packs, k.packs_usd), 'b'], ' on packs and got ',
      [H.pct(k.payout / k.packs), 'b'], ' of it back by selling crops. The game has collected ', [ethUsd(k.fees, k.fees_usd), 'b'],
      ' in fees. ', [H.pct(k.to_coop / k.fees), 'b'], ' of that goes to the Farmers Co-op, which spends it on $YIELD every day; the team’s cut is ',
      [H.eth(k.to_team), 'b'], '. The team’s big money came from the October deed sale: ', [ethUsd(k.deed_sale, k.deed_sale_usd), 'b'],
      ', and ', [H.eth(k.coop_seed), 'b'], ' of it went back into the Co-op as its launch seed.'
    ]);
    setText('k-packs', H.eth(k.packs));
    setText('k-packs-sub', `${H.usd(k.packs_usd)} at the time · ${H.int(k.packs_qty)} packs · ${H.int(k.players)} wallets`);
    setText('k-payout', H.eth(k.payout));
    setText('k-payout-sub', `${H.pct(k.payout / k.packs)} of pack spending: ${H.eth(k.broker)} from the Broker in ETH, ${H.eth(k.farmer)} from the Farmer in $YIELD. Co-op Dues took ${H.pct(k.dues / k.packs, 1)}; the rest backs seeds and crops not sold yet.`);
    setText('k-fees', H.eth(k.fees));
    setText('k-fees-sub', `${H.usd(k.fees_usd)} · Co-op Dues ${H.eth(k.dues, false)}, $YIELD taxes ${H.eth(k.tax, false)}, royalties ${H.eth(k.roy, false)}, pigs and Fert Decks ${H.eth(k.items, false)} ETH`);
    setText('k-team', H.eth(k.to_team));
    setText('k-team-sub', `${H.pct(k.to_team / k.fees, 1)} of fees (${H.usd(k.to_team_usd)}). Separately, the October deed sale raised ${H.eth(k.deed_sale)} (${H.usd(k.deed_sale_usd)}); ${H.eth(k.coop_seed)} of it seeded the Co-op.`);
    setText('k-coop', H.eth(k.buyback));
    setText('k-coop-sub', `${H.tokens(k.buyback_yield)} $YIELD bought · ${H.eth(k.vault)} still in the Co-op, spent at ${H.pct(n(k.release) / 10000, 1)} a day (about ${H.eth(k.coop_daily)})`);
    const mk = app.market || {};
    setText('k-price', H.price(k.price_usd));
    const bits = [`FDV ${H.usd(k.fdv)}`];
    if (mk.change_24h != null && isFinite(mk.change_24h)) bits.push(`24h ${mk.change_24h > 0 ? '+' : ''}${mk.change_24h.toFixed(1)}%`);
    if (mk.liquidity_usd) bits.push(`liquidity ${H.usd(mk.liquidity_usd)}`);
    if (mk.volume_24h_usd) bits.push(`24h volume ${H.usd(mk.volume_24h_usd)}`);
    setText('k-price-sub', bits.join(' · '));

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
    setText('h-week', 'Last 7 full days' + (k.week_from ? ': ' + H.day(k.week_from) + '–' + H.day(k.week_to) : ''));
    item('Spent on packs', H.eth(w.packs), deltaPart(w.packs, p.packs));
    item('Paid back for crops', H.eth(w.payout), deltaPart(w.payout, p.payout));
    item('Fees collected', H.eth(w.fees), deltaPart(w.fees, p.fees));
    item('Co-op buybacks', H.eth(w.buyback), deltaPart(w.buyback, p.buyback));
    item('Paying wallets per day', H.int(w.players), deltaPart(w.players, p.players));
    item('New wallets', H.int(w.newp), deltaPart(w.newp, p.newp));
    item('Net ETH into $YIELD', H.eth(w.net), null);
    item('Traders’ sells', H.eth(w.sells), deltaPart(w.sells, p.sells));
  }

  function from(rows, date, key) {
    const start = rows.findIndex((r) => r.date >= date && (!key || n(r[key]) > 0));
    return start < 0 ? [] : rows.slice(start);
  }
  const tipDay = (r) => H.dayY(r.date) + (r.partial ? ' (today, so far)' : '');

  function renderRevenue(k) {
    const rows = from(k.rows, '2026-10-01', 'fee_total');
    const series = [
      { key: 'fee_dues', name: 'Co-op Dues', color: C.s1 }, { key: 'fee_tax', name: '$YIELD taxes', color: C.s2 },
      { key: 'fee_roy', name: 'Royalties', color: C.s3 }, { key: 'fee_items', name: 'Pigs and Fert Decks', color: C.s4 }
    ];
    H.bars($('c-fees'), {
      rows, x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, aria: 'Daily fees in ETH by source',
      tipTitle: tipDay,
      tipRows: (r) => [...series.map((s) => [s.color, H.eth(r[s.key]), s.name]), [null, H.eth(r.fee_total), 'total'], [null, H.usd(r.fee_total * n(r.eth_usd)), 'in dollars']]
    });
    const top = k.complete.reduce((a, r) => (n(r.fee_total) > n(a && a.fee_total) ? r : a), null);
    setParts('n-fees', [
      'ETH per UTC day; today is drawn lighter because it is not over. The busiest day was ', [top ? H.day(top.date) : '—', 'b'], ' with ', [top ? H.eth(top.fee_total) : '—', 'b'],
      '. Co-op Dues were cut on Dec 11 (Farmer 6% → 3%, Broker 8% → 6%); before launch the only fees were Fert Decks, pigs and deed royalties.'
    ]);
    H.table($('t-fees'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [
        { key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'fee_dues', label: 'Co-op Dues', fmt: H.ethCol }, { key: 'fee_tax', label: '$YIELD taxes', fmt: H.ethCol },
        { key: 'fee_roy', label: 'Royalties', fmt: H.ethCol }, { key: 'fee_items', label: 'Pigs, Fert Decks', fmt: H.ethCol },
        { key: 'fee_total', label: 'Total ETH', fmt: H.ethCol }, { key: 'fee_total', label: 'Total $', fmt: (v, r) => H.usd(v * n(r.eth_usd)) }
      ]
    });

    const parts = [
      { name: 'Farmers Co-op', value: k.to_coop, usd: k.to_coop_usd, color: C.s1, how: 'Co-op Dues, pig fees, 55% of base taxes, all extra sell tax, 2.25 of the 5% royalty' },
      { name: 'Deed holders’ Root Cellars', value: k.to_deeds, usd: k.to_deeds_usd, color: C.s2, how: 'Fert Decks, 35% of base taxes, 2.25 of the 5% royalty, 40% of the launch tax' },
      { name: 'Co-op Safe', value: k.to_safe, usd: k.to_safe_usd, color: C.s3, how: '60% of the launch tax, kept for the Co-op' },
      { name: 'Team', value: k.to_team, usd: k.to_team_usd, color: C.s4, dark: true, how: '10% of base taxes, 0.5 of the 5% royalty, the first 223 pig fees' }
    ];
    H.segbar($('c-dest'), { parts, fmt: (v) => H.eth(v), aria: 'Share of all fees by destination' });
    H.table($('t-dest'), {
      rows: [...parts, { name: 'Total', value: k.fees, usd: k.fees_usd, how: '', _class: 'yf-total' }],
      columns: [
        { key: 'name', label: 'Goes to' }, { key: 'value', label: 'ETH', fmt: H.ethCol }, { key: 'usd', label: '$', fmt: (v) => H.usd(v) },
        { key: 'value', label: 'Share', fmt: (v) => H.pct(v / k.fees, 1) }, { key: 'how', label: 'From', wrap: true }
      ]
    });
    setParts('n-dest', [
      'The Root Cellars are ETH held for deed holders and paid out only when a staked deed is burned (',
      [H.eth(k.rows.reduce((a, r) => a + n(r.deed_burn_eth), 0)), 'b'], ' so far). The Co-op Safe got the whole launch tax and passed 40% of it on to the Root Cellars.'
    ]);

    const st = app.state;
    const pct = (b) => { if (b == null) return '—'; let s = (b / 100).toFixed(2); s = s.replace(/0+$/, '').replace(/\.$/, ''); return s + '%'; };
    H.table($('t-schedule'), {
      rows: [
        { fee: 'Co-op Dues, crops sold to the Farmer (paid in $YIELD)', now: pct(st.farmer_fee_bps), before: '6% until Dec 11', to: 'Farmers Co-op' },
        { fee: 'Co-op Dues, crops sold to the Broker (paid in ETH)', now: pct(st.broker_fee_bps), before: '8% until Dec 11', to: 'Farmers Co-op' },
        { fee: '$YIELD buy tax', now: pct(st.buy_tax_bps), before: 'launch tax 90% → 2% in the first 6 hours (60% Co-op Safe, 40% deeds)', to: '55% Co-op, 35% deeds, 10% team' },
        { fee: '$YIELD sell tax', now: pct(st.sell_tax_bps) + ' base, ' + pct(st.sell_tax_now_bps) + ' right now', before: `rises to ${pct(st.max_sell_tax_bps)} during heavy selling`, to: 'base like the buy tax; the extra 100% Co-op' },
        { fee: 'Truffle Pig (one-off, per plot)', now: H.eth(st.pig_fee_eth), before: 'free until Nov 27; the first 223 went to the team wallet', to: 'Farmers Co-op' },
        { fee: 'Fert Deck (per deed)', now: '0.01 ETH', before: '', to: 'Root Cellars' },
        { fee: 'Royalty on deed and item sales', now: '5%', before: '', to: '2.25% Co-op, 2.25% deeds, 0.5% team' },
        { fee: 'Manual Co-op Rewards claim', now: '10% of the $YIELD', before: 'claims are automatic and free since Dec 11', to: '5% next day’s rewards, 5% the Silo' },
        { fee: 'Seed packs', now: '0.005–0.25 ETH', before: 'average pack worth 99.5% of its price until Dec 11, 100% after', to: 'stay in The Cornhub to pay for crops' },
        { fee: 'Farmers Co-op daily spend', now: pct(st.coop_release_bps) + ' of its fund', before: '3% at launch, 4% from Dec 4', to: '70% Truffle Pool, 30% staked deeds (in $YIELD)' }
      ],
      columns: [{ key: 'fee', label: 'What', wrap: true }, { key: 'now', label: 'Now' }, { key: 'before', label: 'Before / limits', wrap: true }, { key: 'to', label: 'Goes to', wrap: true }]
    });
  }

  function renderFlows(k) {
    const rows = from(k.rows, LAUNCH);
    const series = [
      { key: 'buy_eth_farmer', name: 'Farmer buys', color: C.s1 }, { key: 'buy_eth_coop', name: 'Co-op buys', color: C.s2 },
      { key: 'buy_eth_traders', name: 'Trader buys', color: C.s3 }, { key: 'sell_eth_traders', name: 'Trader sells', color: C.s3, neg: true }
    ];
    H.bars($('c-flow'), {
      rows, x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, height: 300, aria: 'ETH into and out of the YIELD pool per day',
      tipTitle: tipDay,
      tipRows: (r) => [...series.map((s) => [s.color, (s.neg ? '−' : '') + H.eth(r[s.key]), s.name]), [null, (r.net_flow > 0 ? '+' : '') + H.eth(r.net_flow), 'net into $YIELD']]
    });
    setParts('n-flow-lede', [
      'Since trading opened on Dec 2, ', [H.eth(k.buys), 'b'], ' went into $YIELD and ', [H.eth(k.sell_traders), 'b'], ' came out. ',
      [H.pct(k.game_share), 'b'], ' of all buying was the game itself: the Farmer buying $YIELD to pay for crops (', H.eth(k.buy_farmer),
      ') and the Co-op’s buybacks (', H.eth(k.buy_coop), '). Everyone else bought only ', [H.eth(k.buy_traders), 'b'], '. Net, ',
      [(k.net_flow > 0 ? '+' : '') + H.eth(k.net_flow), 'b'], ' has stayed in the pool.'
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
      rows: cumRows, x: 'date', series: [{ key: 'cum_net', name: 'Net ETH in $YIELD', color: C.s1 }], yFmt: H.ethAxis, xFmt: H.day,
      aria: 'Running total of net ETH into YIELD since launch', endLabel: (s, rs) => H.eth(rs[rs.length - 1].cum_net),
      tipTitle: tipDay, tipRows: (r) => [[C.s1, H.eth(r.cum_net), 'net since launch'], [null, (r.net_flow > 0 ? '+' : '') + H.eth(r.net_flow), 'that day']]
    });
    H.table($('t-cum'), {
      rows: [...cumRows].reverse(),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'net_flow', label: 'Net that day', fmt: (v) => (v > 0 ? '+' : '') + H.ethCol(v) }, { key: 'cum_net', label: 'Running total', fmt: H.ethCol }]
    });
    const buyerParts = [
      { name: 'Farmer', value: k.buy_farmer, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_farmer), 0), color: C.s1 },
      { name: 'Farmers Co-op', value: k.buy_coop, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_coop), 0), color: C.s2 },
      { name: 'Traders', value: k.buy_traders, yld: k.rows.reduce((a, r) => a + n(r.buy_yield_traders), 0), color: C.s3 }
    ];
    H.segbar($('c-buyers'), { parts: buyerParts, fmt: (v) => H.eth(v), aria: 'Share of all ETH spent buying YIELD, by buyer' });
    const sold = k.rows.reduce((a, r) => a + n(r.sell_yield_traders), 0);
    H.table($('t-buyers'), {
      rows: [...buyerParts, { name: 'Traders sold', value: -k.sell_traders, yld: -sold, _class: '' }, { name: 'Net', value: k.net_flow, yld: buyerParts.reduce((a, p) => a + p.yld, 0) - sold, _class: 'yf-total' }],
      columns: [{ key: 'name', label: 'Buyer' }, { key: 'value', label: 'ETH', fmt: H.ethCol }, { key: 'value', label: 'Share of buys', fmt: (v, r) => (r.color ? H.pct(v / k.buys, 1) : '') },
        { key: 'yld', label: '$YIELD', fmt: H.tokens }, { key: 'yld', label: 'Avg price', fmt: (v, r) => (v && r.value && r._class !== 'yf-total' ? (Math.abs(r.value) / Math.abs(v)).toPrecision(3) + ' ETH' : '') }]
    });

    H.lines($('c-price'), {
      rows, x: 'date', series: [{ key: 'price_usd', name: '$YIELD price', color: C.s1 }], yFmt: (v) => '$' + d3.format('.3~f')(v), xFmt: H.day,
      aria: 'YIELD price in dollars at the end of each day', endLabel: (s, rs) => H.price(rs[rs.length - 1].price_usd),
      tipTitle: tipDay, tipRows: (r) => [[C.s1, H.price(r.price_usd), 'per $YIELD'], [null, r.price_eth ? r.price_eth.toPrecision(3) + ' ETH' : '—', 'in ETH'], [null, H.usd(r.price_usd * (app.state.yield_supply || 1e8)), 'FDV']]
    });
    H.table($('t-price'), {
      rows: [...rows].reverse(),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (now)' : '') }, { key: 'price_usd', label: 'Price $', fmt: H.price },
        { key: 'price_eth', label: 'Price in ETH', fmt: (v) => (v ? v.toPrecision(3) : '—') }, { key: 'eth_usd', label: 'ETH $', fmt: (v) => H.usd(v) }]
    });

    const st = app.state, mk = app.market || {};
    const supply = st.yield_supply || 1e8;
    const pool = mk.liquidity_yield || st.pool_yield;
    const holders = [
      { who: 'Uniswap pool (unsold, started with 80M)', amt: pool },
      { who: 'Truffle Pool (truffle rewards waiting)', amt: st.truffle_yield },
      { who: 'Team wallet (exactly 10M: the Treasury allocation in the docs)', amt: st.team_yield },
      { who: 'Deed staking (Co-op Rewards and Silo)', amt: st.staking_yield }
    ];
    const known = holders.reduce((a, h) => a + n(h.amt), 0);
    holders.push({ who: 'Players, traders and everyone else', amt: supply - known, _class: '' });
    holders.push({ who: 'Total supply', amt: supply, _class: 'yf-total' });
    H.table($('t-supply'), { rows: holders, columns: [{ key: 'who', label: 'Held by', wrap: true }, { key: 'amt', label: '$YIELD', fmt: H.tokens }, { key: 'amt', label: 'Share', fmt: (v) => H.pct(v / supply, 1) }] });
    setParts('n-supply', ['Balances read from the token contract; the pool figure is from DexScreener. The game has paid farmers ',
      [H.tokens(k.rows.reduce((a, r) => a + n(r.farmer_yield), 0)), 'b'], ' $YIELD for crops so far, more than the whole supply, because most of it was sold back into the pool and bought again.']);
  }

  function renderSpending(k) {
    const rows = from(k.rows, PACKS_START);
    const series = TIERS.map((t, i) => ({ key: 'packs_eth_' + t, name: TIER_NAMES[i], color: C.t[i] }));
    H.bars($('c-packs'), {
      rows, x: 'date', series, yFmt: H.ethAxis, xFmt: H.day, partial: (r) => r.partial, aria: 'ETH spent on seed packs per day by pack',
      tipTitle: tipDay,
      tipRows: (r) => [...[...series].reverse().map((s) => [s.color, H.eth(r[s.key]), s.name]), [null, H.eth(r.packs_eth), 'total'], [null, H.int(r.packs_qty), 'packs'], [null, H.int(r.pack_buyers), 'buyers']]
    });
    const tierTot = TIERS.map((t) => k.rows.reduce((a, r) => a + n(r['packs_eth_' + t]), 0));
    const big = d3.maxIndex(tierTot);
    setParts('n-packs', ['ETH per UTC day. ', [TIER_NAMES[big], 'b'], ' packs take the most money: ', [H.pct(tierTot[big] / k.packs), 'b'],
      ' of all pack spending. Nov 27 and Dec 1–2 were the pre-launch and launch rushes. Average spend per wallet: ', [H.eth(k.packs / (k.players || 1)), 'b'], '.']);
    H.table($('t-packs'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        ...TIERS.map((t, i) => ({ key: 'packs_eth_' + t, label: TIER_NAMES[i], fmt: H.ethCol })),
        { key: 'packs_eth', label: 'Total ETH', fmt: H.ethCol }, { key: 'packs_qty', label: 'Packs', fmt: H.int }, { key: 'pack_buyers', label: 'Buyers', fmt: H.int }]
    });

    const done = rows.filter((r) => !r.partial);
    H.lines($('c-payout'), {
      rows: done, x: 'date', series: [{ key: 'packs_eth', name: 'Spent on packs', color: C.s1 }, { key: 'payout', name: 'Paid back for crops', color: C.s2 }],
      yFmt: H.ethAxis, xFmt: H.day, aria: 'Pack spending and crop payouts per day', tipTitle: tipDay,
      tipRows: (r) => [[C.s1, H.eth(r.packs_eth), 'spent on packs'], [C.s2, H.eth(r.payout), 'paid back'], [null, H.eth(r.broker_paid), 'of it Broker ETH'], [null, H.eth(r.farmer_eth), 'of it Farmer $YIELD'], [null, H.eth(r.fee_dues), 'Co-op Dues kept']]
    });
    H.table($('t-payout'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') },
        { key: 'packs_eth', label: 'Packs', fmt: H.ethCol }, { key: 'broker_paid', label: 'Broker ETH', fmt: H.ethCol },
        { key: 'farmer_eth', label: 'Farmer $YIELD (ETH)', fmt: H.ethCol }, { key: 'payout', label: 'Paid back', fmt: H.ethCol },
        { key: 'fee_dues', label: 'Dues kept', fmt: H.ethCol }]
    });
    H.bars($('c-players'), {
      rows, x: 'date', series: [{ key: 'returning', name: 'Returning', color: C.s1 }, { key: 'players_new', name: 'New', color: C.s2 }],
      yFmt: (v) => d3.format(',')(v), xFmt: H.day, partial: (r) => r.partial, aria: 'Paying wallets per day', tipTitle: tipDay,
      tipRows: (r) => [[C.s1, H.int(r.returning), 'returning'], [C.s2, H.int(r.players_new), 'new'], [null, H.int(r.players_active), 'total'], [null, H.int(r.pack_buyers), 'bought packs']]
    });
    H.table($('t-players'), {
      rows: [...rows].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'players_active', label: 'Paying wallets', fmt: H.int },
        { key: 'players_new', label: 'New', fmt: H.int }, { key: 'pack_buyers', label: 'Bought packs', fmt: H.int }, { key: 'pigs_n', label: 'Pigs bought', fmt: H.int }]
    });
  }

  function renderCoop(k) {
    const rows = from(k.rows, '2026-11-25', 'to_coop').filter((r) => !r.partial);
    H.lines($('c-coop'), {
      rows, x: 'date', series: [{ key: 'to_coop', name: 'Money in', color: C.s1 }, { key: 'buyback_eth', name: 'Spent on buybacks', color: C.s2 }],
      yFmt: H.ethAxis, xFmt: H.day, aria: 'Money into the Farmers Co-op and ETH spent on buybacks per day', tipTitle: tipDay,
      tipRows: (r) => [[C.s1, H.eth(r.to_coop), 'money in'], [C.s2, H.eth(r.buyback_eth), 'spent on buybacks'], [null, H.tokens(r.buyback_yield), '$YIELD bought'],
        [null, H.eth(r.dues_coop), 'of the money in: dues'], [null, H.eth(n(r.split_coop) + n(r.fwd_surge)), 'taxes'], [null, H.eth(r.roy_coop), 'royalties'], [null, H.eth(r.pigfee_coop), 'pigs']]
    });
    setParts('n-coop', [
      'Full UTC days. Besides the money shown, the Co-op got ', [H.eth(k.coop_seed), 'b'], ' as a plain transfer with no event: the launch seed (the docs promise $550K in total, $300K on day one). It now holds ',
      [H.eth(k.vault), 'b'], ' and spends ', [H.pct(n(k.release) / 10000, 1), 'b'], ' of it a day in small buys; 70% of the $YIELD goes to the Truffle Pool and 30% to staked deeds. It has bought ',
      [H.tokens(k.buyback_yield), 'b'], ' $YIELD for ', [H.eth(k.buyback), 'b'], ' so far.'
    ]);
    H.table($('t-coop'), {
      rows: [...from(k.rows, '2026-11-25', 'to_coop')].reverse().map((r) => Object.assign({ _class: r.partial ? 'yf-partial' : '' }, r)),
      columns: [{ key: 'date', label: 'Day', fmt: (v, r) => H.dayY(v) + (r.partial ? ' (so far)' : '') }, { key: 'to_coop', label: 'Money in', fmt: H.ethCol },
        { key: 'dues_coop', label: 'Dues', fmt: H.ethCol }, { key: 'fwd_surge', label: 'Extra sell tax', fmt: H.ethCol },
        { key: 'split_coop', label: 'Base tax share', fmt: H.ethCol }, { key: 'roy_coop', label: 'Royalties', fmt: H.ethCol },
        { key: 'buyback_eth', label: 'Buybacks ETH', fmt: H.ethCol }, { key: 'buyback_yield', label: '$YIELD bought', fmt: H.tokens }]
    });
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
    H.table($('t-timeline'), { rows: events, columns: [{ key: 'date', label: 'Day', fmt: H.dayY }, { key: 'what', label: 'What happened', wrap: true }, { key: 'source', label: 'Source', left: true }] });
    H.table($('t-contracts'), {
      rows: app.snap.contracts,
      columns: [{ key: 'name', label: 'Contract' }, { key: 'role', label: 'What it does', wrap: true },
        { key: 'address', label: 'Address', fmt: (v) => { const a = H.link(EXPLORER + v, v.slice(0, 6) + '…' + v.slice(-4)); a.title = v; return a; } }]
    });
  }

  function render() {
    if (!app.rows.length) return;
    const k = derive();
    renderStatus();
    renderKpis(k);
    renderRevenue(k);
    renderFlows(k);
    renderSpending(k);
    renderCoop(k);
    renderTables(k);
    $('app').classList.toggle('is-loading', app.status.mode === 'loading');
  }

  async function refresh() {
    if (app.busy) return;
    app.busy = true;
    try {
      const [chain, market] = await Promise.allSettled([app.live.refresh(), YFChain.market(POOL_ID)]);
      if (chain.status === 'fulfilled') {
        app.rows = chain.value.rows;
        Object.assign(app.state, chain.value.state);
        app.status = { mode: 'live', block: chain.value.latestBlock, ts: chain.value.latestTs, checkedAt: new Date() };
      } else {
        console.error('Robinhood Chain live load failed', chain.reason);
        const msg = String((chain.reason && chain.reason.message) || chain.reason || '');
        const wasLive = app.status.mode === 'live' || app.status.mode === 'stale';
        app.status = { mode: wasLive ? 'stale' : 'snapshot', block: app.status.block, ts: app.status.ts, checkedAt: new Date(), error: msg.slice(0, 120) };
      }
      if (market.status === 'fulfilled') app.market = market.value;
      render();
    } finally {
      app.busy = false;
    }
  }

  async function boot() {
    try {
      const [daily, chain, players, state, params, contracts, events] = await Promise.all(
        ['daily', 'chain', 'players', 'state', 'params', 'contracts', 'events'].map((f) => loadJson('data/' + f + '.json')));
      app.snap = { daily: daily.rows, chain, players: players.rows, state: state.rows[0], params: params.rows, contracts: contracts.rows, events: events.rows, meta: daily.meta };
      app.rows = daily.rows.map((r) => Object.assign({}, r));
      app.state = Object.assign({}, state.rows[0]);
      render();
      app.live = YFChain.create(app.snap);
      await refresh();
    } catch (e) {
      console.error(e);
      const el = $('status'); el.textContent = 'Could not load the data files: ' + e.message; el.classList.add('is-error');
      return;
    }
    setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && app.status.checkedAt && Date.now() - app.status.checkedAt.getTime() > REFRESH_MS) refresh();
    });
    let timer;
    window.addEventListener('resize', () => { clearTimeout(timer); timer = setTimeout(render, 150); });
  }
  document.addEventListener('DOMContentLoaded', boot);
  window.YFApp = app;
})();
