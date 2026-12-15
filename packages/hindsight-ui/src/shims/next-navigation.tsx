/**
 * Next.js app-router navigation, re-expressed over React Router.
 *
 * The control plane's URL space (`/banks/{id}?view=…`, `/knowledge-banks/{id}` …)
 * is mapped onto one Rakazo route, `/app/memory`, with the control-plane path
 * carried in the query string (`?bank=…&view=…`). Every navigation the ported
 * components make goes through here, so the browser URL stays shareable.
 */

import type { MouseEvent, ReactNode } from "react";
import { useCallback, useMemo } from "react";
import {
  useLocation,
  useNavigate,
  useSearchParams as useRouteSearchParams,
} from "react-router-dom";

/** Rakazo route the memory UI is mounted on. */
export const MEMORY_ROUTE = "/app/memory";

/**
 * The control-plane paths that mean "no bank selected". Every one of them lands
 * on the banks overview; the knowledge-bank list is reached by `?kb=list`.
 */
const OVERVIEW_PATHS = new Set(["/", "/dashboard"]);

function decode(value: string | null): string | null {
  if (value === null) return null;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export interface MemoryLocation {
  /** Control-plane page path, e.g. `/banks/my-bank` or `/knowledge-banks`. */
  pathname: string;
  /** The control plane's own query string, e.g. `view=data&subTab=world`. */
  search: string;
  /** `memory` for a memory bank, `knowledge` for a knowledge bank, else `null`. */
  kind: "memory" | "knowledge" | null;
  bankId: string | null;
}

/** Reads the control-plane location out of Rakazo's `/app/memory?…` URL. */
export function memorySearchFromPath(search: string): URLSearchParams {
  const params = new URLSearchParams(search);
  const bank = params.get("bank");
  const view = params.get("view");
  const out = new URLSearchParams();
  if (bank !== null) out.set("bank_id", bank);
  for (const [name, value] of params) {
    if (name === "bank" || name === "view" || name === "kb") continue;
    out.append(name, value);
  }
  if (view) out.set("view", view);
  return out;
}

/** Inverse of `memorySearchFromPath`: packs a control-plane query into Rakazo's. */
function toRakazoSearch(pathname: string, search: string): string {
  const cp = new URLSearchParams(search);
  const out = new URLSearchParams();
  const kind = pathname.startsWith("/knowledge-banks") ? "knowledge" : "memory";
  if (kind === "knowledge") out.set("kb", "1");
  const bankMatch = pathname.match(/^\/(?:banks|knowledge-banks)\/([^/?]+)/);
  const bankId = bankMatch ? decodeURIComponent(bankMatch[1]) : null;
  if (bankId) out.set("bank", bankId);
  for (const [name, value] of cp) {
    if (name === "bank_id") continue;
    out.append(name, value);
  }
  return out.toString();
}

export function memoryHref(pathname: string, search = ""): string {
  const query = toRakazoSearch(pathname, search);
  return query ? `${MEMORY_ROUTE}?${query}` : MEMORY_ROUTE;
}

/** The control-plane location the current Rakazo URL stands for. */
export function useMemoryLocation(): MemoryLocation {
  const [searchParams] = useRouteSearchParams();
  return useMemo<MemoryLocation>(() => {
    const bank = searchParams.get("bank");
    const kind = searchParams.get("kb") === "1" ? "knowledge" : bank ? "memory" : null;
    const pathname = bank
      ? `/${kind === "knowledge" ? "knowledge-banks" : "banks"}/${encodeURIComponent(bank)}`
      : kind === "knowledge"
        ? "/knowledge-banks"
        : "/dashboard";
    const cp = new URLSearchParams();
    for (const [name, value] of searchParams) {
      if (name === "bank" || name === "kb") continue;
      cp.append(name, value);
    }
    return { pathname, search: cp.toString() ? `?${cp.toString()}` : "", kind, bankId: bank };
  }, [searchParams]);
}

export function usePathname(): string {
  return useMemoryLocation().pathname;
}

/** Next's `useSearchParams`, over the control-plane query (bank/view/…). */
export function useSearchParams(): URLSearchParams {
  const location = useLocation();
  return useMemo(() => {
    const params = new URLSearchParams(location.search);
    const bank = params.get("bank");
    const out = new URLSearchParams();
    if (bank) out.set("bank_id", bank);
    for (const [name, value] of params) {
      if (name === "bank" || name === "kb") continue;
      out.append(name, value);
    }
    return out;
  }, [location.search]);
}

/** Next's `useParams`, over the control-plane path. */
export function useParams<T extends Record<string, string | string[]>>(): T {
  const { pathname } = useMemoryLocation();
  return useMemo(() => {
    const match = pathname.match(/^\/(?:banks|knowledge-banks)\/([^/?]+)/);
    return (match ? { bankId: decodeURIComponent(match[1]) } : {}) as T;
  }, [pathname]);
}

export interface MemoryRouter {
  push: (href: string, _options?: { scroll?: boolean }) => void;
  replace: (href: string, _options?: { scroll?: boolean }) => void;
  refresh: () => void;
  back: () => void;
}

/** Next's `useRouter`, over React Router: every href is a control-plane path. */
export function useRouter(): MemoryRouter {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      push: (href: string) => navigate(toMemoryHref(href)),
      replace: (href: string) => navigate(toMemoryHref(href), { replace: true }),
      refresh: () => navigate(0),
      back: () => navigate(-1),
    }),
    [navigate],
  );
}

/** `/banks/x?view=home` → `/app/memory?bank=x&view=home`; Rakazo paths pass through. */
export function toMemoryHref(href: string): string {
  if (href.startsWith(MEMORY_ROUTE) || href.startsWith("/app/") || /^https?:\/\//.test(href)) {
    return href;
  }
  const [pathname = "/", ...rest] = href.split("?");
  return memoryHref(pathname, rest.join("?"));
}

/** The `hrefFor` callback the knowledge-bank sidebar and stats cards call. */
export function useHrefFor(): (href: string) => string {
  return useCallback((href: string) => toMemoryHref(href), []);
}
