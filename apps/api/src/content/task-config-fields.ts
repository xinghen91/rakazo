import type {
  SaveCustomFieldInput,
  TaskStatusCategory,
  TicketField,
  TicketFieldValue,
  TicketFieldValues,
  TicketStatus,
} from "@rakazo/contracts";
import {
  TicketField as TicketFieldSchema,
  TicketFieldValues as TicketFieldValuesSchema,
  TicketWorkflowSettings,
} from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma } from "@rakazo/db";
import { validTicketField } from "@rakazo/db";

export type PoolCustomFieldRow = {
  id: string;
  key: string;
  name: string;
  kind: string;
  required: boolean;
  options: unknown;
  defaultValue: unknown;
  archivedAt: Date | null;
};

export type TypeFieldBindingRow = {
  fieldId: string;
  required: boolean;
  position: number;
  showInTableByDefault?: boolean;
};

const CANCEL_CATEGORIES = new Set<string>(["canceled", "duplicate"]);

/** Checks whether a field value satisfies a required constraint (0 and false count as present). */
export function isMissingRequiredFieldValue(
  field: Pick<TicketField, "kind">,
  value: unknown,
): boolean {
  if (value === null || value === undefined) return true;
  switch (field.kind) {
    case "number":
      return typeof value !== "number" || !Number.isFinite(value);
    case "boolean":
      return typeof value !== "boolean";
    case "multiSelect":
      return !Array.isArray(value) || value.length === 0;
    default:
      return typeof value !== "string" || value.trim().length === 0;
  }
}

/** Offline deterministic validation for non-member field values. */
export function isValidFieldValueShape(field: TicketField, value: TicketFieldValue): boolean {
  if (value === null) return true;
  const isOption = (key: string) => field.options?.some((option) => option.key === key) ?? false;
  switch (field.kind) {
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "boolean":
      return typeof value === "boolean";
    case "select":
      return typeof value === "string" && isOption(value);
    case "multiSelect":
      return Array.isArray(value) && new Set(value).size === value.length && value.every(isOption);
    case "date": {
      if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
      const parsed = new Date(value);
      return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }
    case "url": {
      if (typeof value !== "string") return false;
      try {
        return ["http:", "https:"].includes(new URL(value).protocol);
      } catch {
        return false;
      }
    }
    case "member":
      return typeof value === "string" && value.trim().length > 0;
    default:
      return typeof value === "string";
  }
}

/** Validates an organization custom field definition before persisting it. */
export function validateCustomFieldDefinition(
  input: Pick<
    SaveCustomFieldInput,
    "key" | "name" | "kind" | "options" | "defaultValue" | "required"
  >,
): TicketField {
  const candidate = {
    key: input.key,
    name: input.name,
    kind: input.kind,
    required: input.required ?? false,
    ...(input.options !== undefined && input.options.length > 0 ? { options: input.options } : {}),
    ...(input.defaultValue !== undefined ? { defaultValue: input.defaultValue } : {}),
  };
  if (
    input.kind !== "select" &&
    input.kind !== "multiSelect" &&
    input.options &&
    input.options.length > 0
  ) {
    throw new ClientError("BAD_REQUEST", "Only select fields can define options.");
  }
  const parsed = TicketFieldSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new ClientError(
      "BAD_REQUEST",
      parsed.error.issues[0]?.message ?? "Check the custom field settings.",
    );
  }
  if (
    parsed.data.defaultValue !== undefined &&
    !isValidFieldValueShape(parsed.data, parsed.data.defaultValue)
  ) {
    throw new ClientError("BAD_REQUEST", "A custom field has an invalid default value.");
  }
  return parsed.data;
}

/**
 * Builds the workflow's synced `fields` JSON from active organization pool rows and
 * type-level bindings. Organization-level `required` is a floor that type bindings cannot relax.
 */
export function buildBoundWorkflowFields(
  poolFields: readonly PoolCustomFieldRow[],
  bindings: readonly TypeFieldBindingRow[],
): TicketField[] {
  const poolById = new Map(
    poolFields.filter((row) => row.archivedAt === null).map((row) => [row.id, row]),
  );
  const ordered = [...bindings].sort((left, right) => left.position - right.position);
  const seenIds = new Set<string>();
  const result: TicketField[] = [];
  for (const binding of ordered) {
    if (seenIds.has(binding.fieldId)) {
      throw new ClientError("BAD_REQUEST", "Choose each custom field at most once.");
    }
    seenIds.add(binding.fieldId);
    const poolField = poolById.get(binding.fieldId);
    if (!poolField) {
      throw new ClientError("BAD_REQUEST", "Choose active fields from the organization pool.");
    }
    const options = Array.isArray(poolField.options) ? poolField.options : undefined;
    const defaultValue =
      poolField.defaultValue === undefined || poolField.defaultValue === null
        ? undefined
        : (poolField.defaultValue as TicketFieldValue);
    const parsed = TicketFieldSchema.safeParse({
      key: poolField.key,
      name: poolField.name,
      kind: poolField.kind,
      required: Boolean(poolField.required || binding.required),
      ...(options && options.length > 0 ? { options } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    });
    if (!parsed.success) {
      throw new ClientError("CONFLICT", `Review custom field "${poolField.name}" before binding.`);
    }
    result.push(parsed.data);
  }
  const validated = TicketWorkflowSettings.shape.fields.safeParse(result);
  if (!validated.success) {
    throw new ClientError("BAD_REQUEST", "Choose distinct custom fields within the field limit.");
  }
  return validated.data;
}

/**
 * Computes the effective field list for a ticket type by merging bound organization pool rows
 * with workflow JSON, preserving standalone local fields while enforcing pool/binding requiredness.
 */
export function resolveEffectiveWorkflowFields(
  workflowFields: readonly TicketField[],
  boundRows?: ReadonlyArray<{
    required: boolean;
    position: number;
    field: PoolCustomFieldRow;
  }>,
): TicketField[] {
  if (!boundRows?.length) return [...workflowFields];
  const activeBound = boundRows.filter((row) => row.field.archivedAt === null);
  const synced = buildBoundWorkflowFields(
    activeBound.map((row) => row.field),
    activeBound.map((row) => ({
      fieldId: row.field.id,
      required: row.required,
      position: row.position,
    })),
  );
  const syncedKeys = new Set(synced.map((field) => field.key));
  const localOnly = workflowFields.filter((field) => !syncedKeys.has(field.key));
  return [...synced, ...localOnly];
}

export type FieldLifecycleAction = "create" | "transition" | "update_fields";

/**
 * Enforces custom field validity and requiredness across ticket creation, field updates, and
 * status/stage transitions (even when the transition request omits `fieldValues`).
 */
export function validateTicketFieldsForLifecycle(input: {
  action: FieldLifecycleAction;
  fields: readonly TicketField[];
  currentValues?: TicketFieldValues;
  patchValues?: TicketFieldValues;
  nextCategory?: TaskStatusCategory | TicketStatus;
  allowBypassOnCancel?: boolean;
}): { values: TicketFieldValues; missingRequired: TicketField[] } {
  const {
    action,
    fields,
    currentValues = {},
    patchValues = {},
    nextCategory,
    allowBypassOnCancel = true,
  } = input;
  const fieldMap = new Map(fields.map((field) => [field.key, field]));
  const merged: TicketFieldValues = { ...currentValues };

  if (action === "create") {
    for (const [key, value] of Object.entries(merged)) {
      const field = fieldMap.get(key);
      if (!field || !isValidFieldValueShape(field, value)) {
        delete merged[key];
      }
    }
  }

  for (const [key, value] of Object.entries(patchValues)) {
    const field = fieldMap.get(key);
    if (!field || !isValidFieldValueShape(field, value)) {
      throw new ClientError(
        "BAD_REQUEST",
        `Ticket field "${field?.name ?? key}" has an invalid value.`,
      );
    }
    if (value === null) delete merged[key];
    else merged[key] = value;
  }

  if (action === "create") {
    for (const field of fields) {
      if (
        !Object.hasOwn(merged, field.key) &&
        !Object.hasOwn(patchValues, field.key) &&
        field.defaultValue != null
      ) {
        merged[field.key] = field.defaultValue;
      }
    }
  }

  const parsedValues = TicketFieldValuesSchema.safeParse(merged);
  if (!parsedValues.success) {
    throw new ClientError("BAD_REQUEST", "Too many ticket field values.");
  }

  const bypassRequired =
    action === "transition" &&
    allowBypassOnCancel &&
    nextCategory !== undefined &&
    CANCEL_CATEGORIES.has(nextCategory);

  const missingRequired = bypassRequired
    ? []
    : fields.filter(
        (field) => field.required && isMissingRequiredFieldValue(field, merged[field.key]),
      );

  if (missingRequired.length > 0) {
    const names = missingRequired.map((field) => `"${field.name}"`).join(", ");
    throw new ClientError(
      "BAD_REQUEST",
      missingRequired.length === 1
        ? `Ticket field ${names} is required.`
        : `Ticket fields ${names} are required.`,
    );
  }

  return { values: parsedValues.data, missingRequired };
}

/**
 * DB-backed enforcement helper for ticket creation, field updates, and status transitions.
 * Loads both workflow JSON and `custom_field_types` bindings and validates member references.
 */
export async function enforceTicketFieldsInTransaction(
  tx: Pick<Prisma.TransactionClient, "ticketWorkflow" | "spaceMember">,
  spaceId: string,
  input: {
    workflowId: string;
    action: FieldLifecycleAction;
    currentValues?: Prisma.JsonValue;
    patchValues?: TicketFieldValues;
    nextCategory?: TaskStatusCategory | TicketStatus;
    allowBypassOnCancel?: boolean;
  },
): Promise<{ values: TicketFieldValues; fields: TicketField[] }> {
  const workflow = await tx.ticketWorkflow.findFirst({
    where: { id: input.workflowId, spaceId },
    select: {
      fields: true,
      fieldTypes: {
        orderBy: { position: "asc" },
        select: {
          required: true,
          position: true,
          field: {
            select: {
              id: true,
              key: true,
              name: true,
              kind: true,
              required: true,
              options: true,
              defaultValue: true,
              archivedAt: true,
            },
          },
        },
      },
    },
  });
  if (!workflow) throw new ClientError("NOT_FOUND", "Unknown ticket type.");
  const parsedStoredFields = TicketWorkflowSettings.shape.fields.safeParse(workflow.fields);
  const effectiveFields = resolveEffectiveWorkflowFields(
    parsedStoredFields.success ? parsedStoredFields.data : [],
    workflow.fieldTypes,
  );
  const parsedCurrent = TicketFieldValuesSchema.safeParse(input.currentValues ?? {});
  const { values } = validateTicketFieldsForLifecycle({
    action: input.action,
    fields: effectiveFields,
    currentValues: parsedCurrent.success ? parsedCurrent.data : {},
    patchValues: input.patchValues,
    nextCategory: input.nextCategory,
    allowBypassOnCancel: input.allowBypassOnCancel,
  });
  for (const field of effectiveFields) {
    const value = values[field.key];
    if (value === undefined) continue;
    if (!(await validTicketField(tx, spaceId, field, value))) {
      throw new ClientError("BAD_REQUEST", `Ticket field "${field.name}" has an invalid value.`);
    }
  }
  return { values, fields: effectiveFields };
}
