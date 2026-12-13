import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ConversationMode,
  Group,
  ListedBot,
  ReplyMode,
  ThinkingLevel,
  UpdateBotInput,
  UpdateGroupInput,
} from "@rakazo/contracts";
import {
  BUSINESS_PLANNING_PRESETS,
  DEFAULT_PLANNING_ROLE_LABEL,
  GROUP_MEMBER_MAX,
  GROUP_MEMBER_MIN,
} from "@rakazo/contracts";
import {
  Badge,
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  Spinner,
  Switch,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Bot,
  Compass,
  Cpu,
  ExternalLink,
  MessageSquare,
  Repeat,
  RotateCcw,
  Settings2,
  ShieldAlert,
  Sparkles,
  Users,
  Wrench,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useQueryUserId, useSave, useSpaceQueries } from "../../lib/query/query";
import { selectedSpaceId } from "../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../lib/query/space-rpc";
import { errorCode, errorText } from "../../lib/query/user-error";
import { CrewRoster, crewCandidates, useCrewLeader } from "./crews/CrewLeader";

type AgentSection = "general" | "instructions" | "runtime" | "capabilities";

const THINKING_OPTIONS: { value: string; label: string }[] = [
  { value: "__default__", label: "跟随默认" },
  { value: "off", label: "关闭 (off)" },
  { value: "minimal", label: "极低 (minimal)" },
  { value: "low", label: "低 (low)" },
  { value: "medium", label: "中 (medium)" },
  { value: "high", label: "高 (high)" },
  { value: "xhigh", label: "极高 (xhigh)" },
  { value: "max", label: "最高 (max)" },
];

export function AgentSettingsDrawer({ botId, onClose }: { botId: string; onClose: () => void }) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();

  const botQuery = useQuery(queries.bots.get.queryOptions({ input: { botId } }));
  const modelsQuery = useQuery(queries.models.list.queryOptions());
  const routinesQuery = useQuery(queries.routines.list.queryOptions({ input: { botId } }));
  const capabilitiesQuery = useQuery(queries.capabilities.list.queryOptions());

  const [tab, setTab] = useState<AgentSection>("general");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [pinned, setPinned] = useState(false);
  const [notifyOnFinish, setNotifyOnFinish] = useState(true);
  const [conversationMode, setConversationMode] = useState<ConversationMode>("shared");
  const [replyMode, setReplyMode] = useState<ReplyMode>("chat");
  const [memoryScope, setMemoryScope] = useState<string>("__default__");
  const [modelKey, setModelKey] = useState<string>("__default__");
  const [thinkingLevel, setThinkingLevel] = useState<string>("__default__");
  const [maxTaskConcurrency, setMaxTaskConcurrency] = useState(50);
  const [maxChatConcurrency, setMaxChatConcurrency] = useState(10);
  const [maxRunMinutes, setMaxRunMinutes] = useState(60);
  const [queueTimeoutHours, setQueueTimeoutHours] = useState(24);
  const [crossSpaceCommunication, setCrossSpaceCommunication] = useState(false);
  const [dailyCheckIns, setDailyCheckIns] = useState(false);
  const [fleetManagement, setFleetManagement] = useState(true);
  const [teamChatAmbientEnabled, setTeamChatAmbientEnabled] = useState(false);
  const [teamChatRules, setTeamChatRules] = useState("");
  const [isBusinessPlanner, setIsBusinessPlanner] = useState(false);
  const [planningBusinessKey, setPlanningBusinessKey] = useState("software");
  const [planningBusinessLabel, setPlanningBusinessLabel] = useState("软件研发");
  const [planningRoleLabel, setPlanningRoleLabel] = useState(DEFAULT_PLANNING_ROLE_LABEL);

  useEffect(() => {
    const bot = botQuery.data;
    if (!bot) return;
    setName(bot.name);
    setDescription(bot.description ?? "");
    setInstructions(bot.instructions ?? "");
    setPinned(bot.pinned);
    setNotifyOnFinish(bot.notifyOnFinish);
    setConversationMode(bot.conversationMode ?? "shared");
    setReplyMode(bot.replyMode ?? "chat");
    setMemoryScope(bot.memoryScope ?? "__default__");
    setModelKey(
      bot.modelProvider && bot.modelId ? `${bot.modelProvider}::${bot.modelId}` : "__default__",
    );
    setThinkingLevel(bot.thinkingLevel ?? "__default__");
    setMaxTaskConcurrency(bot.maxTaskConcurrency ?? 50);
    setMaxChatConcurrency(bot.maxChatConcurrency ?? 10);
    setMaxRunMinutes(bot.maxRunMinutes ?? 60);
    setQueueTimeoutHours(bot.queueTimeoutHours ?? 24);
    setCrossSpaceCommunication(Boolean(bot.crossSpaceCommunication));
    setDailyCheckIns(Boolean(bot.dailyCheckIns));
    setFleetManagement(bot.fleetManagement ?? true);
    setTeamChatAmbientEnabled(Boolean(bot.teamChatAmbientEnabled));
    setTeamChatRules(bot.teamChatRules ?? "");
    setIsBusinessPlanner(Boolean(bot.planningRole));
    if (bot.planningRole) {
      setPlanningBusinessKey(bot.planningRole.businessKey);
      setPlanningBusinessLabel(bot.planningRole.businessLabel);
      setPlanningRoleLabel(bot.planningRole.roleLabel || DEFAULT_PLANNING_ROLE_LABEL);
    } else {
      setPlanningBusinessKey("software");
      setPlanningBusinessLabel("软件研发");
      setPlanningRoleLabel(DEFAULT_PLANNING_ROLE_LABEL);
    }
  }, [botQuery.data]);

  const modelOptions = useMemo(() => {
    const list = (modelsQuery.data ?? []).filter((entry) => entry.protocol !== "decisions");
    const options: { value: string; label: string }[] = [
      { value: "__default__", label: t`跟随工作空间默认模型` },
    ];
    const seen = new Set<string>();
    for (const entry of list) {
      const value = `${entry.provider}::${entry.id}`;
      if (seen.has(value)) continue;
      seen.add(value);
      const providerLabel = entry.providerName || entry.provider;
      options.push({ value, label: `${providerLabel} · ${entry.label || entry.id}` });
    }
    if (modelKey !== "__default__" && !seen.has(modelKey)) {
      const [provider, id] = modelKey.split("::");
      options.push({ value: modelKey, label: `${provider} · ${id}` });
    }
    return options;
  }, [modelsQuery.data, modelKey, t]);

  const save = useSave({
    save: (input: UpdateBotInput, rpc) => rpc.bots.update(input),
    stale: [queries.bots.list.key(), queries.bots.get.key(), queries.spaces.list.key()],
    failed: t`保存 Agent 配置失败`,
    onSaved: () => {
      void queryClient.invalidateQueries({ queryKey: queries.bots.list.key() });
      void queryClient.invalidateQueries({ queryKey: queries.bots.get.key() });
      toast.success(t`已保存 Agent 设置`);
      onClose();
    },
  });

  const toggleArchive = useSave({
    save: (archived: boolean, rpc) =>
      archived ? rpc.bots.restore({ botId }) : rpc.bots.archive({ botId }),
    stale: [queries.bots.list.key(), queries.bots.get.key(), queries.spaces.list.key()],
    failed: t`更新归档状态失败`,
    onSaved: () => {
      void queryClient.invalidateQueries({ queryKey: queries.bots.list.key() });
      toast.success(t`已更新 Agent 归档状态`);
      onClose();
    },
  });

  const bot = botQuery.data;
  const routines = routinesQuery.data ?? [];
  const installedCaps = capabilitiesQuery.data ?? [];
  const skills = installedCaps.filter((item) => item.kind === "skill" || item.kind === "plugin");
  const connectors = installedCaps.filter((item) => item.kind === "mcp" || item.kind === "plugin");

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!bot || !name.trim()) return;
    const [modelProvider, modelId] =
      modelKey === "__default__" ? [null, null] : modelKey.split("::");
    const nextThinking: ThinkingLevel | null =
      thinkingLevel === "__default__" ? null : (thinkingLevel as ThinkingLevel);
    const nextMemory: UpdateBotInput["memoryScope"] =
      memoryScope === "__default__" ? null : (memoryScope as "isolated" | "shared");

    const payload: UpdateBotInput = {
      botId: bot.id,
      name: name.trim(),
      description: description.trim(),
      instructions: instructions.trim(),
      pinned,
      notifyOnFinish,
      replyMode,
      memoryScope: nextMemory,
      modelProvider: modelProvider ?? null,
      modelId: modelId ?? null,
      thinkingLevel: modelProvider && modelId ? nextThinking : null,
      maxTaskConcurrency: Math.min(200, Math.max(1, Math.round(maxTaskConcurrency) || 50)),
      maxChatConcurrency: Math.min(100, Math.max(1, Math.round(maxChatConcurrency) || 10)),
      maxRunMinutes: Math.min(1440, Math.max(1, Math.round(maxRunMinutes) || 60)),
      queueTimeoutHours: Math.min(720, Math.max(1, Math.round(queueTimeoutHours) || 24)),
      crossSpaceCommunication,
      dailyCheckIns,
      fleetManagement,
      teamChatAmbientEnabled,
      teamChatRules: teamChatRules.trim(),
      planningRole:
        isBusinessPlanner && planningBusinessLabel.trim()
          ? {
              businessKey:
                planningBusinessKey === "__custom__"
                  ? planningBusinessLabel.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 60) ||
                    "custom"
                  : planningBusinessKey,
              businessLabel: planningBusinessLabel.trim(),
              roleLabel: planningRoleLabel.trim() || DEFAULT_PLANNING_ROLE_LABEL,
            }
          : null,
      ...(bot.canChangeConversationMode ? { conversationMode } : {}),
    };
    save.run(payload);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[min(96vw,52rem)] max-w-none overflow-y-auto">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2">
              <Bot className="size-4 text-primary" />
              <span>{bot ? t`Agent 设置 · ${bot.name}` : <Trans>Agent 设置</Trans>}</span>
              {isBusinessPlanner && planningBusinessLabel.trim() ? (
                <Badge variant="secondary" className="gap-1 bg-primary/10 text-primary">
                  <Compass className="size-3" />
                  <span>
                    {planningRoleLabel.trim() || DEFAULT_PLANNING_ROLE_LABEL} ·{" "}
                    {planningBusinessLabel.trim()}
                  </span>
                </Badge>
              ) : null}
            </DialogTitle>
            {bot ? (
              <Link
                to={`/app/${bot.id}`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                onClick={onClose}
              >
                <MessageSquare className="size-3.5" />
                <Trans>进入对话</Trans>
              </Link>
            ) : null}
          </div>
        </DialogHeader>

        {botQuery.isPending ? (
          <div className="flex justify-center py-12">
            <Spinner />
          </div>
        ) : botQuery.error || !bot ? (
          <Notice tone="error">
            {botQuery.error ? errorText(botQuery.error) : t`无法加载 Agent 详情`}
          </Notice>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            <div className="rk-pill-group">
              <button
                type="button"
                className="rk-pill"
                data-active={tab === "general" || undefined}
                onClick={() => setTab("general")}
              >
                <Settings2 className="mr-1 inline size-3.5" />
                <Trans>基本信息与模型</Trans>
              </button>
              <button
                type="button"
                className="rk-pill"
                data-active={tab === "instructions" || undefined}
                onClick={() => setTab("instructions")}
              >
                <Sparkles className="mr-1 inline size-3.5" />
                <Trans>系统指令</Trans>
              </button>
              <button
                type="button"
                className="rk-pill"
                data-active={tab === "runtime" || undefined}
                onClick={() => setTab("runtime")}
              >
                <Cpu className="mr-1 inline size-3.5" />
                <Trans>运行与协作</Trans>
              </button>
              <button
                type="button"
                className="rk-pill"
                data-active={tab === "capabilities" || undefined}
                onClick={() => setTab("capabilities")}
              >
                <Wrench className="mr-1 inline size-3.5" />
                <Trans>技能 / 自动化 / 归档</Trans>
              </button>
            </div>

            {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}

            {tab === "general" ? (
              <div className="space-y-4">
                <section className="space-y-3 rounded-lg border bg-card/50 p-4">
                  <p className="text-body-sm font-semibold">
                    <Trans>身份与基本信息</Trans>
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${formId}-name`}>
                        <Trans>Agent 名称</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-name`}
                        value={name}
                        required
                        onChange={(event) => setName(event.currentTarget.value)}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-conv-mode`}>
                        <Trans>会话可见性</Trans>
                      </FieldLabel>
                      <OptionSelect<ConversationMode>
                        id={`${formId}-conv-mode`}
                        value={conversationMode}
                        disabled={!bot.canChangeConversationMode}
                        options={[
                          { value: "shared", label: t`空间共享会话` },
                          { value: "private", label: t`成员各自私密会话` },
                        ]}
                        onValueChange={setConversationMode}
                      />
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor={`${formId}-desc`}>
                      <Trans>角色简介</Trans>
                    </FieldLabel>
                    <Textarea
                      id={`${formId}-desc`}
                      className="min-h-16"
                      value={description}
                      placeholder={t`简要描述该 Agent 的职责范围与擅长任务...`}
                      onChange={(event) => setDescription(event.currentTarget.value)}
                    />
                  </Field>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <SwitchField
                      id={`${formId}-pinned`}
                      label={<Trans>置顶到空间 Agents 列表</Trans>}
                      checked={pinned}
                      onCheckedChange={setPinned}
                    />
                    <SwitchField
                      id={`${formId}-notify`}
                      label={<Trans>运行完成时发送通知</Trans>}
                      checked={notifyOnFinish}
                      onCheckedChange={setNotifyOnFinish}
                    />
                  </div>
                </section>

                <section className="space-y-3 rounded-lg border border-primary/20 bg-primary/5 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 text-body-sm font-semibold">
                      <Compass className="size-4 text-primary" />
                      <Trans>业务规划设计智能体标记</Trans>
                    </p>
                    {isBusinessPlanner && planningBusinessLabel.trim() ? (
                      <Badge variant="secondary" className="bg-primary/10 text-primary">
                        {planningRoleLabel.trim() || DEFAULT_PLANNING_ROLE_LABEL} ·{" "}
                        {planningBusinessLabel.trim()}
                      </Badge>
                    ) : null}
                  </div>
                  <SwitchField
                    id={`${formId}-business-planner`}
                    label={
                      <Trans>标记为该业务的规划设计智能体（在 Agent 设置列表中高亮展示）</Trans>
                    }
                    checked={isBusinessPlanner}
                    onCheckedChange={setIsBusinessPlanner}
                  />
                  {isBusinessPlanner ? (
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field>
                        <FieldLabel htmlFor={`${formId}-business-preset`}>
                          <Trans>预设业务线</Trans>
                        </FieldLabel>
                        <OptionSelect
                          id={`${formId}-business-preset`}
                          value={
                            BUSINESS_PLANNING_PRESETS.some(
                              (item) => item.businessKey === planningBusinessKey,
                            )
                              ? planningBusinessKey
                              : "__custom__"
                          }
                          options={[
                            ...BUSINESS_PLANNING_PRESETS.map((item) => ({
                              value: item.businessKey,
                              label: item.businessLabel,
                            })),
                            { value: "__custom__", label: t`自定义业务` },
                          ]}
                          onValueChange={(value) => {
                            setPlanningBusinessKey(value);
                            const matched = BUSINESS_PLANNING_PRESETS.find(
                              (item) => item.businessKey === value,
                            );
                            if (matched) {
                              setPlanningBusinessLabel(matched.businessLabel);
                            }
                          }}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${formId}-business-label`}>
                          <Trans>所属业务名称</Trans>
                        </FieldLabel>
                        <Input
                          id={`${formId}-business-label`}
                          value={planningBusinessLabel}
                          required={isBusinessPlanner}
                          placeholder={t`例如：软件研发、供应链采购`}
                          onChange={(event) => setPlanningBusinessLabel(event.currentTarget.value)}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${formId}-role-label`}>
                          <Trans>角色标记名称</Trans>
                        </FieldLabel>
                        <Input
                          id={`${formId}-role-label`}
                          value={planningRoleLabel}
                          placeholder={DEFAULT_PLANNING_ROLE_LABEL}
                          onChange={(event) => setPlanningRoleLabel(event.currentTarget.value)}
                        />
                      </Field>
                    </div>
                  ) : null}
                </section>

                <section className="space-y-3 rounded-lg border bg-card/50 p-4">
                  <p className="text-body-sm font-semibold">
                    <Trans>模型与推理配置</Trans>
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${formId}-model`}>
                        <Trans>主模型</Trans>
                      </FieldLabel>
                      <OptionSelect
                        id={`${formId}-model`}
                        value={modelKey}
                        options={modelOptions}
                        onValueChange={setModelKey}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-thinking`}>
                        <Trans>思考深度 (Thinking)</Trans>
                      </FieldLabel>
                      <OptionSelect
                        id={`${formId}-thinking`}
                        value={thinkingLevel}
                        disabled={modelKey === "__default__"}
                        options={THINKING_OPTIONS}
                        onValueChange={setThinkingLevel}
                      />
                    </Field>
                  </div>
                </section>
              </div>
            ) : null}

            {tab === "instructions" ? (
              <section className="space-y-3 rounded-lg border bg-card/50 p-4">
                <div className="flex items-center justify-between">
                  <p className="text-body-sm font-semibold">
                    <Trans>系统指令 (System Prompt)</Trans>
                  </p>
                  <span className="text-caption text-muted-foreground">
                    {t`${instructions.length} 字符`}
                  </span>
                </div>
                <Textarea
                  id={`${formId}-instructions`}
                  className="min-h-64 font-mono text-caption"
                  value={instructions}
                  placeholder={t`定义该 Agent 的工作原则、输出格式、工具调用约束和协作规范...`}
                  onChange={(event) => setInstructions(event.currentTarget.value)}
                />
                <Field>
                  <FieldLabel htmlFor={`${formId}-team-rules`}>
                    <Trans>群聊/小队触发规则</Trans>
                  </FieldLabel>
                  <Textarea
                    id={`${formId}-team-rules`}
                    className="min-h-20"
                    value={teamChatRules}
                    placeholder={t`例如：当被 @提及 或涉及测试验收问题时自动介入回复...`}
                    onChange={(event) => setTeamChatRules(event.currentTarget.value)}
                  />
                </Field>
              </section>
            ) : null}

            {tab === "runtime" ? (
              <div className="space-y-4">
                <section className="space-y-3 rounded-lg border bg-card/50 p-4">
                  <p className="text-body-sm font-semibold">
                    <Trans>并发与超时配额</Trans>
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${formId}-max-task`}>
                        <Trans>最大任务并发数</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-max-task`}
                        type="number"
                        min={1}
                        max={200}
                        value={maxTaskConcurrency}
                        onChange={(event) =>
                          setMaxTaskConcurrency(Number(event.currentTarget.value))
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-max-chat`}>
                        <Trans>最大会话并发数</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-max-chat`}
                        type="number"
                        min={1}
                        max={100}
                        value={maxChatConcurrency}
                        onChange={(event) =>
                          setMaxChatConcurrency(Number(event.currentTarget.value))
                        }
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-max-min`}>
                        <Trans>单次运行超时（分钟）</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-max-min`}
                        type="number"
                        min={1}
                        max={1440}
                        value={maxRunMinutes}
                        onChange={(event) => setMaxRunMinutes(Number(event.currentTarget.value))}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-queue-hr`}>
                        <Trans>排队超时（小时）</Trans>
                      </FieldLabel>
                      <Input
                        id={`${formId}-queue-hr`}
                        type="number"
                        min={1}
                        max={720}
                        value={queueTimeoutHours}
                        onChange={(event) =>
                          setQueueTimeoutHours(Number(event.currentTarget.value))
                        }
                      />
                    </Field>
                  </div>
                </section>

                <section className="space-y-3 rounded-lg border bg-card/50 p-4">
                  <p className="text-body-sm font-semibold">
                    <Trans>协作与记忆策略</Trans>
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${formId}-memory`}>
                        <Trans>记忆作用域</Trans>
                      </FieldLabel>
                      <OptionSelect
                        id={`${formId}-memory`}
                        value={memoryScope}
                        options={[
                          { value: "__default__", label: t`跟随空间默认` },
                          { value: "isolated", label: t`仅该 Agent 独立记忆` },
                          { value: "shared", label: t`共享当前空间记忆` },
                        ]}
                        onValueChange={setMemoryScope}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${formId}-reply`}>
                        <Trans>回复模式</Trans>
                      </FieldLabel>
                      <OptionSelect<ReplyMode>
                        id={`${formId}-reply`}
                        value={replyMode}
                        options={[
                          { value: "chat", label: t`完整对话输出` },
                          { value: "messages", label: t`仅工具消息推送` },
                        ]}
                        onValueChange={setReplyMode}
                      />
                    </Field>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <SwitchField
                      id={`${formId}-ambient`}
                      label={<Trans>群聊环境主动监听</Trans>}
                      checked={teamChatAmbientEnabled}
                      onCheckedChange={setTeamChatAmbientEnabled}
                    />
                    <SwitchField
                      id={`${formId}-cross-space`}
                      label={<Trans>允许跨空间通信</Trans>}
                      checked={crossSpaceCommunication}
                      onCheckedChange={setCrossSpaceCommunication}
                    />
                    <SwitchField
                      id={`${formId}-checkins`}
                      label={<Trans>启用每日巡检汇报</Trans>}
                      checked={dailyCheckIns}
                      onCheckedChange={setDailyCheckIns}
                    />
                    <SwitchField
                      id={`${formId}-fleet`}
                      label={<Trans>允许创建与调度子 Agent</Trans>}
                      checked={fleetManagement}
                      onCheckedChange={setFleetManagement}
                    />
                  </div>
                </section>
              </div>
            ) : null}

            {tab === "capabilities" ? (
              <div className="space-y-4">
                <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
                  <div className="flex items-center justify-between">
                    <p className="text-body-sm font-semibold">
                      <Trans>已绑定技能与 MCP 连接器</Trans>
                    </p>
                    <Link
                      to="/app/board/skills"
                      className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                      onClick={onClose}
                    >
                      <Trans>前往技能与连接器管理</Trans>
                      <ExternalLink className="size-3" />
                    </Link>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {skills.map((item) => (
                      <Badge key={`s-${item.id}`} variant="secondary">
                        {item.name}
                      </Badge>
                    ))}
                    {connectors.map((item) => (
                      <Badge key={`c-${item.id}`} variant="outline">
                        MCP · {item.name}
                      </Badge>
                    ))}
                    {skills.length === 0 && connectors.length === 0 ? (
                      <p className="text-caption text-muted-foreground">
                        <Trans>
                          当前空间暂未安装自定义技能或连接器，可在「技能与连接器」页安装。
                        </Trans>
                      </p>
                    ) : null}
                  </div>
                </section>

                <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
                  <div className="flex items-center justify-between">
                    <p className="flex items-center gap-1.5 text-body-sm font-semibold">
                      <Repeat className="size-3.5 text-primary" />
                      <Trans>关联自动化规则</Trans>
                      <Badge variant="secondary">{routines.length}</Badge>
                    </p>
                    <Link
                      to="/app/board/automations"
                      className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                      onClick={onClose}
                    >
                      <Trans>管理空间自动化</Trans>
                      <ExternalLink className="size-3" />
                    </Link>
                  </div>
                  {routines.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      <Trans>该 Agent 暂未绑定自动化规则。</Trans>
                    </p>
                  ) : (
                    <ul className="divide-y rounded-md border bg-background">
                      {routines.map((routine) => (
                        <li
                          key={routine.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-body-sm"
                        >
                          <span className="truncate font-medium">{routine.name}</span>
                          <Badge variant={routine.active ? "secondary" : "outline"}>
                            {routine.active ? <Trans>运行中</Trans> : <Trans>已暂停</Trans>}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                <section className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="flex items-center gap-1.5 text-body-sm font-semibold text-destructive">
                        <ShieldAlert className="size-4" />
                        <Trans>归档与生命周期</Trans>
                      </p>
                      <p className="mt-0.5 text-caption text-muted-foreground">
                        <Trans>归档后该 Agent 将暂停自动化任务并从常规列表隐藏，随时可恢复。</Trans>
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant={bot.archivedAt ? "secondary" : "destructive"}
                      size="sm"
                      disabled={toggleArchive.pending}
                      onClick={() => toggleArchive.run(Boolean(bot.archivedAt))}
                    >
                      {bot.archivedAt ? (
                        <>
                          <RotateCcw className="size-3.5" />
                          <Trans>恢复 Agent</Trans>
                        </>
                      ) : (
                        <>
                          <Archive className="size-3.5" />
                          <Trans>归档 Agent</Trans>
                        </>
                      )}
                    </Button>
                  </div>
                </section>
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="secondary" disabled={save.pending} onClick={onClose}>
                <Trans>取消</Trans>
              </Button>
              <Button type="submit" disabled={save.pending || !name.trim()}>
                {save.pending ? <Trans>保存中…</Trans> : <Trans>保存设置</Trans>}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function CrewSettingsDrawer({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const spaceId = bound === undefined ? selectedSpaceId() : bound;
  return (
    <SpaceRpcProvider spaceId={spaceId} key={JSON.stringify([user, spaceId, groupId])}>
      <CrewDetails groupId={groupId} onClose={onClose} />
    </SpaceRpcProvider>
  );
}

function CrewDetails({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const queries = useSpaceQueries();
  const spaceId = useBoundSpaceId();
  const groupQuery = useQuery(queries.groups.get.queryOptions({ input: { groupId } }));
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const [generation, setGeneration] = useState(0);
  const group = groupQuery.data;
  const pending = groupQuery.isPending || botsQuery.isPending;
  async function reload() {
    const results = await Promise.all([groupQuery.refetch(), botsQuery.refetch()]);
    if (results.every((result) => result.isSuccess)) setGeneration((value) => value + 1);
  }
  if (
    pending ||
    groupQuery.error ||
    botsQuery.error ||
    !group ||
    group.id !== groupId ||
    (spaceId != null && group.spaceId !== spaceId)
  ) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>小队设置</Trans>
            </DialogTitle>
          </DialogHeader>
          {pending ? (
            <Spinner />
          ) : (
            <>
              <Notice tone="error">
                <Trans>无法核对当前空间的小队和成员。</Trans>
              </Notice>
              <Button variant="secondary" onClick={() => void reload()}>
                <Trans>重试</Trans>
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <CrewEditor
      key={generation}
      latest={group}
      availableBots={crewCandidates(botsQuery.data ?? [], group.spaceId)}
      reload={reload}
      reloading={groupQuery.isFetching || botsQuery.isFetching}
      onClose={onClose}
    />
  );
}

function CrewEditor({
  latest,
  availableBots,
  onClose,
  reload,
  reloading,
}: {
  latest: Group;
  availableBots: ListedBot[];
  onClose: () => void;
  reload: () => Promise<void>;
  reloading: boolean;
}) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  // Preserve the exact preconditions the user reviewed across background refetches.
  const [group] = useState(latest);
  const groupId = group.id;
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [instructions, setInstructions] = useState(group.instructions);
  const [sharedTaskDirectory, setSharedTaskDirectory] = useState(group.sharedTaskDirectory);
  const [pinned, setPinned] = useState(group.pinned);
  const expectedBotIds = group.members.map((member) => member.botId);
  const [selectedBotIds, setSelectedBotIds] = useState(expectedBotIds);

  const save = useSave({
    save: (input: UpdateGroupInput, rpc) => rpc.groups.update(input),
    stale: [queries.groups.list.key(), queries.groups.get.key(), queries.spaces.list.key()],
    onSaved: () => {
      toast.success(t`已保存小队设置`);
      onClose();
    },
  });

  const toggleArchive = useSave({
    save: (archived: boolean, rpc) =>
      archived ? rpc.groups.restore({ groupId }) : rpc.groups.archive({ groupId }),
    stale: [queries.groups.list.key(), queries.groups.get.key(), queries.spaces.list.key()],
    failed: t`更新小队归档状态失败`,
    onSaved: () => {
      toast.success(t`已更新小队归档状态`);
      onClose();
    },
  });

  const busy = save.pending || toggleArchive.pending;
  const leader = useCrewLeader(availableBots, selectedBotIds, group, busy);
  const changed =
    latest.updatedAt !== group.updatedAt ||
    latest.leaderBotId !== group.leaderBotId ||
    latest.leaderConfirmed !== group.leaderConfirmed ||
    latest.members.length !== expectedBotIds.length ||
    latest.members.some((member) => !expectedBotIds.includes(member.botId)) ||
    selectedBotIds.some((id) => !availableBots.some((bot) => bot.id === id)) ||
    errorCode(save.error) === "CONFLICT" ||
    errorCode(save.error) === "NOT_FOUND";
  const membersValid =
    selectedBotIds.length >= GROUP_MEMBER_MIN && selectedBotIds.length <= GROUP_MEMBER_MAX;
  const ready = !busy && !changed && !!name.trim() && membersValid && !!leader.leaderBotId;

  function toggleMember(botId: string) {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  }

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    save.run({
      groupId: group.id,
      leaderBotId: leader.leaderBotId,
      expectedUpdatedAt: group.updatedAt,
      expectedBotIds,
      name: name.trim(),
      description: description.trim(),
      instructions: instructions.trim(),
      sharedTaskDirectory,
      pinned,
      botIds: selectedBotIds,
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[min(96vw,44rem)] max-w-none overflow-y-auto">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2">
              <Users className="size-4 text-primary" />
              <span>{t`小队设置 · ${group.name}`}</span>
            </DialogTitle>
            {!busy ? (
              <Link
                to={`/app/g/${group.id}`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                onClick={onClose}
              >
                <MessageSquare className="size-3.5" />
                <Trans>进入小队群聊</Trans>
              </Link>
            ) : null}
          </div>
        </DialogHeader>

        <form onSubmit={handleSave} className="space-y-4">
          {changed ? (
            <div className="space-y-2">
              <Notice tone="warning">
                <Trans>小队或成员已变更。重新加载会丢弃未保存的修改，请核对后再保存。</Trans>
              </Notice>
              <Button
                type="button"
                variant="secondary"
                disabled={busy || reloading}
                onClick={() => void reload()}
              >
                <Trans>重新加载小队</Trans>
              </Button>
            </div>
          ) : save.error ? (
            <Notice tone="error">{errorText(save.error, t`保存小队配置失败`)}</Notice>
          ) : null}

          <section className="space-y-3 rounded-lg border bg-card/50 p-4">
            <p className="text-body-sm font-semibold">
              <Trans>基本信息与协作指令</Trans>
            </p>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-name`}>
                <Trans>小队名称</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-crew-name`}
                value={name}
                required
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-desc`}>
                <Trans>小队职责描述</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-crew-desc`}
                value={description}
                placeholder={t`例如：负责前端视觉与交互交付，含设计评审与验收...`}
                onChange={(event) => setDescription(event.currentTarget.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-inst`}>
                <Trans>小队系统指令</Trans>
              </FieldLabel>
              <Textarea
                id={`${formId}-crew-inst`}
                className="min-h-24 font-mono text-caption"
                value={instructions}
                placeholder={t`规定小队成员之间的分工流程、交接标准与负责人评估规则...`}
                onChange={(event) => setInstructions(event.currentTarget.value)}
              />
            </Field>
          </section>

          <CrewRoster
            availableBots={availableBots}
            selectedBotIds={selectedBotIds}
            leader={leader}
            busy={busy}
            toggleMember={toggleMember}
          />
          <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
            <p className="text-body-sm font-semibold">
              <Trans>运行设置</Trans>
            </p>
            <SwitchField
              id={`${formId}-crew-shared-dir`}
              label={<Trans>共享任务工作目录（小队成员可访问同一任务产出文件）</Trans>}
              checked={sharedTaskDirectory}
              onCheckedChange={setSharedTaskDirectory}
            />
            <SwitchField
              id={`${formId}-crew-pinned`}
              label={<Trans>置顶到空间 Agents 列表</Trans>}
              checked={pinned}
              onCheckedChange={setPinned}
            />
          </section>

          <section className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="flex items-center gap-1.5 text-body-sm font-semibold text-destructive">
                  <ShieldAlert className="size-4" />
                  <Trans>归档小队</Trans>
                </p>
                <p className="mt-0.5 text-caption text-muted-foreground">
                  <Trans>归档后小队不再出现在任务指派列表中，可随时恢复。</Trans>
                </p>
              </div>
              <Button
                type="button"
                variant={group.archivedAt ? "secondary" : "destructive"}
                size="sm"
                disabled={busy}
                onClick={() => toggleArchive.run(Boolean(group.archivedAt))}
              >
                {group.archivedAt ? (
                  <>
                    <RotateCcw className="size-3.5" />
                    <Trans>恢复小队</Trans>
                  </>
                ) : (
                  <>
                    <Archive className="size-3.5" />
                    <Trans>归档小队</Trans>
                  </>
                )}
              </Button>
            </div>
          </section>

          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              <Trans>取消</Trans>
            </Button>
            <Button type="submit" disabled={!ready}>
              {save.pending ? <Trans>保存中…</Trans> : <Trans>保存小队设置</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SwitchField({
  id,
  label,
  checked,
  onCheckedChange,
}: {
  id: string;
  label: React.ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2 text-body-sm">
      <label htmlFor={id} className="cursor-pointer">
        {label}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}
