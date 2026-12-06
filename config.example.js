// Copy this file to config.local.js for LOCAL dev.
// config.local.js is gitignored - do NOT commit real keys.
window.WAITFORSALE_CONFIG = {
  // Option A (local dev only): call ITAD directly with your key.
  // Do NOT use this for a public GitHub Pages deploy.
  itadApiKey: "YOUR_ITAD_API_KEY_HERE",

  // Option B (publishable): use a proxy that holds the key as a secret.
  // Example: "https://your-worker-name.your-subdomain.workers.dev"
  proxyBaseUrl: "",

  // Data source: "cheapshark" or "itad"
  dataSource: "itad",

  // Default country for ITAD prices (ISO 3166-1 alpha-2), e.g. "US", "BR", "DE"
  country: "US",
};
