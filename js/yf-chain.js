// Live data for the Yield Fields page, read straight from Robinhood Chain in the browser.
//
// data/ holds a snapshot built by scripts/build_data.py (every few hours by the GitHub Action).
// This file reads every game event that happened after the snapshot's last block through the public
// Robinhood Chain RPC, decodes it exactly like the Python builder does, and adds it to the daily rows.
// It also reads current balances and settings from the contracts, the pool price and liquidity from
// DexScreener, and the current ETH price from DefiLlama.
(function () {
  const TIMEOUT_MS = 40000;
  // The public RPC limits how often it can be asked, and its "too many requests" answer carries a broken
  // CORS header, so the browser only sees a failed request. Both cases mean the same: wait and ask again.
  const WAITS = [1000, 2000, 4000, 8000, 15000, 20000, 30000];
  const SPAN = 400000;  // blocks per question, about 13 hours; all sources go into one request
  const DEX = 'https://api.dexscreener.com/latest/dex/pairs/robinhood/';
  const ETH_PRICE = 'https://coins.llama.fi/prices/current/coingecko:ethereum';
  const PACKS = ['bronze', 'silver', 'gold', 'platinum', 'diamond'];
  const SEL = {
    balanceOf: '0x70a08231', farmerFeeBps: '0xc582c6f7', marketFeeBps: '0x3f5c3e87', sellTaxBps: '0xcffd129c',
    releaseRateBps: '0x174cf404', totalSupply: '0x18160ddd', fees: '0x9af1d35a', trufflePigFee: '0x7a9f9546'
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (n) => '0x' + n.toString(16);

  async function fetchJson(url, opts) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, Object.assign({ signal: ctl.signal, cache: 'no-store' }, opts || {}));
      if (!res.ok) {
        const e = new Error(url.split('?')[0] + ': HTTP ' + res.status);
        e.final = res.status >= 400 && res.status < 500 && ![408, 425, 429].includes(res.status);
        throw e;
      }
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // calls: [[method, params], ...] sent as one request; answers come back in the same order as {result} or {error}
  function makeRpc(url) {
    return async function ask(calls) {
      const body = JSON.stringify(calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params })));
      for (let attempt = 0; ; attempt++) {
        try {
          const out = await fetchJson(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
          if (!Array.isArray(out)) throw new Error((out && out.error && out.error.message) || 'unexpected answer');
          const byId = new Map(out.map((r) => [r.id, r]));
          return calls.map((_, i) => byId.get(i + 1) || { error: { message: 'no answer' } });
        } catch (e) {
          if (e.final || attempt >= WAITS.length) throw e;
          await sleep(WAITS[attempt] * (0.8 + Math.random() * 0.4));
        }
      }
    };
  }

  // every log of every source in [fb, tb]; halves a range when the RPC says it is too big
  async function readLogs(ask, sources, fb, tb) {
    const out = {};
    for (const s of sources) out[s.name] = [];
    const todo = [];
    for (let a = fb; a <= tb; a += SPAN) for (const s of sources) todo.push({ s, a, b: Math.min(tb, a + SPAN - 1), tries: 0 });
    while (todo.length) {
      const now = todo.splice(0, sources.length);
      const res = await ask(now.map(({ s, a, b }) => ['eth_getLogs', [{ address: s.address, topics: s.topics, fromBlock: hex(a), toBlock: hex(b) }]]));
      let pause = false;
      now.forEach((job, i) => {
        if (Array.isArray(res[i].result)) { for (const l of res[i].result) out[job.s.name].push(l); return; }
        const err = res[i].error || {}, msg = String(err.message || 'no answer');
        if (err.code !== 429 && job.b > job.a && /exceeds|narrow|range|too (many|large|big)|timed out/i.test(msg)) {
          const mid = Math.floor((job.a + job.b) / 2);
          todo.push(Object.assign({}, job, { b: mid }), Object.assign({}, job, { a: mid + 1 }));
        } else if (++job.tries < 5) { todo.push(job); pause = true; } else throw new Error(job.s.name + ' logs: ' + msg);
      });
      if (pause) await sleep(3000);
    }
    for (const k of Object.keys(out)) out[k].sort((x, y) => (parseInt(x.blockNumber, 16) - parseInt(y.blockNumber, 16)) || (parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16)));
    return out;
  }

  // ---------------------------------------------------------------- decoding (mirrors scripts/build_data.py)
  const W = (log) => { const d = log.data.slice(2); const o = []; for (let i = 0; i < d.length; i += 64) o.push(BigInt('0x' + d.slice(i, i + 64))); return o; };
  const signed = (v) => (v >= (1n << 255n) ? v - (1n << 256n) : v);
  const E = (v) => Number(v) / 1e18;
  const addr = (topic) => ('0x' + topic.slice(-40)).toLowerCase();
  const label = (topic) => { let s = ''; for (let i = 2; i < topic.length; i += 2) { const c = parseInt(topic.slice(i, i + 2), 16); if (!c) break; s += String.fromCharCode(c); } return s; };

  const NUM_COLS = ['packs_eth', 'packs_qty', 'pigs_n', 'pigs_eth', 'fertdecks_n', 'fertdecks_eth',
    'broker_n', 'broker_value', 'broker_paid', 'broker_fee', 'farmer_n', 'farmer_value', 'farmer_eth', 'farmer_fee', 'farmer_yield',
    'dues_coop', 'dues_team', 'pigfee_coop', 'pigfee_team',
    'buy_eth_farmer', 'buy_eth_coop', 'buy_eth_traders', 'sell_eth_traders', 'buy_yield_farmer', 'buy_yield_coop', 'buy_yield_traders',
    'sell_yield_traders', 'trader_buys_n', 'trader_sells_n', 'tax_buy', 'tax_sell', 'fwd_base', 'fwd_surge', 'fwd_launch',
    'split_team', 'split_coop', 'split_deeds', 'roy_team', 'roy_coop', 'roy_deeds', 'safe_to_deeds', 'safe_other_out',
    'buyback_n', 'buyback_eth', 'buyback_reward', 'buyback_yield', 'coop_to_truffles', 'coop_to_deeds', 'backing_players',
    'deed_burns', 'deed_burn_eth', 'windfall_yield', 'coop_claimed_yield', 'claim_fees_yield', 'truffle_claimed_yield',
    'deeds_staked', 'deeds_unstaked', 'mint_qty', 'mint_paid', 'cornhub_funded', 'cornhub_withdrawn', 'items_usdg', 'market_usdg'];
  for (const t of PACKS) NUM_COLS.push('packs_eth_' + t, 'packs_qty_' + t);

  // ---------------------------------------------------------------- the live state
  // snap: {daily, chain, players}; keeps its own copy and adds new blocks on every refresh
  function create(snap) {
    const chain = snap.chain;
    const A = chain.addresses, T = chain.topics;
    const ask = makeRpc(chain.rpc);
    const rows = snap.daily.map((r) => Object.assign({}, r));
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const known = new Map(snap.players.map((p) => [p.address, p.first]));
    const dayStarts = new Map([[chain.last_day, chain.last_day_start_block]]);
    let endBlock = chain.end_block, endTs = chain.end_ts;
    let feeDest = chain.fee_destination;
    const lastSets = { date: chain.last_day, players: new Set(chain.last_day_players), buyers: new Set(chain.last_day_buyers) };
    const blockTs = async (blocks) => {
      const res = await ask(blocks.map((b) => ['eth_getBlockByNumber', [hex(b), false]]));
      return res.map((r) => { if (!r.result) throw new Error('block time: ' + ((r.error && r.error.message) || 'no answer')); return parseInt(r.result.timestamp, 16); });
    };
    // first block at or after time t, between lo (earlier than t) and hi (not earlier): asks for about twenty
    // blocks around the best guess at once and zooms in, which takes two or three requests
    async function firstBlockAt(t, lo, tlo, hi, thi) {
      while (hi - lo > 1) {
        const guess = lo + Math.round((t - tlo) / Math.max(1, thi - tlo) * (hi - lo));
        const probes = new Set();
        for (let d = 1; d < hi - lo; d *= 4) probes.add(guess - d).add(guess + d);
        const list = [...probes.add(guess)].filter((x) => x > lo && x < hi).sort((x, y) => x - y);
        if (!list.length) list.push(Math.floor((lo + hi) / 2));
        const times = await blockTs(list);
        for (let i = 0; i < list.length; i++) {
          if (times[i] < t) { lo = list[i]; tlo = times[i]; } else { hi = list[i]; thi = times[i]; break; }
        }
      }
      return hi;
    }
    function rowFor(date) {
      let r = byDate.get(date);
      if (!r) {
        const prev = rows[rows.length - 1];
        r = { date, price_eth: prev ? prev.price_eth : null, eth_usd: prev ? prev.eth_usd : null, players_active: 0, players_new: 0, pack_buyers: 0 };
        for (const c of NUM_COLS) r[c] = 0;
        rows.push(r); byDate.set(date, r);
      }
      return r;
    }

    // balances and settings, read in the same request as the newest block
    const pad = (a) => a.slice(2).padStart(64, '0');
    const balance = (a) => ['eth_getBalance', [a, 'latest']];
    const read = (to, sel, arg) => ['eth_call', [{ to, data: sel + (arg ? pad(arg) : '') }, 'latest']];
    const word = (v, i) => { const h = v && v.length > 2 ? v.slice(2) : ''; const w = h.length <= 64 ? (i ? '' : h) : h.slice(i * 64, i * 64 + 64); return w ? BigInt('0x' + w) : null; };
    const STATE = [
      ['cornhub_eth', balance(A.cornhub), E], ['vault_eth', balance(A.vault), E], ['safe_eth', balance(A.safe), E],
      ['staking_eth', balance(A.staking), E], ['team_eth', balance(A.team), E],
      ['team_yield', read(A.yield, SEL.balanceOf, A.team), E], ['safe_yield', read(A.yield, SEL.balanceOf, A.safe), E],
      ['truffle_yield', read(A.yield, SEL.balanceOf, A.truffle), E], ['staking_yield', read(A.yield, SEL.balanceOf, A.staking), E],
      ['pool_yield', read(A.yield, SEL.balanceOf, A.poolmanager), E], ['yield_supply', read(A.yield, SEL.totalSupply), E],
      ['farmer_fee_bps', read(A.cornhub, SEL.farmerFeeBps), Number], ['broker_fee_bps', read(A.cornhub, SEL.marketFeeBps), Number],
      ['pig_fee_eth', read(A.cornhub, SEL.trufflePigFee), E], ['sell_tax_now_bps', read(A.hook, SEL.sellTaxBps), Number],
      ['coop_release_bps', read(A.vault, SEL.releaseRateBps), Number], ['fees', read(A.hook, SEL.fees), null]
    ];

    // reads everything first and only then touches the rows, so a failed read changes nothing
    async function refresh() {
      const first = await ask([['eth_getBlockByNumber', ['latest', false]], ...STATE.map((s) => s[1])]);
      if (!first[0].result) throw new Error('newest block: ' + ((first[0].error && first[0].error.message) || 'no answer'));
      const latest = parseInt(first[0].result.number, 16), latestTs = parseInt(first[0].result.timestamp, 16);
      const state = {};
      STATE.forEach(([key, , f], i) => {
        const v = first[i + 1].result;
        if (key === 'fees') ['buy_tax_bps', 'sell_tax_bps', 'max_sell_tax_bps'].forEach((k, j) => { const w = word(v, j); if (w != null) state[k] = Number(w); });
        else { const w = word(v, 0); if (w != null) state[key] = f(w); }
      });
      let added = 0;
      if (latest > endBlock) {
        // UTC day boundaries between the last known block and now
        let d = new Date(Math.floor(endTs / 86400) * 86400 * 1000), lo = endBlock, tlo = endTs;
        const newStarts = [];
        for (;;) {
          d = new Date(d.getTime() + 86400000);
          const t = d.getTime() / 1000;
          if (t > latestTs) break;
          const b = await firstBlockAt(t, lo, tlo, latest, latestTs);
          newStarts.push([d.toISOString().slice(0, 10), b]); lo = b - 1; tlo = t - 1;
        }
        const fb = endBlock + 1;
        const logs = await readLogs(ask, chain.sources, fb, latest);

        for (const [date, b] of newStarts) dayStarts.set(date, b);
        const bounds = [...dayStarts.entries()].sort((a, b) => a[1] - b[1]);
        const dayOf = (block) => { let k = bounds[0][0]; for (const [date, b] of bounds) { if (block >= b) k = date; else break; } return k; };

        const dayPlayers = new Map(), dayBuyers = new Map();
        const touch = (map, date, a) => { if (!map.has(date)) map.set(date, new Set()); map.get(date).add(a); };
        // CornHub
        for (const l of logs.cornhub || []) {
          const t0 = l.topics[0], b = parseInt(l.blockNumber, 16), date = dayOf(b), r = rowFor(date), w = W(l);
          if (t0 === T.FeeDestinationSet) { feeDest = addr(l.topics[1]); continue; }
          const toCoop = feeDest === A.vault;
          if (t0 === T.PacksPurchased) {
            const buyer = addr(l.topics[1]), pid = Number(BigInt(l.topics[2]));
            const qty = Number(w[0]), paid = E(w[1]);
            r.packs_eth += paid; r.packs_qty += qty;
            if (pid >= 0 && pid < PACKS.length) { r['packs_eth_' + PACKS[pid]] += paid; r['packs_qty_' + PACKS[pid]] += qty; }
            touch(dayBuyers, date, buyer); touch(dayPlayers, date, buyer);
          } else if (t0 === T.TrufflePigBought) {
            const fee = E(w[0]);
            r.pigs_n += 1; r.pigs_eth += fee; r[toCoop ? 'pigfee_coop' : 'pigfee_team'] += fee;
            touch(dayPlayers, date, addr(l.topics[1]));
          } else if (t0 === T.VegetablesSold) {
            const kind = Number(w[0]), value = E(w[1]), fee = E(w[3]);
            if (kind === 1) { r.farmer_n += 1; r.farmer_value += value; r.farmer_fee += fee; r.farmer_eth += value - fee; r.farmer_yield += E(w[2]); }
            else { r.broker_n += 1; r.broker_value += value; r.broker_fee += fee; r.broker_paid += E(w[2]); }
            r[toCoop ? 'dues_coop' : 'dues_team'] += fee;
            touch(dayPlayers, date, addr(l.topics[1]));
          } else if (t0 === T.Funded) r.cornhub_funded += E(w[0]);
          else if (t0 === T.Withdrawn) r.cornhub_withdrawn += E(w[0]);
          added++;
        }
        // $YIELD swaps
        for (const l of logs.swaps || []) {
          const r = rowFor(dayOf(parseInt(l.blockNumber, 16))), w = W(l);
          const sender = addr(l.topics[2]), a0 = signed(w[0]), a1 = signed(w[1]), sqrtp = w[2];
          const who = sender === A.cornhub ? 'farmer' : sender === A.vault ? 'coop' : 'traders';
          if (a0 < 0n) { r['buy_eth_' + who] += E(-a0); r['buy_yield_' + who] += E(a1); if (who === 'traders') r.trader_buys_n += 1; }
          else if (a0 > 0n) { r.sell_eth_traders += E(a0); r.sell_yield_traders += E(-a1); r.trader_sells_n += 1; }
          if (sqrtp > 0n) { const q = 2 ** 96 / Number(sqrtp); r.price_eth = q * q; }
          added++;
        }
        // taxes
        for (const l of logs.hook || []) {
          const r = rowFor(dayOf(parseInt(l.blockNumber, 16))), w = W(l), t0 = l.topics[0];
          if (t0 === T.TaxCollected) r[w[0] ? 'tax_buy' : 'tax_sell'] += E(w[1]);
          else if (t0 === T.TaxesForwarded) {
            const to = addr(l.topics[1]);
            const key = to === A.taxsplit ? 'fwd_base' : to === A.vault ? 'fwd_surge' : to === A.safe ? 'fwd_launch' : null;
            if (key) r[key] += E(w[0]);
          }
        }
        for (const [name, prefix] of [['taxsplit', 'split_'], ['roysplit', 'roy_']]) {
          for (const l of logs[name] || []) {
            if (l.topics[0] !== T.SplitDistributed) continue;
            const key = { TEAM: 'team', BUYBACK_VAULT: 'coop', DEED_BACKING: 'deeds' }[label(l.topics[1])];
            if (key) rowFor(dayOf(parseInt(l.blockNumber, 16)))[prefix + key] += E(W(l)[0]);
          }
        }
        for (const l of logs.safe || []) {
          if (l.topics[0] !== T.SafeMultiSigTransaction) continue;
          const w = W(l), to = '0x' + w[0].toString(16).padStart(40, '0');
          rowFor(dayOf(parseInt(l.blockNumber, 16)))[to === A.staking ? 'safe_to_deeds' : 'safe_other_out'] += E(w[1]);
        }
        // Farmers Co-op
        for (const l of logs.vault || []) {
          const r = rowFor(dayOf(parseInt(l.blockNumber, 16))), w = W(l), t0 = l.topics[0];
          if (t0 === T.Buyback) { r.buyback_n += 1; r.buyback_eth += E(w[0]); r.buyback_reward += E(w[1]); r.buyback_yield += E(w[2]); }
          else if (t0 === T.Distributed) {
            const to = addr(l.topics[1]);
            if (to === A.truffle) r.coop_to_truffles += E(w[0]); else if (to === A.staking) r.coop_to_deeds += E(w[0]);
          }
        }
        // deed staking
        for (const l of logs.staking || []) {
          const r = rowFor(dayOf(parseInt(l.blockNumber, 16))), w = W(l), t0 = l.topics[0];
          if (t0 === T.BackingReceived) {
            const from = addr(l.topics[1]);
            if (from !== A.taxsplit && from !== A.roysplit && from !== A.safe) { r.backing_players += E(w[0]); r.fertdecks_eth += E(w[0]); }
          } else if (t0 === T.DeedStructureBuilt) r.fertdecks_n += 1;
          else if (t0 === T.DeedBurned) { r.deed_burns += 1; r.deed_burn_eth += E(w[0]); }
          else if (t0 === T.JackpotWon) r.windfall_yield += E(w[0]);
          else if (t0 === T.YieldClaimed) { r.coop_claimed_yield += E(w[0]); r.claim_fees_yield += E(w[1]) + E(w[2]); }
          else if (t0 === T.DeedStaked) r.deeds_staked += 1;
          else if (t0 === T.DeedUnstaked) r.deeds_unstaked += 1;
        }
        // 5% on item trades and on the Fertilizer marketplace, paid in USDG to the team wallet
        for (const l of logs.items || []) {
          const usdg = Number(W(l)[0]) / 1e6;
          if (usdg < (chain.max_royalty_usdg || 1000)) rowFor(dayOf(parseInt(l.blockNumber, 16)))[addr(l.topics[1]) === A.market ? 'market_usdg' : 'items_usdg'] += usdg;
        }
        for (const l of logs.truffle || []) {
          if (l.topics[0] === T.TruffleClaimed) rowFor(dayOf(parseInt(l.blockNumber, 16))).truffle_claimed_yield += E(W(l)[0]);
        }
        // unique players: the snapshot's last day keeps its address sets, later days start fresh
        const dates = [...new Set([...dayPlayers.keys(), ...dayBuyers.keys()])].sort();
        for (const date of dates) {
          if (date !== lastSets.date) {
            if (date > lastSets.date) { lastSets.date = date; lastSets.players = new Set(); lastSets.buyers = new Set(); }
            else continue;
          }
          const r = rowFor(date);
          for (const a of dayPlayers.get(date) || []) {
            lastSets.players.add(a);
            if (!known.has(a)) { known.set(a, date); r.players_new += 1; }
          }
          for (const a of dayBuyers.get(date) || []) lastSets.buyers.add(a);
          r.players_active = lastSets.players.size;
          r.pack_buyers = lastSets.buyers.size;
        }
        endBlock = latest; endTs = latestTs;
      }

      return { rows, state, latestBlock: latest, latestTs, added };
    }

    return { refresh, get rows() { return rows; }, get endBlock() { return endBlock; } };
  }

  async function market(poolId) {
    const out = {};
    try {
      const d = await fetchJson(DEX + poolId);
      const p = (d.pairs && d.pairs[0]) || d.pair;
      if (p) Object.assign(out, {
        price_usd: +p.priceUsd, price_eth: +p.priceNative, liquidity_usd: p.liquidity && +p.liquidity.usd,
        liquidity_eth: p.liquidity && +p.liquidity.quote, liquidity_yield: p.liquidity && +p.liquidity.base,
        volume_24h_usd: p.volume && +p.volume.h24, buys_24h: p.txns && p.txns.h24 && p.txns.h24.buys,
        sells_24h: p.txns && p.txns.h24 && p.txns.h24.sells, change_24h: p.priceChange && +p.priceChange.h24, fdv_usd: +p.fdv
      });
    } catch (e) { out.dexError = String(e.message || e); }
    try {
      const d = await fetchJson(ETH_PRICE);
      out.eth_usd = d.coins['coingecko:ethereum'].price;
    } catch (e) { out.priceError = String(e.message || e); }
    return out;
  }

  window.YFChain = { create, market };
})();
