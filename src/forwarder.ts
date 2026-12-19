import http from "node:http";
import https from "node:https";
import type { Socket } from "node:net";
import { Server } from "proxy-chain";
import type { PlaywrightProxy } from "./proxy.js";

/** A credential-free local proxy that forwards to the ProxyHat gateway. */
export interface ProxyHatForwarder {
  /**
   * Playwright proxy settings pointing at the local forwarder
   * (`http://127.0.0.1:<port>`). No username/password: the forwarder adds
   * them on the way to the gateway.
   */
  proxy: { server: string; bypass?: string };
  /** Stop the forwarder and drop its open tunnels. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * Start a local forwarder on 127.0.0.1 (random port) that authenticates to the
 * upstream ProxyHat gateway itself.
 *
 * Why: when Playwright's Chromium holds proxy credentials it answers the
 * gateway's 407 through CDP request interception, and a request Chromium
 * restarts after an HTTP/2 `ACCEPT_CH` frame (Google, YouTube) stays parked
 * there until it times out (microsoft/playwright#40194). With no credentials
 * in the browser nothing is intercepted and HTTP/2 works normally.
 *
 * The listening socket is `unref`'d, so an idle forwarder never keeps the
 * Node process alive; still call `close()` when done.
 */
export async function startLocalForwarder(upstream: PlaywrightProxy): Promise<ProxyHatForwarder> {
  // Playwright reads a scheme-less server ("gate.proxyhat.com:8080") as http.
  const serverUrl = upstream.server.includes("://") ? upstream.server : `http://${upstream.server}`;
  const url = new URL(serverUrl);
  if (!UPSTREAM_PROTOCOLS.has(url.protocol)) {
    throw new Error(`playwright-proxyhat: unsupported proxy server "${upstream.server}" (use http:// or socks5://)`);
  }
  // socks5h: let the gateway resolve hostnames (no local DNS leak).
  if (url.protocol === "socks5:") url.protocol = "socks5h:";
  if (upstream.username) url.username = encodeURIComponent(upstream.username);
  if (upstream.password) url.password = encodeURIComponent(upstream.password);
  const upstreamProxyUrl = url.toString();

  // Without its own agents proxy-chain uses Node's global one, which keeps
  // plain-HTTP gateway connections alive (Node 19+) and hands them to the next
  // request from any forwarder: another context's login and sid. No pooling.
  const httpAgent = new http.Agent({ keepAlive: false });
  const httpsAgent = new https.Agent({ keepAlive: false });
  const server = new Server({
    port: 0,
    host: "127.0.0.1",
    prepareRequestFunction: () => ({ requestAuthentication: false, upstreamProxyUrl, httpAgent, httpsAgent }),
  });
  const key = await targetsKey();
  await server.listen();
  server.server.unref();
  // proxy-chain only half-closes (`end`) the gateway socket when the browser
  // drops its side, and `close(true)` only destroys browser-side sockets, so
  // gateway sockets linger and keep the process alive (seen with both HTTP
  // and SOCKS5 upstreams). Destroy them as soon as their browser socket goes.
  server.server.on("connection", (client: Socket) => {
    // proxy-chain records every gateway socket it opens for this browser
    // socket in this set (for its byte counters). Ours also catches the ones
    // registered after the browser left: a SOCKS5 handshake finishes later.
    const targets = new GatewaySockets();
    if (key) (client as unknown as Record<symbol, unknown>)[key] = targets;
    // A browser that sends FIN on a tunnel is done with it (it never
    // half-closes and keeps reading), so treat "end" as a full close: else
    // the browser socket stays half-open waiting for the gateway, which never
    // closes its side either.
    const drop = () => {
      targets.drop();
      if (!client.destroyed) client.destroy();
    };
    client.once("end", drop);
    client.once("close", drop);
  });
  const proxy: ProxyHatForwarder["proxy"] = { server: `http://127.0.0.1:${server.port}` };
  if (upstream.bypass) proxy.bypass = upstream.bypass;

  let closed: Promise<void> | undefined;
  return {
    proxy,
    close() {
      // Destroys every browser socket; their "close" handlers drop the gateway
      // side. A SOCKS5 connection whose handshake the gateway never answers is
      // out of reach until then: socks' own 30 s timeout ends it.
      closed ??= server.close(true).finally(() => {
        httpAgent.destroy();
        httpsAgent.destroy();
      });
      return closed;
    },
  };
}

/** Upstream schemes proxy-chain can chain to (socks5 is rewritten to socks5h). */
const UPSTREAM_PROTOCOLS = new Set(["http:", "https:", "socks5:", "socks5h:"]);

/** Gateway sockets of one browser socket; closes new ones once dropped. */
class GatewaySockets extends Set<Socket> {
  private dropped = false;

  override add(target: Socket): this {
    if (this.dropped) {
      target.destroy();
      return this;
    }
    return super.add(target);
  }

  drop(): void {
    this.dropped = true;
    for (const target of this) target.destroy();
  }
}

let targetsKeyPromise: Promise<symbol | undefined> | undefined;

/**
 * The private symbol under which proxy-chain keeps a browser socket's gateway
 * sockets (`Symbol("targets")` in its count_target_bytes module). There is no
 * public API: learn it by letting that module register a dummy target. If a
 * future proxy-chain moves it, resolve to undefined and skip the cleanup
 * rather than fail to load.
 */
function targetsKey(): Promise<symbol | undefined> {
  targetsKeyPromise ??= import("proxy-chain/dist/utils/count_target_bytes.js").then(
    (module: Record<string, unknown>) => {
      const count = (module.countTargetBytes ??
        (module.default as Record<string, unknown> | undefined)?.countTargetBytes) as
        | ((source: object, target: object) => void)
        | undefined;
      if (typeof count !== "function") return undefined;
      const probe = {};
      count(probe, { once() {} });
      const key = Object.getOwnPropertySymbols(probe).find((symbol) => symbol.description === "targets");
      return key && (probe as Record<symbol, unknown>)[key] instanceof Set ? key : undefined;
    },
    () => undefined,
  );
  return targetsKeyPromise;
}
