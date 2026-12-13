import { describe, expect, it, vi } from "vitest";
import type { SpaceSnapshot } from "./package-engine.js";
import {
  createInMemoryImportExportStore,
  executeImport,
  exportSpaceBundle,
  exportTicketsToCsv,
  getImportBatch,
  parseTicketsCsv,
  preflightImport,
  redactSensitiveData,
  retryImportBatch,
  SPACE_PACKAGE_SCHEMA_VERSION,
  ticketsCsvToBundle,
} from "./package-engine.js";

function buildSourceSnapshot(): SpaceSnapshot {
  return {
    space: {
      sourceSpaceId: "space-source",
      name: "Manufacturing Ops",
      identifier: "MFG",
      description: "Production and inventory space",
      defaultLanguage: "zh-CN",
      priorityLevels: 5,
    },
    credentials: {
      apiKey: "sk-live-secret-api-key-999999999999",
      oauthToken: "gho_1234567890abcdefghijklmnop",
      cookie: "session=super-secret-cookie",
      privateKey:
        "-----BEGIN PRIVATE KEY-----\nMIIEvAIBADANBgkqhkiG9w0BAQEF\n-----END PRIVATE KEY-----",
    },
    statuses: [
      {
        sourceKey: "status:backlog",
        name: "待排期",
        category: "backlog",
        color: "#64748b",
        position: 0,
      },
      {
        sourceKey: "status:in_progress",
        name: "排产中",
        category: "started",
        color: "#2563eb",
        position: 1,
      },
    ],
    labels: [
      { sourceKey: "label:shortage", name: "缺料预警", color: "#ef4444", groupName: "风险" },
    ],
    skills: [
      {
        sourceKey: "skill:inventory-audit",
        name: "库存核验",
        version: "1.2.0",
        origin: "marketplace",
        description: "核对可用库存与冻结库存",
      },
    ],
    mcpServers: [
      {
        sourceKey: "mcp:erp-readonly",
        name: "ERP 只读接口",
        serverUrl: "https://svc:topsecret@erp.internal.example/mcp",
        transport: "streamable-http",
        allowedTools: ["query_inventory", "list_orders"],
        accountHint: "erp-readonly-prod",
        metadata: {
          authorization: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig",
          clientSecret: "erp-client-secret-value",
          region: "cn-east-1",
        },
      },
    ],
    agents: [
      {
        sourceKey: "agent:planner",
        name: "排产分析员",
        description: "负责物料齐套与产能分析",
        instructions: "禁止泄露密钥 sk-prod-1234567890abcdef 并仅调用只读工具",
        modelProvider: "openai",
        modelId: "gpt-5.4",
        skillKeys: ["skill:inventory-audit", "skill:unlisted-capacity"],
        mcpServerKeys: ["mcp:erp-readonly"],
        metadata: {
          webhookSecret: "whsec_abcdef1234567890",
          retries: 2,
        },
      },
    ],
    crews: [
      {
        sourceKey: "crew:supply-chain",
        name: "供应链协同组",
        leaderAgentKey: "agent:planner",
        memberAgentKeys: ["agent:planner"],
        sharedTaskDirectory: true,
      },
    ],
    tickets: [
      {
        sourceKey: "ticket:mfg-1",
        sourceRef: "MFG-1",
        title: "核查一号产线缺料清单",
        description: "结合 ERP 实时库存核对本周订单",
        status: "doing",
        priority: "urgent",
        statusKey: "status:in_progress",
        labelKeys: ["label:shortage"],
        assigneeAgentKey: "agent:planner",
        assigneeCrewKey: "crew:supply-chain",
        assigneeMemberEmail: "ops@example.com",
        estimateHours: 4.5,
        dueDate: "2026-12-20",
        attachments: [
          {
            sourceKey: "att:bom-csv",
            filename: "bom-week50.csv",
            mimeType: "text/csv",
            sizeBytes: 4096,
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          },
        ],
      },
      {
        sourceKey: "ticket:mfg-2",
        sourceRef: "MFG-2",
        title: "归档历史低优先级备忘",
        description: "季度整理",
        status: "todo",
        priority: "lowest",
        estimateHours: 1,
      },
    ],
    ticketLinks: [
      {
        sourceKey: "link:mfg-1-blocks-mfg-2",
        fromSourceKey: "ticket:mfg-1",
        toSourceKey: "ticket:mfg-2",
        kind: "blocks",
      },
    ],
  };
}

describe("credential redaction and unified bundle export", () => {
  it("strips all sensitive credential fields and inline tokens with an audit summary", () => {
    const bundle = exportSpaceBundle(buildSourceSnapshot(), {
      exportedAt: "2026-12-13T09:00:00.000Z",
    });

    expect(bundle.schemaVersion).toBe(SPACE_PACKAGE_SCHEMA_VERSION);
    expect(bundle.redactionAudit.redactedFieldCount).toBeGreaterThanOrEqual(3);
    expect(bundle.redactionAudit.redactedPatternCount).toBeGreaterThanOrEqual(2);
    expect(bundle.redactionAudit.totalRedactedCount).toBe(
      bundle.redactionAudit.redactedFieldCount + bundle.redactionAudit.redactedPatternCount,
    );

    const serialized = JSON.stringify(bundle);
    expect(serialized).not.toContain("sk-live-secret-api-key");
    expect(serialized).not.toContain("gho_1234567890");
    expect(serialized).not.toContain("super-secret-cookie");
    expect(serialized).not.toContain("BEGIN PRIVATE KEY");
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiIs");
    expect(serialized).not.toContain("erp-client-secret-value");
    expect(serialized).not.toContain("whsec_abcdef1234567890");
    expect(serialized).not.toContain("sk-prod-1234567890abcdef");
    expect(serialized).not.toContain("svc:topsecret");
    expect(bundle.mcpServers[0]?.serverUrl).toBe("https://[REDACTED]@erp.internal.example/mcp");
    expect(bundle.mcpServers[0]?.metadata).toEqual({ region: "cn-east-1" });
    expect(bundle.agents[0]?.metadata).toEqual({ retries: 2 });
  });

  it("redacts nested cookies, private keys, and bearer tokens recursively", () => {
    const result = redactSensitiveData({
      nested: {
        setCookie: "sid=123",
        sshKey: "ssh-rsa AAAA",
        notes: "Auth header: Bearer token_abcdefghijklmnopqrstuvwxyz",
        safeField: "keep-me",
      },
    });

    expect(result.value).toEqual({
      nested: {
        notes: "Auth header: [REDACTED]",
        safeField: "keep-me",
      },
    });
    expect(result.audit.redactedFieldCount).toBe(2);
    expect(result.audit.redactedPatternCount).toBe(1);
  });
});

describe("CSV export and parsing", () => {
  it("round-trips exported tickets with quotes, newlines, lowest priority, and attachment digests", () => {
    const bundle = exportSpaceBundle(buildSourceSnapshot());
    bundle.tickets[0]!.description = 'Line 1, with "quotes"\nLine 2 with sk-1234567890abcdef';
    const exported = exportTicketsToCsv(bundle.tickets);

    expect(exported.ticketCount).toBe(2);
    expect(exported.csv).not.toContain("sk-1234567890abcdef");
    expect(exported.redactionAudit.redactedPatternCount).toBe(1);

    const parsed = parseTicketsCsv(`\uFEFF${exported.csv}`);
    expect(parsed.errors).toEqual([]);
    expect(parsed.validRows).toBe(2);
    expect(parsed.tickets[0]).toMatchObject({
      sourceKey: "ticket:mfg-1",
      sourceRef: "MFG-1",
      title: "核查一号产线缺料清单",
      status: "doing",
      priority: "urgent",
      labelKeys: ["label:shortage"],
      assigneeAgentKey: "agent:planner",
      assigneeCrewKey: "crew:supply-chain",
      assigneeMemberEmail: "ops@example.com",
      estimateHours: 4.5,
      dueDate: "2026-12-20",
    });
    expect(parsed.tickets[0]?.description).toContain('Line 1, with "quotes"\nLine 2');
    expect(parsed.tickets[0]?.attachments).toEqual([
      {
        sourceKey: "att:bom-csv",
        filename: "bom-week50.csv",
        mimeType: "text/csv",
        sizeBytes: 4096,
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      },
    ]);
    expect(parsed.tickets[1]?.priority).toBe("lowest");
  });

  it("supports custom column mapping and reports row-level validation errors", () => {
    const csv = [
      "外部编号,事项名称,当前阶段,重要程度,工时,日期",
      "EXT-1,清理库存,todo,lowest,2.5,2026-12-22",
      "EXT-2,,invalid_state,super_high,-3,2026-99-99",
      "EXT-1,重复编号,doing,high,1,2026-12-23",
    ].join("\n");

    const parsed = parseTicketsCsv(csv, {
      columnMapping: {
        sourceKey: "外部编号",
        title: "事项名称",
        status: "当前阶段",
        priority: "重要程度",
        estimateHours: "工时",
        dueDate: "日期",
      },
    });

    expect(parsed.validRows).toBe(1);
    expect(parsed.tickets[0]).toMatchObject({
      sourceKey: "EXT-1",
      title: "清理库存",
      status: "todo",
      priority: "lowest",
      estimateHours: 2.5,
      dueDate: "2026-12-22",
    });
    expect(parsed.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, code: "REQUIRED_FIELD", column: "事项名称" }),
        expect.objectContaining({ row: 3, code: "INVALID_STATUS", column: "当前阶段" }),
        expect.objectContaining({ row: 3, code: "INVALID_PRIORITY", column: "重要程度" }),
        expect.objectContaining({ row: 3, code: "INVALID_NUMBER", column: "工时" }),
        expect.objectContaining({ row: 3, code: "INVALID_DATE", column: "日期" }),
        expect.objectContaining({ row: 4, code: "DUPLICATE_SOURCE_KEY", column: "外部编号" }),
      ]),
    );

    const asBundle = ticketsCsvToBundle(parsed, { sourceSpaceId: "csv-src", name: "CSV Space" });
    expect(asBundle.tickets).toHaveLength(1);
  });
});

describe("preflight, idempotent round-trip import, and failed-item retry", () => {
  it("itemizes missing skills, MCP servers, model connections, and members during preflight", async () => {
    const bundle = exportSpaceBundle(buildSourceSnapshot());
    const store = createInMemoryImportExportStore({
      spaces: {
        "space-target": {
          space: { sourceSpaceId: "space-target", name: "Isolated Target" },
        },
      },
    });

    const preflight = preflightImport(bundle, await store.getTargetState("space-target"));
    expect(preflight.valid).toBe(true);
    expect(preflight.canExecute).toBe(true);
    expect(preflight.summary.toCreate).toBe(10);
    expect(preflight.summary.toSkipDuplicate).toBe(0);
    expect(preflight.missingDependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "skill",
          dependencyKey: "skill:inventory-audit",
          severity: "warning",
        }),
        expect.objectContaining({
          kind: "skill",
          dependencyKey: "skill:unlisted-capacity",
          severity: "blocking",
        }),
        expect.objectContaining({
          kind: "mcp",
          dependencyKey: "mcp:erp-readonly",
        }),
        expect.objectContaining({
          kind: "model_connection",
          dependencyKey: "openai",
        }),
        expect.objectContaining({
          kind: "member",
          dependencyKey: "ops@example.com",
        }),
      ]),
    );
    for (const dep of preflight.missingDependencies) {
      expect(dep.suggestedAction.length).toBeGreaterThan(10);
      expect(dep.referencedBy.length).toBeGreaterThan(0);
    }
  });

  it("rejects unsupported schema versions during preflight", async () => {
    const store = createInMemoryImportExportStore();
    const preflight = preflightImport(
      { schemaVersion: "rakazo.space-package/v99", space: { name: "Bad" } },
      await store.getTargetState("space-target"),
    );
    expect(preflight.valid).toBe(false);
    expect(preflight.canExecute).toBe(false);
    expect(preflight.formatErrors[0]?.code).toBe("UNSUPPORTED_SCHEMA_VERSION");
  });

  it("exports from source, imports into blank isolated space, keeps references & attachment digests intact, and skips duplicates on second import", async () => {
    const bundle = exportSpaceBundle(buildSourceSnapshot(), {
      exportedAt: "2026-12-13T09:00:00.000Z",
    });
    const store = createInMemoryImportExportStore({
      spaces: {
        "space-target": {
          space: { sourceSpaceId: "space-target", name: "Blank Isolated Space" },
        },
      },
    });

    const first = await executeImport(store, {
      spaceId: "space-target",
      actorUserId: "owner-1",
      bundle,
      requestId: "req-1",
      now: "2026-12-13T09:05:00.000Z",
    });
    expect(first.replayed).toBe(false);
    expect(first.batch.status).toBe("completed");
    expect(first.batch.counts).toEqual({
      total: 10,
      created: 10,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });

    // Replaying the exact same requestId returns the persisted batch with zero new writes.
    const replayed = await executeImport(store, {
      spaceId: "space-target",
      actorUserId: "owner-1",
      bundle,
      requestId: "req-1",
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.batch.batchId).toBe(first.batch.batchId);

    // A second import with a brand new requestId detects every sourceKey as duplicate and creates nothing.
    const second = await executeImport(store, {
      spaceId: "space-target",
      actorUserId: "owner-1",
      bundle,
      requestId: "req-2",
    });
    expect(second.replayed).toBe(false);
    expect(second.batch.status).toBe("completed");
    expect(second.batch.counts).toEqual({
      total: 10,
      created: 0,
      updated: 0,
      skippedDuplicate: 10,
      failed: 0,
    });
    expect(store.listSpaceEntities("space-target", "ticket")).toHaveLength(2);

    // Re-exporting from the isolated space preserves ticket references, links, and attachment digests.
    const targetSnapshot = await store.getSpaceSnapshot("space-target");
    const reExported = exportSpaceBundle(targetSnapshot, {
      exportedAt: "2026-12-13T09:06:00.000Z",
    });
    expect(reExported.tickets).toEqual(bundle.tickets);
    expect(reExported.ticketLinks).toEqual(bundle.ticketLinks);
    expect(reExported.agents).toEqual(bundle.agents);
    expect(reExported.crews).toEqual(bundle.crews);

    // Updating an existing ticket under conflictStrategy="update" updates only the changed record.
    const modifiedBundle = structuredClone(bundle);
    modifiedBundle.tickets[0]!.title = "核查一号产线缺料清单（更新）";
    const updatePreflight = preflightImport(
      modifiedBundle,
      await store.getTargetState("space-target"),
      { conflictStrategy: "update" },
    );
    expect(updatePreflight.summary.toUpdate).toBe(1);
    expect(updatePreflight.summary.toSkipDuplicate).toBe(9);
  });

  it("retains failed items on partial failure and retries only failed items without re-applying succeeded ones", async () => {
    const bundle = exportSpaceBundle(buildSourceSnapshot());
    const store = createInMemoryImportExportStore({
      spaces: {
        "space-target": {
          space: { sourceSpaceId: "space-target", name: "Retry Target" },
        },
      },
      faultInjector: ({ kind, sourceKey, attempt }) => {
        if (kind === "ticket" && sourceKey === "ticket:mfg-2" && attempt === 1) {
          return new Error("Transient storage write timeout");
        }
        return null;
      },
    });
    const applySpy = vi.spyOn(store, "applyEntity");

    const initial = await executeImport(store, {
      spaceId: "space-target",
      actorUserId: "owner-1",
      bundle,
      requestId: "req-retry-demo",
    });
    expect(initial.batch.status).toBe("partial_failed");
    expect(initial.batch.counts).toEqual({
      total: 10,
      created: 9,
      updated: 0,
      skippedDuplicate: 0,
      failed: 1,
    });
    expect(applySpy).toHaveBeenCalledTimes(10);

    const readBack = await getImportBatch(store, {
      spaceId: "space-target",
      batchId: initial.batch.batchId,
    });
    expect(readBack.items.find((item) => item.sourceKey === "ticket:mfg-2")).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "Transient storage write timeout",
    });

    applySpy.mockClear();
    const retried = await retryImportBatch(store, {
      spaceId: "space-target",
      batchId: initial.batch.batchId,
      actorUserId: "owner-1",
    });
    expect(retried.retriedItemCount).toBe(1);
    expect(retried.resolvedItemCount).toBe(1);
    expect(retried.batch.retryCount).toBe(1);
    expect(retried.batch.status).toBe("completed");
    expect(retried.batch.counts).toEqual({
      total: 10,
      created: 10,
      updated: 0,
      skippedDuplicate: 0,
      failed: 0,
    });
    // Only the 1 failed ticket was retried; the 9 succeeded entities were never re-executed.
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applySpy).toHaveBeenCalledWith(
      "space-target",
      "ticket",
      expect.objectContaining({ sourceKey: "ticket:mfg-2" }),
      "create",
    );
  });
});
