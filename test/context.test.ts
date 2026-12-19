import http from "node:http";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

const listMock = vi.fn();

// Mock the SDK sub-user lookup so the API-key path never hits the network.
vi.mock("proxyhat", async (importOriginal) => {
  const actual = await importOriginal<typeof import("proxyhat")>();
  return {
    ...actual,
    ProxyHat: class {
      sub_users = { list: listMock };
    },
  };
});

// Imported after the mock is registered.
const { newProxyHatContext, proxyhatProxy, proxyhatContextOptions, proxyhatForwarder } = await import(
  "../src/index.js"
);

interface FakeContext {
  options: Record<string, unknown>;
  emitClose(): void;
}

/** Drop a fake server's connections and wait until it has closed. */
function closeServer(server: http.Server | net.Server): Promise<void> {
  if ("closeAllConnections" in server) server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

/** A fake Playwright Browser that records every newContext call. */
function fakeBrowser() {
  const calls: Array<Record<string, unknown>> = [];
  const contexts: FakeContext[] = [];
  const browser = {
    calls,
    contexts,
    async newContext(options: Record<string, unknown> = {}) {
      calls.push(options);
      const listeners: Array<() => void> = [];
      const context = {
        options,
        newPage: async () => ({}),
        on(event: string, fn: () => void) {
          if (event === "close") listeners.push(fn);
        },
        emitClose() {
          for (const fn of listeners) fn();
        },
      };
      contexts.push(context);
      return context;
    },
  } as unknown as Parameters<typeof newProxyHatContext>[0] & {
    calls: Array<Record<string, unknown>>;
    contexts: FakeContext[];
  };
  return browser;
}

/** True when something accepts TCP connections on `port` (127.0.0.1). */
function isListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

function portOf(server: string): number {
  return Number(new URL(server).port);
}

/** Open a CONNECT tunnel to example.com:443 through a local proxy; resolves with the tunnel socket. */
function connectThrough(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: "CONNECT", path: "example.com:443" });
    req.on("connect", (res, socket) => {
      if (res.statusCode === 200) resolve(socket);
      else reject(new Error(`CONNECT ${res.statusCode}`));
    });
    req.on("error", reject);
    req.end();
  });
}

/** Open TCP sockets in this process (both ends of every loopback connection count). */
function openTcpSockets(): number {
  return process.getActiveResourcesInfo().filter((name) => name === "TCPSocketWrap").length;
}

/** Socket count once sockets from earlier tests have finished closing. */
async function settledTcpSockets(): Promise<number> {
  let last = -1;
  for (let i = 0; i < 50 && openTcpSockets() !== last; i++) {
    last = openTcpSockets();
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return openTcpSockets();
}

async function eventually(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

afterEach(() => {
  listMock.mockReset();
  vi.unstubAllEnvs();
});

describe("newProxyHatContext (default: local forwarder)", () => {
  it("hands the browser a credential-free local proxy", async () => {
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p", targeting: { country: "us" } });

    const proxy = browser.calls[0].proxy as Record<string, unknown>;
    expect(proxy.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(proxy).not.toHaveProperty("username");
    expect(proxy).not.toHaveProperty("password");
    browser.contexts[0].emitClose();
  });

  it("stops the forwarder when the context closes", async () => {
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p" });
    const port = portOf((browser.calls[0].proxy as { server: string }).server);

    expect(await isListening(port)).toBe(true);
    browser.contexts[0].emitClose();
    await vi.waitFor(async () => expect(await isListening(port)).toBe(false));
  });

  it("keeps the caller's bypass list", async () => {
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p", bypass: "localhost" });
    expect((browser.calls[0].proxy as { bypass?: string }).bypass).toBe("localhost");
    browser.contexts[0].emitClose();
  });

  it("stops the forwarder if newContext throws", async () => {
    let seenPort = 0;
    const browser = {
      async newContext(options: { proxy: { server: string } }) {
        seenPort = portOf(options.proxy.server);
        throw new Error("boom");
      },
    } as unknown as Parameters<typeof newProxyHatContext>[0];

    await expect(newProxyHatContext(browser, { username: "u", password: "p" })).rejects.toThrow("boom");
    expect(seenPort).toBeGreaterThan(0);
    expect(await isListening(seenPort)).toBe(false);
  });
});

describe("proxyhatForwarder", () => {
  it("authenticates to the upstream gateway with the targeting username", async () => {
    // Fake upstream proxy: records Proxy-Authorization, accepts CONNECT, echoes bytes.
    const seen: string[] = [];
    const upstream = http.createServer();
    upstream.on("connect", (req, socket) => {
      seen.push(String(req.headers["proxy-authorization"] ?? ""));
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(socket);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;

    const { startLocalForwarder } = await import("../src/index.js");
    const forwarder = await startLocalForwarder({
      server: `http://127.0.0.1:${upstreamPort}`,
      username: "gwu-country-us-sid-abc",
      password: "p@ss:word",
    });

    try {
      const echoed = await new Promise<string>((resolve, reject) => {
        const req = http.request({
          host: "127.0.0.1",
          port: portOf(forwarder.proxy.server),
          method: "CONNECT",
          path: "example.com:443",
        });
        req.on("connect", (res, socket) => {
          if (res.statusCode !== 200) {
            socket.destroy();
            reject(new Error(`CONNECT ${res.statusCode}`));
            return;
          }
          socket.once("data", (chunk) => {
            resolve(chunk.toString());
            socket.destroy();
          });
          socket.write("ping");
        });
        req.on("error", reject);
        req.end();
      });

      expect(echoed).toBe("ping");
      const expected = "Basic " + Buffer.from("gwu-country-us-sid-abc:p@ss:word").toString("base64");
      expect(seen).toEqual([expected]);
    } finally {
      await forwarder.close();
      await forwarder.close(); // idempotent
      await closeServer(upstream);
    }
  });

  it("closes the gateway socket when the browser drops its tunnel (HTTP upstream)", async () => {
    // Like the real gateway: after a FIN it keeps its side open and stays silent,
    // so nothing but the forwarder itself can tear the gateway socket down.
    const upstreamSockets: net.Socket[] = [];
    const upstream = http.createServer();
    upstream.on("connect", (_req, socket) => {
      upstreamSockets.push(socket);
      socket.on("data", () => {});
      socket.on("error", () => {});
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const { startLocalForwarder } = await import("../src/index.js");
    const forwarder = await startLocalForwarder({
      server: `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`,
      username: "u",
      password: "p",
    });
    const before = await settledTcpSockets();
    try {
      const socket = await connectThrough(portOf(forwarder.proxy.server));
      socket.destroy();
      // Only the fake gateway's own half-open end may remain.
      expect(await eventually(() => openTcpSockets() <= before + 1, 2000)).toBe(true);
    } finally {
      for (const socket of upstreamSockets) socket.destroy();
      await forwarder.close();
      await closeServer(upstream);
    }
  });

  it("tunnels through a SOCKS5 upstream with username/password and cleans up", async () => {
    const auth: string[] = [];
    const upstreamSockets: net.Socket[] = [];
    const upstream = net.createServer({ allowHalfOpen: true }, (socket) => {
      upstreamSockets.push(socket);
      socket.on("error", () => {});
      let stage = 0;
      socket.on("data", (buf) => {
        if (stage === 0) {
          socket.write(Buffer.from([0x05, 0x02])); // choose user/pass
          stage = 1;
        } else if (stage === 1) {
          const ulen = buf[1];
          const user = buf.subarray(2, 2 + ulen).toString();
          const plen = buf[2 + ulen];
          const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString();
          auth.push(`${user}:${pass}`);
          socket.write(Buffer.from([0x01, 0x00]));
          stage = 2;
        } else if (stage === 2) {
          socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 80]));
          stage = 3;
        }
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const { startLocalForwarder } = await import("../src/index.js");
    const forwarder = await startLocalForwarder({
      server: `socks5://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`,
      username: "gwu-country-de",
      password: "pw",
    });
    const before = await settledTcpSockets();
    try {
      const socket = await connectThrough(portOf(forwarder.proxy.server));
      expect(auth).toEqual(["gwu-country-de:pw"]);
      socket.destroy();
      expect(await eventually(() => openTcpSockets() <= before + 1, 2000)).toBe(true);
    } finally {
      for (const socket of upstreamSockets) socket.destroy();
      await forwarder.close();
      await closeServer(upstream);
    }
  });

  it("drops a SOCKS5 gateway socket whose handshake finishes after the browser left", async () => {
    const upstreamSockets: net.Socket[] = [];
    let connectSeen!: () => void;
    const seen = new Promise<void>((resolve) => (connectSeen = resolve));
    let reply: (() => void) | undefined;
    const upstream = net.createServer({ allowHalfOpen: true }, (socket) => {
      upstreamSockets.push(socket);
      socket.on("error", () => {});
      let stage = 0;
      socket.on("data", () => {
        if (stage === 0) socket.write(Buffer.from([0x05, 0x02]));
        else if (stage === 1) socket.write(Buffer.from([0x01, 0x00]));
        else if (stage === 2) {
          // Hold the CONNECT reply until the browser has gone.
          reply = () => socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 80]));
          connectSeen();
        }
        stage++;
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const { startLocalForwarder } = await import("../src/index.js");
    const forwarder = await startLocalForwarder({
      server: `socks5://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`,
      username: "u",
      password: "p",
    });
    const before = await settledTcpSockets();
    try {
      const browserSide = net.connect(portOf(forwarder.proxy.server), "127.0.0.1");
      browserSide.on("error", () => {});
      browserSide.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      await seen;
      browserSide.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      reply?.();
      expect(await eventually(() => openTcpSockets() <= before + 1, 2000)).toBe(true);
    } finally {
      for (const socket of upstreamSockets) socket.destroy();
      await forwarder.close();
      await closeServer(upstream);
    }
  });

  it("drops a SOCKS5 gateway socket for a plain-HTTP request whose browser left mid-handshake", async () => {
    const upstreamSockets: net.Socket[] = [];
    let connectSeen!: () => void;
    const seen = new Promise<void>((resolve) => (connectSeen = resolve));
    let reply: (() => void) | undefined;
    const upstream = net.createServer({ allowHalfOpen: true }, (socket) => {
      upstreamSockets.push(socket);
      socket.on("error", () => {});
      let stage = 0;
      socket.on("data", () => {
        if (stage === 0) socket.write(Buffer.from([0x05, 0x02]));
        else if (stage === 1) socket.write(Buffer.from([0x01, 0x00]));
        else if (stage === 2) {
          // Hold the CONNECT reply until the browser has gone.
          reply = () => socket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 80]));
          connectSeen();
        }
        stage++;
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const { startLocalForwarder } = await import("../src/index.js");
    const forwarder = await startLocalForwarder({
      server: `socks5://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`,
      username: "u",
      password: "p",
    });
    const before = await settledTcpSockets();
    try {
      const browserSide = net.connect(portOf(forwarder.proxy.server), "127.0.0.1");
      browserSide.on("error", () => {});
      browserSide.write("GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n");
      await seen;
      browserSide.destroy();
      await new Promise((resolve) => setTimeout(resolve, 50));
      reply?.();
      expect(await eventually(() => openTcpSockets() <= before + 1, 2000)).toBe(true);
    } finally {
      for (const socket of upstreamSockets) socket.destroy();
      await forwarder.close();
      await closeServer(upstream);
    }
  });

  it("never shares a gateway connection between forwarders (plain HTTP)", async () => {
    // Keep-alive upstream: a pooled connection would carry the next request.
    const connections = new Map<net.Socket, string[]>();
    const upstream = http.createServer({ keepAlive: true }, (req, res) => {
      const auth = String(req.headers["proxy-authorization"] ?? "");
      connections.set(req.socket, [...(connections.get(req.socket) ?? []), auth]);
      res.end("ok");
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const server = `http://127.0.0.1:${(upstream.address() as net.AddressInfo).port}`;
    const { startLocalForwarder } = await import("../src/index.js");
    const a = await startLocalForwarder({ server, username: "u-sid-a", password: "p" });
    const b = await startLocalForwarder({ server, username: "u-sid-b", password: "p" });
    const get = (port: number) =>
      new Promise<string>((resolve, reject) => {
        http
          .get({ host: "127.0.0.1", port, path: "http://example.com/", agent: false }, (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve(body));
          })
          .on("error", reject);
      });
    try {
      expect(await get(portOf(a.proxy.server))).toBe("ok");
      expect(await get(portOf(b.proxy.server))).toBe("ok");
      expect(await get(portOf(a.proxy.server))).toBe("ok");
      // Each request on its own gateway connection, each with its own login.
      expect([...connections.values()].map((auths) => auths.length)).toEqual([1, 1, 1]);
      const login = (user: string) => "Basic " + Buffer.from(`${user}:p`).toString("base64");
      expect([...connections.values()].flat()).toEqual([login("u-sid-a"), login("u-sid-b"), login("u-sid-a")]);
    } finally {
      await a.close();
      await b.close();
      await closeServer(upstream);
    }
  });

  it("accepts a scheme-less server and sends no auth when there are no credentials", async () => {
    const seen: string[] = [];
    const upstream = http.createServer();
    upstream.on("connect", (req, socket) => {
      seen.push(String(req.headers["proxy-authorization"] ?? ""));
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      socket.pipe(socket);
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamPort = (upstream.address() as net.AddressInfo).port;

    const { startLocalForwarder } = await import("../src/index.js");
    // Playwright reads "host:port" as http; plain JS may leave the auth out.
    const forwarder = await startLocalForwarder({ server: `127.0.0.1:${upstreamPort}` } as never);
    try {
      const tunnel = await connectThrough(portOf(forwarder.proxy.server));
      tunnel.destroy();
      expect(seen).toEqual([""]);
    } finally {
      await forwarder.close();
      await closeServer(upstream);
    }
  });

  it("rejects an upstream scheme it cannot chain to", async () => {
    const { startLocalForwarder } = await import("../src/index.js");
    await expect(startLocalForwarder({ server: "ftp://gate.proxyhat.com:21", username: "u", password: "p" })).rejects.toThrow(
      "unsupported proxy server",
    );
  });

  it("resolves credentials and returns { proxy, close }", async () => {
    const forwarder = await proxyhatForwarder({ username: "u", password: "p" });
    expect(forwarder.proxy.server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await forwarder.close();
  });
});

describe("newProxyHatContext: PROXYHAT_LOCAL_FORWARDER", () => {
  it("=0 passes the gateway credentials to the browser (remote browsers)", async () => {
    vi.stubEnv("PROXYHAT_LOCAL_FORWARDER", "0");
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p" });

    const proxy = browser.calls[0].proxy as { server: string; username: string; password: string };
    expect(proxy.server).toBe("http://gate.proxyhat.com:8080");
    expect(proxy.password).toBe("p");
  });

  it("an explicit localForwarder: true wins over the environment", async () => {
    vi.stubEnv("PROXYHAT_LOCAL_FORWARDER", "false");
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p", localForwarder: true });

    expect((browser.calls[0].proxy as { server: string }).server).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    browser.contexts[0].emitClose();
  });
});

describe("newProxyHatContext (localForwarder: false)", () => {
  it("creates a context whose proxy uses SDK-resolved credentials", async () => {
    listMock.mockResolvedValue([
      { uuid: "2", name: "live", suspended_at: null, traffic_limit: 0, used_traffic: 5, proxy_username: "gwu", proxy_password: "gwp" },
    ]);
    const browser = fakeBrowser();

    await newProxyHatContext(browser, { apiKey: "ph_key", targeting: { country: "us" }, localForwarder: false });

    expect(browser.calls).toHaveLength(1);
    const proxy = browser.calls[0].proxy as { server: string; username: string; password: string };
    expect(proxy.server).toBe("http://gate.proxyhat.com:8080");
    expect(proxy.username).toContain("gwu-country-us");
    expect(proxy.password).toBe("gwp");
  });

  it("pins a distinct sticky IP per context by default", async () => {
    const browser = fakeBrowser();
    const opts = { username: "u", password: "p", targeting: { country: "us" }, localForwarder: false };

    await newProxyHatContext(browser, opts);
    await newProxyHatContext(browser, opts);

    const u1 = (browser.calls[0].proxy as { username: string }).username;
    const u2 = (browser.calls[1].proxy as { username: string }).username;
    expect(u1).toContain("-sid-");
    expect(u2).toContain("-sid-");
    expect(u1).not.toBe(u2); // each context -> its own pinned exit IP
  });

  it("rotates (no sid) when sticky is false", async () => {
    const browser = fakeBrowser();
    await newProxyHatContext(browser, { username: "u", password: "p", sticky: false, localForwarder: false });
    expect((browser.calls[0].proxy as { username: string }).username).not.toContain("-sid-");
  });

  it("merges extra contextOptions and lets our proxy win", async () => {
    const browser = fakeBrowser();
    await newProxyHatContext(browser, {
      username: "u",
      password: "p",
      contextOptions: { locale: "en-US", proxy: { server: "http://ignored:1" } },
      localForwarder: false,
    });
    const call = browser.calls[0];
    expect(call.locale).toBe("en-US");
    expect((call.proxy as { server: string }).server).toBe("http://gate.proxyhat.com:8080");
  });
});

describe("proxyhatProxy / proxyhatContextOptions", () => {
  it("proxyhatProxy resolves and returns a proxy object", async () => {
    const proxy = await proxyhatProxy({ username: "u", password: "p", protocol: "socks5" });
    expect(proxy.server).toBe("socks5://gate.proxyhat.com:1080");
    expect(proxy.password).toBe("p");
  });

  it("proxyhatContextOptions wraps the proxy under { proxy }", async () => {
    const opts = await proxyhatContextOptions({ username: "u", password: "p" });
    expect(opts).toHaveProperty("proxy");
    expect(opts.proxy.server).toBe("http://gate.proxyhat.com:8080");
  });
});
