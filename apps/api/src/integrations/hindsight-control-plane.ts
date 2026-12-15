import { getLogger } from "@rakazo/logging";
import type { Hono } from "hono";

/**
 * `/api/hindsight/*`: the Hindsight control plane, proxied under Rakazo's own origin so its
 * UI can run inside the app. The upstream address comes from deployment configuration, never
 * from the request, so a signed-in member cannot point it elsewhere.
 */

/** Prefix the ported control-plane UI prefixes every API path and asset with. */
export const HINDSIGHT_PROXY_PREFIX = "/api/hindsight";

const PASS_THROUGH_HEADERS = new Set([
  "accept",
  "accept-language",
  "content-type",
  "content-disposition",
  "range",
  "if-none-match",
  "if-modified-since",
  "last-event-id",
  "cache-control",
  "x-requested-with",
]);

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "cookie",
  "authorization",
]);

/**
 * The proxy decodes the upstream body (Node's `fetch` always delivers `response.body`
 * decompressed) but copies headers verbatim, so these would misdescribe what is sent on.
 */
const BODY_DESCRIBING_HEADERS = new Set(["content-encoding", "content-length"]);

/** Headers Rakazo sets on the proxied response, which must not be copied back. */
const STRIPPED_RESPONSE_HEADERS = new Set([
  ...HOP_BY_HOP,
  ...BODY_DESCRIBING_HEADERS,
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "strict-transport-security",
  "set-cookie",
]);

function forwardedPath(pathname: string): string {
  const rest = pathname.replace(/^\/api\/hindsight\/?/, "/");
  return rest || "/";
}

/** Rewrites upstream redirects so navigation stays under the proxy prefix. */
function rewriteLocation(location: string): string {
  if (location.startsWith(HINDSIGHT_PROXY_PREFIX) || /^[a-z][a-z\d+\-.]*:\/\//i.test(location)) {
    return location;
  }
  return `${HINDSIGHT_PROXY_PREFIX}${location.startsWith("/") ? "" : "/"}${location}`;
}

export interface HindsightControlPlaneOptions {
  /** The control plane's origin, from deployment settings. */
  baseUrl: string;
  /** The signed-in member; null answers 401. */
  sessionActor: (request: Request) => Promise<{ userId: string; spaceId: string } | null>;
}

export function mountHindsightControlPlane(
  app: Hono,
  { baseUrl, sessionActor }: HindsightControlPlaneOptions,
): void {
  const logger = getLogger();
  const upstream = new URL(baseUrl);
  app.all(`${HINDSIGHT_PROXY_PREFIX}/*`, async (c) => {
    const actor = await sessionActor(c.req.raw);
    if (!actor) return c.body(null, 401);
    const target = new URL(forwardedPath(c.req.path), upstream);
    target.search = new URL(c.req.url).search;
    const headers = new Headers();
    for (const [name, value] of c.req.raw.headers) {
      if (PASS_THROUGH_HEADERS.has(name)) headers.set(name, value);
    }
    // The body is forwarded decoded, so the upstream must not compress it.
    headers.set("accept-encoding", "identity");
    let body: ArrayBuffer | undefined;
    if (!["GET", "HEAD"].includes(c.req.method)) {
      body = await c.req.raw.arrayBuffer();
      if (body.byteLength === 0) body = undefined;
    }
    const response = await fetch(target, {
      method: c.req.method,
      headers,
      body,
      redirect: "manual",
      signal: c.req.raw.signal,
    }).catch((error: unknown) => {
      logger.warn("Hindsight control plane is unreachable", {
        "error.message": error instanceof Error ? error.message : String(error),
      });
      return null;
    });
    if (!response) return c.body(null, 502);
    const out = new Headers();
    for (const [name, value] of response.headers) {
      if (STRIPPED_RESPONSE_HEADERS.has(name)) continue;
      if (name === "location") {
        out.set(name, rewriteLocation(value));
        continue;
      }
      out.set(name, value);
    }
    out.set("cache-control", "no-store");
    return new Response(response.body, { status: response.status, headers: out });
  });
}
