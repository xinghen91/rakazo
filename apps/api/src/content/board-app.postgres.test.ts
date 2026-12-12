import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SPACE_TASK_SETTINGS } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { sessionCookieHeader } from "../../../../packages/testkit/src/index.js";
import { createApp } from "../app.js";

const describePostgres =
  process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL ? describe : describe.skip;

describePostgres("ticket board app wiring", () => {
  it("serves the board over HTTP once the account turns it on in Labs", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "rakazo-board-test-"));
    const handles = await createApp({
      databaseUrl: process.env.DATABASE_URL!,
      dataDir,
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      signupsEnabled: "true",
      webOrigin: "http://127.0.0.1:5173",
      authUrl: "http://127.0.0.1:5173",
    });
    try {
      const signup = await handles.app.request("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://127.0.0.1:5173" },
        body: JSON.stringify({
          email: `board-${Date.now()}@rakazo.test`,
          password: "test-password-123",
          name: "Board tester",
        }),
      });
      expect(signup.status).toBeLessThan(400);
      const cookie = sessionCookieHeader(signup);
      const call = (procedure: string, json: unknown = {}, spaceId?: string) =>
        handles.app.request(`/rpc/${procedure}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie,
            origin: "http://127.0.0.1:5173",
            ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
          },
          body: JSON.stringify({ json }),
        });
      for (const enabled of [false, true]) {
        if (enabled) {
          const saved = await call("preferences/update", {
            labToggle: { feature: "board", enabled: true },
          });
          expect(saved.status).toBe(200);
        }
        const me = await call("me");
        expect(me.status).toBe(200);
        expect(await me.json()).toMatchObject({
          json: { labs: enabled ? ["board"] : [], ticketBoardEnabled: enabled },
        });
        const bootstrap = await call("bootstrap");
        expect(bootstrap.status).toBe(200);
        expect(await bootstrap.json()).toMatchObject({
          json: { me: { ticketBoardEnabled: enabled } },
        });
        const boards = await call("boards/list");
        expect(boards.status).toBe(enabled ? 200 : 404);
        if (enabled) expect(await boards.json()).toMatchObject({ json: expect.any(Array) });
        else expect(await boards.json()).toMatchObject({ json: { code: "NOT_FOUND" } });
      }

      const bundle = {
        version: 2,
        plans: [
          {
            sourceKey: "demo:project",
            kind: "project",
            name: "Launch",
            description: null,
            startsOn: "2026-12-09",
            endsOn: "2026-12-15",
            state: "active",
          },
        ],
        tickets: [
          {
            sourceKey: "demo:ticket",
            sourceRef: "DEMO-42",
            title: "Book a meeting room",
            status: "done",
            priority: "normal",
            projectKey: "demo:project",
            attachments: [
              {
                sourceKey: "demo:attachment",
                name: "room.txt",
                mimeType: "text/plain",
                contentBase64: "cm9vbQ==",
              },
            ],
          },
        ],
      };
      const imported = await call("tickets/import", bundle);
      expect(imported.status).toBe(200);
      expect(await imported.json()).toMatchObject({
        json: { created: 1, skipped: 0, plansCreated: 1, attachmentsCreated: 1 },
      });
      const repeated = await call("tickets/import", bundle);
      expect(await repeated.json()).toMatchObject({
        json: { created: 0, skipped: 1, plansCreated: 0 },
      });
      const plans = await call("boards/plans");
      const {
        json: [project],
      } = await plans.json();
      expect(project).toMatchObject({ name: "Launch", tickets: 1, completed: 1 });
      const tickets = await call("tickets/list", {
        q: "DEMO-42",
        projectId: project.id,
        assigneeBotId: null,
      });
      const {
        json: {
          tickets: [ticket],
        },
      } = await tickets.json();
      expect(ticket).toMatchObject({
        title: "Book a meeting room",
        projectId: project.id,
        assigneeBotId: null,
      });
      const files = await call("tickets/attachments", { ticketId: ticket.id });
      const {
        json: [file],
      } = await files.json();
      expect(file).toMatchObject({ name: "room.txt", size: 4 });
      const download = await call("tickets/attachment", {
        ticketId: ticket.id,
        attachmentId: file.id,
      });
      expect(await download.json()).toMatchObject({ json: { contentBase64: "cm9vbQ==" } });
      const unassigned = await call("boards/assignPlan", {
        id: ticket.id,
        kind: "project",
        planId: null,
      });
      expect(unassigned.status).toBe(200);
      const after = await call("boards/plans");
      expect(await after.json()).toMatchObject({
        json: [expect.objectContaining({ tickets: 0, completed: 0 })],
      });

      const account = await call("me");
      const { json: me } = await account.json();
      const assigned = await call("tickets/update", { id: ticket.id, assigneeUserId: me.userId });
      expect(assigned.status).toBe(200);
      expect(await assigned.json()).toMatchObject({
        json: { assigneeUserId: me.userId, assigneeBotId: null },
      });
      const mine = await call("tickets/list", { assignee: "me" });
      expect(await mine.json()).toMatchObject({
        json: { tickets: [expect.objectContaining({ id: ticket.id })] },
      });
      const alternate = await call("spaces/create", { name: "Board test project" });
      expect(alternate.status).toBe(200);
      const { json: space } = await alternate.json();
      const otherSpaceTicket = await call(
        "tickets/create",
        { title: "Fix the projector", assigneeUserId: me.userId },
        space.id,
      );
      expect(otherSpaceTicket.status).toBe(200);
      const orgTickets = await call("tickets/mine", {});
      expect(await orgTickets.json()).toMatchObject({
        json: {
          tickets: expect.arrayContaining([
            expect.objectContaining({ ticket: expect.objectContaining({ id: ticket.id }) }),
            expect.objectContaining({
              spaceName: "Board test project",
              ticket: expect.objectContaining({ title: "Fix the projector" }),
            }),
          ]),
          nextCursor: null,
        },
      });
      const openTickets = await call("tickets/mine", { scope: "open", q: "Fix" });
      expect(await openTickets.json()).toMatchObject({
        json: { tickets: [{ ticket: { title: "Fix the projector" } }] },
      });
      const nobody = await call("tickets/list", { assignee: "unassigned" });
      expect(await nobody.json()).toMatchObject({ json: { tickets: [] } });
      const outsider = await call("tickets/update", {
        id: ticket.id,
        assigneeUserId: "missing-member",
      });
      expect(outsider.status).toBe(400);

      const childResponse = await call("tickets/create", { title: "Confirm the booking" });
      expect(childResponse.status).toBe(200);
      const { json: child } = await childResponse.json();
      const link = await call("tickets/changeLink", {
        ticketId: child.id,
        targetId: ticket.id,
        direction: "parent",
      });
      expect(await link.json()).toMatchObject({ json: { changed: true } });
      const links = await call("tickets/links", { ticketId: ticket.id });
      expect(await links.json()).toMatchObject({
        json: [{ direction: "child", target: { id: child.id } }],
      });

      const view = await call("boards/saveView", {
        name: "My work",
        filters: { layout: "table", assignee: "me", q: "meeting" },
      });
      expect(view.status).toBe(200);
      expect(await (await call("boards/views")).json()).toMatchObject({
        json: [{ name: "My work", filters: { layout: "table", assignee: "me", q: "meeting" } }],
      });
      const setTriage = async (triageEnabled: boolean) => {
        const result = await call("spaceTaskSettings/save", {
          ...DEFAULT_SPACE_TASK_SETTINGS,
          triageEnabled,
        });
        expect(result.status).toBe(200);
        expect(await (await call("spaceTaskSettings/get")).json()).toMatchObject({
          json: { triageEnabled },
        });
      };
      // Before the first settings save, the API must match the displayed default.
      const send = () => call("tickets/update", { id: child.id, triage: "send" });
      expect((await send()).status).toBe(400);
      await setTriage(true);
      expect((await call("tickets/update", { id: child.id, triage: "send" })).status).toBe(200);
      const ready = await (await call("tickets/list", { triage: "ready" })).json();
      expect(ready).toMatchObject({ json: { tickets: [{ id: child.id }] } });
      const snoozed = await call("tickets/update", { id: child.id, triage: "tomorrow" });
      expect(await snoozed.json()).toMatchObject({
        json: { triagePending: true, triageSnoozedUntil: expect.any(String) },
      });
      expect(await (await call("tickets/list", { triage: "snoozed" })).json()).toMatchObject({
        json: { tickets: [{ id: child.id }] },
      });
      await setTriage(false);
      expect(
        (await call("tickets/create", { title: "Cannot enter triage", triagePending: true }))
          .status,
      ).toBe(400);
      expect((await call("tickets/update", { id: child.id, triage: "tomorrow" })).status).toBe(400);
      const accepted = await call("tickets/update", { id: child.id, triage: "accept" });
      expect(await accepted.json()).toMatchObject({
        json: { triagePending: false, triageSnoozedUntil: null },
      });
      await verifySprints(call, child.id, project.id, space.id);
    } finally {
      await handles.stop();
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

async function verifySprints(
  call: (procedure: string, json?: unknown, spaceId?: string) => Promise<Response> | Response,
  ticketId: string,
  projectId: string,
  otherSpace: string,
) {
  const sprint = {
    kind: "sprint",
    name: "Launch iteration",
    description: null,
    state: "active",
    startsOn: "2026-12-12",
    endsOn: "2026-12-19",
  };
  const setEnabled = async (sprintEnabled: boolean, spaceId?: string) => {
    expect(
      (
        await call(
          "spaceTaskSettings/save",
          {
            ...DEFAULT_SPACE_TASK_SETTINGS,
            sprintEnabled,
          },
          spaceId,
        )
      ).status,
    ).toBe(200);
  };
  const bundle = {
    version: 2,
    tickets: [],
    plans: [{ ...sprint, sourceKey: "demo:iteration" }],
  };
  // The second space has no saved settings. The first has an explicit off switch.
  expect((await call("boards/savePlan", sprint, otherSpace)).status).toBe(400);
  expect((await call("boards/savePlan", sprint)).status).toBe(400);
  expect((await call("tickets/import", bundle)).status).toBe(400);
  await setEnabled(true);
  const saved = await call("boards/savePlan", sprint);
  expect(saved.status).toBe(200);
  const {
    json: { id },
  } = await saved.json();
  const assign = (planId: string | null) =>
    call("boards/assignPlan", { id: ticketId, kind: "sprint", planId });
  const create = (sprintId: string, spaceId?: string) =>
    call("tickets/create", { title: "Iteration work", sprintId }, spaceId);
  expect((await create(projectId)).status).toBe(400);
  expect((await create(id)).status).toBe(200);
  expect((await assign(id)).status).toBe(200);
  await setEnabled(true, otherSpace);
  expect((await create(id, otherSpace)).status).toBe(400);
  await setEnabled(false);
  expect((await call("boards/savePlan", { ...sprint, id, archived: true })).status).toBe(400);
  expect((await create(id)).status).toBe(400);
  expect((await assign(id)).status).toBe(400);
  expect(await (await call("tickets/list", { sprintId: id })).json()).toMatchObject({
    json: {
      tickets: [
        expect.objectContaining({ sprintId: id }),
        expect.objectContaining({ sprintId: id }),
      ],
    },
  });
  expect((await assign(null)).status).toBe(200);
  expect((await call("boards/savePlan", { ...sprint, kind: "project" })).status).toBe(200);
  await setEnabled(true);
  expect(await (await call("tickets/import", bundle)).json()).toMatchObject({
    json: { plansCreated: 1 },
  });
  expect((await call("boards/savePlan", { ...sprint, id, archived: true })).status).toBe(200);
  expect((await create(id)).status).toBe(400);
}
