import type { PrismaClient } from "@rakazo/db";
import { expect, it, vi } from "vitest";
import { wakeTicketAssignee } from "./ticket-wake.js";

it("keeps a private bot's board assignment outside both its shared and member chats", async () => {
  const bot = {
    id: "bot-1",
    userId: "owner",
    conversationMode: "private",
    thread: { id: "shared-thread" },
  };
  const tx = {
    $queryRaw: vi.fn(),
    thread: { create: vi.fn(async () => ({ id: "ticket-thread" })) },
    ticketConversation: { create: vi.fn() },
    ticket: {
      findFirst: async () => ({
        status: "todo",
        updatedAt: new Date(0),
        number: 1,
        board: { ticketPrefix: "T" },
      }),
    },
    bot: { findFirst: async () => bot },
    user: { findUnique: async () => ({ labs: ["board"] }) },
    task: { create: vi.fn().mockResolvedValue({ id: "task-1" }) },
    run: { create: vi.fn().mockResolvedValue({ id: "run-1" }), findFirst: vi.fn() },
  };
  const prisma = {
    $transaction: (fn: (client: typeof tx) => Promise<unknown>) => fn(tx),
  } as unknown as PrismaClient;

  await wakeTicketAssignee(
    { prisma, jobs: { enqueue: vi.fn() } as never },
    { spaceId: "space-1", ticketId: "ticket-1", botId: bot.id },
  );

  expect(tx.thread.create).toHaveBeenCalledWith({
    data: { spaceId: "space-1", ticketId: "ticket-1", helperBotId: bot.id, userId: bot.userId },
    select: { id: true },
  });
  expect(tx.ticketConversation.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: { spaceId: "space-1", ticketId: "ticket-1", threadId: "ticket-thread" },
    }),
  );
  expect(tx.task.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ threadId: "ticket-thread", botId: bot.id }),
    }),
  );
  expect(tx.run.create).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ threadId: "ticket-thread", taskId: "task-1" }),
    }),
  );
});
