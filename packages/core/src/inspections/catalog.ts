import type { InspectionFieldMap, InspectionSource, MetricDefinition } from "./types.js";

const templates: Record<InspectionSource, Omit<MetricDefinition, "source" | "version">[]> = {
  ticket: [
    {
      key: "overdue_unaccepted_rate",
      numerator: { field: "overdue" },
      denominator: 1,
      where: { op: "not", args: [{ field: "accepted" }] },
    },
  ],
  manufacturing: [
    { key: "schedule_rate", numerator: { field: "output" }, denominator: { field: "qty" } },
    { key: "limited_order_rate", numerator: { field: "limited" }, denominator: 1 },
    { key: "shortage_order_rate", numerator: { field: "short" }, denominator: 1 },
  ],
  service: [
    {
      key: "first_response_rate",
      numerator: { field: "onTime" },
      denominator: 1,
      where: { field: "due" },
    },
  ],
  commitment: [
    { key: "unapproved_commitments", numerator: { field: "unapproved" } },
    { key: "blocked_attempts", numerator: { field: "blocked" } },
    { key: "commitment_drafts", numerator: { field: "draft" } },
  ],
  finance: [
    {
      key: "net_revenue",
      numerator: { op: "subtract", args: [{ field: "amount" }, { field: "reversal" }] },
    },
  ],
};

const requiredFields: Record<InspectionSource, string[]> = {
  ticket: ["parentId", "dueDate", "acceptedAt"],
  manufacturing: ["qty", "capacity", "unit", "perUnit", "stock"],
  service: ["firstResponseDueAt", "firstResponseAt", "receiptsComplete"],
  commitment: ["action", "approvalRequired", "approvalValid", "receiptId"],
  finance: ["amount", "reversal", "currency", "rateVersion", "posted", "voucherId"],
};

const signals: Record<InspectionSource, RegExp> = {
  ticket: /工单|逾期|验收|ticket|overdue/i,
  manufacturing: /制造|库存|物料|缺料|产能|排产|齐套|manufactur|stock|capacity/i,
  service: /服务|首响|报修|响应|service|response/i,
  commitment: /承诺|需批|审批|批准|commitment|approval/i,
  finance: /财务|收入|入账|冲减|revenue|finance/i,
};

export interface SuggestMetricsInput {
  source?: InspectionSource;
  industry?: string;
  goals?: readonly string[];
  rules?: readonly (string | { id: string; rule: string })[];
  fields?: readonly string[];
  fieldMap?: InspectionFieldMap;
}

export interface MetricSuggestion extends MetricDefinition {
  status: "draft";
  basis: string[];
  requiredFields: string[];
  missingFields: string[];
  conflicts: string[];
  fieldMap: InspectionFieldMap;
}

export function mappedName(map: InspectionFieldMap | undefined, name: string): string {
  return map && Object.hasOwn(map, name) ? map[name]! : name;
}

export function definitionsFor(source: InspectionSource): MetricDefinition[] {
  return templates[source].map((template) => ({
    ...structuredClone(template),
    source,
    version: 1,
  }));
}

export function suggestMetrics(input: SuggestMetricsInput): MetricSuggestion[] {
  const fields = new Set(input.fields);
  const mapped = (name: string) => mappedName(input.fieldMap, name);
  const sources = Object.keys(templates) as InspectionSource[];
  return sources.flatMap((source) => {
    if (input.source && source !== input.source) return [];
    const signal = signals[source];
    const basis: string[] = [];
    if (input.source === source) basis.push("source");
    if (input.industry && signal.test(input.industry)) basis.push("industry");
    if (input.goals?.some((goal) => signal.test(goal))) basis.push("goal");
    for (const rule of input.rules ?? []) {
      const text = typeof rule === "string" ? rule : rule.rule;
      if (signal.test(text)) basis.push(typeof rule === "string" ? "rule" : rule.id);
    }
    let names = requiredFields[source];
    if (source === "manufacturing" && fields.has(mapped("materials"))) {
      names = ["qty", "capacity", "unit", "materials"];
    }
    const missingFields = names.filter((name) => !fields.has(mapped(name)));
    const matchedPhysical = new Set(names.map(mapped).filter((field) => fields.has(field)));
    if (matchedPhysical.size >= 2) basis.push("fields");
    if (!basis.length) return [];
    const conflicts = names.filter((name) =>
      names.some((other) => other !== name && mapped(name) === mapped(other)),
    );
    return definitionsFor(source).map((definition) => ({
      ...definition,
      status: "draft" as const,
      basis: [...new Set(basis)],
      requiredFields: [...names],
      missingFields: [...missingFields],
      conflicts: [...conflicts],
      fieldMap: Object.fromEntries(names.map((name) => [name, mapped(name)])),
    }));
  });
}
