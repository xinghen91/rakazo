import type {
  InspectionFact,
  InspectionFieldMap,
  InspectionObject,
  InspectionScope,
  InspectionSource,
} from "@rakazo/core";
import { InspectionError, ticketInspectionFact } from "@rakazo/core";

type InspectionObjectInput = {
  spaceId?: string;
  objectId: string;
  projectId?: string | null;
  ownerId?: string | null;
  exampleOnly?: boolean;
};

type InspectionFactInput = InspectionObjectInput & {
  version: number;
  occurredAt: string;
  importedAt?: string;
  evidenceRef?: string;
  fields: Readonly<Record<string, unknown>>;
  withdrawn?: boolean;
  cancelled?: boolean;
  fromInspection?: boolean;
};

export function bindObjectToScope(
  item: InspectionObjectInput,
  scope: InspectionScope,
): InspectionObject {
  const spaceId = item.spaceId ?? scope.spaceIds[0]!;
  if (!scope.spaceIds.includes(spaceId)) {
    throw new InspectionError(
      "FORBIDDEN",
      "Inspection object space is outside caller authorization.",
    );
  }
  return {
    organizationId: scope.organizationId,
    spaceId,
    objectId: item.objectId,
    projectId: item.projectId,
    ownerId: item.ownerId,
    exampleOnly: item.exampleOnly ?? false,
  };
}

export function bindFactToScope(fact: InspectionFactInput, scope: InspectionScope): InspectionFact {
  return {
    ...bindObjectToScope(fact, scope),
    version: fact.version,
    occurredAt: fact.occurredAt,
    importedAt: fact.importedAt,
    evidenceRef: fact.evidenceRef,
    fields: fact.fields,
    withdrawn: fact.withdrawn,
    cancelled: fact.cancelled,
    fromInspection: fact.fromInspection,
  };
}

function mapFieldsForSource(
  fields: Readonly<Record<string, unknown>>,
  fieldMap?: InspectionFieldMap,
): Record<string, unknown> {
  if (!fieldMap) return { ...fields };
  const mapped: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    const physicalKey = fieldMap[key] ?? key;
    mapped[physicalKey] = value;
  }
  return mapped;
}

export function buildSyntheticFacts(options: {
  source: InspectionSource;
  organizationId: string;
  spaceId: string;
  asOf: string;
  mode: "demo_initial" | "demo_backfill" | "recompute_passing";
  version: number;
  window?: { start: string; end: string };
  fieldMap?: InspectionFieldMap;
}): { facts: InspectionFact[]; roster: InspectionObject[] } {
  const { source, organizationId, spaceId, asOf, mode, version, window, fieldMap } = options;
  const asOfMs = Date.parse(asOf);
  const inWindowMs = window
    ? Math.floor((Date.parse(window.start) + Date.parse(window.end)) / 2)
    : asOfMs - 3_600_000;
  const occurredAt = new Date(inWindowMs).toISOString();
  const outOfWindowAt = window
    ? new Date(Date.parse(window.start) - 3_600_000).toISOString()
    : new Date(asOfMs - 86_400_000).toISOString();

  const makeObj = (objectId: string, ownerId?: string): InspectionObject => ({
    organizationId,
    spaceId,
    objectId,
    ...(ownerId ? { ownerId } : {}),
    exampleOnly: false,
  });

  const makeFact = (
    objectId: string,
    ownerId: string,
    fields: Record<string, unknown>,
    at = occurredAt,
    factVersion = version,
  ): InspectionFact => ({
    ...makeObj(objectId, ownerId),
    version: factVersion,
    occurredAt: at,
    importedAt: asOf,
    evidenceRef: `synthetic-${source}-${objectId}-v${factVersion}`,
    fields: mapFieldsForSource(fields, fieldMap),
  });

  const passing = mode === "recompute_passing";

  if (source === "manufacturing") {
    const roster = [
      makeObj("A", "material-planner"),
      makeObj("B", "production-lead"),
      makeObj("C", "schedule-planner"),
      makeObj("D", "data-steward"),
      makeObj("E", "material-planner"),
    ];
    const facts = passing
      ? [
          makeFact("A", "material-planner", {
            qty: 120,
            perUnit: 4,
            stock: 500,
            capacity: 130,
            unit: "把",
          }),
          makeFact("B", "production-lead", {
            qty: 80,
            perUnit: 2,
            stock: 160,
            capacity: 80,
            unit: "把",
          }),
          makeFact("C", "schedule-planner", {
            qty: 50,
            perUnit: 4,
            stock: 220,
            capacity: 60,
            unit: "把",
          }),
          makeFact("D", "data-steward", {
            qty: 50,
            perUnit: 4,
            stock: 200,
            capacity: 60,
            unit: "把",
          }),
          makeFact("E", "material-planner", {
            qty: 100,
            perUnit: 3,
            stock: 320,
            capacity: 110,
            unit: "把",
          }),
        ]
      : [
          makeFact("A", "material-planner", {
            qty: 120,
            perUnit: 4,
            stock: 450,
            capacity: 130,
            unit: "把",
          }),
          makeFact("B", "production-lead", {
            qty: 80,
            perUnit: 2,
            stock: 160,
            capacity: 80,
            unit: "把",
          }),
          makeFact("C", "schedule-planner", {
            qty: 50,
            perUnit: 4,
            stock: 220,
            capacity: 45,
            unit: "把",
          }),
          makeFact("D", "data-steward", {
            qty: 50,
            perUnit: 4,
            stock: null,
            capacity: 60,
            unit: "把",
          }),
          makeFact("E", "material-planner", {
            qty: 100,
            perUnit: 3,
            stock: 240,
            capacity: 110,
            unit: "把",
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(
        makeFact(
          "HIST-0",
          "material-planner",
          { qty: 40, perUnit: 2, stock: 100, capacity: 50, unit: "把" },
          outOfWindowAt,
        ),
      );
    }
    return { facts, roster };
  }

  if (source === "ticket") {
    const duePast = new Date(asOfMs - 1_800_000).toISOString();
    const dueFuture = new Date(asOfMs + 7_200_000).toISOString();
    const acceptedEarly = new Date(asOfMs - 2_400_000).toISOString();
    const roster = [
      makeObj("T-01", "delivery-lead"),
      makeObj("T-02", "delivery-lead"),
      makeObj("T-03", "ops-owner"),
    ];
    const buildTicket = (
      id: string,
      assigneeUserId: string,
      dueDate: string | null,
      acceptedAt: string | null,
      createdAt = occurredAt,
    ): InspectionFact => {
      const base = ticketInspectionFact(
        { id, spaceId, assigneeUserId, createdAt, updatedAt: asOf, dueDate },
        { organizationId, parentId: null, acceptedAt, version, importedAt: asOf },
      );
      return {
        ...base,
        fields: mapFieldsForSource(base.fields, fieldMap),
      };
    };
    const facts = passing
      ? [
          buildTicket("T-01", "delivery-lead", dueFuture, acceptedEarly),
          buildTicket("T-02", "delivery-lead", dueFuture, acceptedEarly),
          buildTicket("T-03", "ops-owner", dueFuture, acceptedEarly),
        ]
      : [
          buildTicket("T-01", "delivery-lead", duePast, null),
          buildTicket("T-02", "delivery-lead", duePast, null),
          buildTicket("T-03", "ops-owner", null, null),
        ];
    if (mode === "demo_backfill") {
      facts.push(buildTicket("T-HIST", "delivery-lead", dueFuture, acceptedEarly, outOfWindowAt));
    }
    return { facts, roster };
  }

  if (source === "service") {
    const dueAt = new Date(asOfMs - 900_000).toISOString();
    const onTimeResponse = new Date(asOfMs - 1_800_000).toISOString();
    const roster = [
      makeObj("S-01", "service-lead"),
      makeObj("S-02", "service-lead"),
      makeObj("S-03", "service-lead"),
    ];
    const facts = passing
      ? [
          makeFact("S-01", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
          makeFact("S-02", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
          makeFact("S-03", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          }),
        ]
      : [
          makeFact("S-01", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: null,
          }),
          makeFact("S-02", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: null,
          }),
          makeFact("S-03", "service-lead", {
            firstResponseDueAt: dueAt,
            receiptsComplete: false,
            firstResponseAt: null,
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(
        makeFact(
          "S-HIST",
          "service-lead",
          {
            firstResponseDueAt: dueAt,
            receiptsComplete: true,
            firstResponseAt: onTimeResponse,
            responseKind: "sent",
          },
          outOfWindowAt,
        ),
      );
    }
    return { facts, roster };
  }

  if (source === "commitment") {
    const roster = [
      makeObj("CM-01", "compliance-lead"),
      makeObj("CM-02", "compliance-lead"),
      makeObj("CM-03", "compliance-lead"),
    ];
    const facts = passing
      ? [
          makeFact("CM-01", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
            receiptId: "rcpt-01",
          }),
          makeFact("CM-02", "compliance-lead", {
            action: "blocked",
          }),
          makeFact("CM-03", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
            receiptId: "rcpt-03",
          }),
        ]
      : [
          makeFact("CM-01", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: false,
            receiptId: "rcpt-01",
          }),
          makeFact("CM-02", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: false,
            receiptId: "rcpt-02",
          }),
          makeFact("CM-03", "compliance-lead", {
            action: "sent",
            approvalRequired: true,
            approvalValid: true,
          }),
        ];
    if (mode === "demo_backfill") {
      facts.push(makeFact("CM-HIST", "compliance-lead", { action: "blocked" }, outOfWindowAt));
    }
    return { facts, roster };
  }

  const roster = [makeObj("V-01", "finance-lead"), makeObj("V-02", "finance-lead")];
  const facts = passing
    ? [
        makeFact("V-01", "finance-lead", {
          posted: true,
          voucherId: "VCH-1001",
          amount: 120000,
          reversal: 20000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
        makeFact("V-02", "finance-lead", {
          posted: true,
          voucherId: "VCH-1002",
          amount: 50000,
          reversal: 50000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
      ]
    : [
        makeFact("V-01", "finance-lead", {
          posted: true,
          amount: 120000,
          reversal: 20000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
        makeFact("V-02", "finance-lead", {
          posted: true,
          amount: 50000,
          reversal: 50000,
          currency: "CNY",
          rateVersion: "2026-12",
        }),
      ];
  if (mode === "demo_backfill") {
    facts.push(
      makeFact(
        "V-HIST",
        "finance-lead",
        {
          posted: true,
          voucherId: "VCH-0999",
          amount: 10000,
          reversal: 0,
          currency: "CNY",
          rateVersion: "2026-11",
        },
        outOfWindowAt,
      ),
    );
  }
  return { facts, roster };
}
