import type { UserWorkspaceSettings, WorkspaceDensity, WorkspaceTheme } from "@rakazo/contracts";
import { setUiLocale } from "../../../lib/locale/i18n";
import { uiAppearancePreference } from "../../../lib/preferences/ui-appearance";

const THEME_VARIANT_KEY = "rakazo.themeVariant";
const DENSITY_KEY = "rakazo.workspaceDensity";

function themeToAppearance(theme: WorkspaceTheme): "light" | "dark" | "system" {
  if (theme === "light") return "light";
  if (theme === "dark" || theme === "magic-blue" || theme === "classic-dark") return "dark";
  return "system";
}

/** Applies workspace theme variant and UI density directly to the root element and local storage. */
export function applyWorkspaceVisualPreferences(
  theme: WorkspaceTheme,
  density: WorkspaceDensity,
): void {
  uiAppearancePreference.set(themeToAppearance(theme));
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    if (theme === "magic-blue" || theme === "classic-dark") {
      root.dataset.themeVariant = theme;
    } else {
      delete root.dataset.themeVariant;
    }
    root.dataset.density = density;
  }
  try {
    localStorage.setItem(THEME_VARIANT_KEY, theme);
    localStorage.setItem(DENSITY_KEY, density);
  } catch {
    // Private browsing or disabled storage still applies for the current session.
  }
}

/** Applies all visual and locale preferences from a saved UserWorkspaceSettings object. */
export function applyWorkspacePreferences(settings: UserWorkspaceSettings): void {
  applyWorkspaceVisualPreferences(settings.theme, settings.density);
  if (settings.language === "en" || settings.language === "zh-CN") {
    void setUiLocale(settings.language);
  }
}

/** Restores locally persisted theme variant and density before API settings finish loading. */
export function restoreStoredWorkspaceVisualPreferences(): void {
  if (typeof document === "undefined") return;
  try {
    const variant = localStorage.getItem(THEME_VARIANT_KEY);
    if (variant === "magic-blue" || variant === "classic-dark") {
      document.documentElement.dataset.themeVariant = variant;
    }
    const density = localStorage.getItem(DENSITY_KEY);
    if (density === "compact" || density === "default" || density === "comfortable") {
      document.documentElement.dataset.density = density;
    }
  } catch {
    // Ignore storage read errors.
  }
}
