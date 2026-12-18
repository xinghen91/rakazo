import { isIP } from "node:net";
import {
  BOT_MCP_ISSUER_METADATA_PATH,
  BOT_MCP_RESOURCE_METADATA_PATH,
} from "@rakazo/contracts/mcp-paths";
import {
  BROWSER_EGRESS_BROWSER_PATH,
  BROWSER_EGRESS_DESKTOP_PATH,
  USER_DEVICE_CONNECT_PATH,
} from "@rakazo/contracts/user-devices";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ProxyOptions } from "vite";
import { appendForwardedFor } from "./forwarded-for.js";

/** Vite treats a proxy key starting with `^` as a pattern for the request's path and query. */
export const DEVICE_SOCKET = `^(?:${USER_DEVICE_CONNECT_PATH}|${BROWSER_EGRESS_BROWSER_PATH}|${BROWSER_EGRESS_DESKTOP_PATH})(?:\\?|$)`;

/**
 * What the web server forwards to the API, keyed the way Vite's proxy matches: a prefix, or a
 * pattern when the key starts with `^`. Upgrades are limited to the exact paired-device paths.
 */
export const API_ROUTES: Readonly<Record<string, boolean>> = {
  "/api": false,
  [DEVICE_SOCKET]: true,
  "/rpc": false,
  // Native app domain association, served by the API from deployment settings.
  "/.well-known/apple-app-site-association": false,
  "/.well-known/assetlinks.json": false,
  [BOT_MCP_ISSUER_METADATA_PATH]: false,
  [BOT_MCP_RESOURCE_METADATA_PATH]: false,
};

/** Whether the API takes this request, or with `upgrade`, this upgrade; matched as Vite does. */
export function forwardsToApi(url: string | undefined, upgrade = false): boolean {
  if (url === undefined) return false;
  return Object.entries(API_ROUTES).some(
    ([key, upgrades]) =>
      (!upgrade || upgrades) &&
      (key.startsWith("^") ? new RegExp(key).test(url) : url.startsWith(key)),
  );
}

/**
 * The API routes as Vite proxy options, for development and `vite preview` deployments.
 * `allowedHosts` reads the running server's own list: Vite checks it for plain requests but not
 * for the upgrades its proxy forwards.
 */
export function apiProxy(
  target: string,
  allowedHosts: () => readonly string[] | true,
): Record<string, ProxyOptions> {
  const options = (upgrades: boolean): ProxyOptions => ({
    target,
    changeOrigin: true,
    ws: upgrades,
    ...(upgrades
      ? {
          bypass: (req) => {
            const hosts = allowedHosts();
            return hosts === true || hostAllowed(req.headers.host, hosts) ? undefined : false;
          },
        }
      : {}),
    // Append the hop this proxy saw, so the API never mistakes a caller's own header for its
    // address. The API reads past this hop only when it is listed in TRUSTED_PROXIES.
    configure: (proxy) => {
      proxy.on("proxyReq", (proxyReq, req) => {
        proxyReq.setHeader("x-forwarded-for", appendForwardedFor(req));
      });
      // Vite's proxy leaves the caller's response open when the API drops mid-stream, so a client
      // following live updates would never learn to reconnect.
      proxy.on("proxyRes", (proxyRes, _req, res) => {
        proxyRes.once("close", () => {
          if (!proxyRes.complete) res.destroy();
        });
      });
      if (upgrades) {
        proxy.on("proxyReqWs", (proxyReq, req) => {
          proxyReq.setHeader("x-forwarded-for", appendForwardedFor(req));
        });
      }
    },
  });
  return Object.fromEntries(
    Object.entries(API_ROUTES).map(([route, upgrades]) => [route, options(upgrades)]),
  );
}

/**
 * Reverse proxy for an n8n editor mounted at `/n8n`, so the page can embed it same-origin in an
 * iframe. n8n sends `X-Frame-Options: SAMEORIGIN`, which the proxy drops since the embedding page
 * is on this origin; n8n's own CSP still applies inside the frame. Set `RAKAZO_N8N_URL` to the n8n
 * instance (for example `http://127.0.0.1:5678`); unset disables the proxy.
 */
export const N8N_PROXY_PREFIX = "/n8n";

export function n8nProxyTarget(read: (name: string) => string | undefined): string | undefined {
  const raw = read("RAKAZO_N8N_URL")?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

/** Headers an n8n response must not carry back to the browser when framed by Rakazo. */
const N8N_DROP_RESPONSE_HEADERS = new Set(["x-frame-options", "content-security-policy-report-only"]);

export function rewriteN8nResponseHeaders(raw: string[]): string[] {
  const kept: string[] = [];
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index]!.toLowerCase();
    const value = raw[index + 1] ?? "";
    if (N8N_DROP_RESPONSE_HEADERS.has(name)) continue;
    // n8n sets its frame-ancestors to 'self'; the proxy is same-origin so this still holds, but
    // n8n's CSP otherwise blocks Rakazo's styles from reaching into the frame, which is desired.
    if (name === "content-security-policy" && value.includes("frame-ancestors")) continue;
    // Cookies from n8n must be scoped to the proxy prefix and visible to the iframe.
    if (name === "set-cookie") {
      kept.push(raw[index]!, value.replace(/;\s*Path=\/?(?=;|$)/i, `; Path=${N8N_PROXY_PREFIX}`));
      continue;
    }
    kept.push(raw[index]!, value);
  }
  return kept;
}

export const N8N_LOGIN_PATH = `${N8N_PROXY_PREFIX}/rakazo-login`;

/**
 * The sign-in hop: the page first asks the API for a one-time token, then points the editor frame
 * at `/n8n/rakazo-login?token=…`. This exchanges the token for n8n's session cookie, sets it
 * scoped to `/n8n` on this origin, and redirects to the editor, so the frame is signed in.
 */
export function n8nEditorLoginMiddleware(api: string): (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void {
  return (req, res, next) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== N8N_LOGIN_PATH) return next();
    const token = url.searchParams.get("token") ?? "";
    const target = url.searchParams.get("next") || `${N8N_PROXY_PREFIX}/home/workflows`;
    const safeTarget = target.startsWith(`${N8N_PROXY_PREFIX}/`) ? target : `${N8N_PROXY_PREFIX}/home/workflows`;
    if (!token) {
      res.writeHead(302, { location: `${N8N_PROXY_PREFIX}/signin` }).end();
      return;
    }
    void (async () => {
      try {
        const response = await fetch(
          `${api.replace(/\/+$/, "")}/api/n8n-editor/session?token=${encodeURIComponent(token)}`,
          { signal: AbortSignal.timeout(15_000) },
        );
        const body = (await response.json().catch(() => null)) as { cookie?: string } | null;
        const cookie = body?.cookie;
        if (!response.ok || !cookie) {
          res.writeHead(302, { location: `${N8N_PROXY_PREFIX}/signin` }).end();
          return;
        }
        res.writeHead(302, { location: safeTarget, "set-cookie": cookie }).end();
      } catch {
        res.writeHead(502, { "content-type": "text/plain" }).end("n8n sign-in failed");
      }
    })();
  };
}

/** A Vite proxy entry that forwards `/n8n/*` to n8n and frames it; undefined when unconfigured. */
export function n8nProxy(target: string | undefined): Record<string, ProxyOptions> {
  if (!target) return {};
  return {
    [N8N_PROXY_PREFIX]: {
      target,
      changeOrigin: true,
      // n8n mounts every route at `/`; `N8N_PATH` only makes its own links carry the prefix, so the
      // proxy strips it on the way out and the browser keeps seeing `/n8n/...` URLs.
      rewrite: (path) => path.replace(/^\/n8n(?=\/|$)/, "") || "/",
      configure: (proxy) => {
        proxy.on("proxyReq", (proxyReq, req) => {
          proxyReq.setHeader("x-forwarded-for", appendForwardedFor(req));
        });
        proxy.on("proxyRes", (proxyRes) => {
          const headers = proxyRes.rawHeaders;
          for (let index = 0; index < headers.length; index += 2) {
            proxyRes.headers[headers[index]!.toLowerCase()] = undefined as never;
          }
          const rewritten = rewriteN8nResponseHeaders(headers);
          proxyRes.headers = {};
          for (let index = 0; index < rewritten.length; index += 2) {
            const name = rewritten[index]!.toLowerCase();
            const prior = proxyRes.headers[name];
            if (prior === undefined) proxyRes.headers[name] = rewritten[index + 1]!;
            else if (Array.isArray(prior)) prior.push(rewritten[index + 1]!);
            else proxyRes.headers[name] = [String(prior), rewritten[index + 1]!];
          }
        });
      },
    },
  };
}

/** Vite's own Host check for plain requests (isHostAllowedInternal), which it doesn't export. */
export function hostAllowed(host: string | undefined, allowedHosts: readonly string[]): boolean {
  if (host === undefined) return true;
  if (/^(?:file|.+-extension):/i.test(host)) return true;
  const trimmed = host.trim();
  if (trimmed[0] === "[") {
    const end = trimmed.indexOf("]");
    return end >= 0 && isIP(trimmed.slice(1, end)) === 6;
  }
  const colon = trimmed.indexOf(":");
  const hostname = colon === -1 ? trimmed : trimmed.slice(0, colon);
  if (isIP(hostname) === 4) return true;
  if (hostname === "localhost" || hostname.endsWith(".localhost")) return true;
  return allowedHosts.some(
    (allowed) =>
      allowed === hostname ||
      (allowed[0] === "." && (allowed.slice(1) === hostname || hostname.endsWith(allowed))),
  );
}
