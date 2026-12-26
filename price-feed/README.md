# Price feed (ADR-0010)

A daily job that turns the chains' public price-transparency files into a small static feed
for the app's "Compare prices". The prices are public by law; nothing about the household is
published. It has no dependencies: Node 24 runs the TypeScript directly.

```bash
node price-feed/run.ts out    # writes out/stores.json, and 00.json … 99.json in out/prices and out/names
```

- **Sources:** the chains in `config.json`: Shufersal (its own portal), and Rami Levy,
  Yochananof, Osher Ad and Tiv Taam (the shared Cerberus portal, logging in with each chain's
  public username and no password), and Victory and Machsanei HaShuk (the laibcatalog portal, a
  JSON API with no login; empty overnight, so the job runs at 07:30 UTC). Per chain: every store in the city (code 5000, or a
  name match where a chain writes no code), `extraStores` (413 = Shufersal ONLINE), and
  `stores` pinned by id for chains that publish a Stores file only now and then.
- **Runs on plain Node 24**, which only strips types: no enums or parameter properties
  (`node.test.ts` checks it).
- **Feed:** `stores.json` lists the stores; `prices/NN.json` holds, for each barcode ending in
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

## Updating the public repo

When this folder changes, copy it again, and `publish-prices.yml` too if it changed (its schedule
and its permissions did with the laibcatalog chains). Then run Actions → "Publish prices".

## Owner setup (once)

1. Create a **public** GitHub repo (e.g. `inventory-prices`).
2. Copy this `price-feed/` folder into it, and `publish-prices.yml` to
   `.github/workflows/publish-prices.yml`.
3. Settings → Pages → Source: **GitHub Actions**. Then Actions → "Publish prices" → Run workflow.
4. In the app's `.env.local`, set `VITE_PRICES_BASE_URL=https://<user>.github.io/<repo>` and
   rebuild. The URL is public, not a secret.
