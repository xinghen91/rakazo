import { randomUUID } from "node:crypto";
import type {
  AuthorizedBusinessSource,
  CapabilityImprovementProposal,
  InspectionFact,
  InspectionFinding,
  NotificationPlan,
  RemediationCase,
} from "@rakazo/core";
import type { Prisma, PrismaClient } from "@rakazo/db";
import { readJsonColumn } from "@rakazo/db";
import type { InspectionRepository, StoredInspectionSnapshot } from "./inspection-service.js";
import type { RemediationRepository } from "./remediation-service.js";

type SnapshotRow = {
  id: string;
  organizationId: string;
  spaceId: string | null;
  record: unknown;
  createdAt: Date;
};

type FactRow = {
  snapshotId: string;
  organizationId: string;
  spaceId: string | null;
  facts: unknown;
};

type FindingRow = {
  id: string;
  organizationId: string;
  key: string;
  spaceId: string | null;
  record: unknown;
  createdAt?: Date;
  updatedAt?: Date;
};

type RemediationRecordKind = "source" | "case" | "proposal" | "notification";

type RemediationRecordRow = {
  id: string;
  organizationId: string;
  kind: string;
  spaceId: string | null;
  dedupeKey: string;
  record: unknown;
  createdAt?: Date;
  updatedAt?: Date;
};

interface InspectionSnapshotDelegate {
  findUnique(args: { where: { id: string } }): Promise<SnapshotRow | null>;
  findMany(args: {
    where: { organizationId: string };
    orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
  }): Promise<SnapshotRow[]>;
  upsert(args: {
    where: { id: string };
    create: {
      id: string;
      organizationId: string;
      spaceId: string | null;
      record: Prisma.InputJsonValue;
      createdAt: Date;
    };
    update: {
      organizationId: string;
      spaceId: string | null;
      record: Prisma.InputJsonValue;
      createdAt: Date;
    };
  }): Promise<unknown>;
}

interface InspectionFactDelegate {
  findMany(args: {
    where: { organizationId: string; snapshotId?: { in: string[] } };
  }): Promise<FactRow[]>;
  upsert(args: {
    where: { snapshotId: string };
    create: {
      snapshotId: string;
      organizationId: string;
      spaceId: string | null;
      facts: Prisma.InputJsonValue;
    };
    update: {
      organizationId: string;
      spaceId: string | null;
      facts: Prisma.InputJsonValue;
    };
  }): Promise<unknown>;
}

interface InspectionFindingDelegate {
  findUnique(args: {
    where: { organizationId_key: { organizationId: string; key: string } };
  }): Promise<FindingRow | null>;
  findMany(args: {
    where: { organizationId: string; spaceId?: { in: string[] } };
  }): Promise<FindingRow[]>;
  upsert(args: {
    where: { organizationId_key: { organizationId: string; key: string } };
    create: {
      id: string;
      organizationId: string;
      key: string;
      spaceId: string | null;
      record: Prisma.InputJsonValue;
    };
    update: {
      spaceId: string | null;
      record: Prisma.InputJsonValue;
    };
  }): Promise<unknown>;
}

interface RemediationRecordDelegate {
  findUnique(args: {
    where: {
      organizationId_kind_dedupeKey: {
        organizationId: string;
        kind: RemediationRecordKind;
        dedupeKey: string;
      };
    };
  }): Promise<RemediationRecordRow | null>;
  findFirst(args: {
    where: { kind: RemediationRecordKind; dedupeKey: string };
    select?: { id: true };
  }): Promise<{ id: string } | null>;
  findMany(args: {
    where: {
      organizationId?: string;
      kind: RemediationRecordKind;
      spaceId?: { in: string[] };
    };
    orderBy?: Array<{ createdAt?: "asc" | "desc"; id?: "asc" | "desc" }>;
  }): Promise<RemediationRecordRow[]>;
  upsert(args: {
    where: {
      organizationId_kind_dedupeKey: {
        organizationId: string;
        kind: RemediationRecordKind;
        dedupeKey: string;
      };
    };
    create: {
      id: string;
      organizationId: string;
      kind: RemediationRecordKind;
      spaceId: string | null;
      dedupeKey: string;
      record: Prisma.InputJsonValue;
    };
    update: {
      spaceId: string | null;
      record: Prisma.InputJsonValue;
    };
  }): Promise<unknown>;
}

type InspectionPersistenceDelegates = {
  inspectionSnapshot?: InspectionSnapshotDelegate;
  inspectionFact?: InspectionFactDelegate;
  inspectionFinding?: InspectionFindingDelegate;
  remediationRecord?: RemediationRecordDelegate;
};

type PersistencePrismaInput =
  | PrismaClient
  | Pick<PrismaClient, "space" | "member" | "spaceMember">
  | InspectionPersistenceDelegates;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toJsonInput<T>(value: T): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function makeSchema<T>(check: (value: unknown) => value is T) {
  return {
    safeParse(value: unknown): { success: true; data: T } | { success: false } {
      return check(value) ? { success: true, data: value } : { success: false };
    },
  };
}

function isStoredSnapshot(value: unknown): value is StoredInspectionSnapshot {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || typeof value.createdAt !== "string") return false;
  if (!isRecord(value.snapshot)) return false;
  if (typeof value.snapshot.source !== "string" || typeof value.snapshot.revision !== "number") {
    return false;
  }
  if (!isRecord(value.snapshot.scope) || !Array.isArray(value.snapshot.scope.spaceIds)) {
    return false;
  }
  return (
    typeof value.snapshot.scope.organizationId === "string" &&
    Array.isArray(value.snapshot.cards) &&
    Array.isArray(value.snapshot.contributions) &&
    Array.isArray(value.snapshot.risks) &&
    Array.isArray(value.snapshot.passed)
  );
}

function isInspectionFact(value: unknown): value is InspectionFact {
  if (!isRecord(value)) return false;
  return (
    typeof value.organizationId === "string" &&
    typeof value.spaceId === "string" &&
    typeof value.objectId === "string" &&
    typeof value.version === "number" &&
    typeof value.occurredAt === "string" &&
    isRecord(value.fields)
  );
}

function isInspectionFactArray(value: unknown): value is InspectionFact[] {
  return Array.isArray(value) && value.every(isInspectionFact);
}

function isInspectionFinding(value: unknown): value is InspectionFinding {
  if (!isRecord(value)) return false;
  return (
    typeof value.key === "string" &&
    typeof value.cycle === "number" &&
    typeof value.source === "string" &&
    typeof value.status === "string" &&
    isRecord(value.risk) &&
    typeof value.risk.organizationId === "string" &&
    typeof value.risk.spaceId === "string" &&
    Array.isArray(value.evidence)
  );
}

function isAuthorizedBusinessSource(value: unknown): value is AuthorizedBusinessSource {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.organizationId === "string" &&
    Array.isArray(value.spaceIds) &&
    typeof value.source === "string" &&
    typeof value.status === "string"
  );
}

function isRemediationCase(value: unknown): value is RemediationCase {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.organizationId === "string" &&
    typeof value.spaceId === "string" &&
    typeof value.source === "string" &&
    typeof value.fingerprint === "string" &&
    typeof value.ticketId === "string" &&
    typeof value.status === "string" &&
    typeof value.createdAt === "string"
  );
}

function isCapabilityProposal(value: unknown): value is CapabilityImprovementProposal {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.organizationId === "string" &&
    typeof value.patternKey === "string" &&
    Array.isArray(value.affectedSpaceIds)
  );
}

function isNotificationPlan(value: unknown): value is NotificationPlan {
  if (!isRecord(value)) return false;
  return (
    typeof value.dedupeKey === "string" &&
    typeof value.kind === "string" &&
    typeof value.organizationId === "string" &&
    typeof value.spaceId === "string" &&
    typeof value.recipientId === "string"
  );
}

const storedSnapshotSchema = makeSchema(isStoredSnapshot);
const factArraySchema = makeSchema(isInspectionFactArray);
const findingSchema = makeSchema(isInspectionFinding);
const businessSourceSchema = makeSchema(isAuthorizedBusinessSource);
const remediationCaseSchema = makeSchema(isRemediationCase);
const proposalSchema = makeSchema(isCapabilityProposal);
const notificationSchema = makeSchema(isNotificationPlan);

function spacesAuthorized(
  requiredSpaceIds: readonly string[],
  allowedSpaceIds: readonly string[],
): boolean {
  const allowed = new Set(allowedSpaceIds);
  return requiredSpaceIds.every((spaceId) => allowed.has(spaceId));
}

function resolveInspectionDelegates(prisma: PersistencePrismaInput): {
  inspectionSnapshot: InspectionSnapshotDelegate;
  inspectionFact: InspectionFactDelegate;
  inspectionFinding: InspectionFindingDelegate;
} {
  const candidate = prisma as InspectionPersistenceDelegates;
  if (!candidate.inspectionSnapshot || !candidate.inspectionFact || !candidate.inspectionFinding) {
    throw new Error(
      "PrismaClient is missing inspection persistence delegates (inspectionSnapshot, inspectionFact, inspectionFinding).",
    );
  }
  return {
    inspectionSnapshot: candidate.inspectionSnapshot,
    inspectionFact: candidate.inspectionFact,
    inspectionFinding: candidate.inspectionFinding,
  };
}

function resolveRemediationDelegate(prisma: PersistencePrismaInput): RemediationRecordDelegate {
  const candidate = prisma as InspectionPersistenceDelegates;
  if (!candidate.remediationRecord) {
    throw new Error(
      "PrismaClient is missing remediation persistence delegate (remediationRecord).",
    );
  }
  return candidate.remediationRecord;
}

function decodeSnapshotRow(row: SnapshotRow): StoredInspectionSnapshot {
  const parsed = readJsonColumn(
    storedSnapshotSchema,
    row.record,
    { table: "inspection_snapshots", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

function decodeFindingRow(row: FindingRow): InspectionFinding {
  const parsed = readJsonColumn(
    findingSchema,
    row.record,
    { table: "inspection_findings", column: "record", id: row.id },
    "reject",
  );
  return structuredClone(parsed);
}

/**
 * Creates a PostgreSQL-backed InspectionRepository using Prisma delegates resolved lazily on use.
 */
export function createPrismaInspectionRepository(
  prisma: PersistencePrismaInput,
): InspectionRepository {
  const delegates = () => resolveInspectionDelegates(prisma);

  async function findLatestSnapshotImpl(
    query: Parameters<InspectionRepository["findLatestSnapshot"]>[0],
  ): Promise<StoredInspectionSnapshot | null> {
    const rows = await delegates().inspectionSnapshot.findMany({
      where: { organizationId: query.organizationId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const requestedSpaces = query.spaceIds ? [...new Set(query.spaceIds)].sort() : null;
    const requestedSpaceKey = requestedSpaces ? JSON.stringify(requestedSpaces) : null;
    let best: { record: StoredInspectionSnapshot; exactSpace: boolean; order: number } | null =
      null;

    for (let index = 0; index < rows.length; index++) {
      const record = decodeSnapshotRow(rows[index]!);
      const { snapshot } = record;
      if (
        snapshot.scope.organizationId !== query.organizationId ||
        snapshot.source !== query.source ||
        snapshot.exampleOnly !== query.exampleOnly
      ) {
        continue;
      }
      if (requestedSpaces && !spacesAuthorized(snapshot.scope.spaceIds, requestedSpaces)) {
        continue;
      }
      const exactSpace =
        requestedSpaceKey !== null &&
        JSON.stringify([...snapshot.scope.spaceIds].sort()) === requestedSpaceKey;
      if (
        !best ||
        snapshot.revision > best.record.snapshot.revision ||
        (snapshot.revision === best.record.snapshot.revision &&
          ((exactSpace && !best.exactSpace) ||
            (exactSpace === best.exactSpace && index > best.order)))
      ) {
        best = { record, exactSpace, order: index };
      }
    }

    return best ? structuredClone(best.record) : null;
  }

  return {
    async getSnapshotById(snapshotId) {
      const row = await delegates().inspectionSnapshot.findUnique({ where: { id: snapshotId } });
      return row ? decodeSnapshotRow(row) : null;
    },

    findLatestSnapshot: findLatestSnapshotImpl,

    async listSnapshots(query) {
      if (query.spaceIds.length === 0) return [];
      const rows = await delegates().inspectionSnapshot.findMany({
        where: { organizationId: query.organizationId },
      });
      const allowed = new Set(query.spaceIds);
      const matched: StoredInspectionSnapshot[] = [];
      for (const row of rows) {
        const record = decodeSnapshotRow(row);
        const { snapshot } = record;
        if (
          snapshot.scope.organizationId !== query.organizationId ||
          snapshot.exampleOnly !== query.exampleOnly ||
          (query.source && snapshot.source !== query.source) ||
          !snapshot.scope.spaceIds.every((spaceId) => allowed.has(spaceId))
        ) {
          continue;
        }
        matched.push(record);
      }
      return matched.sort(
        (left, right) =>
          right.snapshot.revision - left.snapshot.revision ||
          right.createdAt.localeCompare(left.createdAt),
      );
    },

    async saveSnapshot(record) {
      const primarySpaceId = record.snapshot.scope.spaceIds[0] ?? null;
      const payload = toJsonInput(record);
      const createdAt = new Date(record.createdAt);
      await delegates().inspectionSnapshot.upsert({
        where: { id: record.id },
        create: {
          id: record.id,
          organizationId: record.snapshot.scope.organizationId,
          spaceId: primarySpaceId,
          record: payload,
          createdAt,
        },
        update: {
          organizationId: record.snapshot.scope.organizationId,
          spaceId: primarySpaceId,
          record: payload,
          createdAt,
        },
      });
    },

    async listFacts(query) {
      const allowed = query.spaceIds ? new Set(query.spaceIds) : null;
      if (allowed && allowed.size === 0) return [];

      const snapshotRows = await delegates().inspectionSnapshot.findMany({
        where: { organizationId: query.organizationId },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      const matchingSnapshots = snapshotRows
        .map((row) => decodeSnapshotRow(row))
        .filter(
          ({ snapshot }) =>
            snapshot.scope.organizationId === query.organizationId &&
            snapshot.source === query.source &&
            snapshot.exampleOnly === query.exampleOnly &&
            snapshot.connected,
        )
        .sort(
          (left, right) =>
            left.createdAt.localeCompare(right.createdAt) ||
            left.snapshot.revision - right.snapshot.revision ||
            left.id.localeCompare(right.id),
        );
      if (matchingSnapshots.length === 0) return [];

      const factRows = await delegates().inspectionFact.findMany({
        where: {
          organizationId: query.organizationId,
          snapshotId: { in: matchingSnapshots.map((item) => item.id) },
        },
      });
      const factsBySnapshotId = new Map<string, InspectionFact[]>();
      for (const row of factRows) {
        const parsed = readJsonColumn(
          factArraySchema,
          row.facts,
          { table: "inspection_facts", column: "facts", id: row.snapshotId },
          "reject",
        );
        factsBySnapshotId.set(row.snapshotId, parsed);
      }

      // Replay connected snapshots chronologically so each space reflects its latest saved fact set.
      const latestBySpace = new Map<string, InspectionFact[]>();
      for (const record of matchingSnapshots) {
        const saved = factsBySnapshotId.get(record.id);
        if (!saved) continue;
        const grouped = new Map<string, InspectionFact[]>();
        for (const fact of saved) {
          if (
            fact.organizationId !== query.organizationId ||
            (fact.exampleOnly === true) !== query.exampleOnly
          ) {
            continue;
          }
          const bucket = grouped.get(fact.spaceId) ?? [];
          bucket.push(fact);
          grouped.set(fact.spaceId, bucket);
        }
        for (const spaceId of record.snapshot.scope.spaceIds) {
          latestBySpace.set(spaceId, grouped.get(spaceId) ?? []);
        }
        for (const [spaceId, bucket] of grouped.entries()) {
          latestBySpace.set(spaceId, bucket);
        }
      }

      const collected: InspectionFact[] = [];
      for (const [spaceId, spaceFacts] of latestBySpace.entries()) {
        if (allowed && !allowed.has(spaceId)) continue;
        for (const fact of spaceFacts) {
          collected.push(structuredClone(fact));
        }
      }
      return collected;
    },

    async saveFacts(query, facts) {
      const scopedSpaces = query.spaceIds ? new Set(query.spaceIds) : null;
      const authorizedFacts = facts.filter(
        (fact) =>
          fact.organizationId === query.organizationId &&
          (fact.exampleOnly === true) === query.exampleOnly &&
          (!scopedSpaces || scopedSpaces.has(fact.spaceId)),
      );
      const snapshotId = query.snapshotId ?? (await findLatestSnapshotImpl(query))?.id;
      if (!snapshotId) {
        throw new Error(
          "Saving inspection facts requires an existing snapshotId referencing inspection_snapshots.",
        );
      }
      const spaceId = query.spaceIds?.[0] ?? authorizedFacts[0]?.spaceId ?? null;
      const payload = toJsonInput(authorizedFacts);
      await delegates().inspectionFact.upsert({
        where: { snapshotId },
        create: {
          snapshotId,
          organizationId: query.organizationId,
          spaceId,
          facts: payload,
        },
        update: {
          organizationId: query.organizationId,
          spaceId,
          facts: payload,
        },
      });
    },

    async listFindings(query) {
      const allowedSpaces = query.spaceIds ? new Set(query.spaceIds) : null;
      if (allowedSpaces && allowedSpaces.size === 0) return [];
      const rows = await delegates().inspectionFinding.findMany({
        where: {
          organizationId: query.organizationId,
          ...(allowedSpaces ? { spaceId: { in: [...allowedSpaces] } } : {}),
        },
      });
      const result: InspectionFinding[] = [];
      for (const row of rows) {
        const finding = decodeFindingRow(row);
        if (
          finding.risk.organizationId !== query.organizationId ||
          (finding.risk.exampleOnly === true) !== query.exampleOnly ||
          (query.source && finding.source !== query.source) ||
          (query.status && finding.status !== query.status) ||
          (allowedSpaces && !allowedSpaces.has(finding.risk.spaceId))
        ) {
          continue;
        }
        result.push(finding);
      }
      return result;
    },

    async getFindingByKey(query) {
      const row = await delegates().inspectionFinding.findUnique({
        where: {
          organizationId_key: {
            organizationId: query.organizationId,
            key: query.key,
          },
        },
      });
      return row ? decodeFindingRow(row) : null;
    },

    async saveFindings(findings) {
      for (const finding of findings) {
        const organizationId = finding.risk.organizationId;
        const spaceId = finding.risk.spaceId;
        const payload = toJsonInput(finding);
        await delegates().inspectionFinding.upsert({
          where: {
            organizationId_key: {
              organizationId,
              key: finding.key,
            },
          },
          create: {
            id: randomUUID(),
            organizationId,
            key: finding.key,
            spaceId,
            record: payload,
          },
          update: {
            spaceId,
            record: payload,
          },
        });
      }
    },
  };
}

/**
 * Creates a PostgreSQL-backed RemediationRepository using the shared Prisma client lazily on use.
 */
export function createPrismaRemediationRepository(
  prisma: PersistencePrismaInput,
): RemediationRepository {
  const delegate = () => resolveRemediationDelegate(prisma);

  return {
    async saveSource(source) {
      const spaceId = source.spaceIds[0] ?? null;
      const payload = toJsonInput(source);
      await delegate().upsert({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: source.organizationId,
            kind: "source",
            dedupeKey: source.id,
          },
        },
        create: {
          id: randomUUID(),
          organizationId: source.organizationId,
          kind: "source",
          spaceId,
          dedupeKey: source.id,
          record: payload,
        },
        update: {
          spaceId,
          record: payload,
        },
      });
    },

    async getSourceById(query) {
      const row = await delegate().findUnique({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: query.organizationId,
            kind: "source",
            dedupeKey: query.sourceId,
          },
        },
      });
      if (!row) return null;
      const parsed = readJsonColumn(
        businessSourceSchema,
        row.record,
        { table: "remediation_records", column: "record", id: row.id },
        "reject",
      );
      return structuredClone(parsed);
    },

    async listSources(query) {
      const allowed = query.spaceIds ? new Set(query.spaceIds) : null;
      if (allowed && allowed.size === 0) return [];
      const rows = await delegate().findMany({
        where: { organizationId: query.organizationId, kind: "source" },
      });
      const matched: AuthorizedBusinessSource[] = [];
      for (const row of rows) {
        const item = readJsonColumn(
          businessSourceSchema,
          row.record,
          { table: "remediation_records", column: "record", id: row.id },
          "reject",
        );
        if (item.organizationId !== query.organizationId) continue;
        if (query.source && item.source !== query.source) continue;
        if (allowed && !item.spaceIds.some((spaceId) => allowed.has(spaceId))) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.id.localeCompare(right.id));
    },

    async saveCase(record) {
      const payload = toJsonInput(record);
      await delegate().upsert({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: record.organizationId,
            kind: "case",
            dedupeKey: record.id,
          },
        },
        create: {
          id: randomUUID(),
          organizationId: record.organizationId,
          kind: "case",
          spaceId: record.spaceId,
          dedupeKey: record.id,
          record: payload,
        },
        update: {
          spaceId: record.spaceId,
          record: payload,
        },
      });
    },

    async getCaseById(query) {
      const row = await delegate().findUnique({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: query.organizationId,
            kind: "case",
            dedupeKey: query.caseId,
          },
        },
      });
      if (!row) return null;
      const parsed = readJsonColumn(
        remediationCaseSchema,
        row.record,
        { table: "remediation_records", column: "record", id: row.id },
        "reject",
      );
      return structuredClone(parsed);
    },

    async listCases(query) {
      const allowed = query.spaceIds ? new Set(query.spaceIds) : null;
      if (allowed && allowed.size === 0) return [];
      const rows = await delegate().findMany({
        where: {
          organizationId: query.organizationId,
          kind: "case",
          ...(allowed ? { spaceId: { in: [...allowed] } } : {}),
        },
      });
      const matched: RemediationCase[] = [];
      for (const row of rows) {
        const item = readJsonColumn(
          remediationCaseSchema,
          row.record,
          { table: "remediation_records", column: "record", id: row.id },
          "reject",
        );
        if (item.organizationId !== query.organizationId) continue;
        if (query.source && item.source !== query.source) continue;
        if (query.status && item.status !== query.status) continue;
        if (allowed && !allowed.has(item.spaceId)) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    },

    async saveProposal(proposal) {
      const spaceId = proposal.affectedSpaceIds[0] ?? null;
      const payload = toJsonInput(proposal);
      await delegate().upsert({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: proposal.organizationId,
            kind: "proposal",
            dedupeKey: proposal.id,
          },
        },
        create: {
          id: randomUUID(),
          organizationId: proposal.organizationId,
          kind: "proposal",
          spaceId,
          dedupeKey: proposal.id,
          record: payload,
        },
        update: {
          spaceId,
          record: payload,
        },
      });
    },

    async listProposals(query) {
      const rows = await delegate().findMany({
        where: { organizationId: query.organizationId, kind: "proposal" },
      });
      const matched: CapabilityImprovementProposal[] = [];
      for (const row of rows) {
        const item = readJsonColumn(
          proposalSchema,
          row.record,
          { table: "remediation_records", column: "record", id: row.id },
          "reject",
        );
        if (item.organizationId !== query.organizationId) continue;
        matched.push(structuredClone(item));
      }
      return matched.sort((left, right) => left.patternKey.localeCompare(right.patternKey));
    },

    async hasNotification(dedupeKey) {
      const existing = await delegate().findFirst({
        where: { kind: "notification", dedupeKey },
        select: { id: true },
      });
      return existing !== null;
    },

    async recordNotification(dedupeKey, notification) {
      const payload = toJsonInput(notification);
      await delegate().upsert({
        where: {
          organizationId_kind_dedupeKey: {
            organizationId: notification.organizationId,
            kind: "notification",
            dedupeKey,
          },
        },
        create: {
          id: randomUUID(),
          organizationId: notification.organizationId,
          kind: "notification",
          spaceId: notification.spaceId,
          dedupeKey,
          record: payload,
        },
        update: {
          spaceId: notification.spaceId,
          record: payload,
        },
      });
    },

    async listNotifications() {
      const rows = await delegate().findMany({
        where: { kind: "notification" },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      return rows.map((row) =>
        structuredClone(
          readJsonColumn(
            notificationSchema,
            row.record,
            { table: "remediation_records", column: "record", id: row.id },
            "reject",
          ),
        ),
      );
    },
  };
}
