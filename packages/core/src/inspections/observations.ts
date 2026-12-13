import { isPlainObject } from "../primitives/records.js";
import { mappedName } from "./catalog.js";
import type { InspectionTimes } from "./time.js";
import { instant } from "./time.js";
import type {
  ExclusionReason,
  InspectionFact,
  InspectionFieldMap,
  InspectionInput,
  InspectionRule,
  MaterialDetail,
} from "./types.js";

interface Check {
  rule: InspectionRule;
  value: number;
  materialId?: string | null;
}

export interface Observation {
  reason: ExclusionReason | null;
  missingFields: string[];
  values: Record<string, number>;
  checks: Check[];
  materials?: MaterialDetail[];
  unit?: string;
  rateVersion?: string;
}

export function gap(reason: ExclusionReason, ...missingFields: string[]): Observation {
  return { reason, missingFields, values: {}, checks: [] };
}

function observed(values: Record<string, number>, ...checks: Check[]): Observation {
  return { reason: null, missingFields: [], values, checks };
}

type ReadField = (name: string) => unknown;

function text(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function quantity(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function invalid(read: ReadField, ...names: string[]) {
  const missing = names.filter((name) => read(name) == null);
  return missing.length ? gap("missing_field", ...missing) : gap("invalid_field", ...names);
}

function ticket(read: ReadField, times: InspectionTimes): Observation | null {
  const parent = read("parentId");
  if (text(parent)) return null;
  if (parent !== null) return invalid(read, "parentId");
  const acceptance = read("acceptedAt");
  const acceptedAt = instant(acceptance, times.zone);
  if (acceptance !== null && acceptedAt === null) return invalid(read, "acceptedAt");
  const accepted = acceptedAt !== null && acceptedAt <= times.asOf;
  const due = instant(read("dueDate"), times.zone);
  if (due === null && !accepted) return invalid(read, "dueDate");
  const overdue = Number(!accepted && due !== null && due < times.asOf);
  return observed(
    { accepted: Number(accepted), overdue },
    { rule: "overdue_unaccepted", value: overdue },
  );
}

function manufacturing(read: ReadField, fieldMap?: InspectionFieldMap): Observation {
  const qty = read("qty");
  const capacity = read("capacity");
  const unit = read("unit");
  if (!quantity(qty) || !qty || !quantity(capacity) || !text(unit)) {
    return invalid(read, "qty", "capacity", "unit");
  }
  if (read("capacityUnit") !== undefined && read("capacityUnit") !== unit) {
    return gap("incompatible_unit", "capacityUnit");
  }
  const list = read("materials");
  const items = list === undefined ? [null] : list;
  if (!Array.isArray(items) || !items.length) return invalid(read, "materials");
  const materials: MaterialDetail[] = [];
  const ids = new Set<string | null>();
  let output = Math.min(qty, capacity);
  for (const item of items) {
    if (list !== undefined && !isPlainObject(item)) return gap("invalid_field", "materials");
    const get: ReadField = item
      ? (name) => {
          const key = mappedName(fieldMap, name);
          return Object.hasOwn(item, key) ? item[key] : undefined;
        }
      : read;
    const materialId = get("materialId") ?? null;
    if ((list !== undefined || materialId !== null) && !text(materialId)) {
      return invalid(get, "materialId");
    }
    if (ids.has(materialId)) return gap("invalid_field", "materialId");
    ids.add(materialId);
    const perUnit = get("perUnit");
    const stock = get("stock");
    if (!quantity(perUnit) || perUnit === 0 || !quantity(stock)) {
      return invalid(get, "perUnit", "stock");
    }
    const materialUnit = get("materialUnit") ?? null;
    if (
      (materialUnit !== null && !text(materialUnit)) ||
      (get("stockUnit") !== undefined && get("stockUnit") !== materialUnit)
    ) {
      return gap("incompatible_unit", "stockUnit");
    }
    const required = qty * perUnit;
    if (!Number.isSafeInteger(required)) return gap("invalid_field", "qty", "perUnit");
    const fullKits = Math.floor(stock / perUnit);
    output = Math.min(output, fullKits);
    materials.push({
      materialId,
      unit: materialUnit,
      stock,
      perUnit,
      required,
      shortage: Math.max(0, required - stock),
      fullKits,
      remainder: stock % perUnit,
    });
  }
  const capacityShortage = Math.max(0, qty - capacity);
  const short = Number(materials.some((item) => item.shortage > 0));
  const values = { qty, capacity, output, short, limited: Number(output < qty), capacityShortage };
  return {
    ...observed(
      values,
      { rule: "capacity_shortage", value: capacityShortage },
      ...materials.map(({ materialId, shortage }) => ({
        rule: "material_shortage" as const,
        materialId,
        value: shortage,
      })),
    ),
    materials,
    unit,
  };
}

function service(read: ReadField, times: InspectionTimes): Observation | null {
  const deadline = instant(read("firstResponseDueAt"), times.zone);
  if (deadline === null) return invalid(read, "firstResponseDueAt");
  if (deadline < times.start || deadline >= times.end) return null;
  const receiptsComplete = read("receiptsComplete");
  if (receiptsComplete === false || receiptsComplete == null) {
    return gap("missing_field", "receiptsComplete");
  }
  if (receiptsComplete !== true) return gap("invalid_field", "receiptsComplete");
  const receipt = read("firstResponseAt");
  const response = instant(receipt, times.zone);
  if (response === null && receipt !== null) return invalid(read, "firstResponseAt");
  const kind = read("responseKind");
  const sent = kind === undefined || kind === "sent";
  if (!sent && kind !== "draft" && kind !== "blocked") return invalid(read, "responseKind");
  const due = Number(deadline <= times.asOf);
  const onTime = Number(
    sent && response !== null && response <= deadline && response <= times.asOf,
  );
  const result = observed({ due, onTime });
  if (due) result.checks.push({ rule: "late_response", value: 1 - onTime });
  const escalation = instant(read("escalationAt"), times.zone);
  const assigned = read("acceptedAt");
  const assignedAt = instant(assigned, times.zone);
  if (
    escalation !== null &&
    escalation <= times.asOf &&
    (assigned === null || assignedAt !== null)
  ) {
    result.checks.push({
      rule: "unassigned_service",
      value: Number(assignedAt === null || assignedAt > times.asOf),
    });
  }
  return result;
}

function commitment(read: ReadField): Observation {
  const action = read("action");
  if (action === "blocked" || action === "draft") {
    return observed({
      unapproved: 0,
      blocked: Number(action === "blocked"),
      draft: Number(action === "draft"),
    });
  }
  if (action !== "sent" || !text(read("receiptId"))) return invalid(read, "action", "receiptId");
  const required = read("approvalRequired");
  const valid = read("approvalValid");
  if (typeof required !== "boolean" || (required && typeof valid !== "boolean")) {
    return invalid(read, "approvalRequired", "approvalValid");
  }
  const unapproved = Number(required && !valid);
  return observed(
    { unapproved, blocked: 0, draft: 0 },
    { rule: "unapproved_commitment", value: unapproved },
  );
}

function finance(read: ReadField): Observation | null {
  if (read("posted") === false) return null;
  if (read("posted") !== true || !text(read("voucherId")))
    return invalid(read, "posted", "voucherId");
  const amount = read("amount");
  const reversal = read("reversal");
  const currency = read("currency");
  const rateVersion = read("rateVersion");
  if (!quantity(amount) || !quantity(reversal) || !text(currency) || !text(rateVersion)) {
    return invalid(read, "amount", "reversal", "currency", "rateVersion");
  }
  return { ...observed({ amount, reversal }), unit: currency, rateVersion };
}

export function observeFact(input: InspectionInput, fact: InspectionFact, times: InspectionTimes) {
  const occurred = instant(fact.occurredAt, times.zone);
  if (occurred === null) return gap("invalid_field", "occurredAt");
  if (input.source !== "service" && (occurred < times.start || occurred >= times.end)) return null;
  if (fact.cancelled || fact.fromInspection) return null;
  if (fact.withdrawn) return gap("withdrawn");
  if (!isPlainObject(fact.fields)) return gap("missing_field", "fields");
  const read: ReadField = (name) => {
    const key = mappedName(input.fieldMap, name);
    return Object.hasOwn(fact.fields, key) ? fact.fields[key] : undefined;
  };
  switch (input.source) {
    case "ticket":
      return ticket(read, times);
    case "manufacturing":
      return manufacturing(read, input.fieldMap);
    case "service":
      return service(read, times);
    case "commitment":
      return commitment(read);
    case "finance":
      return finance(read);
  }
}
