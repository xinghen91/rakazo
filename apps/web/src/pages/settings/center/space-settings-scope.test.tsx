// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import type { GitRepository } from "@rakazo/contracts";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import { deferred, flush } from "@rakazo/core/test-async";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OrgTaskSettingsPage } from "../../space/OrgTaskSettings";

const rootPath = "/app/board/settings";
const spaces = [
  { id: "a", name: "Design", isDefault: true, canDelete: false },
  { id: "b", name: "Engineering", isDefault: false, canDelete: true },
];
const calls: { path: string; space: string | null; input: unknown }[] = [];
let cleanup: () => void;
let saveGate: Promise<void> | undefined;

beforeEach(() => {
  i18n.load("en", {});
  i18n.activate("en");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
  localStorage.setItem("rakazo:space-id", "a");
  calls.length = 0;
  saveGate = undefined;
  const purposes = new Map([
    ["a", "Design brief"],
    ["b", "Build brief"],
  ]);
  const authors = new Map([
    ["a", "Author A"],
    ["b", "Author B"],
  ]);
  const labels = [{ id: "private", spaceId: "a", name: "Design only" }];
  const person = {
    userId: "colleague",
    name: "Robin",
    email: "member@example.test",
    role: "member",
  };
  const members = new Set<string>();
  const repositories = new Map<string, GitRepository>();
  vi.stubGlobal("fetch", async (request: Request, init?: RequestInit) => {
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const space = new Headers(init?.headers ?? request.headers).get("x-rakazo-space-id");
    const input = request.body ? (await request.clone().json()).json : undefined;
    calls.push({ path, space, input });
    if (!space) throw new Error("Missing space header");
    const reply = (json: unknown) => Response.json({ json });
    switch (path) {
      case "spaces/list":
        return reply({ spaces, current: spaces.find((item) => item.id === space) });
      case "spaceTaskSettings/get":
      case "spaceTaskSettings/save":
        if (path.endsWith("/save")) purposes.set(input.spaceId, input.purpose);
        return reply({
          ...DEFAULT_SPACE_TASK_SETTINGS,
          purpose: purposes.get(input.spaceId),
          canManage: true,
        });
      case "spaces/members/list":
        return reply({
          spaceName: "Engineering",
          members: members.has(space) ? [person] : [],
          addable: members.has(space) ? [] : [person],
          canManage: true,
        });
      case "spaces/members/add":
        members.add(input.spaceId);
        return reply({ ok: true });
      case "boards/workflows":
        return reply({ workflows: [], canManage: false });
      case "workspaceSettings/labels/list":
        return reply({ labels, groups: [], canManage: true });
      case "workspaceSettings/labels/save":
        labels.push({ ...input, id: "new" });
        return reply(labels.at(-1));
      case "workspaceSettings/git/get":
      case "workspaceSettings/git/save":
        if (path.endsWith("/save")) {
          await saveGate;
          authors.set(input.ownerId, input.committerName);
        }
        return reply({
          ownerType: input.ownerType,
          ownerId: input.ownerId ?? "org",
          committerName: authors.get(input.ownerId) ?? "Organization",
          committerEmail: "",
          useMachineGitConfig: true,
          coAuthoredByTrailer: true,
          repositories: [...repositories.values()].filter((repo) => repo.ownerId === input.ownerId),
          canManage: true,
        });
      case "workspaceSettings/git/addRepo": {
        const repository = { ...input, id: "repo-b", position: 0 };
        repositories.set(repository.id, repository);
        return reply(repository);
      }
      case "workspaceSettings/git/removeRepo":
        repositories.delete(input.id);
        return reply({ ok: true });
      case "spaces/remove":
        return reply({ ok: true, activeSpaceId: "fallback" });
      default:
        throw new Error(`Unexpected request: ${path}`);
    }
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function settle() {
  await act(flush);
  await act(flush);
}

async function mount(section: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  cleanup = () => {
    act(() => root.unmount());
    client.clear();
    host.remove();
  };
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[`${rootPath}/${section}`]}>
          <Routes>
            <Route path={`${rootPath}/*`} element={<OrgTaskSettingsPage boardEnabled />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  });
  await settle();
}

async function click(element: HTMLElement | undefined | null) {
  expect(element).toBeTruthy();
  await act(async () => element!.click());
  await settle();
}

function button(label: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => item.textContent?.trim() === label,
  );
}

function open(space: string, tab = "general") {
  return click(document.querySelector(`a[href="${rootPath}/spaces/${space}/${tab}"]`));
}

async function change(selector: string, value: string) {
  const element = document.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

async function pickScope(name: string) {
  await click(document.querySelector('main [role="combobox"]'));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (option) => option.textContent === name,
    ),
  );
}

function expectWrite(path: string, input: Record<string, unknown>) {
  expect(calls.filter((call) => call.path === path)).toEqual([
    { path, space: "b", input: expect.objectContaining(input) },
  ]);
  expect(localStorage.getItem("rakazo:space-id")).toBe("a");
}

it("keeps B's five settings writes and readbacks separate from selected space A", async () => {
  await mount("spaces/a/general");
  const purpose = 'main input[id$="-purpose"]';
  await change(purpose, "Unsaved in A");
  await open("b");
  expect(document.querySelector<HTMLInputElement>(purpose)?.value).toBe("Build brief");
  await change(purpose, "New brief");
  await click(button("Save changes"));
  expectWrite("spaceTaskSettings/save", { spaceId: "b", purpose: "New brief" });
  await open("a");
  expect(document.querySelector<HTMLInputElement>(purpose)?.value).toBe("Design brief");
  await open("b");
  expect(document.querySelector<HTMLInputElement>(purpose)?.value).toBe("New brief");

  await open("b", "members");
  await click(button("Invite"));
  await click(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Robin",
    ),
  );
  expectWrite("spaces/members/add", { spaceId: "b", userId: "colleague" });
  expect(document.querySelector("main ul")?.textContent).toContain("Robin");

  await open("b", "tasks");
  expect(document.querySelector("main")?.textContent).not.toContain("Design only");
  await click(button("Add label"));
  await change("main form input", "Build only");
  await click(button("Save"));
  expectWrite("workspaceSettings/labels/save", { spaceId: "b", name: "Build only" });
  expect(document.querySelector("main")?.textContent).toContain("Build only");

  await open("b", "git");
  await change("main input[name='committerName']", "Builder");
  await click(button("保存更改"));
  expectWrite("workspaceSettings/git/save", {
    ownerType: "space",
    ownerId: "b",
    committerName: "Builder",
  });
  await open("a");
  await open("a", "git");
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Author A",
  );
  await open("b");
  await open("b", "git");
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Builder",
  );

  await open("b", "danger");
  await click(button("Delete Space"));
  expect(calls.some(({ path }) => path === "spaces/remove")).toBe(false);
  await click(button("Confirm deletion"));
  expectWrite("spaces/remove", { spaceId: "b" });
});

it("rebinds Git reads and writes and drops the previous repository draft on a picker switch", async () => {
  await mount("git");
  await pickScope("Design");
  await click(button("添加 Git 仓库"));
  await change("main input[name='repositoryName']", "Repo A");
  await pickScope("Engineering");
  expect(calls.filter(({ path }) => path === "workspaceSettings/git/get").at(-1)).toMatchObject({
    space: "b",
    input: { ownerType: "space", ownerId: "b" },
  });
  expect(button("添加仓库")).toBeUndefined();
  expect(document.querySelector('main [role="combobox"]')?.textContent).toBe("Engineering");
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Author B",
  );
  await change("main input[name='committerName']", "Builder");
  await click(button("保存更改"));
  expectWrite("workspaceSettings/git/save", {
    ownerType: "space",
    ownerId: "b",
    committerName: "Builder",
  });
});

it("restores organization scope after switching away from a space and discards unsaved edits", async () => {
  await mount("git");
  await pickScope("Engineering");
  await change("main input[name='committerName']", "Unsaved author");
  await pickScope("组织");
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Organization",
  );
  await change("main input[name='committerName']", "Shared author");
  await click(button("保存更改"));
  expect(calls.filter(({ path }) => path === "workspaceSettings/git/save")).toEqual([
    {
      path: "workspaceSettings/git/save",
      space: "a",
      input: expect.objectContaining({ ownerType: "organization", committerName: "Shared author" }),
    },
  ]);
  await pickScope("Engineering");
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Author B",
  );
});

it("uses the picked space for repository changes including removal by id alone", async () => {
  await mount("git");
  await pickScope("Design");
  await pickScope("Engineering");
  await change("main input[name='committerName']", "Pending author");
  await click(button("添加 Git 仓库"));
  await change("main input[name='repositoryName']", "Build");
  await change('main input[name="repositoryUrl"]', "https://example.test/build.git");
  await click(button("添加仓库"));
  expectWrite("workspaceSettings/git/addRepo", { ownerType: "space", ownerId: "b", name: "Build" });
  await click(document.querySelector('main button[aria-label="移除 Build"]'));
  expectWrite("workspaceSettings/git/removeRepo", { id: "repo-b" });
  expect(document.querySelector('main button[aria-label="移除 Build"]')).toBeNull();
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Pending author",
  );
});

it("keeps an outstanding space save pinned while editing another space", async () => {
  const gate = deferred<void>();
  saveGate = gate.promise;
  await mount("git");
  await pickScope("Engineering");
  await change("main input[name='committerName']", "Builder");
  await click(button("保存更改"));
  await pickScope("Design");
  await change("main input[name='committerName']", "Design draft");
  await act(async () => gate.resolve());
  await settle();
  expectWrite("workspaceSettings/git/save", {
    ownerType: "space",
    ownerId: "b",
    committerName: "Builder",
  });
  expect(document.querySelector<HTMLInputElement>("main input[name='committerName']")?.value).toBe(
    "Design draft",
  );
});
