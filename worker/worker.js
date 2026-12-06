/**
 * WaitForSale ITAD proxy (Cloudflare Worker)
 *
 * What this does (plain English):
 * - Your website calls THIS worker (not ITAD directly).
 * - This worker adds your ITAD API key (stored as a secret) and forwards the request to ITAD.
 * - It returns ITAD's response to your website.
 * This keeps the API key off the public website.
 *
 * Setup:
 * 1) Install wrangler: npm install -g wrangler
 * 2) Login: wrangler login
 * 3) Set the secret (paste your key when prompted): wrangler secret put ITAD_API_KEY
 * 4) Deploy: wrangler deploy
 * 5) Copy the deployed URL into sale-wait/config.local.js as proxyBaseUrl
 */

const ITAD_BASE = 'https://api.isthereanydeal.com';

// Only allow the endpoints this app needs (safety).
const ALLOW = [
  { method: 'GET',  prefix: '/service/shops/v1' },
  { method: 'GET',  prefix: '/games/search/v1' },
  { method: 'GET',  prefix: '/games/info/v2' },
  { method: 'GET',  prefix: '/games/lookup/v1' },
  { method: 'GET',  prefix: '/games/history/v2' },
  { method: 'POST', prefix: '/games/overview/v2' },
  { method: 'POST', prefix: '/games/prices/v3' },
];

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '*';
  // For a personal project, '*' is simplest. You can lock this to your GitHub Pages origin.
  return {
    'Access-Control-Allow-Origin': origin === 'null' ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Accept',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(body, status, request) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...corsHeaders(request) },
  });
}

function isAllowed(method, path) {
  return ALLOW.some((r) => r.method === method && path.startsWith(r.prefix));
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);

    // Health check
    if (url.pathname === '/' || url.pathname === '/health') {
      return json({ ok: true, service: 'waitforsale-itad-proxy' }, 200, request);
    }

    // Expect /itad/<itAdPath>
    if (!url.pathname.startsWith('/itad/')) {
      return json({ error: 'Use /itad/<path>' }, 404, request);
    }

    const itadPath = url.pathname.replace(/^\/itad/, ''); // keeps leading slash
    const method = request.method.toUpperCase();

    if (!isAllowed(method, itadPath)) {
      return json({ error: 'Endpoint not allowed', method, path: itadPath }, 403, request);
    }

    if (!env.ITAD_API_KEY) {
      return json({ error: 'Server missing ITAD_API_KEY secret' }, 500, request);
    }

    const target = new URL(ITAD_BASE + itadPath);
    // copy query params from incoming request
    url.searchParams.forEach((value, key) => {
      if (key.toLowerCase() === 'key') return; // never trust client key
      target.searchParams.append(key, value);
    });
    // add server-side key
    target.searchParams.set('key', env.ITAD_API_KEY);

    const init = {
      method,
      headers: { 'Accept': 'application/json' },
    };

    if (method === 'POST') {
      init.headers['Content-Type'] = 'application/json';
      init.body = await request.text();
    }

    let upstream;
    try {
      upstream = await fetch(target.toString(), init);
    } catch (err) {
      return json({ error: 'Upstream request failed', detail: String(err) }, 502, request);
    }

    const body = await upstream.text();
    const headers = new Headers(corsHeaders(request));
    headers.set('Content-Type', upstream.headers.get('Content-Type') || 'application/json; charset=utf-8');
    headers.set('Cache-Control', 'public, max-age=300'); // small cache to be gentle on rate limits

    return new Response(body, { status: upstream.status, headers });
  },
};
