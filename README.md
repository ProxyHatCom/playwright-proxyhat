# playwright-proxyhat

Route [Playwright](https://playwright.dev) browsers through [ProxyHat](https://proxyhat.com?utm_source=github&utm_medium=readme&utm_campaign=playwright) residential proxies — a pinned sticky IP per browser context, geo-targeting, and rotating IPs.

[![CI](https://github.com/ProxyHatCom/playwright-proxyhat/actions/workflows/ci.yml/badge.svg)](https://github.com/ProxyHatCom/playwright-proxyhat/actions/workflows/ci.yml)
[![Compatible with Playwright latest](https://github.com/ProxyHatCom/playwright-proxyhat/actions/workflows/compat.yml/badge.svg)](https://github.com/ProxyHatCom/playwright-proxyhat/actions/workflows/compat.yml)
[![npm](https://img.shields.io/npm/v/playwright-proxyhat)](https://www.npmjs.com/package/playwright-proxyhat)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> [!TIP]
> **Recommended proxies — [ProxyHat](https://proxyhat.com?utm_source=github&utm_medium=readme&utm_campaign=playwright&utm_content=callout) residential IPs.** Every feature in this package is tested end-to-end against ProxyHat and works great. First-class integration; also works with any proxy, or none.


## Why

Driving a browser from datacenter IPs gets you blocked, CAPTCHA'd, and rate-limited. This package plugs ProxyHat's residential IPs (50M+ across 150+ countries) into Playwright through its first-class proxy option — set at launch, or **per browser context**, which is the real hook: Playwright isolates each context (its own cookies, storage, and IP), so this package maps **each context to one pinned residential IP**, mimicking a real user. No boilerplate; works with Chromium, Firefox, and WebKit.

## Install

```bash
npm install playwright-proxyhat
```

`playwright` is a peer dependency — bring your own version (`>=1.30 <2`).

## Quick start

```ts
import { chromium } from "playwright";
import { newProxyHatContext } from "playwright-proxyhat";

const browser = await chromium.launch();

// An API key auto-selects an active residential sub-user:
const context = await newProxyHatContext(browser, {
  apiKey: process.env.PROXYHAT_API_KEY,
  targeting: { country: "us" },
});

const page = await context.newPage();
await page.goto("https://httpbin.org/ip"); // exits from a US residential IP
```

Get an API key at [proxyhat.com](https://proxyhat.com?utm_source=github&utm_medium=readme&utm_campaign=playwright).

## Credentials

Pass them explicitly or via environment variables — options win over env:

| Option | Env var | Notes |
|---|---|---|
| `apiKey` | `PROXYHAT_API_KEY` | Auto-selects an active sub-user with remaining traffic |
| `subUser` | `PROXYHAT_SUBUSER` | Pick a specific sub-user by uuid or name (with an API key) |
| `username` | `PROXYHAT_USERNAME` | Explicit gateway `proxy_username` (skips the API) |
| `password` | `PROXYHAT_PASSWORD` | Explicit gateway `proxy_password` |
| `localForwarder` | `PROXYHAT_LOCAL_FORWARDER` | `newProxyHatContext` only. Default on; `false` / `0` turns the local forwarder off (see [Why a local forwarder](#why-a-local-forwarder)) |

## Targeting

```ts
const context = await newProxyHatContext(browser, {
  apiKey: process.env.PROXYHAT_API_KEY,
  protocol: "http", // or "socks5"
  targeting: {
    country: "us",      // ISO code or "any" (default)
    region: "california",
    city: "los_angeles",
    filter: "high",     // AI IP-quality tier
  },
  stickyTtl: "30m",     // sticky-session lifetime (default "30m")
});
```

### Sticky IP per browser context

By default this package maps **each context to one pinned ProxyHat residential IP**: a fresh sticky id is minted per context, so concurrent contexts get distinct exit IPs — and every request inside a context keeps that same IP for the context's lifetime, like a real user. Close the context and the IP is dropped.

Want a fresh IP on **every** request instead? Turn stickiness off — the gateway rotates the exit IP per connection:

```ts
await newProxyHatContext(browser, { apiKey, sticky: false });
```

### One IP for the whole browser

Prefer a single IP shared by every context? Start a forwarder and set it at launch instead:

```ts
import { chromium } from "playwright";
import { proxyhatForwarder } from "playwright-proxyhat";

const forwarder = await proxyhatForwarder({ apiKey: process.env.PROXYHAT_API_KEY, targeting: { country: "us" } });
const browser = await chromium.launch({ proxy: forwarder.proxy });
// …
await browser.close();
await forwarder.close();
```

`forwarder.proxy` is a credential-free `http://127.0.0.1:<port>` proxy; see [Why a local forwarder](#why-a-local-forwarder).

### @playwright/test fixture

Give every test its own context on a fresh sticky residential IP by overriding the `context` fixture:

```ts
import { test as base } from "@playwright/test";
import { newProxyHatContext } from "playwright-proxyhat";

export const test = base.extend({
  context: async ({ browser }, use) => {
    const context = await newProxyHatContext(browser, {
      apiKey: process.env.PROXYHAT_API_KEY,
      targeting: { country: "us" },
    });
    await use(context);
    await context.close();
  },
});
```

A runnable version lives in [`examples/fixture.ts`](examples/fixture.ts).

## Advanced: build the proxy object yourself

Need to combine ProxyHat with your own context logic? Use the lower-level helpers. `proxyhatProxy` returns a plain Playwright proxy object; `proxyhatContextOptions` wraps it as `{ proxy }` to spread into `newContext`.

> [!WARNING]
> These objects carry the gateway username and password, so Playwright answers the proxy's auth challenge itself, and in Chromium that makes Google and YouTube hang (see [below](#why-a-local-forwarder)). For Chromium prefer `newProxyHatContext` or `proxyhatForwarder`; pass `contextOptions` to `newProxyHatContext` to add your own context settings.

```ts
import { chromium } from "playwright";
import { proxyhatContextOptions } from "playwright-proxyhat";

const browser = await chromium.launch();
const context = await browser.newContext({
  ...(await proxyhatContextOptions({ apiKey: process.env.PROXYHAT_API_KEY })),
  locale: "en-US",
  viewport: { width: 1280, height: 800 },
});
```

Fully offline and synchronous once you have credentials:

```ts
import { buildPlaywrightProxy, resolveCredentials } from "playwright-proxyhat";

const credentials = await resolveCredentials({ apiKey: process.env.PROXYHAT_API_KEY });
const proxy = buildPlaywrightProxy(credentials, { targeting: { country: "us" } });
// -> { server: "http://gate.proxyhat.com:8080", username: "…-country-us-sid-…-ttl-30m", password: "…" }
```

## Why a local forwarder

Since 0.3.0 the browser never sees your gateway credentials. `newProxyHatContext` starts a small proxy on `127.0.0.1` (one per context, stopped when the context closes) that adds the credentials and forwards to the gateway; the browser connects to it without auth.

The reason is a Chromium + Playwright bug ([microsoft/playwright#40194](https://github.com/microsoft/playwright/issues/40194)). When Playwright holds the proxy credentials, it answers the proxy's `407` challenge by intercepting requests. Google and YouTube send an HTTP/2 `ACCEPT_CH` frame that makes Chromium restart the request, and the restarted request stays parked in that interception until it times out. So `page.goto("https://www.google.com")` hangs while other sites load fine. Turning off HTTP/2 hides the hang, but HTTP/1.1 to Google is itself a bot signal, so this package does not do that.

The forwarder also lets Chromium use `protocol: "socks5"` with a login, which Chromium cannot do on its own.

To get the old behaviour (credentials handed to Playwright), pass `localForwarder: false`.

### Remote browsers

The forwarder listens on `127.0.0.1` of the machine running your script, and it never listens on other interfaces: an open port there would let anyone on the network spend your traffic. A browser on another host or in another container (`chromium.connect(...)`, `connectOverCDP(...)`, a browser grid) cannot reach it. For such a browser, either run `proxyhatForwarder()` on the same host or in the same container as the browser and launch it with `forwarder.proxy`, or pass `localForwarder: false` (or set `PROXYHAT_LOCAL_FORWARDER=0`, which turns it off for every `newProxyHatContext` call without an explicit `localForwarder`). The second option brings back the Google/YouTube hang described above.

### Things to know

- The forwarder needs no password, so any process on the same machine that finds its port can send traffic through it on your account. On a machine you share with people you do not trust (a multi-user box, or a CI runner that runs other people's jobs side by side), use `localForwarder: false`.
- The forwarder runs in your script's Node process. Long synchronous work in the script, such as parsing a huge page or a CPU-heavy loop, pauses the browser's network traffic until it ends. Move heavy work to a worker thread or another process.

## Parallel use

One session id per worker. Each context gets its own session id by default, so run one context per parallel worker. A single sid saturates at roughly 4-5 parallel tunnels, so do not share one context (or one `sticky` session id via `targeting`) across many pages loading at once. For scraping and search at volume pass `sticky: false` to rotate instead.

## How it works

`proxyhatProxy` (and `newProxyHatContext`) resolves your gateway credentials once (via the official [`proxyhat`](https://www.npmjs.com/package/proxyhat) SDK), then builds a Playwright proxy object: `server` points at the ProxyHat gateway (`gate.proxyhat.com:8080` for HTTP, `:1080` for SOCKS5) and `username` carries the targeting grammar. With stickiness on it mints a `sid`/`ttl` so the context keeps one pinned IP; with `sticky: false` it omits the `sid` so the gateway hands out a fresh residential IP per connection. `newProxyHatContext` and `proxyhatForwarder` then put that proxy behind a local forwarder ([proxy-chain](https://www.npmjs.com/package/proxy-chain)) so the browser itself gets a credential-free `127.0.0.1` proxy.

## More

- Connection grammar and gateway reference: <https://docs.proxyhat.com/connecting>
- Agent-oriented notes for this package: [AGENTS.md](./AGENTS.md)

## License

MIT © [ProxyHat](https://proxyhat.com)
