# Price feed (ADR-0010)

A daily job that turns the chains' public price-transparency files into a small static feed
for the app's "Compare prices". The prices are public by law; nothing about the household is
published. It has no dependencies: Node 24 runs the TypeScript directly.

```bash
node price-feed/run.ts out    # writes out/stores.json, and 00.json … 99.json in out/prices and out/names
node price-feed/run.ts --only laib laib.json          # just these chains, packed into one file
node price-feed/run.ts out --given laib=laib.json     # the feed, with these chains from that file
```

- **Sources:** the chains in `config.json`: Shufersal (its own portal), and Rami Levy,
  Yochananof, Osher Ad and Tiv Taam (the shared Cerberus portal, logging in with each chain's
  public username and no password), and Victory and Machsanei HaShuk (the laibcatalog portal, a
  JSON API with no login; empty overnight, and read on a Mac, see below). Per chain: every store in the city (code 5000, or a
  name match where a chain writes no code), `extraStores` (413 = Shufersal ONLINE), and
  `stores` pinned by id for chains that publish a Stores file only now and then.
- **Runs on plain Node 24**, which only strips types: no enums or parameter properties
  (`node.test.ts` checks it).
- **Feed:** `stores.json` lists the stores, each with the time its prices were read (`updatedAt`);
  `prices/NN.json` holds, for each barcode ending in
  `NN`, `[storeIndex, price, promo?]` per store, and the same `updatedAt` as `stores.json`
  (indexes change from day to day, so the app never mixes days). A promotion is
  `[unitPrice, minQty, clubOnly, description]` when it can be counted, else `[description]`.
- **Names:** `names/NN.json` holds `[barcode, name, size, stores]` for every product with a word in
  shard `NN`, so the app can find a product that has no barcode (`names.ts`).
- **When something fails:** the rest goes on, and the run shows a warning. A store without prices is
  skipped; a chain is left after two stores in a row that can't be reached; downloading stops after
  20 minutes. With under half of the stores (counting those of a chain that failed), nothing is
  published and yesterday's feed stays. Downloads over 50 MB, or 100 MB unpacked, are refused.
- **Tests:** `pnpm test` (in this repo) covers the parsing, the promotion rules and the feed.

## The chains read on a Mac

GitHub's servers can't reach the laibcatalog portal (Victory, Machsanei HaShuk), so a Mac in Israel
reads these two chains once a day and pushes one file, `laib.json`, to the public repo's `mac-prices`
branch. That branch always has a single commit, which each run replaces. The GitHub job takes the file
from there and doesn't contact that portal.

```bash
node price-feed/mac.ts run --dry-run       # read the two chains, publish nothing
node price-feed/mac.ts install https://github.com/<user>/<repo>.git
node price-feed/mac.ts uninstall           # turn it off
```

- **`install`** copies this folder to `~/Library/Application Support/inventory-prices` and adds a
  schedule (`~/Library/LaunchAgents/inventory-prices.laib.plist`). It also runs at once if today's run
  is due. Install again after this folder changes, or after removing the Node version it was installed with.
- **When:** 09:40, and again at 12:40 and 16:40 if the day has no published run yet. A time missed while
  the Mac slept runs when it wakes; one missed while it was off runs at the next login. Never before
  09:30 Israel time, and nothing more once the day's file is published.
- **Sign-in:** git's saved sign-in on the Mac. No key or token is written anywhere. The public commit has
  a neutral author, not the owner's name or email.
- **`uninstall`** removes the schedule and the copy. The log (`~/Library/Logs/inventory-prices.log`) and
  the branch stay; the branch's file is ignored once it is 3 days old.
- **The file is untrusted input** to the GitHub job (`given.ts`): at most 20 MB, under 3 days old, only
  the chains it is meant for, and every field checked. Odd rows are dropped. With no usable file, the
  two chains are left out with a warning and the others are published.
- **A failed run** publishes nothing and says why in the log. A scheduled one tries three times, two
  minutes apart, because a Mac that just woke may not be online yet. If only one of the chains fails, the
  other is published and the next time of the day tries both again. The last file stays in use until it is
  3 days old, and the app shows its date.

## Updating the public repo

When this folder changes, copy it again, and `publish-prices.yml` too if it changed (its schedule
changed, and it takes the Mac's file). Then run Actions → "Publish prices", and `mac.ts install` on
the Mac.

## Owner setup (once)

1. Create a **public** GitHub repo (e.g. `inventory-prices`).
2. Copy this `price-feed/` folder into it, and `publish-prices.yml` to
   `.github/workflows/publish-prices.yml`.
3. Settings → Pages → Source: **GitHub Actions**. Then Actions → "Publish prices" → Run workflow.
4. In the app's `.env.local`, set `VITE_PRICES_BASE_URL=https://<user>.github.io/<repo>` and
   rebuild. The URL is public, not a secret.
