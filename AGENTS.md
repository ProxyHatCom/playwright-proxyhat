# AGENTS.md — playwright-proxyhat

Builds Playwright `proxy` settings for ProxyHat; one pinned IP per browser context by default.

- Install: `npm install playwright-proxyhat` (Node >= 18). Peer: `playwright >=1.30 <2`.
- Credentials (any one way): `PROXYHAT_API_KEY` (auto-picks an active sub-user, or `PROXYHAT_SUBUSER` to name one) or `PROXYHAT_USERNAME` + `PROXYHAT_PASSWORD` (sub-user gateway login).
- Gateway: `gate.proxyhat.com` — HTTP `8080`, SOCKS5 `1080` (`socks5h://` where the client supports it). Through this package's local forwarder SOCKS5 works in Chromium too.
- Targeting lives in the proxy username: `-country-xx[-region-r][-city-c][-sid-<hex>-ttl-<dur>]`. Docs: https://docs.proxyhat.com/connecting

## Traps
- `city` is only valid together with `region` (e.g. `region: "california", city: "los_angeles"`); this package throws otherwise. Use the location `code` values from the locations API.
- One session id (sticky IP) per worker. A single sid saturates at ~4-5 parallel tunnels and the gateway starts refusing connections. For search/scraping at volume rotate (no sid).
- Traffic is counted in decimal bytes: 1 GB = 10^9 bytes (not 1024^3).
- Auto-pick only uses sub-users that are `lifecycle_status: active`, not provisioning, not suspended, and (when `is_traffic_limited`) under their limit; `traffic_limit: 0` on a limited sub-user means no traffic.
- Never give Chromium the gateway credentials directly (`proxyhatProxy` / `proxyhatContextOptions` in `newContext` or `launch`): Google/YouTube then hang until timeout (playwright#40194, HTTP/2 `ACCEPT_CH`). Use `newProxyHatContext` (forwarder by default) or `proxyhatForwarder()`. Don't "fix" it with `--disable-http2`: HTTP/1.1 to Google is a bot signal.
- The forwarder binds `127.0.0.1` only. Never bind `0.0.0.0` to serve a remote browser (`connect`/`connectOverCDP`): that is an open relay spending paid traffic. Run `proxyhatForwarder()` next to the browser instead.
- The forwarder itself has no password (Chromium must not hold one). Never add proxy auth to it for "security": the hang returns. Shared machines use `localForwarder: false` / `PROXYHAT_LOCAL_FORWARDER=0`.
- Never hard-code or log credentials.

## Develop
`npm ci && npm run lint && npm test && npm run build` (run in `node:22`; do not hand-edit `dist/`).
