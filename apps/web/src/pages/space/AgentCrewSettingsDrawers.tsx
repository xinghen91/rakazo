import { Trans, useLingui } from "@lingui/react/macro";
import type { ConversationMode, ReplyMode, ThinkingLevel, UpdateBotInput } from "@rakazo/contracts";
import { BUSINESS_PLANNING_PRESETS, DEFAULT_PLANNING_ROLE_LABEL } from "@rakazo/contracts";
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
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  Bot,
  Check,
  Compass,
  Cpu,
  ExternalLink,
  MessageSquare,
  Plus,
  Plug,
  Repeat,
  RotateCcw,
  Settings2,
  ShieldAlert,
  Sparkles,
  Wrench,
} from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { rpc } from "../../lib/query/rpc";
import { MarkdownEditorField } from "../../components/MarkdownContent";
import { errorText } from "../../lib/query/user-error";
import { SwitchField } from "./agents/SwitchField";

export { CrewSettingsDrawer } from "./agents/CrewSettingsDrawer";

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
  const skillsQuery = useQuery(queries.agentSkills.list.queryOptions());
  const mcpQuery = useQuery(queries.mcp.servers.list.queryOptions());
  const mcpAssignmentsQuery = useQuery(
    queries.mcp.assignments.list.queryOptions({ input: { botId } }),
  );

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
  const [routineName, setRoutineName] = useState("");
  const [routinePrompt, setRoutinePrompt] = useState("");
  const [routineCron, setRoutineCron] = useState("0 9 * * *");
  const [addingRoutine, setAddingRoutine] = useState(false);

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
      options.push({ value, label: `${providerLabel} / ${entry.label || entry.id}` });
    }
    if (modelKey !== "__default__" && !seen.has(modelKey)) {
      const [provider, id] = modelKey.split("::");
      options.push({ value: modelKey, label: `${provider} / ${id}` });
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
  const catalogSkills = skillsQuery.data ?? [];
  const mcpServers = mcpQuery.data ?? [];
  const mcpAssignments = mcpAssignmentsQuery.data ?? [];
  const boundServers = new Set(mcpAssignments.map((item) => item.serverId));

  const skillAssignments = useQueries({
    queries: catalogSkills
      .filter((skill) => skill.source !== "builtin" && !skill.readOnly)
      .map((skill) => ({
        ...queries.agentSkills.assignment.queryOptions({ input: { skillId: skill.id } }),
        staleTime: 0,
      })),
  });
  const skillBound = new Map<string, boolean>();
  skillAssignments.forEach((result, index) => {
    const skill = catalogSkills.filter((s) => s.source !== "builtin" && !s.readOnly)[index];
    if (!skill || !result.data) return;
    skillBound.set(
      skill.id,
      result.data.mode === "inherit" ? true : result.data.botIds.includes(botId),
    );
  });

  const toggleSkill = useMutation({
    mutationFn: async (skillId: string) => {
      const current = await rpc.agentSkills.assignment({ skillId });
      const bound = current.botIds.includes(botId);
      const botIds = bound ? current.botIds.filter((id) => id !== botId) : [...current.botIds, botId];
      await rpc.agentSkills.assign({
        skillId,
        expectedRevision: current.revision,
        mode: "selected",
        botIds,
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.agentSkills.key() });
    },
    onError: (error) => toast.error(errorText(error, t`技能授权未能保存`)),
  });

  const toggleMcp = useMutation({
    mutationFn: async (serverId: string) => {
      const bound = boundServers.has(serverId);
      const assignments = bound
        ? mcpAssignments
            .filter((item) => item.serverId !== serverId)
            .map((item) => ({
              serverId: item.serverId,
              allowAllTools: item.allowAllTools,
              allowedTools: item.allowedTools,
            }))
        : [
            ...mcpAssignments.map((item) => ({
              serverId: item.serverId,
              allowAllTools: item.allowAllTools,
              allowedTools: item.allowedTools,
            })),
            { serverId, allowAllTools: true, allowedTools: [] },
          ];
      await rpc.mcp.assignments.replace({ botId, expectedAssignments: mcpAssignments, assignments });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.mcp.assignments.key() });
    },
    onError: (error) => toast.error(errorText(error, t`MCP 连接器授权未能保存`)),
  });

  const createRoutine = useMutation({
    mutationFn: () =>
      rpc.routines.create({
        botId,
        name: routineName.trim(),
        prompt: routinePrompt.trim(),
        crons: [routineCron.trim() || "0 9 * * *"],
        timezone: "Asia/Shanghai",
        active: false,
        notify: true,
      }),
    onSuccess: async () => {
      setRoutineName("");
      setRoutinePrompt("");
      setRoutineCron("0 9 * * *");
      setAddingRoutine(false);
      toast.success(t`已创建流程规则`);
      await queryClient.invalidateQueries({ queryKey: queries.routines.key() });
    },
    onError: (error) => toast.error(errorText(error, t`流程规则未能创建`)),
  });

  const toggleRoutine = useMutation({
    mutationFn: (input: { routineId: string; active: boolean }) =>
      rpc.routines.update(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queries.routines.key() });
    },
    onError: (error) => toast.error(errorText(error, t`流程规则未能更新`)),
  });

  const removeRoutine = useMutation({
    mutationFn: (routineId: string) => rpc.routines.remove({ routineId }),
    onSuccess: async () => {
      toast.success(t`已删除流程规则`);
      await queryClient.invalidateQueries({ queryKey: queries.routines.key() });
    },
    onError: (error) => toast.error(errorText(error, t`流程规则未能删除`)),
  });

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
      <DialogContent className="max-h-[90dvh] w-[min(96vw,52rem)] max-w-none overflow-y-auto sm:max-w-none">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex min-w-0 flex-wrap items-center gap-2">
              <Bot className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 break-words">
                {bot ? t`Agent 设置：${bot.name}` : <Trans>Agent 设置</Trans>}
              </span>
              {isBusinessPlanner && planningBusinessLabel.trim() ? (
                <Badge variant="secondary" className="max-w-full gap-1 bg-primary/10 text-primary">
                  <Compass className="size-3 shrink-0" />
                  <span className="truncate">
                    {planningRoleLabel.trim() || DEFAULT_PLANNING_ROLE_LABEL} /{" "}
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
            <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border bg-muted/60 p-1">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                data-active={tab === "general" || undefined}
                onClick={() => setTab("general")}
              >
                <Settings2 className="size-3.5 shrink-0" />
                <Trans>基本信息与模型</Trans>
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                data-active={tab === "instructions" || undefined}
                onClick={() => setTab("instructions")}
              >
                <Sparkles className="size-3.5 shrink-0" />
                <Trans>系统指令</Trans>
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                data-active={tab === "runtime" || undefined}
                onClick={() => setTab("runtime")}
              >
                <Cpu className="size-3.5 shrink-0" />
                <Trans>运行与协作</Trans>
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-body-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-active:bg-background data-active:text-foreground data-active:shadow-xs"
                data-active={tab === "capabilities" || undefined}
                onClick={() => setTab("capabilities")}
              >
                <Wrench className="size-3.5 shrink-0" />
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
                        {planningRoleLabel.trim() || DEFAULT_PLANNING_ROLE_LABEL} /{" "}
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
                <MarkdownEditorField
                  id={`${formId}-instructions`}
                  label={
                    <span className="text-body-sm font-semibold">
                      <Trans>系统指令 (System Prompt)</Trans>
                    </span>
                  }
                  headerExtra={
                    <span className="text-caption text-muted-foreground">
                      {t`${instructions.length} 字符`}
                    </span>
                  }
                  value={instructions}
                  onChange={setInstructions}
                  defaultMode={instructions.trim() ? "preview" : "edit"}
                  resetKey={bot.id}
                  textareaClassName="min-h-64 font-mono text-caption"
                  previewClassName="max-h-96 overflow-y-auto"
                  placeholder={t`定义该 Agent 的工作原则、输出格式、工具调用约束和协作规范...`}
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
                    <p className="flex items-center gap-1.5 text-body-sm font-semibold">
                      <Sparkles className="size-3.5 text-primary" />
                      <Trans>技能</Trans>
                      <Badge variant="secondary">
                        {catalogSkills.filter((skill) => skillBound.get(skill.id)).length}
                      </Badge>
                    </p>
                    <Link
                      to="/app/board/skills"
                      className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                      onClick={onClose}
                    >
                      <Trans>管理技能内容</Trans>
                      <ExternalLink className="size-3" />
                    </Link>
                  </div>
                  {skillsQuery.isPending ? (
                    <div className="flex items-center gap-2 py-2 text-caption text-muted-foreground">
                      <Spinner className="size-3" />
                      <Trans>加载中</Trans>
                    </div>
                  ) : catalogSkills.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      <Trans>当前空间暂无技能，可在「技能与连接器」页添加。</Trans>
                    </p>
                  ) : (
                    <ul className="max-h-72 divide-y overflow-y-auto rounded-md border bg-background">
                      {catalogSkills.map((skill) => {
                        const configurable = skill.source !== "builtin" && !skill.readOnly;
                        const bound = skillBound.get(skill.id) ?? true;
                        return (
                          <li
                            key={skill.id}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-body-sm [&>*]:min-w-0"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">
                                {skill.name}
                                {configurable ? (
                                  <span className="ms-2 text-caption font-normal text-muted-foreground">
                                    {skill.source === "user" ? (
                                      <Trans>手动</Trans>
                                    ) : (
                                      <Trans>插件</Trans>
                                    )}
                                  </span>
                                ) : (
                                  <span className="ms-2 text-caption font-normal text-muted-foreground">
                                    <Trans>内置 · 全部 Agent 可用</Trans>
                                  </span>
                                )}
                              </p>
                              <p className="truncate text-caption text-muted-foreground">
                                {skill.description}
                              </p>
                            </div>
                            {configurable ? (
                              <Button
                                type="button"
                                size="sm"
                                variant={bound ? "secondary" : "outline"}
                                disabled={toggleSkill.isPending}
                                onClick={() => toggleSkill.mutate(skill.id)}
                              >
                                {bound ? (
                                  <>
                                    <Check className="size-3.5" />
                                    <Trans>已启用</Trans>
                                  </>
                                ) : (
                                  <Trans>启用</Trans>
                                )}
                              </Button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
                  <div className="flex items-center justify-between">
                    <p className="flex items-center gap-1.5 text-body-sm font-semibold">
                      <Plug className="size-3.5 text-primary" />
                      <Trans>MCP 连接器</Trans>
                      <Badge variant="secondary">{boundServers.size}</Badge>
                    </p>
                    <Link
                      to="/app/board/skills"
                      className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                      onClick={onClose}
                    >
                      <Trans>管理连接器</Trans>
                      <ExternalLink className="size-3" />
                    </Link>
                  </div>
                  {mcpQuery.isPending ? (
                    <div className="flex items-center gap-2 py-2 text-caption text-muted-foreground">
                      <Spinner className="size-3" />
                      <Trans>加载中</Trans>
                    </div>
                  ) : mcpServers.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      <Trans>当前空间暂无 MCP 连接器。</Trans>
                    </p>
                  ) : (
                    <ul className="max-h-72 divide-y overflow-y-auto rounded-md border bg-background">
                      {mcpServers.map((server) => {
                        const bound = boundServers.has(server.id);
                        return (
                          <li
                            key={server.id}
                            className="flex items-center justify-between gap-3 px-3 py-2 text-body-sm [&>*]:min-w-0"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-medium">{server.name}</p>
                              <p className="truncate text-caption text-muted-foreground">
                                {server.endpoint ?? server.slug}
                              </p>
                            </div>
                            <Button
                              type="button"
                              size="sm"
                              variant={bound ? "secondary" : "outline"}
                              disabled={toggleMcp.isPending}
                              onClick={() => toggleMcp.mutate(server.id)}
                            >
                              {bound ? (
                                <>
                                  <Check className="size-3.5" />
                                  <Trans>已连接</Trans>
                                </>
                              ) : (
                                <Trans>连接</Trans>
                              )}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>

                <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
                  <div className="flex items-center justify-between">
                    <p className="flex items-center gap-1.5 text-body-sm font-semibold">
                      <Repeat className="size-3.5 text-primary" />
                      <Trans>流程与自动化</Trans>
                      <Badge variant="secondary">{routines.length}</Badge>
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setAddingRoutine((open) => !open)}
                    >
                      <Plus className="size-3.5" />
                      <Trans>新建流程</Trans>
                    </Button>
                  </div>
                  {addingRoutine ? (
                    <div className="space-y-2 rounded-md border bg-background p-3">
                      <Field>
                        <FieldLabel htmlFor={`${formId}-routine-name`}>
                          <Trans>名称</Trans>
                        </FieldLabel>
                        <Input
                          id={`${formId}-routine-name`}
                          value={routineName}
                          onChange={(event) => setRoutineName(event.target.value)}
                          placeholder={t`每日巡检任务进度`}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${formId}-routine-cron`}>
                          <Trans>调度（cron，默认每天 09:00）</Trans>
                        </FieldLabel>
                        <Input
                          id={`${formId}-routine-cron`}
                          value={routineCron}
                          onChange={(event) => setRoutineCron(event.target.value)}
                          placeholder="0 9 * * *"
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${formId}-routine-prompt`}>
                          <Trans>执行内容</Trans>
                        </FieldLabel>
                        <Textarea
                          id={`${formId}-routine-prompt`}
                          value={routinePrompt}
                          onChange={(event) => setRoutinePrompt(event.target.value)}
                          rows={3}
                          placeholder={t`检查我负责的工单进度，汇总风险并评论到对应工单`}
                        />
                      </Field>
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            createRoutine.isPending ||
                            !routineName.trim() ||
                            !routinePrompt.trim()
                          }
                          onClick={() => createRoutine.mutate()}
                        >
                          <Trans>创建</Trans>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setAddingRoutine(false)}
                        >
                          <Trans>取消</Trans>
                        </Button>
                      </div>
                    </div>
                  ) : null}
                  {routines.length === 0 ? (
                    <p className="text-caption text-muted-foreground">
                      <Trans>该 Agent 暂无流程规则，可新建定时任务、任务状态/评论触发等自动化。</Trans>
                    </p>
                  ) : (
                    <ul className="max-h-72 divide-y overflow-y-auto rounded-md border bg-background">
                      {routines.map((routine) => (
                        <li
                          key={routine.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-body-sm [&>*]:min-w-0"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium">{routine.name}</p>
                            <p className="truncate text-caption text-muted-foreground">
                              {routine.crons.length > 0 ? routine.crons.join(" / ") : t`事件触发`}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            <Badge variant={routine.active ? "secondary" : "outline"}>
                              {routine.active ? <Trans>运行中</Trans> : <Trans>已暂停</Trans>}
                            </Badge>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={toggleRoutine.isPending}
                              onClick={() => toggleRoutine.mutate({ routineId: routine.id, active: !routine.active })}
                            >
                              {routine.active ? <Trans>暂停</Trans> : <Trans>启用</Trans>}
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              aria-label={t`删除 ${routine.name}`}
                              disabled={removeRoutine.isPending}
                              onClick={() => removeRoutine.mutate(routine.id)}
                            >
                              <Trans>删除</Trans>
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                  <Link
                    to="/app/board/automations"
                    className="inline-flex items-center gap-1 text-caption text-primary hover:underline"
                    onClick={onClose}
                  >
                    <Trans>高级配置（触发器、Webhook、GitHub 事件）</Trans>
                    <ExternalLink className="size-3" />
                  </Link>
                </section>

                <section className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <SectionHeading
                        as="h3"
                        variant="label"
                        className="flex items-center gap-1.5 text-body-sm font-semibold text-foreground"
                      >
                        <ShieldAlert className="size-4 text-destructive" />
                        <Trans>归档与生命周期</Trans>
                      </SectionHeading>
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
