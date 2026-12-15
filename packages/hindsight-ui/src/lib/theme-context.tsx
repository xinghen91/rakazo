"use client";

import { createContext, useContext, useMemo } from "react";
import { useHostTheme } from "@/shims/host";

type Theme = "light" | "dark";

interface ThemeContextType {
  theme: Theme;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType | undefined>(undefined);

/** The control plane's theme, owned by the host application. */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { theme, onThemeChange } = useHostTheme();
  const value = useMemo(
    () => ({
      theme,
      toggleTheme: () => onThemeChange?.(theme === "dark" ? "light" : "dark"),
    }),
    [theme, onThemeChange],
  );
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error("useTheme must be used within a ThemeProvider");
  }
  return context;
}
