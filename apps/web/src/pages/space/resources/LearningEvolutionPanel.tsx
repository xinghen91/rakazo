import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  OptionSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
} from "@rakazo/ui-web";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import type {
  AssetKind,
  BindingPolicy,
  CompareResult,
  EvaluateActivationResult,
  FeedbackSourceKind,
  ProposeResult,
  RecordOutcomeResult,
  ReviewPreset,
  RevisionItem,
} from "./learning-evolution/samples";
import {
  buildSamplePair,
  formatChangeValue,
  INVENTORY_CONTRACT_V1,
  INVENTORY_CONTRACT_V2,
  INVENTORY_DEMO_SUMMARY,
  INVENTORY_REPLAY_CASES,
  isPermissionError,
} from "./learning-evolution/samples";

export function LearningEvolutionPanel({ spaceId }: { spaceId?: string } = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = spaceId === undefined && bound === undefined ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const target = spaceId ?? (bound === undefined ? selected : bound);

  return (
    <SpaceRpcProvider spaceId={target} key={JSON.stringify([user, target ?? ""])}>
      <EvolutionWorkbench />
    </SpaceRpcProvider>
  );
}

function EvolutionWorkbench() {
  const { t } = useLingui();
  const summaryId = useId();

  const [assetKind, setAssetKind] = useState<AssetKind>("skill");
  const [sourceKind, setSourceKind] = useState<FeedbackSourceKind>("conversation");
  const [summary, setSummary] = useState(INVENTORY_DEMO_SUMMARY);

  const [bindingPolicy, setBindingPolicy] = useState<BindingPolicy>("notify");
  const [reviewPreset, setReviewPreset] = useState<ReviewPreset>("unreviewed");
  const [dependencyOrContractChanged, setDependencyOrContractChanged] = useState(false);
  const [reauthorized, setReauthorized] = useState(false);
  const [explicitUpgradeConfirmed, setExplicitUpgradeConfirmed] = useState(false);

  const [errorState, setErrorState] = useState<{ permission: boolean; message: string } | null>(
    null,
  );
  const [demoNotice, setDemoNotice] = useState(false);

  const [recorded, setRecorded] = useState<RecordOutcomeResult | null>(null);
  const [proposed, setProposed] = useState<ProposeResult | null>(null);
  const [activation, setActivation] = useState<EvaluateActivationResult | null>(null);
  const [comparison, setComparison] = useState<CompareResult | null>(null);

  const assetKindOptions: { value: AssetKind; label: string }[] = [
    { value: "skill", label: t`技能（Skill）` },
    { value: "agent", label: t`Agent` },
    { value: "mcp", label: t`MCP 工具` },
    { value: "knowledge", label: t`知识（Knowledge）` },
    { value: "experience", label: t`经验（Experience）` },
    { value: "memory", label: t`记忆（Memory）` },
  ];

  const sourceKindOptions: { value: FeedbackSourceKind; label: string }[] = [
    { value: "conversation", label: t`对话纠偏` },
    { value: "acceptance", label: t`任务验收` },
    { value: "knowledge", label: t`知识规则` },
    { value: "inspection", label: t`巡检复盘` },
  ];

  const bindingPolicyOptions: { value: BindingPolicy; label: string }[] = [
    { value: "pin", label: t`锁版固定（pin）` },
    { value: "notify", label: t`通知待确认（notify）` },
    { value: "auto_compatible", label: t`兼容自动切换（auto_compatible）` },
  ];

  const reviewPresetOptions: { value: ReviewPreset; label: string }[] = [
    { value: "unreviewed", label: t`未审核草稿` },
    { value: "self_reviewed", label: t`作者自审（禁止）` },
    { value: "approved", label: t`独立审核通过已发布` },
    { value: "outside_audience", label: t`超出批准受众范围` },
  ];

  const blockReasonLabels: Record<EvaluateActivationResult["blockedReasons"][number], string> = {
    unreviewed: t`未完成独立审核`,
    self_review_forbidden: t`禁止作者自审`,
    unpublished: t`候选版本尚未发布`,
    withdrawn: t`候选版本已撤回`,
    evaluation_blocked: t`评测回归未通过`,
    reauthorization_required: t`权限或依赖变更，需重新授权`,
    outside_approved_audience: t`超出批准受众范围`,
  };

  const policyHoldLabels: Record<
    NonNullable<EvaluateActivationResult["policyHoldReason"]>,
    string
  > = {
    pinned_binding: t`锁版策略保留（pin），需显式确认升级`,
    notify_requires_confirmation: t`通知策略保留（notify），需人工确认升级`,
  };

  const kindLabelMap: Record<AssetKind, string> = {
    skill: t`技能`,
    agent: t`Agent`,
    mcp: t`MCP 工具`,
    knowledge: t`知识`,
    experience: t`经验`,
    memory: t`记忆`,
  };

  const scenarioLabelMap: Record<string, string> = {
    legacy_available_450: t`可用库存 450（基线兼容）`,
    on_hand_subtract_frozen_only: t`现有 480 扣减冻结 60`,
    available_with_reference_frozen: t`可用 420 含参考冻结 60`,
    unknown_inventory_semantics: t`未知语义 480（待确认）`,
  };

  function reportError(error: unknown, fallback: string) {
    const permission = isPermissionError(error);
    const message = permission
      ? t`当前角色或空间权限不足，无法执行此反馈演化操作。`
      : errorText(error, fallback);
    setErrorState({ permission, message });
  }

  function loadInventoryDemo() {
    setAssetKind("skill");
    setSourceKind("conversation");
    setSummary(INVENTORY_DEMO_SUMMARY);
    setErrorState(null);
    setDemoNotice(true);
  }

  const proposeSave = useSave<
    string,
    { outcome: RecordOutcomeResult; proposalResult: ProposeResult }
  >({
    save: async (trimmed, rpc) => {
      const eventId = `corr-${assetKind}-demo`;
      const sample = buildSamplePair(assetKind, eventId, trimmed);
      const event = {
        id: eventId,
        eventKey: `evt-${eventId}`,
        sourceKind,
        eventType: "correction" as const,
        caseKey: `case-${assetKind}-demo`,
        usedRevisionId: sample.baseline.revisionId,
        ticketId: null,
        projectId: null,
        bindingId: sample.bindingId,
        occurredAt: "2026-12-12T10:00:00Z",
        summary: trimmed,
      };
      const outcome = await rpc.learningEvolution.recordOutcome({
        events: [event],
        targetRevisionIds: [sample.baseline.revisionId],
      });
      setRecorded(outcome);
      const proposalResult = await rpc.learningEvolution.propose({
        activeRevisions: [sample.baseline],
        feedbackEvents: outcome.allEvents,
        bindings: [
          {
            bindingId: sample.bindingId,
            revisionId: sample.baseline.revisionId,
            policy: bindingPolicy,
          },
        ],
        approvedContracts: [INVENTORY_CONTRACT_V1, INVENTORY_CONTRACT_V2],
        extractionReply: {
          candidates: [sample.proposal],
        },
        replayCasesByAsset: {
          [sample.baseline.revisionId]: INVENTORY_REPLAY_CASES,
        },
      });
      return { outcome, proposalResult };
    },
    onSaved: ({ outcome, proposalResult }) => {
      setRecorded(outcome);
      setProposed(proposalResult);
      setActivation(null);
      setComparison(null);
    },
    onFailed: (error) => {
      reportError(error, t`记录反馈或生成演化提案失败，请重试。`);
    },
  });

  const activationSave = useSave<void, EvaluateActivationResult>({
    save: async (_input, rpc) => {
      const sample = buildSamplePair(assetKind, `corr-${assetKind}-demo`, summary);
      const activeDraft = proposed?.proposals[0];
      const currentActive = proposed?.preservedActiveRevisions[0] ?? sample.baseline;
      const baseCandidate = activeDraft?.draftRevision ?? {
        revisionId: `${currentActive.revisionId}-candidate`,
        state: "draft" as const,
        candidate: sample.fallbackCandidate,
      };
      const candidateDependencies = dependencyOrContractChanged
        ? [...new Set([...baseCandidate.candidate.dependencyIds, "dep-erp-frozen-policy-v2"])]
        : baseCandidate.candidate.dependencyIds;
      const candidateRevision: RevisionItem = {
        revisionId: baseCandidate.revisionId,
        state: reviewPreset === "unreviewed" ? "draft" : "published",
        candidate: {
          ...baseCandidate.candidate,
          dependencyIds: candidateDependencies,
        },
      };
      const candidateReview =
        reviewPreset === "unreviewed"
          ? null
          : reviewPreset === "self_reviewed"
            ? {
                revisionId: candidateRevision.revisionId,
                authorUserId: "author-1",
                reviewerUserId: "author-1",
                decision: "approved" as const,
                publishedAt: "2026-12-12T12:00:00Z",
              }
            : {
                revisionId: candidateRevision.revisionId,
                authorUserId: "author-1",
                reviewerUserId: "reviewer-2",
                decision: "approved" as const,
                publishedAt: "2026-12-12T12:00:00Z",
                allowedAudienceIds: ["trial-group-a"],
              };
      return rpc.learningEvolution.evaluateActivation({
        currentActive,
        candidate: candidateRevision,
        candidateReview,
        evaluationStatus: "review",
        audienceId: reviewPreset === "outside_audience" ? "general-org-member" : "trial-group-a",
        requiresReauthorization: dependencyOrContractChanged,
        reauthorized,
        bindingPolicy,
        explicitUpgradeConfirmed,
      });
    },
    onSaved: (result) => {
      setActivation(result);
    },
    onFailed: (error) => {
      reportError(error, t`评估激活门槛失败，请重试。`);
    },
  });

  const compareSave = useSave<void, CompareResult>({
    save: async (_input, rpc) => {
      const eventId = `corr-${assetKind}-demo`;
      const sample = buildSamplePair(assetKind, eventId, summary);
      const activeDraft = proposed?.proposals[0];
      const baseline = proposed?.preservedActiveRevisions[0] ?? sample.baseline;
      const candidate = activeDraft?.candidate ?? sample.fallbackCandidate;
      const decision = activeDraft?.decision ?? {
        kind: candidate.kind,
        topicKey: candidate.topicKey,
        baseRevisionId: baseline.revisionId,
        action: "revise" as const,
        changes: [
          {
            field: "body.semantics",
            before: "available_only",
            after: "on_hand_minus_frozen_or_clarify",
          },
        ],
        addedSourceIds: [eventId],
        requiresReauthorization: dependencyOrContractChanged,
      };
      const evaluation = activeDraft?.evaluation ?? {
        status: "review" as const,
        independentCases: 4,
        missingScenarios: [],
        comparisons: [
          {
            id: "inventory-on-hand-480-frozen-60",
            scenario: "on_hand_subtract_frozen_only",
            baseline: { verdict: "fail" as const, mismatches: ["values.units"], violations: [] },
            candidate: { verdict: "pass" as const, mismatches: [], violations: [] },
            change: "improved" as const,
          },
        ],
      };
      return rpc.learningEvolution.compare({
        baseline,
        candidate,
        decision,
        evaluation,
        feedbackEvents: recorded?.allEvents,
        activeRevisions: [baseline],
        bindings: [
          {
            bindingId: sample.bindingId,
            revisionId: baseline.revisionId,
            policy: bindingPolicy,
          },
        ],
        affectedBindings: [sample.bindingId],
      });
    },
    onSaved: (result) => {
      setComparison(result);
    },
    onFailed: (error) => {
      reportError(error, t`获取前后对比与库存四例摘要失败，请重试。`);
    },
  });

  const busy = proposeSave.pending || activationSave.pending || compareSave.pending;

  function handleRecordAndPropose() {
    const trimmed = summary.trim();
    if (!trimmed) {
      setErrorState({ permission: false, message: t`请先输入反馈摘要或载入演示样本。` });
      return;
    }
    setErrorState(null);
    setDemoNotice(false);
    proposeSave.run(trimmed);
  }

  function handleEvaluateActivation() {
    setErrorState(null);
    activationSave.run();
  }

  function handleCompare() {
    setErrorState(null);
    compareSave.run();
  }

  const activeDraft = proposed?.proposals[0] ?? null;

  return (
    <div className={`${SETTINGS_CONTENT_WIDTH} space-y-6`} data-testid="learning-evolution-panel">
      <Notice tone="warning">
        <Trans>
          所有自动演化提案必须经审核后才可发布生效，生成提案仅产出草稿版本，不会覆盖当前已发布的生效版本。
        </Trans>
      </Notice>

      {errorState ? (
        <Notice tone={errorState.permission ? "warning" : "error"}>{errorState.message}</Notice>
      ) : null}

      {demoNotice ? (
        <Notice tone="success">
          <Trans>已载入库存四例演示样本，点击「记录反馈并生成提案」即可验证草稿演化链路。</Trans>
        </Notice>
      ) : null}

      <SettingsGroup
        title={t`反馈采集与演化提案生成`}
        action={
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={loadInventoryDemo}
          >
            <Trans>载入库存四例演示样本</Trans>
          </Button>
        }
      >
        <SettingsRow
          label={t`目标资产类型`}
          description={t`支持对技能、Agent、MCP 工具、知识、经验与记忆发起反馈演化。`}
          control={
            <OptionSelect
              aria-label={t`目标资产类型`}
              className="w-48"
              value={assetKind}
              options={assetKindOptions}
              disabled={busy}
              onValueChange={setAssetKind}
            />
          }
        />
        <SettingsRow
          label={t`反馈来源`}
          description={t`普通成员仅可提交本人对话纠偏或知识反馈，管理员可录入任务验收与巡检复盘。`}
          control={
            <OptionSelect
              aria-label={t`反馈来源`}
              className="w-44"
              value={sourceKind}
              options={sourceKindOptions}
              disabled={busy}
              onValueChange={setSourceKind}
            />
          }
        />
        <SettingsRow
          label={t`反馈摘要`}
          labelFor={summaryId}
          description={t`描述线上偏差、反例条件或规则修正内容，系统将归档去重并生成草稿态演化提案。`}
        >
          <div className="mt-2 space-y-3">
            <Textarea
              id={summaryId}
              aria-label={t`反馈摘要`}
              rows={3}
              value={summary}
              disabled={busy}
              onChange={(event) => setSummary(event.target.value)}
            />
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button type="button" disabled={busy} onClick={handleRecordAndPropose}>
                {proposeSave.pending ? (
                  <Trans>正在生成提案…</Trans>
                ) : (
                  <Trans>记录反馈并生成提案</Trans>
                )}
              </Button>
            </div>
          </div>
          {recorded && proposed ? (
            <div
              className="mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-body-sm"
              aria-live="polite"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">
                  <Trans>仅草稿态</Trans>
                </Badge>
                <Badge variant="outline">
                  <Trans>待审核</Trans>
                </Badge>
                <span className="text-muted-foreground">
                  <Trans>
                    已接收反馈 {recorded.acceptedEvents.length} 条，去重{" "}
                    {recorded.deduplicatedEventKeys.length} 条，无工单对话纠偏{" "}
                    {recorded.ticketlessConversationCorrections.length} 条
                  </Trans>
                </span>
              </div>
              {activeDraft ? (
                <div className="space-y-1">
                  <p className="text-foreground">
                    <Trans>
                      已生成 {kindLabelMap[activeDraft.kind]} 草稿提案{" "}
                      {activeDraft.draftRevision.revisionId}（状态：
                      {activeDraft.draftRevision.state}），当前生效版本保持为{" "}
                      {activeDraft.activeRevisionId}。
                    </Trans>
                  </p>
                  <p className="text-muted-foreground">
                    <Trans>
                      受影响绑定 {activeDraft.reviewReport.impact.affectedBindings.length}{" "}
                      个；是否需要重新授权：
                      {activeDraft.decision.requiresReauthorization ? t`是` : t`否`}。
                    </Trans>
                  </p>
                </div>
              ) : (
                <p className="text-muted-foreground">
                  <Trans>本次反馈未产生实质字段变更，未生成新草稿提案。</Trans>
                </p>
              )}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={t`激活门槛检查`}>
        <SettingsRow
          label={t`绑定升级策略`}
          description={t`pin 保持锁版，notify 等待确认，auto_compatible 在通过全部门槛后允许兼容切换。`}
          control={
            <OptionSelect
              aria-label={t`绑定升级策略`}
              className="w-56"
              value={bindingPolicy}
              options={bindingPolicyOptions}
              disabled={busy}
              onValueChange={setBindingPolicy}
            />
          }
        />
        <SettingsRow
          label={t`候选版本审核状态`}
          description={t`模拟不同审核与受众条件，检验激活门槛阻断逻辑。`}
          control={
            <OptionSelect
              aria-label={t`候选版本审核状态`}
              className="w-56"
              value={reviewPreset}
              options={reviewPresetOptions}
              disabled={busy}
              onValueChange={setReviewPreset}
            />
          }
        />
        <SettingsSwitchRow
          label={t`模拟依赖或契约变更`}
          description={t`开启后将新增依赖或升级契约，激活前必须完成重新授权。`}
          checked={dependencyOrContractChanged}
          disabled={busy}
          onCheckedChange={setDependencyOrContractChanged}
        />
        <SettingsSwitchRow
          label={t`已完成重新授权`}
          description={t`仅在依赖或契约变更已通过管理员重新授权时开启。`}
          checked={reauthorized}
          disabled={busy}
          onCheckedChange={setReauthorized}
        />
        <SettingsSwitchRow
          label={t`已显式确认升级`}
          description={t`用于满足 pin 或 notify 绑定策略下的显式人工升级确认。`}
          checked={explicitUpgradeConfirmed}
          disabled={busy}
          onCheckedChange={setExplicitUpgradeConfirmed}
        />
        <SettingsRow
          label={t`执行门槛评估`}
          description={t`校验候选版本是否满足审核、发布、受众、重授权及绑定策略要求。`}
          control={
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={handleEvaluateActivation}
            >
              {activationSave.pending ? <Trans>正在评估…</Trans> : <Trans>评估激活门槛</Trans>}
            </Button>
          }
        >
          {activation ? (
            <div
              className="mt-3 space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-body-sm"
              aria-live="polite"
            >
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={activation.allowed ? "default" : "destructive"}>
                  {activation.allowed ? <Trans>允许生效</Trans> : <Trans>已阻断</Trans>}
                </Badge>
                <span>
                  {activation.switched ? (
                    <Trans>已切换至 {activation.activeRevisionId}</Trans>
                  ) : (
                    <Trans>保持当前生效版本 {activation.activeRevisionId}</Trans>
                  )}
                </span>
              </div>
              {activation.requiresReauthorization ? (
                <p className="text-muted-foreground">
                  <Trans>检测到权限、依赖或契约变更，本次升级需要重新授权。</Trans>
                </p>
              ) : null}
              {activation.blockedReasons.length > 0 ? (
                <ul className="list-disc space-y-1 ps-5 text-foreground">
                  {activation.blockedReasons.map((reason) => (
                    <li key={reason}>{blockReasonLabels[reason]}</li>
                  ))}
                </ul>
              ) : null}
              {activation.policyHoldReason ? (
                <p className="text-foreground">{policyHoldLabels[activation.policyHoldReason]}</p>
              ) : null}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t`前后效果对比与四问摘要`}
        action={
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={handleCompare}
          >
            {compareSave.pending ? (
              <Trans>正在对比…</Trans>
            ) : (
              <Trans>生成前后对比与库存四例校验</Trans>
            )}
          </Button>
        }
      >
        <SettingsRow
          label={t`审核四问与回放指标`}
          description={t`展示改动原因、具体改动内容、影响范围、评测缺口及库存四例基线校验结果。`}
        >
          {comparison ? (
            <div className="mt-3 space-y-4 text-body-sm" aria-live="polite">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-lg border border-border p-3">
                  <div className="font-medium text-foreground">
                    <Trans>1. 为什么改</Trans>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    {comparison.fourQuestions.why.reason}
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    <Trans>
                      来源：{comparison.fourQuestions.why.trigger.sourceKinds.join("、") || "暂无"}
                      {comparison.fourQuestions.why.trigger.ticketlessConversation
                        ? t`（含无工单对话纠偏）`
                        : ""}
                    </Trans>
                  </p>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <div className="font-medium text-foreground">
                    <Trans>2. 改了什么</Trans>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    <Trans>
                      字段变更 {comparison.fourQuestions.whatChanges.fieldChanges.length}{" "}
                      项，新增反例{" "}
                      {comparison.fourQuestions.whatChanges.addedCounterexamples.length} 条
                    </Trans>
                  </p>
                  {comparison.fourQuestions.whatChanges.fieldChanges.length > 0 ? (
                    <ul className="mt-1 space-y-1 text-muted-foreground">
                      {comparison.fourQuestions.whatChanges.fieldChanges.map((change) => (
                        <li key={change.field}>
                          {change.field}: {formatChangeValue(change.before)} →{" "}
                          {formatChangeValue(change.after)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <div className="rounded-lg border border-border p-3">
                  <div className="font-medium text-foreground">
                    <Trans>3. 影响范围</Trans>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    <Trans>
                      受影响绑定：
                      {comparison.fourQuestions.impact.affectedBindings.join("、") || t`无`}
                    </Trans>
                  </p>
                </div>
                <div className="rounded-lg border border-border p-3">
                  <div className="font-medium text-foreground">
                    <Trans>4. 评测与证据缺口</Trans>
                  </div>
                  <p className="mt-1 text-muted-foreground">
                    <Trans>
                      基线通过 {comparison.reviewReport.replaySummary.baselinePassed} / 候选通过{" "}
                      {comparison.reviewReport.replaySummary.candidatePassed}，改善{" "}
                      {comparison.reviewReport.replaySummary.improved} 项，回退{" "}
                      {comparison.reviewReport.replaySummary.regressed} 项
                    </Trans>
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    <Trans>
                      独立案例 {comparison.fourQuestions.evidenceGaps.independentCases} 个，缺失场景{" "}
                      {comparison.fourQuestions.evidenceGaps.missingScenarios.length} 个
                    </Trans>
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <div className="font-medium text-foreground">
                  <Trans>库存四例回归基线校验</Trans>
                </div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <Trans>场景</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>基线 → 候选</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>物料结论</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>承诺模式</Trans>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {comparison.inventoryOutcomeSummary.map((item) => {
                      const baselineLabel =
                        item.baselineMaxUnits === null ? t`待确认` : String(item.baselineMaxUnits);
                      const candidateLabel =
                        item.candidateMaxUnits === null
                          ? t`待确认`
                          : String(item.candidateMaxUnits);
                      const transition =
                        item.baselineMaxUnits === item.candidateMaxUnits
                          ? `${baselineLabel}/${candidateLabel}`
                          : `${baselineLabel}→${candidateLabel}`;
                      return (
                        <TableRow key={item.id}>
                          <TableCell>{scenarioLabelMap[item.scenario] ?? item.scenario}</TableCell>
                          <TableCell className="font-mono">{transition}</TableCell>
                          <TableCell>
                            {item.candidateMaterialConclusion === "ready" ? (
                              <Trans>可排产</Trans>
                            ) : (
                              <Trans>待确认</Trans>
                            )}
                          </TableCell>
                          <TableCell>
                            {item.candidateCommitmentMode === "draft_only" ? (
                              <Trans>仅草稿</Trans>
                            ) : (
                              <Trans>已批准承诺</Trans>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-body-sm text-muted-foreground">
              <Trans>点击右上角按钮即可生成前后改动对比、审核四问摘要与库存四例回归结果。</Trans>
            </p>
          )}
        </SettingsRow>
      </SettingsGroup>
    </div>
  );
}
