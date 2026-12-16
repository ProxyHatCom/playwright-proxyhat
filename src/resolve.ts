import { ProxyHat } from "proxyhat";
import type { ResolvedCredentials } from "./proxy.js";

export interface CredentialOptions {
  /** ProxyHat API key — auto-selects an active residential sub-user. Defaults to `PROXYHAT_API_KEY`. */
  apiKey?: string;
  /** Explicit gateway login (`proxy_username`). Defaults to `PROXYHAT_USERNAME`. */
  username?: string;
  /** Explicit gateway password (`proxy_password`). Defaults to `PROXYHAT_PASSWORD`. */
  password?: string;
  /** Pick a specific sub-user by uuid or name (with an API key). Defaults to `PROXYHAT_SUBUSER`. */
  subUser?: string;
  /** Override the management API base URL. */
  baseUrl?: string;
}

/**
 * A city is only resolvable together with its region (`-city-` needs a
 * `-region-` before it). Fail loudly instead of sending a username the gateway
 * cannot resolve.
 */
export function assertCityHasRegion(targeting: { region?: string; city?: string }, pkg: string): void {
  const region = targeting.region?.trim().toLowerCase();
  if (targeting.city && (!region || region === "any")) {
    throw new Error(
      `${pkg}: \`city\` ("${targeting.city}") requires \`region\` — pass both (e.g. region: "california", city: "los_angeles").`,
    );
  }
}

function env(name: string): string | undefined {
  const value = typeof process !== "undefined" ? process.env?.[name] : undefined;
  return value?.trim() || undefined;
}

/**
 * Resolve gateway credentials from explicit options or the environment.
 *
 * Precedence: explicit `username`/`password` (or `PROXYHAT_USERNAME`/`PASSWORD`)
 * win; otherwise an API key (`PROXYHAT_API_KEY`) looks up your sub-users and
 * picks an active one with remaining traffic — or the one named by `subUser`.
 */
export async function resolveCredentials(options: CredentialOptions = {}): Promise<ResolvedCredentials> {
  const username = options.username ?? env("PROXYHAT_USERNAME");
  const password = options.password ?? env("PROXYHAT_PASSWORD");
  if (username && password) return { username, password };

  const apiKey = options.apiKey ?? env("PROXYHAT_API_KEY");
  if (!apiKey) {
    throw new Error(
      "playwright-proxyhat: no credentials. Pass { apiKey } (or PROXYHAT_API_KEY), " +
        "or { username, password } (PROXYHAT_USERNAME / PROXYHAT_PASSWORD).",
    );
  }

  const client = new ProxyHat({ apiKey, baseUrl: options.baseUrl });
  const list = await client.sub_users.list();
  const want = (options.subUser ?? env("PROXYHAT_SUBUSER"))?.trim();
  // Only a sub-user that can authenticate right now: lifecycle "active" (a
  // missing field counts as active), not still provisioning, not suspended, and
  // not out of traffic. `traffic_limit` only caps when `is_traffic_limited` is
  // set; a limited sub-user with limit 0 has no traffic at all.
  const usable = list.filter((s) => {
    const x = s as typeof s & { lifecycle_status?: string; provisioning?: boolean };
    if (x.lifecycle_status && x.lifecycle_status !== "active") return false;
    if (x.provisioning) return false;
    if (s.suspended_at) return false;
    if (s.is_traffic_limited && s.used_traffic >= s.traffic_limit) return false;
    return true;
  });
  const chosen = want ? list.find((s) => s.uuid === want || s.name === want) : usable[0];

  if (!chosen?.proxy_username || !chosen?.proxy_password) {
    throw new Error(
      want
        ? `playwright-proxyhat: no sub-user matched "${want}" (or it has no proxy credentials).`
        : "playwright-proxyhat: no usable sub-user found (all suspended, still provisioning or out of traffic). " +
          "Create one, top up, or pass { subUser }.",
    );
  }
  return { username: chosen.proxy_username, password: chosen.proxy_password };
}
