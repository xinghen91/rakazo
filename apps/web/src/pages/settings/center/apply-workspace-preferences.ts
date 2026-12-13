import type {
  OrgLanguage,
  UserWorkspaceSettings,
  WorkspaceDensity,
  WorkspaceTheme,
} from "@rakazo/contracts";
import { activateUiLocale, setUiLocale } from "../../../lib/locale/i18n";
import { uiAppearancePreference } from "../../../lib/preferences/ui-appearance";

const THEME_VARIANT_KEY = "rakazo.themeVariant";
const DENSITY_KEY = "rakazo.workspaceDensity";
const ORG_DEFAULT_LANGUAGE_KEY = "rakazo.orgDefaultLanguage";

function themeToAppearance(theme: WorkspaceTheme): "light" | "dark" | "system" {
  if (theme === "light") return "light";
  if (theme === "dark" || theme === "magic-blue" || theme === "classic-dark") return "dark";
  return "system";
}

/** Applies workspace theme variant and UI density directly to the root element and local storage. */
function applyWorkspaceVisualPreferences(theme: WorkspaceTheme, density: WorkspaceDensity): void {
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

/**
 * Resolves the active UI locale from the member's own preference and the organization default.
 * An explicit member choice (`en` or `zh-CN`) always overrides the organization default;
 * when no explicit member preference exists yet, the organization's default language takes effect.
 */
export function resolveEffectiveWorkspaceLocale(
  userLanguage?: UserWorkspaceSettings["language"] | null,
  orgDefaultLanguage?: OrgLanguage | null,
): OrgLanguage | null {
  if (userLanguage === "en" || userLanguage === "zh-CN") return userLanguage;
  if (orgDefaultLanguage === "en" || orgDefaultLanguage === "zh-CN") return orgDefaultLanguage;
  return null;
}

/** Applies the organization default language whenever the member has not set an explicit locale. */
export function applyOrgDefaultLanguage(
  orgDefaultLanguage: OrgLanguage,
  hasExplicitUserLocale = false,
): void {
  try {
    localStorage.setItem(ORG_DEFAULT_LANGUAGE_KEY, orgDefaultLanguage);
  } catch {
    // Ignore storage write errors in private browsing mode.
  }
  if (hasExplicitUserLocale) return;
  void activateUiLocale(orgDefaultLanguage);
}

/** Applies all visual and locale preferences from a saved UserWorkspaceSettings object. */
export function applyWorkspacePreferences(
  settings: UserWorkspaceSettings,
  orgDefaultLanguage?: OrgLanguage | null,
): void {
  applyWorkspaceVisualPreferences(settings.theme, settings.density);
  if (settings.language === "en" || settings.language === "zh-CN") {
    void setUiLocale(settings.language);
    return;
  }
  const fallback = resolveEffectiveWorkspaceLocale(settings.language, orgDefaultLanguage);
  if (fallback) {
    void activateUiLocale(fallback);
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
