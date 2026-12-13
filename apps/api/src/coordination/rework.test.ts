import { RUN_TURN_CHECKPOINT_KIND } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import type { Progress } from "./execution.js";
import {
  assessRework,
  assessReworkEffects,
  currentAssignments,
  isCurrentAssignment,
} from "./rework.js";

describe("external actions in a previous round", () => {
  const local = [
    { kind: RUN_TURN_CHECKPOINT_KIND, status: RUN_TURN_CHECKPOINT_KIND },
    { kind: "ticket_get", status: "completed" },
    { kind: "ticket_list", status: "completed" },
    { kind: "ticket_comment", status: "completed" },
    { kind: "ticket_update", status: "completed" },
  ];
  it("permits a checkpoint and local ticket evidence", () => {
    expect(assessReworkEffects(local)).toBeNull();
  });

  it.each([
    ["intended", "blocked", "approval"],
    ["approved", "blocked", "approval"],
    ["denied", "blocked", "approval_rejected"],
    ["executing", "manual", "verify_effects"],
    ["uncertain", "manual", "verify_effects"],
    ["completed", "manual", "verify_effects"],
    ["needs_confirmation", "manual", "verify_effects"],
  ])(
    "does not treat a correction as permission to repeat an %s send",
    (status, outcome, reason) => {
      expect(assessReworkEffects([...local, { kind: "send_email", status }])).toMatchObject({
        status: outcome,
        reason,
      });
    },
  );
});

describe("coordination business rounds", () => {
  const item = {
    nodeKey: "stock",
    round: 1,
    runId: "r1",
    botId: "bot",
    taskId: "t1",
    ticketId: "first",
    threadId: "th1",
    ref: "P-1",
  };
  const second = {
    ...item,
    round: 2,
    runId: "r2",
    taskId: "t2",
    ticketId: "second",
    threadId: "th2",
    ref: "P-2",
  };
  const log: Progress = { history: [], waiting: [], assignments: [item, second] };

  it("requires both the current round and its run even if a callback carries the right node", () => {
    expect(isCurrentAssignment(log, item)).toBe(false);
    expect(isCurrentAssignment(log, { ...second, runId: item.runId })).toBe(false);
    expect(isCurrentAssignment(log, { ...item, runId: second.runId })).toBe(false);
    expect(isCurrentAssignment(log, second)).toBe(true);
    expect(currentAssignments(log)).toEqual([second]);
    expect(log.assignments).toEqual([item, second]);
  });

  it.each([
    [second, item],
    [item, item],
    [item, { ...second, runId: item.runId }],
    [item, { ...second, round: 3 }],
  ])("refuses ambiguous or incomplete history", (first, next) => {
    expect(() => currentAssignments({ ...log, assignments: [first, next] })).toThrow();
  });

  it.each([
    ["waiting_input", "waiting_input"],
    ["waiting_takeover", "waiting_takeover"],
    ["queued", "running"],
    ["leased", "running"],
    ["running", "running"],
    ["cancelled", "canceled"],
    [null, "missing"],
  ] as const)("never reopens %s from an older rejection", (status, expected) => {
    expect(assessRework({ status, evidence: undefined, review: "rejected" })).toBe(expected);
  });

  it("distinguishes a changed report from a lost one or a report still awaiting review", () => {
    const evidence = { text: "Updated", version: "b".repeat(64) };
    const done = { status: "completed", evidence, review: undefined } as const;
    expect(assessRework(done)).toBe("review");
    expect(assessRework({ ...done, review: "accepted" })).toBe("accepted");
    expect(assessRework({ ...done, review: "stale" })).toBe("stale");
    expect(assessRework({ ...done, review: "stale", evidence: undefined })).toBe(
      "missing_evidence",
    );
  });
});
