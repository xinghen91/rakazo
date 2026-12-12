// @vitest-environment jsdom

import { taskStatusStageKey } from "@rakazo/contracts";
import { flush } from "@rakazo/core/test-async";
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { TaskTypesSettingsPage } from "./TaskTypesSettingsPage";

const api = vi.hoisted(() => ({
  tickets: { list: vi.fn() },
  boards: {
    workflows: vi.fn(),
    customFields: vi.fn(async () => ({ fields: [] })),
    taskStatuses: vi.fn(),
    saveTypeStatuses: vi.fn(async () => ({ saved: true })),
  },
}));

vi.mock("../../lib/query/rpc", () => ({
  rpc: api,
  rpcForSpace: () => api,
  createSpaceRpc: () => api,
  selectedSpaceId: () => "space",
}));

const statuses = [
  { id: "first", name: "首检", category: "started", isDefault: true },
  { id: "second", name: "复检", category: "started", isDefault: false },
];
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createQueryRoot(document.body.appendChild(document.createElement("div")));
  api.boards.taskStatuses.mockResolvedValue({ statuses });
  api.boards.workflows.mockResolvedValue({
    canManage: true,
    workflows: [
      {
        id: "inspection",
        name: "质检",
        description: "",
        active: true,
        isDefault: false,
        defaultStage: "old_review",
        stages: [
          { key: taskStatusStageKey("first"), name: "初检", category: "doing" },
          { key: "old_review", name: "复检", category: "review" },
        ],
        fields: [],
      },
    ],
  });
});

afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  document.body.replaceChildren();
});

async function editType() {
  act(() => root.render(<TaskTypesSettingsPage />));
  await act(flush);
  await act(flush);
  const edit = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Edit task type 质检"]',
  )!;
  act(() => edit.click());
  await act(flush);
  return document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')!;
}

it("sends one edit with the renamed status and the old default, without replacing fields", async () => {
  const save = await editType();
  act(() => save.click());
  await act(flush);
  expect(api.boards.saveTypeStatuses).toHaveBeenCalledTimes(1);
  expect(api.boards.saveTypeStatuses).toHaveBeenCalledWith({
    taskTypeId: "inspection",
    statusIds: ["first", "second"],
    defaultStatusId: "second",
    settings: { name: "质检", description: "", active: true, isDefault: false },
  });
});

it("names ambiguous legacy stages and blocks a partial save", async () => {
  api.boards.taskStatuses.mockResolvedValue({
    statuses: [...statuses, { ...statuses[1], id: "other" }],
  });
  const save = await editType();
  expect(save.disabled).toBe(true);
  expect(document.querySelector('[role="status"]')?.textContent).toContain("复检");
  act(() => save.click());
  expect(api.boards.saveTypeStatuses).not.toHaveBeenCalled();
});
