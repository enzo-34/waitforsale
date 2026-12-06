/**
 * WaitForSale - first version
 * Data source: CheapShark (swap-friendly). Designed to move to ITAD later.
 *
 * CheapShark gives: current deals + cheapest-ever price/date (not a full time series).
 * The prediction is a transparent heuristic, not a guarantee.
 */

const USER_CONFIG = window.WAITFORSALE_CONFIG || {};

const CONFIG = {
  dataSource: USER_CONFIG.dataSource || 'itad', // 'itad' | 'cheapshark' (fallback)
  itadApiKey: USER_CONFIG.itadApiKey || '',
  itadBase: 'https://api.isthereanydeal.com',
  proxyBaseUrl: (USER_CONFIG.proxyBaseUrl || '').replace(/\/$/, ''),
  country: (USER_CONFIG.country || 'US').toUpperCase(),
  apiBase: 'https://www.cheapshark.com/api/1.0',
  cheapSharkSite: 'https://www.cheapshark.com',
  currency: 'USD',
  locale: 'en-US',
  // Steam storeID in CheapShark is "1"
  steamStoreId: '1',
  wishlistKey: 'waitforsale.wishlist.v1',
};

const TRUSTED_STORE_PATTERNS = [
  'steam',
  'gog',
  'epic',
  'humble',
  'ubisoft',
  'ea app',
  'ea store',
  'origin',
  'microsoft store',
  'xbox',
  'blizzard',
  'battle.net',
  'battlenet',
  'rockstar',
  'playstation store',
  'nintendo',
  'itch.io',
];

function isTrustedStoreName(name, storeID) {
  if (String(storeID) === String(CONFIG.steamStoreId)) return true;
  const n = String(name || '').toLowerCase().trim();
  if (!n) return false;
  return TRUSTED_STORE_PATTERNS.some((p) => n.includes(p));
}

let activeCurrency = CONFIG.currency;

const $ = (id) => document.getElementById(id);

const state = {
  stores: [],
  storesById: new Map(),
  currentGame: null,   // normalized game object
  currentView: null,   // { game, prediction }
  chart: null,
  chartRange: 'all',
  fullHistory: null,
  searchAbort: null,
};

/* ----------------------------- utilities ----------------------------- */

function money(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '—';
  return new Intl.NumberFormat(CONFIG.locale, {
    style: 'currency',
    currency: activeCurrency || CONFIG.currency,
    maximumFractionDigits: 2,
  }).format(num);
}

function pct(n, digits = 0) {
  if (!Number.isFinite(n)) return '—';
  return `${n.toFixed(digits)}%`;
}

function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

function daysBetween(a, b) {
  const ms = 24 * 60 * 60 * 1000;
  return Math.round((b - a) / ms);
}

function fmtDate(tsSeconds) {
  if (!tsSeconds) return 'unknown date';
  const d = new Date(tsSeconds * 1000);
  return d.toLocaleDateString(CONFIG.locale, { year: 'numeric', month: 'short', day: 'numeric' });
}

function fmtDateShort(d) {
  return d.toLocaleDateString(CONFIG.locale, { month: 'short', day: 'numeric', year: 'numeric' });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

function uid() {
  return Math.random().toString(36).slice(2, 10);
}

/* -------------------------- data layer (swap) ------------------------- */
/*
 * To swap to IsThereAnyDeal later:
 * - implement the same functions (searchGames, getGameDetail, getStores)
 * - return the same normalized shape used by the UI.
 * - getPriceHistory() can return a real time series for the chart.
 */


async function apiGet(path, params = {}) {
  const url = new URL(CONFIG.apiBase + path);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, v);
  }
  const res = await fetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`API error ${res.status}${text ? `: ${text.slice(0, 140)}` : ''}`);
  }
  return res.json();
}

/* -------------------------- ITAD data layer -------------------------- */

function itadHeaders() {
  return { 'Accept': 'application/json', 'Content-Type': 'application/json' };
}

function itadBaseUrl() {
  // When using a proxy, the browser calls the proxy (which adds the key server-side).
  // The proxy expects paths like /itad/games/search/v1...
  if (CONFIG.proxyBaseUrl) return CONFIG.proxyBaseUrl + '/itad';
  return CONFIG.itadBase;
}

async function itadGet(path, params = {}) {
  const usingProxy = !!CONFIG.proxyBaseUrl;
  if (!usingProxy && !CONFIG.itadApiKey) throw new Error('ITAD API key is missing. Add it to config.local.js (local) or set proxyBaseUrl (published).');
  const url = new URL(itadBaseUrl() + path);
  if (!usingProxy) url.searchParams.set('key', CONFIG.itadApiKey);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((item) => url.searchParams.append(k, String(item)));
    else url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), { method: 'GET', headers: { 'Accept': 'application/json' } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ITAD ${res.status}${text ? `: ${text.slice(0, 160)}` : ''}`);
  }
  return res.json();
}

async function itadPost(path, params = {}, body = null) {
  const usingProxy = !!CONFIG.proxyBaseUrl;
  if (!usingProxy && !CONFIG.itadApiKey) throw new Error('ITAD API key is missing. Add it to config.local.js (local) or set proxyBaseUrl (published).');
  const url = new URL(itadBaseUrl() + path);
  if (!usingProxy) url.searchParams.set('key', CONFIG.itadApiKey);
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) v.forEach((item) => url.searchParams.append(k, String(item)));
    else url.searchParams.set(k, String(v));
  }
  const res = await fetch(url.toString(), {
    method: 'POST',
    headers: itadHeaders(),
    body: body === null ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ITAD ${res.status}${text ? `: ${text.slice(0, 160)}` : ''}`);
  }
  return res.json();
}

function useITAD() {
  return CONFIG.dataSource === 'itad' && (!!CONFIG.itadApiKey || !!CONFIG.proxyBaseUrl);
}

async function getStores() {
  if (useITAD()) return getStoresITAD();
  return getStoresCheapShark();
}

async function searchGames(title) {
  if (useITAD()) return searchGamesITAD(title);
  return searchGamesCheapShark(title);
}

async function getGameDetail(gameID) {
  if (useITAD()) return getGameDetailITAD(gameID);
  return getGameDetailCheapShark(gameID);
}

async function getPriceHistory(game) {
  if (useITAD()) return getPriceHistoryITAD(game);
  return getPriceHistoryCheapShark(game);
}

/* ----------------------- CheapShark implementation -------------------- */

async function getStoresCheapShark() {
  const raw = await apiGet('/stores');
  return (raw || [])
    .filter((s) => String(s.isActive) === '1')
    .map((s) => ({
      id: String(s.storeID),
      name: s.storeName,
      icon: s.images?.icon ? CONFIG.cheapSharkSite + s.images.icon : '',
      logo: s.images?.logo ? CONFIG.cheapSharkSite + s.images.logo : '',
    }));
}

async function searchGamesCheapShark(title) {
  const raw = await apiGet('/games', { title, limit: 12 });
  return (raw || []).map((g) => ({
    gameID: String(g.gameID),
    steamAppID: g.steamAppID ? String(g.steamAppID) : null,
    title: g.external,
    cheapest: Number(g.cheapest),
    thumb: g.thumb || '',
    source: 'cheapshark',
  }));
}

async function getGameDetailCheapShark(gameID) {
  const raw = await apiGet('/games', { id: String(gameID) });
  const info = raw?.info || {};
  const deals = (raw?.deals || []).map((d) => ({
    storeID: String(d.storeID),
    dealID: d.dealID,
    price: Number(d.price),
    retailPrice: Number(d.retailPrice),
    savings: Number(d.savings),
    url: CONFIG.cheapSharkSite + '/redirect?dealID=' + encodeURIComponent(d.dealID),
    shopName: null,
  }));
  deals.sort((a, b) => a.price - b.price || b.savings - a.savings);
  return {
    gameID: String(gameID),
    title: info.title || 'Unknown game',
    steamAppID: info.steamAppID ? String(info.steamAppID) : null,
    thumb: info.thumb || '',
    cheapestPriceEver: {
      price: Number(raw?.cheapestPriceEver?.price),
      date: raw?.cheapestPriceEver?.date ? Number(raw.cheapestPriceEver.date) : null,
    },
    deals,
    source: 'cheapshark',
  };
}

async function getPriceHistoryCheapShark(game) {
  const points = [];
  const now = new Date();
  if (game.cheapestPriceEver?.date && Number.isFinite(game.cheapestPriceEver.price)) {
    points.push({ date: new Date(game.cheapestPriceEver.date * 1000), price: game.cheapestPriceEver.price, label: 'Historical low', kind: 'low' });
  }
  const best = getBestDeal(game.deals, false);
  if (best) points.push({ date: now, price: best.price, label: 'Current best', kind: 'current' });
  const steam = getBestDeal(game.deals, true);
  if (steam && (!best || steam.storeID !== best.storeID || steam.price !== best.price)) {
    points.push({ date: new Date(now.getTime() + 3600000), price: steam.price, label: 'Current Steam', kind: 'steam' });
  }
  points.sort((a, b) => a.date - b.date);
  return {
    source: 'cheapshark',
    complete: false,
    points,
    note: 'Only limited price points are available from this source. The chart plots the real points we have.',
  };
}

/* ------------------------- ITAD implementation ----------------------- */

async function getStoresITAD() {
  const raw = await itadGet('/service/shops/v1', { country: CONFIG.country });
  const list = Array.isArray(raw) ? raw : (raw?.data || raw?.shops || []);
  return list.map((s) => ({
    id: String(s.id ?? s.shop_id ?? ''),
    name: s.title || s.name || ('Shop ' + s.id),
    icon: '',
    logo: '',
  })).filter((s) => s.id);
}

async function searchGamesITAD(title) {
  const raw = await itadGet('/games/search/v1', { title, results: 15 });
  const list = Array.isArray(raw) ? raw : (raw?.data || []);
  return list.map((g) => ({
    gameID: String(g.id),
    steamAppID: null,
    title: g.title || g.slug || 'Unknown',
    cheapest: NaN,
    thumb: g.assets?.boxart || g.assets?.banner145 || g.assets?.banner300 || '',
    source: 'itad',
    itadSlug: g.slug || null,
  }));
}

function normalizeItadDeal(d) {
  const price = d && d.price ? d.price.amount : undefined;
  const regular = d && d.regular ? d.regular.amount : undefined;
  const cut = typeof (d && d.cut) === 'number' ? d.cut : (Number.isFinite(Number(price)) && Number.isFinite(Number(regular)) && Number(regular) > 0 ? (1 - Number(price) / Number(regular)) * 100 : 0);
  const shop = d && d.shop ? d.shop : {};
  return {
    storeID: String(shop.id ?? ''),
    dealID: (d && d.deal && d.deal.id) || '',
    price: Number(price),
    retailPrice: Number(regular),
    savings: Number(cut),
    url: (d && d.url) || '',
    shopName: shop.name || null,
    drm: ((d && d.drm) || []).map((x) => x.name).filter(Boolean),
    platforms: ((d && d.platforms) || []).map((x) => x.name).filter(Boolean),
  };
}

async function getGameDetailITAD(gameID) {
  const [overviewRaw, pricesRaw, infoRaw] = await Promise.all([
    itadPost('/games/overview/v2', { country: CONFIG.country, vouchers: true }, [gameID]).catch(() => null),
    itadPost('/games/prices/v3', { country: CONFIG.country, deals: false, vouchers: true }, [gameID]).catch(() => null),
    itadGet('/games/info/v2', { id: gameID }).catch(() => null),
  ]);

  const overview = Array.isArray(overviewRaw) ? (overviewRaw[0] || null) : (overviewRaw && overviewRaw.prices ? overviewRaw : (overviewRaw && overviewRaw.data && overviewRaw.data[0]) || null);
  const pricesEntry = Array.isArray(pricesRaw) ? (pricesRaw[0] || null) : (pricesRaw && pricesRaw.data && pricesRaw.data[0]) || null;

  let ov = overview;
  if (overview && Array.isArray(overview.prices)) ov = overview.prices.find((p) => p.id === gameID) || overview.prices[0] || null;
  if (overview && overview.id === gameID) ov = overview;

  const dealsRaw = (pricesEntry && pricesEntry.deals) || (ov && ov.deals) || [];
  const deals = dealsRaw.map(normalizeItadDeal).filter((d) => Number.isFinite(d.price));
  deals.sort((a, b) => a.price - b.price || b.savings - a.savings);

  const current = (ov && ov.current) || null;
  const lowest = (ov && ov.lowest) || null;

  let lowestPrice = lowest && lowest.price ? lowest.price.amount : undefined;
  let lowestTs = lowest && lowest.timestamp ? Math.floor(new Date(lowest.timestamp).getTime() / 1000) : null;
  if (!Number.isFinite(Number(lowestPrice)) && pricesEntry && pricesEntry.historyLow && pricesEntry.historyLow.all && pricesEntry.historyLow.all.amount != null) {
    lowestPrice = Number(pricesEntry.historyLow.all.amount);
  }

  if (deals.length === 0 && current && current.price && current.price.amount != null) {
    deals.push({
      storeID: String(current.shop && current.shop.id != null ? current.shop.id : ''),
      dealID: '',
      price: Number(current.price.amount),
      retailPrice: Number(current.regular && current.regular.amount != null ? current.regular.amount : current.price.amount),
      savings: Number(current.cut != null ? current.cut : 0),
      url: current.url || '',
      shopName: (current.shop && current.shop.name) || null,
    });
  }

  const title = (infoRaw && infoRaw.title) || (ov && ov.title) || (current && current.title) || 'Unknown game';
  const steamAppID = infoRaw && infoRaw.appid ? String(infoRaw.appid) : null;
  const thumb = (infoRaw && infoRaw.assets && (infoRaw.assets.boxart || infoRaw.assets.banner400 || infoRaw.assets.banner300)) || '';

  const itadUrl = (infoRaw && infoRaw.urls && infoRaw.urls.game) || (infoRaw && infoRaw.slug ? 'https://isthereanydeal.com/game/' + infoRaw.slug + '/info/' : '');
  return {
    gameID: String(gameID),
    title,
    steamAppID,
    thumb,
    cheapestPriceEver: {
      price: Number.isFinite(Number(lowestPrice)) ? Number(lowestPrice) : NaN,
      date: lowestTs,
    },
    deals,
    appid: (infoRaw && infoRaw.appid) || steamAppID || null,
    slug: (infoRaw && infoRaw.slug) || '',
    itadUrl,
    source: 'itad',
    currency: (current && current.price && current.price.currency) || (pricesEntry && pricesEntry.deals && pricesEntry.deals[0] && pricesEntry.deals[0].price && pricesEntry.deals[0].price.currency) || 'USD',
  };
}

async function getPriceHistoryITAD(game) {
  // ITAD returns only the last 3 months by default unless `since` is provided.
  const since = '2010-01-01T00:00:00Z';
  // Try Steam-only first (shop 61 is commonly Steam on ITAD), then fall back to all shops.
  let raw = await itadGet('/games/history/v2', { id: game.gameID, country: CONFIG.country, shops: [61], since }).catch(() => null);
  let list = Array.isArray(raw) ? raw : (raw && raw.data) || [];
  if (!list.length) {
    raw = await itadGet('/games/history/v2', { id: game.gameID, country: CONFIG.country, since }).catch(() => null);
    list = Array.isArray(raw) ? raw : (raw && raw.data) || [];
  }

  const points = list.map((entry) => {
    const ts = entry.timestamp || entry.date || entry.time;
    const date = ts ? new Date(ts) : null;
    const priceObj = (entry.deal && entry.deal.price) || entry.price;
    const price = priceObj && typeof priceObj === 'object' ? priceObj.amount : priceObj;
    if (!date || !Number.isFinite(date.getTime()) || !Number.isFinite(Number(price))) return null;
    const shopName = (entry.deal && entry.deal.shop && entry.deal.shop.name) || (entry.shop && entry.shop.name) || '';
    const cut = entry.deal ? entry.deal.cut : undefined;
    const label = shopName ? (shopName + (typeof cut === 'number' ? (' (-' + cut + '%)') : '')) : 'Price';
    return { date: date, price: Number(price), label: label, kind: 'history', shopName: shopName, cut: cut };
  }).filter(Boolean).sort((a, b) => a.date - b.date);

  // compact noisy series
  const compact = [];
  for (const p of points) {
    const last = compact[compact.length - 1];
    if (last && Math.abs(last.price - p.price) < 0.01 && Math.abs(last.date.getTime() - p.date.getTime()) < 12 * 3600000) continue;
    compact.push(p);
  }

  const best = getBestDeal(game.deals, false);
  if (best && Number.isFinite(best.price)) {
    const now = new Date();
    const last = compact[compact.length - 1];
    if (!last || Math.abs(last.price - best.price) >= 0.01 || (now - last.date) > 3600000) {
      compact.push({ date: now, price: best.price, label: 'Current best', kind: 'current' });
    }
  }

  return {
    source: 'itad',
    complete: compact.length > 2,
    points: compact,
    note: compact.length > 2
      ? ('Price history from IsThereAnyDeal (' + CONFIG.country + '). Showing recorded price-change points (Steam preferred; falls back to all stores).')
      : 'ITAD history returned few points for this game/region; showing what was found.',
  };
}
/* --------------------------- deal helpers ---------------------------- */

function trustedDeals(deals) {
  const list = (deals || []).filter((d) => {
    const name = d.shopName || (state.storesById.get(String(d.storeID))?.name) || '';
    return isTrustedStoreName(name, d.storeID);
  });
  return list.length ? list : (deals || []);
}

function getBestDeal(deals, steamOnly) {
  const base = steamOnly ? (deals || []).filter((d) => String(d.storeID) === String(CONFIG.steamStoreId)) : trustedDeals(deals);
  if (!base.length) return null;
  return base.reduce((best, d) => (d.price < best.price ? d : best), base[0]);
}

function getSteamDeal(deals) {
  return deals.find((d) => d.storeID === CONFIG.steamStoreId) || null;
}

function getRetailPrice(deals) {
  // Prefer normal Steam price (what users expect as "normal price").
  const steam = getSteamDeal(deals);
  if (steam && Number.isFinite(steam.retailPrice) && steam.retailPrice > 0) return steam.retailPrice;
  // Fallback: most common retail among trusted stores, then any store.
  const trusted = (deals || []).filter((d) => {
    const name = d.shopName || (state.storesById.get(String(d.storeID))?.name) || '';
    return isTrustedStoreName(name, d.storeID);
  });
  const pool = (trusted.length ? trusted : (deals || []))
    .map((d) => d.retailPrice)
    .filter((v) => Number.isFinite(v) && v > 0);
  if (!pool.length) return null;
  const counts = new Map();
  for (const v of pool) {
    const k = Number(v).toFixed(2);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let best = null, bestCount = -1;
  for (const [k, c] of counts.entries()) {
    if (c > bestCount) { best = Number(k); bestCount = c; }
  }
  return best;
}

function storeName(storeID) {
  return state.storesById.get(String(storeID))?.name || `Store ${storeID}`;
}

/* ------------------------ prediction heuristic ------------------------ */
/*
 * Transparent, simple heuristic. Not ML. All assumptions are shown to the user.
 *
 * Inputs we actually have from CheapShark:
 * - current best price (and Steam price)
 * - retail price
 * - cheapest price ever + date
 * - current deals (discounts across stores)
 *
 * What we DON'T have: full sale frequency history. So we use:
 * - days since historical low as a weak cycle signal
 * - typical Steam seasonal sale calendar (public, predictable)
 * - observed discount depth (how much this title gets discounted)
 */

function nextSeasonalSales(fromDate) {
  // Approximate windows (month is 0-based). These are typical; exact dates vary yearly.
  // We generate windows for the current and next year.
  const year = fromDate.getFullYear();
  const windows = [];
  const defs = [
    { name: 'Spring Sale',        month: 2,  day: 14, duration: 7  }, // mid March
    { name: 'Summer Sale',        month: 5,  day: 26, duration: 14 }, // late June
    { name: 'Autumn Sale',        month: 10, day: 25, duration: 7  }, // late Nov
    { name: 'Winter Sale',        month: 11, day: 19, duration: 14 }, // late Dec
  ];
  for (const y of [year, year + 1]) {
    for (const def of defs) {
      const start = new Date(y, def.month, def.day, 10, 0, 0);
      const end = new Date(start.getTime() + def.duration * 24 * 60 * 60 * 1000);
      windows.push({ name: def.name, start, end });
    }
  }
  // next upcoming (start in future or currently active)
  windows.sort((a, b) => a.start - b.start);
  const upcoming = windows.find((w) => w.end >= fromDate) || windows[windows.length - 1];
  const daysUntil = Math.max(0, daysBetween(fromDate, upcoming.start));
  const active = fromDate >= upcoming.start && fromDate <= upcoming.end;
  return { upcoming, daysUntil, active, all: windows };
}

function computePrediction(game) {
  const now = new Date();
  const deals = game.deals || [];
  const best = getBestDeal(deals, false);
  const steam = getSteamDeal(deals) || best;
  const retail = getRetailPrice(deals);
  const low = game.cheapestPriceEver;
  const hasLow = low && Number.isFinite(low.price) && low.date;
  const hasRetail = Number.isFinite(retail) && retail > 0;
  const currentPrice = best ? best.price : (steam ? steam.price : null);

  // Discount signals
  const currentDiscountPct = (hasRetail && currentPrice != null) ? clamp((1 - currentPrice / retail) * 100, 0, 100) : 0;
  const lowDiscountPct = (hasRetail && hasLow) ? clamp((1 - low.price / retail) * 100, 0, 100) : 0;
  const isOnSaleNow = currentDiscountPct >= 5;
  const isAtOrNearLow = hasLow && currentPrice != null && currentPrice <= low.price * 1.05;

  // Days since historical low
  const daysSinceLow = hasLow ? Math.max(0, daysBetween(new Date(low.date * 1000), now)) : null;

  // Expected sale discount (how much it usually drops when on sale)
  // Use observed low discount as the strongest signal; blend with current discount if on sale.
  let expectedSaleDiscountPct;
  if (lowDiscountPct > 0 && currentDiscountPct > 0) {
    expectedSaleDiscountPct = lowDiscountPct * 0.65 + currentDiscountPct * 0.35;
  } else if (lowDiscountPct > 0) {
    expectedSaleDiscountPct = lowDiscountPct * 0.75; // conservative: don't assume full low repeats soon
  } else if (currentDiscountPct > 0) {
    expectedSaleDiscountPct = currentDiscountPct;
  } else {
    expectedSaleDiscountPct = 25; // generic fallback
  }
  expectedSaleDiscountPct = clamp(expectedSaleDiscountPct, 5, 95);

  // A "typical sale" price estimate
  const typicalSalePrice = hasRetail
    ? Math.max(0, retail * (1 - expectedSaleDiscountPct / 100))
    : (currentPrice != null ? currentPrice * 0.8 : null);

  // Seasonal sale info
  const season = nextSeasonalSales(now);

  // --- Probability heuristic ---
  // Base: games that have gone on sale before tend to go on sale again.
  // We use a simple logistic-ish curve based on days since last known low.
  let base30 = 25; // neutral prior
  const reasons = [];

  if (hasLow && lowDiscountPct >= 10) {
    base30 += 15;
    reasons.push(`This game has been discounted before (historical low was ${pct(lowDiscountPct, 0)} off).`);
  } else if (hasLow) {
    base30 += 5;
    reasons.push('A historical low exists, but the observed discount was small.');
  } else {
    base30 -= 10;
    reasons.push('No historical low data was available; confidence is lower.');
  }

  if (daysSinceLow != null) {
    if (daysSinceLow > 180) { base30 += 20; reasons.push(`It's been ${daysSinceLow} days since the historical low — a repeat sale is more plausible.`); }
    else if (daysSinceLow > 90) { base30 += 12; reasons.push(`${daysSinceLow} days since the historical low.`); }
    else if (daysSinceLow > 45) { base30 += 5; reasons.push(`${daysSinceLow} days since the historical low (fairly recent).`); }
    else { base30 -= 10; reasons.push(`It hit its low only ${daysSinceLow} days ago, so another drop soon is less likely.`); }
  }

  if (isOnSaleNow && !isAtOrNearLow) {
    base30 -= 5;
    reasons.push('It\'s already on sale now (but not at its historical low).');
  }
  if (isAtOrNearLow) {
    base30 -= 15;
    reasons.push('Current price is at/near the historical low — waiting may not beat this.');
  }
  if (!isOnSaleNow && hasRetail && currentPrice != null && currentPrice >= retail * 0.98) {
    base30 += 8;
    reasons.push('It\'s at full price right now, so the next move is more likely down than up.');
  }

  // Seasonal proximity bump (applied per window)
  function seasonalBump(windowDays) {
    if (season.active) return 25;
    if (season.daysUntil <= windowDays) return 22;
    if (season.daysUntil <= windowDays + 15) return 10;
    return 0;
  }

  const p14 = clamp(base30 * 0.55 + seasonalBump(14) * 0.6, 2, 95);
  const p30 = clamp(base30 + seasonalBump(30), 3, 96);
  const p90 = clamp(base30 + 20 + seasonalBump(90) * 0.5 + (season.daysUntil <= 90 ? 10 : 0), 5, 98);
  const pSeason = season.active ? 99 : clamp(55 + (lowDiscountPct > 10 ? 20 : 0) + (daysSinceLow != null && daysSinceLow > 60 ? 10 : 0), 40, 95);

  // Expected savings per day of waiting (over 30 days window)
  const windowDays = 30;
  const refPrice = currentPrice != null ? currentPrice : retail;
  const expectedSalePrice = hasRetail ? Math.max(0, retail * (1 - expectedSaleDiscountPct / 100)) : (refPrice != null ? refPrice * 0.8 : 0);
  const savingsIfSale = refPrice != null ? Math.max(0, refPrice - expectedSalePrice) : 0;
  const expectedSavings30 = (p30 / 100) * savingsIfSale;
  const savingsPerDay = expectedSavings30 / windowDays;

  const savingsIfLow = (refPrice != null && hasLow) ? Math.max(0, refPrice - low.price) : 0;

  // Verdict
  let verdict, verdictClass, headline, body;
  if (isAtOrNearLow) {
    verdict = 'Buy now';
    verdictClass = 'buy';
    headline = 'This is at (or very near) its historical low.';
    body = `The current best price (${money(currentPrice)}) is about as low as we've seen it go (${money(low?.price)}). Waiting could save a little, but the risk of missing this price is real.`;
  } else if (isOnSaleNow && currentDiscountPct >= Math.max(20, lowDiscountPct * 0.7)) {
    verdict = 'Good time';
    verdictClass = 'buy';
    headline = 'It\'s on a solid sale right now.';
    body = `At ${pct(currentDiscountPct, 0)} off, this is a meaningful discount. It may go lower (historical low: ${hasLow ? money(low.price) : 'unknown'}), but this is already a decent buy if you want to play soon.`;
  } else if (p30 >= 55 && savingsPerDay >= 0.05) {
    verdict = 'Consider waiting';
    verdictClass = 'wait';
    headline = 'Waiting has a reasonable payoff.';
    body = `There's a decent chance of a sale in the next month, and the expected savings work out to about ${money(savingsPerDay)}/day of waiting. If you don't need to play today, waiting is defensible.`;
  } else if (p30 >= 40) {
    verdict = 'Your call';
    verdictClass = 'neutral';
    headline = 'It could go on sale, but the edge is small.';
    body = `The numbers don't strongly favor waiting or buying. If you'll play it now, buying is fine; if you can wait for the next seasonal sale (${season.upcoming.name}, ~${season.daysUntil} days away), that's the safer bet.`;
  } else {
    verdict = 'Buy if you want it';
    verdictClass = 'neutral';
    headline = 'No strong signal to wait.';
    body = `Based on the limited history we have, a near-term sale isn't especially likely. If you want to be patient, the next big window is ${season.upcoming.name} (about ${season.daysUntil} days away).`;
  }

  const confidence = (hasLow && hasRetail) ? 'medium confidence' : 'low confidence (limited data)';

  return {
    currentPrice,
    retail,
    low,
    steam,
    best,
    isOnSaleNow,
    isAtOrNearLow,
    currentDiscountPct,
    lowDiscountPct,
    expectedSaleDiscountPct,
    typicalSalePrice,
    daysSinceLow,
    season,
    p14, p30, p90, pSeason,
    savingsPerDay,
    savingsIfSale,
    savingsIfLow,
    expectedSavings30,
    windowDays,
    verdict,
    verdictClass,
    headline,
    body,
    confidence,
    reasons,
  };
}


/* ---------------------------- chart rendering ------------------------- */

function discountPct(price, retail) {
  if (!Number.isFinite(price) || !Number.isFinite(retail) || retail <= 0) return 0;
  return clamp((1 - price / retail) * 100, 0, 100);
}

function colorForDiscount(pct) {
  // 0% -> light blue, 30% -> teal/green, 60% -> orange, 90%+ -> red
  const t = clamp(pct / 90, 0, 1);
  const stops = [
    [0.00, [127, 183, 216]], // light blue
    [0.25, [107, 191, 138]], // green
    [0.50, [240, 163, 74]],  // orange
    [1.00, [217, 95, 74]],   // red
  ];
  let lo = stops[0], hi = stops[stops.length - 1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t >= stops[i][0] && t <= stops[i + 1][0]) { lo = stops[i]; hi = stops[i + 1]; break; }
  }
  const span = hi[0] - lo[0] || 1;
  const f = (t - lo[0]) / span;
  const r = Math.round(lo[1][0] + (hi[1][0] - lo[1][0]) * f);
  const g = Math.round(lo[1][1] + (hi[1][1] - lo[1][1]) * f);
  const b = Math.round(lo[1][2] + (hi[1][2] - lo[1][2]) * f);
  return 'rgb(' + r + ',' + g + ',' + b + ')';
}

function filterHistoryByRange(points, range) {
  if (!points.length || range === 'all') return points.slice();
  const now = new Date();
  const from = new Date(now);
  if (range === '1m') from.setMonth(from.getMonth() - 1);
  else if (range === '3m') from.setMonth(from.getMonth() - 3);
  else if (range === '6m') from.setMonth(from.getMonth() - 6);
  else if (range === '1y') from.setFullYear(from.getFullYear() - 1);
  else if (range === '3y') from.setFullYear(from.getFullYear() - 3);
  else return points.slice();
  const filtered = points.filter((p) => p.date >= from);
  // keep at least 2 points when possible so the chart isn't empty
  if (filtered.length < 2 && points.length >= 2) {
    // include the last point before range + all in range
    const before = points.filter((p) => p.date < from);
    if (before.length) return [before[before.length - 1], ...filtered];
  }
  return filtered.length ? filtered : points.slice(-2);
}

function setActiveRangeButton(range) {
  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-range') === range);
  });
}

function renderChart(history, game) {
  const canvas = $('priceChart');
  const ctx = canvas.getContext('2d');
  if (state.chart) {
    state.chart.destroy();
    state.chart = null;
  }

  const retail = getRetailPrice(game.deals);
  const allPoints = (history.points || []).slice().sort((a, b) => a.date - b.date);
  state.fullHistory = { history, game, allPoints };

  const range = state.chartRange || 'all';
  setActiveRangeButton(range);
  const points = filterHistoryByRange(allPoints, range);

  let chartLabels = points.map((p) => p.date);
  let chartPrices = points.map((p) => p.price);
  let pointLabels = points.map((p) => p.label);

  if (points.length === 0 && Number.isFinite(retail)) {
    const now = new Date();
    chartLabels = [new Date(now.getTime() - 30 * 86400000), now];
    chartPrices = [retail, retail];
    pointLabels = ['Normal price', 'Normal price'];
  } else if (points.length === 1) {
    const p = points[0];
    const now = new Date();
    if (p.kind === 'low') {
      chartLabels = [p.date, now];
      chartPrices = [p.price, getBestDeal(game.deals, false)?.price ?? p.price];
      pointLabels = [p.label, 'Current best'];
    } else {
      chartLabels = [new Date(now.getTime() - 30 * 86400000), p.date];
      chartPrices = [p.price, p.price];
      pointLabels = ['(no earlier data)', p.label];
    }
  }

  // Determine lowest price in the FULL history (not just visible range)
  let lowestPrice = Infinity;
  for (const p of allPoints) {
    if (Number.isFinite(p.price) && p.price < lowestPrice) lowestPrice = p.price;
  }
  if (!Number.isFinite(lowestPrice) && Number.isFinite(game.cheapestPriceEver?.price)) lowestPrice = game.cheapestPriceEver.price;

  const pointColors = chartPrices.map((price, i) => {
    const label = pointLabels[i] || '';
    const isLow = (Number.isFinite(lowestPrice) && Math.abs(price - lowestPrice) < 0.01) || label.toLowerCase().includes('historical low');
    if (isLow) return '#f2c14e'; // golden
    const d = discountPct(price, retail);
    return colorForDiscount(d);
  });
  const dense = chartPrices.length > 80;
  const pointRadii = chartPrices.map((price, i) => {
    const label = pointLabels[i] || '';
    const isLow = (Number.isFinite(lowestPrice) && Math.abs(price - lowestPrice) < 0.01) || label.toLowerCase().includes('historical low');
    if (isLow) return 6;
    return dense ? 2 : 3;
  });
  const pointBorderColors = chartPrices.map((price, i) => {
    const label = pointLabels[i] || '';
    const isLow = (Number.isFinite(lowestPrice) && Math.abs(price - lowestPrice) < 0.01) || label.toLowerCase().includes('historical low');
    return isLow ? '#c48a12' : '#fffdf9';
  });
  const pointHoverRadii = chartPrices.map((price, i) => {
    const label = pointLabels[i] || '';
    const isLow = (Number.isFinite(lowestPrice) && Math.abs(price - lowestPrice) < 0.01) || label.toLowerCase().includes('historical low');
    if (isLow) return 7;
    return dense ? 4 : 5;
  });

  const datasets = [
    {
      label: 'Price',
      data: chartPrices,
      borderColor: '#5a8f7a',
      backgroundColor: 'rgba(90,143,122,0.07)',
      pointBackgroundColor: pointColors,
      pointBorderColor: pointBorderColors,
      pointBorderWidth: 2,
      pointRadius: pointRadii,
      pointHoverRadius: pointHoverRadii,
      fill: true,
      tension: 0.15,
      borderWidth: 2,
      segment: {
        borderColor: (ctx) => {
          const i = ctx.p1DataIndex;
          const price = chartPrices[i];
          if (!Number.isFinite(price)) return '#5a8f7a';
          return colorForDiscount(discountPct(price, retail));
        },
      },
    },
  ];

  if (Number.isFinite(retail) && retail > 0) {
    datasets.push({
      label: 'Steam normal price',
      data: chartLabels.map(() => retail),
      borderColor: '#c8ccc7',
      borderDash: [5, 4],
      borderWidth: 1.4,
      pointRadius: 0,
      pointHoverRadius: 0,
      fill: false,
    });
  }

  const chartLabelStrings = chartLabels.map((d) =>
    d instanceof Date ? d.toLocaleDateString(CONFIG.locale, { month: 'short', day: 'numeric', year: 'numeric' }) : String(d)
  );

  state.chart = new Chart(ctx, {
    type: 'line',
    data: { labels: chartLabelStrings, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'nearest', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: '#1f2a26',
          padding: 10,
          displayColors: false,
          callbacks: {
            title(items) {
              const idx = items[0]?.dataIndex;
              const d = chartLabels[idx];
              if (d instanceof Date) return d.toLocaleDateString(CONFIG.locale, { year: 'numeric', month: 'short', day: 'numeric' });
              return chartLabelStrings[idx] || '';
            },
            label(item) {
              const idx = item.dataIndex;
              const name = item.datasetIndex === 0 ? (pointLabels[idx] || 'Price') : item.dataset.label;
              const price = item.parsed.y;
              const d = discountPct(price, retail);
              const extra = (item.datasetIndex === 0 && Number.isFinite(retail) && retail > 0)
                ? ' (' + (d > 0 ? '-' + pct(d, 0) : 'no discount') + ')'
                : '';
              return name + ': ' + money(price) + extra;
            },
          },
        },
      },
      scales: {
        x: {
          type: 'category',
          ticks: {
            color: '#7a8580',
            font: { family: '"IBM Plex Mono", monospace', size: 11 },
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: 8,
          },
          grid: { color: '#e8e6df' },
        },
        y: {
          ticks: {
            color: '#7a8580',
            font: { family: '"IBM Plex Mono", monospace', size: 11 },
            callback(v) {
              try {
                return new Intl.NumberFormat(CONFIG.locale, { style: 'currency', currency: activeCurrency || 'USD', maximumFractionDigits: 0 }).format(Number(v));
              } catch { return String(v); }
            },
          },
          grid: { color: '#e8e6df' },
          suggestedMin: 0,
        },
      },
    },
  });

  const rangeLabel = { '1m': 'last 1 month', '3m': 'last 3 months', '6m': 'last 6 months', '1y': 'last year', '3y': 'last 3 years', 'all': 'all time' }[range] || range;
  const baseNote = history.note || '';
  const countNote = points.length ? ('Showing ' + points.length + ' point' + (points.length === 1 ? '' : 's') + ' (' + rangeLabel + ').') : 'No points in this range.';
  $('chartNote').textContent = countNote + ' ' + baseNote;
  $('chartPill').textContent = history.complete ? 'full history' : 'limited history';
}

/* --------------------------- UI rendering ---------------------------- */

function showLoadingResults() {
  $('searchResults').innerHTML = '<div class="results-msg"><span class="loading-line"><span class="spinner" aria-hidden="true"></span>Searching…</span></div>';
}

function showSearchError(msg) {
  $('searchResults').innerHTML = `<div class="results-msg error">${escapeHtml(msg)}</div>`;
}

function renderSearchResults(games) {
  const el = $('searchResults');
  if (!games.length) {
    el.innerHTML = '<div class="results-msg">No games found. Try a different name.</div>';
    return;
  }
  const items = games.map((g) => {
    const thumb = g.thumb
      ? `<img class="result-thumb" src="${escapeHtml(g.thumb)}" alt="" loading="lazy">`
      : '<div class="result-thumb"></div>';
    const steam = g.steamAppID ? `Steam #${escapeHtml(g.steamAppID)}` : 'Non-Steam / unknown';
    return `
      <li class="result-item">
        <button class="result-btn" type="button" data-game-id="${escapeHtml(g.gameID)}">
          ${thumb}
          <span class="result-body">
            <span class="result-title">${escapeHtml(g.title)}</span>
            <span class="result-sub">${steam}</span>
          </span>
          <span class="result-price">${Number.isFinite(g.cheapest) ? money(g.cheapest) : (g.source === 'itad' ? 'ITAD' : '—')}</span>
        </button>
      </li>`;
  }).join('');
  el.innerHTML = `<ul class="results-list">${items}</ul>`;
  el.querySelectorAll('[data-game-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-game-id');
      const game = games.find((x) => x.gameID === id);
      if (game) selectGame(game.gameID, game.title);
    });
  });
}

function setStat(id, value, sub) {
  $(id).textContent = value;
  const subEl = $(id + 'Sub');
  if (subEl) subEl.textContent = sub || '';
}

function setHorizon(key, prob, note) {
  $('p' + key).textContent = pct(prob, 0);
  $('bar' + key).style.width = clamp(prob, 0, 100) + '%';
  $('note' + key).textContent = note;
}

function renderAssumptions(pred, game) {
  const season = pred.season;
  const lines = [];
  lines.push('<p><strong>This is a simple heuristic, not a guarantee.</strong> It uses only the data CheapShark exposes: current offers, normal price, and the all-time low (one point in time). It does not know the full sale history.</p>');
  lines.push('<ul>');
  lines.push(`<li>Current best price: <code>${money(pred.currentPrice)}</code>${pred.retail ? ` (normal ${money(pred.retail)}, ${pct(pred.currentDiscountPct, 0)} off)` : ''}.</li>`);
  if (pred.low && Number.isFinite(pred.low.price)) {
    lines.push(`<li>Historical low: <code>${money(pred.low.price)}</code> on ${fmtDate(pred.low.date)} (${pct(pred.lowDiscountPct, 0)} off normal). ${pred.daysSinceLow != null ? `${pred.daysSinceLow} days ago.` : ''}</li>`);
  } else {
    lines.push('<li>No historical low was available from the data source.</li>');
  }
  lines.push(`<li>Assumed "typical sale" discount: <code>${pct(pred.expectedSaleDiscountPct, 0)}</code> (a conservative blend of observed discounts).</li>`);
  lines.push(`<li>Next major Steam seasonal sale window (approx): <code>${escapeHtml(season.upcoming.name)}</code> around ${fmtDateShort(season.upcoming.start)} (${season.daysUntil} days away). Seasonal dates vary by year.</li>`);
  for (const r of pred.reasons) lines.push(`<li>${escapeHtml(r)}</li>`);
  lines.push('</ul>');
  lines.push(`<div class="formula">expected savings (30d) = P(sale in 30d) × max(0, current price − expected sale price)<br>= ${pct(pred.p30,0)} × max(0, ${money(pred.currentPrice)} − ${money(pred.typicalSalePrice)}) = ${money(pred.expectedSavings30)}<br>per day = ${money(pred.expectedSavings30)} / ${pred.windowDays} = ${money(pred.savingsPerDay)} / day</div>`);
  lines.push('<p style="margin-top:10px;color:#6a7570;">It ignores your personal value of playing now. If you\'ll get 30 days of fun out of it, that may outweigh the expected savings from waiting.</p>');
  $('assumptionsBody').innerHTML = lines.join('');
}

function safeDealUrl(game, d) {
  const isSteam = String(d.storeID) === String(CONFIG.steamStoreId);
  if (isSteam && game && game.appid) {
    return 'https://store.steampowered.com/app/' + encodeURIComponent(String(game.appid)) + '/';
  }
  // Prefer official/safe pages over third-party redirect links (some are flagged by ad/tracker blockers).
  if (game && game.itadUrl) return game.itadUrl;
  if (d.url && !/^https?:\/\/itad\.link\//i.test(d.url)) return d.url;
  return game && game.itadUrl ? game.itadUrl : '';
}

function renderDeals(game) {
  const tbody = $('dealsBody');
  const steamOnly = $('steamOnlyToggle').checked;
  const base = steamOnly ? (game.deals || []) : trustedDeals(game.deals || []);
  const deals = base.filter((d) => !steamOnly || String(d.storeID) === String(CONFIG.steamStoreId));
  const hiddenCount = (game.deals || []).length - trustedDeals(game.deals || []).length;
  const note = $('dealsNote');
  if (note) {
    if (steamOnly) note.textContent = 'Showing Steam offers only.';
    else note.textContent = hiddenCount > 0
      ? `Showing trusted stores only (${hiddenCount} other offer${hiddenCount === 1 ? '' : 's'} hidden).`
      : 'Showing trusted store offers.';
  }
  if (!deals.length) {
    tbody.innerHTML = `<tr><td colspan="5" class="table-empty">No offers found${steamOnly ? ' for Steam' : ''}.</td></tr>`;
    return;
  }
  tbody.innerHTML = deals.map((d) => {
    const name = d.shopName || storeName(d.storeID);
    const savings = clamp(d.savings, 0, 100);
    const discClass = savings >= 50 ? 'great' : savings >= 15 ? 'good' : savings > 0 ? '' : 'none';
    const discLabel = savings > 0 ? `-${pct(savings, 0)}` : '—';
    const dealUrl = safeDealUrl(game, d) || (d.dealID ? `${CONFIG.cheapSharkSite}/redirect?dealID=${encodeURIComponent(d.dealID)}` : '');
    const link = dealUrl
      ? `<a class="deal-link" href="${escapeHtml(dealUrl)}" target="_blank" rel="noreferrer noopener">View deal</a>`
      : '<span class="muted">—</span>';
    return `
      <tr>
        <td class="store-cell">${escapeHtml(name)}</td>
        <td class="price-cell">${money(d.price)}</td>
        <td class="retail-cell">${money(d.retailPrice)}</td>
        <td><span class="discount-pill ${discClass}">${discLabel}</span></td>
        <td>${link}</td>
      </tr>`;
  }).join('');
}

function renderGame(game, history, pred) {
  $('emptyState').classList.add('hidden');
  $('gameView').classList.remove('hidden');

  const thumb = $('gameThumb');
  thumb.src = game.thumb || '';
  thumb.alt = game.title ? `${game.title} cover` : '';
  thumb.style.visibility = game.thumb ? 'visible' : 'hidden';
  $('gameTitle').textContent = game.title;

  const links = [];
  if (game.steamAppID) {
    links.push(`<a class="game-link" href="https://store.steampowered.com/app/${encodeURIComponent(game.steamAppID)}/" target="_blank" rel="noreferrer noopener">Steam store</a>`);
    links.push(`<a class="game-link" href="https://steamdb.info/app/${encodeURIComponent(game.steamAppID)}/" target="_blank" rel="noreferrer noopener">SteamDB page</a>`);
  }
  if (game.source === 'itad') {
    links.push(`<a class="game-link" href="https://isthereanydeal.com/search/?q=${encodeURIComponent(game.title)}" target="_blank" rel="noreferrer noopener">IsThereAnyDeal</a>`);
  } else {
    links.push(`<a class="game-link" href="https://www.cheapshark.com/search#q:${encodeURIComponent(game.title)}" target="_blank" rel="noreferrer noopener">CheapShark</a>`);
  }
  $('gameLinks').innerHTML = links.join('');
  $('dataSourceBadge').textContent = game.source === 'itad' ? `ITAD (${CONFIG.country})` : 'CheapShark';

  const best = pred.best;
  setStat('statBestNow', best ? money(best.price) : '—', best ? `at ${storeName(best.storeID)}${pred.isOnSaleNow ? ` (${pct(pred.currentDiscountPct, 0)} off)` : ' (no sale detected)'}` : 'No active offers found');
  setStat('statLow', pred.low && Number.isFinite(pred.low.price) ? money(pred.low.price) : '—', pred.low?.date ? `on ${fmtDate(pred.low.date)}${pred.daysSinceLow != null ? ` (${pred.daysSinceLow} days ago)` : ''}` : 'No historical low recorded');
  setStat('statRetail', pred.retail ? money(pred.retail) : '—', pred.steam ? 'Steam normal price reference' : 'Normal/list price reference');

  const verdictEl = $('statVerdict');
  verdictEl.textContent = pred.verdict;
  verdictEl.className = 'stat-value verdict-value ' + (pred.verdictClass === 'buy' ? 'verdict-buy' : pred.verdictClass === 'wait' ? 'verdict-wait' : 'verdict-neutral');
  $('statVerdictSub').textContent = pred.confidence;

  $('confidencePill').textContent = pred.confidence;
  const icon = $('verdictIcon');
  icon.className = 'verdict-icon ' + pred.verdictClass;
  icon.textContent = pred.verdictClass === 'buy' ? '●' : pred.verdictClass === 'wait' ? '◷' : '◦';
  $('verdictHeadline').textContent = pred.headline;
  $('verdictBody').textContent = pred.body;

  setHorizon('14', pred.p14, 'Heuristic chance of any noticeable discount in 14 days.');
  setHorizon('30', pred.p30, 'Based on discount history + seasonal timing over 30 days.');
  setHorizon('90', pred.p90, 'Wider window; most Steam games see a sale within a few months.');
  const seasonLabel = pred.season.active
    ? `${pred.season.upcoming.name} is active now.`
    : `${pred.season.upcoming.name} starts around ${fmtDateShort(pred.season.upcoming.start)} (~${pred.season.daysUntil} days).`;
  $('pSeason').textContent = pred.season.active ? 'Now' : `~${pred.season.daysUntil}d`;
  $('barSeason').style.width = pred.season.active ? '100%' : clamp((1 - pred.season.daysUntil / 120) * 100, 6, 100) + '%';
  $('noteSeason').textContent = seasonLabel;

  $('savingsPerDay').textContent = money(pred.savingsPerDay);
  $('savingsPerDaySub').textContent = `Over ${pred.windowDays} days: ${money(pred.expectedSavings30)} expected (probability-weighted).`;
  $('savingsTypical').textContent = money(pred.savingsIfSale);
  $('savingsTypicalSub').textContent = `If it drops ~${pct(pred.expectedSaleDiscountPct, 0)} to about ${money(pred.typicalSalePrice)}.`;
  $('savingsLow').textContent = money(pred.savingsIfLow);
  $('savingsLowSub').textContent = pred.low && Number.isFinite(pred.low.price) ? `If it returns to ${money(pred.low.price)} (all-time low).` : 'No historical low known.';

  renderAssumptions(pred, game);
  renderDeals(game);
  try {
    renderChart(history, game);
  } catch (err) {
    console.error('Chart render failed', err);
    $('chartNote').textContent = 'Chart could not be rendered for this game. ' + (err?.message || '');
    $('chartPill').textContent = 'chart error';
  }
  syncWishlistButton(game.gameID);
}


/* ----------------------------- wishlist ------------------------------ */

function loadWishlist() {
  try {
    const raw = localStorage.getItem(CONFIG.wishlistKey);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function saveWishlist(list) {
  localStorage.setItem(CONFIG.wishlistKey, JSON.stringify(list.slice(0, 50)));
}

function isWishlisted(gameID) {
  return loadWishlist().some((g) => g.gameID === String(gameID));
}

function toggleWishlist(game) {
  const list = loadWishlist();
  const idx = list.findIndex((g) => g.gameID === String(game.gameID));
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.unshift({
      gameID: String(game.gameID),
      title: game.title,
      thumb: game.thumb || '',
      steamAppID: game.steamAppID || null,
      savedAt: new Date().toISOString(),
    });
  }
  saveWishlist(list);
  renderWishlist();
  syncWishlistButton(game.gameID);
}

function removeFromWishlist(gameID) {
  const list = loadWishlist().filter((g) => g.gameID !== String(gameID));
  saveWishlist(list);
  renderWishlist();
  if (state.currentGame && state.currentGame.gameID === String(gameID)) syncWishlistButton(gameID);
}

function syncWishlistButton(gameID) {
  const btn = $('wishlistBtn');
  const on = isWishlisted(gameID);
  btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  $('wishlistBtnLabel').textContent = on ? 'Saved locally' : 'Save locally';
}

function renderWishlist() {
  const el = $('wishlistList');
  const list = loadWishlist();
  if (!list.length) {
    el.innerHTML = '<p class="wishlist-empty">No saved games yet. Open a game and hit “Save locally”.</p>';
    return;
  }
  el.innerHTML = list.map((g) => `
    <div class="wish-item" role="button" tabindex="0" data-wish-id="${escapeHtml(g.gameID)}">
      ${g.thumb ? `<img class="wish-thumb" src="${escapeHtml(g.thumb)}" alt="" loading="lazy">` : '<div class="wish-thumb"></div>'}
      <span class="wish-body">
        <span class="wish-title">${escapeHtml(g.title)}</span>
        <span class="wish-meta">${g.steamAppID ? 'Steam #' + escapeHtml(g.steamAppID) : 'Saved game'}</span>
      </span>
      <button class="wish-remove" type="button" data-remove-id="${escapeHtml(g.gameID)}" aria-label="Remove ${escapeHtml(g.title)} from wishlist" title="Remove">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </div>
  `).join('');

  el.querySelectorAll('[data-wish-id]').forEach((item) => {
    const id = item.getAttribute('data-wish-id');
    const open = () => selectGame(id);
    item.addEventListener('click', (e) => {
      if (e.target.closest('[data-remove-id]')) return;
      open();
    });
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); }
    });
  });
  el.querySelectorAll('[data-remove-id]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      removeFromWishlist(btn.getAttribute('data-remove-id'));
    });
  });
}

/* --------------------------- actions / wiring ------------------------ */

async function handleSearch() {
  const q = $('searchInput').value.trim();
  if (!q) {
    $('searchResults').innerHTML = '<div class="results-msg">Type a game name to search.</div>';
    return;
  }
  $('searchBtn').disabled = true;
  showLoadingResults();
  try {
    const games = await searchGames(q);
    renderSearchResults(games);
  } catch (err) {
    console.error(err);
    showSearchError('Could not fetch results. ' + (err?.message || 'Unknown error') + '. CheapShark may be rate-limiting or blocking the request.');
  } finally {
    $('searchBtn').disabled = false;
  }
}

async function selectGame(gameID, knownTitle) {
  $('searchResults').innerHTML = `<div class="results-msg"><span class="loading-line"><span class="spinner" aria-hidden="true"></span>Loading ${escapeHtml(knownTitle || 'game')}…</span></div>`;
  try {
    const [game] = await Promise.all([
      getGameDetail(gameID),
      state.stores.length ? Promise.resolve() : loadStores(),
    ]);
    state.currentGame = game;
    if (game.currency) activeCurrency = game.currency;
    const history = await getPriceHistory(game);
    const pred = computePrediction(game);
    state.currentView = { game, history, pred };
    $('searchResults').innerHTML = '';
    renderGame(game, history, pred);
    const top = $('workspace').getBoundingClientRect().top + window.scrollY - 16;
    if (window.scrollY > top) window.scrollTo({ top, behavior: 'smooth' });
  } catch (err) {
    console.error(err);
    showSearchError('Could not load game details. ' + (err?.message || 'Unknown error'));
  }
}

async function loadStores() {
  try {
    const stores = await getStores();
    state.stores = stores;
    state.storesById = new Map(stores.map((s) => [s.id, s]));
    $('storeStatus').textContent = `${stores.length} stores loaded`;
  } catch (err) {
    console.warn('Store load failed', err);
    $('storeStatus').textContent = 'Store names unavailable (IDs will be shown)';
  }
}

function wire() {
  $('searchBtn').addEventListener('click', handleSearch);
  $('searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleSearch();
  });

  // "/" focuses search
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || document.activeElement?.isContentEditable) return;
      e.preventDefault();
      $('searchInput').focus();
    }
  });

  // suggestion chips
  document.querySelectorAll('[data-query]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('searchInput').value = btn.getAttribute('data-query') || '';
      handleSearch();
    });
  });

  $('wishlistBtn').addEventListener('click', () => {
    if (state.currentGame) toggleWishlist(state.currentGame);
  });

  $('clearWishlistBtn').addEventListener('click', () => {
    if (!loadWishlist().length) return;
    if (confirm('Clear all locally saved wishlist games?')) {
      saveWishlist([]);
      renderWishlist();
      if (state.currentGame) syncWishlistButton(state.currentGame.gameID);
    }
  });

  $('steamOnlyToggle').addEventListener('change', () => {
    if (state.currentGame) renderDeals(state.currentGame);
  });

  document.querySelectorAll('[data-range]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const range = btn.getAttribute('data-range') || 'all';
      state.chartRange = range;
      if (state.fullHistory) {
        renderChart(state.fullHistory.history, state.fullHistory.game);
      } else {
        setActiveRangeButton(range);
      }
    });
  });

  $('brandHome').addEventListener('click', (e) => {
    e.preventDefault();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    $('searchInput').focus();
  });

  const region = $('regionSelect');
  if (region) {
    if (![...region.options].some((o) => o.value === CONFIG.country)) {
      const opt = document.createElement('option');
      opt.value = CONFIG.country;
      opt.textContent = CONFIG.country;
      region.appendChild(opt);
    }
    region.value = CONFIG.country;
    region.addEventListener('change', async () => {
      CONFIG.country = region.value;
      state.stores = [];
      state.storesById = new Map();
      $('storeStatus').textContent = 'Loading stores…';
      await loadStores();
      if (state.currentGame) {
        selectGame(state.currentGame.gameID, state.currentGame.title);
      }
    });
  }
}

async function init() {
  wire();
  renderWishlist();

  // Reflect data source in UI
  const meta = document.querySelector('.meta-note a');
  if (meta && useITAD()) {
    meta.textContent = 'IsThereAnyDeal';
    meta.href = 'https://isthereanydeal.com/';
  }
  if (useITAD()) $('dataSourceBadge').textContent = `ITAD (${CONFIG.country})`;

  await loadStores();

  const params = new URLSearchParams(window.location.search);
  const q = params.get('q');
  if (q) {
    $('searchInput').value = q;
    handleSearch();
  }
}

init();
