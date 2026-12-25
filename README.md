# Yield Fields in numbers

An independent stats page for [Yield Fields](https://yieldfields.fun), the farming game by Skarly (Onchain Heroes) on Robinhood Chain: https://stasbokhan.github.io/yield-fields-dashboard/

Every number is read from the game's contracts, and the page keeps itself up to date while it is open.

![The top of the page: a field of pixel corn where every plot is one day](docs/screenshot.png)

## What it shows

- **The field:** one plot per day; the more ETH players spent on seed packs that day, the taller the corn
- **Fees:** per day by source (Co-op Dues on crop sales, $YIELD taxes, royalties and marketplace, Truffle Pigs and Fert Decks), where all of it went, and today's rates with their history
- **Money into $YIELD:** ETH into and out of the official Uniswap v4 pool per day, split into the Farmer (the game buying $YIELD to pay for crops), the Farmers Co-op and traders; the running net; the price; who bought; where the supply sits
- **Players:** seed packs per day by pack, pack money in against crop money paid back, paying wallets per day
- **The Farmers Co-op:** money in against ETH spent on buybacks, and what happened to the $YIELD it bought (truffles, staked deeds, burned)
- **The deed sale:** why it raised 1,208.5 ETH and not $8.3M ([direct link](https://stasbokhan.github.io/yield-fields-dashboard/#deed-sale))
- A day-by-day table, a timeline of patches and settings changes, the method and the contract list

## Data sources

| What | Source |
| --- | --- |
| Every event, balance and setting | Robinhood Chain public RPC, `https://rpc.mainnet.chain.robinhood.com` (chain id 4663); no API key |
| Live price, 24-hour change and volume | [DexScreener, YIELD/ETH pool](https://dexscreener.com/robinhood/0x95e6a0b5dec1f0a5c8d5b84ae746a8bd5b01008ea662459accf1f8c7c4da391d) |
| ETH/USD, daily and current | [DefiLlama coins API](https://defillama.com/docs/api) (`coins.llama.fi`) |
| How the fees work | Yield Fields docs: [Fees and risks](https://docs.yieldfields.fun/reference/fees-and-risks), [$YIELD](https://docs.yieldfields.fun/farming-and-yield/yield), [Farmers Co-op](https://docs.yieldfields.fun/the-farmers-co-op/how-the-farmers-co-op-works), [Patch notes](https://docs.yieldfields.fun/reference/patch-notes) |
| Contract addresses | [Official links and contracts](https://docs.yieldfields.fun/reference/official-links-and-contracts), plus the contract map and ABIs in the yieldfields.fun app code |
| Checking by hand | [Blockscout explorer](https://robinhoodchain.blockscout.com/) |

## Live data

`data/` holds a snapshot built by `scripts/build_data.py`. When the page opens it shows the snapshot at once, then reads every game event after the snapshot's last block straight from the Robinhood Chain RPC, decodes it exactly like the Python script and adds it to the daily numbers. It does the same again every 15 minutes, and also reads the contracts' current balances and settings, the pool price from DexScreener and the ETH price from DefiLlama. The line under the title says up to which block the numbers go.

The public RPC limits how often it can be asked. Its "429 Too Many Requests" answer carries a broken CORS header (`*,*`), so a browser reports it as a failed request. The page therefore asks for everything in a few combined requests and waits and tries again when one fails.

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

It takes about a minute, or longer when the RPC asks it to slow down. It reads all logs of the game's contracts, finds the first block of every UTC day (kept in `data/day_blocks.json`), adds daily ETH prices and writes `daily.json`, `state.json`, `params.json`, `players.json`, `contracts.json` and `chain.json`. `data/events.json` is the hand-written part of the timeline. `js/yf-chain.js` decodes events the same way as `build_data.py`, so change both if you change how something is counted.

## Automatic updates

`.github/workflows/update-data.yml` rebuilds `data/` four times a day and commits it, and runs once after every change to the builder. To run it by hand: **Actions → Update data → Run workflow**. If the push step fails with a permission error, open **Settings → Actions → General → Workflow permissions** and choose **Read and write permissions**.

## Publish with GitHub Pages

**Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main`, folder `/ (root)` → Save.** The site then appears at `https://<your-user>.github.io/<repo-name>/`.

## How things are counted

- **Spent on seed packs:** ETH in The Cornhub's `PacksPurchased` events. A pack is worth 100% of its price on average (99.5% before Dec 11, 2026), so the game does not earn on packs; that ETH pays for the crops players sell later.
- **Paid back for crops:** ETH paid by the Broker plus the ETH the Farmer spent buying $YIELD for the player (crop value minus Co-op Dues), from `VegetablesSold` events.
- **Fees:** Co-op Dues (`VegetablesSold` fee); every $YIELD tax the pool hook collected (`TaxCollected`: 1% on buys and 2% on sells since Dec 18, 2026, 2% and 3% before, the extra sell tax during heavy selling, the launch tax); the 5% royalty on Founding Deeds (Royalty splitter) and on items; the 5% marketplace fee; Truffle Pigs and Fert Decks.
- **Item royalties and the marketplace fee** are paid in USDG straight to the team wallet (until Dec 7, 2026 partly to an earlier royalty wallet, `0x1e66…9d2f`). They are read from USDG transfers into those two wallets and turned into ETH at that day's price. A transfer of $1,000 or more is the team moving its own money and is not counted.
- **Where fees go:** the splitters' `Distributed` events, the hook's `TaxesForwarded` events, The Cornhub's fee destination at the time of each sale, and deed staking's `BackingReceived` events. The team's cut is the TEAM share of both splitters, the item and marketplace fees, and the first 223 pig fees, paid while The Cornhub still sent fees to the team wallet.
- **Farmers Co-op:** the buyback vault's `Buyback` events (ETH spent, including the 0.1% caller reward). What it burned is what it bought minus what it sent to truffles and deeds, which matches the drop in the token's total supply. Its launch seed, 181 ETH, came from the team wallet on Dec 1, 2026 as a plain transfer without an event ([transaction](https://robinhoodchain.blockscout.com/tx/0xabf6f2ac403d3c6267780637bda44a1d02c7953ae53ea2136054624236a4c59e)).
- **Money into $YIELD:** every `Swap` on the YIELD/ETH Uniswap v4 pool, grouped by who called the pool: The Cornhub (the Farmer), the Co-op vault or anyone else ("traders"). Taxes are counted under fees, not here.
- **Players:** distinct wallets in The Cornhub's events (packs, pigs, crop sales). One person can use several wallets.
- **Days** are UTC days. Dollar values use DefiLlama's ETH price of that day; today uses the current price.
- **Deed sale:** 2,338 guaranteed-whitelist deeds at 0.1 ETH and 975 auction deeds at a final 0.9997 ETH raised 1,208.5 ETH (`withdrawn()` on the Founding Deeds contract). Reports of $8.3M assumed every deed paid the final auction price.

## Project structure

```
index.html            the page (static, d3 from jsDelivr)
css/farm.css          the farm look, day and night
js/yf-field.js        the pixel field in the header
js/yf-chain.js        reads new blocks from Robinhood Chain, DexScreener and DefiLlama in the browser
js/yf-app.js          loads data/, derives the numbers, draws everything, refreshes every 15 minutes
js/yf-helpers.js      formatting and chart helpers
fonts/                Nunito and Jersey 15, both under the SIL Open Font License
data/*.json           the snapshot, as {rows, meta}
scripts/build_data.py rebuilds data/ from the chain
.github/workflows/    automatic data updates
```

The pixel art is drawn for this page; none of the game's own art or logo is used.

An independent analysis, not affiliated with Yield Fields or Skarly. Not financial advice.
