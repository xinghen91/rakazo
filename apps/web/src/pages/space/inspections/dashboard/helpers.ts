import type { RpcOutput } from "@rakazo/contracts";
import { errorCode } from "../../../../lib/query/user-error";

export type StoredSnapshot = RpcOutput<"inspections/listSnapshots">["items"][number];
export type MetricCardData = StoredSnapshot["snapshot"]["cards"][number];
export type MetricCardDiff = NonNullable<StoredSnapshot["comparison"]>["cards"][number];
export type InspectionFinding = RpcOutput<"inspections/listFindings">["items"][number];
export type FindingStatus = InspectionFinding["status"];
export type OpenFindingStatus = Exclude<FindingStatus, "resolved">;
export type InspectionSource = StoredSnapshot["snapshot"]["source"];
export type FindingFilter = "all" | FindingStatus;
export type IndustryKey = "manufacturing" | "software" | "service" | "general";
export type SpaceSummary = { readonly id: string; readonly name: string };

interface IndustryPreset {
  readonly key: IndustryKey;
  readonly source: InspectionSource;
  readonly industryName: string;
  readonly goals: readonly string[];
  readonly fields: readonly string[];
  readonly conflictFieldMap: Record<string, string>;
}

export const INDUSTRY_PRESETS: Record<IndustryKey, IndustryPreset> = {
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

export function isPermissionError(error: unknown): boolean {
  const code = errorCode(error);
  return code === "FORBIDDEN" || code === "UNAUTHORIZED";
}

function isPercentMetric(card: Pick<MetricCardData, "key" | "denominator">): boolean {
  return card.key === "coverage" || card.key.endsWith("_rate");
}

export function formatMetricValue(
  card: Pick<MetricCardData, "key" | "value" | "denominator" | "unit">,
) {
  if (card.value === null) return "—";
  if (isPercentMetric(card)) return `${(card.value * 100).toFixed(1)}%`;
  const formatted = Number.isInteger(card.value)
    ? card.value.toLocaleString()
    : card.value.toFixed(2);
  return card.unit ? `${formatted} ${card.unit}` : formatted;
}

export function formatDelta(card: MetricCardData, diff: MetricCardDiff): string | null {
  if (diff.valueDelta === null) return null;
  const sign = diff.valueDelta > 0 ? "+" : "";
  if (isPercentMetric(card)) return `${sign}${(diff.valueDelta * 100).toFixed(1)}%`;
  const formatted = Number.isInteger(diff.valueDelta)
    ? diff.valueDelta.toString()
    : diff.valueDelta.toFixed(2);
  return `${sign}${formatted}`;
}

export function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
