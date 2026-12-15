import type {
  Actor,
  CreateGroupInput,
  Group,
  GroupMember,
  SpaceGroup,
  UpdateGroupInput,
} from "@rakazo/contracts";
import { GROUP_MEMBER_MAX, GROUP_MEMBER_MIN, resolveBotAvatarSet } from "@rakazo/contracts";
import { ClientError, displayName } from "@rakazo/core";
import { deletePageShareSecrets } from "../artifacts/page-shares.js";
import {
  expireComputerExecutionLeases,
  restoreBotUnderComputerQuota,
} from "../computers/computers.js";
import type { Prisma, PrismaClient } from "../database/client.js";
import { IsolationError } from "../database/scope.js";
import { withTransactionRetry } from "../database/transaction-retry.js";
import { pageImageStorageKeys } from "../pages/page-images.js";
import { cancelRunsInTransaction, conversationRunsWhere } from "../runs/cancel-runs.js";
import { transientRunEventsWhere } from "../threads/events.js";
import { withNewestThreadMessages } from "../threads/preview-messages.js";
import {
  activeRunSelection,
  activeRunStatuses,
  previewFromBlocks,
  primaryActiveRun,
} from "../threads/thread-listing.js";
import { readStateFor, snoozedUntilFor, unreadFor } from "../threads/thread-reads.js";
import { lockSpaceForContentCreation } from "./spaces.js";

type GroupRecord = {
  id: string;
  spaceId: string;
  userId: string;
  name: string;
  description: string;
  instructions: string;
  sharedTaskDirectory: boolean;
  leaderBotId: string | null;
  leaderConfirmed: boolean;
  pinned: boolean;
  sectionId: string | null;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  thread: {
    id: string;
    reads: Array<{ unread: boolean; snoozedUntil: Date | null }>;
    messages: Array<{ blocks: unknown }>;
  } | null;
  members: Array<{
    bot: {
      id: string;
      spaceId: string;
      archivedAt: Date | null;
      name: string;
      color: string;
      avatarSet?: string;
      runs: Array<{ status: string }>;
    } | null;
  }>;
};

type SpaceGroupRecord = Pick<
  GroupRecord,
  | "id"
  | "spaceId"
  | "name"
  | "pinned"
  | "sectionId"
  | "updatedAt"
  | "members"
  | "leaderBotId"
  | "leaderConfirmed"
> & {
  thread: {
    reads: Array<{ unread: boolean; snoozedUntil: Date | null }>;
    messages: Array<{ blocks: unknown }>;
  } | null;
};

// Prisma loads a member's bot in a second query, so a bot deleted between the two reads comes back null.
function presentMembers<T extends { bot: object | null }>(members: T[]) {
  return members.filter((member): member is T & { bot: NonNullable<T["bot"]> } => !!member.bot);
}

type MemberRecord = { bot: { id: string; spaceId: string; archivedAt: Date | null } | null };

function activeMembers<T extends MemberRecord>(group: { spaceId: string; members: T[] }) {
  return presentMembers(group.members).filter(
    ({ bot }) => bot.spaceId === group.spaceId && bot.archivedAt === null,
  );
}

// 只有从未记录过队长的旧小队可沿用加入顺序。已失效的选择不能让下一位自动接任。
function groupLeader(
  group: Pick<GroupRecord, "spaceId" | "leaderBotId" | "leaderConfirmed"> & {
    archivedAt?: Date | null;
    members: MemberRecord[];
  },
) {
  const active = group.archivedAt ? [] : activeMembers(group);
  const leaderBotId =
    group.leaderBotId === null && !group.leaderConfirmed
      ? (active[0]?.bot.id ?? null)
      : (active.find(({ bot }) => bot.id === group.leaderBotId)?.bot.id ?? null);
  return { leaderBotId, leaderConfirmed: leaderBotId !== null && group.leaderConfirmed };
}

function mapGroupMembers(group: Pick<GroupRecord, "spaceId" | "members">): GroupMember[] {
  return presentMembers(group.members)
    .filter(({ bot }) => bot.spaceId === group.spaceId)
    .map(({ bot }) => ({
      botId: bot.id,
      name: bot.name,
      color: bot.color,
      avatarSet: resolveBotAvatarSet(bot.avatarSet),
      status: primaryActiveRun(bot.runs)?.status ?? "idle",
    }));
}

function mapGroup(group: GroupRecord): Group {
  if (!group.thread) throw new IsolationError("Group is missing its thread");
  const preview = previewFromBlocks(group.thread.messages[0]?.blocks);
  return {
    id: group.id,
    spaceId: group.spaceId,
    name: group.name,
    description: group.description,
    instructions: group.instructions,
    sharedTaskDirectory: group.sharedTaskDirectory,
    pinned: group.pinned,
    sectionId: group.sectionId,
    archivedAt: group.archivedAt?.toISOString() ?? null,
    members: mapGroupMembers(group),
    ...groupLeader(group),
    threadId: group.thread.id,
    preview,
    unread: unreadFor(group.thread),
    snoozedUntil: snoozedUntilFor(group.thread),
    updatedAt: group.updatedAt.toISOString(),
    createdAt: group.createdAt.toISOString(),
  };
}

function mapSpaceGroup(group: SpaceGroupRecord): SpaceGroup {
  if (!group.thread) throw new IsolationError("Group is missing its thread");
  return {
    id: group.id,
    spaceId: group.spaceId,
    name: group.name,
    pinned: group.pinned,
    sectionId: group.sectionId,
    members: mapGroupMembers(group),
    ...groupLeader(group),
    preview: previewFromBlocks(group.thread.messages[0]?.blocks),
    unread: unreadFor(group.thread),
    snoozedUntil: snoozedUntilFor(group.thread),
    updatedAt: group.updatedAt.toISOString(),
  };
}

function hasMinimumActiveMembers(members: Array<{ bot: object | null }>) {
  return presentMembers(members).length >= GROUP_MEMBER_MIN;
}

const RESTRICTED_BOT_GROUP_ERROR = "Bots with restricted access cannot be added to group chats.";

function distinctMembers(botIds: string[]) {
  const unique = [...new Set(botIds)];
  if (unique.length < GROUP_MEMBER_MIN || unique.length > GROUP_MEMBER_MAX) {
    throw new IsolationError(
      `Groups require ${GROUP_MEMBER_MIN} to ${GROUP_MEMBER_MAX} distinct bots`,
    );
  }
  return unique;
}

// 按固定顺序加共享锁，直到成员和队长一起提交，避免校验后并发归档或删除。
async function lockActiveBots(tx: Prisma.TransactionClient, spaceId: string, ids: string[]) {
  const bots = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM bots
    WHERE "spaceId" = ${spaceId} AND id = ANY(${ids}::text[]) AND "archivedAt" IS NULL
    ORDER BY id FOR SHARE
  `;
  if (bots.length !== ids.length) throw new IsolationError();
}

function checkLeader(botIds: string[], leaderBotId?: string) {
  if (leaderBotId !== undefined && !botIds.includes(leaderBotId))
    throw new ClientError("BAD_REQUEST", "请选择小队内可用的成员担任队长。");
}

async function requireLeaderEditor(tx: Prisma.TransactionClient, actor: Actor, creatorId: string) {
  if (creatorId === actor.userId) return;
  // space-members 也复用本模块的运行清理逻辑，延迟加载以避免循环初始化。
  const { isSpaceOwner } = await import("./space-members.js");
  if (!(await isSpaceOwner(tx, actor)))
    throw new ClientError("FORBIDDEN", "只有小队创建者或空间所有者可以更换或确认队长。");
}

/**
 * Locks every candidate bot row in stable id order inside the group mutation transaction
 * so concurrent `setBotAccess(..., { access: "selected" })` and group edits cannot race.
 */
async function lockAndRevalidateGroupBots(
  tx: Prisma.TransactionClient,
  actor: Actor,
  botIds: string[],
): Promise<void> {
  const sorted = [...new Set(botIds)].sort();
  if (sorted.length === 0) return;
  const rows = await tx.$queryRaw<Array<{ id: string; access: string }>>`
    SELECT id, "access" FROM bots
    WHERE id = ANY(${sorted}::text[])
      AND "spaceId" = ${actor.spaceId}
      AND "archivedAt" IS NULL
    ORDER BY id ASC
    FOR UPDATE
  `;
  if (rows.length !== sorted.length) throw new IsolationError();
  if (rows.some((row) => row.access === "selected")) {
    throw new ClientError("CONFLICT", RESTRICTED_BOT_GROUP_ERROR);
  }
}

/**
 * Members enter a group in the order the caller lists them, and a group send without a
 * mention wakes the first one. `createMany` stamps every row with the transaction's
 * timestamp, so ties would come back in whatever order Postgres happens to return them:
 * one millisecond per member keeps the caller's order authoritative.
 */
function memberRowsInOrder(groupId: string, botIds: string[], base = Date.now()) {
  return botIds.map((botId, index) => ({
    groupId,
    botId,
    createdAt: new Date(base + index),
  }));
}

const groupMemberOrder = [{ createdAt: "asc" as const }, { botId: "asc" as const }];

const groupMembersInclude = {
  where: { bot: { archivedAt: null } },
  include: {
    bot: {
      select: {
        id: true,
        spaceId: true,
        archivedAt: true,
        name: true,
        color: true,
        avatarSet: true,
        runs: activeRunSelection,
      },
    },
  },
  orderBy: groupMemberOrder,
} as const;

/** A group as `userId` sees it: their own read state. */
function groupInclude(userId: string) {
  return {
    thread: { include: { reads: readStateFor(userId) } },
    members: groupMembersInclude,
  } as const;
}

// Every member, archived bots included, so a group that can't be opened still names its bots.
function archivedGroupInclude(userId: string) {
  return {
    thread: groupInclude(userId).thread,
    members: {
      include: groupMembersInclude.include,
      orderBy: groupMemberOrder,
    },
  } as const;
}

const groupTargetInclude = {
  thread: { select: { id: true } },
  members: {
    where: { bot: { archivedAt: null } },
    include: {
      bot: {
        select: {
          id: true,
          spaceId: true,
          archivedAt: true,
          name: true,
          color: true,
          avatarSet: true,
        },
      },
    },
    orderBy: groupMemberOrder,
  },
} as const;

export type RunTeardownTarget = {
  id: string;
  homeKey: string;
  kind: string;
  providerRef: string | null;
  botId: string;
  runId: string;
  fence: number;
};

/** `expiresAfter` keeps leases newer than that instant. Resume passes the cleanup epoch. */
export async function snapshotRunTeardownTargets(
  tx: Prisma.TransactionClient,
  runIds: string[],
  expiresAfter?: Date,
): Promise<{ leasedRunIds: string[]; targets: RunTeardownTarget[] }> {
  if (runIds.length === 0) return { leasedRunIds: [], targets: [] };
  const leases = await tx.computerExecutionLease.findMany({
    where: {
      runId: { in: runIds },
      ...(expiresAfter ? { expiresAt: { gt: expiresAfter } } : {}),
    },
    select: { computerId: true, botId: true, runId: true, fence: true },
  });
  const leasedRunIds = [...new Set(leases.map((lease) => lease.runId))];
  if (leases.length === 0) return { leasedRunIds, targets: [] };

  const computers = await tx.computer.findMany({
    where: { id: { in: [...new Set(leases.map((lease) => lease.computerId))] } },
    select: { id: true, homeKey: true, kind: true, providerRef: true },
  });
  const computerById = new Map(computers.map((computer) => [computer.id, computer]));
  const targets: RunTeardownTarget[] = [];
  const seen = new Set<string>();
  const addTarget = (computerId: string, botId: string, runId: string, fence: number) => {
    const computer = computerById.get(computerId);
    if (!computer || seen.has(`${computerId}:${runId}`)) return;
    seen.add(`${computerId}:${runId}`);
    const { id, homeKey, kind, providerRef } = computer;
    targets.push({ id, homeKey, kind, providerRef, botId, runId, fence });
  };
  for (const lease of leases) addTarget(lease.computerId, lease.botId, lease.runId, lease.fence);
  return { leasedRunIds, targets };
}

async function resumeArchivedGroupTeardown(tx: Prisma.TransactionClient, threadId: string) {
  const cancelled = await tx.run.findMany({
    where: { ...conversationRunsWhere(threadId), status: "cancelled" },
    select: { id: true },
  });
  // Cleanup sets expiresAt to epoch and leaves runId. A TTL lapse is still after that.
  const { leasedRunIds, targets } = await snapshotRunTeardownTargets(
    tx,
    cancelled.map((run) => run.id),
    new Date(0),
  );
  if (leasedRunIds.length === 0) throw new IsolationError();
  return { cancelledRunIds: leasedRunIds, computers: targets };
}

/**
 * Newest message for one group's preview. A top-level `take` is sent as LIMIT;
 * the content-encryption extension decrypts the row, so this read has no `select`.
 */
async function attachNewestGroupMessage<T extends { thread: { id: string } | null }>(
  client: PrismaClient | Prisma.TransactionClient,
  group: T,
) {
  if (!group.thread) return group;
  const messages = await client.message.findMany({
    where: { threadId: group.thread.id },
    orderBy: { seq: "desc" },
    take: 1,
  });
  return { ...group, thread: { ...group.thread, messages } };
}

export function createGroupRepos(prisma: PrismaClient) {
  async function listSpaceGroupsForSpaces(
    spaceIds: string[],
    userId: string,
  ): Promise<SpaceGroup[]> {
    if (spaceIds.length === 0) return [];
    const groups = await withNewestThreadMessages(
      prisma,
      await prisma.chatGroup.findMany({
        where: {
          spaceId: { in: spaceIds },
          archivedAt: null,
        },
        select: {
          id: true,
          spaceId: true,
          name: true,
          leaderBotId: true,
          leaderConfirmed: true,
          pinned: true,
          sectionId: true,
          updatedAt: true,
          thread: { select: { id: true, reads: readStateFor(userId) } },
          members: groupMembersInclude,
        },
        orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      }),
      1,
    );
    return groups
      .filter((group) => activeMembers(group).length >= GROUP_MEMBER_MIN)
      .map((group) => mapSpaceGroup(group));
  }

  /**
   * Archived groups, and groups left with too few active bots to open, whatever their member
   * count: this is the only list they appear in, so it's where they're restored.
   */
  async function listArchivedGroups(actor: Actor): Promise<Group[]> {
    const groups = await withNewestThreadMessages(
      prisma,
      await prisma.chatGroup.findMany({
        where: {
          spaceId: actor.spaceId,
          OR: [
            { archivedAt: { not: null } },
            { members: { some: { bot: { archivedAt: { not: null } } } } },
          ],
        },
        include: archivedGroupInclude(actor.userId),
        orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
      }),
      1,
    );
    return groups
      .filter(
        (group) => group.archivedAt !== null || activeMembers(group).length < GROUP_MEMBER_MIN,
      )
      .map((group) => mapGroup(group as GroupRecord));
  }

  return {
    async listGroups(actor: Actor, options: { archived?: boolean } = {}): Promise<Group[]> {
      if (options.archived) return listArchivedGroups(actor);
      const groups = await withNewestThreadMessages(
        prisma,
        await prisma.chatGroup.findMany({
          where: {
            spaceId: actor.spaceId,
            archivedAt: null,
          },
          include: groupInclude(actor.userId),
          orderBy: [{ pinned: "desc" }, { updatedAt: "desc" }],
        }),
        1,
      );
      return groups
        .filter((group) => activeMembers(group).length >= GROUP_MEMBER_MIN)
        .map((group) => mapGroup(group as GroupRecord));
    },

    listSpaceGroupsForSpaces,

    async getGroup(actor: Actor, groupId: string, options: { includeArchived?: boolean } = {}) {
      const group = await prisma.chatGroup.findFirst({
        where: {
          id: groupId,
          spaceId: actor.spaceId,
          ...(options.includeArchived ? {} : { archivedAt: null }),
        },
        include: groupInclude(actor.userId),
      });
      if (!group || activeMembers(group).length < GROUP_MEMBER_MIN) throw new IsolationError();
      return (await attachNewestGroupMessage(prisma, group)) as GroupRecord;
    },

    async getGroupTarget(actor: Actor, groupId: string) {
      const group = await prisma.chatGroup.findFirst({
        where: {
          id: groupId,
          spaceId: actor.spaceId,
          archivedAt: null,
        },
        include: groupTargetInclude,
      });
      if (!group) throw new IsolationError();
      const members = activeMembers(group);
      if (members.length < GROUP_MEMBER_MIN) throw new IsolationError();
      return { ...group, members, ...groupLeader(group) };
    },

    async createGroup(actor: Actor, input: CreateGroupInput): Promise<Group> {
      const botIds = distinctMembers(input.botIds);
      checkLeader(botIds, input.leaderBotId);
      const created = await prisma.$transaction(async (tx) => {
        await lockSpaceForContentCreation(tx, {
          spaceId: actor.spaceId,
          userId: actor.userId,
        });
        await lockActiveBots(tx, actor.spaceId, botIds);
        await lockAndRevalidateGroupBots(tx, actor, botIds);
        const group = await tx.chatGroup.create({
          data: {
            spaceId: actor.spaceId,
            userId: actor.userId,
            name: displayName(input.name, ""),
            leaderBotId: input.leaderBotId ?? botIds[0]!,
            leaderConfirmed: input.leaderBotId !== undefined,
          },
        });
        await tx.chatGroupMember.createMany({
          data: memberRowsInOrder(group.id, botIds),
        });
        await tx.thread.create({
          data: {
            spaceId: actor.spaceId,
            groupId: group.id,
            userId: actor.userId,
          },
        });
        const loaded = await tx.chatGroup.findFirstOrThrow({
          where: { id: group.id },
          include: groupInclude(actor.userId),
        });
        return attachNewestGroupMessage(tx, loaded);
      });
      return mapGroup(created as GroupRecord);
    },

    async updateGroup(
      actor: Actor,
      input: UpdateGroupInput,
    ): Promise<{ group: Group; cancelledRunIds: string[]; computers: RunTeardownTarget[] }> {
      const botIds = input.botIds ? distinctMembers(input.botIds) : undefined;
      const updated = await prisma.$transaction(async (tx) => {
        await lockSpaceGroup(tx, actor, input.groupId);
        const current = await tx.chatGroup.findFirst({
          where: {
            id: input.groupId,
            spaceId: actor.spaceId,
            archivedAt: null,
          },
          include: {
            members: {
              orderBy: groupMemberOrder,
              select: {
                botId: true,
                bot: { select: { id: true, spaceId: true, archivedAt: true } },
              },
            },
            thread: { select: { id: true } },
          },
        });
        if (!current?.thread) throw new IsolationError();
        if (
          input.expectedUpdatedAt !== undefined &&
          Date.parse(input.expectedUpdatedAt) !== current.updatedAt.getTime()
        ) {
          throw new ClientError("CONFLICT", "小队已变更，请刷新后重试。");
        }
        const active = activeMembers(current);
        if (botIds) await lockAndRevalidateGroupBots(tx, actor, botIds);
        if (input.expectedBotIds) {
          const expected = new Set(input.expectedBotIds);
          if (
            expected.size !== active.length ||
            active.some((member) => !expected.has(member.botId))
          ) {
            throw new IsolationError("Group members changed. Refresh and try again.");
          }
        }
        if (!botIds && active.length < GROUP_MEMBER_MIN) throw new IsolationError();
        const activeIds = active.map((member) => member.botId);
        checkLeader(botIds ?? activeIds, input.leaderBotId);
        // 替换名单前固定旧组的兼容值，移除后仍保留原 ID，不能按新顺序改派。
        const previous = current.leaderBotId ?? activeIds[0];
        const selecting =
          input.leaderBotId !== undefined &&
          (input.leaderBotId !== previous ||
            !current.leaderConfirmed ||
            !activeIds.includes(input.leaderBotId));
        const removing =
          botIds &&
          previous &&
          !botIds.includes(previous) &&
          current.members.some((member) => member.botId === previous);
        if (selecting || removing || (!previous && botIds))
          await requireLeaderEditor(tx, actor, current.userId);
        if (
          input.leaderBotId === undefined &&
          previous &&
          botIds?.includes(previous) &&
          !activeIds.includes(previous)
        )
          throw new ClientError("CONFLICT", "原队长已失效，请重新指定队长。");
        if (botIds) await lockActiveBots(tx, actor.spaceId, botIds);
        else if (input.leaderBotId !== undefined)
          await lockActiveBots(tx, actor.spaceId, [input.leaderBotId]);
        const leaderBotId = input.leaderBotId ?? previous ?? botIds?.[0];
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${current.thread.id} FOR UPDATE`;
        const removedBotIds = botIds
          ? current.members.map((member) => member.botId).filter((id) => !botIds.includes(id))
          : [];
        const activeRuns = removedBotIds.length
          ? await tx.run.findMany({
              where: {
                ...conversationRunsWhere(current.thread.id),
                botId: { in: removedBotIds },
                status: {
                  in: ["queued", "leased", "running", "waiting_input", "waiting_takeover"],
                },
              },
              select: { id: true, taskId: true, userId: true, spaceId: true },
            })
          : [];
        const runIds = (await cancelRunsInTransaction(tx, activeRuns, new Date())).map(
          (run) => run.id,
        );
        // After cancelling: its row locks keep these runs from acquiring a computer, so every
        // lease they hold is in the snapshot.
        const { targets } = await snapshotRunTeardownTargets(tx, runIds);
        if (botIds) {
          await tx.chatGroupMember.deleteMany({ where: { groupId: input.groupId } });
          await tx.chatGroupMember.createMany({
            data: memberRowsInOrder(input.groupId, botIds),
          });
        }
        await tx.chatGroup.update({
          where: { id: input.groupId },
          data: {
            updatedAt: new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1)),
            name: input.name === undefined ? undefined : displayName(input.name, ""),
            leaderBotId,
            leaderConfirmed: input.leaderBotId !== undefined || current.leaderConfirmed,
            pinned: input.pinned,
            sectionId: input.sectionId,
            description: input.description,
            instructions: input.instructions,
            sharedTaskDirectory: input.sharedTaskDirectory,
          },
        });
        const loaded = await tx.chatGroup.findFirstOrThrow({
          where: { id: input.groupId },
          include: groupInclude(actor.userId),
        });
        return {
          group: await attachNewestGroupMessage(tx, loaded),
          cancelledRunIds: runIds,
          computers: targets,
        };
      });
      if (!updated.group.thread) throw new IsolationError();
      return {
        group: mapGroup(updated.group as GroupRecord),
        cancelledRunIds: updated.cancelledRunIds,
        computers: updated.computers,
      };
    },

    async archiveGroup(actor: Actor, groupId: string) {
      return prisma.$transaction(async (tx) => {
        await lockSpaceGroup(tx, actor, groupId);
        const current = await tx.chatGroup.findFirst({
          where: {
            id: groupId,
            spaceId: actor.spaceId,
          },
          select: { archivedAt: true, thread: { select: { id: true } } },
        });
        if (!current?.thread) throw new IsolationError();
        await tx.$queryRaw`SELECT id FROM threads WHERE id = ${current.thread.id} FOR UPDATE`;
        if (current.archivedAt) return resumeArchivedGroupTeardown(tx, current.thread.id);

        const activeRuns = await tx.run.findMany({
          where: {
            ...conversationRunsWhere(current.thread.id),
            status: { in: activeRunStatuses },
          },
          select: { id: true, taskId: true, userId: true, spaceId: true },
        });
        const now = new Date();
        const runIds = (await cancelRunsInTransaction(tx, activeRuns, now)).map((run) => run.id);
        if (runIds.length) {
          await tx.event.deleteMany({
            where: { ...transientRunEventsWhere(), runId: { in: runIds } },
          });
        }
        // Snapshot after cancelling, before commit: the run row locks keep these runs from
        // acquiring a computer, and an expired lease not yet reclaimed still names a screen.
        const { targets } = await snapshotRunTeardownTargets(tx, runIds);

        await tx.chatGroup.update({
          where: { id: groupId },
          data: { archivedAt: now, pinned: false },
        });

        return { cancelledRunIds: runIds, computers: targets };
      });
    },

    /** After teardown: expire the cancelled runs' leases. */
    async releaseArchivedRunLeases(runIds: string[]) {
      if (runIds.length === 0) return;
      await expireComputerExecutionLeases(prisma, { runId: { in: runIds } });
    },

    /**
     * A group needs its bots to open, so its archived bots come back with it, each within its
     * computer's quota and all in one transaction: one that doesn't fit leaves everything archived.
     */
    async restoreGroup(actor: Actor, groupId: string) {
      await withTransactionRetry(() =>
        prisma.$transaction(async (tx) => {
          await lockSpaceGroup(tx, actor, groupId);
          const archived = await tx.chatGroupMember.findMany({
            where: { groupId, bot: { archivedAt: { not: null } } },
            select: {
              bot: { select: { id: true, computer: { select: { id: true, userId: true } } } },
            },
            orderBy: groupMemberOrder,
          });
          for (const { bot } of archived) {
            // The limit is the computer's owner's: a shared Team Computer is the space owner's.
            if (bot.computer) {
              await restoreBotUnderComputerQuota(tx, {
                userId: bot.computer.userId,
                botId: bot.id,
                computerId: bot.computer.id,
              });
            } else {
              await tx.bot.update({ where: { id: bot.id }, data: { archivedAt: null } });
            }
          }
          await tx.chatGroup.update({ where: { id: groupId }, data: { archivedAt: null } });
        }),
      );
    },

    async removeGroup(actor: Actor, groupId: string) {
      return prisma.$transaction(async (tx) => {
        await lockSpaceGroup(tx, actor, groupId);
        // Wait out the thread's writers before taking the group row exclusively: their
        // foreign-key share on the group would otherwise wait on this transaction.
        const thread = await tx.thread.findUnique({
          where: { groupId },
          select: { id: true, historyCompactionGeneration: true },
        });
        if (thread) {
          await tx.$queryRaw`SELECT id FROM threads WHERE id = ${thread.id} FOR UPDATE`;
        }
        // Exclusive from here, so no upload can reference the group after the snapshot below.
        await lockSpaceGroup(tx, actor, groupId, { forDelete: true });
        const group = await tx.chatGroup.findUnique({
          where: { id: groupId },
          select: {
            artifacts: { select: { storageKey: true } },
            members: { orderBy: groupMemberOrder, select: { botId: true } },
          },
        });
        const contextBotId = group?.members[0]?.botId;
        if (!contextBotId) throw new IsolationError();
        // The thread's runs cascade away with the group, but their computer leases don't:
        // cancel them first so the route can stop their work and release the leases.
        const activeRuns = thread
          ? await tx.run.findMany({
              where: {
                ...conversationRunsWhere(thread.id),
                status: { in: activeRunStatuses },
              },
              select: { id: true, taskId: true, userId: true, spaceId: true },
            })
          : [];
        const runIds = (await cancelRunsInTransaction(tx, activeRuns, new Date())).map(
          (run) => run.id,
        );
        const { targets } = await snapshotRunTeardownTargets(tx, runIds);
        const learnedBots = thread
          ? await tx.run.findMany({
              where: { threadId: thread.id },
              distinct: ["botId"],
              select: { botId: true },
            })
          : [];
        const pageShareSecrets = await deletePageShareSecrets(tx, { groupId });
        const pageImageKeys = await pageImageStorageKeys(tx, { groupId });
        await tx.chatGroup.delete({ where: { id: groupId } });
        return {
          contextBotId,
          memory: thread
            ? {
                threadId: thread.id,
                generation: thread.historyCompactionGeneration,
                botIds: [
                  ...new Set([...group.members, ...learnedBots].map((member) => member.botId)),
                ],
              }
            : undefined,
          artifactStorageKeys: [
            ...group.artifacts.map((artifact) => artifact.storageKey),
            ...pageImageKeys,
          ],
          cancelledRunIds: runIds,
          computers: targets,
          pageShareSecrets,
        };
      });
    },

    mapGroup,
  };
}

/**
 * Locks a group in the actor's space. Leadership changes have an additional permission check.
 * Serializes writers of one group. Callers lock the group before its thread, while a
 * thread writer that writes the thread row twice (message, then event counter) takes a
 * foreign-key share on the group row under its thread lock. FOR NO KEY UPDATE lets that
 * share through so the two orders cannot deadlock. Deleting the group locks its thread
 * next and only then upgrades to FOR UPDATE, which keeps new rows from referencing it.
 */
export async function lockSpaceGroup(
  prisma: Pick<Prisma.TransactionClient, "$queryRaw">,
  actor: Pick<Actor, "spaceId">,
  groupId: string,
  options: { forDelete?: boolean } = {},
) {
  const locked = options.forDelete
    ? await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM chat_groups
        WHERE id = ${groupId}
          AND "spaceId" = ${actor.spaceId}
        FOR UPDATE
      `
    : await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM chat_groups
        WHERE id = ${groupId}
          AND "spaceId" = ${actor.spaceId}
        FOR NO KEY UPDATE
      `;
  if (locked.length !== 1) throw new IsolationError();
}

export async function touchGroupUpdatedAt(
  prisma: Pick<Prisma.TransactionClient, "chatGroup">,
  groupId: string,
) {
  await prisma.chatGroup.update({
    where: { id: groupId },
    data: { updatedAt: new Date() },
  });
}
