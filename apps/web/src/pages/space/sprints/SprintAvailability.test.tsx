// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { Ticket, TicketPlan } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { act } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createQueryRoot } from "../../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { SprintsPage } from "../SprintsPage";
import { TicketDialog } from "../tickets/TicketDialog";
import { TicketPlanFields, TicketPlanning } from "../tickets/TicketPlans";
import { WorkspaceShellLayout } from "../WorkspaceShellLayout";
import {
  SprintAvailabilityField,
  SprintAvailabilityNotice,
  sprintSelection,
  useSprintAvailability,
  useSprintNavigation,
} from "./SprintAvailability";

function sprint(spaceId: string, name: string): TicketPlan {
  return {
    id: `internal-${spaceId}`,
    name,
    kind: "sprint",
    state: "active",
    tickets: 1,
    completed: 0,
    startsOn: null,
    endsOn: null,
    description: null,
    archivedAt: null,
    spaces: [{ spaceId, name: "Team", tickets: 1 }],
  };
}
const current = sprint("a", "Delivery");
const historic = { ...sprint("b", "Retrospective"), archivedAt: "2026-01-01T00:00:00Z" };
const project = { ...sprint("b", "Roadmap"), kind: "project" as const, id: "project" };
const onChange = vi.fn();
let root: ReturnType<typeof createQueryRoot>;
let host: HTMLDivElement;
let settings: (id: string) => Promise<boolean>;
const reads: string[] = [];
const writes: unknown[] = [];
const assigned: Ticket = {
  id: "task",
  ref: "T-1",
  boardId: "board",
  spaceId: "b",
  number: 1,
  title: "Review",
  description: null,
  status: "todo",
  priority: "normal",
  assigneeBotId: null,
  assigneeGroupId: null,
  createdByBotId: null,
  createdByUserId: null,
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  sprintId: historic.id,
};

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createQueryRoot(host, new QueryClient({ defaultOptions: { queries: { retry: false } } }));
  settings = async (id) => id === "a";
  reads.length = 0;
  writes.length = 0;
  onChange.mockClear();
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init.headers).get("x-rakazo-space-id")!;
    const body = await request.text();
    const input = body ? JSON.parse(body).json : undefined;
    reads.push(`${space}/${path}`);
    if (path === "spaceTaskSettings/get" && input?.spaceId === space)
      return Response.json({
        json: {
          ...DEFAULT_SPACE_TASK_SETTINGS,
          sprintEnabled: await settings(space),
          canManage: false,
        },
      });
    if (path === "boards/plans")
      return Response.json({
        json: space === "b" ? [historic, project] : space === "a" ? [current, project] : [project],
      });
    if (["boards/assignPlan", "boards/savePlan", "tickets/create"].includes(path)) {
      writes.push({ space, path, input });
      return Response.json({ json: { assigned: true, id: "saved" } });
    }
    const actor = { id: space, name: "Team" };
    const responses: Record<string, unknown> = {
      "spaces/list": { current: actor, spaces: [actor] },
      "inbox/stats": { unread: 0 },
      "bots/list": [],
      "groups/list": [],
      "boards/sprintBurnup": { points: [], total: 0, completed: 0, daysLeft: null },
      "tickets/list": { tickets: space === "b" ? [assigned] : [] },
      "spaces/members/list": { members: [] },
      "workspaceSettings/labels/list": { labels: [] },
      "boards/workflows": { workflows: [], canManage: false },
    };
    if (Object.hasOwn(responses, path)) return Response.json({ json: responses[path] });
    return new Response(null, { status: 404 });
  });
});
afterEach(() => {
  act(() => root.unmount());
  root.queryClient.clear();
  host.remove();
  vi.unstubAllGlobals();
});

function Panel({ value, saved }: { value?: string; saved?: string }) {
  const access = useSprintAvailability();
  const nav = useSprintNavigation(access);
  const selection = sprintSelection(access, [current, historic, project], value, saved);
  return (
    <>
      {nav ? <a href={nav.to}>{nav.label}</a> : null}
      <SprintAvailabilityNotice availability={access} />
      <SprintAvailabilityField selection={selection} onChange={onChange} />
      <output>{selection.blocked ? "blocked" : access.canWrite ? "enabled" : "readonly"}</output>
    </>
  );
}

async function settle() {
  await act(flush);
  await act(flush);
  await act(flush);
}

async function render(space: string, value?: string, saved?: string) {
  await act(async () =>
    root.render(
      <SpaceRpcProvider spaceId={space}>
        <Panel value={value} saved={saved} />
      </SpaceRpcProvider>,
    ),
  );
  await settle();
}

it("keeps archived sprint history and the assigned name without allowing reassignment", async () => {
  await render("b", historic.id, historic.id);
  expect(host.querySelector("a")?.getAttribute("href")).toBe("/app/board/sprints");
  expect(host.querySelector("dd")?.textContent).toBe(historic.name);
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  expect(host.textContent).not.toContain(historic.id);
  expect(host.textContent).not.toContain(current.name);
  expect(host.querySelector("output")?.textContent).toBe("readonly");
  await render("c");
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("dd")).toBeNull();
});

it("allows current-space choices without an extra navigation read and excludes projects", async () => {
  await render("a");
  expect(reads).toEqual(["a/spaceTaskSettings/get"]);
  expect(host.querySelector("output")?.textContent).toBe("enabled");
  await act(async () => host.querySelector<HTMLElement>('[role="combobox"]')!.click());
  await settle();
  const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
  expect(options.map((o) => o.textContent)).toEqual([expect.any(String), current.name]);
  await act(async () => options[1]!.click());
  expect(onChange).toHaveBeenCalledWith(current.id);
});

it("blocks a stale selection after disabling and lets the user explicitly discard it", async () => {
  await render("a", current.id);
  settings = async () => false;
  await act(async () => {
    await root.queryClient.invalidateQueries();
  });
  await settle();
  expect(host.querySelector("output")?.textContent).toBe("blocked");
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLButtonElement>('[role="status"] button')!.click());
  expect(onChange).toHaveBeenCalledWith(null);
});

it("ignores late settings from another space and never exposes its selected name", async () => {
  const late = deferred<boolean>();
  settings = async (id) => (id === "a" ? late.promise : false);
  await render("a", current.id, current.id);
  expect(host.querySelector("output")?.textContent).toBe("readonly");
  await render("b", current.id, current.id);
  late.resolve(true);
  await settle();
  expect(host.querySelector("output")?.textContent).toBe("readonly");
  expect(host.textContent).not.toContain(current.name);
  expect(host.textContent).not.toContain(current.id);
  expect(host.querySelector('[role="combobox"]')).toBeNull();
});

it("keeps history readable on a settings error, then recovers by retrying", async () => {
  settings = async () => {
    throw new Error("offline");
  };
  await render("a", current.id, current.id);
  expect(host.querySelector("a")).toBeTruthy();
  expect(host.querySelector("dd")?.textContent).toBe(current.name);
  expect(host.querySelector("output")?.textContent).toBe("readonly");
  settings = async () => true;
  await act(async () => host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  await settle();
  expect(host.querySelector("output")?.textContent).toBe("enabled");
  expect(host.querySelector('[role="combobox"]')).toBeTruthy();
});

it("keeps a saved archived sprint visible but refuses it for a new ticket", async () => {
  settings = async () => true;
  await render("b", historic.id);
  expect(host.querySelector("output")?.textContent).toBe("blocked");
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  await render("b", historic.id, historic.id);
  expect(host.querySelector("output")?.textContent).toBe("enabled");
  expect(host.querySelector('[role="combobox"]')?.textContent).toContain(historic.name);
  expect(host.textContent).not.toContain(historic.id);
});

it("locks a cached writable form if the settings refresh fails", async () => {
  await render("a", current.id, current.id);
  expect(host.querySelector('[role="combobox"]')).toBeTruthy();
  settings = async () => {
    throw new Error("offline");
  };
  await act(async () => {
    await root.queryClient.invalidateQueries();
  });
  await settle();
  expect(host.querySelector('[role="combobox"]')).toBeNull();
  expect(host.querySelector("dd")?.textContent).toBe(current.name);
  expect(host.querySelector("output")?.textContent).toBe("readonly");
});

async function mount(space: string, children: ReactNode) {
  await act(async () =>
    root.render(
      <MemoryRouter initialEntries={["/app/board/sprints"]}>
        <SpaceRpcProvider spaceId={space}>{children}</SpaceRpcProvider>
      </MemoryRouter>,
    ),
  );
  await settle();
}
function button(text: string) {
  return [...document.querySelectorAll("button")].find((node) => node.textContent === text);
}
async function click(node: HTMLElement) {
  await act(async () => node.click());
  await settle();
}
async function typeIn(field: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("closes the previous editor on a switch, opens archived history and hides the empty entry", async () => {
  const page = (
    <Routes>
      <Route element={<WorkspaceShellLayout />}>
        <Route path="/app/board/sprints" element={<SprintsPage />} />
      </Route>
    </Routes>
  );
  const nav = () => host.querySelector('nav a[href="/app/board/sprints"]');
  await mount("a", page);
  expect(nav()).toBeTruthy();
  await click(button("新建迭代")!);
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
  await mount("b", page);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(nav()?.textContent).toContain("历史迭代");
  expect(host.textContent).toContain(historic.name);
  expect(host.textContent).toContain(assigned.title);
  expect(reads).toContain("b/boards/sprintBurnup");
  expect(host.querySelector('a[href="/app/board?sprint=internal-b"]')).toBeTruthy();
  for (const label of ["新建迭代", "编辑", "恢复", "归档"]) expect(button(label)).toBeUndefined();
  await mount("c", page);
  expect(nav()).toBeNull();
  expect(button("创建第一个迭代")).toBeUndefined();
  expect(host.textContent).not.toContain(historic.name);
  expect(writes).toEqual([]);
});

it("allows only clearing a saved sprint and keeps project assignment writable with default settings", async () => {
  settings = async () => DEFAULT_SPACE_TASK_SETTINGS.sprintEnabled;
  await mount("b", <TicketPlanFields ticket={assigned} />);
  expect(host.querySelector("dd")?.textContent).toBe(historic.name);
  expect(host.querySelectorAll('[role="combobox"]')).toHaveLength(1);
  await click(button("清除迭代关联")!);
  await mount("b", <TicketPlanFields ticket={{ ...assigned, sprintId: null }} />);
  expect(button("清除迭代关联")).toBeUndefined();
  await click(host.querySelector<HTMLElement>('[role="combobox"]')!);
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent === project.name,
    )!,
  );
  expect(writes).toEqual([
    { space: "b", path: "boards/assignPlan", input: { id: "task", kind: "sprint", planId: null } },
    {
      space: "b",
      path: "boards/assignPlan",
      input: { id: "task", kind: "project", planId: project.id },
    },
  ]);
});

it("retains sprint filters and burn-up but permits only project changes in mixed planning", async () => {
  const filter = vi.fn();
  await mount("b", <TicketPlanning onClose={vi.fn()} onFilter={filter} />);
  await click(button(historic.name)!);
  expect(filter).toHaveBeenCalledWith(historic);
  await click(button("Burn-up")!);
  expect(reads).toContain("b/boards/sprintBurnup");
  expect(button("Restore")).toBeUndefined();
  expect(
    [...document.querySelectorAll("button")].filter((el) => el.textContent === "Edit"),
  ).toHaveLength(1);
  await click(button("Add plan")!);
  expect(document.querySelector('[id$="-kind"]')).toBeNull();
  await typeIn(document.querySelector<HTMLInputElement>('input[id$="-name"]')!, "New project");
  await click(button("Save")!);
  expect(writes).toEqual([
    {
      space: "b",
      path: "boards/savePlan",
      input: expect.objectContaining({ kind: "project", name: "New project" }),
    },
  ]);
});

it.each([true, false])(
  "checks the sprint at ticket submission after selection, enabled=%s",
  async (enabled) => {
    await mount(
      "a",
      <TicketDialog
        ticket={null}
        changing={false}
        onChange={vi.fn()}
        bots={[]}
        groups={[]}
        onClose={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    await typeIn(document.querySelector<HTMLInputElement>('input[id$="-title"]')!, "Review");
    const select = [...document.querySelectorAll<HTMLElement>('[role="combobox"]')].find(
      (el) => el.textContent === "不加入迭代",
    )!;
    await click(select);
    await click(
      [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (el) => el.textContent === current.name,
      )!,
    );
    if (!enabled) {
      settings = async () => false;
      await act(async () => {
        await root.queryClient.invalidateQueries();
      });
      await settle();
      expect(button("Create")!.disabled).toBe(true);
      await act(async () => button("Create")!.form!.requestSubmit());
      expect(writes).toEqual([]);
      await click(button("撤销本次选择")!);
      expect(document.querySelector('[id$="-new-project"]')).toBeTruthy();
    }
    await click(button("Create")!);
    expect(writes).toHaveLength(1);
    if (enabled)
      expect(writes[0]).toMatchObject({ path: "tickets/create", input: { sprintId: current.id } });
    else expect(writes[0]).not.toHaveProperty("input.sprintId");
  },
);
