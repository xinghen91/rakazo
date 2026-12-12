import type { PluginPreview } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { MarketUpgrade } from "./market-upgrade.js";
import { captureMarketUpgrade, planMarketUpgrade } from "./market-upgrade.js";

const repo = "https://github.com/example/tools";
const source = `${repo}#plugins/notes`;
function preview(letter: string): PluginPreview {
  const resolvedSha = letter.repeat(40);
  return {
    format: "agent-plugins",
    name: "Notes",
    description: "Notes",
    author: null,
    homepage: null,
    repository: null,
    license: null,
    keywords: [],
    version: "1.0",
    resolvedSha,
    digest: `sha256:${letter.repeat(64)}`,
    installedSource: source,
    pinnedSource: `${repo}@${resolvedSha}#plugins/notes`,
    skills: [{ name: "notes", description: "Read", files: ["guide.md"] }],
    mcpServers: [
      {
        name: "notes",
        transport: "streamable_http",
        endpoint: "https://example.org/mcp",
        staticHeaderKeys: ["X-Workspace"],
      },
    ],
    skipped: [],
  };
}
function fixture(): MarketUpgrade {
  const { installedSource, pinnedSource, ...previous } = preview("a");
  return {
    action: "upgrade",
    install: {
      id: "install",
      kind: "plugin",
      name: "Notes",
      source,
      version: previous.resolvedSha,
      digest: previous.digest,
      createdAt: "",
      secretConfigured: false,
      config: { ...previous, parts: ["skills", "connector"] },
      availability: { allSpaces: false, spaceIds: ["alpha"] },
    },
    candidate: preview("b"),
    scope: { organization: false, availability: { allSpaces: false, spaceIds: ["alpha"] } },
    current: { grants: ["alpha/bot/notes/read"], dependencies: ["notes@1"] },
    proposed: { grants: ["alpha/bot/notes/read"], dependencies: ["notes@1"] },
    localChanges: [],
    references: ["shared-1", "shared-2"],
    activeRuns: ["run-1"],
    policyRevision: "r1",
    expansionPolicy: "require-consent",
  };
}
function approve(input: MarketUpgrade) {
  return {
    checked: captureMarketUpgrade(input),
    review: "approved",
    verification: "passed",
  } as const;
}
function rollback() {
  const input = fixture();
  input.action = "rollback";
  input.rollbackTarget = {
    installId: input.install.id,
    approved: true,
    resolvedSha: input.candidate.resolvedSha,
    digest: input.candidate.digest,
  };
  return input;
}

describe("market revision preflight", () => {
  it("compares the commit and digest even when the package label stays the same and pins only future runs", () => {
    const input = fixture();
    const original = structuredClone(input);
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-verification",
      diff: { permissionsChanged: false, from: { version: "1.0" }, to: { version: "1.0" } },
    });
    const evidence = approve(input);
    input.activeRuns = ["run-2", "run-1"];
    const result = planMarketUpgrade(input, evidence);
    expect(result).toMatchObject({
      status: "ready",
      futureRuns: { resolvedSha: input.candidate.resolvedSha, digest: input.candidate.digest },
      keep: {
        version: original.install.version,
        digest: original.install.digest,
        references: original.references,
        activeRuns: ["run-1", "run-2"],
        preserveLocalChanges: true,
      },
    });
    expect(input).toEqual({ ...original, activeRuns: ["run-2", "run-1"] });
  });
  it("does not reapply an identical revision for reordered sets or header casing", () => {
    const input = fixture();
    input.candidate = preview("a");
    input.parts = ["connector", "skills"];
    input.candidate.mcpServers[0]!.staticHeaderKeys = ["x-workspace"];
    input.proposed.grants = [...input.current.grants, ...input.current.grants];
    expect(planMarketUpgrade(input).status).toBe("unchanged");
  });
  it("keeps the active revision on failed verification or explicit refusal", () => {
    const input = fixture();
    input.proposed.grants = ["alpha/bot/notes/write"];
    const evidence = approve(input);
    for (const [review, verification, reason] of [
      ["denied", "passed", "review-denied"],
      ["approved", "failed", "verification-failed"],
    ] as const) {
      const result = planMarketUpgrade(input, { ...evidence, review, verification });
      expect(result).toMatchObject({
        status: "blocked",
        reason,
        keep: {
          version: input.install.version,
          activeRuns: input.activeRuns,
          references: input.references,
        },
      });
      expect(result).not.toHaveProperty("futureRuns");
    }
  });
  it("separates policy denial from explicit consent and requires verification after review", () => {
    const input = fixture();
    input.proposed.grants = [...input.current.grants, "alpha/bot/notes/write"];
    expect(
      planMarketUpgrade(input, { checked: captureMarketUpgrade(input), verification: "passed" }),
    ).toMatchObject({
      status: "needs-review",
      diff: { expanded: true, grants: { added: ["alpha/bot/notes/write"] } },
    });
    expect(
      planMarketUpgrade(input, { checked: captureMarketUpgrade(input), review: "approved" }).status,
    ).toBe("needs-verification");
    expect(planMarketUpgrade(input, approve(input)).status).toBe("ready");
    input.expansionPolicy = "deny";
    expect(planMarketUpgrade(input, approve(input))).toMatchObject({
      status: "blocked",
      reason: "expansion-denied",
    });
  });
  it("flags space expansion independently of grants and reviews narrowing as well", () => {
    const input = fixture();
    input.scope = {
      organization: false,
      availability: { spaceIds: ["alpha", "beta"], allSpaces: false },
    };
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: { expanded: true, scope: { added: ["beta"] } },
    });
    input.scope.availability = { allSpaces: true, spaceIds: ["alpha"] };
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: { expanded: true },
    });
    input.install.availability = { allSpaces: true, spaceIds: ["alpha"] };
    input.scope.availability.allSpaces = false;
    input.retainedReferences = input.references;
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: { expanded: false, permissionsChanged: true },
    });
  });
  it("compares only selected parts and never silently activates a previously absent connector", () => {
    const input = fixture();
    input.install.config.parts = ["skills"];
    input.candidate.mcpServers[0]!.endpoint = "https://other.example.org/mcp";
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-verification",
      diff: { connections: [], expanded: false },
    });
    input.parts = ["skills", "connector"];
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: { parts: { added: ["connector"] }, servers: { added: ["notes"] }, expanded: true },
    });
    delete input.install.config.parts;
    input.install.config.mcpServers = [];
    delete input.parts;
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-verification",
      diff: { servers: { added: [] } },
    });
  });
  it("identifies changed trust boundaries without disclosing endpoints or OAuth URLs", () => {
    const input = fixture();
    Object.assign(input.candidate.mcpServers[0]!, {
      endpoint: "https://other.example.org/mcp?tenant=demo",
      transport: "sse",
      staticHeaderKeys: ["X-New"],
      oauthAuthorizationServer: "https://issuer.example.org",
      oauthClientRequired: true,
    });
    const result = planMarketUpgrade(input);
    expect(result).toMatchObject({
      status: "needs-review",
      diff: {
        expanded: true,
        connections: [
          {
            server: "notes",
            issuer: true,
            endpoint: true,
            client: true,
            transport: true,
            headers: { added: ["x-new"], removed: ["x-workspace"] },
          },
        ],
      },
    });
    expect(JSON.stringify(result)).not.toContain("example.org");
  });
  it("records removed files, dependencies and local edits without producing an overwrite", () => {
    const input = fixture();
    input.candidate.skills[0]!.files = ["readme.md"];
    input.retainedReferences = input.references;
    input.proposed.dependencies = ["notes@2"];
    input.localChanges = ["instructions@3"];
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: {
        files: [{ skill: "notes", added: ["readme.md"], removed: ["guide.md"] }],
        dependencies: { added: ["notes@2"], removed: ["notes@1"] },
        localChanges: input.localChanges,
      },
    });
    expect(planMarketUpgrade(input, approve(input))).toMatchObject({
      status: "ready",
      keep: { preserveLocalChanges: true },
    });
  });
  it("reviews revocation without treating it as expansion", () => {
    const input = fixture();
    input.proposed.grants = [];
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "needs-review",
      diff: { expanded: false, grants: { removed: input.current.grants } },
    });
  });
  it("does not reuse evidence after an in-place change to the reviewed scope, policy or revision", () => {
    const edits: ((input: MarketUpgrade) => void)[] = [
      (input) => {
        input.policyRevision = "r2";
      },
      (input) => {
        input.candidate = preview("c");
      },
      (input) => {
        input.references = ["shared-2"];
      },
      (input) => {
        input.current.grants = [];
      },
      (input) => {
        input.proposed.dependencies = ["other"];
      },
      (input) => {
        input.localChanges = ["instructions@4"];
      },
      (input) => {
        input.candidate.mcpServers[0]!.oauthAuthorizationServer = "https://issuer.example.org";
      },
      (input) => {
        input.install.availability!.spaceIds.push("beta");
      },
    ];
    for (const edit of edits) {
      const input = fixture();
      input.retainedReferences = input.references;
      const evidence = approve(input);
      edit(input);
      expect(planMarketUpgrade(input, evidence)).toMatchObject({
        status: "blocked",
        reason: "stale-evidence",
      });
    }
  });
  it("requires a still-approved rollback target belonging to the same install", () => {
    const input = rollback();
    expect(planMarketUpgrade(input).status).toBe("needs-review");
    expect(planMarketUpgrade(input, approve(input)).status).toBe("ready");
    for (const change of [
      { approved: false },
      { installId: "another" },
      { digest: input.install.digest! },
      { resolvedSha: input.install.version! },
    ]) {
      const invalid = { ...input, rollbackTarget: { ...input.rollbackTarget!, ...change } };
      expect(planMarketUpgrade(invalid, approve(invalid))).toMatchObject({
        status: "blocked",
        reason: "unapproved-rollback",
      });
    }
  });
  it("never restores revoked access on rollback even with a positive historical review", () => {
    const input = rollback();
    input.current.grants = [];
    expect(planMarketUpgrade(input, approve(input))).toMatchObject({
      status: "blocked",
      reason: "rollback-expands-access",
    });
    input.proposed.grants = [];
    input.candidate.mcpServers[0]!.staticHeaderKeys.push("X-Additional");
    expect(planMarketUpgrade(input, approve(input))).toMatchObject({
      status: "blocked",
      reason: "rollback-expands-access",
    });
  });
  it("blocks removal of a referenced part until all links are accounted for", () => {
    const input = fixture();
    input.parts = ["skills"];
    for (const retained of [undefined, ["shared-1"]]) {
      input.retainedReferences = retained;
      const result = planMarketUpgrade(input, approve(input));
      expect(result).toMatchObject({
        status: "blocked",
        reason: "references-at-risk",
        keep: { references: input.references },
      });
      expect(result).not.toHaveProperty("futureRuns");
    }
    input.retainedReferences = input.references;
    expect(planMarketUpgrade(input).status).toBe("needs-review");
    expect(planMarketUpgrade(input, approve(input)).status).toBe("ready");
  });
  it("protects references when rolling back to a package with fewer files", () => {
    const input = rollback();
    input.candidate.skills[0]!.files = [];
    expect(planMarketUpgrade(input, approve(input))).toMatchObject({
      status: "blocked",
      reason: "references-at-risk",
      diff: { unresolvedReferences: input.references },
    });
  });
  it("does not treat organization-wide visibility as personal all-spaces access", () => {
    const input = fixture();
    delete input.install.availability;
    input.install.organization = true;
    input.install.manageable = true;
    input.scope = { organization: true };
    expect(planMarketUpgrade(input, approve(input)).status).toBe("ready");
    input.scope = { organization: false, availability: { allSpaces: true, spaceIds: ["alpha"] } };
    expect(planMarketUpgrade(input)).toMatchObject({
      status: "blocked",
      reason: "ownership-change",
    });
  });
  it("allows an approved rollback with narrower grants and keeps local instructions and references", () => {
    const input = rollback();
    input.proposed.grants = [];
    input.localChanges = ["instructions@5"];
    const evidence = approve(input);
    expect(planMarketUpgrade(input, evidence)).toMatchObject({
      status: "ready",
      diff: { expanded: false, grants: { removed: input.current.grants } },
      keep: {
        preserveLocalChanges: true,
        references: input.references,
        activeRuns: input.activeRuns,
      },
    });
    input.rollbackTarget!.approved = false;
    expect(planMarketUpgrade(input, evidence)).toMatchObject({
      status: "blocked",
      reason: "unapproved-rollback",
    });
  });
  it("does not reuse a legacy skills-only review to activate a new connector", () => {
    const input = fixture();
    delete input.install.config.parts;
    input.install.config.mcpServers = [];
    const evidence = approve(input);
    input.parts = ["skills", "connector"];
    expect(planMarketUpgrade(input, evidence)).toMatchObject({
      status: "blocked",
      reason: "stale-evidence",
    });
  });
  it("fails closed for incomplete or mismatched saved and preview data", () => {
    const invalid: [string, (input: MarketUpgrade) => void][] = [
      [
        "unsupported-install",
        (input) => {
          input.install.kind = "mcp";
        },
      ],
      [
        "invalid-revision",
        (input) => {
          input.install.digest = null;
        },
      ],
      [
        "invalid-revision",
        (input) => {
          input.install.config = {};
        },
      ],
      [
        "source-mismatch",
        (input) => {
          delete input.candidate.pinnedSource;
        },
      ],
      [
        "source-mismatch",
        (input) => {
          input.candidate.installedSource = repo;
        },
      ],
      [
        "digest-mismatch",
        (input) => {
          input.candidate = preview("a");
          input.candidate.digest = preview("b").digest;
        },
      ],
      [
        "invalid-parts",
        (input) => {
          input.install.config.parts = ["unknown"];
        },
      ],
      [
        "missing-part",
        (input) => {
          input.candidate.skills = [];
        },
      ],
      [
        "invalid-manifest",
        (input) => {
          input.candidate.skills.push(input.candidate.skills[0]!);
        },
      ],
      [
        "incomplete-preview",
        (input) => {
          input.candidate.skipped = [{ kind: "mcp_invalid", name: "notes", reason: "invalid" }];
        },
      ],
      [
        "unknown-scope",
        (input) => {
          delete input.install.availability;
        },
      ],
      [
        "not-manageable",
        (input) => {
          input.install.organization = true;
        },
      ],
      [
        "ownership-change",
        (input) => {
          input.scope = { organization: true };
        },
      ],
      [
        "missing-context",
        (input) => {
          input.policyRevision = "";
        },
      ],
    ];
    for (const [reason, edit] of invalid) {
      const input = fixture();
      edit(input);
      expect(planMarketUpgrade(input), reason).toMatchObject({
        status: "blocked",
        reason,
        keep: { installId: "install", references: input.references },
      });
    }
  });
});
