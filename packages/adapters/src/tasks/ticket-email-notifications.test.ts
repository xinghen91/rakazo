import type { TransactionalEmailProvider } from "@rakazo/adapter-kit";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import {
  classifyTicketStatusEmailKind,
  notifyTicketLifecycleEmail,
} from "./ticket-email-notifications.js";

describe("classifyTicketStatusEmailKind", () => {
  it("classifies lifecycle statuses accurately", () => {
    expect(classifyTicketStatusEmailKind({ status: "doing" })).toBe("started");
    expect(classifyTicketStatusEmailKind({ category: "started" })).toBe("started");
    expect(classifyTicketStatusEmailKind({ stageKey: "code_review" })).toBe("review");
    expect(classifyTicketStatusEmailKind({ statusName: "待验收评审" })).toBe("review");
    expect(classifyTicketStatusEmailKind({ status: "done" })).toBe("completed");
    expect(classifyTicketStatusEmailKind({ category: "completed" })).toBe("completed");
    expect(classifyTicketStatusEmailKind({ status: "blocked" })).toBe("issue");
    expect(classifyTicketStatusEmailKind({ category: "canceled" })).toBe("issue");
    expect(classifyTicketStatusEmailKind({ status: "todo" })).toBeNull();
  });
});

describe("notifyTicketLifecycleEmail", () => {
  function buildFixture(options?: { finishPref?: boolean; helpPref?: boolean }) {
    const createdMails: unknown[] = [];
    const createdInbox: unknown[] = [];
    const createdAddresses: unknown[] = [];
    const publishSpaceChange = vi.fn(async () => {});
    const sendEmail = vi.fn(async () => {});

    const prisma = {
      $transaction: vi.fn(),
      ticket: {
        findFirst: vi.fn(async () => ({
          id: "ticket-1",
          number: 1,
          title: "[T01] 项目立项与WBS策划",
          status: "doing",
          stageKey: null,
          assigneeBotId: "bot-1234567890",
          assigneeGroupId: null,
          assigneeUserId: "user-assignee",
          createdByUserId: "user-creator",
          board: { ticketPrefix: "XDCG" },
          space: { name: "新大采购与供应商管理系统", organizationId: "org-1" },
          statusRow: { name: "进行中", category: "started" },
          assigneeBot: { id: "bot-1234567890", name: "规划智能体", userId: "user-owner" },
          assigneeGroup: null,
        })),
      },
      spaceMember: {
        findMany: vi.fn(async () => [
          {
            userId: "user-owner",
            role: "owner",
            member: { role: "owner", user: { name: "空间所有者", email: "owner@example.test" } },
          },
          {
            userId: "user-assignee",
            role: "member",
            member: { role: "member", user: { name: "任务负责人", email: "pm@example.test" } },
          },
          {
            userId: "user-other",
            role: "member",
            member: { role: "member", user: { name: "无关成员", email: "other@example.test" } },
          },
        ]),
      },
      notificationPreference: {
        findMany: vi.fn(async () => [
          {
            userId: "user-owner",
            finish: options?.finishPref ?? true,
            help: options?.helpPref ?? true,
          },
        ]),
      },
      bot: {
        findFirst: vi.fn(async () => ({ id: "bot-1234567890", name: "规划智能体" })),
      },
      botEmailAddress: {
        findUnique: vi.fn(async () => null),
        create: vi.fn(async ({ data }: { data: unknown }) => {
          createdAddresses.push(data);
          return data;
        }),
      },
      botEmailMessage: {
        create: vi.fn(async ({ data }: { data: unknown }) => {
          createdMails.push(data);
          return data;
        }),
      },
      inboxItem: {
        createMany: vi.fn(async ({ data }: { data: unknown[] }) => {
          createdInbox.push(...data);
          return { count: data.length };
        }),
      },
    } as unknown as PrismaClient;

    const email: TransactionalEmailProvider = {
      describe: () => ({
        id: "mock-email",
        kind: "email",
        contractVersion: "1",
        adapterVersion: "1",
        capabilities: { transactional: true },
      }),
      send: sendEmail,
    };

    return {
      prisma,
      email,
      publishSpaceChange,
      sendEmail,
      createdMails,
      createdInbox,
      createdAddresses,
    };
  }

  it("delivers in-app mail, inbox items, and outbound email to owner and assignee only", async () => {
    const f = buildFixture();
    await notifyTicketLifecycleEmail(
      {
        prisma: f.prisma,
        notificationEmail: f.email,
        inboundEmailDomain: "bots.example.test",
        events: { publishSpaceChange: f.publishSpaceChange },
        publicUrl: "http://127.0.0.1:8995",
      },
      {
        spaceId: "space-1",
        ticketId: "ticket-1",
        kind: "started",
        eventId: "run:run-1",
        actorBotId: "bot-1234567890",
        summary: "智能体已正式开工",
      },
    );

    expect(f.createdAddresses).toEqual([{ name: "agent-1234567890", botId: "bot-1234567890" }]);
    expect(f.createdMails).toHaveLength(1);
    expect(f.createdMails[0]).toMatchObject({
      botId: "bot-1234567890",
      key: "ticket-notify:ticket-1:started:run:run-1",
      threadId: "ticket-notify:ticket-1",
      fromAddress: "agent-1234567890@bots.example.test",
      to: ["owner@example.test", "pm@example.test"],
      subject: "[任务开工] XDCG-1 [T01] 项目立项与WBS策划",
    });
    expect(f.createdInbox).toHaveLength(2);
    expect(f.publishSpaceChange).toHaveBeenCalledWith("space-1", "mail");
    expect(f.sendEmail).toHaveBeenCalledTimes(2);
    expect(f.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@example.test",
        subject: "[任务开工] XDCG-1 [T01] 项目立项与WBS策划",
      }),
    );
  });

  it("respects user notification preferences for finish vs help alerts", async () => {
    const f = buildFixture({ finishPref: false, helpPref: true });
    await notifyTicketLifecycleEmail(
      { prisma: f.prisma, email: f.email },
      {
        spaceId: "space-1",
        ticketId: "ticket-1",
        kind: "completed",
        eventId: "run:run-2",
      },
    );
    expect(f.sendEmail).toHaveBeenCalledTimes(1);
    expect(f.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: "pm@example.test" }));

    f.sendEmail.mockClear();
    await notifyTicketLifecycleEmail(
      { prisma: f.prisma, email: f.email },
      {
        spaceId: "space-1",
        ticketId: "ticket-1",
        kind: "issue",
        eventId: "run:run-2-err",
        detail: "调用模型超时",
      },
    );
    expect(f.sendEmail).toHaveBeenCalledTimes(2);
  });
});
