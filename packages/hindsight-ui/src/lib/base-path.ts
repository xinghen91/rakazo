/**
 * URL helpers for a control plane embedded in another app.
 *
 * Page routes are virtual: the memory UI lives at one Rakazo route (`/app/memory`)
 * and encodes the control plane's own path in the `bank` / `view` query parameters.
 * API calls and the control plane's own static assets are same-origin under
 * `/api/hindsight`, which Rakazo's server proxies to the control plane.
 */

const ABSOLUTE_URL_PATTERN = /^[a-z][a-z\d+\-.]*:\/\//i;

/** Rakazo's server route that proxies to the Hindsight control plane. */
export const CONTROL_PLANE_PROXY_PREFIX = "/api/hindsight";

function ensureLeadingSlash(path: string): string {
  if (!path) return "/";
  return path.startsWith("/") ? path : `/${path}`;
}

/** Prefixes any control-plane path (API or static asset) with the proxy mount point. */
export function withBasePath(path: string): string {
  if (ABSOLUTE_URL_PATTERN.test(path) || path.startsWith("//")) return path;
  return `${CONTROL_PLANE_PROXY_PREFIX}${ensureLeadingSlash(path)}`;
}

/** Alias kept for the call sites that read as API calls. */
export const controlPlaneApiPath = withBasePath;

// Validates a `returnTo` query parameter to prevent open-redirect attacks
// (e.g. ?returnTo=//evil.com, ?returnTo=javascript:...). Returns the fallback
// when the value isn't a safe same-origin app path.
export function sanitizeReturnTo(
  rawValue: string | null | undefined,
  fallback = "/dashboard",
): string {
  if (!rawValue) return fallback;
  const trimmed = rawValue.replace(/^[\x00-\x20]+/, "");
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\") || ABSOLUTE_URL_PATTERN.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export function stripBasePath(path: string): string {
  return path;
}

export function normalizeBasePath(): string {
  return "";
}
