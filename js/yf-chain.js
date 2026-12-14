// Live data for the Yield Fields page, read straight from Robinhood Chain in the browser.
//
// data/ holds a snapshot built by scripts/build_data.py (normally once a day by the GitHub Action).
// This file reads every game event that happened after the snapshot's last block through the public
// Robinhood Chain RPC, decodes it exactly like the Python builder does, and adds it to the daily rows.
// It also reads current balances and settings from the contracts, the pool price and liquidity from
// DexScreener, and the current ETH price from DefiLlama.
(function () {
  const TIMEOUT_MS = 25000;
  const DEX = 'https://api.dexscreener.com/latest/dex/pairs/robinhood/';
  const ETH_PRICE = 'https://coins.llama.fi/prices/current/coingecko:ethereum';
  const PACKS = ['bronze', 'silver', 'gold', 'platinum', 'diamond'];
  const SEL = {
    balanceOf: '0x70a08231', farmerFeeBps: '0xc582c6f7', marketFeeBps: '0x3f5c3e87', sellTaxBps: '0xcffd129c',
    releaseRateBps: '0x174cf404', totalSupply: '0x18160ddd'
  };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const hex = (n) => '0x' + n.toString(16);

  async function fetchJson(url, opts) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(url, Object.assign({ signal: ctl.signal, cache: 'no-store' }, opts || {}));
      if (!res.ok) throw new Error(url.split('?')[0] + ': HTTP ' + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  function makeRpc(url) {
    let id = 0;
    async function call(method, params) {
      for (let attempt = 0; ; attempt++) {
        try {
          const out = await fetchJson(url, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })
          });
          if (out.error) { const e = new Error(method + ': ' + out.error.message); e.rpc = true; throw e; }
          return out.result;
        } catch (e) {
          if (e.rpc || attempt >= 3) throw e;
          await sleep(600 * 2 ** attempt);
        }
      }
    }
    async function batch(calls) {
      try {
        const out = await fetchJson(url, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(calls.map(([method, params], i) => ({ jsonrpc: '2.0', id: i + 1, method, params })))
        });
        if (!Array.isArray(out)) throw new Error('batch not supported');
        const byId = new Map(out.map((r) => [r.id, r]));
        return calls.map((_, i) => { const r = byId.get(i + 1); return r && !r.error ? r.result : null; });
      } catch (e) {
        const res = [];
        for (const [method, params] of calls) { try { res.push(await call(method, params)); } catch (err) { res.push(null); } }
        return res;
      }
    }
    return { call, batch };
  }

  // every log in [fb, tb]; splits the range in two whenever the RPC says it is too big
  async function getLogs(rpc, address, topics, fb, tb) {
    const out = [];
    const todo = [[fb, tb]];
    while (todo.length) {
      const [a, b] = todo.pop();
      try {
        const part = await rpc.call('eth_getLogs', [{ address, topics, fromBlock: hex(a), toBlock: hex(b) }]);
        for (const l of part) out.push(l);
      } catch (e) {
        const m = String(e.message).toLowerCase();
        if (b > a && (m.includes('exceeds limit') || m.includes('narrow') || m.includes('too many') || m.includes('range'))) {
          const mid = Math.floor((a + b) / 2);
          todo.push([mid + 1, b], [a, mid]);
        } else throw e;
      }
    }
    out.sort((x, y) => (parseInt(x.blockNumber, 16) - parseInt(y.blockNumber, 16)) || (parseInt(x.logIndex, 16) - parseInt(y.logIndex, 16)));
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
    'deeds_staked', 'deeds_unstaked', 'mint_qty', 'mint_paid', 'cornhub_funded', 'cornhub_withdrawn']
  for (const t of PACKS) NUM_COLS.push('packs_eth_' + t, 'packs_qty_' + t);

  // ---------------------------------------------------------------- the live state
  // snap: {daily, chain, players}; keeps its own copy and adds new blocks on every refresh
  function create(snap) {
    const chain = snap.chain;
    const A = chain.addresses, T = chain.topics;
    const rpc = makeRpc(chain.rpc);
    const rows = snap.daily.map((r) => Object.assign({}, r));
    const byDate = new Map(rows.map((r) => [r.date, r]));
    const known = new Map(snap.players.map((p) => [p.address, p.first]));
    const dayStarts = new Map([[chain.last_day, chain.last_day_start_block]]);
    let endBlock = chain.end_block, endTs = chain.end_ts;
    let feeDest = chain.fee_destination;
    const lastSets = { date: chain.last_day, players: new Set(chain.last_day_players), buyers: new Set(chain.last_day_buyers) };
    const tsCache = new Map();
    const blockTs = async (n) => {
      if (!tsCache.has(n)) tsCache.set(n, parseInt((await rpc.call('eth_getBlockByNumber', [hex(n), false])).timestamp, 16));
      return tsCache.get(n);
    };
    async function firstBlockAt(t, lo, hi) {
      let tlo = await blockTs(lo), thi = await blockTs(hi);
      if (tlo >= t) return lo;
      while (hi - lo > 1) {
        const span = hi - lo, edge = Math.max(1, Math.floor(span / 64));
        let g = lo + Math.floor((t - tlo) / Math.max(1, thi - tlo) * span);
        g = Math.min(Math.max(g, lo + edge), hi - edge);
        const tg = await blockTs(g);
        if (tg >= t) { hi = g; thi = tg; } else { lo = g; tlo = tg; }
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

    async function refresh() {
      tsCache.clear();
      const latestBlock = await rpc.call('eth_getBlockByNumber', ['latest', false]);
      const latest = parseInt(latestBlock.number, 16), latestTs = parseInt(latestBlock.timestamp, 16);
      tsCache.set(latest, latestTs);
      let added = 0;
      if (latest > endBlock) {
        // UTC day boundaries between the last known block and now
        let d = new Date(Math.floor(endTs / 86400) * 86400 * 1000);
        let lo = endBlock;
        const starts = [...dayStarts.entries()].sort((a, b) => a[1] - b[1]);
        for (;;) {
          d = new Date(d.getTime() + 86400000);
          const t = d.getTime() / 1000;
          if (t > latestTs) break;
          const key = d.toISOString().slice(0, 10);
          if (!dayStarts.has(key)) { const b = await firstBlockAt(t, lo, latest); dayStarts.set(key, b); lo = b; }
        }
        const bounds = [...dayStarts.entries()].sort((a, b) => a[1] - b[1]);
        const dayOf = (block) => { let k = bounds[0][0]; for (const [date, b] of bounds) { if (block >= b) k = date; else break; } return k; };
        void starts;

        const fb = endBlock + 1;
        const logs = {};
        for (const src of chain.sources) logs[src.name] = await getLogs(rpc, src.address, src.topics, fb, latest);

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

      // balances and settings right now
      const pad = (a) => a.slice(2).padStart(64, '0');
      const calls = [
        ['eth_getBalance', [A.cornhub, 'latest']], ['eth_getBalance', [A.vault, 'latest']], ['eth_getBalance', [A.safe, 'latest']],
        ['eth_getBalance', [A.staking, 'latest']], ['eth_getBalance', [A.team, 'latest']],
        ['eth_call', [{ to: A.yield, data: SEL.balanceOf + pad(A.team) }, 'latest']],
        ['eth_call', [{ to: A.yield, data: SEL.balanceOf + pad(A.truffle) }, 'latest']],
        ['eth_call', [{ to: A.yield, data: SEL.totalSupply }, 'latest']],
        ['eth_call', [{ to: A.cornhub, data: SEL.farmerFeeBps }, 'latest']],
        ['eth_call', [{ to: A.cornhub, data: SEL.marketFeeBps }, 'latest']],
        ['eth_call', [{ to: A.hook, data: SEL.sellTaxBps }, 'latest']],
        ['eth_call', [{ to: A.vault, data: SEL.releaseRateBps }, 'latest']]
      ];
      const res = await rpc.batch(calls);
      const big = (v) => (v && v !== '0x' ? BigInt(v.length > 66 ? v.slice(0, 66) : v) : null);
      const val = (i, f) => { const v = big(res[i]); return v == null ? undefined : f(v); };
      const state = {
        cornhub_eth: val(0, E), vault_eth: val(1, E), safe_eth: val(2, E), staking_eth: val(3, E), team_eth: val(4, E),
        team_yield: val(5, E), truffle_yield: val(6, E), yield_supply: val(7, E),
        farmer_fee_bps: val(8, Number), broker_fee_bps: val(9, Number), sell_tax_now_bps: val(10, Number), coop_release_bps: val(11, Number)
      };
      for (const k of Object.keys(state)) if (state[k] === undefined) delete state[k];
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
