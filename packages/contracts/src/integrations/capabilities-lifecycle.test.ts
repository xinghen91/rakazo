import { describe, expect, it } from "vitest";
import { integrationsRpc } from "./integrations-rpc.js";

const digestA = `sha256:${"a".repeat(64)}`;
const digestB = `sha256:${"b".repeat(64)}`;
const shaA = "a".repeat(40);

describe("capabilities upgrade & rollback contract schemas", () => {
  const upgradeInput = integrationsRpc.capabilities.upgrade["~orpc"].inputSchema!;
  const upgradeOutput = integrationsRpc.capabilities.upgrade["~orpc"].outputSchema!;
  const rollbackInput = integrationsRpc.capabilities.rollback["~orpc"].inputSchema!;
  const rollbackOutput = integrationsRpc.capabilities.rollback["~orpc"].outputSchema!;

  it("accepts valid upgrade input and rejects invalid digests, duplicate parts, or extra keys", () => {
    const valid = {
      installId: "install-1",
      expectedDigest: digestA,
      expectedVersion: shaA,
      targetSource: `https://github.com/example/plugin@${"b".repeat(40)}`,
      targetDigest: digestB,
      approvedPermissionChanges: false,
      parts: ["skills", "connector"] as const,
      requestId: "req-upgrade-1",
    };
    expect(upgradeInput.safeParse(valid).success).toBe(true);
    expect(
      upgradeInput.safeParse({
        installId: valid.installId,
        expectedDigest: valid.expectedDigest,
        expectedVersion: valid.expectedVersion,
        targetSource: valid.targetSource,
        targetDigest: valid.targetDigest,
        approvedPermissionChanges: true,
      }).success,
    ).toBe(true);

    for (const bad of [
      { ...valid, expectedDigest: "not-a-digest" },
      { ...valid, targetDigest: "sha256:1234" },
      { ...valid, parts: [] },
      { ...valid, parts: ["skills", "skills"] },
      { ...valid, targetSource: "https://github.com/example/plugin\0bad" },
      { ...valid, requestId: " req-with-space " },
      { ...valid, userId: "spoofed" },
      { ...valid, organizationId: "spoofed" },
    ]) {
      expect(upgradeInput.safeParse(bad).success).toBe(false);
    }

    expect(
      upgradeOutput.safeParse({
        install: {
          id: "install-1",
          kind: "plugin",
          name: "Example",
          source: "https://github.com/example/plugin",
          version: "b".repeat(40),
          digest: digestB,
          secretConfigured: false,
          config: {},
          createdAt: new Date(0).toISOString(),
        },
        previousRevisionId: "rev_1234567890abcdef",
        upgraded: true,
      }).success,
    ).toBe(true);
  });

  it("accepts valid rollback input and rejects extra keys or malformed digests", () => {
    const valid = {
      installId: "install-1",
      targetRevisionId: "rev_1234567890abcdef",
      expectedDigest: digestB,
      requestId: "req-rollback-1",
    };
    expect(rollbackInput.safeParse(valid).success).toBe(true);
    expect(
      rollbackInput.safeParse({
        installId: valid.installId,
        targetRevisionId: valid.targetRevisionId,
        expectedDigest: valid.expectedDigest,
      }).success,
    ).toBe(true);

    for (const bad of [
      { ...valid, expectedDigest: "sha256:xyz" },
      { ...valid, targetRevisionId: "" },
      { ...valid, allBots: true },
      { ...valid, restorePermissions: true },
    ]) {
      expect(rollbackInput.safeParse(bad).success).toBe(false);
    }

    expect(
      rollbackOutput.safeParse({
        install: {
          id: "install-1",
          kind: "plugin",
          name: "Example",
          source: "https://github.com/example/plugin",
          version: shaA,
          digest: digestA,
          secretConfigured: false,
          config: {},
          createdAt: new Date(0).toISOString(),
        },
        rolledBackFromDigest: digestB,
      }).success,
    ).toBe(true);
  });
});
