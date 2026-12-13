import { expect, it } from "vitest";
import { appContract } from "../index.js";

const create = appContract.artifacts.create["~orpc"].inputSchema!;
const upload = (name: string) => ({
  botId: "bot-1",
  name,
  mimeType: "text/plain",
  contentBase64: "aGk=",
});

it("refuses an artifact name that is only whitespace", () => {
  expect(create["~standard"].validate(upload("   "))).toMatchObject({ issues: expect.any(Array) });
});

it("preserves a nonblank artifact name exactly for its version history", () => {
  expect(create["~standard"].validate(upload("  Report  "))).toMatchObject({
    value: expect.objectContaining({ name: "  Report  " }),
  });
});

it("accepts optional timezone input for board sprint reconciliation", () => {
  const reconcile = appContract.boards.sprints.reconcile["~orpc"].inputSchema!;
  expect(reconcile["~standard"].validate(undefined)).toMatchObject({ value: undefined });
  expect(reconcile["~standard"].validate({ timeZone: "Asia/Shanghai" })).toMatchObject({
    value: { timeZone: "Asia/Shanghai" },
  });
  expect(reconcile["~standard"].validate({ timeZone: "   " })).toMatchObject({
    issues: expect.any(Array),
  });
});
