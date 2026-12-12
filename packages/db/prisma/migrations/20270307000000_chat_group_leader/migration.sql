BEGIN;

-- 旧版本仍可省略这两列。应用回退时保留列和选择记录。
-- 不关联 Bot 或成员外键，避免成员移除时清空原队长 ID 或阻止移除。
ALTER TABLE "chat_groups"
  ADD COLUMN "leaderBotId" TEXT,
  ADD COLUMN "leaderConfirmed" BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT "chat_groups_confirmed_leader_check"
    CHECK (NOT "leaderConfirmed" OR "leaderBotId" IS NOT NULL);

-- 仅在升级时沿用原派工顺序。无有效成员的小队保持空值，不改变确认状态或更新时间。
WITH candidates AS (
  SELECT DISTINCT ON (m."groupId") m."groupId", m."botId"
  FROM "chat_group_members" m
  JOIN "chat_groups" g ON g.id = m."groupId"
  JOIN "bots" b ON b.id = m."botId" AND b."spaceId" = g."spaceId"
  WHERE g."archivedAt" IS NULL AND b."archivedAt" IS NULL
  ORDER BY m."groupId", m."createdAt", m."botId"
)
UPDATE "chat_groups" g
SET "leaderBotId" = c."botId"
FROM candidates c
WHERE g.id = c."groupId" AND g."leaderBotId" IS NULL;

COMMIT;
