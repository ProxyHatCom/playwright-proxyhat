# AGENTS.md — playwright-proxyhat

Builds Playwright `proxy` settings for ProxyHat; one pinned IP per browser context by default.

- Install: `npm install playwright-proxyhat` (Node >= 18). Peer: `playwright >=1.30 <2`.
- Credentials (any one way): `PROXYHAT_API_KEY` (auto-picks an active sub-user, or `PROXYHAT_SUBUSER` to name one) or `PROXYHAT_USERNAME` + `PROXYHAT_PASSWORD` (sub-user gateway login).
- Gateway: `gate.proxyhat.com` — HTTP `8080`, SOCKS5 `1080` (use `socks5h://` where the client supports it; Chromium/Playwright/Puppeteer don't, so use `http://` there).
- Targeting lives in the proxy username: `-country-xx[-region-r][-city-c][-sid-<hex>-ttl-<dur>]`. Docs: https://docs.proxyhat.com/connecting

## Traps
- `city` is only valid together with `region` (e.g. `region: "california", city: "los_angeles"`); this package throws otherwise. Use the location `code` values from the locations API.
- One session id (sticky IP) per worker. A single sid saturates at ~4-5 parallel tunnels and the gateway starts refusing connections. For search/scraping at volume rotate (no sid).
- Traffic is counted in decimal bytes: 1 GB = 10^9 bytes (not 1024^3).
- Auto-pick only uses sub-users that are `lifecycle_status: active`, not provisioning, not suspended, and (when `is_traffic_limited`) under their limit; `traffic_limit: 0` on a limited sub-user means no traffic.
- Never hard-code or log credentials.

## Develop
`npm ci && npm run lint && npm test && npm run build` (run in `node:22`; do not hand-edit `dist/`).
