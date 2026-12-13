import { describe, expect, it } from "vitest";
import { IMPORT_EXPORT_SCHEMA_VERSION, importExportRpc } from "./import-export-rpc.js";

const { importExport } = importExportRpc;
const exportedAt = "2026-12-13T09:00:00Z";

const sampleRedactionAudit = {
  redactedFieldCount: 2,
  redactedPatternCount: 1,
  totalRedactedCount: 3,
  redactedPaths: ["space.credentials", "mcpServers[0].apiKey"],
};

const sampleBundle = {
  schemaVersion: IMPORT_EXPORT_SCHEMA_VERSION,
  exportedAt,
  space: {
    sourceSpaceId: "space-alpha",
    name: "Alpha Workspace",
    identifier: "ALP",
    description: "Production planning workspace",
    defaultLanguage: "zh-CN" as const,
    priorityLevels: 5 as const,
  },
  statuses: [
    {
      sourceKey: "status:todo",
      name: "Todo",
      category: "unstarted",
      color: "#94a3b8",
      position: 0,
      isDefault: true,
    },
  ],
  labels: [
    {
      sourceKey: "label:supply",
      name: "Supply Chain",
      color: "#2563eb",
    },
  ],
  skills: [
    {
      sourceKey: "skill:inventory-check",
      name: "Inventory Check",
      version: "1.0.0",
      origin: "user",
    },
  ],
  mcpServers: [
    {
      sourceKey: "mcp:erp-readonly",
      name: "ERP Readonly",
      serverUrl: "https://erp.example.com/mcp",
      transport: "streamable-http",
      allowedTools: ["query_inventory"],
    },
  ],
  agents: [
    {
      sourceKey: "agent:planner",
      name: "Delivery Planner",
      modelProvider: "openai",
      modelId: "gpt-5",
      skillKeys: ["skill:inventory-check"],
      mcpServerKeys: ["mcp:erp-readonly"],
    },
  ],
  crews: [
    {
      sourceKey: "crew:delivery",
      name: "Delivery Crew",
      leaderAgentKey: "agent:planner",
      memberAgentKeys: ["agent:planner"],
      sharedTaskDirectory: true,
    },
  ],
  tickets: [
    {
      sourceKey: "ticket:ALP-1",
      sourceRef: "ALP-1",
      title: "Verify available footpad stock",
      description: "Check inventory and effective capacity.",
      status: "doing" as const,
      priority: "lowest" as const,
      labelKeys: ["label:supply"],
      assigneeAgentKey: "agent:planner",
      assigneeMemberEmail: "ops@example.com",
      estimateHours: 2.5,
      attachments: [
        {
          sourceKey: "att:spec-1",
          filename: "spec.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1024,
          sha256: "a".repeat(64),
        },
      ],
    },
  ],
  ticketLinks: [
    {
      sourceKey: "link:ALP-1:ALP-2:blocks",
      fromSourceKey: "ticket:ALP-1",
      toSourceKey: "ticket:ALP-2",
      kind: "blocks",
    },
  ],
  redactionAudit: sampleRedactionAudit,
};

const sampleBatchRecord = {
  batchId: "imp_batch_001",
  requestId: "req-import-001",
  spaceId: "space-beta",
  actorUserId: "owner-1",
  schemaVersion: IMPORT_EXPORT_SCHEMA_VERSION,
  conflictStrategy: "skip" as const,
  status: "partial_failed" as const,
  counts: {
    total: 2,
    created: 1,
    updated: 0,
    skippedDuplicate: 0,
    failed: 1,
  },
  missingDependencies: [
    {
      kind: "mcp" as const,
      dependencyKey: "mcp:erp-readonly",
      referencedBy: ["agent:planner"],
      severity: "warning" as const,
      message: 'MCP server "mcp:erp-readonly" is not configured in target space.',
      suggestedAction: "Configure the MCP server and bind credentials in target space settings.",
    },
  ],
  redactionAudit: sampleRedactionAudit,
  items: [
    {
      kind: "status" as const,
      sourceKey: "status:todo",
      label: "Todo",
      plannedAction: "create" as const,
      status: "created" as const,
      targetId: "st-1",
      attempts: 1,
      error: null,
    },
    {
      kind: "ticket" as const,
      sourceKey: "ticket:ALP-1",
      label: "Verify available footpad stock",
      plannedAction: "create" as const,
      status: "failed" as const,
      targetId: null,
      attempts: 1,
      error: "Transient write error",
      payload: { sourceKey: "ticket:ALP-1", title: "Verify available footpad stock" },
    },
  ],
  retryCount: 0,
  createdAt: exportedAt,
  updatedAt: exportedAt,
};

const validInputs = {
  exportBundle: { includeArchivedTickets: true },
  exportTicketsCsv: { includeArchivedTickets: false },
  preflight: { bundle: sampleBundle, conflictStrategy: "skip" as const },
  execute: {
    bundle: sampleBundle,
    requestId: "req-import-001",
    batchId: "imp_batch_001",
    conflictStrategy: "update" as const,
  },
  getBatch: { batchId: "imp_batch_001" },
  retryBatch: { batchId: "imp_batch_001", itemSourceKeys: ["ticket:ALP-1"] },
};

describe("importExport RPC contract", () => {
  it.each(Object.keys(validInputs) as (keyof typeof validInputs)[])(
    "%s accepts valid input and rejects injected scope, identity or credential fields",
    (name) => {
      const schema = importExport[name]["~orpc"].inputSchema!;
      const input = validInputs[name];
      expect(schema.parse(input)).toEqual(input);

      for (const forbiddenKey of [
        "spaceId",
        "organizationId",
        "userId",
        "actorUserId",
        "role",
        "apiKey",
        "oauthToken",
        "secret",
        "credentials",
        "privateKey",
        "cookie",
      ]) {
        expect(schema.safeParse({ ...input, [forbiddenKey]: "injected" }).success).toBe(false);
      }
    },
  );

  it("enforces exclusive bundle/csv source and strict field checks on preflight and execute", () => {
    const preflightInput = importExport.preflight["~orpc"].inputSchema!;
    const executeInput = importExport.execute["~orpc"].inputSchema!;

    const csvInput = {
      csv: "sourceKey,title,status,priority\nticket:1,Demo,todo,lowest",
      columnMapping: { sourceKey: "sourceKey", title: "title" },
      defaultStatus: "todo" as const,
      defaultPriority: "lowest" as const,
      conflictStrategy: "skip" as const,
    };
    expect(preflightInput.safeParse(csvInput).success).toBe(true);
    expect(executeInput.safeParse({ ...csvInput, requestId: "req-csv-1" }).success).toBe(true);

    for (const badInput of [
      {},
      { bundle: sampleBundle, csv: "sourceKey,title\n1,A" },
      { bundle: { ...sampleBundle, credentials: { apiKey: "sk-123" } } },
      { bundle: { ...sampleBundle, mcpServers: [{ sourceKey: "m1", name: "M", apiKey: "x" }] } },
      { csv: "a,b\u0000c" },
      { bundle: sampleBundle, conflictStrategy: "overwrite" },
      { csv: "sourceKey,title\n1,A", defaultPriority: "invalid" },
    ]) {
      expect(preflightInput.safeParse(badInput).success).toBe(false);
      expect(executeInput.safeParse(badInput).success).toBe(false);
    }
  });

  it("validates strict output schemas across all six importExport procedures", () => {
    expect(importExport.exportBundle["~orpc"].outputSchema!.parse(sampleBundle)).toEqual(
      sampleBundle,
    );
    expect(
      importExport.exportBundle["~orpc"].outputSchema!.safeParse({
        ...sampleBundle,
        credentials: { token: "secret" },
      }).success,
    ).toBe(false);

    const csvOutput = {
      csv: "sourceKey,title\nticket:ALP-1,Verify available footpad stock",
      ticketCount: 1,
      redactionAudit: sampleRedactionAudit,
    };
    expect(importExport.exportTicketsCsv["~orpc"].outputSchema!.parse(csvOutput)).toEqual(
      csvOutput,
    );

    const preflightOutput = {
      valid: true,
      canExecute: true,
      schemaVersion: IMPORT_EXPORT_SCHEMA_VERSION,
      conflictStrategy: "skip" as const,
      formatErrors: [],
      items: [
        {
          kind: "ticket" as const,
          sourceKey: "ticket:ALP-1",
          label: "Verify available footpad stock",
          action: "create" as const,
        },
      ],
      missingDependencies: sampleBatchRecord.missingDependencies,
      redactionAudit: sampleRedactionAudit,
      summary: {
        totalItems: 1,
        toCreate: 1,
        toUpdate: 0,
        toSkipDuplicate: 0,
        formatErrorCount: 0,
        missingDependencyCount: 1,
      },
      csvParse: null,
    };
    expect(importExport.preflight["~orpc"].outputSchema!.parse(preflightOutput)).toEqual(
      preflightOutput,
    );

    const executeOutput = { batch: sampleBatchRecord, replayed: false };
    expect(importExport.execute["~orpc"].outputSchema!.parse(executeOutput)).toEqual(executeOutput);
    expect(importExport.getBatch["~orpc"].outputSchema!.parse(sampleBatchRecord)).toEqual(
      sampleBatchRecord,
    );

    const retryOutput = {
      batch: { ...sampleBatchRecord, retryCount: 1 },
      retriedItemCount: 1,
      resolvedItemCount: 1,
    };
    expect(importExport.retryBatch["~orpc"].outputSchema!.parse(retryOutput)).toEqual(retryOutput);

    expect(
      importExport.retryBatch["~orpc"].inputSchema!.safeParse({
        batchId: "imp_batch_001",
        itemSourceKeys: [],
      }).success,
    ).toBe(false);
    expect(importExport.getBatch["~orpc"].inputSchema!.safeParse({ batchId: "" }).success).toBe(
      false,
    );
  });
});
