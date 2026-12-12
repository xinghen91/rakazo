import * as z from "zod";
import { Id } from "../ids.js";
import { SUPPORTED_CN_IM_PROVIDERS } from "./marketplace-catalog.js";

export const CnImProviderSchema = z.enum(SUPPORTED_CN_IM_PROVIDERS);

export const CnImChannelSchema = z.object({
  id: Id,
  spaceId: Id,
  provider: CnImProviderSchema,
  name: z.string(),
  enabled: z.boolean(),
  webhookUrl: z.string().nullable(),
  appId: z.string().nullable(),
  corpId: z.string().nullable(),
  agentId: z.string().nullable(),
  hasSecret: z.boolean(),
  receiveInbound: z.boolean(),
  notifyEvents: z.array(z.string()),
  lastTestedAt: z.string().nullable(),
  lastStatus: z.enum(["connected", "untested", "error"]),
  lastError: z.string().nullable(),
  updatedAt: z.string(),
});
export type CnImChannel = z.infer<typeof CnImChannelSchema>;

export const SaveCnImChannelInputSchema = z.object({
  id: Id.optional(),
  provider: CnImProviderSchema,
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean().default(true),
  webhookUrl: z.string().trim().url().max(600).nullable().optional(),
  appId: z.string().trim().max(160).nullable().optional(),
  corpId: z.string().trim().max(160).nullable().optional(),
  agentId: z.string().trim().max(160).nullable().optional(),
  secret: z.string().trim().max(400).optional(),
  receiveInbound: z.boolean().default(true),
  notifyEvents: z
    .array(z.string().trim().min(1).max(60))
    .max(16)
    .default(["assigned", "mentioned", "agent_blocked"]),
});
export type SaveCnImChannelInput = z.infer<typeof SaveCnImChannelInputSchema>;

export const TestCnImChannelResultSchema = z.object({
  ok: z.boolean(),
  provider: CnImProviderSchema,
  message: z.string(),
  testedAt: z.string(),
});
export type TestCnImChannelResult = z.infer<typeof TestCnImChannelResultSchema>;
