import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AuthorizedBusinessSource,
  BusinessSourceConnectorKind,
  CapabilityImprovementProposal,
  CapabilityProposalTargetKind,
  HindsightSyncState,
  InspectionFinding,
  InspectionSource,
  NotificationPlan,
  RemediationCase,
  RemediationPolicy,
  RemediationStatus,
  RemediationTriggerKind,
} from "@rakazo/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
  Switch,
  Textarea,
} from "@rakazo/ui-web";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Database,
  History,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useQueryUserId } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";

export type TriggerInspectionRpcOutput = {
  snapshotId: string;
  findingsCount: number;
  createdCases: RemediationCase[];
  updatedCases: RemediationCase[];
  notificationsSent: NotificationPlan[];
  generatedProposals: CapabilityImprovementProposal[];
  strippedFields: string[];
  skippedFromInspection: number;
  hindsight: HindsightSyncState;
};

export type BackfillSourceRpcOutput = TriggerInspectionRpcOutput & {
  filteredOutOfWindow: number;
};

export type VerifyAndCloseRpcOutput = {
  closedCase: RemediationCase;
  resolvedFinding: InspectionFinding;
  verificationSnapshotId: string;
  notificationSent: NotificationPlan | null;
  hindsight: HindsightSyncState;
};

type InspectionRemediationRpc = {
  listSources(input: { spaceIds?: readonly string[] }): Promise<{
    items: AuthorizedBusinessSource[];
  }>;
  registerSource(input: {
    spaceIds: readonly string[];
    source: InspectionSource;
    name: string;
    connectorKind: BusinessSourceConnectorKind;
    credentialRef: string;
    allowedFields: readonly string[];
    timeZone?: string;
    backfillSupported?: boolean;
  }): Promise<AuthorizedBusinessSource>;
  revokeSource(input: { sourceId: string; reason: string }): Promise<AuthorizedBusinessSource>;
  triggerInspection(input: {
    sourceId: string;
    spaceIds?: readonly string[];
    trigger: Exclude<RemediationTriggerKind, "backfill">;
    useSyntheticDemo?: boolean;
    policy?: Partial<RemediationPolicy>;
  }): Promise<TriggerInspectionRpcOutput>;
  backfillSource(input: {
    sourceId: string;
    spaceIds?: readonly string[];
    window: { start: string; end: string };
    useSyntheticDemo?: boolean;
    policy?: Partial<RemediationPolicy>;
  }): Promise<BackfillSourceRpcOutput>;
  checkEscalations(input: {
    spaceIds?: readonly string[];
    escalationOwnerId?: string;
    escalationStepMinutes?: number;
  }): Promise<{
    escalatedCases: RemediationCase[];
    notificationsSent: NotificationPlan[];
  }>;
  listCases(input: {
    spaceIds?: readonly string[];
    status?: RemediationStatus;
  }): Promise<{ items: RemediationCase[] }>;
  handoffCase(input: {
    caseId: string;
    spaceIds?: readonly string[];
    toOwnerId: string;
    reason: string;
  }): Promise<{ updatedCase: RemediationCase; notificationSent: NotificationPlan | null }>;
  submitRemediation(input: {
    caseId: string;
    spaceIds?: readonly string[];
    summary: string;
    evidenceRefs: readonly string[];
    acceptanceNotes?: string;
  }): Promise<RemediationCase>;
  verifyAndCloseCase(input: {
    caseId: string;
    spaceIds?: readonly string[];
    useSyntheticRecompute?: boolean;
    sourceId?: string;
    requireIndependentReviewer?: boolean;
  }): Promise<VerifyAndCloseRpcOutput>;
  listProposals(input: { spaceIds?: readonly string[] }): Promise<{
    items: CapabilityImprovementProposal[];
  }>;
  generateProposals(input: {
    spaceIds?: readonly string[];
    recurrenceThreshold?: number;
  }): Promise<{ items: CapabilityImprovementProposal[] }>;
};

function getRemediationRpc(rpc: RpcClient): InspectionRemediationRpc {
  return (rpc as unknown as { inspectionRemediation: InspectionRemediationRpc })
    .inspectionRemediation;
}

type SpaceOption = { readonly id: string; readonly name: string };
type CaseStatusFilter = "all" | RemediationStatus;
type BannerState = { tone: "success" | "warning" | "error"; message: string } | null;
type RunSummaryState = {
  mode: "event" | "calendar" | "backfill";
  snapshotId: string;
  findingsCount: number;
  createdCount: number;
  updatedCount: number;
  notificationsCount: number;
  proposalsCount: number;
  strippedFields: string[];
  skippedFromInspection: number;
  filteredOutOfWindow?: number;
  hindsight: HindsightSyncState;
};

const DEFAULT_ALLOWED_FIELDS: Record<InspectionSource, string> = {
  manufacturing: "qty, capacity, unit, perUnit, stock, output",
  ticket: "acceptedAt, dueAt, status, assigneeId, severity",
  service: "firstResponseAt, createdAt, slaMinutes, ownerId",
  commitment: "approved, blocked, status, amount, ownerId",
  finance: "amount, currency, status, invoiceNo, settledAt",
};

function parseCommaList(raw: string): string[] {
  return [
    ...new Set(
      raw
        .split(/[\n,，]+/)
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function defaultWindowDates(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
  return {
    start: `${start.toISOString().slice(0, 10)}T00:00:00Z`,
    end: `${end.toISOString().slice(0, 10)}T23:59:59Z`,
  };
}

function isPermissionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED";
}

export function RemediationWorkflowPanel({
  spaceId,
  spaceIds,
  spaces,
  canManage = true,
}: {
  spaceId?: string;
  spaceIds?: readonly string[];
  spaces?: readonly SpaceOption[];
  canManage?: boolean;
} = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = spaceId === undefined && bound === undefined ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const targetSpaceId = spaceId ?? (bound === undefined ? selected : bound);
  const effectiveSpaceIds = useMemo(() => {
    if (spaceIds && spaceIds.length > 0) return [...spaceIds];
    if (targetSpaceId) return [targetSpaceId];
    return [];
  }, [spaceIds, targetSpaceId]);

  if (spaceId === undefined && bound !== undefined) {
    return (
      <RemediationWorkbench
        spaceIds={effectiveSpaceIds}
        spaces={spaces ?? []}
        canManage={canManage}
      />
    );
  }

  return (
    <SpaceRpcProvider spaceId={targetSpaceId} key={JSON.stringify([user, targetSpaceId ?? ""])}>
      <RemediationWorkbench
        spaceIds={effectiveSpaceIds}
        spaces={spaces ?? []}
        canManage={canManage}
      />
    </SpaceRpcProvider>
  );
}

function RemediationWorkbench({
  spaceIds,
  spaces,
  canManage,
}: {
  spaceIds: readonly string[];
  spaces: readonly SpaceOption[];
  canManage: boolean;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const remediationRpc = useMemo(() => getRemediationRpc(rpc), [rpc]);

  const sourceNameId = useId();
  const credentialRefId = useId();
  const allowedFieldsId = useId();
  const timeZoneId = useId();
  const windowStartId = useId();
  const windowEndId = useId();
  const escalationOwnerInputId = useId();
  const escalationStepInputId = useId();
  const recurrenceThresholdInputId = useId();
  const syntheticDemoSwitchId = useId();
  const backfillSupportedSwitchId = useId();
  const independentReviewerSwitchId = useId();

  const initialWindow = useMemo(defaultWindowDates, []);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerState>(null);

  const [sources, setSources] = useState<AuthorizedBusinessSource[]>([]);
  const [cases, setCases] = useState<RemediationCase[]>([]);
  const [proposals, setProposals] = useState<CapabilityImprovementProposal[]>([]);

  const [caseStatusFilter, setCaseStatusFilter] = useState<CaseStatusFilter>("all");

  // New business source form state
  const [sourceDomain, setSourceDomain] = useState<InspectionSource>("manufacturing");
  const [sourceName, setSourceName] = useState("");
  const [connectorKind, setConnectorKind] = useState<BusinessSourceConnectorKind>("readonly_db");
  const [credentialRef, setCredentialRef] = useState("vault://erp/readonly-prod");
  const [allowedFieldsText, setAllowedFieldsText] = useState(DEFAULT_ALLOWED_FIELDS.manufacturing);
  const [timeZone, setTimeZone] = useState("Asia/Shanghai");
  const [backfillSupported, setBackfillSupported] = useState(true);

  // Revoke inline state
  const [revokingSourceId, setRevokingSourceId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState("");

  // Inspection & backfill run state
  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [useSyntheticDemo, setUseSyntheticDemo] = useState(true);
  const [windowStart, setWindowStart] = useState(initialWindow.start);
  const [windowEnd, setWindowEnd] = useState(initialWindow.end);
  const [escalationOwnerId, setEscalationOwnerId] = useState("ops-director");
  const [escalationStepMinutes, setEscalationStepMinutes] = useState("60");
  const [runSummary, setRunSummary] = useState<RunSummaryState | null>(null);

  // Inline case action state
  const [activeCaseAction, setActiveCaseAction] = useState<{
    caseId: string;
    kind: "handoff" | "submit";
  } | null>(null);
  const [handoffToOwner, setHandoffToOwner] = useState("");
  const [handoffReason, setHandoffReason] = useState("");
  const [remediationSummary, setRemediationSummary] = useState("");
  const [remediationEvidenceText, setRemediationEvidenceText] = useState("");
  const [remediationNotes, setRemediationNotes] = useState("");
  const [requireIndependentReviewer, setRequireIndependentReviewer] = useState(true);

  // Proposals generation threshold
  const [recurrenceThreshold, setRecurrenceThreshold] = useState("2");

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const space of spaces) {
      map.set(space.id, space.name);
    }
    return map;
  }, [spaces]);

  const activeSources = useMemo(
    () => sources.filter((item) => item.status === "active"),
    [sources],
  );

  const sourceDomainLabels: Record<InspectionSource, string> = {
    manufacturing: t`制造业订单与排产`,
    ticket: t`研发工单与任务`,
    service: t`客户服务工单`,
    commitment: t`审批与对外承诺`,
    finance: t`财务结算`,
  };

  const connectorLabels: Record<BusinessSourceConnectorKind, string> = {
    readonly_db: t`只读数据库`,
    sync_api: t`同步只读接口`,
    approved_file: t`审批导入文件`,
    erp_ledger: t`ERP 台账`,
    service_desk: t`服务台系统`,
    platform_fact: t`平台内事实源`,
  };

  const caseStatusLabels: Record<RemediationStatus, string> = {
    open: t`待处理`,
    in_progress: t`整改中`,
    pending_review: t`待复核`,
    escalated: t`已超时升级`,
    closed: t`已核验结案`,
  };

  const triggerLabels: Record<RemediationTriggerKind, string> = {
    event: t`事件巡检`,
    calendar: t`日历巡检`,
    backfill: t`窗口补算`,
    manual: t`手动触发`,
  };

  const targetKindLabels: Record<CapabilityProposalTargetKind, string> = {
    skill: t`技能`,
    agent: t`智能体`,
    mcp: t`MCP 工具`,
    knowledge: t`知识`,
    experience: t`经验`,
    memory: t`记忆`,
  };

  const sourceDomainOptions: readonly { value: InspectionSource; label: string }[] = [
    { value: "manufacturing", label: sourceDomainLabels.manufacturing },
    { value: "ticket", label: sourceDomainLabels.ticket },
    { value: "service", label: sourceDomainLabels.service },
    { value: "commitment", label: sourceDomainLabels.commitment },
    { value: "finance", label: sourceDomainLabels.finance },
  ];

  const connectorOptions: readonly { value: BusinessSourceConnectorKind; label: string }[] = [
    { value: "readonly_db", label: connectorLabels.readonly_db },
    { value: "sync_api", label: connectorLabels.sync_api },
    { value: "approved_file", label: connectorLabels.approved_file },
    { value: "erp_ledger", label: connectorLabels.erp_ledger },
    { value: "service_desk", label: connectorLabels.service_desk },
    { value: "platform_fact", label: connectorLabels.platform_fact },
  ];

  const caseStatusFilterOptions: readonly { value: CaseStatusFilter; label: string }[] = [
    { value: "all", label: t`全部状态` },
    { value: "open", label: caseStatusLabels.open },
    { value: "in_progress", label: caseStatusLabels.in_progress },
    { value: "pending_review", label: caseStatusLabels.pending_review },
    { value: "escalated", label: caseStatusLabels.escalated },
    { value: "closed", label: caseStatusLabels.closed },
  ];

  const activeSourceOptions = activeSources.map((item) => ({
    value: item.id,
    label: `${item.name}（${connectorLabels[item.connectorKind]}）`,
  }));

  const loadAll = useCallback(
    async (statusFilter: CaseStatusFilter = caseStatusFilter) => {
      setLoading(true);
      setLoadError(null);
      const scopeInput = spaceIds.length > 0 ? { spaceIds } : {};
      try {
        const [sourceResult, caseResult, proposalResult] = await Promise.all([
          remediationRpc.listSources(scopeInput),
          remediationRpc.listCases({
            ...scopeInput,
            ...(statusFilter === "all" ? {} : { status: statusFilter }),
          }),
          remediationRpc.listProposals(scopeInput),
        ]);
        setSources(sourceResult.items);
        setCases(caseResult.items);
        setProposals(proposalResult.items);
        setSelectedSourceId((current) => {
          const activeList = sourceResult.items.filter((item) => item.status === "active");
          if (current && activeList.some((item) => item.id === current)) return current;
          return activeList[0]?.id ?? "";
        });
      } catch (error) {
        if (isPermissionError(error)) {
          setLoadError(t`当前账号无权查看经营源授权与整改复核数据，请联系空间管理员授权。`);
        } else {
          setLoadError(errorText(error, t`加载经营源与整改复核数据失败，请稍后重试。`));
        }
      } finally {
        setLoading(false);
      }
    },
    [caseStatusFilter, remediationRpc, spaceIds, t],
  );

  useEffect(() => {
    void loadAll(caseStatusFilter);
  }, [caseStatusFilter, loadAll]);

  function formatActionError(error: unknown, fallback: string): BannerState {
    const code = errorCode(error);
    if (isPermissionError(error)) {
      return {
        tone: "warning",
        message: t`当前账号无权执行该操作，请联系空间或组织管理员。`,
      };
    }
    if (code === "RECHECK_REQUIRED") {
      return {
        tone: "warning",
        message: t`复算结果仍未消除异常或缺少核验证据，无法直接结案，请补齐数据后重新核验。`,
      };
    }
    if (code === "INDEPENDENT_REVIEWER_REQUIRED") {
      return {
        tone: "warning",
        message: t`已启用独立复核约束，整改提交人不能自审结案，请由其他复核人完成核验。`,
      };
    }
    return { tone: "error", message: errorText(error, fallback) };
  }

  function formatHindsightLabel(state: HindsightSyncState): string {
    if (state.status === "synced") return t`Hindsight 已同步`;
    if (state.status === "degraded") {
      return state.reason
        ? t`Hindsight 降级（${state.reason}），主流程不受影响`
        : t`Hindsight 降级，主流程不受影响`;
    }
    return t`Hindsight 未启用`;
  }

  function caseStatusBadgeVariant(
    status: RemediationStatus,
  ): "default" | "secondary" | "destructive" | "outline" {
    switch (status) {
      case "escalated":
        return "destructive";
      case "open":
        return "outline";
      case "in_progress":
        return "default";
      case "pending_review":
      case "closed":
        return "secondary";
    }
  }

  function handleSourceDomainChange(next: InspectionSource) {
    setSourceDomain(next);
    setAllowedFieldsText(DEFAULT_ALLOWED_FIELDS[next]);
  }

  async function handleRegisterSource() {
    if (!canManage) return;
    const name = sourceName.trim();
    const cred = credentialRef.trim();
    const allowedFields = parseCommaList(allowedFieldsText);
    if (!name || !cred || allowedFields.length === 0) {
      setBanner({
        tone: "warning",
        message: t`请完整填写经营源名称、凭据引用名以及至少一个允许字段。`,
      });
      return;
    }
    setBusyAction("registerSource");
    setBanner(null);
    try {
      const created = await remediationRpc.registerSource({
        spaceIds: spaceIds.length > 0 ? spaceIds : ["space-default"],
        source: sourceDomain,
        name,
        connectorKind,
        credentialRef: cred,
        allowedFields,
        timeZone: timeZone.trim() || "Asia/Shanghai",
        backfillSupported,
      });
      setSources((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      setSelectedSourceId(created.id);
      setSourceName("");
      setBanner({
        tone: "success",
        message: t`已新增经营源授权「${created.name}」（凭据引用 ${created.credentialRef}）。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`新建经营源授权失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmRevoke(sourceId: string) {
    if (!canManage) return;
    const reason = revokeReason.trim();
    if (!reason) {
      setBanner({
        tone: "warning",
        message: t`请填写撤销授权原因后再确认撤销。`,
      });
      return;
    }
    setBusyAction(`revoke:${sourceId}`);
    setBanner(null);
    try {
      const revoked = await remediationRpc.revokeSource({ sourceId, reason });
      setSources((current) => {
        const next = current.map((item) => (item.id === revoked.id ? revoked : item));
        if (selectedSourceId === revoked.id) {
          const fallbackActive = next.find((item) => item.status === "active");
          setSelectedSourceId(fallbackActive?.id ?? "");
        }
        return next;
      });
      setRevokingSourceId(null);
      setRevokeReason("");
      setBanner({
        tone: "warning",
        message: t`已撤销经营源「${revoked.name}」授权，后续巡检将不再读取该数据源。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`撤销经营源授权失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTriggerInspection(trigger: "event" | "calendar") {
    if (!canManage || !selectedSourceId) return;
    setBusyAction(`trigger:${trigger}`);
    setBanner(null);
    try {
      const result = await remediationRpc.triggerInspection({
        sourceId: selectedSourceId,
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        trigger,
        useSyntheticDemo,
      });
      setRunSummary({
        mode: trigger,
        snapshotId: result.snapshotId,
        findingsCount: result.findingsCount,
        createdCount: result.createdCases.length,
        updatedCount: result.updatedCases.length,
        notificationsCount: result.notificationsSent.length,
        proposalsCount: result.generatedProposals.length,
        strippedFields: result.strippedFields,
        skippedFromInspection: result.skippedFromInspection,
        hindsight: result.hindsight,
      });
      await loadAll(caseStatusFilter);
      setBanner({
        tone: result.hindsight.status === "degraded" ? "warning" : "success",
        message: t`已完成${triggerLabels[trigger]}（快照 ${result.snapshotId}）：新建整改单 ${result.createdCases.length} 条，去重更新 ${result.updatedCases.length} 条。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`执行巡检失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleBackfill() {
    if (!canManage || !selectedSourceId) return;
    const start = windowStart.trim();
    const end = windowEnd.trim();
    if (!start || !end) {
      setBanner({
        tone: "warning",
        message: t`请填写完整的补算时间窗口（开始与结束时间）。`,
      });
      return;
    }
    setBusyAction("backfill");
    setBanner(null);
    try {
      const result = await remediationRpc.backfillSource({
        sourceId: selectedSourceId,
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        window: { start, end },
        useSyntheticDemo,
      });
      setRunSummary({
        mode: "backfill",
        snapshotId: result.snapshotId,
        findingsCount: result.findingsCount,
        createdCount: result.createdCases.length,
        updatedCount: result.updatedCases.length,
        notificationsCount: result.notificationsSent.length,
        proposalsCount: result.generatedProposals.length,
        strippedFields: result.strippedFields,
        skippedFromInspection: result.skippedFromInspection,
        filteredOutOfWindow: result.filteredOutOfWindow,
        hindsight: result.hindsight,
      });
      await loadAll(caseStatusFilter);
      setBanner({
        tone: result.hindsight.status === "degraded" ? "warning" : "success",
        message: t`已完成窗口补算（快照 ${result.snapshotId}）：新建 ${result.createdCases.length} 条，去重更新 ${result.updatedCases.length} 条，窗口外过滤 ${result.filteredOutOfWindow} 条。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`执行窗口补算失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCheckEscalations() {
    if (!canManage) return;
    const step = Number.parseInt(escalationStepMinutes, 10);
    setBusyAction("escalations");
    setBanner(null);
    try {
      const result = await remediationRpc.checkEscalations({
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        ...(escalationOwnerId.trim() ? { escalationOwnerId: escalationOwnerId.trim() } : {}),
        ...(Number.isFinite(step) && step > 0 ? { escalationStepMinutes: step } : {}),
      });
      await loadAll(caseStatusFilter);
      setBanner({
        tone: result.escalatedCases.length > 0 ? "warning" : "success",
        message:
          result.escalatedCases.length > 0
            ? t`超时升级检查完成：已升级 ${result.escalatedCases.length} 条超时整改单，并发送 ${result.notificationsSent.length} 条升级提醒。`
            : t`超时升级检查完成：当前无新增超时整改单。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`执行超时升级检查失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleHandoffSubmit(caseId: string) {
    if (!canManage) return;
    const toOwnerId = handoffToOwner.trim();
    const reason = handoffReason.trim();
    if (!toOwnerId || !reason) {
      setBanner({
        tone: "warning",
        message: t`请填写目标责任人与移交原因。`,
      });
      return;
    }
    setBusyAction(`handoff:${caseId}`);
    setBanner(null);
    try {
      const result = await remediationRpc.handoffCase({
        caseId,
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        toOwnerId,
        reason,
      });
      setCases((current) =>
        current.map((item) => (item.id === result.updatedCase.id ? result.updatedCase : item)),
      );
      setActiveCaseAction(null);
      setHandoffToOwner("");
      setHandoffReason("");
      setBanner({
        tone: "success",
        message: t`已将整改单 ${result.updatedCase.ticketId} 移交给 ${result.updatedCase.ownerId}。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`移交责任人失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleEvidenceSubmit(caseId: string) {
    if (!canManage) return;
    const summary = remediationSummary.trim();
    const evidenceRefs = parseCommaList(remediationEvidenceText);
    if (!summary || evidenceRefs.length === 0) {
      setBanner({
        tone: "warning",
        message: t`请填写整改说明并至少提供一项证据引用。`,
      });
      return;
    }
    setBusyAction(`submit:${caseId}`);
    setBanner(null);
    try {
      const updated = await remediationRpc.submitRemediation({
        caseId,
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        summary,
        evidenceRefs,
        ...(remediationNotes.trim() ? { acceptanceNotes: remediationNotes.trim() } : {}),
      });
      setCases((current) => current.map((item) => (item.id === updated.id ? updated : item)));
      setActiveCaseAction(null);
      setRemediationSummary("");
      setRemediationEvidenceText("");
      setRemediationNotes("");
      setBanner({
        tone: "success",
        message: t`已提交整改证据，整改单 ${updated.ticketId} 进入待复核状态。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`提交整改证据失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyAndClose(item: RemediationCase) {
    if (!canManage) return;
    setBusyAction(`verify:${item.id}`);
    setBanner(null);
    try {
      const resolvedSourceId = item.sourceId ?? (selectedSourceId || undefined);
      const result = await remediationRpc.verifyAndCloseCase({
        caseId: item.id,
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        useSyntheticRecompute: useSyntheticDemo,
        ...(resolvedSourceId ? { sourceId: resolvedSourceId } : {}),
        requireIndependentReviewer,
      });
      setCases((current) =>
        current.map((entry) => (entry.id === result.closedCase.id ? result.closedCase : entry)),
      );
      setBanner({
        tone: result.hindsight.status === "degraded" ? "warning" : "success",
        message: t`整改单 ${result.closedCase.ticketId} 已通过复算核验并结案（快照 ${result.verificationSnapshotId} · ${formatHindsightLabel(result.hindsight)}）。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`复算核验并结案失败`));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleGenerateProposals() {
    if (!canManage) return;
    const threshold = Number.parseInt(recurrenceThreshold, 10);
    setBusyAction("proposals");
    setBanner(null);
    try {
      const result = await remediationRpc.generateProposals({
        ...(spaceIds.length > 0 ? { spaceIds } : {}),
        ...(Number.isFinite(threshold) && threshold > 0 ? { recurrenceThreshold: threshold } : {}),
      });
      setProposals(result.items);
      setBanner({
        tone: "success",
        message: t`已完成重复异常归纳，当前共有 ${result.items.length} 条待审核能力改进提案。`,
      });
    } catch (error) {
      setBanner(formatActionError(error, t`生成改进提案失败`));
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && sources.length === 0 && cases.length === 0 && proposals.length === 0) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border p-10">
        <Spinner aria-label={t`正在加载经营源与整改复核数据`} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="remediation-workflow-panel">
      {!canManage ? (
        <Notice tone="warning">
          <Trans>当前为只读视图，仅空间或组织管理员可执行经营源授权、巡检补算与整改核验。</Trans>
        </Notice>
      ) : null}

      {loadError ? (
        <Notice tone="error">
          {loadError}{" "}
          <Button type="button" variant="text" onClick={() => void loadAll(caseStatusFilter)}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      ) : null}

      {banner ? <Notice tone={banner.tone}>{banner.message}</Notice> : null}

      {/* 1. 经营源授权管理 */}
      <section className="flex flex-col gap-3" data-testid="remediation-sources-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Database className="size-4 text-muted-foreground" />
            <SectionHeading as="h2" variant="title">
              <Trans>经营源授权管理</Trans>
            </SectionHeading>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loading || busyAction !== null}
            onClick={() => void loadAll(caseStatusFilter)}
          >
            <RefreshCw className="size-3.5" />
            <Trans>刷新数据</Trans>
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="flex flex-col gap-3 xl:col-span-7">
            {sources.length === 0 ? (
              <Empty className="border border-border">
                <EmptyHeader>
                  <EmptyTitle>
                    <Trans>尚未接入经营源</Trans>
                  </EmptyTitle>
                  <EmptyDescription>
                    <Trans>在右侧登记只读经营源授权后，即可触发定时或事件巡检。</Trans>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              sources.map((item) => {
                const isRevoking = revokingSourceId === item.id;
                return (
                  <Card key={item.id} size="sm" data-testid={`remediation-source-${item.id}`}>
                    <CardHeader>
                      <CardTitle className="flex flex-wrap items-center gap-2">
                        <span>{item.name}</span>
                        <Badge variant={item.status === "active" ? "default" : "destructive"}>
                          {item.status === "active" ? <Trans>生效中</Trans> : <Trans>已撤销</Trans>}
                        </Badge>
                        <Badge variant="outline">{connectorLabels[item.connectorKind]}</Badge>
                        <Badge variant="secondary">{sourceDomainLabels[item.source]}</Badge>
                      </CardTitle>
                      <CardDescription>
                        <Trans>
                          凭据引用 {item.credentialRef} · 时区 {item.timeZone} ·{" "}
                          {item.backfillSupported ? t`支持窗口补算` : t`仅实时巡检`}
                        </Trans>
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 text-body-sm">
                      <div className="text-muted-foreground">
                        <Trans>允许字段：{item.allowedFields.join(", ")}</Trans>
                      </div>
                      {item.status === "revoked" && item.revokeReason ? (
                        <Notice tone="error">
                          <Trans>撤销原因：{item.revokeReason}</Trans>
                        </Notice>
                      ) : null}
                      {isRevoking ? (
                        <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                          <Input
                            aria-label={t`撤销授权原因`}
                            placeholder={t`请填写撤销原因（必填）`}
                            value={revokeReason}
                            disabled={busyAction !== null}
                            onChange={(event) => setRevokeReason(event.target.value)}
                          />
                          <div className="flex justify-end gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyAction !== null}
                              onClick={() => {
                                setRevokingSourceId(null);
                                setRevokeReason("");
                              }}
                            >
                              <Trans>取消</Trans>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="destructive"
                              disabled={busyAction !== null}
                              onClick={() => void handleConfirmRevoke(item.id)}
                            >
                              <Trans>确认撤销</Trans>
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </CardContent>
                    {item.status === "active" && !isRevoking ? (
                      <CardFooter className="justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          disabled={!canManage || busyAction !== null}
                          onClick={() => {
                            setRevokingSourceId(item.id);
                            setRevokeReason("");
                          }}
                        >
                          <Trans>撤销授权</Trans>
                        </Button>
                      </CardFooter>
                    ) : null}
                  </Card>
                );
              })
            )}
          </div>

          <Card size="sm" className="xl:col-span-5" data-testid="remediation-register-source-card">
            <CardHeader>
              <CardTitle>
                <Trans>新建经营源授权</Trans>
              </CardTitle>
              <CardDescription>
                <Trans>仅登记凭据引用名与只读字段白名单，不保存明文密钥。</Trans>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-body-sm">
              <div className="space-y-1">
                <FieldLabel
                  htmlFor={sourceNameId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>经营源名称</Trans>
                </FieldLabel>
                <Input
                  id={sourceNameId}
                  aria-label={t`经营源名称`}
                  placeholder={t`例如：一厂 ERP 排产只读库`}
                  value={sourceName}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setSourceName(event.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <span className="block text-muted-foreground">
                    <Trans>业务域</Trans>
                  </span>
                  <OptionSelect
                    aria-label={t`业务域`}
                    value={sourceDomain}
                    options={sourceDomainOptions}
                    disabled={!canManage || busyAction !== null}
                    onValueChange={handleSourceDomainChange}
                  />
                </div>
                <div className="space-y-1">
                  <span className="block text-muted-foreground">
                    <Trans>连接类型</Trans>
                  </span>
                  <OptionSelect
                    aria-label={t`连接类型`}
                    value={connectorKind}
                    options={connectorOptions}
                    disabled={!canManage || busyAction !== null}
                    onValueChange={setConnectorKind}
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor={credentialRefId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>凭据引用名</Trans>
                  </FieldLabel>
                  <Input
                    id={credentialRefId}
                    aria-label={t`凭据引用名`}
                    value={credentialRef}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setCredentialRef(event.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <FieldLabel
                    htmlFor={timeZoneId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>时区</Trans>
                  </FieldLabel>
                  <Input
                    id={timeZoneId}
                    aria-label={t`时区`}
                    value={timeZone}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setTimeZone(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor={allowedFieldsId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>允许字段（逗号分隔）</Trans>
                </FieldLabel>
                <Textarea
                  id={allowedFieldsId}
                  aria-label={t`允许字段`}
                  rows={2}
                  value={allowedFieldsText}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => setAllowedFieldsText(event.target.value)}
                />
              </div>
              <div className="flex items-center justify-between gap-2 pt-1">
                <FieldLabel
                  htmlFor={backfillSupportedSwitchId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>允许按时间窗口补算</Trans>
                </FieldLabel>
                <Switch
                  id={backfillSupportedSwitchId}
                  aria-label={t`允许按时间窗口补算`}
                  checked={backfillSupported}
                  disabled={!canManage || busyAction !== null}
                  onCheckedChange={setBackfillSupported}
                />
              </div>
            </CardContent>
            <CardFooter className="justify-end">
              <Button
                type="button"
                disabled={!canManage || busyAction !== null}
                onClick={() => void handleRegisterSource()}
              >
                {busyAction === "registerSource" ? (
                  <Trans>正在授权…</Trans>
                ) : (
                  <Trans>登记经营源授权</Trans>
                )}
              </Button>
            </CardFooter>
          </Card>
        </div>
      </section>

      {/* 2. 巡检与补算操作 */}
      <section className="flex flex-col gap-3" data-testid="remediation-run-section">
        <div className="flex items-center gap-2">
          <Play className="size-4 text-muted-foreground" />
          <SectionHeading as="h2" variant="title">
            <Trans>巡检触发、窗口补算与超时升级</Trans>
          </SectionHeading>
        </div>

        <Card size="sm">
          <CardContent className="flex flex-col gap-4 pt-4 text-body-sm">
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-56 flex-1 space-y-1">
                <span className="block text-muted-foreground">
                  <Trans>目标生效经营源</Trans>
                </span>
                {activeSourceOptions.length > 0 ? (
                  <OptionSelect
                    aria-label={t`目标生效经营源`}
                    value={selectedSourceId}
                    options={activeSourceOptions}
                    disabled={!canManage || busyAction !== null}
                    onValueChange={setSelectedSourceId}
                  />
                ) : (
                  <div className="rounded-lg border border-border px-3 py-2 text-muted-foreground">
                    <Trans>暂无生效中的经营源</Trans>
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 pb-1.5">
                <Switch
                  id={syntheticDemoSwitchId}
                  aria-label={t`使用合成演示数据`}
                  checked={useSyntheticDemo}
                  disabled={!canManage || busyAction !== null}
                  onCheckedChange={setUseSyntheticDemo}
                />
                <FieldLabel
                  htmlFor={syntheticDemoSwitchId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>使用合成演示数据</Trans>
                </FieldLabel>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={!canManage || !selectedSourceId || busyAction !== null}
                  onClick={() => void handleTriggerInspection("event")}
                >
                  <Trans>事件巡检</Trans>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!canManage || !selectedSourceId || busyAction !== null}
                  onClick={() => void handleTriggerInspection("calendar")}
                >
                  <Trans>日历巡检</Trans>
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 border-t border-border pt-3 lg:grid-cols-12">
              <div className="flex flex-wrap items-end gap-2 lg:col-span-7">
                <div className="min-w-44 flex-1 space-y-1">
                  <FieldLabel
                    htmlFor={windowStartId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>补算开始时间</Trans>
                  </FieldLabel>
                  <Input
                    id={windowStartId}
                    aria-label={t`补算开始时间`}
                    value={windowStart}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setWindowStart(event.target.value)}
                  />
                </div>
                <div className="min-w-44 flex-1 space-y-1">
                  <FieldLabel
                    htmlFor={windowEndId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>补算结束时间</Trans>
                  </FieldLabel>
                  <Input
                    id={windowEndId}
                    aria-label={t`补算结束时间`}
                    value={windowEnd}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setWindowEnd(event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canManage || !selectedSourceId || busyAction !== null}
                  onClick={() => void handleBackfill()}
                >
                  <History className="size-3.5" />
                  <Trans>窗口补算</Trans>
                </Button>
              </div>

              <div className="flex flex-wrap items-end gap-2 lg:col-span-5">
                <div className="min-w-28 flex-1 space-y-1">
                  <FieldLabel
                    htmlFor={escalationOwnerInputId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>升级接管人</Trans>
                  </FieldLabel>
                  <Input
                    id={escalationOwnerInputId}
                    aria-label={t`升级接管人`}
                    value={escalationOwnerId}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setEscalationOwnerId(event.target.value)}
                  />
                </div>
                <div className="w-24 space-y-1">
                  <FieldLabel
                    htmlFor={escalationStepInputId}
                    className="text-body-sm font-normal text-muted-foreground"
                  >
                    <Trans>步长(分)</Trans>
                  </FieldLabel>
                  <Input
                    id={escalationStepInputId}
                    aria-label={t`升级步长`}
                    type="number"
                    min={1}
                    value={escalationStepMinutes}
                    disabled={!canManage || busyAction !== null}
                    onChange={(event) => setEscalationStepMinutes(event.target.value)}
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!canManage || busyAction !== null}
                  onClick={() => void handleCheckEscalations()}
                >
                  <Clock className="size-3.5" />
                  <Trans>执行超时升级检查</Trans>
                </Button>
              </div>
            </div>

            {runSummary ? (
              <div
                data-testid="remediation-run-summary"
                className="flex flex-col gap-1.5 rounded-lg border border-border bg-muted/30 p-3"
              >
                <div className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                  <span>
                    <Trans>
                      最近{triggerLabels[runSummary.mode]}结果 · 快照 {runSummary.snapshotId}
                    </Trans>
                  </span>
                  <Badge
                    variant={
                      runSummary.hindsight.status === "degraded" ? "destructive" : "secondary"
                    }
                  >
                    {formatHindsightLabel(runSummary.hindsight)}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                  <span>
                    <Trans>命中发现 {runSummary.findingsCount} 条</Trans>
                  </span>
                  <span>
                    <Trans>新建工单 {runSummary.createdCount} 条</Trans>
                  </span>
                  <span>
                    <Trans>去重更新 {runSummary.updatedCount} 条</Trans>
                  </span>
                  <span>
                    <Trans>发送通知 {runSummary.notificationsCount} 条</Trans>
                  </span>
                  <span>
                    <Trans>跳过自产记录 {runSummary.skippedFromInspection} 条</Trans>
                  </span>
                  {runSummary.filteredOutOfWindow !== undefined ? (
                    <span>
                      <Trans>窗口外过滤 {runSummary.filteredOutOfWindow} 条</Trans>
                    </span>
                  ) : null}
                </div>
                <div className="text-muted-foreground">
                  <Trans>
                    脱敏剔除字段：
                    {runSummary.strippedFields.length > 0
                      ? runSummary.strippedFields.join(", ")
                      : t`无`}
                  </Trans>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </section>

      {/* 3. 整改工单闭环列表 */}
      <section className="flex flex-col gap-3" data-testid="remediation-cases-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-muted-foreground" />
            <SectionHeading as="h2" variant="title">
              <Trans>整改工单闭环列表</Trans>
            </SectionHeading>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2 text-body-sm">
              <Switch
                id={independentReviewerSwitchId}
                aria-label={t`核验要求独立复核人`}
                checked={requireIndependentReviewer}
                disabled={!canManage || busyAction !== null}
                onCheckedChange={setRequireIndependentReviewer}
              />
              <FieldLabel
                htmlFor={independentReviewerSwitchId}
                className="text-body-sm font-normal text-muted-foreground"
              >
                <Trans>要求独立复核人</Trans>
              </FieldLabel>
            </div>
            <div className="w-36">
              <OptionSelect
                aria-label={t`筛选整改单状态`}
                value={caseStatusFilter}
                options={caseStatusFilterOptions}
                onValueChange={setCaseStatusFilter}
                size="sm"
              />
            </div>
          </div>
        </div>

        {cases.length === 0 ? (
          <Empty className="border border-border">
            <EmptyHeader>
              <EmptyTitle>
                <Trans>当前条件下暂无整改工单</Trans>
              </EmptyTitle>
              <EmptyDescription>
                <Trans>触发巡检发现风险异常后，将自动去重并生成带 SLA 的整改工单。</Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-3">
            {cases.map((item) => {
              const spaceLabel = spaceNameMap.get(item.spaceId) ?? item.spaceId;
              const latestRecheck = item.rechecks.at(-1);
              const latestHandoff = item.handoffs.at(-1);
              const latestSubmission = item.submissions.at(-1);
              const isHandoffOpen =
                activeCaseAction?.caseId === item.id && activeCaseAction.kind === "handoff";
              const isSubmitOpen =
                activeCaseAction?.caseId === item.id && activeCaseAction.kind === "submit";

              return (
                <Card key={item.id} size="sm" data-testid={`remediation-case-${item.id}`}>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <span className="font-mono">{item.ticketId}</span>
                      <Badge variant={caseStatusBadgeVariant(item.status)}>
                        {caseStatusLabels[item.status]}
                      </Badge>
                      <Badge variant="outline">{sourceDomainLabels[item.source]}</Badge>
                    </CardTitle>
                    <CardDescription>
                      <Trans>
                        指纹 {item.fingerprint} · 空间 {spaceLabel} · 责任人 {item.ownerId} · SLA{" "}
                        {formatTimestamp(item.dueAt)} · 周期 #{item.cycle}
                      </Trans>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2 text-body-sm">
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
                      <span>
                        <Trans>
                          指标 {item.fingerprintParts.metricKey} / 对象{" "}
                          {item.fingerprintParts.entityKey}
                        </Trans>
                      </span>
                      <span>
                        <Trans>复查 {item.rechecks.length} 次</Trans>
                      </span>
                      <span>
                        <Trans>移交 {item.handoffs.length} 次</Trans>
                      </span>
                      {item.verificationSnapshotId ? (
                        <span>
                          <Trans>核验快照 {item.verificationSnapshotId}</Trans>
                        </span>
                      ) : null}
                    </div>

                    {latestRecheck ? (
                      <div className="text-muted-foreground">
                        <Trans>
                          最近复查：{triggerLabels[latestRecheck.trigger]}（快照{" "}
                          {latestRecheck.snapshotId}，
                          {latestRecheck.stillExceedsThreshold ? t`仍超阈值` : t`已达标`}）
                        </Trans>
                      </div>
                    ) : null}

                    {latestHandoff ? (
                      <div className="text-muted-foreground">
                        <Trans>
                          最近移交：{latestHandoff.fromOwnerId ?? "未指定"} →{" "}
                          {latestHandoff.toOwnerId}
                          （原因：{latestHandoff.reason}）
                        </Trans>
                      </div>
                    ) : null}

                    {item.escalations.length > 0 ? (
                      <div className="flex items-center gap-1.5 text-warning">
                        <AlertTriangle className="size-3.5 shrink-0" />
                        <span>
                          <Trans>
                            已升级至 L{item.escalations.at(-1)?.level}（接管人{" "}
                            {item.escalations.at(-1)?.escalatedTo}，超时{" "}
                            {item.escalations.at(-1)?.overdueMinutes} 分钟）
                          </Trans>
                        </span>
                      </div>
                    ) : null}

                    {latestSubmission ? (
                      <div className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-muted-foreground">
                        <Trans>
                          最新整改提交：{latestSubmission.summary}（证据：
                          {latestSubmission.evidenceRefs.join(", ")}）
                        </Trans>
                      </div>
                    ) : null}

                    {isHandoffOpen ? (
                      <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                          <Input
                            aria-label={t`目标责任人`}
                            placeholder={t`目标责任人 ID`}
                            value={handoffToOwner}
                            disabled={busyAction !== null}
                            onChange={(event) => setHandoffToOwner(event.target.value)}
                          />
                          <Input
                            aria-label={t`移交原因`}
                            placeholder={t`移交原因`}
                            value={handoffReason}
                            disabled={busyAction !== null}
                            onChange={(event) => setHandoffReason(event.target.value)}
                          />
                        </div>
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={() => setActiveCaseAction(null)}
                          >
                            <Trans>取消</Trans>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleHandoffSubmit(item.id)}
                          >
                            <Trans>确认移交</Trans>
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {isSubmitOpen ? (
                      <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                        <Textarea
                          aria-label={t`整改说明`}
                          rows={2}
                          placeholder={t`说明采取的整改措施`}
                          value={remediationSummary}
                          disabled={busyAction !== null}
                          onChange={(event) => setRemediationSummary(event.target.value)}
                        />
                        <Input
                          aria-label={t`证据引用`}
                          placeholder={t`证据引用编号（逗号分隔，例如 erp-patch-001, log-002）`}
                          value={remediationEvidenceText}
                          disabled={busyAction !== null}
                          onChange={(event) => setRemediationEvidenceText(event.target.value)}
                        />
                        <Input
                          aria-label={t`验收备注`}
                          placeholder={t`验收备注（可选）`}
                          value={remediationNotes}
                          disabled={busyAction !== null}
                          onChange={(event) => setRemediationNotes(event.target.value)}
                        />
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={() => setActiveCaseAction(null)}
                          >
                            <Trans>取消</Trans>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyAction !== null}
                            onClick={() => void handleEvidenceSubmit(item.id)}
                          >
                            <Trans>确认提交证据</Trans>
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </CardContent>
                  <CardFooter className="flex-wrap justify-end gap-2">
                    {item.status !== "closed" ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={!canManage || busyAction !== null}
                          onClick={() => {
                            setActiveCaseAction({ caseId: item.id, kind: "handoff" });
                            setHandoffToOwner("");
                            setHandoffReason("");
                          }}
                        >
                          <UserCheck className="size-3.5" />
                          <Trans>移交责任人</Trans>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          disabled={!canManage || busyAction !== null}
                          onClick={() => {
                            setActiveCaseAction({ caseId: item.id, kind: "submit" });
                            setRemediationSummary("");
                            setRemediationEvidenceText("");
                            setRemediationNotes("");
                          }}
                        >
                          <Trans>提交整改证据</Trans>
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={!canManage || busyAction !== null}
                          onClick={() => void handleVerifyAndClose(item)}
                        >
                          <CheckCircle2 className="size-3.5" />
                          <Trans>复算核验并结案</Trans>
                        </Button>
                      </>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-body-sm text-success">
                        <CheckCircle2 className="size-3.5" />
                        <Trans>已通过复算核验闭环</Trans>
                      </span>
                    )}
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        )}
      </section>

      {/* 4. 能力改进提案区 */}
      <section className="flex flex-col gap-3" data-testid="remediation-proposals-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-muted-foreground" />
            <SectionHeading as="h2" variant="title">
              <Trans>能力改进提案</Trans>
            </SectionHeading>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-body-sm">
            <FieldLabel
              htmlFor={recurrenceThresholdInputId}
              className="text-body-sm font-normal text-muted-foreground"
            >
              <Trans>复发阈值</Trans>
            </FieldLabel>
            <Input
              id={recurrenceThresholdInputId}
              aria-label={t`复发阈值`}
              type="number"
              min={1}
              className="w-20"
              value={recurrenceThreshold}
              disabled={!canManage || busyAction !== null}
              onChange={(event) => setRecurrenceThreshold(event.target.value)}
            />
            <Button
              type="button"
              size="sm"
              disabled={!canManage || busyAction !== null}
              onClick={() => void handleGenerateProposals()}
            >
              {busyAction === "proposals" ? <Trans>正在生成…</Trans> : <Trans>生成改进提案</Trans>}
            </Button>
          </div>
        </div>

        {proposals.length === 0 ? (
          <Empty className="border border-border">
            <EmptyHeader>
              <EmptyTitle>
                <Trans>暂无能力改进提案</Trans>
              </EmptyTitle>
              <EmptyDescription>
                <Trans>同类异常重复发生达到阈值后，可归纳生成待审改进提案。</Trans>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {proposals.map((proposal) => (
              <Card key={proposal.id} size="sm" data-testid={`remediation-proposal-${proposal.id}`}>
                <CardHeader>
                  <CardTitle className="flex flex-wrap items-center gap-2">
                    <span>{proposal.title}</span>
                    <Badge variant="outline">
                      <Trans>草稿 · 待人工审核</Trans>
                    </Badge>
                  </CardTitle>
                  <CardDescription>
                    <Trans>
                      重复 {proposal.recurrenceCount} 次 · 指标 {proposal.metricKey} · 关联工单{" "}
                      {proposal.ticketIds.join(", ") || "暂无"}
                    </Trans>
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-2 text-body-sm">
                  <div className="flex flex-wrap gap-1.5">
                    {proposal.targetKinds.map((kind) => (
                      <Badge key={kind} variant="secondary">
                        {targetKindLabels[kind]}
                      </Badge>
                    ))}
                  </div>
                  <p className="text-muted-foreground">{proposal.problemSummary}</p>
                  <p className="text-foreground">
                    <Trans>建议护栏：{proposal.proposedGuardrail}</Trans>
                  </p>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
