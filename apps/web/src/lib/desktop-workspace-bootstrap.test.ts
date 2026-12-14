// @vitest-environment jsdom
import type { Me, RakazoDesktop } from "@rakazo/contracts";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  me: vi.fn(),
  update: vi.fn(),
  applyAccountCapabilities: vi.fn(),
  peekInitialBootstrap: vi.fn(),
}));

vi.mock("./bootstrap", () => ({
  applyAccountCapabilities: mocks.applyAccountCapabilities,
  peekInitialBootstrap: mocks.peekInitialBootstrap,
}));
vi.mock("./query/rpc", () => ({
  rpc: {
    me: mocks.me,
    preferences: { update: mocks.update },
  },
}));

function account(labs: string[] = []): Me {
  return {
    userId: "user-desktop-1",
    email: "alex@example.com",
    name: "Alex",
    spaceId: "space-1",
    labs,
    labsAvailable: ["mail", "calendar", "board", "collections", "brief_updates"],
  } as unknown as Me;
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mocks.peekInitialBootstrap.mockReturnValue(undefined);
});

afterEach(() => {
  delete window.rakazoDesktop;
});

it("enables integrated Web workspace apps once on first desktop launch", async () => {
  window.rakazoDesktop = { platform: "darwin" } as RakazoDesktop;
  const enabled: string[] = [];
  mocks.me.mockResolvedValueOnce(account([]));
  mocks.update.mockImplementation(async ({ labToggle }: { labToggle: { feature: string } }) => {
    enabled.push(labToggle.feature);
    return account([...enabled]);
  });
  const { hydrateWorkspaceCapabilities } = await import("./desktop-workspace-bootstrap");
  const boardReady = await hydrateWorkspaceCapabilities("user-desktop-1");
  expect(boardReady).toBe(true);
  expect(enabled).toEqual(["mail", "calendar", "board", "collections"]);
  expect(mocks.applyAccountCapabilities).toHaveBeenLastCalledWith(
    expect.objectContaining({ labs: ["mail", "calendar", "board", "collections"] }),
  );
  expect(window.localStorage.getItem("rakazo:desktop:workspace-apps-v1:user-desktop-1")).toBe("1");
});

it("does not re-enable workspace apps on web browsers", async () => {
  mocks.me.mockResolvedValueOnce(account([]));
  const { hydrateWorkspaceCapabilities } = await import("./desktop-workspace-bootstrap");
  const boardReady = await hydrateWorkspaceCapabilities("user-web-1");
  expect(boardReady).toBe(false);
  expect(mocks.update).not.toHaveBeenCalled();
});
