// @vitest-environment jsdom

import { i18n } from "@lingui/core";
import { flush } from "@rakazo/core/test-async";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { createQueryRoot } from "../../lib/query/query-root.test-support";
import { SpaceRpcProvider } from "../../lib/query/space-rpc";
import { TriagePage } from "./TriagePage";
import { WorkspaceShellLayout } from "./WorkspaceShellLayout";

it("switches triage navigation and creation by space while keeping the disabled queue drainable", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  i18n.load("en", {});
  i18n.activate("en");
  const updates: unknown[] = [];
  vi.stubGlobal("fetch", async (request: Request, init: RequestInit) => {
    const space = new Headers(init.headers).get("x-rakazo-space-id");
    const path = new URL(request.url).pathname.slice("/rpc/".length);
    const body = await request.text();
    const input = body ? JSON.parse(body).json : undefined;
    if (path === "tickets/update") updates.push({ space, input });
    const current = { id: space, name: space };
    const replies: Record<string, unknown> = {
      "spaces/list": { current, spaces: [current] },
      "spaceTaskSettings/get": { triageEnabled: space === "a" && input?.spaceId === "a" },
      "inbox/stats": { unread: 0 },
      "bots/list": [{ id: "agent", name: "Reviewer" }],
      "groups/list": [],
      "tickets/list": {
        tickets: updates.length
          ? []
          : [
              {
                spaceId: space,
                id: "task",
                title: "Review",
                priority: "normal",
                ref: "T-1",
                triagePending: true,
              },
            ],
      },
      "tickets/update": { id: "task", triagePending: false },
    };
    return Response.json({ json: replies[path] });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createQueryRoot(
    host,
    new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  async function render(space: string) {
    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/app/board/triage"]}>
          <SpaceRpcProvider spaceId={space}>
            <Routes>
              <Route element={<WorkspaceShellLayout />}>
                <Route path="/app/board/triage" element={<TriagePage />} />
              </Route>
            </Routes>
          </SpaceRpcProvider>
        </MemoryRouter>,
      ),
    );
    await act(flush);
    await act(flush);
    await act(flush);
  }
  const nav = () => host.querySelector('a[href="/app/board/triage"]');
  const button = (text: string) =>
    [...host.querySelectorAll("button")].find((el) => el.textContent === text);
  try {
    await render("a");
    expect(nav()).toBeTruthy();
    expect(button("用 Agent 创建")).toBeTruthy();
    expect(button("明天再看")).toBeTruthy();
    await act(async () => button("用 Agent 创建")!.click());
    await render("b");
    expect(nav()).toBeNull();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(button("用 Agent 创建")).toBeUndefined();
    expect(button("新建任务")).toBeUndefined();
    expect(button("明天再看")).toBeUndefined();
    expect(button("拒绝")).toBeTruthy();
    await act(async () => button("接受")!.click());
    await act(flush);
    expect(updates).toEqual([{ space: "b", input: { id: "task", triage: "accept" } }]);
  } finally {
    act(() => root.unmount());
    root.queryClient.clear();
    host.remove();
    vi.unstubAllGlobals();
  }
});
