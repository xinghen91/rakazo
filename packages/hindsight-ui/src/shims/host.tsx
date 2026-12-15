/**
 * What the host application tells the ported UI about itself. The control plane
 * owns neither theme nor language; both come in through this context so the
 * ported components never import host code.
 */
import { createContext, useContext } from "react";
import type { Locale } from "./locale.js";

export interface HostLocale {
  locale: string;
  onLocaleChange?: (locale: Locale) => void;
}

export interface HostTheme {
  theme: "light" | "dark";
  onThemeChange?: (theme: "light" | "dark") => void;
}

export const HostLocaleContext = createContext<HostLocale>({ locale: "en" });
export const HostThemeContext = createContext<HostTheme>({ theme: "light" });

export function useHostLocale(): HostLocale {
  return useContext(HostLocaleContext);
}

export function useHostTheme(): HostTheme {
  return useContext(HostThemeContext);
}
