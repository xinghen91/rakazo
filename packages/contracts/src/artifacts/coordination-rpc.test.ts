import { describe, expect, it } from "vitest";
import type {
  AmendedCoordinationDraft,
  CoordinationDelivery,
  CoordinationDraft,
  CoordinationIssue,
  CoordinationSummary,
  CoordinationTicketSource,
} from "./coordination-rpc.js";
import {
  CoordinationResourceLimits,
  coordinationRpc,
  StartCoordination,
  StopTimedOutCoordination,
} from "./coordination-rpc.js";

const requestId = "11111111-1111-4111-8111-111111111111";

describe("coordination-rpc C4 schemas", () => {
  it("validates StopTimedOutCoordination via coordination.stopTimedOut", () => {
    const inputSchema = coordinationRpc.coordination.stopTimedOut["~orpc"].inputSchema!;
    const valid = {
      id: "draft-1",
      requestId,
      revision: 2,
      planVersion: 1,
      nodeKey: "stock",
      round: 1,
      runId: "run-1",
      reason: "  运行超过时限，停止并改派  ",
      confirmed: true as const,
    };
    expect(StopTimedOutCoordination.parse(valid)).toMatchObject({
      ...valid,
      reason: "运行超过时限，停止并改派",
    });
    expect(inputSchema["~standard"].validate(valid)).toMatchObject({
      value: expect.objectContaining({ runId: "run-1", confirmed: true }),
    });
    expect(StopTimedOutCoordination.safeParse({ ...valid, confirmed: false }).success).toBe(false);
    expect(StopTimedOutCoordination.safeParse({ ...valid, reason: "   " }).success).toBe(false);
    expect(StopTimedOutCoordination.safeParse({ ...valid, nodeKey: "bad\u0000key" }).success).toBe(
      false,
    );
    expect(StopTimedOutCoordination.safeParse({ ...valid, extra: "nope" }).success).toBe(false);
  });

  it("accepts optional resourceLimits on StartCoordination while preserving legacy inputs", () => {
    const legacy = {
      id: "draft-1",
      requestId,
      revision: 1,
      confirmed: true as const,
    };
    expect(StartCoordination.parse(legacy)).toEqual(legacy);

    const resourceLimits = {
      maxAgentConcurrency: 2,
      agentConcurrency: { "bot-a": 1 },
      maxComputerConcurrency: 1,
      computerConcurrency: { "pc-1": 1 },
      maxToolConcurrency: 3,
      toolConcurrency: { "mcp:erp:stock_query": 1, "tool:browser_navigate": 2 },
      maxTotalRetries: 4,
    };
    expect(CoordinationResourceLimits.parse(resourceLimits)).toEqual(resourceLimits);
    expect(
      StartCoordination.parse({
        ...legacy,
        retryPolicy: { maxRetries: 2, minutes: 60, allowReassignment: true },
        resourceLimits,
      }),
    ).toMatchObject({ resourceLimits });

    expect(
      StartCoordination.safeParse({ ...legacy, resourceLimits: { maxToolConcurrency: 0 } }).success,
    ).toBe(false);
    expect(
      StartCoordination.safeParse({ ...legacy, resourceLimits: { maxTotalRetries: -1 } }).success,
    ).toBe(false);
    expect(
      StartCoordination.safeParse({ ...legacy, resourceLimits: { unknownLimit: 1 } }).success,
    ).toBe(false);
  });

  it("supports waiting capacity reasons, revocation details, and timeout metadata on execution output", () => {
    const outputSchema = coordinationRpc.coordination.get["~orpc"].outputSchema!;
    const listSchema = coordinationRpc.coordination.list["~orpc"].outputSchema!;
    const validateSchema = coordinationRpc.coordination.validate["~orpc"].outputSchema!;
    const ticketSchema = coordinationRpc.coordination.ticket["~orpc"].outputSchema!;
    const deliverySchema = coordinationRpc.coordination.delivery["~orpc"].outputSchema!;
    const amendSchema = coordinationRpc.coordination.amendFacts["~orpc"].outputSchema!;
    const baseDraft = {
      id: "draft-1",
      revision: 1,
      updatedAt: "2026-12-13T08:00:00Z",
      title: "排产计划",
      business: "核对库存与产能",
      plan: {
        title: "排产计划",
        summary: "执行排产",
        facts: [],
        rules: [],
        nodes: [
          {
            key: "stock",
            title: "核对库存",
            role: "采购",
            output: "库存单",
            needs: [],
          },
        ],
        deliverables: ["库存单"],
      },
      decisions: {
        stock: { status: "ready" as const, reason: "ready" },
      },
    };

    const legacyExecution = {
      ...baseDraft,
      execution: {
        rootTicketId: "ticket-root",
        ref: "FO-1",
        phase: "active" as const,
        revision: 2,
        blocked: null,
        assignments: [
          {
            nodeKey: "stock",
            round: 1,
            ticketId: "ticket-1",
            ref: "FO-2",
            botName: "采购助手",
            status: "running" as const,
          },
        ],
        waiting: [{ nodeKey: "cap", reason: "agent", missing: [] }],
        history: [],
      },
    };
    expect(outputSchema["~standard"].validate(legacyExecution)).toMatchObject({
      value: expect.objectContaining({ id: "draft-1" }),
    });

    const c4Execution = {
      ...baseDraft,
      execution: {
        ...legacyExecution.execution,
        resourceLimits: {
          maxToolConcurrency: 1,
          maxComputerConcurrency: 1,
          maxTotalRetries: 3,
        },
        assignments: [
          {
            ...legacyExecution.execution.assignments[0]!,
            botId: "bot-a",
            runId: "run-1",
            timedOut: "run_timeout" as const,
          },
          {
            ...legacyExecution.execution.assignments[0]!,
            nodeKey: "cap",
            ticketId: "ticket-2",
            ref: "FO-3",
            status: "cancelled" as const,
            stopped: { reason: "queue_timeout" as const, at: "2026-12-13T08:30:00Z" },
          },
        ],
        waiting: [
          {
            nodeKey: "tool-wait",
            reason: "tool_capacity",
            missing: ["mcp:erp:stock_query"],
            details: {
              category: "capacity" as const,
              congested: ["mcp:erp:stock_query"],
              excludedReasons: ["tool_capacity"],
            },
          },
          {
            nodeKey: "pc-wait",
            reason: "computer_capacity",
            missing: [],
            details: {
              category: "capacity" as const,
              excludedReasons: ["computer_capacity"],
            },
          },
          {
            nodeKey: "revoked-wait",
            reason: "capabilities",
            missing: ["tool:browser_navigate", "mcp:erp:stock_query"],
            details: {
              category: "revocation" as const,
              revoked: [
                { kind: "builtin_tool" as const, key: "tool:browser_navigate" },
                { kind: "mcp_tool" as const, key: "mcp:erp:stock_query" },
              ],
              excludedReasons: ["capabilities"],
            },
          },
        ],
      },
    };
    expect(outputSchema["~standard"].validate(c4Execution)).toMatchObject({
      value: expect.objectContaining({
        execution: expect.objectContaining({
          resourceLimits: {
            maxToolConcurrency: 1,
            maxComputerConcurrency: 1,
            maxTotalRetries: 3,
          },
          waiting: expect.arrayContaining([
            expect.objectContaining({ reason: "tool_capacity" }),
            expect.objectContaining({ reason: "computer_capacity" }),
            expect.objectContaining({
              reason: "capabilities",
              details: expect.objectContaining({ category: "revocation" }),
            }),
          ]),
        }),
      }),
    });
    const _draftType: CoordinationDraft = c4Execution;
    const _summaryType: CoordinationSummary = {
      id: "draft-1",
      revision: 1,
      updatedAt: "2026-12-13T08:00:00Z",
      title: "排产计划",
    };
    const _issueType: CoordinationIssue = { code: "invalid", path: "nodes[0]", message: "bad" };
    const _ticketType: CoordinationTicketSource = {
      id: "t-1",
      updatedAt: "2026-12-13T08:00:00Z",
      ref: "FO-1",
      title: "主工单",
      description: null,
      planId: null,
      triage: false,
    };
    const _deliveryType: CoordinationDelivery = {
      revision: 1,
      version: 1,
      versions: [1],
      status: "blocked",
      deliverables: ["库存单"],
      sources: [],
      conflicts: [],
      merged: [],
    };
    const _amendedType: AmendedCoordinationDraft = {
      ..._draftType,
      amendment: {
        revision: 2,
        planVersion: 1,
        factVersion: 1,
        changedKeys: ["stock"],
        direct: ["stock"],
        affected: ["stock"],
        newlyReady: [],
      },
    };
    expect(listSchema["~standard"].validate([_summaryType])).toMatchObject({
      value: [_summaryType],
    });
    expect(validateSchema["~standard"].validate([_issueType])).toMatchObject({
      value: [_issueType],
    });
    expect(ticketSchema["~standard"].validate(_ticketType)).toMatchObject({ value: _ticketType });
    expect(deliverySchema["~standard"].validate(_deliveryType)).toMatchObject({
      value: _deliveryType,
    });
    expect(amendSchema["~standard"].validate(_amendedType)).toMatchObject({
      value: expect.objectContaining({ amendment: _amendedType.amendment }),
    });
  });
});
