import type { Actor, RpcInput } from "@rakazo/contracts";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { appHandler, handle } from "../router-test-support.js";

const actor: Actor = {
  userId: "member",
  spaceId: "space",
  email: "member@example.test",
  isDeploymentOwner: false,
};
const selection = {
  installId: "install",
  assignments: [{ botId: "reader", allowedTools: ["stock"] }],
} satisfies RpcInput<"capabilities/previewMcpRelink">;
const confirmation = {
  ...selection,
  confirmed: true,
  previewDigest: "a".repeat(64),
} satisfies RpcInput<"capabilities/confirmMcpRelink">;

function harness() {
  const transaction = vi.fn();
  const handler = appHandler({
    prisma: { $transaction: transaction },
    env: { webOrigin: "https://example.test", defaultModel: "fake", defaultProvider: "fake" },
    dataDir: "/tmp/mcp-relink-test",
  } as unknown as RouterDeps);
  const call = (
    path: "previewMcpRelink" | "confirmMcpRelink",
    json: unknown,
    who: Actor | null = actor,
    spacePaused = false,
  ) =>
    handle(
      handler,
      new Request(`https://example.test/rpc/capabilities/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ json }),
      }),
      { prefix: "/rpc", context: { actor: who, spacePaused } },
    );
  return { call, transaction };
}

describe("MCP relink oRPC boundary", () => {
  it("requires a signed-in actor in an active space before either operation", async () => {
    const { call, transaction } = harness();
    for (const [path, input] of [
      ["previewMcpRelink", selection],
      ["confirmMcpRelink", confirmation],
    ] as const) {
      expect((await call(path, input, null)).status).toBe(401);
      const paused = await call(path, input, actor, true);
      expect(paused.status).toBe(403);
      expect(await paused.json()).toMatchObject({ json: { code: "SPACE_PAUSED" } });
    }
    expect(transaction).not.toHaveBeenCalled();
  });

  it("rejects caller-supplied bindings and implicit grants before reaching the installation", async () => {
    const { call, transaction } = harness();
    for (const override of [
      { userId: "another" },
      { spaceId: "other" },
      { source: "https://other.example.test" },
      { secretId: "other" },
      { serverId: "existing" },
      { allBots: true },
      { assignments: [] },
      { assignments: [{ ...selection.assignments[0], allowAllTools: true }] },
      { assignments: [{ botId: "reader", allowedTools: ["*"] }] },
      { assignments: [...selection.assignments, ...selection.assignments] },
    ]) {
      expect((await call("previewMcpRelink", { ...selection, ...override })).status).toBe(400);
      expect((await call("confirmMcpRelink", { ...confirmation, ...override })).status).toBe(400);
    }
    for (const invalid of [
      selection,
      { ...selection, confirmed: true },
      { ...confirmation, confirmed: false },
    ])
      expect((await call("confirmMcpRelink", invalid)).status).toBe(400);
    expect(transaction).not.toHaveBeenCalled();
  });
});
