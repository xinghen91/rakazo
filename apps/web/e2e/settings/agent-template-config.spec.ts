import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { RpcOutput } from "@rakazo/contracts";
import { clickAndWaitForRpc, completeOnboarding, rpc, signup } from "../helpers/helpers";

test("creates an agent from a template in settings, verifies effective model and instruction source, archives and restores without duplicate tickets", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signup(page, `agent-template-${randomUUID()}@rakazo.test`, randomUUID(), "Agent Owner");
  await completeOnboarding(page);
  const me = await rpc<RpcOutput<"me">>(page, "me", {});
  if (!me.labs.includes("board")) {
    await rpc(page, "preferences/update", { labToggle: { feature: "board", enabled: true } });
  }
  const { current } = await rpc<RpcOutput<"spaces/list">>(page, "spaces/list", {});

  const templateCreates: string[] = [];
  const restoreTickets: string[] = [];
  let trackRestoreTickets = false;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path === "/rpc/bots/createFromTemplate") templateCreates.push(path);
    if (trackRestoreTickets && path === "/rpc/tickets/create") restoreTickets.push(path);
  });

  const agentName = "Ops Briefing";
  await page.goto(`/app/board/settings/agents?spaceId=${encodeURIComponent(current.id)}`);
  const section = page.getByTestId("agent-management");
  await expect(section).toBeVisible();
  const table = section.getByRole("table", { name: `Agents in ${current.name}` });
  await expect(table).toBeVisible();

  await section.getByRole("button", { name: "Use template", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("searchbox", { name: "Search templates" }).fill("Morning briefing");
  await dialog.getByRole("button", { name: /Morning briefing/ }).click();
  await expect(dialog).toContainText("Version 1");
  await expect(dialog).toContainText("Effective model");
  await dialog.getByLabel("Agent name", { exact: true }).fill(agentName);

  const [createdResponse] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/rpc/bots/createFromTemplate" &&
        response.request().method() === "POST",
    ),
    dialog.getByRole("button", { name: "Create agent from template", exact: true }).click(),
  ]);
  expect(createdResponse.ok()).toBe(true);
  expect(createdResponse.request().headers()["x-rakazo-space-id"]).toBe(current.id);
  expect(createdResponse.request().postDataJSON().json).toEqual({
    templateId: "morning-briefing",
    version: 1,
    name: agentName,
  });
  const createdPayload: { json: RpcOutput<"bots/createFromTemplate"> } =
    await createdResponse.json();
  expect(createdPayload.json.created).toBe(true);
  expect(createdPayload.json.bot.name).toBe(agentName);
  expect(templateCreates).toHaveLength(1);

  // Creating from a template opens the settings drawer for the new agent.
  await expect(dialog).toContainText(agentName);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const agentRow = table.getByRole("row").filter({
    has: page.getByRole("button", { name: `Profile of ${agentName}`, exact: true }),
  });
  await expect(agentRow).toBeVisible();
  await expect(agentRow).toContainText("Space default");

  await agentRow.getByRole("button", { name: `Profile of ${agentName}`, exact: true }).click();
  await expect(dialog).toContainText("Template · Morning briefing (v1)");
  await expect(dialog).toContainText("Space default");
  await expect(dialog).toContainText("Accepting tasks");
  await dialog.getByRole("tab", { name: "Run history", exact: true }).click();
  await expect(dialog).toContainText("Effective model");
  await expect(dialog).toContainText("Template · Morning briefing (v1)");
  await expect(dialog).toContainText("Active and latest direct runs");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog).toHaveCount(0);

  // Archive the agent and verify it leaves the active table and rejects task assignment.
  await agentRow
    .getByRole("button", { name: `More actions for ${agentName}`, exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("no longer be assigned tasks");
  await clickAndWaitForRpc(
    page,
    confirm.getByRole("button", { name: "Archive", exact: true }),
    "bots/archive",
  );
  await expect(confirm).toHaveCount(0);

  await expect(agentRow).toBeVisible();
  await expect(agentRow.getByRole("button", { name: "Restore", exact: true })).toBeVisible();
  await expect(
    agentRow.getByRole("button", { name: `Assign to ${agentName}`, exact: true }),
  ).toHaveCount(0);

  const assignArchived = await page.request.post("/rpc/tickets/create", {
    headers: { "x-rakazo-space-id": current.id },
    data: {
      json: {
        title: "Blocked assignment for archived agent",
        priority: "normal",
        assigneeBotId: createdPayload.json.bot.id,
      },
    },
  });
  expect(assignArchived.ok()).toBe(false);

  await page.reload();
  await expect(
    section.getByRole("button", { name: `Profile of ${agentName}`, exact: true }),
  ).toHaveCount(0);
  await section.getByRole("tab", { name: "Archived", exact: true }).click();
  await expect(agentRow).toBeVisible();

  // Restore after confirmation and verify no duplicate task creation occurs.
  trackRestoreTickets = true;
  await agentRow.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(confirm).toContainText("without creating duplicate tasks");
  await clickAndWaitForRpc(
    page,
    confirm.getByRole("button", { name: "Restore", exact: true }),
    "bots/restore",
  );
  await expect(confirm).toHaveCount(0);
  expect(restoreTickets).toEqual([]);

  await expect(agentRow).toBeVisible();
  await expect(
    agentRow.getByRole("button", { name: `Assign to ${agentName}`, exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(agentRow).toBeVisible();
  const restored = await rpc<RpcOutput<"bots/get">>(page, "bots/get", {
    botId: createdPayload.json.bot.id,
  });
  expect(restored).toMatchObject({
    id: createdPayload.json.bot.id,
    name: agentName,
    archivedAt: null,
  });
});
