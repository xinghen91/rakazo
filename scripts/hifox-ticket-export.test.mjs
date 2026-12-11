import assert from "node:assert/strict";
import { test } from "node:test";
import {
  archiveConversation,
  exportTicketLinks,
  exportWorkflows,
  portableConversation,
  toImportTicket,
} from "./hifox-ticket-export.mjs";

const task = {
  id: "sample-task-id",
  identifier: "DEMO-1X",
  title: "Prepare a meeting room",
  description: "Book a room and check the projector.",
  status: { category: "completed" },
  priority: "medium",
  createdAt: "2026-12-09T08:30:00+08:00",
  statusChangedAt: "2026-12-10T09:30:00+08:00",
  assignees: [{ id: "source-assignee" }],
  attachments: [{ downloadUrl: "https://example.invalid/download?token=example" }],
};

test("maps a completed source task and leaves executable settings and attachments out", () => {
  assert.deepEqual(toImportTicket(task), {
    sourceKey: "hifox:sample-task-id",
    sourceRef: "DEMO-1X",
    title: "Prepare a meeting room",
    description: "Book a room and check the projector.",
    status: "done",
    priority: "normal",
    createdAt: "2026-12-09T00:30:00.000Z",
    completedAt: "2026-12-10T01:30:00.000Z",
  });
});

test("converts open and canceled state without inventing a completion date", () => {
  assert.equal(toImportTicket({ ...task, status: { category: "started" } }).status, "doing");
  assert.equal(toImportTicket({ ...task, status: { category: "started" } }).completedAt, null);
  assert.equal(toImportTicket({ ...task, status: { category: "canceled" } }).status, "closed");
});

test("rejects unmapped records and values the database cannot store", () => {
  assert.throws(() => toImportTicket({ ...task, status: { category: "custom" } }), /Unmapped/);
  assert.throws(() => toImportTicket({ ...task, description: "invalid\u0000text" }), /represented/);
});

test("maps parent and inward blocking links without duplicating mirrored relations", () => {
  const { links, omitted } = exportTicketLinks([
    { id: "a", relations: [{ type: "blocks", relatedTask: { id: "b" } }] },
    {
      id: "b",
      parentTaskId: "a",
      relations: [
        { type: "is_blocked_by", relatedTask: { id: "a" } },
        { type: "relates_to", relatedTask: { id: "outside" } },
      ],
    },
  ]);
  assert.deepEqual(links, [
    { fromKey: "hifox:a", toKey: "hifox:b", kind: "blocks" },
    { fromKey: "hifox:b", toKey: "hifox:a", kind: "parent" },
  ]);
  assert.equal(omitted, 1);
});

test("preserves triage snooze time and leaves it independent of ticket state", () => {
  const ticket = toImportTicket({
    ...task,
    status: { category: "triage" },
    triageSnoozedUntil: "2026-12-12T09:00:00+08:00",
  });
  assert.equal(ticket.status, "todo");
  assert.equal(ticket.triagePending, true);
  assert.equal(ticket.triageSnoozedUntil, "2026-12-12T01:00:00.000Z");
});

test("archives visible conversation text in order without remote attachment URLs", () => {
  const archive = archiveConversation({ ...task, chatSessionId: "sample-session" }, [
    {
      kind: "text",
      role: "assistant",
      createdAt: "2026-12-09T03:00:00.000Z",
      content: "Result [report](https://example.invalid/file?token=123)",
    },
    {
      kind: "text",
      role: "user",
      createdAt: "2026-12-09T02:00:00.000Z",
      content: "Please start",
    },
    { kind: "trace", content: "Private trace" },
  ]);
  const text = Buffer.from(archive.contentBase64, "base64").toString();
  assert.ok(text.indexOf("Please start") < text.indexOf("Result report"));
  assert.ok(!text.includes("example.invalid"));
  assert.ok(!text.includes("Private trace"));
});

test("exports an attached transcript without source download URLs or a mismatched task", () => {
  const source = { ...task, chatSessionId: "sample-session" };
  const metadata = { id: "sample-session", taskId: source.id, title: "A new transcript" };
  const messages = [
    {
      kind: "text",
      role: "assistant",
      createdAt: "2026-12-09T03:00:00.000Z",
      content: "[Open report](https://example.invalid/file?token=example)",
      attachments: [{ filename: "report.txt", downloadUrl: "https://example.invalid/secret" }],
    },
  ];
  assert.deepEqual(portableConversation(source, metadata, messages), {
    sourceKey: "hifox:conversation:sample-session",
    title: "A new transcript",
    messages: [
      {
        role: "assistant",
        at: "2026-12-09T03:00:00.000Z",
        text: "Open report",
        attachmentNames: ["report.txt"],
      },
    ],
  });
  assert.throws(() => portableConversation(source, { ...metadata, taskId: "different" }, messages));
});

test("preserves observed source types and stages without inventing unobserved field values", () => {
  const type = { id: "sample-type", name: "Work" };
  const tasks = [
    { ...task, type, status: { id: "finished", name: "Verified", category: "completed" } },
    { ...task, type, status: { id: "planned", name: "To do", category: "unstarted" } },
  ];
  const tickets = tasks.map(toImportTicket);
  const workflows = exportWorkflows(tasks, tickets);
  assert.equal(workflows.length, 1);
  assert.equal(workflows[0].settings.defaultStage, "hifox:stage:planned");
  assert.deepEqual(workflows[0].settings.fields, []);
  assert.deepEqual(workflows[0].settings.stages, [
    { key: "hifox:stage:finished", name: "Verified", category: "done" },
    { key: "hifox:stage:planned", name: "To do", category: "todo" },
  ]);
  assert.deepEqual(tickets[0].workflow, {
    sourceKey: "hifox:type:sample-type",
    stageKey: "hifox:stage:finished",
  });
});
