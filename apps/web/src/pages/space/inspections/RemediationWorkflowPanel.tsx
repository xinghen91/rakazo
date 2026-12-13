import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AuthorizedBusinessSource,
  BusinessSourceConnectorKind,
  CapabilityImprovementProposal,
  CapabilityProposalTargetKind,
  ExternalMemorySyncState,
  InspectionSource,
  RemediationCase,
  RemediationStatus,
  RemediationTriggerKind,
} from "@rakazo/core";
import { Button, Spinner } from "@rakazo/ui-web";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import { CasesSection } from "./remediation/CasesSection";
import { ProposalsSection } from "./remediation/ProposalsSection";
import { RunSection } from "./remediation/RunSection";
import { SourcesSection } from "./remediation/SourcesSection";
import type {
  ActiveCaseAction,
  BannerState,
  CaseStatusFilter,
  InspectionRemediationRpc,
  RunSummaryState,
  SpaceOption,
} from "./remediation/shared";
import {
  DEFAULT_ALLOWED_FIELDS,
  defaultWindowDates,
  getRemediationRpc,
  isPermissionError,
  parseCommaList,
} from "./remediation/shared";

type RemediationAction = {
  key: string;
  fallback: string;
  execute: (client: InspectionRemediationRpc) => Promise<() => Promise<void> | void>;
};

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
  const initialWindow = useMemo(defaultWindowDates, []);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [banner, setBanner] = useState<BannerState>(null);

  const [sources, setSources] = useState<AuthorizedBusinessSource[]>([]);
  const [cases, setCases] = useState<RemediationCase[]>([]);
  const [proposals, setProposals] = useState<CapabilityImprovementProposal[]>([]);
  const [caseStatusFilter, setCaseStatusFilter] = useState<CaseStatusFilter>("all");

  const [sourceDomain, setSourceDomain] = useState<InspectionSource>("manufacturing");
  const [sourceName, setSourceName] = useState("");
  const [connectorKind, setConnectorKind] = useState<BusinessSourceConnectorKind>("readonly_db");
  const [credentialRef, setCredentialRef] = useState("vault://erp/readonly-prod");
  const [allowedFieldsText, setAllowedFieldsText] = useState(DEFAULT_ALLOWED_FIELDS.manufacturing);
  const [timeZone, setTimeZone] = useState("Asia/Shanghai");
  const [backfillSupported, setBackfillSupported] = useState(true);

  const [revokingSourceId, setRevokingSourceId] = useState<string | null>(null);
  const [revokeReason, setRevokeReason] = useState("");

  const [selectedSourceId, setSelectedSourceId] = useState<string>("");
  const [useSyntheticDemo, setUseSyntheticDemo] = useState(true);
  const [windowStart, setWindowStart] = useState(initialWindow.start);
  const [windowEnd, setWindowEnd] = useState(initialWindow.end);
  const [escalationOwnerId, setEscalationOwnerId] = useState("ops-director");
  const [escalationStepMinutes, setEscalationStepMinutes] = useState("60");
  const [runSummary, setRunSummary] = useState<RunSummaryState | null>(null);

  const [activeCaseAction, setActiveCaseAction] = useState<ActiveCaseAction>(null);
  const [handoffToOwner, setHandoffToOwner] = useState("");
  const [handoffReason, setHandoffReason] = useState("");
  const [remediationSummary, setRemediationSummary] = useState("");
  const [remediationEvidenceText, setRemediationEvidenceText] = useState("");
  const [remediationNotes, setRemediationNotes] = useState("");
  const [requireIndependentReviewer, setRequireIndependentReviewer] = useState(true);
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

  function formatMemorySyncLabel(state: ExternalMemorySyncState): string {
    if (state.status === "synced") return t`外部记忆已同步`;
    if (state.status === "degraded") {
      return state.reason
        ? t`外部记忆降级（${state.reason}），主流程不受影响`
        : t`外部记忆降级，主流程不受影响`;
    }
    return t`外部记忆未启用`;
  }

  const actionSave = useSave<RemediationAction, () => Promise<void> | void>({
    save: async (action, client) => {
      setBanner(null);
      return action.execute(getRemediationRpc(client));
    },
    onSaved: async (applyResult) => {
      await applyResult();
    },
    onFailed: (error, action) => {
      setBanner(formatActionError(error, action.fallback));
    },
  });
  const busyAction = actionSave.pending ? (actionSave.input?.key ?? null) : null;

  function handleSourceDomainChange(next: InspectionSource) {
    setSourceDomain(next);
    setAllowedFieldsText(DEFAULT_ALLOWED_FIELDS[next]);
  }

  function handleRegisterSource() {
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
    actionSave.run({
      key: "registerSource",
      fallback: t`新建经营源授权失败`,
      execute: async (client) => {
        const created = await client.registerSource({
          spaceIds: spaceIds.length > 0 ? spaceIds : ["space-default"],
          source: sourceDomain,
          name,
          connectorKind,
          credentialRef: cred,
          allowedFields,
          timeZone: timeZone.trim() || "Asia/Shanghai",
          backfillSupported,
        });
        return () => {
          setSources((current) => [created, ...current.filter((item) => item.id !== created.id)]);
          setSelectedSourceId(created.id);
          setSourceName("");
          setBanner({
            tone: "success",
            message: t`已新增经营源授权「${created.name}」（凭据引用 ${created.credentialRef}）。`,
          });
        };
      },
    });
  }

  function handleConfirmRevoke(sourceId: string) {
    if (!canManage) return;
    const reason = revokeReason.trim();
    if (!reason) {
      setBanner({
        tone: "warning",
        message: t`请填写撤销授权原因后再确认撤销。`,
      });
      return;
    }
    actionSave.run({
      key: `revoke:${sourceId}`,
      fallback: t`撤销经营源授权失败`,
      execute: async (client) => {
        const revoked = await client.revokeSource({ sourceId, reason });
        return () => {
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
        };
      },
    });
  }

  function handleTriggerInspection(trigger: "event" | "calendar") {
    if (!canManage || !selectedSourceId) return;
    actionSave.run({
      key: `trigger:${trigger}`,
      fallback: t`执行巡检失败`,
      execute: async (client) => {
        const result = await client.triggerInspection({
          sourceId: selectedSourceId,
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          trigger,
          useSyntheticDemo,
        });
        return async () => {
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
            memorySync: result.memorySync,
          });
          await loadAll(caseStatusFilter);
          setBanner({
            tone: result.memorySync.status === "degraded" ? "warning" : "success",
            message: t`已完成${triggerLabels[trigger]}（快照 ${result.snapshotId}）：新建整改单 ${result.createdCases.length} 条，去重更新 ${result.updatedCases.length} 条。`,
          });
        };
      },
    });
  }

  function handleBackfill() {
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
    actionSave.run({
      key: "backfill",
      fallback: t`执行窗口补算失败`,
      execute: async (client) => {
        const result = await client.backfillSource({
          sourceId: selectedSourceId,
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          window: { start, end },
          useSyntheticDemo,
        });
        return async () => {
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
            memorySync: result.memorySync,
          });
          await loadAll(caseStatusFilter);
          setBanner({
            tone: result.memorySync.status === "degraded" ? "warning" : "success",
            message: t`已完成窗口补算（快照 ${result.snapshotId}）：新建 ${result.createdCases.length} 条，去重更新 ${result.updatedCases.length} 条，窗口外过滤 ${result.filteredOutOfWindow} 条。`,
          });
        };
      },
    });
  }

  function handleCheckEscalations() {
    if (!canManage) return;
    const step = Number.parseInt(escalationStepMinutes, 10);
    actionSave.run({
      key: "escalations",
      fallback: t`执行超时升级检查失败`,
      execute: async (client) => {
        const result = await client.checkEscalations({
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          ...(escalationOwnerId.trim() ? { escalationOwnerId: escalationOwnerId.trim() } : {}),
          ...(Number.isFinite(step) && step > 0 ? { escalationStepMinutes: step } : {}),
        });
        return async () => {
          await loadAll(caseStatusFilter);
          setBanner({
            tone: result.escalatedCases.length > 0 ? "warning" : "success",
            message:
              result.escalatedCases.length > 0
                ? t`超时升级检查完成：已升级 ${result.escalatedCases.length} 条超时整改单，并发送 ${result.notificationsSent.length} 条升级提醒。`
                : t`超时升级检查完成：当前无新增超时整改单。`,
          });
        };
      },
    });
  }

  function handleHandoffSubmit(caseId: string) {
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
    actionSave.run({
      key: `handoff:${caseId}`,
      fallback: t`移交责任人失败`,
      execute: async (client) => {
        const result = await client.handoffCase({
          caseId,
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          toOwnerId,
          reason,
        });
        return () => {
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
        };
      },
    });
  }

  function handleEvidenceSubmit(caseId: string) {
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
    actionSave.run({
      key: `submit:${caseId}`,
      fallback: t`提交整改证据失败`,
      execute: async (client) => {
        const updated = await client.submitRemediation({
          caseId,
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          summary,
          evidenceRefs,
          ...(remediationNotes.trim() ? { acceptanceNotes: remediationNotes.trim() } : {}),
        });
        return () => {
          setCases((current) => current.map((item) => (item.id === updated.id ? updated : item)));
          setActiveCaseAction(null);
          setRemediationSummary("");
          setRemediationEvidenceText("");
          setRemediationNotes("");
          setBanner({
            tone: "success",
            message: t`已提交整改证据，整改单 ${updated.ticketId} 进入待复核状态。`,
          });
        };
      },
    });
  }

  function handleVerifyAndClose(item: RemediationCase) {
    if (!canManage) return;
    const resolvedSourceId = item.sourceId ?? (selectedSourceId || undefined);
    actionSave.run({
      key: `verify:${item.id}`,
      fallback: t`复算核验并结案失败`,
      execute: async (client) => {
        const result = await client.verifyAndCloseCase({
          caseId: item.id,
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          useSyntheticRecompute: useSyntheticDemo,
          ...(resolvedSourceId ? { sourceId: resolvedSourceId } : {}),
          requireIndependentReviewer,
        });
        return () => {
          setCases((current) =>
            current.map((entry) => (entry.id === result.closedCase.id ? result.closedCase : entry)),
          );
          setBanner({
            tone: result.memorySync.status === "degraded" ? "warning" : "success",
            message: t`整改单 ${result.closedCase.ticketId} 已通过复算核验并结案（快照 ${result.verificationSnapshotId}，${formatMemorySyncLabel(result.memorySync)}）。`,
          });
        };
      },
    });
  }

  function handleGenerateProposals() {
    if (!canManage) return;
    const threshold = Number.parseInt(recurrenceThreshold, 10);
    actionSave.run({
      key: "proposals",
      fallback: t`生成改进提案失败`,
      execute: async (client) => {
        const result = await client.generateProposals({
          ...(spaceIds.length > 0 ? { spaceIds } : {}),
          ...(Number.isFinite(threshold) && threshold > 0
            ? { recurrenceThreshold: threshold }
            : {}),
        });
        return () => {
          setProposals(result.items);
          setBanner({
            tone: "success",
            message: t`已完成重复异常归纳，当前共有 ${result.items.length} 条待审核能力改进提案。`,
          });
        };
      },
    });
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

      <SourcesSection
        canManage={canManage}
        loading={loading}
        busyAction={busyAction}
        sources={sources}
        sourceDomainLabels={sourceDomainLabels}
        connectorLabels={connectorLabels}
        sourceDomainOptions={sourceDomainOptions}
        connectorOptions={connectorOptions}
        sourceDomain={sourceDomain}
        sourceName={sourceName}
        connectorKind={connectorKind}
        credentialRef={credentialRef}
        allowedFieldsText={allowedFieldsText}
        timeZone={timeZone}
        backfillSupported={backfillSupported}
        revokingSourceId={revokingSourceId}
        revokeReason={revokeReason}
        onRefresh={() => void loadAll(caseStatusFilter)}
        onSourceDomainChange={handleSourceDomainChange}
        onSourceNameChange={setSourceName}
        onConnectorKindChange={setConnectorKind}
        onCredentialRefChange={setCredentialRef}
        onAllowedFieldsTextChange={setAllowedFieldsText}
        onTimeZoneChange={setTimeZone}
        onBackfillSupportedChange={setBackfillSupported}
        onStartRevoke={(id) => {
          setRevokingSourceId(id);
          setRevokeReason("");
        }}
        onCancelRevoke={() => {
          setRevokingSourceId(null);
          setRevokeReason("");
        }}
        onRevokeReasonChange={setRevokeReason}
        onConfirmRevoke={handleConfirmRevoke}
        onRegisterSource={handleRegisterSource}
      />

      <RunSection
        canManage={canManage}
        busyAction={busyAction}
        selectedSourceId={selectedSourceId}
        activeSourceOptions={activeSourceOptions}
        useSyntheticDemo={useSyntheticDemo}
        windowStart={windowStart}
        windowEnd={windowEnd}
        escalationOwnerId={escalationOwnerId}
        escalationStepMinutes={escalationStepMinutes}
        runSummary={runSummary}
        triggerLabels={triggerLabels}
        formatMemorySyncLabel={formatMemorySyncLabel}
        onSelectedSourceIdChange={setSelectedSourceId}
        onUseSyntheticDemoChange={setUseSyntheticDemo}
        onWindowStartChange={setWindowStart}
        onWindowEndChange={setWindowEnd}
        onEscalationOwnerIdChange={setEscalationOwnerId}
        onEscalationStepMinutesChange={setEscalationStepMinutes}
        onTriggerInspection={handleTriggerInspection}
        onBackfill={handleBackfill}
        onCheckEscalations={handleCheckEscalations}
      />

      <CasesSection
        canManage={canManage}
        busyAction={busyAction}
        cases={cases}
        spaceNameMap={spaceNameMap}
        sourceDomainLabels={sourceDomainLabels}
        caseStatusLabels={caseStatusLabels}
        triggerLabels={triggerLabels}
        caseStatusFilter={caseStatusFilter}
        caseStatusFilterOptions={caseStatusFilterOptions}
        requireIndependentReviewer={requireIndependentReviewer}
        activeCaseAction={activeCaseAction}
        handoffToOwner={handoffToOwner}
        handoffReason={handoffReason}
        remediationSummary={remediationSummary}
        remediationEvidenceText={remediationEvidenceText}
        remediationNotes={remediationNotes}
        onRequireIndependentReviewerChange={setRequireIndependentReviewer}
        onCaseStatusFilterChange={setCaseStatusFilter}
        onOpenHandoff={(caseId) => {
          setActiveCaseAction({ caseId, kind: "handoff" });
          setHandoffToOwner("");
          setHandoffReason("");
        }}
        onOpenSubmit={(caseId) => {
          setActiveCaseAction({ caseId, kind: "submit" });
          setRemediationSummary("");
          setRemediationEvidenceText("");
          setRemediationNotes("");
        }}
        onCloseAction={() => setActiveCaseAction(null)}
        onHandoffToOwnerChange={setHandoffToOwner}
        onHandoffReasonChange={setHandoffReason}
        onRemediationSummaryChange={setRemediationSummary}
        onRemediationEvidenceTextChange={setRemediationEvidenceText}
        onRemediationNotesChange={setRemediationNotes}
        onSubmitHandoff={handleHandoffSubmit}
        onSubmitEvidence={handleEvidenceSubmit}
        onVerifyAndClose={handleVerifyAndClose}
      />

      <ProposalsSection
        canManage={canManage}
        busyAction={busyAction}
        proposals={proposals}
        recurrenceThreshold={recurrenceThreshold}
        targetKindLabels={targetKindLabels}
        onRecurrenceThresholdChange={setRecurrenceThreshold}
        onGenerateProposals={handleGenerateProposals}
      />
    </div>
  );
}
