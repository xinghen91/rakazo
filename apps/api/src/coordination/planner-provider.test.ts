import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRouterClient } from "@orpc/server";
import { createRunExecutor, EncryptedSecretStore, PiAgentRuntime } from "@rakazo/adapters";
import type { Actor } from "@rakazo/contracts";
import type { CoordinationPlan } from "@rakazo/core";
import {
  buildCoordinationPrompt,
  evaluateCoordinationPlan,
  parseCoordinationPlan,
} from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createOrganizationWithDefaultSpace,
  IsolationError,
  isCiphertext,
  LocalKeyProvider,
  requireMembership,
  runAsTenant,
} from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";
import { createRouter as createMemoryRouter } from "../router-test-support.js";
import { createCoordinationPlanner } from "./planner.js";

const actor = {
  userId: "member",
  spaceId: "workshop",
  email: "planner@example.test",
  isDeploymentOwner: true,
} satisfies Actor;
const provider = "openai-compatible";
const modelId = "exhibit-planner";
const brief = {
  business:
    "巡展搭建 12 座展柜，每柜需要 3 个锁扣。锁扣库存待核。可先并行核验场地和运输通道，汇总勘查结果。",
  rules: "锁扣库存达到展柜数乘单柜用量才能承诺交付，不足列缺件清单。对外承诺须经理批准。",
};
const plan: CoordinationPlan = {
  title: "巡展搭建",
  summary: "并行勘查，核对备件后报批。",
  facts: [
    { key: "count", type: "number", value: 12, source: "12 座展柜" },
    { key: "per", type: "number", value: 3, source: "每柜需要 3 个锁扣" },
    {
      key: "stock",
      type: "number",
      value: null,
      source: "锁扣库存待核",
      question: "可用锁扣有几个？",
    },
  ],
  rules: [
    {
      id: "M01",
      description: "锁扣足量",
      source: brief.rules,
      test: {
        op: "gte",
        args: [{ fact: "stock" }, { op: "mul", args: [{ fact: "count" }, { fact: "per" }] }],
      },
    },
    {
      id: "shortage",
      description: "锁扣不足",
      source: brief.rules,
      test: {
        op: "lt",
        args: [{ fact: "stock" }, { op: "mul", args: [{ fact: "count" }, { fact: "per" }] }],
      },
    },
  ],
  nodes: [
    {
      key: "site",
      parent: "report",
      title: "核验场地",
      role: "场务",
      needs: [],
      output: "场地记录",
    },
    {
      key: "route",
      parent: "report",
      title: "核验通道",
      role: "物流",
      needs: [],
      output: "通道记录",
    },
    {
      key: "report",
      title: "汇总勘查",
      role: "统筹",
      needs: [],
      joinChildren: true,
      output: "勘查报告",
    },
    {
      key: "parts",
      title: "列缺件",
      role: "仓管",
      needs: [],
      condition: "shortage",
      output: "缺件清单",
    },
    {
      key: "commit",
      title: "对外承诺交付",
      role: "商务",
      needs: [],
      guards: ["M01"],
      approval: "经理批准",
      output: "交付承诺",
    },
  ],
  deliverables: ["勘查报告", "交付承诺"],
};

type ChatRequest = { model: string; messages: unknown[]; stream: boolean; tools?: unknown[] };
const diagnostic = "synthetic-provider-diagnostic";

async function withLoopback(
  reply: string | null,
  check: (baseUrl: string, requests: ChatRequest[]) => Promise<void>,
) {
  const requests: ChatRequest[] = [];
  const paths: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      const path = `${request.method} ${request.url}`;
      paths.push(path);
      if (path === "GET /v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: modelId, object: "model" }] }));
        return;
      }
      if (path !== "POST /v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      let body = "";
      for await (const chunk of request.setEncoding("utf8")) body += chunk;
      requests.push(JSON.parse(body));
      if (reply === null) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(
          JSON.stringify({ error: { message: diagnostic, type: "invalid_request_error" } }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      const split = Math.floor(reply.length / 2);
      const send = (chunk: object) =>
        response.write(`data: ${JSON.stringify({ id: "fixture", ...chunk })}\n\n`);
      send({
        choices: [
          {
            index: 0,
            delta: { role: "assistant", content: reply.slice(0, split) },
            finish_reason: null,
          },
        ],
      });
      send({
        choices: [{ index: 0, delta: { content: reply.slice(split) }, finish_reason: "stop" }],
        usage: { prompt_tokens: 42, completion_tokens: 100, total_tokens: 142 },
      });
      response.end("data: [DONE]\n\n");
    } catch {
      response.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    await check(baseUrl, requests);
    expect(paths).toEqual(["GET /v1/models", "POST /v1/chat/completions"]);
  } finally {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

// One fresh account, connection and draft per test. The router helper supplies model role tables.
function fixtureFor(baseUrl: string, requests: ChatRequest[]) {
  type Row = Record<string, unknown>;
  type Write = { data: Row };
  let credential: Row | null = null;
  const userPreferences: Row[] = [];
  let secret: Row | null = null;
  let draft: Row | null = null;
  const usage = vi.fn();
  const database = {
    $queryRaw: async () => [{ fence: 1n }],
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(database),
    deploymentSettings: { findUnique: async () => null },
    spacePolicy: { findUnique: async () => null },
    userModelCredential: {
      findFirst: async () => credential,
      findMany: async () => (credential ? [credential] : []),
      create: async ({ data }: Write) => {
        credential = {
          id: "connection",
          createdAt: new Date(0),
          updatedAt: new Date(0),
          supportsImages: false,
          userPreferences,
          ...data,
        };
        return credential;
      },
    },
    secret: {
      create: async ({ data }: Write) => {
        secret = data;
        return secret;
      },
      findFirst: async () => secret,
      findMany: async () => (secret ? [secret] : []),
    },
    userModelPreference: {
      findFirst: async () => null,
      findMany: async () => userPreferences.map((row) => ({ ...row, credential })),
      upsert: async ({ create }: { create: Row }) => {
        userPreferences.push(create);
        return create;
      },
    },
    coordinationDraft: {
      findUnique: async () => draft,
      create: async ({ data }: Write) => {
        draft = { id: "exhibit", revision: 1, updatedAt: new Date(0), ...data };
        return draft;
      },
      update: async ({ data }: Write) => {
        draft = { ...draft, ...data };
        return draft;
      },
      updateMany: async ({ data }: Write) => {
        draft = { ...draft, ...data };
        return { count: 1 };
      },
    },
    usageRecord: { createMany: usage },
    modelCreditEntry: { findUnique: async () => null },
  };
  const { clientFor, connect, verifyModel } = plannerService(
    database as unknown as PrismaClient,
    randomUUID(),
    createMemoryRouter,
  );
  const client = clientFor(actor);
  const signal = AbortSignal.timeout(8000);
  const requestId = randomUUID();
  return {
    requests,
    usage,
    stored: () => draft,
    async connect() {
      await connect(actor, baseUrl, signal);
      await verifyModel(actor, baseUrl);
    },
    propose: () => client.coordination.propose({ ...brief, requestId }, { signal }),
  };
}

function plannerService(prisma: PrismaClient, encryptionKey: string, routerFactory = createRouter) {
  const secrets = new EncryptedSecretStore(encryptionKey);
  const runtime = new PiAgentRuntime();
  const { resolveModel } = createRunExecutor({
    prisma,
    runtime,
    secretStore: secrets,
    billingEnabled: false,
    deploymentModelConfigured: false,
    mcpAllowPrivateEndpoint: true,
    web: {},
    browser: {},
    mediaGeneration: {},
    paidServices: {},
    credentialProxy: {},
  } as unknown as Parameters<typeof createRunExecutor>[0]);
  const deps = {
    prisma,
    secrets,
    events: { publishSpaceChange: vi.fn(async () => undefined) },
    env: {
      agentRuntime: "pi",
      sandboxProvider: "fake",
      defaultModel: "unused",
      defaultProvider: "fake",
      deploymentModelConfigured: false,
      mcpAllowPrivateEndpoint: true,
      deploymentLabs: ["board"],
    },
    coordinationPlanner: createCoordinationPlanner({
      prisma,
      runtime,
      resolveModel,
      billingEnabled: false,
    }),
  } as unknown as RouterDeps;
  const router = routerFactory(deps);
  const clientFor = (actor: Actor) => createRouterClient(router, { context: { actor } });
  return {
    clientFor,
    async connect(caller: Actor, baseUrl: string, signal: AbortSignal) {
      return clientFor(caller).models.connect(
        { provider, baseUrl, modelId, enabledModelIds: [modelId], makeDefault: true },
        { signal },
      );
    },
    async verifyModel(caller: Actor, baseUrl: string) {
      expect(await runAsTenant(caller, () => resolveModel(caller))).toMatchObject({
        provider,
        id: modelId,
        baseUrl,
        allowPrivateEndpoint: true,
      });
    },
  };
}

function withProvider(
  reply: string | null,
  check: (fixture: ReturnType<typeof fixtureFor>) => Promise<void>,
) {
  return withLoopback(reply, (baseUrl, requests) =>
    runAsTenant(actor, async () => {
      const fixture = fixtureFor(baseUrl, requests);
      await fixture.connect();
      await check(fixture);
    }),
  );
}

describe("coordination planner via a connected loopback model", () => {
  it("streams a reviewable draft and gates only the affected branches", async () => {
    await withProvider(JSON.stringify(plan), async ({ propose, stored, requests, usage }) => {
      const draft = await propose();
      expect(draft).toMatchObject({ ...brief, plan, revision: 1 });
      expect(draft.execution).toBeUndefined();
      expect(stored()).toMatchObject({
        state: "draft",
        userId: actor.userId,
        spaceId: actor.spaceId,
      });
      expect(await propose()).toEqual(draft);
      const prompt = buildCoordinationPrompt(brief);
      expect(prompt.user).toContain(brief.business);
      expect(prompt.user).toContain(brief.rules);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({ model: modelId, stream: true });
      expect(requests[0]?.tools ?? []).toEqual([]);
      expect(requests[0]?.messages).toEqual([
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ]);
      expect(usage).toHaveBeenCalledOnce();
      expect(usage.mock.calls[0]?.[0].data).toMatchObject([
        {
          userId: actor.userId,
          spaceId: actor.spaceId,
          provider,
          model: modelId,
          inputTokens: 42,
          outputTokens: 100,
        },
      ]);
      expect(draft.decisions).toMatchObject({
        site: { status: "ready" },
        route: { status: "ready" },
        report: { reason: "dependencies", dependencies: ["site", "route"] },
        parts: { reason: "unknown_condition" },
        commit: { reason: "unknown_guard" },
      });
      const saved = parseCoordinationPlan(draft.plan);
      expect(
        evaluateCoordinationPlan(saved, {
          nodes: { site: { status: "accepted" }, route: { status: "accepted" } },
        }).ready,
      ).toEqual(["report"]);
      const approved = { commit: { status: "pending", approval: "approved" } } as const;
      expect(
        evaluateCoordinationPlan(saved, { facts: { stock: 35 }, nodes: approved }).decisions,
      ).toMatchObject({
        parts: { status: "ready" },
        commit: { status: "rejected", reason: "guard_failed" },
      });
      expect(evaluateCoordinationPlan(saved, { facts: { stock: 36 } }).decisions).toMatchObject({
        parts: { status: "skipped" },
        commit: { status: "waiting", reason: "approval" },
      });
      expect(
        evaluateCoordinationPlan(saved, { facts: { stock: 36 }, nodes: approved }).ready,
      ).toContain("commit");
    });
  });

  it.each([
    {
      reason: "truncated JSON",
      reply: JSON.stringify(plan).slice(0, -1),
      issues: [{ code: "invalid_json", path: "$" }],
    },
    {
      reason: "a free-text formula",
      reply: JSON.stringify({
        ...plan,
        rules: plan.rules.map((rule) =>
          rule.id === "M01" ? { ...rule, test: "stock >= count * per" } : rule,
        ),
      }),
      issues: [{ code: "invalid_expression", path: "rules[0].test", ruleId: "M01" }],
    },
    {
      reason: "a dangling edge and a cycle",
      reply: JSON.stringify({
        ...plan,
        nodes: plan.nodes.map((node) =>
          node.key === "site" ? { ...node, needs: ["missing", "report"] } : node,
        ),
      }),
      issues: [
        { code: "unknown_node", path: "nodes[0].needs[0]" },
        {
          code: "dependency_cycle",
          path: "nodes[0].parent",
          message: "Cycle: site → report → site.",
        },
      ],
    },
    {
      reason: "a model granting its own approval",
      reply: JSON.stringify({
        ...plan,
        nodes: plan.nodes.map((node) =>
          node.key === "commit" ? { ...node, approved: true } : node,
        ),
      }),
      issues: [{ code: "unknown_property", path: "nodes[4].approved" }],
    },
  ])("reports $reason without persisting an invalid plan", async ({ reply, issues }) => {
    await withProvider(reply, async ({ propose, stored }) => {
      await expect(propose()).rejects.toMatchObject({
        code: "INVALID_COORDINATION_PLAN",
        details: { issues },
      });
      expect(stored()).toMatchObject({ state: "failed", content: JSON.stringify(brief) });
    });
  });

  it.each([
    { reply: "", code: "COORDINATION_MODEL_EMPTY" },
    { reply: null, code: "COORDINATION_MODEL_UNAVAILABLE" },
  ])("returns $code without leaking provider details", async ({ reply, code }) => {
    await withProvider(reply, async ({ propose, stored }) => {
      await expect(propose()).rejects.toMatchObject({
        kind: "SERVICE_UNAVAILABLE",
        code,
        message: expect.not.stringContaining(diagnostic),
      });
      expect(stored()).toMatchObject({ state: "failed", content: JSON.stringify(brief) });
    });
  });
});

const databaseUrl = process.env.VERIFY_DATABASE === "1" ? process.env.DATABASE_URL : undefined;
it.skipIf(!databaseUrl)(
  "reloads the connected model and isolates its encrypted draft across tenants (PostgreSQL)",
  async () => {
    const db = createDb(databaseUrl!, {
      encryptContent: true,
      keyProvider: new LocalKeyProvider([{ id: "planner-test", key: randomBytes(32) }]),
    });
    const { prisma } = db;
    const system = asSystem(prisma, "planner provider fixtures");
    const orgId = randomUUID();
    const spaceId = randomUUID();
    const userId = randomUUID();
    const peerId = randomUUID();
    const user = (id: string) => ({ id, email: `${id}@example.test` });
    const member = (id: string, target: string) =>
      runAsTenant({ userId: id, spaceId: target }, () =>
        requireMembership(prisma, user(id), target),
      );
    try {
      for (const id of [userId, peerId]) {
        await system.user.create({ data: { ...user(id), name: "巡展成员" } });
      }
      await createOrganizationWithDefaultSpace(system, {
        userId,
        orgId,
        slug: orgId,
        name: "巡展",
      });
      const createdAt = new Date();
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId: orgId,
          userId: peerId,
          role: "member",
          createdAt,
        },
      });
      await system.space.create({
        data: { id: spaceId, organizationId: orgId, name: "搭建", isDefault: false },
      });
      for (const id of [userId, peerId]) {
        await system.spaceMember.create({
          data: {
            id: randomUUID(),
            spaceId,
            organizationId: orgId,
            userId: id,
            role: "member",
            createdAt,
          },
        });
      }
      const author = await member(userId, spaceId);
      const elsewhere = await member(userId, orgId);
      const peer = await member(peerId, spaceId);
      await withLoopback(JSON.stringify(plan), async (baseUrl, requests) => {
        const signal = AbortSignal.timeout(15000);
        const encryptionKey = randomUUID();
        const connection = await plannerService(prisma, encryptionKey).connect(
          author,
          baseUrl,
          signal,
        );
        expect(connection).toMatchObject({ provider, modelId, isDefault: true, hasKey: false });
        await runAsTenant(author, async () => {
          const credential = await prisma.userModelCredential.findFirstOrThrow({
            where: { id: connection.id, userId, provider },
            select: { secretId: true, userPreferences: { select: { modelId: true } } },
          });
          expect(credential.userPreferences).toEqual([{ modelId }]);
          const secret = await prisma.secret.findFirstOrThrow({
            where: { id: credential.secretId, userId, spaceId: null, kind: "model" },
            select: { ciphertext: true },
          });
          expect(secret.ciphertext).toBeTruthy();
          expect(secret.ciphertext).not.toContain(baseUrl);
        });
        // Reconstruct the router, secret store and Pi runtime from the committed connection.
        const service = plannerService(prisma, encryptionKey);
        await service.verifyModel(author, baseUrl);
        const api = service.clientFor(author).coordination;
        const input = { ...brief, requestId: randomUUID() };
        const draft = await api.propose(input, { signal });
        expect(draft).toMatchObject({ ...brief, plan, revision: 1 });
        expect(await api.propose(input, { signal })).toEqual(draft);
        await expect(
          api.propose({ ...input, rules: "变更备件要求" }, { signal }),
        ).rejects.toMatchObject({ code: "CONFLICT" });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({ model: modelId, stream: true });
        await runAsTenant(author, async () => {
          const rows = await prisma.$queryRaw<{ content: string }[]>`
            SELECT content FROM coordination_drafts WHERE id = ${draft.id}`;
          expect(rows).toHaveLength(1);
          const content = rows[0]!.content;
          expect(isCiphertext(content)).toBe(true);
          for (const text of [brief.business, brief.rules, plan.title])
            expect(content).not.toContain(text);
          expect(
            await prisma.usageRecord.count({
              where: { userId, spaceId, provider, model: modelId },
            }),
          ).toBe(1);
        });
        for (const caller of [elsewhere, peer]) {
          const other = service.clientFor(caller).coordination;
          expect(await other.list()).toEqual([]);
          await expect(other.get({ id: draft.id })).rejects.toThrow(IsolationError);
          // No owner predicates here: the database policy must hide the row independently.
          expect(
            await runAsTenant(caller, () =>
              prisma.coordinationDraft.count({ where: { id: draft.id } }),
            ),
          ).toBe(0);
        }
        expect(
          await runAsTenant(peer, () =>
            prisma.userModelCredential.count({ where: { id: connection.id } }),
          ),
        ).toBe(0);
        expect(await api.get({ id: draft.id })).toEqual(draft);
      });
    } finally {
      try {
        await system.organization.deleteMany({ where: { id: orgId } });
        await system.user.deleteMany({ where: { id: { in: [userId, peerId] } } });
      } finally {
        await prisma.$disconnect();
        await db.pool.end();
      }
    }
  },
  30000,
);
