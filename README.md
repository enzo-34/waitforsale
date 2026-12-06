# WaitForSale (v1)

A small web app that looks up a PC game (Steam-focused), shows current prices across stores, and gives a **transparent, heuristic** estimate of whether waiting for a sale is likely to be worth it.

## What it does

- Search games via the [CheapShark API](https://apidocs.cheapshark.com/).
- Show current offers across stores (Steam-first, with an optional Steam-only filter).
- Show price context: all-time low (date + price) vs current best price vs normal price.
- Estimate sale likelihood for the next 14 / 30 / 90 days and the next major Steam seasonal sale window.
- Estimate **expected savings per day of waiting** (probability-weighted), with the formula shown in the UI.
- Save a local wishlist in `localStorage` (no account, no email).

## Run it locally

This app uses ES modules, so serve the folder over HTTP (don't open `index.html` directly as `file://`).

From this folder:

```powershell
npx --yes serve .
```

Then open the URL it prints (usually `http://localhost:3000`).

Alternatives: any static file server works (e.g. VS Code Live Server).

## Data source & limitations

- **Supported sources:** CheapShark (no key, default fallback) and IsThereAnyDeal (API key, recommended).
- **CheapShark limitation:** exposes current deals + the *all-time lowest price* (a single point), not a full day-by-day price history. The chart is a snapshot when using CheapShark.
- **ITAD:** provides real price-history points (`/games/history/v2`) and region-aware pricing. This is the preferred source.
- **Estimates are heuristics:** probabilities are based on simple, visible rules (historical-low discount depth, days since low, Steam seasonal sale calendar proximity, current discount). They are not guarantees.

## ITAD setup (local)

1. Copy `config.example.js` to `config.local.js`.
2. Set your API key and country:
   ```js
   window.WAITFORSALE_CONFIG = {
     itadApiKey: "YOUR_ITAD_API_KEY",
     dataSource: "itad",
     country: "US" // ISO 3166-1 alpha-2 (e.g. BR, DE, US)
   };
   ```
3. `config.local.js` is gitignored — do not commit it.

## Publishing / API keys (important)

- **Do not put API keys in a public GitHub repo or client-side code.** People scrape GitHub for keys (this is real).
- A static GitHub Pages site cannot safely hide a key embedded in JS (anyone can read it in DevTools/network/source).
- Safe options for publishing:
  - **Recommended:** use the included proxy (keeps the key on the server). See below.
  - **Personal-use option:** let each user paste their own key in the UI (stored in localStorage).
- If a key was shared publicly, regenerate it on https://isthereanydeal.com/apps/my/.

## Proxy (plain English)

The problem: the website runs in the user's browser, so any key inside it is visible.

The proxy fix:
1. Your website asks **your proxy** for data.
2. Your proxy adds your ITAD API key (stored as a secret) and asks ITAD.
3. ITAD answers the proxy, the proxy answers your website.

The key only lives on the proxy, never in the website.

```
Browser (GitHub Pages) -> your proxy (has secret key) -> IsThereAnyDeal API
```

### Included Cloudflare Worker proxy (free tier is enough)

Files: `worker/worker.js` and `worker/wrangler.toml`.

One-time setup (you do this once on your machine):
```powershell
npm install -g wrangler
wrangler login
cd worker
wrangler secret put ITAD_API_KEY
# paste your ITAD key when prompted (it is stored as a secret, not in code)
wrangler deploy
```

After deploy, wrangler prints a URL like:
`https://waitforsale-itad-proxy.yourname.workers.dev`

Put that URL in `config.js` (safe to commit, no key) for the published site:
```js
proxyBaseUrl: "https://waitforsale-itad-proxy.yourname.workers.dev",
```
(For local dev you can keep using `config.local.js` with your `itadApiKey` instead.)

When `proxyBaseUrl` is set, the browser **does not** send the ITAD key — the worker does.

For local-only use you can skip the proxy and keep using `itadApiKey` in `config.local.js` (gitignored).

## Project layout

- `index.html` — markup
- `styles.css` — styles
- `app.js` — data layer, prediction heuristic, chart, UI wiring
