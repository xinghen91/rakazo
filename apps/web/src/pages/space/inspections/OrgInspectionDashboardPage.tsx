import { Trans, useLingui } from "@lingui/react/macro";
import type { RpcOutput } from "@rakazo/contracts";
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FieldError,
  OptionSelect,
  SectionHeading,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@rakazo/ui-web";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Eye,
  Layers,
  Play,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useMemo, useState } from "react";
import "../workspace-shell.css";
import { Notice } from "../../../components/Notice";
import { OverlayDialog } from "../../../components/OverlayDialog";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { RemediationWorkflowPanel } from "./RemediationWorkflowPanel";

type StoredSnapshot = RpcOutput<"inspections/listSnapshots">["items"][number];
type MetricCardData = StoredSnapshot["snapshot"]["cards"][number];
type MetricCardDiff = NonNullable<StoredSnapshot["comparison"]>["cards"][number];
type InspectionFinding = RpcOutput<"inspections/listFindings">["items"][number];
type FindingStatus = InspectionFinding["status"];
type OpenFindingStatus = Exclude<FindingStatus, "resolved">;
type InspectionSource = StoredSnapshot["snapshot"]["source"];
type FindingFilter = "all" | FindingStatus;
type IndustryKey = "manufacturing" | "software" | "service" | "general";
type DashboardTab = "dashboard" | "remediation";
type ActionBanner = { tone: "success" | "warning" | "error"; message: string };
type SpaceSummary = { readonly id: string; readonly name: string };

interface IndustryPreset {
  readonly key: IndustryKey;
  readonly source: InspectionSource;
  readonly industryName: string;
  readonly goals: readonly string[];
  readonly fields: readonly string[];
  readonly conflictFieldMap: Record<string, string>;
}

const INDUSTRY_PRESETS: Record<IndustryKey, IndustryPreset> = {
  manufacturing: {
    key: "manufacturing",
    source: "manufacturing",
    industryName: "制造业",
    goals: ["提升订单可排产比例", "降低缺料与产能受限订单占比"],
    fields: ["qty", "capacity", "unit", "perUnit", "stock", "output"],
    conflictFieldMap: { perUnit: "shared_qty_col", stock: "shared_qty_col" },
  },
  software: {
    key: "software",
    source: "ticket",
    industryName: "软件研发",
    goals: ["降低任务逾期未接单率", "压缩阻塞项平均响应时长"],
    fields: ["acceptedAt", "dueAt", "status", "assigneeId", "severity"],
    conflictFieldMap: { acceptedAt: "shared_time_col", dueAt: "shared_time_col" },
  },
  service: {
    key: "service",
    source: "service",
    industryName: "服务业",
    goals: ["提升首次响应达成率", "消除未分派服务工单积压"],
    fields: ["firstResponseAt", "createdAt", "slaMinutes", "ownerId"],
    conflictFieldMap: { firstResponseAt: "shared_sla_col", createdAt: "shared_sla_col" },
  },
  general: {
    key: "general",
    source: "commitment",
    industryName: "通用",
    goals: ["杜绝未经审批的对外承诺", "追踪高风险阻断尝试闭环"],
    fields: ["approved", "blocked", "status", "amount", "ownerId"],
    conflictFieldMap: { approved: "shared_flag_col", blocked: "shared_flag_col" },
  },
};

function isPermissionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED";
}

function isPercentMetric(card: Pick<MetricCardData, "key" | "denominator">): boolean {
  return card.key === "coverage" || card.key.endsWith("_rate");
}

function formatMetricValue(card: Pick<MetricCardData, "key" | "value" | "denominator" | "unit">) {
  if (card.value === null) return "—";
  if (isPercentMetric(card)) return `${(card.value * 100).toFixed(1)}%`;
  const formatted = Number.isInteger(card.value)
    ? card.value.toLocaleString()
    : card.value.toFixed(2);
  return card.unit ? `${formatted} ${card.unit}` : formatted;
}

function formatDelta(card: MetricCardData, diff: MetricCardDiff): string | null {
  if (diff.valueDelta === null) return null;
  const sign = diff.valueDelta > 0 ? "+" : "";
  if (isPercentMetric(card)) return `${sign}${(diff.valueDelta * 100).toFixed(1)}%`;
  const formatted = Number.isInteger(diff.valueDelta)
    ? diff.valueDelta.toString()
    : diff.valueDelta.toFixed(2);
  return `${sign}${formatted}`;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function OrgInspectionDashboardPage() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const userId = useQueryUserId();
  const boundSpaceId = useBoundSpaceId();
  const [selectedSpaceId, setSelectedSpaceId] = useState<string | null>(null);

  const spacesQuery = useQuery(queries.spaces.list.queryOptions());

  if (spacesQuery.isPending) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <Spinner aria-label={t`正在读取空间`} />
      </div>
    );
  }

  if (spacesQuery.isError) {
    return (
      <div className="p-6">
        <Notice tone="error">
          <Trans>无法读取可访问的空间列表。</Trans>{" "}
          <Button variant="text" onClick={() => void spacesQuery.refetch()}>
            <Trans>重试</Trans>
          </Button>
        </Notice>
      </div>
    );
  }

  const { current, spaces } = spacesQuery.data;
  const targetSpaceId = boundSpaceId ?? selectedSpaceId ?? current.id;
  const activeSpace = spaces.find((item) => item.id === targetSpaceId) ?? current;

  return (
    <SpaceRpcProvider key={JSON.stringify([userId, activeSpace.id])} spaceId={activeSpace.id}>
      <InspectionBoard
        activeSpace={activeSpace}
        spaces={spaces}
        canSwitchSpace={boundSpaceId === undefined && spaces.length > 1}
        onSelectSpace={(nextId) => setSelectedSpaceId(nextId)}
      />
    </SpaceRpcProvider>
  );
}

function InspectionBoard({
  activeSpace,
  spaces,
  canSwitchSpace,
  onSelectSpace,
}: {
  activeSpace: SpaceSummary;
  spaces: readonly SpaceSummary[];
  canSwitchSpace: boolean;
  onSelectSpace: (spaceId: string) => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<DashboardTab>("dashboard");
  const [industryKey, setIndustryKey] = useState<IndustryKey>("manufacturing");
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [findingStatusFilter, setFindingStatusFilter] = useState<FindingFilter>("all");
  const [drillMetricKey, setDrillMetricKey] = useState<string | null>(null);
  const [drillAfter, setDrillAfter] = useState<string | undefined>(undefined);
  const [simulateConflict, setSimulateConflict] = useState(false);
  const [actionBanner, setActionBanner] = useState<ActionBanner | null>(null);

  const preset = INDUSTRY_PRESETS[industryKey];

  const spaceNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const space of spaces) {
      map.set(space.id, space.name);
    }
    return map;
  }, [spaces]);

  const snapshotsInput = useMemo(
    () => ({
      source: preset.source,
      seedDemoIfEmpty: true,
      limit: 20,
    }),
    [preset.source],
  );

  const snapshotsQuery = useQuery(
    queries.inspections.listSnapshots.queryOptions({ input: snapshotsInput }),
  );

  const snapshots = snapshotsQuery.data?.items ?? [];
  const activeSnapshot: StoredSnapshot | null =
    snapshots.find((item) => item.id === selectedSnapshotId) ?? snapshots[0] ?? null;

  const findingsInput = useMemo(
    () =>
      findingStatusFilter === "all"
        ? { source: preset.source }
        : { source: preset.source, status: findingStatusFilter },
    [preset.source, findingStatusFilter],
  );

  const findingsQuery = useQuery(
    queries.inspections.listFindings.queryOptions({ input: findingsInput }),
  );

  const suggestInput = useMemo(
    () => ({
      source: preset.source,
      industry: preset.industryName,
      goals: [...preset.goals],
      fields: [...preset.fields],
      ...(simulateConflict ? { fieldMap: preset.conflictFieldMap } : {}),
    }),
    [preset, simulateConflict],
  );

  const suggestQuery = useQuery(
    queries.inspections.suggestMetrics.queryOptions({ input: suggestInput }),
  );

  const drillInput = useMemo(() => {
    if (!activeSnapshot || !drillMetricKey) return skipToken;
    return {
      snapshotId: activeSnapshot.id,
      metricKey: drillMetricKey,
      ...(drillAfter ? { after: drillAfter } : {}),
      limit: 50,
    };
  }, [activeSnapshot, drillMetricKey, drillAfter]);

  const drillQuery = useQuery(queries.inspections.drillMetric.queryOptions({ input: drillInput }));

  const updateFindingInCache = (updated: InspectionFinding) => {
    queryClient.setQueryData(
      queries.inspections.listFindings.queryKey({ input: findingsInput }),
      (previous) => {
        if (!previous) return { items: [updated] };
        const replaced = previous.items.map((item) => (item.key === updated.key ? updated : item));
        const filtered =
          findingStatusFilter === "all"
            ? replaced
            : replaced.filter((item) => item.status === findingStatusFilter);
        return { items: filtered };
      },
    );
  };

  const runInspection = useSave({
    save: (input: { useSyntheticDemo: true; source: InspectionSource }, rpc) =>
      rpc.inspections.run(input),
    stale: [queries.inspections.listSnapshots.key(), queries.inspections.listFindings.key()],
    onSaved: (saved) => {
      setSelectedSnapshotId(saved.snapshotId);
      setActionBanner({
        tone: "success",
        message: t`已完成第 ${saved.snapshot.revision} 版组织巡检，并已刷新指标快照与风险发现列表。`,
      });
    },
    onFailed: (error) => {
      if (isPermissionError(error)) {
        setActionBanner({
          tone: "error",
          message: t`当前账号无权执行组织巡检，请联系空间管理员授权。`,
        });
        return;
      }
      setActionBanner({
        tone: "error",
        message: errorText(error, t`运行组织巡检失败`),
      });
    },
  });

  const transitionFinding = useSave({
    save: (input: { findingKey: string; status: OpenFindingStatus }, rpc) =>
      rpc.inspections.transitionFinding(input),
    onSaved: (saved) => {
      updateFindingInCache(saved);
      setActionBanner({
        tone: "success",
        message: t`已更新异常发现状态。`,
      });
    },
    onFailed: (error) => {
      if (isPermissionError(error)) {
        setActionBanner({
          tone: "error",
          message: t`当前账号无权流转巡检异常状态，请联系空间管理员。`,
        });
        return;
      }
      setActionBanner({
        tone: "error",
        message: errorText(error, t`更新异常发现状态失败`),
      });
    },
  });

  const verifyFinding = useSave({
    save: (input: { findingKey: string; snapshotId: string }, rpc) =>
      rpc.inspections.verifyFinding(input),
    onSaved: (saved) => {
      updateFindingInCache(saved);
      setActionBanner({
        tone: "success",
        message: t`已完成复核验证并关闭该异常发现。`,
      });
    },
    onFailed: (error) => {
      if (errorCode(error) === "RECHECK_REQUIRED") {
        setActionBanner({
          tone: "warning",
          message: t`当前快照尚未检测到通过验证的补齐证据，请先补齐数据并重新运行巡检后再复核关闭。`,
        });
        return;
      }
      if (isPermissionError(error)) {
        setActionBanner({
          tone: "error",
          message: t`当前账号无权复核关闭异常发现，请联系空间管理员。`,
        });
        return;
      }
      setActionBanner({
        tone: "error",
        message: errorText(error, t`复核关闭异常发现失败`),
      });
    },
  });

  const metricLabel = (key: string): string => {
    switch (key) {
      case "coverage":
        return t`数据覆盖率`;
      case "schedule_rate":
        return t`可排产比例`;
      case "limited_order_rate":
        return t`受限订单占比`;
      case "shortage_order_rate":
        return t`缺料订单占比`;
      case "overdue_unaccepted_rate":
        return t`逾期未接单率`;
      case "first_response_rate":
        return t`首次响应达成率`;
      case "unapproved_commitments":
        return t`未审批承诺数`;
      case "blocked_attempts":
        return t`高风险阻断次数`;
      case "commitment_drafts":
        return t`待审承诺草稿数`;
      case "net_revenue":
        return t`净收入`;
      default:
        return key;
    }
  };

  const metricStatusMeta = (
    status: MetricCardData["status"],
  ): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    switch (status) {
      case "ok":
        return { label: t`正常`, variant: "secondary" };
      case "partial":
        return { label: t`部分覆盖`, variant: "outline" };
      case "missing_data":
        return { label: t`缺失数据`, variant: "destructive" };
      case "not_connected":
        return { label: t`未接入`, variant: "outline" };
      case "no_sample":
        return { label: t`无样本`, variant: "outline" };
      case "suppressed":
        return { label: t`已脱敏抑制`, variant: "outline" };
      case "stale":
        return { label: t`数据过期`, variant: "destructive" };
      default:
        return { label: t`未知`, variant: "outline" };
    }
  };

  const diffCauseLabel = (cause: MetricCardDiff["causes"][number]): string => {
    switch (cause) {
      case "scope_change":
        return t`范围变化`;
      case "definition_change":
        return t`口径变更`;
      case "data_backfill":
        return t`数据补齐`;
      case "business_change":
        return t`业务变化`;
    }
  };

  const exclusionReasonLabel = (
    reason: NonNullable<RpcOutput<"inspections/drillMetric">["rows"][number]["reason"]>,
  ): string => {
    switch (reason) {
      case "missing_field":
        return t`缺少必要字段`;
      case "missing_object":
        return t`缺失对象记录`;
      case "withdrawn":
        return t`单据已撤回`;
      case "conflicting_version":
        return t`版本冲突`;
      case "invalid_field":
        return t`字段值无效`;
      case "incompatible_unit":
        return t`计量单位不兼容`;
      case "not_applicable":
        return t`不适用该指标`;
      case "invalid_formula":
        return t`公式计算异常`;
      case "unknown_roster":
        return t`未知基准对象清单`;
    }
  };

  const ruleMeta = (
    rule: InspectionFinding["risk"]["rule"],
  ): { label: string; severity: string; variant: "destructive" | "outline" | "secondary" } => {
    switch (rule) {
      case "missing_data":
        return { label: t`关键字段缺失`, severity: t`中风险`, variant: "outline" };
      case "overdue_unaccepted":
        return { label: t`任务逾期未接单`, severity: t`高风险`, variant: "destructive" };
      case "material_shortage":
        return { label: t`物料短缺风险`, severity: t`高风险`, variant: "destructive" };
      case "capacity_shortage":
        return { label: t`产能不足风险`, severity: t`高风险`, variant: "destructive" };
      case "late_response":
        return { label: t`首次响应超时`, severity: t`中风险`, variant: "outline" };
      case "unassigned_service":
        return { label: t`未分派服务工单`, severity: t`中风险`, variant: "outline" };
      case "unapproved_commitment":
        return { label: t`未经审批承诺`, severity: t`高风险`, variant: "destructive" };
    }
  };

  const findingStatusMeta = (
    status: FindingStatus,
  ): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    switch (status) {
      case "new":
        return { label: t`新发现`, variant: "destructive" };
      case "assigned":
        return { label: t`已分派`, variant: "outline" };
      case "in_progress":
        return { label: t`处理中`, variant: "default" };
      case "pending_review":
        return { label: t`待复核`, variant: "secondary" };
      case "resolved":
        return { label: t`已验证闭环`, variant: "secondary" };
    }
  };

  const industryOptions = [
    { value: "manufacturing" as const, label: t`制造业` },
    { value: "software" as const, label: t`软件研发` },
    { value: "service" as const, label: t`服务业` },
    { value: "general" as const, label: t`通用` },
  ];

  const spaceOptions = spaces.map((space) => ({ value: space.id, label: space.name }));

  const snapshotOptions = snapshots.map((item) => ({
    value: item.id,
    label: t`第 ${item.snapshot.revision} 版 · ${formatTimestamp(item.snapshot.calculatedAt)}${item.snapshot.exampleOnly ? t`（演示样例）` : ""}`,
  }));

  const findingFilterOptions: readonly { value: FindingFilter; label: string }[] = [
    { value: "all", label: t`全部状态` },
    { value: "new", label: t`新发现` },
    { value: "assigned", label: t`已分派` },
    { value: "in_progress", label: t`处理中` },
    { value: "pending_review", label: t`待复核` },
    { value: "resolved", label: t`已验证闭环` },
  ];

  const comparisonByMetric = useMemo(() => {
    const map = new Map<string, MetricCardDiff>();
    if (!activeSnapshot?.comparison) return map;
    for (const cardDiff of activeSnapshot.comparison.cards) {
      map.set(cardDiff.key, cardDiff);
    }
    return map;
  }, [activeSnapshot]);

  const coverageCard = activeSnapshot?.snapshot.cards.find((card) => card.key === "coverage");
  const hasLowCoverage =
    coverageCard !== undefined &&
    ((coverageCard.value !== null && coverageCard.value < 0.75) ||
      coverageCard.status === "partial" ||
      coverageCard.status === "missing_data");

  const hasExcludedOrMissing =
    activeSnapshot?.snapshot.cards.some(
      (card) =>
        card.status === "missing_data" || card.status === "partial" || (card.excluded ?? 0) > 0,
    ) ?? false;

  const canDrill = activeSnapshot?.snapshot.scope.canDrill ?? true;

  const handleIndustryChange = (next: IndustryKey) => {
    setIndustryKey(next);
    setSelectedSnapshotId(null);
    setDrillMetricKey(null);
    setDrillAfter(undefined);
    setSimulateConflict(false);
    setActionBanner(null);
  };

  return (
    <div className="rk-scroll flex h-full min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
      <header className="flex flex-col gap-4 border-b border-border pb-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <SectionHeading as="h1" variant="heading">
              <Trans>组织巡检与经营看板</Trans>
            </SectionHeading>
            {activeSnapshot ? (
              <Badge variant={activeSnapshot.snapshot.exampleOnly ? "outline" : "secondary"}>
                {activeSnapshot.snapshot.exampleOnly ? (
                  <Trans>演示样例</Trans>
                ) : (
                  <Trans>真实快照</Trans>
                )}
              </Badge>
            ) : null}
            {activeSnapshot && !canDrill ? (
              <Badge variant="outline">
                <Eye className="size-3" />
                <Trans>汇总只读视图</Trans>
              </Badge>
            ) : null}
            {activeSnapshot?.snapshot.stale ? (
              <Badge variant="destructive">
                <Trans>快照已过期</Trans>
              </Badge>
            ) : null}
            {activeSnapshot && !activeSnapshot.snapshot.connected ? (
              <Badge variant="outline">
                <Trans>数据源未接入</Trans>
              </Badge>
            ) : null}
          </div>
          <p className="text-body-sm text-muted-foreground">
            <Trans>
              空间：{activeSpace.name} · 覆盖口径校验、核心经营指标快照、明细穿透证据与风险闭环复核
            </Trans>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canSwitchSpace ? (
            <div className="w-40">
              <OptionSelect
                aria-label={t`切换空间`}
                value={activeSpace.id}
                options={spaceOptions}
                onValueChange={onSelectSpace}
                size="sm"
              />
            </div>
          ) : null}
          <div className="w-36">
            <OptionSelect
              aria-label={t`选择行业视角`}
              value={industryKey}
              options={industryOptions}
              onValueChange={handleIndustryChange}
              size="sm"
            />
          </div>
          {snapshots.length > 0 ? (
            <div className="w-64">
              <OptionSelect
                aria-label={t`选择历史快照版本`}
                value={activeSnapshot?.id ?? null}
                options={snapshotOptions}
                onValueChange={(nextId) => {
                  setSelectedSnapshotId(nextId);
                  setDrillMetricKey(null);
                  setDrillAfter(undefined);
                }}
                size="sm"
              />
            </div>
          ) : null}
          <Button
            size="sm"
            disabled={runInspection.pending}
            onClick={() =>
              runInspection.run({
                useSyntheticDemo: true,
                source: preset.source,
              })
            }
          >
            <Play className="size-3.5" />
            {runInspection.pending ? <Trans>巡检运行中…</Trans> : <Trans>一键运行巡检</Trans>}
          </Button>
        </div>
      </header>

      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (value === "dashboard" || value === "remediation") {
            setActiveTab(value);
          }
        }}
        className="flex flex-1 flex-col gap-6"
      >
        <TabsList>
          <TabsTrigger value="dashboard">
            <Trans>指标看板与异常穿透</Trans>
          </TabsTrigger>
          <TabsTrigger value="remediation">
            <Trans>经营源与整改复核</Trans>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="dashboard" className="flex flex-col gap-6">
          {actionBanner ? <Notice tone={actionBanner.tone}>{actionBanner.message}</Notice> : null}

          {hasLowCoverage ? (
            <Notice tone="warning">
              <Trans>
                当前数据覆盖率低于 75%（当前 {formatMetricValue(coverageCard)}
                ），部分记录缺少必填字段已被剔除，请优先补齐缺失字段后复核经营趋势。
              </Trans>
            </Notice>
          ) : hasExcludedOrMissing ? (
            <Notice tone="warning">
              <Trans>
                当前快照存在缺字段或被剔除样本，可点击下方指标的“穿透明细”定位具体对象。
              </Trans>
            </Notice>
          ) : null}

          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="size-4 text-muted-foreground" />
                <SectionHeading as="h2" variant="title">
                  <Trans>核心经营与风险指标</Trans>
                </SectionHeading>
              </div>
              {activeSnapshot ? (
                <span className="text-body-sm text-muted-foreground">
                  <Trans>
                    版本 v{activeSnapshot.snapshot.revision} · 规则 v
                    {activeSnapshot.snapshot.ruleVersion} · 计算时间{" "}
                    {formatTimestamp(activeSnapshot.snapshot.calculatedAt)}
                  </Trans>
                </span>
              ) : null}
            </div>

            {snapshotsQuery.isPending ? (
              <div className="flex items-center justify-center rounded-xl border border-border p-10">
                <Spinner aria-label={t`正在加载巡检快照`} />
              </div>
            ) : snapshotsQuery.isError ? (
              <Notice tone="error">
                {isPermissionError(snapshotsQuery.error) ? (
                  <Trans>当前账号无权查看该空间的组织巡检快照。</Trans>
                ) : (
                  errorText(snapshotsQuery.error, t`加载巡检快照失败`)
                )}
              </Notice>
            ) : !activeSnapshot || activeSnapshot.snapshot.cards.length === 0 ? (
              <Empty className="border border-border">
                <EmptyHeader>
                  <EmptyTitle>
                    <Trans>暂无组织巡检快照</Trans>
                  </EmptyTitle>
                  <EmptyDescription>
                    <Trans>点击右上角“一键运行巡检”生成首版结构化经营指标快照与风险发现。</Trans>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {activeSnapshot.snapshot.cards.map((card) => {
                  const label = metricLabel(card.key);
                  const status = metricStatusMeta(card.status);
                  const diff = comparisonByMetric.get(card.key);
                  const deltaText = diff ? formatDelta(card, diff) : null;
                  const cardLowCoverage =
                    card.key === "coverage" && card.value !== null && card.value < 0.75;

                  return (
                    <Card key={card.key} size="sm">
                      <CardHeader>
                        <CardTitle className="flex items-center gap-2">
                          <span>{label}</span>
                          <Badge variant="outline">v{card.version}</Badge>
                        </CardTitle>
                        <CardDescription>
                          {activeSnapshot.snapshot.exampleOnly ? (
                            <Trans>演示样例口径</Trans>
                          ) : (
                            <Trans>真实业务口径</Trans>
                          )}
                        </CardDescription>
                        <CardAction>
                          <Badge variant={cardLowCoverage ? "destructive" : status.variant}>
                            {status.label}
                          </Badge>
                        </CardAction>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-3">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="text-heading1 font-semibold tracking-tight text-foreground">
                            {formatMetricValue(card)}
                          </span>
                          {deltaText && diff ? (
                            <span className="inline-flex items-center gap-1 text-body-sm font-medium text-muted-foreground">
                              {(diff.valueDelta ?? 0) >= 0 ? (
                                <TrendingUp className="size-3.5 text-success" />
                              ) : (
                                <TrendingDown className="size-3.5 text-destructive" />
                              )}
                              <span>{deltaText}</span>
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-body-sm text-muted-foreground">
                          {card.numerator !== null || card.denominator !== null ? (
                            <span>
                              <Trans>
                                样本：{card.numerator ?? "暂无"} / {card.denominator ?? "暂无"}
                                {card.unit ? ` ${card.unit}` : ""}
                              </Trans>
                            </span>
                          ) : null}
                          {card.excluded !== null ? (
                            <span className={card.excluded > 0 ? "text-warning" : undefined}>
                              <Trans>剔除：{card.excluded}</Trans>
                            </span>
                          ) : null}
                        </div>

                        {diff ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {diff.causes.map((cause) => (
                              <Badge key={cause} variant="outline">
                                {diffCauseLabel(cause)}
                              </Badge>
                            ))}
                            {!diff.conclusive ? (
                              <span className="text-label text-warning">
                                <Trans>口径或覆盖变化，谨慎直接对比</Trans>
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </CardContent>
                      <CardFooter className="justify-between gap-2">
                        <span className="text-label text-muted-foreground">
                          {canDrill ? (
                            <Trans>支持空间权限内证据穿透</Trans>
                          ) : (
                            <Trans>仅汇总视图</Trans>
                          )}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t`穿透明细：${label}`}
                          onClick={() => {
                            setDrillMetricKey(card.key);
                            setDrillAfter(undefined);
                          }}
                        >
                          <Trans>穿透明细</Trans>
                          <ChevronRight className="size-3.5" />
                        </Button>
                      </CardFooter>
                    </Card>
                  );
                })}
              </div>
            )}
          </section>

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <section className="flex flex-col gap-3 xl:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="size-4 text-muted-foreground" />
                  <SectionHeading as="h2" variant="title">
                    <Trans>风险异常与巡检发现</Trans>
                  </SectionHeading>
                </div>
                <div className="w-36">
                  <OptionSelect
                    aria-label={t`筛选异常状态`}
                    value={findingStatusFilter}
                    options={findingFilterOptions}
                    onValueChange={setFindingStatusFilter}
                    size="sm"
                  />
                </div>
              </div>

              {findingsQuery.isPending ? (
                <div className="flex items-center justify-center rounded-xl border border-border p-8">
                  <Spinner aria-label={t`正在加载风险与异常发现`} />
                </div>
              ) : findingsQuery.isError ? (
                <Notice tone={isPermissionError(findingsQuery.error) ? "warning" : "error"}>
                  {isPermissionError(findingsQuery.error) ? (
                    <Trans>当前账号无权查看或处置巡检异常明细，如需处理请联系空间管理员。</Trans>
                  ) : (
                    errorText(findingsQuery.error, t`加载风险与异常发现失败`)
                  )}
                </Notice>
              ) : findingsQuery.data.items.length === 0 ? (
                <Empty className="border border-border">
                  <EmptyHeader>
                    <EmptyTitle>
                      <Trans>当前条件下暂无待处理风险异常</Trans>
                    </EmptyTitle>
                    <EmptyDescription>
                      <Trans>所有已检出异常均已闭环或尚未命中异常规则。</Trans>
                    </EmptyDescription>
                  </EmptyHeader>
                </Empty>
              ) : (
                <div className="flex flex-col gap-3">
                  {findingsQuery.data.items.map((finding) => {
                    const rule = ruleMeta(finding.risk.rule);
                    const status = findingStatusMeta(finding.status);
                    const spaceName =
                      spaceNameMap.get(finding.risk.spaceId) ?? finding.risk.spaceId;
                    const busy = transitionFinding.pending || verifyFinding.pending;

                    return (
                      <Card key={finding.key} size="sm">
                        <CardHeader>
                          <CardTitle className="flex flex-wrap items-center gap-2">
                            <span>{rule.label}</span>
                            <Badge variant={rule.variant}>{rule.severity}</Badge>
                            <Badge variant={status.variant}>{status.label}</Badge>
                          </CardTitle>
                          <CardDescription>
                            <Trans>
                              对象 {finding.risk.objectId} · 空间 {spaceName} · 责任人{" "}
                              {finding.ownerId ?? t`未指定`} · 周期 #{finding.cycle}
                            </Trans>
                          </CardDescription>
                        </CardHeader>
                        <CardContent className="flex flex-col gap-2 text-body-sm">
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-muted-foreground">
                            <span>
                              <Trans>证据编号：{finding.risk.evidenceRef ?? "暂无"}</Trans>
                            </span>
                            <span>
                              <Trans>命中值：{finding.risk.value}</Trans>
                            </span>
                          </div>
                          {finding.risk.missingFields.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5 text-warning">
                              <AlertTriangle className="size-3.5 shrink-0" />
                              <span>
                                <Trans>缺失字段：{finding.risk.missingFields.join(", ")}</Trans>
                              </span>
                            </div>
                          ) : null}
                        </CardContent>
                        <CardFooter className="flex-wrap justify-end gap-2">
                          {finding.status === "new" ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  transitionFinding.run({
                                    findingKey: finding.key,
                                    status: "assigned",
                                  })
                                }
                              >
                                <Trans>分派处理</Trans>
                              </Button>
                              <Button
                                size="sm"
                                disabled={busy}
                                onClick={() =>
                                  transitionFinding.run({
                                    findingKey: finding.key,
                                    status: "in_progress",
                                  })
                                }
                              >
                                <Trans>开始处理</Trans>
                              </Button>
                            </>
                          ) : null}
                          {finding.status === "assigned" ? (
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                transitionFinding.run({
                                  findingKey: finding.key,
                                  status: "in_progress",
                                })
                              }
                            >
                              <Trans>开始处理</Trans>
                            </Button>
                          ) : null}
                          {finding.status === "in_progress" ? (
                            <Button
                              size="sm"
                              disabled={busy}
                              onClick={() =>
                                transitionFinding.run({
                                  findingKey: finding.key,
                                  status: "pending_review",
                                })
                              }
                            >
                              <Trans>提交待复核</Trans>
                            </Button>
                          ) : null}
                          {finding.status === "pending_review" ? (
                            <>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                onClick={() =>
                                  transitionFinding.run({
                                    findingKey: finding.key,
                                    status: "in_progress",
                                  })
                                }
                              >
                                <Trans>退回处理</Trans>
                              </Button>
                              <Button
                                size="sm"
                                disabled={busy || !activeSnapshot}
                                onClick={() => {
                                  if (!activeSnapshot) return;
                                  verifyFinding.run({
                                    findingKey: finding.key,
                                    snapshotId: activeSnapshot.id,
                                  });
                                }}
                              >
                                <CheckCircle2 className="size-3.5" />
                                <Trans>复核关闭</Trans>
                              </Button>
                            </>
                          ) : null}
                          {finding.status === "resolved" ? (
                            <span className="inline-flex items-center gap-1 text-body-sm text-success">
                              <CheckCircle2 className="size-3.5" />
                              <Trans>已通过巡检快照复核闭环</Trans>
                            </span>
                          ) : null}
                        </CardFooter>
                      </Card>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="flex flex-col gap-3 xl:col-span-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Sparkles className="size-4 text-muted-foreground" />
                  <SectionHeading as="h2" variant="title">
                    <Trans>指标推荐与口径冲突预览</Trans>
                  </SectionHeading>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSimulateConflict((prev) => !prev)}
                >
                  {simulateConflict ? (
                    <Trans>恢复标准字段映射</Trans>
                  ) : (
                    <Trans>模拟口径冲突检测</Trans>
                  )}
                </Button>
              </div>

              {suggestQuery.isPending ? (
                <div className="flex items-center justify-center rounded-xl border border-border p-8">
                  <Spinner aria-label={t`正在生成推荐指标`} />
                </div>
              ) : suggestQuery.isError ? (
                <Notice tone="error">
                  {errorText(suggestQuery.error, t`获取行业推荐指标失败`)}
                </Notice>
              ) : (
                <Card size="sm">
                  <CardHeader>
                    <CardTitle className="flex items-center justify-between gap-2">
                      <span>
                        <Trans>{preset.industryName}推荐指标目录</Trans>
                      </span>
                      <Badge
                        variant={suggestQuery.data.readyToSimulate ? "secondary" : "destructive"}
                      >
                        {suggestQuery.data.readyToSimulate ? (
                          <Trans>可进入试算</Trans>
                        ) : (
                          <Trans>存在阻断项</Trans>
                        )}
                      </Badge>
                    </CardTitle>
                    <CardDescription>
                      <Trans>
                        基于所选行业与业务目标自动推导草稿口径，上线前先核验字段映射冲突。
                      </Trans>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-3">
                    {suggestQuery.data.mappingConflicts.length > 0 ? (
                      <Notice tone="warning">
                        <Trans>
                          检测到口径字段映射冲突：
                          {suggestQuery.data.mappingConflicts
                            .map(
                              (conflict) =>
                                `${conflict.physicalField}（同时映射到 ${conflict.logicalFields.join(" / ")}）`,
                            )
                            .join("；")}
                          。请先拆分物理字段后再发布正式口径。
                        </Trans>
                      </Notice>
                    ) : null}

                    {suggestQuery.data.missingFields.length > 0 ? (
                      <Notice tone="warning">
                        <Trans>
                          缺少推荐口径所需字段：{suggestQuery.data.missingFields.join(", ")}
                        </Trans>
                      </Notice>
                    ) : null}

                    <div className="flex flex-col gap-2">
                      {suggestQuery.data.suggestions.map((suggestion) => (
                        <div
                          key={`${suggestion.source}-${suggestion.key}-${suggestion.version}`}
                          className="flex flex-col gap-1.5 rounded-lg border border-border p-3"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Layers className="size-3.5 text-muted-foreground" />
                              <span className="font-medium text-foreground">
                                {metricLabel(suggestion.key)}
                              </span>
                              <Badge variant="outline">v{suggestion.version}</Badge>
                            </div>
                            <Badge
                              variant={
                                suggestion.conflicts.length > 0 ? "destructive" : "secondary"
                              }
                            >
                              {suggestion.conflicts.length > 0 ? (
                                <Trans>映射冲突</Trans>
                              ) : (
                                <Trans>草稿就绪</Trans>
                              )}
                            </Badge>
                          </div>
                          <p className="text-label text-muted-foreground">
                            <Trans>依赖字段：{suggestion.requiredFields.join(", ")}</Trans>
                          </p>
                          {suggestion.conflicts.length > 0 ? (
                            <FieldError className="text-label">
                              <Trans>冲突逻辑字段：{suggestion.conflicts.join(", ")}</Trans>
                            </FieldError>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </section>
          </div>

          <OverlayDialog
            open={drillMetricKey !== null}
            onClose={() => {
              setDrillMetricKey(null);
              setDrillAfter(undefined);
            }}
            testId="metric-drill-dialog"
            title={
              drillMetricKey ? (
                <Trans>指标穿透明细 · {metricLabel(drillMetricKey)}</Trans>
              ) : (
                <Trans>指标穿透明细</Trans>
              )
            }
            description={
              activeSnapshot ? (
                <Trans>
                  快照 v{activeSnapshot.snapshot.revision} ·
                  仅展示当前账号可访问空间范围内的明细证据
                </Trans>
              ) : undefined
            }
          >
            {drillQuery.isPending ? (
              <div className="flex items-center justify-center p-10">
                <Spinner aria-label={t`正在加载穿透明细`} />
              </div>
            ) : drillQuery.isError ? (
              <Notice tone={isPermissionError(drillQuery.error) ? "warning" : "error"}>
                {isPermissionError(drillQuery.error) ? (
                  <Trans>当前角色仅支持查看汇总指标，无权穿透查看明细证据记录。</Trans>
                ) : (
                  errorText(drillQuery.error, t`加载指标穿透明细失败`)
                )}
              </Notice>
            ) : drillQuery.data.rows.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>
                    <Trans>暂无可展示的明细证据记录</Trans>
                  </EmptyTitle>
                  <EmptyDescription>
                    <Trans>当前可访问空间范围内没有匹配该指标的底层明细样本。</Trans>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-body-sm text-muted-foreground">
                  <span>
                    <Trans>
                      指标值：{formatMetricValue(drillQuery.data.card)} · 本页{" "}
                      {drillQuery.data.rows.length} 条证据记录
                    </Trans>
                  </span>
                  <div className="flex items-center gap-2">
                    {drillAfter ? (
                      <Button size="sm" variant="outline" onClick={() => setDrillAfter(undefined)}>
                        <Trans>返回首页</Trans>
                      </Button>
                    ) : null}
                    {drillQuery.data.next ? (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setDrillAfter(drillQuery.data.next ?? undefined)}
                      >
                        <Trans>下一页</Trans>
                      </Button>
                    ) : null}
                  </div>
                </div>

                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>
                        <Trans>对象 / 证据编号</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>空间</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>责任人</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>分子 / 分母</Trans>
                      </TableHead>
                      <TableHead>
                        <Trans>计入状态与缺口说明</Trans>
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {drillQuery.data.rows.map((row, index) => {
                      const spaceName = spaceNameMap.get(row.spaceId) ?? row.spaceId;
                      return (
                        <TableRow key={`${row.objectId}-${row.evidenceRef ?? index}`}>
                          <TableCell>
                            <div className="flex flex-col">
                              <span className="font-medium text-foreground">{row.objectId}</span>
                              <span className="text-label text-muted-foreground">
                                {row.evidenceRef ?? "—"}
                              </span>
                            </div>
                          </TableCell>
                          <TableCell>{spaceName}</TableCell>
                          <TableCell>{row.ownerId ?? "—"}</TableCell>
                          <TableCell>
                            {row.numerator !== null || row.denominator !== null
                              ? `${row.numerator ?? "—"} / ${row.denominator ?? "—"}`
                              : "—"}
                          </TableCell>
                          <TableCell>
                            {row.reason ? (
                              <div className="flex flex-col gap-0.5">
                                <Badge variant="destructive">
                                  {exclusionReasonLabel(row.reason)}
                                </Badge>
                                {row.missingFields.length > 0 ? (
                                  <span className="text-label text-warning">
                                    <Trans>缺失字段：{row.missingFields.join(", ")}</Trans>
                                  </span>
                                ) : null}
                              </div>
                            ) : (
                              <Badge variant="secondary">
                                <Trans>已计入</Trans>
                              </Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </OverlayDialog>
        </TabsContent>

        <TabsContent value="remediation" className="flex flex-col gap-6">
          {activeTab === "remediation" ? (
            <RemediationWorkflowPanel
              spaceId={activeSpace.id}
              spaceIds={[activeSpace.id]}
              spaces={spaces}
            />
          ) : null}
        </TabsContent>
      </Tabs>
    </div>
  );
}
