// @vitest-environment jsdom

import type { AgentSkill, AgentSkillCatalogEntry } from "@rakazo/contracts";
import { buildSkillMd } from "@rakazo/core";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { SkillManagementPage } from "./SkillManagementPage";
import type { SkillAssignment } from "./SkillManagementPageAssignment";
import { assignmentChange, hasSkillAssignment } from "./SkillManagementPageAssignment";
import { readSkillDocument } from "./SkillManagementPageDocument";

const skill: AgentSkill = {
  id: "fixture-skill",
  name: "Review",
  description: "Check the draft",
  content: buildSkillMd({
    name: "Review",
    description: "Check the draft",
    body: "Inspect fields",
    frontmatter: { version: "2" },
  }),
  source: "user",
  readOnly: false,
  availability: { allSpaces: false, spaceIds: ["space"] },
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
};
const builtin: AgentSkill = {
  ...skill,
  id: "builtin:note",
  name: "Notes",
  source: "builtin",
  readOnly: true,
};
const assignment: SkillAssignment = {
  skillId: skill.id,
  mode: "selected",
  botIds: ["first"],
  revision: 3,
  agents: [
    { id: "first", name: "Reviewer" },
    { id: "second", name: "Author" },
  ],
};

let root: Root;
let client: QueryClient;
let calls: { path: string; space: string | null; input: Record<string, unknown> }[];
let replies: Record<string, unknown>;
const current = { id: "space", name: "Sandbox" };
const queries = spaceQueries(null, current.id);
const assignmentKey = queries.agentSkills.assignment.queryKey({ input: { skillId: skill.id } });

beforeEach(() => {
  calls = [];
  replies = {
    "spaces/list": { current, spaces: [current] },
    "agentSkills/list": [skill, builtin],
    "agentSkills/get": skill,
    "agentSkills/assignment": assignment,
    "agentSkills/assign": { ...assignment, revision: 4, botIds: [] },
    "agentSkills/update": skill,
    "capabilities/list": [],
    "marketplace/catalog": { entries: [], unavailableRegistries: [], skippedEntries: 0 },
    "marketplace/skillDirectorySearch": { results: [] },
  };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    if (path === "notifications/subscribe")
      return new Response(null, { headers: { "content-type": "text/event-stream" } });
    const body = await request.text();
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    calls.push({ path, space, input: body ? JSON.parse(body).json : {} });
    if (!Object.hasOwn(replies, path)) return new Response(null, { status: 404 });
    const result = await replies[path];
    return result instanceof Response ? result : Response.json({ json: result });
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  client.clear();
  vi.unstubAllGlobals();
});

async function show(spaceId?: string) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <SpaceRpcProvider spaceId={spaceId}>
          <MemoryRouter>
            <SkillManagementPage />
          </MemoryRouter>
        </SpaceRpcProvider>
      </QueryClientProvider>,
    ),
  );
  await act(flush);
  await act(flush);
  await act(flush);
}

function rejectConflict() {
  return Response.json(
    { json: { defined: false, code: "CONFLICT", status: 409, message: "Conflict" } },
    { status: 409 },
  );
}

function button(name: string) {
  const element = [...document.querySelectorAll("button")].find(
    (item) => item.getAttribute("aria-label") === name || item.textContent?.trim() === name,
  );
  if (!element) throw new Error(`Missing button ${name}. ${document.body.textContent}`);
  return element;
}

async function click(name: string) {
  await act(async () => button(name).click());
  await act(flush);
}

async function typeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set;
    set?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("never asks for a built-in assignment and does not treat read-only plugin documents as built-ins", async () => {
  const plugin: AgentSkillCatalogEntry = {
    ...skill,
    source: "plugin",
    id: "installed",
    readOnly: true,
  };
  expect(hasSkillAssignment(plugin)).toBe(true);
  expect(hasSkillAssignment({ ...plugin, id: builtin.id })).toBe(false);
  await show();
  expect(
    calls.filter(({ path }) => path === "agentSkills/assignment").map(({ input }) => input),
  ).toEqual([{ skillId: skill.id }]);
  expect(document.querySelector("table")?.textContent).toContain("Reviewer");
  await typeValue(document.querySelector<HTMLInputElement>('input[type="search"]')!, "notes");
  expect(document.querySelector("table")?.textContent).not.toContain(skill.name);
  replies["agentSkills/get"] = builtin;
  await click("Notes");
  expect(document.querySelector("pre")?.textContent).toBe(builtin.content);
  expect(document.querySelector('[data-testid="skill-document"]')?.textContent).not.toContain(
    "删除技能",
  );
  expect(calls.some(({ path }) => path.startsWith("skills/"))).toBe(false);
});

const dialog = () =>
  document.querySelector<HTMLElement>('[role="dialog"][data-testid="skill-assignment"]');
const writes = () => calls.filter(({ path }) => path === "agentSkills/assign");

function agentCheckbox(name: string) {
  const label = [...dialog()!.querySelectorAll("label")].find((item) => item.textContent === name);
  const control = label
    ?.closest('[data-slot="field"]')
    ?.querySelector<HTMLElement>('[role="checkbox"]');
  if (!control) throw new Error(`Missing agent checkbox for ${name}`);
  return control;
}

it("grants only Reviewer from inherited access, then revokes the last grant and reads back nobody", async () => {
  replies["agentSkills/assignment"] = { ...assignment, mode: "inherit", botIds: [], revision: 0 };
  await show(current.id);
  await click("管理 Review 的 Agent 授权");
  expect(dialog()?.textContent).toContain(current.name);
  expect(dialog()?.querySelector('[role="checkbox"]')).toBeNull();
  await act(async () => dialog()!.querySelector<HTMLElement>('[role="combobox"]')!.click());
  const selected = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (option) => option.textContent === "仅指定的 Agent",
  );
  await act(async () => selected!.click());
  await act(async () => agentCheckbox("Reviewer").click());
  expect(agentCheckbox("Reviewer").getAttribute("aria-checked")).toBe("true");
  expect(agentCheckbox("Author").getAttribute("aria-checked")).toBe("false");
  expect(writes()).toHaveLength(0);
  const granted = { ...assignment, revision: 1 };
  replies["agentSkills/assign"] = granted;
  await click("保存授权");
  expect(dialog()).toBeNull();
  expect(document.querySelector("table")?.textContent).toContain("Reviewer");
  expect(document.querySelector("table")?.textContent).not.toContain("Author");
  replies["agentSkills/assignment"] = granted;
  await click("管理 Review 的 Agent 授权");
  expect(agentCheckbox("Reviewer").getAttribute("aria-checked")).toBe("true");
  await click("全部取消");
  const revoked = { ...assignment, revision: 2, botIds: [] };
  replies["agentSkills/assign"] = revoked;
  await click("保存授权");
  expect(writes()).toEqual([
    {
      path: "agentSkills/assign",
      space: current.id,
      input: { skillId: skill.id, mode: "selected", botIds: ["first"], expectedRevision: 0 },
    },
    {
      path: "agentSkills/assign",
      space: current.id,
      input: { skillId: skill.id, mode: "selected", botIds: [], expectedRevision: 1 },
    },
  ]);
  expect(document.querySelector("table")?.textContent).toContain("无人获权");
  replies["agentSkills/assignment"] = revoked;
  const beforeReopen = calls.length;
  await click("管理 Review 的 Agent 授权");
  expect(calls.slice(beforeReopen)).toContainEqual({
    path: "agentSkills/assignment",
    space: current.id,
    input: { skillId: skill.id },
  });
  expect(agentCheckbox("Reviewer").getAttribute("aria-checked")).toBe("false");
  expect(agentCheckbox("Author").getAttribute("aria-checked")).toBe("false");
  expect(button("保存授权").disabled).toBe(true);
});

it("does not leak a selection into the other modes", () => {
  const selected = new Set(["second"]);
  for (const mode of ["inherit", "disabled"] as const) {
    expect(assignmentChange(assignment, mode, selected)).toEqual({
      skillId: skill.id,
      expectedRevision: 3,
      mode,
      botIds: [],
    });
  }
  expect(assignmentChange(assignment, "selected", selected).botIds).toEqual(["second"]);
});

it("uses the fresh revision on open and blocks a conflicting edit until an explicit reload", async () => {
  await show();
  replies["agentSkills/assignment"] = { ...assignment, revision: 5, botIds: [] };
  await click("管理 Review 的 Agent 授权");
  expect(agentCheckbox("Reviewer").getAttribute("aria-checked")).toBe("false");
  await act(async () => agentCheckbox("Author").click());
  replies["agentSkills/assign"] = rejectConflict();
  await click("保存授权");
  expect(writes()[0]?.input).toEqual({
    skillId: skill.id,
    expectedRevision: 5,
    mode: "selected",
    botIds: ["second"],
  });
  expect(agentCheckbox("Author").getAttribute("aria-checked")).toBe("true");
  expect(button("保存授权").disabled).toBe(true);
  await click("保存授权");
  expect(writes()).toHaveLength(1);
  replies["agentSkills/assignment"] = { ...assignment, revision: 6 };
  await click("重新读取");
  expect(agentCheckbox("Reviewer").getAttribute("aria-checked")).toBe("true");
  expect(agentCheckbox("Author").getAttribute("aria-checked")).toBe("false");
  expect(button("保存授权").disabled).toBe(true);
  await click("全部取消");
  await act(async () => agentCheckbox("Author").click());
  replies["agentSkills/assign"] = { ...assignment, revision: 7, botIds: ["second"] };
  await click("保存授权");
  expect(writes()).toHaveLength(2);
  expect(writes()[1]?.input).toEqual({
    skillId: skill.id,
    expectedRevision: 6,
    mode: "selected",
    botIds: ["second"],
  });
  expect(dialog()).toBeNull();
  expect(document.querySelector("table")?.textContent).toContain("Author");
});

it("keeps an edited selection across an incoming revision and refuses a stale save", async () => {
  await show();
  await click("管理 Review 的 Agent 授权");
  await click("全部取消");
  await act(async () =>
    client.setQueryData(assignmentKey, { ...assignment, revision: 4, botIds: ["second"] }),
  );
  await act(flush);
  expect(button("保存授权").disabled).toBe(true);
  expect(document.querySelectorAll('[role="checkbox"][aria-checked="true"]')).toHaveLength(0);
  expect(calls.some(({ path }) => path === "agentSkills/assign")).toBe(false);
});

it("marks mismatched reads unverified and refreshes the current space without losing filters", async () => {
  replies["agentSkills/assignment"] = { ...assignment, skillId: "different" };
  await show();
  const field = document.querySelector<HTMLInputElement>('input[type="search"]')!;
  await typeValue(field, "Review");
  expect(document.querySelector("table")?.textContent).not.toContain("Reviewer");
  expect(document.querySelector('[role="status"]')).toBeTruthy();
  replies["agentSkills/assignment"] = { ...assignment, botIds: [] };
  await click("刷新技能和授权");
  expect(document.querySelector("table")?.textContent).toContain("无人获权");
  expect(field.value).toBe("Review");
  for (const path of ["agentSkills/list", "agentSkills/assignment", "capabilities/list"]) {
    expect(calls.filter((call) => call.path === path).length).toBeGreaterThan(1);
    expect(
      calls.filter((call) => call.path === path).every((call) => call.space === current.id),
    ).toBe(true);
  }
});

it("does not publish an older save response over a newer policy", async () => {
  const pending = deferred<SkillAssignment>();
  replies["agentSkills/assign"] = pending.promise;
  await show();
  await click("管理 Review 的 Agent 授权");
  await click("全部取消");
  await act(async () => {
    button("保存授权").click();
    button("保存授权").click();
  });
  await act(async () => {
    client.setQueryData(assignmentKey, { ...assignment, revision: 5, botIds: ["second"] });
    pending.resolve({ ...assignment, revision: 4, botIds: [] });
  });
  await act(flush);
  expect(calls.filter(({ path }) => path === "agentSkills/assign")).toHaveLength(1);
  expect(document.querySelector("table")?.textContent).toContain("Author");
});

it("resets the editor and scoped reads when a different space is bound", async () => {
  const other = { id: "other", name: "Second space" };
  replies["spaces/list"] = { current, spaces: [current, other] };
  await show(current.id);
  await click("管理 Review 的 Agent 授权");
  await click("全部取消");
  replies["agentSkills/assignment"] = { ...assignment, revision: 0, mode: "inherit", botIds: [] };
  await show(other.id);
  expect(document.querySelector('[data-testid="skill-assignment"]')).toBeNull();
  expect(document.querySelector("table")?.textContent).toContain("继承空间权限");
  expect(calls.findLast(({ path }) => path === "agentSkills/assignment")?.space).toBe(other.id);
  expect(calls.some(({ path }) => path === "agentSkills/assign")).toBe(false);
});

it("pins an in-flight grant to its original space without replacing the next space's draft", async () => {
  const other = { id: "other", name: "Second space" };
  replies["spaces/list"] = { current, spaces: [current, other] };
  replies["agentSkills/assignment"] = { ...assignment, botIds: [] };
  const pending = deferred<SkillAssignment>();
  replies["agentSkills/assign"] = pending.promise;
  await show(current.id);
  await click("管理 Review 的 Agent 授权");
  await act(async () => agentCheckbox("Reviewer").click());
  await click("保存授权");
  expect(button("保存授权").disabled).toBe(true);
  const next = {
    ...assignment,
    agents: [{ id: "third", name: "Editor" }],
    revision: 9,
    botIds: [],
  };
  replies["agentSkills/assignment"] = next;
  await show(other.id);
  expect(dialog()).toBeNull();
  await click("管理 Review 的 Agent 授权");
  expect(dialog()?.textContent).toContain(other.name);
  expect(dialog()?.textContent).not.toContain("Reviewer");
  await act(async () => agentCheckbox("Editor").click());
  await act(async () => pending.resolve({ ...assignment, revision: 4 }));
  await act(flush);
  expect(agentCheckbox("Editor").getAttribute("aria-checked")).toBe("true");
  expect(document.querySelector("table")?.textContent).toContain("无人获权");
  expect(writes()).toHaveLength(1);
  replies["agentSkills/assign"] = { ...next, revision: 10, botIds: ["third"] };
  await click("保存授权");
  expect(writes()).toEqual([
    {
      path: "agentSkills/assign",
      space: current.id,
      input: { skillId: skill.id, mode: "selected", botIds: ["first"], expectedRevision: 3 },
    },
    {
      path: "agentSkills/assign",
      space: other.id,
      input: { skillId: skill.id, mode: "selected", botIds: ["third"], expectedRevision: 9 },
    },
  ]);
  expect(document.querySelector("table")?.textContent).toContain("Editor");
});

it("preserves frontmatter and checks for concurrent edits before a document save", async () => {
  await show();
  await click("Review");
  await click("编辑");
  await typeValue(
    document.querySelector<HTMLTextAreaElement>('textarea[id$="-body"]')!,
    "Inspect units",
  );
  replies["agentSkills/get"] = { ...skill, updatedAt: "2026-01-03T00:00:00Z" };
  await click("保存技能");
  expect(calls.some(({ path }) => path === "agentSkills/update")).toBe(false);
  expect(document.querySelector<HTMLTextAreaElement>('textarea[id$="-body"]')?.value).toBe(
    "Inspect units",
  );
  replies["agentSkills/get"] = skill;
  await click("保存技能");
  expect(calls.find(({ path }) => path === "agentSkills/update")?.input).toEqual({
    skillId: skill.id,
    content: skill.content.replace("Inspect fields", "Inspect units"),
  });
});

it("updates a single reference only after path validation and confirmation", async () => {
  await show();
  await click("Review");
  await click("新增或替换文件");
  const pathField = document.querySelector<HTMLInputElement>('input[id$="-path"]')!;
  await typeValue(pathField, "../../outside.md");
  expect(button("保存文件").disabled).toBe(true);
  await typeValue(pathField, "references/note.md");
  await typeValue(document.querySelector<HTMLTextAreaElement>('textarea[id$="-file"]')!, "Guide");
  await click("保存文件");
  expect(calls.some(({ path }) => path === "agentSkills/update")).toBe(false);
  await click("确认写入");
  expect(calls.find(({ path }) => path === "agentSkills/update")?.input).toEqual({
    skillId: skill.id,
    file: { path: "references/note.md", content: "Guide" },
  });
});

it("keeps directory search opt-in and does not install on search", async () => {
  await show();
  await click("管理技能包");
  await typeValue(
    document.querySelector<HTMLInputElement>('[data-testid="skill-market"] input[type="search"]')!,
    "review",
  );
  expect(calls.some(({ path }) => path === "marketplace/skillDirectorySearch")).toBe(false);
  await click("搜索 skills.sh");
  expect(calls.find(({ path }) => path === "marketplace/skillDirectorySearch")?.input).toEqual({
    query: "review",
  });
  expect(calls.some(({ path }) => path === "capabilities/install")).toBe(false);
});

it("imports only the selected skill document and rejects ambiguous folders", async () => {
  const document = new File([skill.content], "SKILL.md");
  const sibling = new File(["Other"], "note.md");
  expect(await readSkillDocument([document, sibling])).toMatchObject({
    name: skill.name,
    frontmatter: { version: "2" },
  });
  expect(await readSkillDocument([document, sibling, document])).toBeNull();
});
