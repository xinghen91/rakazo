import * as z from "zod";
import { ComputerModeSchema } from "../computers/computer.js";
import { ConversationModeSchema, Id, ReplyModeSchema, ThinkingLevelSchema } from "../ids.js";
import { TEAM_CHAT_RULES_MAX_LENGTH } from "../threads/external-conversations.js";
import { BotSettingsValuesSchema } from "../threads/message-blocks.js";
import { AGENT_SECRET_NAME_PATTERN } from "./agent-secret-name.js";
import {
  BOT_AVATAR_VALUE_MAX_LENGTH,
  BotAvatarSetSchema,
  BotAvatarValueSchema,
} from "./bot-avatar.js";
import { MemoryScopeSchema } from "./bot-memory.js";
import { DisabledBuiltinToolsSchema } from "./builtin-tools.js";

/** The spawn key of the bot a new account starts with. */
export const FIRST_BOT_SPAWN_KEY = "onboarding:first";

/**
 * Internal setting marker persisted inside `bots.disabledBuiltinTools` so pausing task
 * assignment works without a schema migration and never leaks into built-in tool names.
 */
export const BOT_TASK_ASSIGNMENT_PAUSED_FLAG = "setting:task_assignment_paused";

/**
 * Internal setting marker persisted inside `bots.disabledBuiltinTools` so each business
 * planning & design agent is persisted and surfaced in Agent settings without a schema migration.
 */
const BOT_PLANNING_ROLE_FLAG_PREFIX = "setting:business_planner:";
const BOT_PLANNING_ROLE_CLEARED_FLAG = "setting:business_planner:none";
const BOT_PLANNING_SPAWN_KEY_PREFIX = "planner:";
export const DEFAULT_PLANNING_ROLE_LABEL = "规划设计智能体";

const BotPlanningRoleSchema = z.object({
  businessKey: z.string().trim().min(1).max(60),
  businessLabel: z.string().trim().min(1).max(80),
  roleLabel: z.string().trim().min(1).max(80).default(DEFAULT_PLANNING_ROLE_LABEL),
});
type BotPlanningRole = z.infer<typeof BotPlanningRoleSchema>;

interface BusinessPlanningPreset {
  businessKey: string;
  businessLabel: string;
  roleLabel: string;
  defaultName: string;
  description: string;
  instructions: string;
  color: string;
  spawnKey: string;
}

export const BUSINESS_PLANNING_PRESETS: readonly BusinessPlanningPreset[] = [
  {
    businessKey: "software",
    businessLabel: "软件研发",
    roleLabel: DEFAULT_PLANNING_ROLE_LABEL,
    defaultName: "软件研发规划设计智能体",
    description:
      "负责软件研发业务的架构设计、接口契约规划、任务拆解、依赖编排、代码与测试验收及版本汇总交付。",
    instructions:
      "你是软件研发业务的规划设计智能体。接收需求后先提炼业务目标、系统边界、关键数据结构与接口契约，再拆解为前后端、测试与发布子任务并建立明确依赖和验收标准，监督子智能体执行并在偏差出现时给出局部返工方案。",
    color: "#2563EB",
    spawnKey: "planner:software",
  },
  {
    businessKey: "manufacturing",
    businessLabel: "制造业排产",
    roleLabel: DEFAULT_PLANNING_ROLE_LABEL,
    defaultName: "制造业排产规划设计智能体",
    description:
      "负责制造业订单排产、BOM 齐套与库存核查、工序依赖编排、缺料预警与交期审批约束规划。",
    instructions:
      "你是制造业排产业务的规划设计智能体。接收订单与工艺规则后，先核查可用库存（区分冻结库存与在库量）、BOM 单位用量与产线约束；存在缺料时触发缺料分析分支，严禁未经经理审批做出对外交期承诺。",
    color: "#D97706",
    spawnKey: "planner:manufacturing",
  },
  {
    businessKey: "service",
    businessLabel: "服务业履约",
    roleLabel: DEFAULT_PLANNING_ROLE_LABEL,
    defaultName: "服务业履约规划设计智能体",
    description:
      "负责服务业客户交付方案规划、SLA 时效与合规检查、跨岗位排班调度、异常升级与复盘汇总。",
    instructions:
      "你是服务业履约业务的规划设计智能体。接收客户诉求与服务规则后，提取服务级别协议、合规边界与所需岗位能力，拆解为接待、执行、质检与回访节点，对超时或客户风险自动升级并汇总交付报告。",
    color: "#059669",
    spawnKey: "planner:service",
  },
  {
    businessKey: "general",
    businessLabel: "通用业务",
    roleLabel: DEFAULT_PLANNING_ROLE_LABEL,
    defaultName: "通用业务规划设计智能体",
    description:
      "面向跨行业新业务的通用指挥规划智能体，从自然语言业务规则中提炼事实、设计方案、编排任务并统筹验收交付。",
    instructions:
      "你是通用业务的规划设计智能体。无需预设行业模板，直接从用户输入的业务目标、规则和参考资料中提取可检验事实、角色能力需求与交付物清单，规划并行/串行任务图并持续监督验收与最终汇总。",
    color: "#7C3AED",
    spawnKey: "planner:general",
  },
] as const;

function decodePlanningSegment(segment: string): string {
  try {
    return decodeURIComponent(segment).trim();
  } catch {
    return segment.trim();
  }
}

export function formatPlanningRoleFlag(role: BotPlanningRole): string {
  const businessKey = encodeURIComponent(role.businessKey.trim());
  const businessLabel = encodeURIComponent(role.businessLabel.trim());
  const roleLabel = encodeURIComponent((role.roleLabel || DEFAULT_PLANNING_ROLE_LABEL).trim());
  return `${BOT_PLANNING_ROLE_FLAG_PREFIX}${businessKey}:${businessLabel}:${roleLabel}`;
}

export function readPlanningRoleFlag(
  rawDisabledTools: readonly string[] | null | undefined,
  spawnKey?: string | null,
): BotPlanningRole | null {
  if (rawDisabledTools?.includes(BOT_PLANNING_ROLE_CLEARED_FLAG)) {
    return null;
  }
  const flag = rawDisabledTools?.find(
    (entry) =>
      entry.startsWith(BOT_PLANNING_ROLE_FLAG_PREFIX) && entry !== BOT_PLANNING_ROLE_CLEARED_FLAG,
  );
  if (flag) {
    const payload = flag.slice(BOT_PLANNING_ROLE_FLAG_PREFIX.length);
    const [rawKey = "", rawLabel = "", rawRole = ""] = payload.split(":");
    const businessKey = decodePlanningSegment(rawKey);
    const businessLabel = decodePlanningSegment(rawLabel) || businessKey;
    const roleLabel = decodePlanningSegment(rawRole) || DEFAULT_PLANNING_ROLE_LABEL;
    if (businessKey && businessLabel) {
      return { businessKey, businessLabel, roleLabel };
    }
  }
  if (spawnKey?.startsWith(BOT_PLANNING_SPAWN_KEY_PREFIX)) {
    const key = spawnKey.slice(BOT_PLANNING_SPAWN_KEY_PREFIX.length).trim();
    if (key) {
      const preset = BUSINESS_PLANNING_PRESETS.find((item) => item.businessKey === key);
      return {
        businessKey: key,
        businessLabel: preset?.businessLabel ?? key,
        roleLabel: preset?.roleLabel ?? DEFAULT_PLANNING_ROLE_LABEL,
      };
    }
  }
  return null;
}

export function hasTaskAssignmentPausedFlag(
  rawDisabledTools: readonly string[] | null | undefined,
): boolean {
  return Boolean(rawDisabledTools?.includes(BOT_TASK_ASSIGNMENT_PAUSED_FLAG));
}

export function applyTaskAssignmentPausedFlag(
  builtinTools: readonly string[],
  paused: boolean,
): string[] {
  const cleaned = builtinTools.filter((name) => name !== BOT_TASK_ASSIGNMENT_PAUSED_FLAG);
  return paused ? [...cleaned, BOT_TASK_ASSIGNMENT_PAUSED_FLAG] : cleaned;
}

export function applyBotInternalSettingFlags(
  builtinTools: readonly string[],
  options: {
    taskAssignmentPaused?: boolean;
    planningRole?: BotPlanningRole | null;
    spawnKey?: string | null;
  },
): string[] {
  const cleaned = builtinTools.filter(
    (name) =>
      name !== BOT_TASK_ASSIGNMENT_PAUSED_FLAG && !name.startsWith(BOT_PLANNING_ROLE_FLAG_PREFIX),
  );
  const next = [...cleaned];
  if (options.taskAssignmentPaused) {
    next.push(BOT_TASK_ASSIGNMENT_PAUSED_FLAG);
  }
  if (options.planningRole) {
    next.push(formatPlanningRoleFlag(options.planningRole));
  } else if (
    options.planningRole === null &&
    options.spawnKey?.startsWith(BOT_PLANNING_SPAWN_KEY_PREFIX)
  ) {
    next.push(BOT_PLANNING_ROLE_CLEARED_FLAG);
  }
  return next;
}

const BotTemplateOriginKindSchema = z.enum(["template", "preset", "custom"]);

const BotTemplateOriginSchema = z.object({
  kind: BotTemplateOriginKindSchema,
  templateId: z.string().optional(),
  label: z.string().optional(),
  version: z.number().int().positive().optional(),
  /** True when the bot's instructions differ from the source template snapshot. */
  customized: z.boolean().optional(),
  /** True when the template originated from a shared community template on this server. */
  community: z.boolean().optional(),
});
export type BotTemplateOrigin = z.infer<typeof BotTemplateOriginSchema>;

export const AgentSecretSchema = z.object({
  id: Id,
  name: z.string().regex(AGENT_SECRET_NAME_PATTERN),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AgentSecret = z.infer<typeof AgentSecretSchema>;

export const AgentSecretInputSchema = z.object({
  name: z.string().trim().regex(AGENT_SECRET_NAME_PATTERN),
  value: z.string().min(1).max(16_384),
});

const BotAccessSchema = z.enum(["space", "selected"]);
export type BotAccess = z.infer<typeof BotAccessSchema>;

const BotMemberRoleSchema = z.enum(["editor", "user"]);
export type BotMemberRole = z.infer<typeof BotMemberRoleSchema>;

const BotRestrictReasonSchema = z.enum(["in_group_chat", "team_computer"]);
export type BotRestrictReason = z.infer<typeof BotRestrictReasonSchema>;

const BotAccessPersonSchema = z.object({
  userId: Id,
  name: z.string(),
  email: z.string(),
  image: z.string().nullable().optional(),
});

const BotAccessMemberSchema = BotAccessPersonSchema.extend({
  role: BotMemberRoleSchema,
});

const BotAccessOwnerSchema = BotAccessPersonSchema.extend({
  isBotOwner: z.boolean(),
  isSpaceOwner: z.boolean(),
});

export const BotAccessDetailsSchema = z.object({
  botId: Id,
  access: BotAccessSchema,
  spaceRole: BotMemberRoleSchema,
  members: z.array(BotAccessMemberSchema),
  owners: z.array(BotAccessOwnerSchema),
  spaceMembers: z.array(BotAccessPersonSchema),
  canRestrictReason: BotRestrictReasonSchema.nullable(),
  updatedAt: z.string(),
});
export type BotAccessDetails = z.infer<typeof BotAccessDetailsSchema>;

export const SetBotAccessInput = z.object({
  botId: Id,
  access: BotAccessSchema,
  spaceRole: BotMemberRoleSchema.optional(),
  members: z
    .array(
      z.object({
        userId: Id,
        role: BotMemberRoleSchema,
      }),
    )
    .optional(),
  expectedUpdatedAt: z.string().optional(),
});
export type SetBotAccessInput = z.infer<typeof SetBotAccessInput>;

export const InstructionVersionSchema = z.object({
  id: Id,
  instructions: z.string(),
  reason: z.string(),
  createdAt: z.string(),
});

export const BotSchema = z.object({
  meetingsEnabled: z.boolean().optional(),
  id: Id,
  spaceId: Id,
  /** The member who made the bot; only they can share it as a template. */
  ownerId: Id.optional(),
  name: z.string(),
  /** Always empty; installed mobile apps still read it. */
  title: z.string(),
  description: z.string(),
  instructions: z.string(),
  instructionHistory: z.array(InstructionVersionSchema).optional(),
  color: z.string(),
  avatarSet: BotAvatarSetSchema.optional(),
  avatarSetPinned: z.boolean().optional(),
  defaultAvatarSet: BotAvatarSetSchema.optional(),
  notifyOnFinish: z.boolean(),
  pinned: z.boolean(),
  sectionId: Id.nullable(),
  archivedAt: z.string().nullable(),
  unread: z.boolean(),
  /** Hidden from the viewer's chat list until then; past, the chat has just woken. */
  snoozedUntil: z.string().nullable().optional(),
  parentBotId: Id.nullable(),
  memoryScope: MemoryScopeSchema.nullable(),
  threadId: Id,
  preview: z.string(),
  status: z.string(),
  threadStatus: z.string().optional(),
  runErrorId: Id.nullable().default(null),
  computerMode: ComputerModeSchema,
  updatedAt: z.string(),
  createdAt: z.string(),
  voiceId: z.string().nullable(),
  autoSpeak: z.boolean(),
  modelProvider: z.string().nullable(),
  modelId: z.string().nullable(),
  /** The connection the model runs on, when its owner picked one. */
  modelCredentialId: Id.nullable().optional(),
  thinkingLevel: ThinkingLevelSchema.nullable(),
  teamChatAmbientEnabled: z.boolean(),
  teamChatRules: z.string(),
  crossSpaceCommunication: z.boolean().optional(),
  dailyCheckIns: z.boolean().optional(),
  fleetManagement: z.boolean().default(true),
  replyMode: ReplyModeSchema.default("chat"),
  conversationMode: ConversationModeSchema.default("shared"),
  /** "space": every Space member can reach the bot. "selected": bot owner, Space owners, and bot_members. */
  access: BotAccessSchema.optional(),
  /** The viewer may switch conversationMode: the bot's creator or a Space owner. */
  canChangeConversationMode: z.boolean().optional(),
  /** The viewer may edit bot settings, tools, secrets, computer, and routines. */
  canEdit: z.boolean().optional(),
  /** The viewer may manage sharing, archive, or delete the bot (bot owner or Space owner). */
  canManageAccess: z.boolean().optional(),
  disabledBuiltinTools: z.array(z.string()).default([]),
  /** HiFox-style run limits. Defaults match a fresh bot. */
  maxTaskConcurrency: z.number().int().min(1).max(200).default(50),
  maxChatConcurrency: z.number().int().min(1).max(100).default(10),
  maxRunMinutes: z.number().int().min(1).max(1440).default(60),
  queueTimeoutHours: z.number().int().min(1).max(720).default(24),
  webhookConfigured: z.boolean(),
  /** Present when created with an idempotency key (e.g. onboarding:first). */
  spawnKey: z.string().nullable(),
  /** Origin metadata describing whether the bot came from a template, preset, or custom setup. */
  templateOrigin: BotTemplateOriginSchema.optional(),
  /** Independent task-assignment pause toggle, distinct from archiving the bot. */
  taskAssignmentPaused: z.boolean().optional(),
  /** Designates this agent as the planning & design lead for a specific business domain. */
  planningRole: BotPlanningRoleSchema.nullable().optional(),
  /** The bot is ringing the user right now. */
  incomingCall: z
    .object({
      callId: z.string(),
      reason: z.string(),
      opening: z.string(),
      expiresAt: z.string(),
    })
    .nullable()
    .optional(),
});
export const ListedBotSchema = BotSchema.omit({ instructionHistory: true });
export type ListedBot = z.infer<typeof ListedBotSchema>;

export type Bot = z.infer<typeof BotSchema>;

/** The caller identity and request needed by every incoming-call surface. */
export const IncomingBotCallSchema = BotSchema.pick({
  id: true,
  spaceId: true,
  name: true,
  color: true,
  avatarSet: true,
}).extend({
  incomingCall: BotSchema.shape.incomingCall.unwrap().unwrap(),
  /** The chat the bot rings from; a call answered there ends once the bot moves its owner. */
  threadId: Id.optional(),
});
export type IncomingBotCall = z.infer<typeof IncomingBotCallSchema>;

export const ReorderBotsInput = z.object({
  botIds: z
    .array(Id)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, { error: "botIds must be distinct" }),
  expectedBotIds: z.array(Id).optional(),
});
export type ReorderBotsInput = z.infer<typeof ReorderBotsInput>;

export const BOT_SECTION_NAME_MAX_LENGTH = 60;
export const BotSectionName = z.string().trim().min(1).max(BOT_SECTION_NAME_MAX_LENGTH);

export const BotSectionSchema = z.object({
  id: Id,
  name: z.string(),
  position: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type BotSection = z.infer<typeof BotSectionSchema>;

export const BOT_NAME_MAX_LENGTH = 80;
export const BOT_DESCRIPTION_MAX_LENGTH = 4000;
export const BOT_INSTRUCTIONS_MAX_LENGTH = 20000;

export const CreateBotInput = z.object({
  /** Optional reserved identity so a creation preview uses the final bot seed. */
  id: z
    .string()
    .regex(/^c[a-z0-9]{24}$/)
    .optional(),
  name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH),
  description: z.string().max(BOT_DESCRIPTION_MAX_LENGTH).default(""),
  instructions: z.string().max(BOT_INSTRUCTIONS_MAX_LENGTH).default(""),
  notifyOnFinish: z.boolean().default(true),
  dailyCheckIns: z.boolean().optional(),
  fleetManagement: z.boolean().optional(),
  color: BotAvatarValueSchema.optional(),
  /** Ignored: a new bot takes its owner's set. Older apps still send one. */
  avatarSet: BotAvatarSetSchema.optional(),
  /** Organic body family (0-9); the server picks a matching id unless one is reserved. */
  avatarFamily: z.number().int().min(0).max(9).optional(),
  /** Unset follows the deployment's default computer. */
  computerMode: ComputerModeSchema.optional(),
  /** Idempotency key within a space (unique with spaceId). */
  spawnKey: z.string().trim().min(1).max(120).optional(),
  conversationMode: ConversationModeSchema.optional(),
  /** Designate a newly created bot as the planning & design agent for a business domain. */
  planningRole: BotPlanningRoleSchema.nullable().optional(),
});
export type CreateBotInput = z.infer<typeof CreateBotInput>;

export const UpdateBotInput = z
  .object({
    botId: Id,
    name: z.string().trim().min(1).max(BOT_NAME_MAX_LENGTH).optional(),
    description: z.string().trim().max(BOT_DESCRIPTION_MAX_LENGTH).optional(),
    instructions: z.string().trim().max(BOT_INSTRUCTIONS_MAX_LENGTH).optional(),
    expectedInstructions: z.string().max(BOT_INSTRUCTIONS_MAX_LENGTH).optional(),
    /** Ignored; installed mobile apps may still send it. */
    selfUpdateInstructions: z.boolean().optional(),
    notifyOnFinish: z.boolean().optional(),
    color: BotAvatarValueSchema.optional(),
    /** The exact stored value the avatar editor opened, including older encodings. */
    expectedColor: z.string().max(BOT_AVATAR_VALUE_MAX_LENGTH).optional(),
    expectedAvatarSet: BotAvatarSetSchema.optional(),
    followDefaultAvatarSet: z.boolean().optional(),
    avatarSet: BotAvatarSetSchema.optional(),
    pinned: z.boolean().optional(),
    memoryScope: MemoryScopeSchema.nullable().optional(),
    sectionId: Id.nullable().optional(),
    voiceId: z.string().max(120).nullable().optional(),
    autoSpeak: z.boolean().optional(),
    modelProvider: z.string().trim().min(1).max(80).nullable().optional(),
    modelId: z.string().trim().min(1).max(200).nullable().optional(),
    /** The connection to run the model on; a model change without it clears the pin. */
    modelCredentialId: Id.nullable().optional(),
    thinkingLevel: ThinkingLevelSchema.nullable().optional(),
    teamChatAmbientEnabled: z.boolean().optional(),
    teamChatRules: z.string().max(TEAM_CHAT_RULES_MAX_LENGTH).optional(),
    crossSpaceCommunication: z.boolean().optional(),
    dailyCheckIns: z.boolean().optional(),
    fleetManagement: z.boolean().optional(),
    replyMode: ReplyModeSchema.optional(),
    conversationMode: ConversationModeSchema.optional(),
    disabledBuiltinTools: DisabledBuiltinToolsSchema.optional(),
    taskAssignmentPaused: z.boolean().optional(),
    planningRole: BotPlanningRoleSchema.nullable().optional(),
    maxTaskConcurrency: z.number().int().min(1).max(200).optional(),
    maxChatConcurrency: z.number().int().min(1).max(100).optional(),
    maxRunMinutes: z.number().int().min(1).max(1440).optional(),
    queueTimeoutHours: z.number().int().min(1).max(720).optional(),
    /** Replace the disabled tools only while this set still holds. */
    expectedDisabledBuiltinTools: DisabledBuiltinToolsSchema.optional(),
    /** Write only while these settings still hold, as an undo does. */
    expectedSettings: BotSettingsValuesSchema.optional(),
  })
  .superRefine((value, ctx) => {
    const providerProvided = value.modelProvider !== undefined;
    const modelProvided = value.modelId !== undefined;
    if (value.modelCredentialId && !value.modelProvider) {
      ctx.addIssue({
        code: "custom",
        message: "A model connection needs its model",
        path: ["modelCredentialId"],
      });
      return;
    }
    if (!providerProvided && !modelProvided) return;
    // Reject partial shapes like `{ modelId: null }` (provider omitted) so a
    // clear cannot succeed without updating both persisted fields.
    if (providerProvided !== modelProvided) {
      ctx.addIssue({
        code: "custom",
        message: "Model provider and model id must both be set or both cleared",
        path: ["modelId"],
      });
      return;
    }
    const bothNull = value.modelProvider === null && value.modelId === null;
    const bothSet = Boolean(value.modelProvider) && Boolean(value.modelId);
    if (!bothNull && !bothSet) {
      ctx.addIssue({
        code: "custom",
        message: "Model provider and model id must both be set or both cleared",
        path: ["modelId"],
      });
    }
  });
export type UpdateBotInput = z.infer<typeof UpdateBotInput>;
