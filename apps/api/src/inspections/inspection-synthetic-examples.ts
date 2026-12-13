import type {
  InspectionFact,
  InspectionFinding,
  InspectionObject,
  InspectionScope,
  InspectionSnapshot,
  InspectionSource,
  SnapshotComparison,
} from "@rakazo/core";
import {
  businessDeadline,
  compareSnapshots,
  computeInspection,
  InspectionError,
  reconcileFindings,
  ticketInspectionFact,
} from "@rakazo/core";

export interface GenerateSyntheticExampleInput {
  source?: InspectionSource;
  organizationId?: string;
  spaceId?: string;
  scope?: Partial<InspectionScope>;
}

export interface SyntheticInspectionExample {
  exampleOnly: true;
  source: InspectionSource;
  scope: InspectionScope;
  before: InspectionSnapshot;
  after: InspectionSnapshot;
  comparison: SnapshotComparison;
  initialFindings: InspectionFinding[];
  afterFindings: InspectionFinding[];
}

export function forbidden(message = "Inspection access is unavailable."): never {
  throw new InspectionError("FORBIDDEN", message);
}

export function normalizeScope(scope: InspectionScope): InspectionScope {
  if (
    !scope.organizationId?.trim() ||
    !scope.spaceIds?.length ||
    scope.spaceIds.some((spaceId) => !spaceId?.trim()) ||
    (typeof scope.revision === "string"
      ? !scope.revision.trim()
      : !Number.isSafeInteger(scope.revision))
  ) {
    forbidden();
  }
  if (
    scope.minimumGroupSize !== undefined &&
    (!Number.isSafeInteger(scope.minimumGroupSize) || scope.minimumGroupSize < 1)
  ) {
    forbidden();
  }
  return {
    organizationId: scope.organizationId,
    spaceIds: [...new Set(scope.spaceIds)].sort(),
    canDrill: scope.canDrill === true,
    revision: scope.revision,
    minimumGroupSize: scope.minimumGroupSize,
  };
}

function buildSyntheticScope(input?: GenerateSyntheticExampleInput): InspectionScope {
  return normalizeScope({
    organizationId: input?.scope?.organizationId ?? input?.organizationId ?? "example-org",
    spaceIds: input?.scope?.spaceIds ?? [input?.spaceId ?? "example-plant"],
    revision: input?.scope?.revision ?? 1,
    canDrill: input?.scope?.canDrill ?? true,
    minimumGroupSize: input?.scope?.minimumGroupSize,
  });
}

function buildManufacturingExample(scope: InspectionScope): SyntheticInspectionExample {
  const spaceId = scope.spaceIds[0]!;
  const asOf = "2026-12-12T12:00:00+08:00";
  const backfilledAt = "2026-12-12T13:00:00+08:00";
  const makeObject = (objectId: string, ownerId: string): InspectionObject => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    ownerId,
    exampleOnly: true,
  });
  const makeOrder = (
    objectId: string,
    ownerId: string,
    qty: number,
    perUnit: number,
    stock: number | null,
    capacity: number,
    version = 1,
    importedAt?: string,
  ): InspectionFact => ({
    ...makeObject(objectId, ownerId),
    version,
    occurredAt: "2026-12-11T00:00:00+08:00",
    importedAt,
    evidenceRef: `example-allocation-${objectId}-v${version}`,
    fields: { qty, perUnit, stock, capacity, unit: "把" },
  });

  const roster = [
    makeObject("A", "material-planner"),
    makeObject("B", "production-lead"),
    makeObject("C", "schedule-planner"),
    makeObject("D", "data-steward"),
  ];
  const orderA = makeOrder("A", "material-planner", 120, 4, 450, 130);
  const orderB = makeOrder("B", "production-lead", 80, 2, 160, 80);
  const orderC = makeOrder("C", "schedule-planner", 50, 4, 220, 45);
  const orderDMissing = makeOrder("D", "data-steward", 50, 4, null, 60, 1);
  const orderDBackfilled = makeOrder("D", "data-steward", 50, 4, 200, 60, 2, backfilledAt);

  const before = computeInspection({
    source: "manufacturing",
    exampleOnly: true,
    scope,
    asOf,
    timeZone: "Asia/Shanghai",
    revision: 1,
    roster,
    facts: [orderA, orderB, orderC, orderDMissing],
  });
  const after = computeInspection({
    source: "manufacturing",
    exampleOnly: true,
    scope,
    asOf,
    calculatedAt: backfilledAt,
    timeZone: "Asia/Shanghai",
    revision: 2,
    roster,
    facts: [orderA, orderB, orderC, orderDMissing, orderDBackfilled],
  });
  const comparison = compareSnapshots(before, after);
  const initialFindings = scope.canDrill ? reconcileFindings([], before).findings : [];
  const afterFindings = scope.canDrill ? reconcileFindings(initialFindings, after).findings : [];

  return {
    exampleOnly: true,
    source: "manufacturing",
    scope,
    before,
    after,
    comparison,
    initialFindings,
    afterFindings,
  };
}

function buildTicketExample(scope: InspectionScope): SyntheticInspectionExample {
  const spaceId = scope.spaceIds[0]!;
  const asOf = "2026-12-12T12:00:00+08:00";
  const backfilledAt = "2026-12-12T13:00:00+08:00";
  const createdAt = "2026-12-11T09:00:00+08:00";

  const rootOverdue = ticketInspectionFact(
    {
      id: "T-01",
      spaceId,
      assigneeUserId: "delivery-lead",
      createdAt,
      updatedAt: createdAt,
      dueDate: "2026-12-12T09:00:00+08:00",
    },
    {
      organizationId: scope.organizationId,
      parentId: null,
      acceptedAt: null,
      version: 1,
      exampleOnly: true,
    },
  );
  const rootAccepted = ticketInspectionFact(
    {
      id: "T-02",
      spaceId,
      assigneeUserId: "delivery-lead",
      createdAt,
      updatedAt: createdAt,
      dueDate: "2026-12-12T10:00:00+08:00",
    },
    {
      organizationId: scope.organizationId,
      parentId: null,
      acceptedAt: "2026-12-12T09:30:00+08:00",
      version: 1,
      exampleOnly: true,
    },
  );
  const rootUndated = ticketInspectionFact(
    {
      id: "T-03",
      spaceId,
      assigneeUserId: "ops-owner",
      createdAt,
      updatedAt: createdAt,
      dueDate: null,
    },
    {
      organizationId: scope.organizationId,
      parentId: null,
      acceptedAt: null,
      version: 1,
      exampleOnly: true,
    },
  );
  const rootDated = ticketInspectionFact(
    {
      id: "T-03",
      spaceId,
      assigneeUserId: "ops-owner",
      createdAt,
      updatedAt: backfilledAt,
      dueDate: "2026-12-13T18:00:00+08:00",
    },
    {
      organizationId: scope.organizationId,
      parentId: null,
      acceptedAt: null,
      version: 2,
      importedAt: backfilledAt,
      exampleOnly: true,
    },
  );
  const roster = ["T-01", "T-02", "T-03"].map((objectId) => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    exampleOnly: true,
  }));

  const before = computeInspection({
    source: "ticket",
    exampleOnly: true,
    scope,
    asOf,
    timeZone: "Asia/Shanghai",
    revision: 1,
    roster,
    facts: [rootOverdue, rootAccepted, rootUndated],
  });
  const after = computeInspection({
    source: "ticket",
    exampleOnly: true,
    scope,
    asOf,
    calculatedAt: backfilledAt,
    timeZone: "Asia/Shanghai",
    revision: 2,
    roster,
    facts: [rootOverdue, rootAccepted, rootUndated, rootDated],
  });
  const comparison = compareSnapshots(before, after);
  const initialFindings = scope.canDrill ? reconcileFindings([], before).findings : [];
  const afterFindings = scope.canDrill ? reconcileFindings(initialFindings, after).findings : [];

  return {
    exampleOnly: true,
    source: "ticket",
    scope,
    before,
    after,
    comparison,
    initialFindings,
    afterFindings,
  };
}

function buildServiceExample(scope: InspectionScope): SyntheticInspectionExample {
  const spaceId = scope.spaceIds[0]!;
  const timeZone = "Asia/Shanghai";
  const asOf = "2026-12-12T10:30:00+08:00";
  const backfilledAt = "2026-12-12T11:00:00+08:00";
  const occurredAt = "2026-12-12T09:00:00+08:00";
  const intervals = [
    { start: "2026-12-11T09:00", end: "2026-12-11T18:00" },
    { start: "2026-12-12T09:00", end: "2026-12-12T18:00" },
  ];
  const dueAt = businessDeadline("2026-12-12T09:00", 60, intervals, timeZone)!;
  const makeCase = (
    objectId: string,
    fields: InspectionFact["fields"],
    version = 1,
    importedAt?: string,
  ): InspectionFact => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    ownerId: "service-lead",
    exampleOnly: true,
    version,
    occurredAt,
    importedAt,
    evidenceRef: `example-service-${objectId}-v${version}`,
    fields,
  });

  const onTime = makeCase("S-01", {
    firstResponseDueAt: dueAt,
    receiptsComplete: true,
    firstResponseAt: "2026-12-12T09:40:00+08:00",
    responseKind: "sent",
  });
  const missed = makeCase("S-02", {
    firstResponseDueAt: dueAt,
    receiptsComplete: true,
    firstResponseAt: null,
  });
  const missingReceipt = makeCase("S-03", {
    firstResponseDueAt: dueAt,
    receiptsComplete: false,
    firstResponseAt: null,
  });
  const backfilledReceipt = makeCase(
    "S-03",
    {
      firstResponseDueAt: dueAt,
      receiptsComplete: true,
      firstResponseAt: "2026-12-12T09:50:00+08:00",
      responseKind: "sent",
    },
    2,
    backfilledAt,
  );
  const roster = ["S-01", "S-02", "S-03"].map((objectId) => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    exampleOnly: true,
  }));

  const before = computeInspection({
    source: "service",
    exampleOnly: true,
    scope,
    asOf,
    timeZone,
    revision: 1,
    roster,
    facts: [onTime, missed, missingReceipt],
  });
  const after = computeInspection({
    source: "service",
    exampleOnly: true,
    scope,
    asOf,
    calculatedAt: backfilledAt,
    timeZone,
    revision: 2,
    roster,
    facts: [onTime, missed, missingReceipt, backfilledReceipt],
  });
  const comparison = compareSnapshots(before, after);
  const initialFindings = scope.canDrill ? reconcileFindings([], before).findings : [];
  const afterFindings = scope.canDrill ? reconcileFindings(initialFindings, after).findings : [];

  return {
    exampleOnly: true,
    source: "service",
    scope,
    before,
    after,
    comparison,
    initialFindings,
    afterFindings,
  };
}

function buildCommitmentExample(scope: InspectionScope): SyntheticInspectionExample {
  const spaceId = scope.spaceIds[0]!;
  const asOf = "2026-12-12T12:00:00+08:00";
  const backfilledAt = "2026-12-12T13:00:00+08:00";
  const occurredAt = "2026-12-12T09:00:00+08:00";
  const makeEvent = (
    objectId: string,
    fields: InspectionFact["fields"],
    version = 1,
    importedAt?: string,
  ): InspectionFact => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    ownerId: "compliance-lead",
    exampleOnly: true,
    version,
    occurredAt,
    importedAt,
    evidenceRef: `example-commitment-${objectId}-v${version}`,
    fields,
  });

  const unapproved = makeEvent("CM-01", {
    action: "sent",
    approvalRequired: true,
    approvalValid: false,
    receiptId: "rcpt-01",
  });
  const blocked = makeEvent("CM-02", { action: "blocked" });
  const missingReceipt = makeEvent("CM-03", {
    action: "sent",
    approvalRequired: true,
    approvalValid: true,
  });
  const backfilledReceipt = makeEvent(
    "CM-03",
    {
      action: "sent",
      approvalRequired: true,
      approvalValid: true,
      receiptId: "rcpt-03",
    },
    2,
    backfilledAt,
  );
  const roster = ["CM-01", "CM-02", "CM-03"].map((objectId) => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    exampleOnly: true,
  }));

  const before = computeInspection({
    source: "commitment",
    exampleOnly: true,
    scope,
    asOf,
    timeZone: "Asia/Shanghai",
    revision: 1,
    roster,
    facts: [unapproved, blocked, missingReceipt],
  });
  const after = computeInspection({
    source: "commitment",
    exampleOnly: true,
    scope,
    asOf,
    calculatedAt: backfilledAt,
    timeZone: "Asia/Shanghai",
    revision: 2,
    roster,
    facts: [unapproved, blocked, missingReceipt, backfilledReceipt],
  });
  const comparison = compareSnapshots(before, after);
  const initialFindings = scope.canDrill ? reconcileFindings([], before).findings : [];
  const afterFindings = scope.canDrill ? reconcileFindings(initialFindings, after).findings : [];

  return {
    exampleOnly: true,
    source: "commitment",
    scope,
    before,
    after,
    comparison,
    initialFindings,
    afterFindings,
  };
}

function buildFinanceExample(scope: InspectionScope): SyntheticInspectionExample {
  const spaceId = scope.spaceIds[0]!;
  const asOf = "2026-12-12T12:00:00+08:00";
  const backfilledAt = "2026-12-12T13:00:00+08:00";
  const occurredAt = "2026-12-11T16:00:00+08:00";
  const makeLine = (
    objectId: string,
    fields: InspectionFact["fields"],
    version = 1,
    importedAt?: string,
  ): InspectionFact => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    ownerId: "finance-lead",
    exampleOnly: true,
    version,
    occurredAt,
    importedAt,
    evidenceRef: `example-voucher-${objectId}-v${version}`,
    fields,
  });

  const posted = makeLine("V-01", {
    posted: true,
    voucherId: "VCH-1001",
    amount: 120000,
    reversal: 20000,
    currency: "CNY",
    rateVersion: "2026-12",
  });
  const missingVoucher = makeLine("V-02", {
    posted: true,
    amount: 50000,
    reversal: 50000,
    currency: "CNY",
    rateVersion: "2026-12",
  });
  const backfilledVoucher = makeLine(
    "V-02",
    {
      posted: true,
      voucherId: "VCH-1002",
      amount: 50000,
      reversal: 50000,
      currency: "CNY",
      rateVersion: "2026-12",
    },
    2,
    backfilledAt,
  );
  const roster = ["V-01", "V-02"].map((objectId) => ({
    organizationId: scope.organizationId,
    spaceId,
    objectId,
    exampleOnly: true,
  }));

  const before = computeInspection({
    source: "finance",
    exampleOnly: true,
    scope,
    asOf,
    timeZone: "Asia/Shanghai",
    revision: 1,
    roster,
    facts: [posted, missingVoucher],
  });
  const after = computeInspection({
    source: "finance",
    exampleOnly: true,
    scope,
    asOf,
    calculatedAt: backfilledAt,
    timeZone: "Asia/Shanghai",
    revision: 2,
    roster,
    facts: [posted, missingVoucher, backfilledVoucher],
  });
  const comparison = compareSnapshots(before, after);
  const initialFindings = scope.canDrill ? reconcileFindings([], before).findings : [];
  const afterFindings = scope.canDrill ? reconcileFindings(initialFindings, after).findings : [];

  return {
    exampleOnly: true,
    source: "finance",
    scope,
    before,
    after,
    comparison,
    initialFindings,
    afterFindings,
  };
}

export function generateSyntheticInspectionExample(
  input?: GenerateSyntheticExampleInput,
): SyntheticInspectionExample {
  const source = input?.source ?? "manufacturing";
  const scope = buildSyntheticScope(input);
  switch (source) {
    case "manufacturing":
      return buildManufacturingExample(scope);
    case "ticket":
      return buildTicketExample(scope);
    case "service":
      return buildServiceExample(scope);
    case "commitment":
      return buildCommitmentExample(scope);
    case "finance":
      return buildFinanceExample(scope);
  }
}
