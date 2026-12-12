-- Per-Agent bound skill names (links bots to space-installed and marketplace AgentSkill entries)
ALTER TABLE "bots"
  ADD COLUMN IF NOT EXISTS "boundSkillNames" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
