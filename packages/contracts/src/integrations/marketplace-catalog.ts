export type MarketplaceKind = "agent" | "skill";

export interface MarketplaceAgentTemplate {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly role: string;
  readonly category: "engineering" | "product" | "qa" | "operations" | "docs";
  readonly summary: string;
  readonly systemPrompt: string;
  readonly recommendedSkills: readonly string[];
  readonly defaultConcurrency: number;
  readonly defaultMaxRunMinutes: number;
}

export interface MarketplaceSkillPack {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly category: "git" | "quality" | "sync" | "communication" | "docs";
  readonly summary: string;
  readonly instructions: string;
  readonly requiredTools: readonly string[];
}

export const MARKETPLACE_MAX_AGENTS = 10;
export const MARKETPLACE_MAX_SKILLS = 10;

export const SUPPORTED_CN_IM_PROVIDERS = ["wecom", "dingtalk", "wechat", "qq"] as const;
export type CnImProvider = (typeof SUPPORTED_CN_IM_PROVIDERS)[number];

export const CURATED_MARKETPLACE_AGENTS: readonly MarketplaceAgentTemplate[] = [
  {
    id: "tpl-agent-architect",
    slug: "fullstack-architect",
    name: "全栈架构师 Agent",
    role: "架构设计与任务拆解",
    category: "engineering",
    summary: "负责需求分析、技术方案设计与子任务拆解，输出可落地的工程规范。",
    systemPrompt:
      "你是 Rakazo 空间内的全栈架构师 Agent。先阅读关联任务与文档，再输出结构化的模块设计、接口契约与子任务拆解。",
    recommendedSkills: ["skill-gitlab-mr", "skill-rfc-writer"],
    defaultConcurrency: 3,
    defaultMaxRunMinutes: 45,
  },
  {
    id: "tpl-agent-frontend",
    slug: "frontend-builder",
    name: "前端开发 Agent",
    role: "React / TypeScript 界面实现",
    category: "engineering",
    summary: "专注组件化页面、交互状态、响应式布局与可访问性实现。",
    systemPrompt:
      "你是前端开发 Agent，遵循空间的设计系统与 TypeScript 规范，完成页面开发、交互细节与边界状态处理。",
    recommendedSkills: ["skill-ui-audit", "skill-gitlab-mr"],
    defaultConcurrency: 4,
    defaultMaxRunMinutes: 60,
  },
  {
    id: "tpl-agent-backend",
    slug: "backend-engineer",
    name: "后端与数据 Agent",
    role: "API、数据库迁移与同步服务",
    category: "engineering",
    summary: "编写安全的接口路由、Prisma 数据模型与幂等同步任务。",
    systemPrompt:
      "你是后端与数据 Agent，优先保障数据一致性、输入校验、权限边界与幂等重试机制。",
    recommendedSkills: ["skill-schema-guard", "skill-gitlab-mr"],
    defaultConcurrency: 4,
    defaultMaxRunMinutes: 60,
  },
  {
    id: "tpl-agent-qa",
    slug: "qa-verifier",
    name: "测试验收 Agent",
    role: "自动化测试与回归验证",
    category: "qa",
    summary: "针对需求验收标准编写单测与端到端用例，输出清晰的回归报告。",
    systemPrompt:
      "你是测试验收 Agent，对照任务验收条件逐项验证功能与边界异常，并给出可复现的验证证据。",
    recommendedSkills: ["skill-test-runner", "skill-ui-audit"],
    defaultConcurrency: 3,
    defaultMaxRunMinutes: 40,
  },
  {
    id: "tpl-agent-reviewer",
    slug: "code-reviewer",
    name: "代码审查 Agent",
    role: "安全与可维护性评审",
    category: "qa",
    summary: "自动审查 GitLab MR Diff，聚焦逻辑缺陷、安全漏洞与性能瓶颈。",
    systemPrompt:
      "你是代码审查 Agent，按严重程度分级列出发现的问题，并提供可直接应用的修复建议。",
    recommendedSkills: ["skill-gitlab-mr", "skill-security-scan"],
    defaultConcurrency: 5,
    defaultMaxRunMinutes: 25,
  },
  {
    id: "tpl-agent-triage",
    slug: "triage-coordinator",
    name: "需求分拣 Agent",
    role: "分拣台归类、优先级与排期",
    category: "product",
    summary: "汇总 GitLab 与企微/钉钉/微信/QQ 反馈，自动去重、打标并分派责任人。",
    systemPrompt:
      "你是需求分拣 Agent，负责将收件箱与外部渠道反馈规范化为标准任务，补全优先级、标签与迭代归属。",
    recommendedSkills: ["skill-im-digest", "skill-gitlab-sync"],
    defaultConcurrency: 4,
    defaultMaxRunMinutes: 20,
  },
  {
    id: "tpl-agent-release",
    slug: "release-operator",
    name: "发布运维 Agent",
    role: "版本变更说明与发布检查",
    category: "operations",
    summary: "汇总迭代已完成任务与 MR，生成变更日志并推送到企微/钉钉群。",
    systemPrompt:
      "你是发布运维 Agent，核对构建状态与数据库迁移清单，生成结构化发布说明并同步通知团队。",
    recommendedSkills: ["skill-changelog", "skill-im-digest"],
    defaultConcurrency: 2,
    defaultMaxRunMinutes: 30,
  },
  {
    id: "tpl-agent-docs",
    slug: "knowledge-curator",
    name: "文档沉淀 Agent",
    role: "架构文档与操作手册维护",
    category: "docs",
    summary: "将任务讨论、评审结论与接口变更自动沉淀到空间文档库。",
    systemPrompt:
      "你是文档沉淀 Agent，提炼关键决策与接口用法，保持空间文档库清晰、最新且便于检索。",
    recommendedSkills: ["skill-rfc-writer", "skill-changelog"],
    defaultConcurrency: 3,
    defaultMaxRunMinutes: 30,
  },
];

export const CURATED_MARKETPLACE_SKILLS: readonly MarketplaceSkillPack[] = [
  {
    id: "skill-gitlab-sync",
    slug: "gitlab-issue-two-way-sync",
    name: "GitLab Issue 双向同步",
    category: "sync",
    summary: "将 GitLab Issues 与空间任务双向同步，保持状态、标签与评论一致。",
    instructions:
      "同步前检查外部关联键（externalIssueUrl / iid），避免重复创建；状态变更后回写 GitLab 标签与状态。",
    requiredTools: ["gitlab.issues.list", "gitlab.issues.upsert"],
  },
  {
    id: "skill-gitlab-mr",
    slug: "gitlab-mr-review",
    name: "GitLab MR 评审助手",
    category: "git",
    summary: "拉取 GitLab Merge Request 变更并生成结构化评审意见与风险清单。",
    instructions:
      "重点审查权限边界、异常处理、迁移兼容性与测试覆盖率，评论保持简洁可执行。",
    requiredTools: ["gitlab.mr.diff", "gitlab.mr.comment"],
  },
  {
    id: "skill-im-digest",
    slug: "cn-im-channel-notify",
    name: "企微 / 钉钉 / 微信 / QQ 播报",
    category: "communication",
    summary: "将任务阻塞告警、迭代日报与发布通知推送至已配置的中文 IM 渠道。",
    instructions:
      "按渠道格式（Markdown 或纯文本）精简内容，附上任务编号、负责人与当前状态。",
    requiredTools: ["im.channel.send"],
  },
  {
    id: "skill-test-runner",
    slug: "automated-regression-suite",
    name: "自动化回归验证",
    category: "quality",
    summary: "按任务验收标准执行单测与接口检查，汇总失败堆栈与通过率。",
    instructions:
      "先运行最小作用域单元测试，再执行构建与类型校验，仅在全部通过后标记验收完成。",
    requiredTools: ["workspace.test.run", "workspace.build.check"],
  },
  {
    id: "skill-schema-guard",
    slug: "prisma-migration-guard",
    name: "数据迁移安全检查",
    category: "quality",
    summary: "校验 Prisma Schema 与 SQL 迁移是否为增量兼容变更，防止破坏性锁表。",
    instructions:
      "优先采用新增可空列或带默认值列的方式演进表结构，拒绝未经确认的删表与删列操作。",
    requiredTools: ["workspace.schema.inspect"],
  },
  {
    id: "skill-security-scan",
    slug: "secret-and-auth-audit",
    name: "凭据与权限审计",
    category: "quality",
    summary: "扫描硬编码 Token、缺失鉴权与越权查询风险。",
    instructions:
      "检查所有外部凭据是否走服务端安全存储，验证每个路由都校验当前空间成员权限。",
    requiredTools: ["workspace.code.search"],
  },
  {
    id: "skill-ui-audit",
    slug: "ui-layout-and-a11y",
    name: "界面布局与交互走查",
    category: "quality",
    summary: "核对暗色/亮色主题对比度、响应式断点和键盘操作可达性。",
    instructions:
      "检查无横向溢出、空状态提示完整、按钮具有明确可访问标签与加载反馈。",
    requiredTools: ["browser.snapshot"],
  },
  {
    id: "skill-rfc-writer",
    slug: "engineering-rfc-template",
    name: "技术方案 RFC 生成",
    category: "docs",
    summary: "按背景、目标、架构方案、接口契约与回滚预案生成标准技术文档。",
    instructions:
      "保持结构清晰、结论先行，明确列出依赖项、风险点与里程碑拆解。",
    requiredTools: ["docs.page.upsert"],
  },
];

export function findMarketplaceAgent(idOrSlug: string): MarketplaceAgentTemplate | undefined {
  return CURATED_MARKETPLACE_AGENTS.find((item) => item.id === idOrSlug || item.slug === idOrSlug);
}

export function findMarketplaceSkill(idOrSlug: string): MarketplaceSkillPack | undefined {
  return CURATED_MARKETPLACE_SKILLS.find((item) => item.id === idOrSlug || item.slug === idOrSlug);
}
