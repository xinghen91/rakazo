// @vitest-environment jsdom

import type { UserWorkspaceSettings } from "@rakazo/contracts";
import { DEFAULT_USER_WORKSPACE_SETTINGS } from "@rakazo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { activateUiLocaleMock, setUiLocaleMock } = vi.hoisted(() => ({
  activateUiLocaleMock: vi.fn().mockResolvedValue("zh-CN"),
  setUiLocaleMock: vi.fn().mockResolvedValue("zh-CN"),
}));

vi.mock("../../../lib/locale/i18n", () => ({
  activateUiLocale: activateUiLocaleMock,
  setUiLocale: setUiLocaleMock,
}));

import {
  applyOrgDefaultLanguage,
  applyWorkspacePreferences,
  resolveEffectiveWorkspaceLocale,
} from "./apply-workspace-preferences";

const baseSettings: UserWorkspaceSettings = {
  ...DEFAULT_USER_WORKSPACE_SETTINGS,
};

describe("apply-workspace-preferences", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
    localStorage.clear();
    activateUiLocaleMock.mockClear();
    setUiLocaleMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("prefers explicit member language over organization default", () => {
    expect(resolveEffectiveWorkspaceLocale("en", "zh-CN")).toBe("en");
    expect(resolveEffectiveWorkspaceLocale("zh-CN", "en")).toBe("zh-CN");
    expect(resolveEffectiveWorkspaceLocale(undefined, "en")).toBe("en");
    expect(resolveEffectiveWorkspaceLocale(null, undefined)).toBeNull();
  });

  it("applies explicit member language instead of organization fallback", () => {
    applyWorkspacePreferences({ ...baseSettings, language: "zh-CN" }, "en");
    expect(setUiLocaleMock).toHaveBeenCalledWith("zh-CN");
    expect(activateUiLocaleMock).not.toHaveBeenCalled();
  });

  it("applies organization default on org save only when member has no explicit override", () => {
    applyOrgDefaultLanguage("en", false);
    expect(setUiLocaleMock).not.toHaveBeenCalled();
    expect(activateUiLocaleMock).toHaveBeenCalledWith("en");
    expect(localStorage.getItem("rakazo.orgDefaultLanguage")).toBe("en");

    activateUiLocaleMock.mockClear();
    applyOrgDefaultLanguage("zh-CN", true);
    expect(activateUiLocaleMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("rakazo.orgDefaultLanguage")).toBe("zh-CN");
  });
});
