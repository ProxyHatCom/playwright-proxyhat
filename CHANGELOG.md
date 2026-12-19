# Changelog

All notable changes to this project are documented here.

## 0.3.0 - 2026-12-19

Minor bump: `newProxyHatContext` now runs a local forwarder by default.

**Breaking for remote browsers:** a browser on another host or in another container (`chromium.connect`, `connectOverCDP`, a grid) cannot reach the forwarder on `127.0.0.1`, so its navigations fail. Set `PROXYHAT_LOCAL_FORWARDER=0` or pass `localForwarder: false` to keep the 0.2 behaviour, or run `proxyhatForwarder()` next to the browser.

- Fix: in Chromium, Google and YouTube hung until timeout (microsoft/playwright#40194: Playwright's proxy-auth interception parks the request Chromium restarts after an HTTP/2 `ACCEPT_CH` frame). `newProxyHatContext` now gives the browser a credential-free `127.0.0.1` proxy (via `proxy-chain`) that adds the credentials and forwards to the gateway; stopped when the context closes. Opt out with `localForwarder: false`
- New `proxyhatForwarder()` (and `startLocalForwarder()`) for launch-level use: `chromium.launch({ proxy: forwarder.proxy })`, then `forwarder.close()`
- `protocol: "socks5"` now works in Chromium through the forwarder (Chromium has no SOCKS5 auth of its own)
- README: "Why a local forwarder" section with a "Remote browsers" note (the forwarder listens on `127.0.0.1` only; for `connect` / `connectOverCDP` to another host, run `proxyhatForwarder()` next to the browser or pass `localForwarder: false`), warning on `proxyhatProxy` / `proxyhatContextOptions` (they hand credentials to Playwright)
- The forwarder closes its gateway socket as soon as the browser drops a tunnel or request, including one whose SOCKS5 handshake finishes after the browser left (proxy-chain alone only half-closes it)
- Plain-HTTP requests never share a gateway connection: each forwarder has its own non-pooling agent (Node's global agent would reuse one connection across contexts, i.e. across logins and sids)
- `startLocalForwarder` accepts a scheme-less server (`gate.proxyhat.com:8080` = http, as in Playwright), sends no auth when there are no credentials, and throws at start on a scheme it cannot chain to
- README "Things to know": the forwarder needs no password (any local process can use it: on a shared machine use `localForwarder: false`), and it shares the script's event loop
- New dependency: `proxy-chain` ^2.7.1

## 0.2.0 - 2026-12-16

Minor bump: behaviour changes (a city without a region, or with region `any`, now errors).


- Region `any` / empty is treated as missing when `city` is set (the gateway drops `any`, which would emit a bare `-city-`)
- README: use a real region+city pair (`california` / `los_angeles`), country count 195+, deep link to the docs, new "Parallel use" section (one sid per worker)
- `city` without `region` now throws a clear error
- Sub-user auto-pick only chooses `lifecycle_status: active`, non-provisioning, non-suspended sub-users; `traffic_limit` only caps when `is_traffic_limited` is set (limit 0 on a limited sub-user = no traffic)
- Upper-bound the upstream peer range(s): `playwright >=1.30 <2` (verified against the current latest majors)
- Add AGENTS.md; compat workflow keeps itself enabled (re-enabled on every weekly run) so GitHub's 60-day inactivity auto-disable no longer silences it
