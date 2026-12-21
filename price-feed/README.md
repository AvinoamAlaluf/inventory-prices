# Price feed (ADR-0010)

A daily job that turns the chains' public price-transparency files into a small static feed
for the app's "Compare prices". The prices are public by law; nothing about the household is
published. It has no dependencies: Node 24 runs the TypeScript directly.

```bash
node price-feed/run.ts out    # writes out/stores.json and out/prices/00.json … 99.json
```

- **Sources:** the chains in `config.json`: Shufersal (its own portal), and Rami Levy,
  Yochananof, Osher Ad and Tiv Taam (the shared Cerberus portal, logging in with each chain's
  public username and no password). Per chain: every store in the city (code 5000, or a
  name match where a chain writes no code), `extraStores` (413 = Shufersal ONLINE), and
  `stores` pinned by id for chains that publish a Stores file only now and then.
- **Runs on plain Node 24**, which only strips types: no enums or parameter properties
  (`node.test.ts` checks it).
- **Feed:** `stores.json` lists the stores; `prices/NN.json` holds, for each barcode ending in
  `NN`, `[storeIndex, price, promo?]` per store, and the same `updatedAt` as `stores.json`
  (indexes change from day to day, so the app never mixes days). A promotion is
  `[unitPrice, minQty, clubOnly, description]` when it can be counted, else `[description]`.
- **Tests:** `pnpm test` (in this repo) covers the parsing, the promotion rules and the feed.

## Owner setup (once)

1. Create a **public** GitHub repo (e.g. `inventory-prices`).
2. Copy this `price-feed/` folder into it, and `publish-prices.yml` to
   `.github/workflows/publish-prices.yml`.
3. Settings → Pages → Source: **GitHub Actions**. Then Actions → "Publish prices" → Run workflow.
4. In the app's `.env.local`, set `VITE_PRICES_BASE_URL=https://<user>.github.io/<repo>` and
   rebuild. The URL is public, not a secret.
