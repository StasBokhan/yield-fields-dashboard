#!/usr/bin/env python3
"""
Rebuild the Yield Fields snapshot in data/ straight from Robinhood Chain.

It reads every event of the game's contracts through Robinhood Chain's public RPC,
buckets the events by UTC day, adds daily ETH/USD prices from DefiLlama and writes
the JSON files the page reads. No API keys are needed.

Usage (from the repository root):
    python scripts/build_data.py

Only the Python standard library is used. A full rebuild takes about a minute, or longer
when the public RPC asks callers to slow down: the script then waits and tries again.
The UTC day boundaries already found are kept in data/day_blocks.json so they are not
searched for again.
"""
import bisect
import datetime as dt
import http.client
import json
import os
import random
import sys
import time
import urllib.error
import urllib.request

RPC = os.environ.get('YF_RPC', 'https://rpc.mainnet.chain.robinhood.com')
PRICES = 'https://coins.llama.fi'
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.environ.get('YF_DATA', os.path.join(ROOT, 'data'))  # override only for tests
WEI = 10 ** 18
FIRST_DAY = '2026-10-12'  # the Founding Deeds sale
PATIENCE = 15 * 60  # seconds one request may spend waiting out "too many requests" before we give up
UA = {'user-agent': 'yield-fields-dashboard/1.0 (+https://github.com)', 'content-type': 'application/json'}

# Contracts on Robinhood Chain (chain id 4663). The game's own contracts are listed on
# docs.yieldfields.fun/reference/official-links-and-contracts; the rest come from the
# contract map in the yieldfields.fun app code and from the events themselves.
A = {
    'deeds': '0x231142e88f523b0a4f46d2d79faab2ce1828e43a',
    'staking': '0x0acfcd1483686fcd94dabea03714321d0e05fc8d',
    'items': '0xd9d6d0557f3479e801a967eb693ebe1ada6e5317',
    'cornhub': '0x8c1e23bc90f88ddc8cba7256798acbd745072524',
    'yield': '0x5cdb7aff68bf216cc4cfbf42771c54312cf6eea1',
    'hook': '0xb17f8f2028325be1ec3e2157e215c4107eae9fec',
    'vault': '0xf17f4e02bfe9f1712b198162f7e5fca65af01b4f',
    'truffle': '0x7360c4f3d9382b1a1baf2db743350267d5710abb',
    'taxsplit': '0x47961a592690d7f11ef44c2118c6b62c9ff39ab5',
    'roysplit': '0x9385c389aeddf32eae210db8879858a6fd661a3d',
    'safe': '0xeaa5e5e5e29c0a8695795fa9c65615437f92d7ef',
    'team': '0x313a7ddc27d2329d27c6131bef3dcfe6c6d9742a',
    'market': '0xb3af331f4b7150642aca934f98266354315accf4',
    'usdg': '0x5fc5360d0400a0fd4f2af552add042d716f1d168',
    'yfowner': '0x93f0494af1d071d85b31ee41f6eba51a2c52dbae',
    'poolmanager': '0x8366a39cc670b4001a1121b8f6a443a643e40951',
    'router': '0x204faca1764b154221e35c0d20abb3c525710498',
}
# The wallet that received item royalties until they were switched to the team wallet (Nov 3 to Dec 7)
FIRST_ROYALTY_WALLET = '0x1e66eec5e127259e3da6260e9f4a900ddc0b9d2f'
POOL_ID = '0x95e6a0b5dec1f0a5c8d5b84ae746a8bd5b01008ea662459accf1f8c7c4da391d'

# keccak-256 of the event signatures (from the ABIs in the yieldfields.fun app code)
T = {
    'Minted': '0xd84d328b1a66663f8113326ce4a552098e84aed67097643d27e44fa32644f2a4',
    'PacksPurchased': '0xecafbc3e8c19867bc1e52ece88acc1f7665ebffcc1ab0c78370997c5afd72155',
    'TrufflePigBought': '0x4aed0601efb0f5cfaa42b45d728d39c267277289bc9df1c447afd14307f432b6',
    'VegetablesSold': '0xd8f3b0f1205323fc56342430a686a53458c6c2deefeebdf6911750d697c1d26a',
    'FeeDestinationSet': '0x9ffcc7872e184f6db78bf00d137d6a7d52aa1546937286c01382063602bbcad6',
    'Funded': '0x5af8184bef8e4b45eb9f6ed7734d04da38ced226495548f46e0c8ff8d7d9a524',
    'Withdrawn': '0x7084f5476618d8e60b11ef0d7d3f06914655adb8793e28ff7f018d4c76d505d5',
    'FarmerFeeBpsSet': '0x67e48387b72b244121fb9aee760d627d49f3365b511d81573368eff929b38a5b',
    'MarketFeeBpsSet': '0x261dc24c9470d122325194900d4a4ee40a40b4e3cb9ba06d2e6f48ebab27d5f4',
    'PackFeeBpsSet': '0x4f1330792d82d72df9930f322ec2642a598bc0c986e0658cb2eb986dc3722dea',
    'TrufflePigFeeSet': '0x9476587a51780c44ebaf5356609dd559f96bac92ceacf034b2732ac5c236b1d0',
    'TaxCollected': '0x68007815d9d398485be662c351b4cdcf4c613f5e29d03eecc6ef2e0a74eabf2e',
    'TaxesForwarded': '0xff250ea4a986f095f31e9af88ccb24f1a50aa5aa2a96fa62a82ba076211e46a1',
    'FeesSet': '0xe0f4395f3127b78b19022b5bfaa01401b770bfb37864495d72a944d006db0d4c',
    'Swap': '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f',
    'Buyback': '0x8d472cebbd97cc62962117ed1cf511f736cfaa9c91b615289ca40d3591d05ffc',
    'Distributed': '0xb649c98f58055c520df0dcb5709eff2e931217ff2fb1e21376130d31bbb1c0af',
    'ReleaseRateSet': '0x0ece70e3c941100aadc4a27c9719201c19b1287d8eaddc85965dc71b68f74bcd',
    'SplitDistributed': '0x606160394df2742a67735645b7e783304d61d2dbc5b550e8c6acfaf27b6291d7',
    'SplitsSet': '0x2d1557ad49ea608a67a91321b85fa7e0348301f01cb93e927894c7e3cd47e38c',
    'SafeReceived': '0x3d0ce9bfc3ed7d6862dbb28b2dea94561fe714a1b4d019aa8af39730d1ad7c3d',
    'SafeMultiSigTransaction': '0x66753cd2356569ee081232e3be8909b950e0a76c1f8460c3a5e3c2be32b11bed',
    'BackingReceived': '0xeacee3a969fdf9d248f508d6f72ca13339cb632b2404f1312b5256780f71af47',
    'DeedStructureBuilt': '0x7952bb7981c2a2ad8063fb24d938f3290d0740eb2f318941ded142cf60b6dc36',
    'DeedBurned': '0xd7afb68a36b173605f387bc72b0fad5343c5ffcba3b56a16ea2c1b7d211243bf',
    'JackpotWon': '0x9bf6779d4fdb5218dc61e8e6fe8a97e1acf4e957496f671df1d2c247c7b17e98',
    'YieldClaimed': '0xf9162cc26f0eca9f5be23538144021fb5ee49b0dc99cbc082094912199583cda',
    'DeedStaked': '0xf52436697909c0d99cbc100aea66e6d167b0e1049ed86ff4cf73adb55f50deae',
    'DeedUnstaked': '0xa2d3ee6f70a83d18a6bbbc65af1038c74ed0f62349f60b25070dd0ba51643ea9',
    'TruffleClaimed': '0x9b01158d4bc10c112ba32b5240cda97e49e2eb86021f03f6a0f460342ac4dfda',
    'Transfer': '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
}


def as_topic(address):
    return '0x' + address[2:].rjust(64, '0')


# Item trades pay their 5% royalty in USDG straight to the team wallet, a few cents to a few dollars
# at a time. Anything this large is the team moving its own money, not a royalty.
MAX_ROYALTY_USDG = 1000
# Where to read logs: (name, address, topics filter, first block).
# The public RPC allows up to 10M blocks per request for an address with at most one topic per
# position, but only 100k blocks when a position lists several topics, so we read every event of
# each contract and pick the ones we need in code.
SOURCES = [
    ('deeds', A['deeds'], [T['Minted']], 86_500_000),
    ('staking', A['staking'], [], 103_262_930),
    ('cornhub', A['cornhub'], [], 119_000_000),
    ('hook', A['hook'], [], 124_000_000),
    ('swaps', A['poolmanager'], [T['Swap'], POOL_ID], 124_410_404),
    ('vault', A['vault'], [], 124_000_000),
    ('taxsplit', A['taxsplit'], [], 124_000_000),
    ('roysplit', A['roysplit'], [], 124_000_000),
    ('safe', A['safe'], [], 124_000_000),
    ('truffle', A['truffle'], [], 124_000_000),
    ('items_old', A['usdg'], [T['Transfer'], None, as_topic(FIRST_ROYALTY_WALLET)], 103_262_930),
    ('items', A['usdg'], [T['Transfer'], None, as_topic(A['team'])], 103_262_930),
]
NOT_LIVE = ('deeds', 'items_old')  # finished: the page does not need to look for new events there
PACKS = ['bronze', 'silver', 'gold', 'platinum', 'diamond']

# Selectors for the few contract reads we make at the end of a build
SEL = {
    'balanceOf': '0x70a08231', 'totalSupply': '0x18160ddd', 'farmerFeeBps': '0xc582c6f7',
    'marketFeeBps': '0x3f5c3e87', 'trufflePigFee': '0x7a9f9546', 'floatBalance': '0xf2c70ada',
    'buyTaxBps': '0xc473413a', 'sellTaxBps': '0xcffd129c', 'fees': '0x9af1d35a',
    'releaseRateBps': '0x174cf404', 'backing': '0xc9503fe2', 'rewardPool': '0x66666aa9', 'jackpot': '0x6b31ee01',
    'withdrawn': '0xc80ec522', 'finalPrice': '0xa6b513ee',
}


# ---------------------------------------------------------------- network helpers
_last = [0.0]


def http_json(url, body=None, patience=PATIENCE, gap=0.2):
    """GET or POST JSON. Waits and tries again when the server is busy.

    The public RPC answers "429 Too Many Requests" for minutes at a time to addresses that many
    people share, and GitHub's runners are exactly that, so this waits up to `patience` seconds.
    """
    data = json.dumps(body).encode() if body is not None else None
    give_up, attempt = time.time() + patience, 0
    while True:
        time.sleep(max(0, _last[0] + gap - time.time()))
        _last[0] = time.time()
        req = urllib.request.Request(url, data=data, headers=UA)
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code not in (408, 425, 429, 500, 502, 503, 504):
                raise
            err, hint = e, e.headers.get('Retry-After') or ''
        except (OSError, http.client.HTTPException, json.JSONDecodeError) as e:
            err, hint = e, ''
        wait = int(hint) if hint.isdigit() else min(60, 2 ** attempt) + random.random()
        attempt += 1
        if time.time() + wait > give_up:
            raise err
        if attempt > 3:
            print(f'  {err}: waiting {wait:.0f}s (try {attempt})', file=sys.stderr)
        time.sleep(wait)


def rpc(method, params):
    out = http_json(RPC, {'jsonrpc': '2.0', 'id': 1, 'method': method, 'params': params})
    if 'error' in out:
        raise RuntimeError(f"{method}: {out['error']}")
    return out['result']


def get_logs(address, topics, fb, tb):
    """All logs for address/topics in [fb, tb], walking in chunks and using smaller ones where the RPC refuses."""
    out, cur, chunk, cap = [], fb, 4_000_000, 8_000_000
    while cur <= tb:
        end = min(tb, cur + chunk - 1)
        try:
            part = rpc('eth_getLogs', [{'address': address, 'topics': topics, 'fromBlock': hex(cur), 'toBlock': hex(end)}])
        except RuntimeError as e:
            msg = str(e).lower()
            too_big = ('exceeds limit', 'narrow the block range', 'too many', 'timed out')
            if chunk > 1000 and any(m in msg for m in too_big):
                chunk //= 4
                cap = chunk * 2  # busy contract: do not grow back to the size that failed
                continue
            raise
        out.extend(part)
        cur = end + 1
        if len(part) < 2500:
            chunk = min(cap, chunk * 2)
    out.sort(key=lambda l: (int(l['blockNumber'], 16), int(l['logIndex'], 16)))
    return out


def eth_call(to, data, block='latest'):
    return rpc('eth_call', [{'to': to, 'data': data}, block])


_ts = {}


def block_ts(n):
    if n not in _ts:
        _ts[n] = int(rpc('eth_getBlockByNumber', [hex(n), False])['timestamp'], 16)
    return _ts[n]


def first_block_at(t, lo, hi):
    """Smallest block b in [lo, hi] whose timestamp is >= t (interpolation search)."""
    tlo, thi = block_ts(lo), block_ts(hi)
    if tlo >= t:
        return lo
    while hi - lo > 1:
        g = lo + int((t - tlo) / max(1, thi - tlo) * (hi - lo))
        span = hi - lo
        g = min(max(g, lo + max(1, span // 64)), hi - max(1, span // 64))
        tg = block_ts(g)
        if tg >= t:
            hi, thi = g, tg
        else:
            lo, tlo = g, tg
    return hi


# ---------------------------------------------------------------- decoding helpers
def words(log):
    d = log['data'][2:]
    return [int(d[i:i + 64], 16) for i in range(0, len(d), 64)]


def signed(v):
    return v - (1 << 256) if v >= (1 << 255) else v


def addr(topic):
    return '0x' + topic[-40:].lower()


def label(topic):
    return bytes.fromhex(topic[2:]).rstrip(b'\0').decode('ascii', 'replace')


def eth(v):
    return v / WEI


def day_of(date):
    return dt.date.fromisoformat(date)


# ---------------------------------------------------------------- main build
def main():
    t_start = time.time()
    os.makedirs(DATA, exist_ok=True)
    latest = int(rpc('eth_getBlockByNumber', ['latest', False])['number'], 16)
    if os.environ.get('YF_END_BLOCK'):  # build up to an older block (used by the tests)
        latest = min(latest, int(os.environ['YF_END_BLOCK']))
    end_ts = block_ts(latest)
    end_dt = dt.datetime.fromtimestamp(end_ts, dt.timezone.utc)
    print(f'latest block {latest} at {end_dt:%Y-%m-%d %H:%M:%S} UTC', file=sys.stderr)

    # UTC day boundaries: first block of each day, cached between runs
    path_days = os.path.join(DATA, 'day_blocks.json')
    days = {}
    if os.path.exists(path_days):
        days = json.load(open(path_days)).get('days', {})
    d = day_of(FIRST_DAY)
    lo = 86_000_000
    while d <= end_dt.date():
        key = d.isoformat()
        if key not in days:
            t = int(dt.datetime(d.year, d.month, d.day, tzinfo=dt.timezone.utc).timestamp())
            days[key] = first_block_at(t, lo, latest)
        lo = days[key]
        d += dt.timedelta(days=1)
    dates = sorted(k for k in days if k <= end_dt.date().isoformat())
    starts = [days[k] for k in dates]
    json.dump({'note': 'first block of each UTC day on Robinhood Chain', 'days': days},
              open(path_days, 'w'), indent=0)

    def day_index(block):
        return bisect.bisect_right(starts, block) - 1

    logs = {}
    for name, address, topics, fb in SOURCES:
        logs[name] = get_logs(address, topics, fb, latest)
        print(f'  {name}: {len(logs[name])} logs', file=sys.stderr)

    # empty daily rows
    cols = ['packs_eth', 'packs_qty', 'pack_buyers', 'pigs_n', 'pigs_eth', 'fertdecks_n', 'fertdecks_eth',
            'broker_n', 'broker_value', 'broker_paid', 'broker_fee', 'farmer_n', 'farmer_value', 'farmer_eth',
            'farmer_fee', 'farmer_yield', 'dues_coop', 'dues_team', 'pigfee_coop', 'pigfee_team',
            'players_active', 'players_new',
            'buy_eth_farmer', 'buy_eth_coop', 'buy_eth_traders', 'sell_eth_traders', 'buy_yield_farmer',
            'buy_yield_coop', 'buy_yield_traders', 'sell_yield_traders', 'trader_buys_n', 'trader_sells_n',
            'tax_buy', 'tax_sell', 'fwd_base', 'fwd_surge', 'fwd_launch', 'split_team', 'split_coop', 'split_deeds',
            'roy_team', 'roy_coop', 'roy_deeds', 'safe_to_deeds', 'safe_other_out',
            'buyback_n', 'buyback_eth', 'buyback_reward', 'buyback_yield', 'coop_to_truffles', 'coop_to_deeds',
            'backing_players', 'deed_burns', 'deed_burn_eth', 'windfall_yield', 'coop_claimed_yield',
            'claim_fees_yield', 'truffle_claimed_yield', 'deeds_staked', 'deeds_unstaked',
            'mint_qty', 'mint_paid', 'cornhub_funded', 'cornhub_withdrawn', 'items_usdg', 'market_usdg']
    for t in PACKS:
        cols += ['packs_eth_' + t, 'packs_qty_' + t]
    rows = [{'date': k, **{c: 0 for c in cols}, 'price_eth': None} for k in dates]

    def row(log):
        return rows[day_index(int(log['blockNumber'], 16))]

    # ---- CornHub: packs, pigs, crop sales; fee destination over time
    fee_dest = [(0, A['yfowner'])]
    for l in logs['cornhub']:
        if l['topics'][0] == T['FeeDestinationSet']:
            fee_dest.append((int(l['blockNumber'], 16), addr(l['topics'][1])))
    fd_blocks = [b for b, _ in fee_dest]

    def dest_at(block):
        return fee_dest[bisect.bisect_right(fd_blocks, block) - 1][1]

    first_seen = {}
    day_players = [set() for _ in rows]
    day_buyers = [set() for _ in rows]
    for l in logs['cornhub']:
        t0, b = l['topics'][0], int(l['blockNumber'], 16)
        r, i = row(l), day_index(b)
        w = words(l)
        if t0 == T['PacksPurchased']:
            buyer, pid = addr(l['topics'][1]), int(l['topics'][2], 16)
            qty, paid = w[0], eth(w[1])
            r['packs_eth'] += paid
            r['packs_qty'] += qty
            if 0 <= pid < len(PACKS):
                r['packs_eth_' + PACKS[pid]] += paid
                r['packs_qty_' + PACKS[pid]] += qty
            day_buyers[i].add(buyer)
            day_players[i].add(buyer)
            first_seen.setdefault(buyer, i)
        elif t0 == T['TrufflePigBought']:
            user, fee = addr(l['topics'][1]), eth(w[0])
            r['pigs_n'] += 1
            r['pigs_eth'] += fee
            r['pigfee_coop' if dest_at(b) == A['vault'] else 'pigfee_team'] += fee
            day_players[i].add(user)
            first_seen.setdefault(user, i)
        elif t0 == T['VegetablesSold']:
            player = addr(l['topics'][1])
            kind, value, paid, fee = w[0], eth(w[1]), w[2], eth(w[3])
            if kind == 1:  # sold to the Farmer, paid in $YIELD
                r['farmer_n'] += 1
                r['farmer_value'] += value
                r['farmer_fee'] += fee
                r['farmer_eth'] += value - fee
                r['farmer_yield'] += eth(paid)
            else:  # sold to the Broker, paid in ETH
                r['broker_n'] += 1
                r['broker_value'] += value
                r['broker_fee'] += fee
                r['broker_paid'] += eth(paid)
            r['dues_coop' if dest_at(b) == A['vault'] else 'dues_team'] += fee
            day_players[i].add(player)
            first_seen.setdefault(player, i)
        elif t0 == T['Funded']:
            r['cornhub_funded'] += eth(w[0])
        elif t0 == T['Withdrawn']:
            r['cornhub_withdrawn'] += eth(w[0])
    for i, r in enumerate(rows):
        r['players_active'] = len(day_players[i])
        r['pack_buyers'] = len(day_buyers[i])
    for a_, i in first_seen.items():
        rows[i]['players_new'] += 1

    # ---- $YIELD swaps on the official Uniswap v4 pool
    for l in logs['swaps']:
        r = row(l)
        sender = addr(l['topics'][2])
        w = words(l)
        a0, a1, sqrtp = signed(w[0]), signed(w[1]), w[2]
        who = 'farmer' if sender == A['cornhub'] else 'coop' if sender == A['vault'] else 'traders'
        if a0 < 0:  # ETH in, YIELD out: a buy
            r['buy_eth_' + who] += eth(-a0)
            r['buy_yield_' + who] += eth(a1)
            if who == 'traders':
                r['trader_buys_n'] += 1
        elif a0 > 0:  # YIELD in, ETH out: a sell
            r['sell_eth_traders'] += eth(a0)
            r['sell_yield_traders'] += eth(-a1)
            r['trader_sells_n'] += 1
        if sqrtp:
            r['price_eth'] = (2 ** 192) / (sqrtp * sqrtp)  # ETH per YIELD after this swap

    # ---- taxes taken by the pool hook and where they went
    for l in logs['hook']:
        r, w, t0 = row(l), words(l), l['topics'][0]
        if t0 == T['TaxCollected']:
            r['tax_buy' if w[0] else 'tax_sell'] += eth(w[1])
        elif t0 == T['TaxesForwarded']:
            to = addr(l['topics'][1])
            key = 'fwd_base' if to == A['taxsplit'] else 'fwd_surge' if to == A['vault'] else 'fwd_launch' if to == A['safe'] else None
            if key:
                r[key] += eth(w[0])
    for name, prefix in (('taxsplit', 'split_'), ('roysplit', 'roy_')):
        for l in logs[name]:
            if l['topics'][0] != T['SplitDistributed']:
                continue
            lab = label(l['topics'][1])
            key = {'TEAM': 'team', 'BUYBACK_VAULT': 'coop', 'DEED_BACKING': 'deeds'}.get(lab)
            if key:
                row(l)[prefix + key] += eth(words(l)[0])
    for l in logs['safe']:
        if l['topics'][0] == T['SafeMultiSigTransaction']:
            w = words(l)
            to, value = '0x' + format(w[0], '040x'), eth(w[1])
            row(l)['safe_to_deeds' if to == A['staking'] else 'safe_other_out'] += value

    # ---- Farmers Co-op buybacks
    for l in logs['vault']:
        r, w, t0 = row(l), words(l), l['topics'][0]
        if t0 == T['Buyback']:
            r['buyback_n'] += 1
            r['buyback_eth'] += eth(w[0])
            r['buyback_reward'] += eth(w[1])
            r['buyback_yield'] += eth(w[2])
        elif t0 == T['Distributed']:
            to = addr(l['topics'][1])
            if to == A['truffle']:
                r['coop_to_truffles'] += eth(w[0])
            elif to == A['staking']:
                r['coop_to_deeds'] += eth(w[0])

    # ---- deed staking: Root Cellars, burns, Windfalls, Co-op Rewards claims
    for l in logs['staking']:
        r, w, t0 = row(l), words(l), l['topics'][0]
        if t0 == T['BackingReceived']:
            if addr(l['topics'][1]) not in (A['taxsplit'], A['roysplit'], A['safe']):
                r['backing_players'] += eth(w[0])
        elif t0 == T['DeedStructureBuilt']:
            r['fertdecks_n'] += 1
        elif t0 == T['DeedBurned']:
            r['deed_burns'] += 1
            r['deed_burn_eth'] += eth(w[0])
        elif t0 == T['JackpotWon']:
            r['windfall_yield'] += eth(w[0])
        elif t0 == T['YieldClaimed']:
            r['coop_claimed_yield'] += eth(w[0])
            r['claim_fees_yield'] += eth(w[1]) + eth(w[2])
        elif t0 == T['DeedStaked']:
            r['deeds_staked'] += 1
        elif t0 == T['DeedUnstaked']:
            r['deeds_unstaked'] += 1
    for r in rows:
        r['fertdecks_eth'] = r['backing_players']
    for l in logs['truffle']:
        if l['topics'][0] == T['TruffleClaimed']:
            row(l)['truffle_claimed_yield'] += eth(words(l)[0])
    # ---- 5% on item trades and on the Fertilizer marketplace, paid in USDG to the team wallet
    for l in logs['items_old'] + logs['items']:
        sender, usdg = addr(l['topics'][1]), words(l)[0] / 10 ** 6
        if sender != FIRST_ROYALTY_WALLET and usdg < MAX_ROYALTY_USDG:
            row(l)['market_usdg' if sender == A['market'] else 'items_usdg'] += usdg
    for l in logs['deeds']:
        w = words(l)
        r = row(l)
        r['mint_qty'] += w[1]
        r['mint_paid'] += eth(w[1] * w[2])

    # ---- prices: carry the $YIELD price forward; ETH/USD from DefiLlama
    last = None
    for r in rows:
        if r['price_eth'] is None:
            r['price_eth'] = last
        last = r['price_eth']
    start_ts = int(dt.datetime.fromisoformat(FIRST_DAY + 'T00:00:00+00:00').timestamp())
    chart = http_json(f'{PRICES}/chart/coingecko:ethereum?start={start_ts}&span={len(rows) + 1}&period=1d')
    by_day = {}
    for p in chart['coins']['coingecko:ethereum']['prices']:
        by_day[dt.datetime.fromtimestamp(p['timestamp'], dt.timezone.utc).date().isoformat()] = p['price']
    now_price = http_json(f'{PRICES}/prices/current/coingecko:ethereum')['coins']['coingecko:ethereum']['price']
    for r in rows:
        r['eth_usd'] = by_day.get(r['date'])
    rows[-1]['eth_usd'] = now_price
    prev = None
    for r in rows:
        if r['eth_usd'] is None:
            r['eth_usd'] = prev
        prev = r['eth_usd']

    for r in rows:
        for k, v in list(r.items()):
            if isinstance(v, float):
                r[k] = round(v, 6) if k not in ('price_eth',) else float(f'{v:.8g}')

    # ---- current state of the contracts (balances, settings)
    # the public RPC keeps no old state, so balances and settings are read at the newest block
    def bal(a):
        return eth(int(rpc('eth_getBalance', [a, 'latest']), 16))

    def call_uint(to, sel, arg=None):
        data = sel + (arg[2:].rjust(64, '0') if arg else '')
        d = eth_call(to, data, 'latest')[2:]
        return [int(d[i:i + 64], 16) for i in range(0, len(d), 64)]

    yield_bal = lambda a: eth(call_uint(A['yield'], SEL['balanceOf'], a)[0])
    fees = call_uint(A['hook'], SEL['fees'])
    state = {
        'cornhub_eth': bal(A['cornhub']),
        'vault_eth': bal(A['vault']),
        'safe_eth': bal(A['safe']),
        'staking_eth': bal(A['staking']),
        'team_eth': bal(A['team']),
        'team_yield': yield_bal(A['team']),
        'safe_yield': yield_bal(A['safe']),
        'truffle_yield': yield_bal(A['truffle']),
        'staking_yield': yield_bal(A['staking']),
        'pool_yield': yield_bal(A['poolmanager']),
        'yield_supply': eth(call_uint(A['yield'], SEL['totalSupply'])[0]),
        'farmer_fee_bps': call_uint(A['cornhub'], SEL['farmerFeeBps'])[0],
        'broker_fee_bps': call_uint(A['cornhub'], SEL['marketFeeBps'])[0],
        'pig_fee_eth': eth(call_uint(A['cornhub'], SEL['trufflePigFee'])[0]),
        'buy_tax_bps': fees[0], 'sell_tax_bps': fees[1], 'max_sell_tax_bps': fees[2],
        'sell_tax_now_bps': call_uint(A['hook'], SEL['sellTaxBps'])[0],
        'coop_release_bps': call_uint(A['vault'], SEL['releaseRateBps'])[0],
        'deed_sale_eth': eth(call_uint(A['deeds'], SEL['withdrawn'])[0]),
        'deed_final_price_eth': eth(call_uint(A['deeds'], SEL['finalPrice'])[0]),
        'last_price_eth': last,
    }
    for k, v in state.items():
        if isinstance(v, float):
            state[k] = float(f'{v:.10g}')

    # Co-op money that arrived without an event (plain ETH transfers, e.g. the launch seed):
    # balance + everything spent - everything that came in with an event.
    tot = lambda k: sum(r[k] for r in rows)
    coop_in_events = tot('dues_coop') + tot('pigfee_coop') + tot('fwd_surge') + tot('split_coop') + tot('roy_coop')
    state['coop_unlogged_in_eth'] = round(state['vault_eth'] + tot('buyback_eth') - coop_in_events, 6)

    # ---- on-chain parameter changes (for the timeline table)
    params = []

    def add(l, what, value):
        params.append({'block': int(l['blockNumber'], 16), 'what': what, 'value': value})
    for l in logs['cornhub']:
        t0, w = l['topics'][0], words(l)
        if t0 == T['FarmerFeeBpsSet']:
            add(l, 'Co-op Dues when selling to the Farmer', f'{w[0] / 100:g}%')
        elif t0 == T['MarketFeeBpsSet']:
            add(l, 'Co-op Dues when selling to the Broker', f'{w[0] / 100:g}%')
        elif t0 == T['TrufflePigFeeSet']:
            add(l, 'Truffle Pig price', f'{eth(w[0]):g} ETH')
        elif t0 == T['FeeDestinationSet']:
            to = addr(l['topics'][1])
            add(l, 'Co-op Dues and pig fees are paid to', NAMES.get(to, to))
    for l in logs['vault']:
        if l['topics'][0] == T['ReleaseRateSet']:
            add(l, 'Farmers Co-op daily spend', f'{words(l)[0] / 100:g}% of the fund')
    for l in logs['hook']:
        if l['topics'][0] == T['FeesSet']:
            w = words(l)
            add(l, '$YIELD taxes (buy / sell / max sell)', f'{w[4] / 100:g}% / {w[5] / 100:g}% / {w[6] / 100:g}%')
    for l in logs['taxsplit']:
        if l['topics'][0] == T['SplitsSet']:
            w = words(l)
            n = w[2]
            labs = [w[3 + j].to_bytes(32, 'big').rstrip(b'\0').decode() for j in range(n)]
            bps = w[3 + n + 1: 3 + n + 1 + n]
            nice = {'TEAM': 'team', 'BUYBACK_VAULT': 'Co-op', 'DEED_BACKING': 'deeds'}
            add(l, 'Split of the base $YIELD taxes', ', '.join(f'{nice.get(x, x)} {b / 100:g}%' for x, b in zip(labs, bps)))
    for p in params:
        p['date'] = dates[day_index(p['block'])]
    params.sort(key=lambda p: p['block'])

    # ---- players (first day seen), for live unique counts
    players = [{'address': a_, 'first': dates[i]} for a_, i in sorted(first_seen.items(), key=lambda x: (x[1], x[0]))]

    meta_common = {'source': 'Robinhood Chain public RPC (' + RPC + ')', 'end_block': latest,
                   'end_time': end_dt.strftime('%Y-%m-%dT%H:%M:%SZ'), 'built_at': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}
    write('daily', rows, {**meta_common, 'units': 'ETH unless the column ends in _yield or _n; price_eth is ETH per $YIELD',
                          'partial_last_day': True})
    write('params', params, meta_common)
    write('players', players, meta_common)
    write('state', [state], meta_common)
    write('contracts', [{'name': n, 'role': r, 'address': A[k]} for k, n, r in CONTRACTS], meta_common)
    chain = {
        'rpc': RPC, 'end_block': latest, 'end_ts': end_ts, 'pool_id': POOL_ID, 'addresses': A, 'topics': T,
        'sources': [{'name': n, 'address': a_, 'topics': tp} for n, a_, tp, _ in SOURCES if n not in NOT_LIVE],
        'max_royalty_usdg': MAX_ROYALTY_USDG,
        'fee_destination': fee_dest[-1][1], 'last_day_start_block': starts[-1], 'last_day': dates[-1],
        # who was active on the (partial) last day, so the page can keep counting unique players live
        'last_day_players': sorted(day_players[-1]), 'last_day_buyers': sorted(day_buyers[-1]),
    }
    json.dump(chain, open(os.path.join(DATA, 'chain.json'), 'w'), indent=1)
    print(f'done in {time.time() - t_start:.0f}s: {len(rows)} days, packs {tot("packs_eth"):.2f} ETH, '
          f'buybacks {tot("buyback_eth"):.2f} ETH, unlogged Co-op inflow {state["coop_unlogged_in_eth"]:.2f} ETH', file=sys.stderr)


CONTRACTS = [
    ('cornhub', 'The Cornhub', 'Sells seed packs and Truffle Pigs; buys crops back (Broker pays ETH, Farmer pays $YIELD)'),
    ('vault', 'Farmers Co-op (buyback vault)', 'Collects Co-op Dues and its share of taxes and royalties; buys $YIELD every day and burns 10% of it'),
    ('staking', 'Deed staking', 'Staked deeds, Fert Decks and the Root Cellars (ETH backing paid out when a deed is burned)'),
    ('yield', '$YIELD token', 'ERC-20; 100,000,000 minted once, and the Co-op burns some of it every day'),
    ('hook', '$YIELD pool hook', 'Uniswap v4 hook on the official YIELD/ETH pool; takes the buy and sell taxes'),
    ('poolmanager', 'Uniswap v4 PoolManager', 'Holds the YIELD/ETH pool (pool id ' + POOL_ID + ')'),
    ('taxsplit', 'Tax splitter', 'Splits the base $YIELD taxes: 55% Co-op, 35% deeds, 10% team'),
    ('roysplit', 'Royalty splitter', 'Splits the 5% royalty on Founding Deed sales: 2.25% Co-op, 2.25% deeds, 0.5% team'),
    ('safe', 'Treasury Safe', 'Multisig that got the launch tax (40% passed on to the deeds, 60% kept for the Co-op) and holds the Treasury $YIELD'),
    ('truffle', 'Truffle Pool', 'Pays the daily truffle rewards in $YIELD'),
    ('deeds', 'Founding Deeds', 'The 3,333 deed NFTs and their October sale'),
    ('items', 'Yield Fields items', 'In-game items exported as NFTs'),
    ('market', 'Marketplace', 'Players sell Fertilizer to each other for USDG; 5% of each sale goes to the team wallet'),
    ('team', 'Team wallet', 'Receives the team share of taxes and deed royalties, and the 5% on item and Fertilizer sales'),
]

NAMES = {
    '0xf17f4e02bfe9f1712b198162f7e5fca65af01b4f': 'Farmers Co-op (buyback vault)',
    '0x313a7ddc27d2329d27c6131bef3dcfe6c6d9742a': 'team wallet',
    '0x93f0494af1d071d85b31ee41f6eba51a2c52dbae': 'YFOwnable (admin)',
}


def write(name, rows, meta):
    with open(os.path.join(DATA, name + '.json'), 'w') as f:
        json.dump({'rows': rows, 'meta': meta}, f, separators=(',', ':'))


if __name__ == '__main__':
    main()
