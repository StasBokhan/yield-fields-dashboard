# Yield Fields dashboard

Revenue, $YIELD flows and player spending of [Yield Fields](https://yieldfields.fun), the farming game by Skarly (Onchain Heroes) on Robinhood Chain. Every number is read from the game's contracts on-chain, and the page keeps itself up to date while it is open.

![Dashboard screenshot](docs/screenshot.png)

## What it shows

- **Revenue:** fees per day by source (Co-op Dues on crop sales, $YIELD taxes, NFT royalties, Truffle Pigs and Fert Decks), where every fee goes (Farmers Co-op, deed holders' Root Cellars, Co-op Safe, team) and the fee schedule with its history
- **Money into $YIELD:** ETH into and out of the official Uniswap v4 pool per day, split into the Farmer (the game buying $YIELD to pay for crops), the Farmers Co-op buybacks and traders; the running net; the price; who bought; where the supply sits
- **Player spending:** seed packs per day by pack, pack money in against crop money paid back, paying wallets per day (new and returning)
- **The Farmers Co-op:** money in against ETH spent on buybacks, its balance and daily spend rate, and the launch seed it received without an on-chain event
- A day-by-day table, a timeline of launches and settings changes, the contract list and the method

## Data sources

| What | Source |
| --- | --- |
| Every event, balance and setting | Robinhood Chain public RPC, `https://rpc.mainnet.chain.robinhood.com` (chain id 4663); no API key |
| Live price, liquidity, 24-hour volume | [DexScreener, YIELD/ETH pool](https://dexscreener.com/robinhood/0x95e6a0b5dec1f0a5c8d5b84ae746a8bd5b01008ea662459accf1f8c7c4da391d) |
| ETH/USD, daily and current | [DefiLlama coins API](https://defillama.com/docs/api) (`coins.llama.fi`) |
| How the fees work | Yield Fields docs: [Fees and risks](https://yieldfields.fun/docs/reference/fees-and-risks), [$YIELD](https://yieldfields.fun/docs/farming-and-yield/yield), [Farmers Co-op](https://yieldfields.fun/docs/the-farmers-co-op/how-the-farmers-co-op-works), [Patch notes](https://yieldfields.fun/docs/reference/patch-notes) |
| Contract addresses | [Official links and contracts](https://yieldfields.fun/docs/reference/official-links-and-contracts), plus the contract map and ABIs in the yieldfields.fun app code |
| Checking by hand | [Blockscout explorer](https://robinhoodchain.blockscout.com/) |

## Live data

`data/` holds a snapshot built by `scripts/build_data.py`. When the page opens it reads every game event after the snapshot's last block straight from the Robinhood Chain RPC (it allows requests from browsers), decodes it exactly like the Python script, and adds it to the daily numbers. It does the same again every 15 minutes, and also reads the contracts' current balances and settings, the pool price from DexScreener and the ETH price from DefiLlama. The line under the title says up to which block the numbers go and when it last checked. If the chain cannot be reached, the page shows the snapshot and says so.

The older the snapshot, the more blocks the page has to read when it opens, so keep the daily update below switched on.

## Run it locally

The page loads files with `fetch`, which browsers block on `file://` pages, so serve the folder:

```
python -m http.server 8000
```

Then open http://localhost:8000.

## Rebuild the snapshot in data/

Python 3.11 or newer, no extra packages:

```
python scripts/build_data.py
```

It takes under a minute: it reads all logs of the game's contracts, finds the first block of every UTC day (kept in `data/day_blocks.json`), adds daily ETH prices and writes `daily.json`, `state.json`, `params.json`, `players.json`, `contracts.json` and `chain.json`. `data/events.json` is the hand-written timeline. `js/yf-chain.js` decodes events the same way as `build_data.py`, so change both if you change how something is counted.

## Daily snapshot update

`.github/workflows/update-data.yml` rebuilds `data/` every day at 00:23 UTC and commits it. To run it by hand: **Actions → Update data → Run workflow**. If the push step fails with a permission error, open **Settings → Actions → General → Workflow permissions** and choose **Read and write permissions**.

## Publish with GitHub Pages

**Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/ (root)` → Save.** The site then appears at `https://<your-user>.github.io/<repo-name>/`.

## How things are counted

- **Spent on seed packs:** ETH in The Cornhub's `PacksPurchased` events. Packs cost 0.005 / 0.01 / 0.05 / 0.1 / 0.25 ETH. A pack is worth 100% of its price on average (99.5% before Dec 11, 2026), so the game does not earn on packs; that ETH pays for the crops players sell later.
- **Paid back for crops:** ETH paid by the Broker plus the ETH the Farmer spent buying $YIELD for the player (crop value minus Co-op Dues), from `VegetablesSold` events.
- **Fees:** Co-op Dues (`VegetablesSold` fee), every $YIELD tax the pool hook collected (`TaxCollected`: base 2% buy and 3% sell, the extra sell tax during heavy selling, the launch tax), the 5% NFT royalty (Royalty splitter), Truffle Pigs and Fert Decks.
- **Where fees go:** the splitters' `Distributed` events, the hook's `TaxesForwarded` events, The Cornhub's fee destination at the time of each sale, and deed staking's `BackingReceived` events. The team's cut is the TEAM share of both splitters plus the first 223 pig fees, paid while The Cornhub still sent fees to the team wallet.
- **Farmers Co-op:** the buyback vault's `Buyback` events (ETH spent, including the 0.1% caller reward). Its launch seed arrived as a plain ETH transfer with no event; it is worked out as current balance + everything spent − everything that arrived with an event (about 181 ETH, ~$300K at the Dec 2 ETH price, which matches the docs' day-one amount).
- **Money into $YIELD:** every `Swap` on the YIELD/ETH Uniswap v4 pool, grouped by who called the pool: The Cornhub (the Farmer), the Co-op vault or anyone else ("traders"). Taxes are counted under fees, not here.
- **Players:** distinct wallets in The Cornhub's events (packs, pigs, crop sales). One person can use several wallets.
- **Days** are UTC days. Dollar values use DefiLlama's ETH price of that day; today uses the current price.
- **Deed sale:** 2,338 guaranteed-whitelist deeds at 0.1 ETH and 975 auction deeds at a final 0.9997 ETH raised 1,208.5 ETH (`withdrawn()` on the Founding Deeds contract). Press reports of $8.3M assumed every deed paid the final auction price.

## Project structure

```
index.html            the page (static, d3 from jsDelivr)
js/yf-chain.js        reads new blocks from Robinhood Chain, DexScreener and DefiLlama in the browser
js/yf-app.js          loads data/, derives the numbers, draws everything, refreshes every 15 minutes
js/yf-helpers.js      formatting and chart helpers
data/*.json           the snapshot, as {rows, meta}
scripts/build_data.py rebuilds data/ from the chain
.github/workflows/    daily data update
```

An independent analysis, not affiliated with Yield Fields or Skarly. Not financial advice.
