import type { Browser, BrowserContext, BrowserContextOptions } from "playwright";
import { buildPlaywrightProxy, type PlaywrightProxy, type ProxyHatProxyOptions } from "./proxy.js";
import { resolveCredentials, type CredentialOptions } from "./resolve.js";
import { startLocalForwarder, type ProxyHatForwarder } from "./forwarder.js";

export type { PlaywrightProxy, ProxyHatProxyOptions, ResolvedCredentials } from "./proxy.js";
export type { CredentialOptions } from "./resolve.js";
export { buildPlaywrightProxy } from "./proxy.js";
export { resolveCredentials } from "./resolve.js";
export type { ProxyHatForwarder } from "./forwarder.js";
export { startLocalForwarder } from "./forwarder.js";

/** Credentials + targeting for the ProxyHat gateway. */
export interface ProxyHatOptions extends CredentialOptions, ProxyHatProxyOptions {}

/** Options for {@link newProxyHatContext}: {@link ProxyHatOptions} plus any extra Playwright context options. */
export interface NewProxyHatContextOptions extends ProxyHatOptions {
  /** Extra options passed to `browser.newContext` (merged; our `proxy` wins). */
  contextOptions?: BrowserContextOptions;
  /**
   * Route the context through a credential-free local forwarder (default
   * `true`) so the browser never holds the proxy password. Playwright's
   * Chromium hangs on Google/YouTube when it holds proxy credentials
   * (HTTP/2 `ACCEPT_CH` + 407 interception, microsoft/playwright#40194).
   * The forwarder stops when the context closes. `false` passes the
   * credentials to Playwright directly (the pre-0.3 behaviour). When unset,
   * `PROXYHAT_LOCAL_FORWARDER=0` (or `false` / `off`) also turns it off: for
   * a browser on another host (`connect` / `connectOverCDP`), which cannot
   * reach this machine's `127.0.0.1`.
   */
  localForwarder?: boolean;
}

/**
 * Resolve credentials and build a Playwright proxy object routed through
 * ProxyHat residential proxies.
 *
 * ```ts
 * import { chromium } from "playwright";
 * import { proxyhatProxy } from "playwright-proxyhat";
 *
 * const proxy = await proxyhatProxy({
 *   apiKey: process.env.PROXYHAT_API_KEY,
 *   targeting: { country: "us" },
 * });
 * const browser = await chromium.launch({ proxy });
 * ```
 *
 * By default the proxy is a pinned **sticky** residential IP; pass
 * `sticky: false` for a fresh rotating IP per connection.
 *
 * The returned object carries the gateway credentials. In Chromium, prefer
 * {@link proxyhatForwarder} (or {@link newProxyHatContext}): Playwright's
 * Chromium hangs on Google/YouTube when it holds proxy credentials.
 */
export async function proxyhatProxy(options: ProxyHatOptions = {}): Promise<PlaywrightProxy> {
  const credentials = await resolveCredentials(options);
  return buildPlaywrightProxy(credentials, options);
}

/**
 * Same as {@link proxyhatProxy}, wrapped as `{ proxy }` so it spreads straight
 * into `browser.newContext`:
 *
 * ```ts
 * const context = await browser.newContext(await proxyhatContextOptions({ apiKey }));
 * ```
 */
export async function proxyhatContextOptions(
  options: ProxyHatOptions = {},
): Promise<{ proxy: PlaywrightProxy }> {
  return { proxy: await proxyhatProxy(options) };
}

/**
 * Create a browser context whose proxy is a ProxyHat residential IP.
 *
 * Each context maps to **one pinned sticky IP by default** (a fresh sticky id is
 * minted per call, so concurrent contexts get distinct exit IPs that persist for
 * the context's lifetime). Pass `sticky: false` for a rotating IP per request.
 *
 * ```ts
 * const context = await newProxyHatContext(browser, {
 *   apiKey: process.env.PROXYHAT_API_KEY,
 *   targeting: { country: "us" },
 * });
 * const page = await context.newPage();
 * ```
 */
export async function newProxyHatContext(
  browser: Browser,
  options: NewProxyHatContextOptions = {},
): Promise<BrowserContext> {
  const proxy = await proxyhatProxy(options);
  if (!useLocalForwarder(options.localForwarder)) {
    return browser.newContext({ ...options.contextOptions, proxy });
  }
  const forwarder = await startLocalForwarder(proxy);
  let context: BrowserContext;
  try {
    context = await browser.newContext({ ...options.contextOptions, proxy: forwarder.proxy });
  } catch (error) {
    await forwarder.close();
    throw error;
  }
  context.on("close", () => {
    void forwarder.close();
  });
  return context;
}

/**
 * Resolve credentials and start a credential-free local forwarder to the
 * ProxyHat gateway. Pass `forwarder.proxy` to `chromium.launch` or
 * `browser.newContext`; the browser never sees the proxy password, which
 * avoids Playwright's Chromium hang on Google/YouTube
 * (microsoft/playwright#40194).
 *
 * ```ts
 * const forwarder = await proxyhatForwarder({ apiKey, targeting: { country: "us" } });
 * const browser = await chromium.launch({ proxy: forwarder.proxy });
 * // ...
 * await browser.close();
 * await forwarder.close();
 * ```
 *
 * The targeting (and the sticky session id) is fixed when the forwarder
 * starts: one forwarder = one exit IP when sticky.
 */
export async function proxyhatForwarder(options: ProxyHatOptions = {}): Promise<ProxyHatForwarder> {
  return startLocalForwarder(await proxyhatProxy(options));
}

function useLocalForwarder(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  const value = typeof process !== "undefined" ? process.env?.PROXYHAT_LOCAL_FORWARDER : undefined;
  return !["0", "false", "off", "no"].includes((value ?? "").trim().toLowerCase());
}
