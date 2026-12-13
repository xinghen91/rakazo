// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QueryUserProvider } from "../../../lib/query/query";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { TicketLinks } from "./TicketLinks";

const api = vi.hoisted(() => ({
  boards: { linkTypes: vi.fn() },
  tickets: {
    links: vi.fn(),
    list: vi.fn(),
    changeLink: vi.fn(),
  },
}));

vi.mock("../../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => "work",
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  container = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(
    container,
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  api.boards.linkTypes.mockResolvedValue({
    canManage: true,
    linkTypes: [
      {
        id: "lt-blocks",
        organizationId: "org-1",
        linkKey: "blocks",
        name: "阻塞",
        outwardDescription: "阻塞",
        inwardDescription: "被阻塞",
        isBuiltin: true,
        position: 0,
      },
      {
        id: "lt-relates",
        organizationId: "org-1",
        linkKey: "relates_to",
        name: "关联",
        outwardDescription: "关联",
        inwardDescription: "关联",
        isBuiltin: true,
        position: 1,
      },
      {
        id: "lt-dup",
        organizationId: "org-1",
        linkKey: "duplicates",
        name: "重复",
        outwardDescription: "重复",
        inwardDescription: "被重复",
        isBuiltin: true,
        position: 2,
      },
      {
        id: "lt-dep",
        organizationId: "org-1",
        linkKey: "depends_on",
        name: "依赖",
        outwardDescription: "依赖于",
        inwardDescription: "被依赖",
        isBuiltin: false,
        position: 3,
      },
      {
        id: "lt-sym",
        organizationId: "org-1",
        linkKey: "same_epic",
        name: "同史诗",
        outwardDescription: "同史诗",
        inwardDescription: "同史诗",
        isBuiltin: false,
        position: 4,
      },
    ],
  });
  api.tickets.links.mockResolvedValue([
    {
      direction: "custom:depends_on:inward",
      label: "被依赖",
      linkTypeKey: "depends_on",
      target: { id: "t-2", title: "Release prep", ref: "OPS-2", archived: false },
    },
  ]);
  api.tickets.list.mockResolvedValue({
    tickets: [{ id: "t-3", title: "Database schema", ref: "OPS-3" }],
  });
  api.tickets.changeLink.mockResolvedValue({ changed: true });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
}

function findButton(text: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find((el) =>
    el.textContent?.includes(text),
  );
  if (!match) throw new Error(`Button not found: ${text}`);
  return match;
}

it("renders custom link type labels from boards.linkTypes and unlinks custom directions", async () => {
  await act(async () =>
    root.render(
      <QueryUserProvider value="viewer">
        <SpaceRpcProvider spaceId="work">
          <TicketLinks ticketId="t-1" onOpen={vi.fn()} />
        </SpaceRpcProvider>
      </QueryUserProvider>,
    ),
  );
  await settle();

  // Expand Ticket relationships.
  await act(async () => findButton("Ticket relationships").click());
  await settle();

  expect(api.boards.linkTypes).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("被依赖");
  expect(container.textContent).toContain("OPS-2");

  // Open relationship editor and verify custom options appear in selector.
  await act(async () => findButton("Add relationship").click());
  await settle();

  const selectTrigger = container.querySelector<HTMLButtonElement>(
    'button[aria-label="Relationship type"]',
  );
  expect(selectTrigger).not.toBeNull();
  await act(async () => selectTrigger!.click());
  await settle();

  const optionTexts = [...document.body.querySelectorAll('[role="option"]')].map((el) =>
    el.textContent?.trim(),
  );
  expect(optionTexts).toContain("Parent ticket");
  expect(optionTexts).toContain("重复");
  expect(optionTexts).toContain("被重复");
  expect(optionTexts).toContain("依赖于");
  expect(optionTexts).toContain("被依赖");
  // Symmetric custom type renders a single option without duplicating inward.
  expect(optionTexts.filter((text) => text === "同史诗")).toHaveLength(1);

  // Unlink existing custom inward link.
  await act(async () => findButton("Unlink").click());
  await settle();
  expect(api.tickets.changeLink).toHaveBeenCalledWith({
    ticketId: "t-1",
    targetId: "t-2",
    direction: "custom:depends_on:inward",
    remove: true,
  });
});
