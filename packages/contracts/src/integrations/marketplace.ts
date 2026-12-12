import * as z from "zod";
import { Id } from "../ids.js";
export * from "./marketplace-catalog.js";

export const MarketplaceKindSchema = z.enum(["agent", "skill"]);

export const MarketplaceAgentTemplateSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  role: z.string(),
  category: z.enum(["engineering", "product", "qa", "operations", "docs"]),
  summary: z.string(),
  systemPrompt: z.string(),
  recommendedSkills: z.array(z.string()),
  defaultConcurrency: z.number().int().min(1).max(20),
  defaultMaxRunMinutes: z.number().int().min(5).max(240),
  installed: z.boolean().default(false),
  installedBotId: Id.nullable().optional(),
});
export type MarketplaceAgentItem = z.infer<typeof MarketplaceAgentTemplateSchema>;

export const MarketplaceSkillPackSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  category: z.enum(["git", "quality", "sync", "communication", "docs"]),
  summary: z.string(),
  instructions: z.string(),
  requiredTools: z.array(z.string()),
  installed: z.boolean().default(false),
  installedSkillId: Id.nullable().optional(),
});
export type MarketplaceSkillItem = z.infer<typeof MarketplaceSkillPackSchema>;

export const MarketplaceCatalogResponseSchema = z.object({
  agents: z.array(MarketplaceAgentTemplateSchema),
  skills: z.array(MarketplaceSkillPackSchema),
});
export type MarketplaceCatalogResponse = z.infer<typeof MarketplaceCatalogResponseSchema>;

export const InstallMarketplaceAgentInputSchema = z.object({
  templateId: z.string().trim().min(1).max(80),
  customName: z.string().trim().min(1).max(80).optional(),
  installRecommendedSkills: z.boolean().default(true),
});
export type InstallMarketplaceAgentInput = z.infer<typeof InstallMarketplaceAgentInputSchema>;

export const InstallMarketplaceSkillInputSchema = z.object({
  skillId: z.string().trim().min(1).max(80),
  targetBotIds: z.array(Id).max(20).optional(),
});
export type InstallMarketplaceSkillInput = z.infer<typeof InstallMarketplaceSkillInputSchema>;

export const UninstallMarketplaceSkillInputSchema = z.object({
  skillId: z.string().trim().min(1).max(80),
});
export type UninstallMarketplaceSkillInput = z.infer<typeof UninstallMarketplaceSkillInputSchema>;

export const MarketplaceInstallResultSchema = z.object({
  ok: z.literal(true),
  kind: MarketplaceKindSchema,
  itemId: z.string(),
  installedEntityId: z.string(),
  alreadyInstalled: z.boolean().default(false),
});
export type MarketplaceInstallResult = z.infer<typeof MarketplaceInstallResultSchema>;
