/**
 * next-intl for a React Router app: the `useTranslations` surface the ported
 * Hindsight components call, reading the message catalogs the control plane
 * ships. The active locale follows Rakazo's, so the memory UI matches the rest
 * of the app.
 */

import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useMemo } from "react";
import { normalizeLocale } from "./locale.js";

export type Messages = Record<string, unknown>;
type TranslateValues = Record<string, ReactNode>;
type TagValues = Record<string, ((chunks: ReactNode) => ReactNode) | ReactNode>;

const catalogs = new Map<string, Messages>();

/** Loads one catalog once; the JSON is static, so the promise is memoized. */
export function loadCatalog(locale: string): Promise<Messages> {
  const picked = normalizeLocale(locale);
  const cached = catalogs.get(picked);
  if (cached) return Promise.resolve(cached);
  return import(`../messages/${picked}.json`).then((module) => {
    const messages = module.default as Messages;
    catalogs.set(picked, messages);
    return messages;
  });
}

function resolve(messages: Messages, key: string): unknown {
  let node: unknown = messages;
  for (const part of key.split(".")) {
    if (!node || typeof node !== "object") return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

/** `{count} memories` with `{slot}` filled from `values`; unmatched braces stay literal. */
function interpolate(template: string, values?: TranslateValues): ReactNode {
  if (!values) return template;
  const parts = template.split(/(\{[a-zA-Z0-9_]+\})/g);
  if (parts.length === 1) return template;
  return parts.map((part, index) => {
    const name = part.match(/^\{([a-zA-Z0-9_]+)\}$/)?.[1];
    if (!name) return part;
    const value = values[name];
    return typeof value === "function" ? (
      <span key={`${name}-${index}`}>{(value as (chunks: ReactNode) => ReactNode)(part)}</span>
    ) : (
      <span key={`${name}-${index}`}>{value ?? part}</span>
    );
  });
}

/** Picks the `one` / `other` branch of an ICU plural, when the message uses one. */
function plural(template: string, values?: TranslateValues): string {
  if (!values) return template;
  const count = Number(values.count);
  const pluralIndex = template.indexOf("{count, plural,");
  if (pluralIndex === -1) return template;
  const one = template.match(/\bone\s*\{([^{}]*)\}/);
  const other = template.match(/\bother\s*\{([^{}]*)\}/);
  const branch = count === 1 ? (one?.[1] ?? other?.[1]) : (other?.[1] ?? one?.[1]);
  return branch ?? template;
}

export const LocaleContext = createContext<string>("en");
export const MessagesContext = createContext<Messages>({});

/**
 * The locale the mounted `NextIntlClientProvider` last announced. Formatting helpers
 * that are plain functions (relative time, durations) read it, since they cannot
 * call a hook; a provider mount is what makes the rest of the tree use the locale,
 * so this stays in step with what the components render.
 */
let activeLocale = "en";

/** The BCP-47 tag for `Intl` formatters, matching the active message catalog. */
export function activeIntlLocale(): string {
  return activeLocale;
}

function useMessages(): Messages {
  return useContext(MessagesContext);
}

export type TranslateFn = ((key: string, values?: Record<string, string | number>) => string) & {
  /** `t.rich` passes React nodes for the message's `<tag>…</tag>` pairs. */
  rich: (key: string, tags?: TagValues) => ReactNode;
  /** ICU plurals arrive as `{count, plural, one {…} other {…}}`. */
  markup: (key: string, values?: Record<string, string | number>) => string;
  has: (key: string) => boolean;
};

/** The translator the ported components call: `t("key")` and `t.rich("key", {tag})`. */
export function useTranslations(namespace?: string): TranslateFn {
  const messages = useMessages();
  return useMemo(() => {
    const base = (key: string, values?: Record<string, string | number>): string => {
      const found = resolve(messages, namespace ? `${namespace}.${key}` : key);
      const template =
        typeof found === "string" ? found : (resolve(messages, key) as string | undefined);
      if (typeof template !== "string") return namespace ? `${namespace}.${key}` : key;
      if (values) {
        return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
          const value = values[name];
          return value === undefined || value === null ? match : String(value);
        });
      }
      return template;
    };
    const t = base as TranslateFn;
    t.rich = (key: string, tags?: TagValues): ReactNode => {
      const found = resolve(messages, namespace ? `${namespace}.${key}` : key);
      const template = typeof found === "string" ? found : undefined;
      if (!template) return key;
      if (!tags) return template;
      return template.split(/(<[a-zA-Z0-9_]+>[^<]*<\/[a-zA-Z0-9_]+>)/g).map((part, index) => {
        const match = part.match(/^<([a-zA-Z0-9_]+)>([^<]*)<\/\1>$/);
        const tag = match?.[1];
        if (!tag) return part;
        const render = tags[tag];
        if (typeof render === "function") {
          return <span key={`${tag}-${index}`}>{render(match?.[2])}</span>;
        }
        return render ?? match?.[2];
      });
    };
    t.markup = (key: string, values?: Record<string, string | number>) => base(key, values);
    t.has = (key: string) =>
      typeof resolve(messages, namespace ? `${namespace}.${key}` : key) === "string";
    return t;
  }, [namespace, messages]);
}

export type TranslationValues = TranslateValues;

export function NextIntlClientProvider({
  locale,
  messages,
  children,
}: {
  locale: string;
  messages: Messages;
  children: ReactNode;
}) {
  activeLocale = locale;
  return (
    <LocaleContext.Provider value={locale}>
      <MessagesContext.Provider value={messages}>{children}</MessagesContext.Provider>
    </LocaleContext.Provider>
  );
}

export function hasLocale(
  candidates: readonly string[],
  locale: string | undefined,
): locale is string {
  return locale !== undefined && candidates.includes(locale);
}

export function useLocale(): string {
  return useContext(LocaleContext);
}

export function getTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function useFormatter() {
  return useMemo(
    () => ({
      dateTime: (value: Date | number, _options?: Record<string, unknown>) =>
        new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(
          value,
        ),
      number: (value: number, _options?: Record<string, unknown>) =>
        new Intl.NumberFormat(undefined).format(value),
    }),
    [],
  );
}
