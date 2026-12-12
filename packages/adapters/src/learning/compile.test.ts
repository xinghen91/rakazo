import type { ApprovedMcpContract } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { IsolationError, runAsTenant } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { LearningCompilation } from "./compile.js";
import { compileAuthorizedLearning } from "./compile.js";
import { authorizeLearningEvents } from "./policy.js";
import type { AuthorizeLearning } from "./sources.js";
import { captureLearningSources } from "./sources.js";

const actor = { spaceId: "fixture-space", userId: "fixture-reader" };
const contract = {
  id: "available-stock",
  version: "v1",
  approved: true,
  tool: "inventory.lookup",
  inputs: ["物料编码"],
  outputs: ["可用数", "单位"],
  access: "read",
  permissions: ["inventory.read"],
  healthCheck: "校验返回单位",
  failures: ["无读取权限", "物料不存在"],
} as const satisfies ApprovedMcpContract;

function line(id: string, text: string) {
  return {
    id,
    threadId: `thread-${id}`,
    seq: 0,
    replyToMessageId: null,
    blocks: [{ kind: "text", text }],
  };
}

// The storage and model boundaries are synthetic. Capture, prompt and compiler run unchanged.
function fixture() {
  const rows = [
    line(
      "first",
      "只看产能不能承诺交期。450 个脚垫，每把用 4 个，最多配 112 把。计划员已查可用库存并交经理复核。",
    ),
    line(
      "second",
      "评审采用了计划员的齐套表，先查可用库存和单耗，再核有效产能，由经理批准。已扣冻结量时不能再扣。",
    ),
  ];
  const manual = {
    id: "handbook",
    libraryId: "materials",
    updatedAt: new Date("2026-12-01T00:00:00Z"),
    body: "本产品线齐套须同时满足物料和有效产能。物料上限为可用数除以单耗向下取整。交期须经理批准。",
  };
  const state = { rows, enabled: true, revision: "1", manual };
  const tx = {
    learningPolicy: {
      findUnique: async () => ({
        enabled: state.enabled,
        organizationId: "fixture-org",
        revision: Number(state.revision),
        connectionId: "fixture-connection",
        conversations: true,
        documents: true,
        memories: false,
        startsAt: new Date(0),
        retentionDays: 30,
      }),
    },
    $queryRaw: async () => [],
    organizationModelConnection: { findFirst: async () => ({ id: "fixture-connection" }) },
    spaceMember: { findFirst: async () => ({ id: "member", organizationId: "fixture-org" }) },
    message: { findMany: async () => state.rows },
    docItem: { findMany: async () => [state.manual] },
  };
  const prisma = {
    $transaction: (read: (client: typeof tx) => Promise<unknown>) => read(tx),
  } as unknown as PrismaClient;
  const authorize: AuthorizeLearning = async (principal, tx) => {
    const events = authorizeLearningEvents({ revision: 1, connectionId: "fixture-connection" }, [
      ...state.rows.map((row) => ({ kind: "conversation" as const, messageId: row.id })),
      { kind: "document", itemId: state.manual.id, updatedAt: state.manual.updatedAt },
    ]);
    const grant = await events(principal, tx);
    // The server has verified this edition of the manual as authoritative.
    if (grant?.documents?.[0]) grant.documents[0].authoritative = true;
    return grant;
  };
  const run = (options: Partial<LearningCompilation> = {}) =>
    runAsTenant(actor, () => compileAuthorizedLearning(prisma, { authorize, ...options }));
  const capture = () => runAsTenant(actor, () => captureLearningSources(prisma, authorize));
  return { state, run, capture };
}

function proposals(first: string, second: string, manual: string) {
  const base = {
    topicKey: "order.materials",
    scope: "本产品线排产",
    exclusions: ["不得自行承诺交期"],
    reason: "物料与有效产能均须核对",
    sourceIds: [first, second],
  };
  return [
    {
      ...base,
      kind: "skill",
      title: "核算齐套与缺口",
      counterexamples: [{ when: "可用数已扣除冻结量", expected: "不再扣减", sourceIds: [second] }],
      body: {
        inputs: ["订单量", "单耗", "可用库存", "有效产能", "单位"],
        steps: ["统一单位", "可用数除以单耗向下取整", "与有效产能取小值"],
        outputs: ["缺口", "排产草稿"],
        onMissing: "向计划员补问缺失字段",
        tests: ["450 个脚垫每把用 4 个，物料上限为 112 把"],
      },
    },
    {
      ...base,
      kind: "agent",
      title: "交付计划员",
      body: {
        role: "计划员",
        trigger: "订单评审",
        responsibilities: ["查询库存", "核对产能"],
        handoff: "交经理复核",
        deliverables: ["齐套表"],
      },
    },
    {
      ...base,
      kind: "mcp",
      title: "可用库存查询",
      body: { intent: "只读查询物料可用数和单位", contractId: contract.id },
    },
    {
      ...base,
      kind: "knowledge",
      title: "齐套口径与例外",
      sourceIds: [manual],
      body: { rule: "可用数除以单耗向下取整", exceptions: ["单耗缺失时停止计算"] },
    },
    {
      ...base,
      kind: "experience",
      title: "产能充足也会缺料",
      body: {
        situation: "产能充足",
        action: "复算物料上限",
        outcome: "发现缺料",
        lesson: "承诺交期前先核物料",
      },
    },
    {
      ...base,
      kind: "memory",
      title: "齐套约定",
      body: {
        agreement: "同时核对物料和产能",
        audience: "计划员",
        trigger: "询问齐套",
        invalidation: "产品线口径修订",
      },
    },
  ] as const;
}

async function projects(data = fixture()) {
  const batch = await data.capture();
  const [first, second, manual] = batch.input.sources.map((row) => row.id);
  const candidates = proposals(first!, second!, manual!);
  const context = {
    approvedContracts: [contract],
    outcomes: [
      { sourceId: first!, projectId: "project-alpha", signal: "accepted" as const },
      { sourceId: second!, projectId: "project-beta", signal: "adopted" as const },
    ],
  };
  const run = (execute: LearningCompilation["execute"] = async () => ({ candidates })) =>
    data.run({ loadContext: async () => context, execute });
  return { ...data, batch, context, candidates, run };
}

describe("authorized order planning compilation", () => {
  it("uses event authorization again on completion, including for an empty reply", async () => {
    const { state, run } = fixture();
    let calls = 0;
    await expect(
      run({
        execute: async () => {
          calls++;
          state.enabled = false;
          return { candidates: [] };
        },
      }),
    ).rejects.toThrow(IsolationError);
    expect(calls).toBe(1);
  });

  it("compiles six reviewable drafts from two independent projects and a registered tool", async () => {
    const { run, batch, candidates } = await projects();
    let prompt = "";
    const result = await run(async ({ user }) => {
      prompt = user;
      return JSON.stringify({ candidates });
    });
    const payload = JSON.parse(prompt);
    expect(
      payload.families
        .flat()
        .map((source: { signal: string }) => source.signal)
        .sort(),
    ).toEqual(["accepted", "adopted", "authoritative"]);
    expect(payload.approvedContracts).toEqual([contract]);
    expect(prompt).not.toMatch(
      /fixture-reader|fixture-space|fixture-org|thread-first|project-alpha|handbook/,
    );
    expect(result.status).toBe("compiled");
    expect(result.issues).toEqual([]);
    expect(result.candidates.map(({ kind }) => kind)).toEqual([
      "skill",
      "agent",
      "mcp",
      "knowledge",
      "experience",
      "memory",
    ]);
    expect(result.decisions.map(({ action }) => action)).toEqual(Array(6).fill("create"));
    for (const item of result.candidates) {
      expect(item).toMatchObject({
        status: "draft",
        requiresReview: true,
        independentCases: item.kind === "knowledge" ? 1 : 2,
      });
      for (const id of item.sourceIds) expect(batch.locations.has(id)).toBe(true);
    }
    expect(result.candidates[0]?.counterexamples).toEqual(candidates[0]?.counterexamples);
    expect(result.candidates[2]?.contract).toEqual(contract);
    expect(result.decisions[2]?.requiresReauthorization).toBe(true);
    expect(JSON.stringify(result)).not.toContain("thread-first");
  });

  it("keeps a correction and a manual revision useful without a ticket, project or tool", async () => {
    const { run, capture, state } = fixture();
    state.rows.pop();
    const [line, manual] = (await capture()).input.sources;
    const drafts = proposals(line!.id, line!.id, manual!.id);
    const result = await run({
      loadContext: async () => ({ outcomes: [{ sourceId: line!.id, signal: "correction" }] }),
      execute: async () => ({
        candidates: drafts.filter((draft) => draft.kind !== "mcp"),
      }),
    });
    expect(result.candidates.map(({ kind, status }) => [kind, status])).toEqual([
      ["knowledge", "draft"],
      ["experience", "needs_evidence"],
      ["memory", "needs_evidence"],
    ]);
    expect(result.issues.map(({ code }) => code)).toEqual([
      "insufficient_evidence",
      "insufficient_evidence",
    ]);
  });

  it("skips replay and revises the exact skill version corrected in another review", async () => {
    const { run, capture, state } = fixture();
    const [first, second, manual] = (await capture()).input.sources;
    const skill = proposals(first!.id, second!.id, manual!.id)[0];
    const outcomes = [
      { sourceId: first!.id, signal: "adopted" as const },
      { sourceId: second!.id, signal: "accepted" as const },
    ];
    const initial = await run({
      loadContext: async () => ({ outcomes }),
      execute: async () => ({ candidates: [skill] }),
    });
    const previous = [
      { revisionId: "v1", state: "published" as const, candidate: initial.candidates[0]! },
    ];
    const replay = { ...skill, baseRevisionId: "v1" };
    expect(
      await run({
        loadContext: async () => ({ previous, outcomes }),
        execute: async () => ({ candidates: [replay] }),
      }),
    ).toMatchObject({ status: "unchanged", candidates: [], decisions: [{ action: "skip" }] });

    state.rows.push(line("third", "在库量包含冻结数，只有在库量才需要扣除冻结数。"));
    const correction = (await capture()).input.sources[2]!;
    const sourceIds = [...replay.sourceIds, correction.id];
    expect(
      await run({
        loadContext: async () => ({ previous, outcomes }),
        execute: async () => ({ candidates: [{ ...replay, sourceIds }] }),
      }),
    ).toMatchObject({
      status: "evidence",
      candidates: [],
      decisions: [{ action: "evidence", addedSourceIds: [correction.id], changes: [] }],
    });
    const amended = {
      ...replay,
      sourceIds,
      body: { ...skill.body, steps: ["在库量先扣冻结数，可用量不重复扣减", ...skill.body.steps] },
    };
    const revise = (usedRevisionId: string) =>
      run({
        loadContext: async () => ({
          previous,
          outcomes: [{ sourceId: correction.id, signal: "correction", usedRevisionId }],
        }),
        execute: async () => ({ candidates: [amended] }),
      });
    expect(await revise("obsolete")).toMatchObject({
      candidates: [],
      issues: [{ code: "stale_revision" }],
    });
    expect(await revise("v1")).toMatchObject({
      status: "compiled",
      decisions: [
        {
          action: "revise",
          baseRevisionId: "v1",
          addedSourceIds: [correction.id],
          changes: [{ field: "body.steps" }],
        },
      ],
      candidates: [{ requiresReview: true }],
    });
  });

  it("checks the grant immediately before sending the prompt", async () => {
    const { run } = fixture();
    let reads = 0;
    let calls = 0;
    await expect(
      run({
        authorize: async (principal) =>
          ++reads === 1
            ? {
                ...principal,
                policyRevision: "1",
                purpose: "learning",
                conversations: [{ threadId: "thread-first", fromSeq: 0, throughSeq: 0 }],
              }
            : null,
        execute: async () => {
          calls++;
        },
      }),
    ).rejects.toThrow(IsolationError);
    expect(calls).toBe(0);
  });

  it("does not promote repeated work in one project or an unregistered contract", async () => {
    const { context, run } = await projects();
    context.outcomes[1]!.projectId = "project-alpha";
    context.approvedContracts.length = 0;
    const result = await run();
    expect(result.candidates.map(({ kind }) => kind)).toEqual([
      "mcp",
      "knowledge",
      "experience",
      "memory",
    ]);
    expect(result.candidates[0]).toMatchObject({
      status: "requirement",
      contract: null,
      body: { contractId: null },
    });
    expect(result.candidates[2]?.independentCases).toBe(1);
    expect(result.issues.map((issue) => issue.code)).toContain("unapproved_contract");
  });

  it("does not split one shared discussion into independent successes using project labels", async () => {
    const data = fixture();
    data.state.rows[1]!.threadId = data.state.rows[0]!.threadId;
    data.state.rows[1]!.seq = 1;
    const { run } = await projects(data);
    const result = await run();
    expect(result.candidates.map((item) => item.kind)).toEqual([
      "mcp",
      "knowledge",
      "experience",
      "memory",
    ]);
    expect(result.candidates.find((item) => item.kind === "experience")?.independentCases).toBe(1);
  });

  it("refuses unbound outcome references before invoking the model", async () => {
    const { run, context } = await projects();
    context.outcomes[0]!.sourceId = "outside";
    let calls = 0;
    await expect(
      run(async () => {
        calls++;
      }),
    ).rejects.toThrow(IsolationError);
    expect(calls).toBe(0);
  });

  it.each(["revoked", "edited", "deleted", "policy", "outcome", "contract"] as const)(
    "drops the entire reply after a change during extraction (%s)",
    async (change) => {
      const { run, state, context, candidates } = await projects();
      await expect(
        run(async () => {
          if (change === "revoked") state.enabled = false;
          if (change === "edited") state.rows[0]!.blocks[0]!.text = "物料口径变更";
          if (change === "deleted") state.rows.pop();
          if (change === "policy") state.revision = "2";
          if (change === "outcome") context.outcomes[0]!.projectId = "other";
          if (change === "contract") context.approvedContracts.pop();
          // Only the unchanged manual was cited. The other context still influenced the model.
          return { candidates: [candidates[3]] };
        }),
      ).rejects.toThrow(IsolationError);
    },
  );

  it("never calls the model with an empty or unauthorized batch", async () => {
    const { run, state } = fixture();
    state.rows = [];
    state.manual.body = " ";
    let calls = 0;
    const execute = async () => {
      calls++;
    };
    expect(await run({ execute })).toEqual({
      status: "no_sources",
      candidates: [],
      decisions: [],
      issues: [],
    });
    state.enabled = false;
    await expect(run({ execute })).rejects.toThrow(IsolationError);
    expect(calls).toBe(0);
  });

  it("distinguishes a valid empty answer, a malformed reply and unavailable extraction", async () => {
    const { run } = fixture();
    expect(await run({ execute: async () => ({ candidates: [] }) })).toEqual({
      status: "empty",
      issues: [],
      candidates: [],
      decisions: [],
    });
    expect(await run({ execute: async () => "not JSON" })).toMatchObject({
      status: "invalid",
      issues: [{ code: "invalid_response" }],
    });
    const pending = await run();
    expect(pending).toMatchObject({
      status: "pending_extraction",
      issues: [{ code: "pending_extraction" }],
    });
    expect(
      await run({
        execute: async ({ user }) => {
          throw new Error(user);
        },
      }),
    ).toEqual(pending);
  });

  it("keeps sensitive failures, unsafe fields and forged citations out of returned material", async () => {
    const { run, capture } = fixture();
    const marker = "Authorization: Bearer sample-only";
    const { input } = await capture();
    const drafts = proposals(input.sources[0]!.id, input.sources[1]!.id, input.sources[2]!.id);
    const result = await run({
      execute: async () => ({
        candidates: [
          { ...drafts[3], reason: marker },
          { ...drafts[4], conflictIds: ["outside"] },
          drafts[5],
        ],
      }),
    });
    expect(result.issues.map((issue) => issue.code)).toEqual([
      "invalid_candidate",
      "unknown_source",
    ]);
    expect(result.candidates.map((item) => item.kind)).toEqual(["memory"]);
    expect(JSON.stringify(result)).not.toContain(marker);
    const failed = run({
      authorize: async () => {
        throw new Error(marker);
      },
    });
    await expect(failed).rejects.toMatchObject({ code: "LEARNING_UNAVAILABLE" });
    await expect(failed).rejects.not.toThrow(marker);
  });
});
