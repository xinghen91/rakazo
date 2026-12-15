/** The control plane's locale list and the mapping from a host locale onto it. */
import type { Locale } from "@/i18n/config";
import { locales } from "@/i18n/config";

export type { Locale };

export function normalizeLocale(locale: string | null | undefined): Locale {
  if (!locale) return "en";
  if ((locales as readonly string[]).includes(locale)) return locale as Locale;
  const lower = locale.toLowerCase();
  if (lower.startsWith("yue")) return "yue-Hant";
  if (lower.startsWith("zh")) {
    return lower.includes("tw") || lower.includes("hant") || lower.includes("hk")
      ? "zh-TW"
      : "zh-CN";
  }
  const base = lower.split("-")[0] ?? "";
  return (locales as readonly string[]).includes(base) ? (base as Locale) : "en";
}
