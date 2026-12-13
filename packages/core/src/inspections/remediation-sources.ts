import { InspectionError, metricFields } from "./formula.js";
import { checkedScope } from "./scope.js";
import type {
  InspectionFact,
  InspectionFieldMap,
  InspectionScope,
  InspectionSource,
} from "./types.js";

export type BusinessSourceConnectorKind =
  | "readonly_db"
  | "sync_api"
  | "approved_file"
  | "erp_ledger"
  | "service_desk"
  | "platform_fact";

type BusinessSourceStatus = "active" | "revoked";

export interface AuthorizedBusinessSource {
  id: string;
  organizationId: string;
  spaceIds: readonly string[];
  source: InspectionSource;
  name: string;
  connectorKind: BusinessSourceConnectorKind;
  credentialRef: string;
  allowedFields: readonly string[];
  fieldMap?: InspectionFieldMap;
  timeZone: string;
  ownerId: string;
  status: BusinessSourceStatus;
  revision: number;
  authorizedAt: string;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  cursor: string | null;
  backfillSupported: boolean;
}

export interface RegisterBusinessSourceInput {
  id: string;
  organizationId: string;
  spaceIds: readonly string[];
  source: InspectionSource;
  name: string;
  connectorKind: BusinessSourceConnectorKind;
  credentialRef: string;
  allowedFields: readonly string[];
  fieldMap?: InspectionFieldMap;
  timeZone?: string;
  ownerId: string;
  authorizedAt: string;
  cursor?: string | null;
  backfillSupported?: boolean;
}

interface RevokeBusinessSourceInput {
  revokedAt: string;
  revokedBy: string;
  reason: string;
}

export interface SourceExtractionOptions {
  window?: { start: string; end: string };
  mode?: "live" | "backfill";
  strictFields?: boolean;
  requireEvidenceRef?: boolean;
}

interface SourceExtractionResult {
  authorizedFacts: InspectionFact[];
  strippedFields: string[];
  filteredOutOfWindow: number;
  skippedFromInspection: number;
}

const PLAINTEXT_SECRET_PATTERNS = [
  /:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\bbearer\s+[a-z0-9._-]{8,}/i,
  /\bsk-[a-z0-9]{12,}/i,
  /\b(?:password|passwd|api[_-]?key|secret|token)\s*[:=]\s*\S+/i,
];

export function requireText(value: string | null | undefined, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new InspectionError("BAD_REQUEST", `${label} must be a non-empty string.`);
  }
  return value.trim();
}

export function parseIsoMs(value: string, label: string): number {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new InspectionError("BAD_REQUEST", `${label} must be a valid ISO timestamp.`);
  }
  return ms;
}

function assertSafeCredentialRef(credentialRef: string): string {
  const trimmed = requireText(credentialRef, "credentialRef");
  if (PLAINTEXT_SECRET_PATTERNS.some((pattern) => pattern.test(trimmed))) {
    throw new InspectionError(
      "BAD_REQUEST",
      "Business source must store a credential reference, never a plaintext secret.",
      "PLAINTEXT_SECRET_FORBIDDEN",
    );
  }
  return trimmed;
}

/** Register an authorized read-only/approved business source with field whitelist and credential reference. */
export function registerBusinessSource(
  input: RegisterBusinessSourceInput,
): AuthorizedBusinessSource {
  if (!Object.hasOwn(metricFields, input.source)) {
    throw new InspectionError("BAD_REQUEST", "Unsupported business inspection source.");
  }
  const id = requireText(input.id, "source id");
  const organizationId = requireText(input.organizationId, "organizationId");
  const name = requireText(input.name, "source name");
  const ownerId = requireText(input.ownerId, "ownerId");
  const credentialRef = assertSafeCredentialRef(input.credentialRef);
  parseIsoMs(input.authorizedAt, "authorizedAt");
  if (!input.spaceIds.length || input.spaceIds.some((spaceId) => !spaceId.trim())) {
    throw new InspectionError("BAD_REQUEST", "Business source requires at least one spaceId.");
  }
  const allowedFields = [
    ...new Set(input.allowedFields.map((field) => requireText(field, "allowedField"))),
  ].sort();
  if (!allowedFields.length) {
    throw new InspectionError(
      "BAD_REQUEST",
      "Business source requires an explicit allowedFields whitelist.",
    );
  }
  const allowedSet = new Set(allowedFields);
  let fieldMap: InspectionFieldMap | undefined;
  if (input.fieldMap) {
    const validated: Record<string, string> = {};
    for (const [logicalField, physicalField] of Object.entries(input.fieldMap)) {
      const logical = requireText(logicalField, "fieldMap logical key");
      const physical = requireText(physicalField, "fieldMap physical target");
      if (!allowedSet.has(logical) && !allowedSet.has(physical)) {
        throw new InspectionError(
          "FORBIDDEN",
          `Mapped field "${physical}" is outside authorized allowedFields.`,
          "FIELD_NOT_AUTHORIZED",
        );
      }
      validated[logical] = physical;
    }
    fieldMap = validated;
  }
  return {
    id,
    organizationId,
    spaceIds: [...new Set(input.spaceIds.map((spaceId) => spaceId.trim()))].sort(),
    source: input.source,
    name,
    connectorKind: input.connectorKind,
    credentialRef,
    allowedFields,
    ...(fieldMap ? { fieldMap } : {}),
    timeZone: input.timeZone?.trim() || "Asia/Shanghai",
    ownerId,
    status: "active",
    revision: 1,
    authorizedAt: input.authorizedAt,
    revokedAt: null,
    revokedBy: null,
    revokeReason: null,
    cursor: input.cursor ?? null,
    backfillSupported: input.backfillSupported ?? true,
  };
}

/** Revoke business source authorization. Future extractions are blocked while historical snapshots stay readable. */
export function revokeBusinessSource(
  source: AuthorizedBusinessSource,
  input: RevokeBusinessSourceInput,
): AuthorizedBusinessSource {
  parseIsoMs(input.revokedAt, "revokedAt");
  const revokedBy = requireText(input.revokedBy, "revokedBy");
  const reason = requireText(input.reason, "revoke reason");
  if (source.status === "revoked") {
    return source;
  }
  return {
    ...source,
    status: "revoked",
    revision: source.revision + 1,
    revokedAt: input.revokedAt,
    revokedBy,
    revokeReason: reason,
  };
}

function buildAuthorizedFieldSet(source: AuthorizedBusinessSource): Set<string> {
  const allowed = new Set(source.allowedFields);
  if (source.fieldMap) {
    for (const [logical, physical] of Object.entries(source.fieldMap)) {
      allowed.add(logical);
      allowed.add(physical);
    }
  }
  return allowed;
}

/** Validate source authorization, scope, time window (for backfill), and field whitelist before metric calculation. */
export function validateSourceExtraction(
  source: AuthorizedBusinessSource,
  rawScope: InspectionScope,
  rawFacts: readonly InspectionFact[],
  options: SourceExtractionOptions = {},
): SourceExtractionResult {
  const scope = checkedScope(rawScope);
  if (source.status === "revoked") {
    throw new InspectionError(
      "FORBIDDEN",
      "Business data source authorization has been revoked.",
      "SOURCE_REVOKED",
    );
  }
  if (scope.organizationId !== source.organizationId) {
    throw new InspectionError(
      "FORBIDDEN",
      "Caller organization does not match business data source.",
    );
  }
  const sourceSpaces = new Set(source.spaceIds);
  if (!scope.spaceIds.every((spaceId) => sourceSpaces.has(spaceId))) {
    throw new InspectionError(
      "FORBIDDEN",
      "Requested spaces exceed the authorized business source scope.",
    );
  }
  const mode = options.mode ?? "live";
  let windowStartMs: number | null = null;
  let windowEndMs: number | null = null;
  if (mode === "backfill") {
    if (!source.backfillSupported) {
      throw new InspectionError(
        "CONFLICT",
        "This business source does not support historical window backfill.",
        "BACKFILL_UNSUPPORTED",
      );
    }
    if (!options.window) {
      throw new InspectionError("BAD_REQUEST", "Backfill requires a time window.");
    }
  }
  if (options.window) {
    windowStartMs = parseIsoMs(options.window.start, "window.start");
    windowEndMs = parseIsoMs(options.window.end, "window.end");
    if (windowStartMs >= windowEndMs) {
      throw new InspectionError("BAD_REQUEST", "window.start must be earlier than window.end.");
    }
  }
  const allowedFields = buildAuthorizedFieldSet(source);
  const strictFields = options.strictFields ?? true;
  const authorizedFacts: InspectionFact[] = [];
  const strippedSet = new Set<string>();
  let filteredOutOfWindow = 0;
  let skippedFromInspection = 0;

  for (const fact of rawFacts) {
    if (fact.fromInspection) {
      skippedFromInspection += 1;
      continue;
    }
    if (fact.organizationId !== source.organizationId || !sourceSpaces.has(fact.spaceId)) {
      throw new InspectionError(
        "FORBIDDEN",
        "Extracted fact falls outside the authorized business source scope.",
      );
    }
    if (options.requireEvidenceRef && !fact.evidenceRef?.trim()) {
      throw new InspectionError(
        "BAD_REQUEST",
        "Authorized business fact must carry an evidenceRef.",
        "EVIDENCE_REF_REQUIRED",
      );
    }
    if (windowStartMs !== null && windowEndMs !== null) {
      const occurredMs = parseIsoMs(fact.occurredAt, "fact.occurredAt");
      if (occurredMs < windowStartMs || occurredMs >= windowEndMs) {
        filteredOutOfWindow += 1;
        continue;
      }
    }
    const filteredFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fact.fields)) {
      if (!allowedFields.has(key)) {
        if (strictFields) {
          throw new InspectionError(
            "FORBIDDEN",
            `Field "${key}" is not within the authorized extraction scope.`,
            "FIELD_NOT_AUTHORIZED",
          );
        }
        strippedSet.add(key);
        continue;
      }
      filteredFields[key] = value;
    }
    authorizedFacts.push({
      ...fact,
      fields: filteredFields,
    });
  }

  return {
    authorizedFacts,
    strippedFields: [...strippedSet].sort(),
    filteredOutOfWindow,
    skippedFromInspection,
  };
}
