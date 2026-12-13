import type { TicketPriority, TicketStatus } from "@rakazo/contracts";
import { TICKET_PRIORITIES, TICKET_STATUSES } from "@rakazo/contracts";
import type {
  CsvParseError,
  CsvParseResult,
  CsvTicketField,
  ExportedAttachmentSummary,
  ExportedTicket,
  RedactionAuditSummary,
  SpacePackageBundle,
} from "./package-export.js";
import {
  exportSpaceBundle,
  redactSensitiveData,
  VALID_PRIORITY_SET,
  VALID_STATUS_SET,
} from "./package-export.js";

const CSV_COLUMNS: readonly CsvTicketField[] = [
  "sourceKey",
  "sourceRef",
  "title",
  "description",
  "status",
  "priority",
  "labelKeys",
  "assigneeAgentKey",
  "assigneeCrewKey",
  "assigneeMemberEmail",
  "estimateHours",
  "dueDate",
  "attachmentDigests",
] as const;

const CSV_HEADER_ALIASES: Record<CsvTicketField, readonly string[]> = {
  sourceKey: ["sourcekey", "source_key", "key", "id", "源键", "任务键"],
  sourceRef: ["sourceref", "source_ref", "ref", "编号", "任务编号", "来源编号"],
  title: ["title", "summary", "subject", "name", "标题", "任务标题"],
  description: ["description", "desc", "body", "details", "描述", "详情"],
  status: ["status", "state", "状态"],
  priority: ["priority", "severity", "优先级"],
  labelKeys: ["labelkeys", "label_keys", "labels", "tags", "标签"],
  assigneeAgentKey: [
    "assigneeagentkey",
    "assignee_agent_key",
    "agent",
    "bot",
    "执行agent",
    "执行人agent",
  ],
  assigneeCrewKey: ["assigneecrewkey", "assignee_crew_key", "crew", "team", "执行小队", "小队"],
  assigneeMemberEmail: [
    "assigneememberemail",
    "assignee_member_email",
    "assignee",
    "email",
    "负责人邮箱",
    "成员邮箱",
  ],
  estimateHours: ["estimatehours", "estimate_hours", "estimate", "hours", "估时", "工时"],
  dueDate: ["duedate", "due_date", "due", "deadline", "截止日期"],
  attachmentDigests: ["attachmentdigests", "attachment_digests", "attachments", "附件摘要"],
};

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatAttachmentDigests(
  attachments: readonly ExportedAttachmentSummary[] | undefined,
): string {
  if (!attachments?.length) return "";
  return attachments
    .map(
      (item) =>
        `${item.sourceKey}|${item.filename}|${item.mimeType}|${item.sizeBytes}|${item.sha256}`,
    )
    .join(";");
}

function parseAttachmentDigests(raw: string): ExportedAttachmentSummary[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  return trimmed
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part, index) => {
      const segments = part.split("|");
      if (segments.length >= 5) {
        const [sourceKey, filename, mimeType, sizeText, sha256] = segments;
        return {
          sourceKey: sourceKey || `att-${index + 1}`,
          filename: filename || `attachment-${index + 1}`,
          mimeType: mimeType || "application/octet-stream",
          sizeBytes: Number.isFinite(Number(sizeText))
            ? Math.max(0, Math.trunc(Number(sizeText)))
            : 0,
          sha256: sha256 || "",
        };
      }
      const [filename, sha256] = part.split("#");
      return {
        sourceKey: `att-${index + 1}`,
        filename: (filename ?? "").trim() || `attachment-${index + 1}`,
        mimeType: "application/octet-stream",
        sizeBytes: 0,
        sha256: (sha256 ?? "").trim(),
      };
    });
}

/** Exports tickets as RFC-4180 CSV after scrubbing any embedded sensitive tokens. */
export function exportTicketsToCsv(tickets: readonly ExportedTicket[]): {
  csv: string;
  ticketCount: number;
  redactionAudit: RedactionAuditSummary;
} {
  const { value: sanitizedTickets, audit } = redactSensitiveData(tickets, "csvTickets");
  const headerLine = CSV_COLUMNS.join(",");
  const lines = [headerLine];
  for (const ticket of sanitizedTickets) {
    const values: Record<CsvTicketField, string> = {
      sourceKey: ticket.sourceKey,
      sourceRef: ticket.sourceRef ?? "",
      title: ticket.title,
      description: ticket.description ?? "",
      status: ticket.status,
      priority: ticket.priority,
      labelKeys: (ticket.labelKeys ?? []).join(";"),
      assigneeAgentKey: ticket.assigneeAgentKey ?? "",
      assigneeCrewKey: ticket.assigneeCrewKey ?? "",
      assigneeMemberEmail: ticket.assigneeMemberEmail ?? "",
      estimateHours: ticket.estimateHours == null ? "" : String(ticket.estimateHours),
      dueDate: ticket.dueDate ?? "",
      attachmentDigests: formatAttachmentDigests(ticket.attachments),
    };
    lines.push(CSV_COLUMNS.map((column) => escapeCsvCell(values[column])).join(","));
  }
  return {
    csv: lines.join("\n"),
    ticketCount: sanitizedTickets.length,
    redactionAudit: audit,
  };
}

function parseRawCsvRows(csvText: string): Array<{ lineNumber: number; cells: string[] }> {
  const source = csvText.replace(/^\uFEFF/, "");
  const rows: Array<{ lineNumber: number; cells: string[] }> = [];
  let currentCells: string[] = [];
  let currentField = "";
  let inQuotes = false;
  let lineNumber = 1;
  let rowStartLine = 1;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (inQuotes) {
      if (char === '"') {
        if (next === '"') {
          currentField += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (char === "\n") lineNumber += 1;
        currentField += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      currentCells.push(currentField);
      currentField = "";
      continue;
    }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && next === "\n") index += 1;
      currentCells.push(currentField);
      if (currentCells.some((cell) => cell.trim() !== "")) {
        rows.push({ lineNumber: rowStartLine, cells: currentCells });
      }
      currentCells = [];
      currentField = "";
      lineNumber += 1;
      rowStartLine = lineNumber;
      continue;
    }
    currentField += char;
  }

  currentCells.push(currentField);
  if (currentCells.some((cell) => cell.trim() !== "")) {
    rows.push({ lineNumber: rowStartLine, cells: currentCells });
  }
  return rows;
}

function resolveCsvColumnMapping(
  headers: readonly string[],
  explicit?: Partial<Record<CsvTicketField, string>>,
): {
  mapping: Partial<Record<CsvTicketField, number>>;
  resolvedMapping: Partial<Record<CsvTicketField, string>>;
  missingMappedColumns: CsvParseError[];
} {
  const headerByLower = new Map<string, { index: number; header: string }>();
  headers.forEach((header, index) => {
    const normalized = header.trim().toLowerCase();
    if (normalized && !headerByLower.has(normalized)) {
      headerByLower.set(normalized, { index, header: header.trim() });
    }
  });

  const mapping: Partial<Record<CsvTicketField, number>> = {};
  const resolvedMapping: Partial<Record<CsvTicketField, string>> = {};
  const missingMappedColumns: CsvParseError[] = [];

  for (const field of CSV_COLUMNS) {
    const customHeader = explicit?.[field]?.trim();
    if (customHeader) {
      const found = headerByLower.get(customHeader.toLowerCase());
      if (!found) {
        missingMappedColumns.push({
          row: 1,
          column: customHeader,
          code: "MISSING_MAPPED_COLUMN",
          message: `Mapped column "${customHeader}" for "${field}" does not exist in CSV header.`,
        });
      } else {
        mapping[field] = found.index;
        resolvedMapping[field] = found.header;
      }
      continue;
    }
    for (const alias of CSV_HEADER_ALIASES[field]) {
      const found = headerByLower.get(alias.toLowerCase());
      if (found) {
        mapping[field] = found.index;
        resolvedMapping[field] = found.header;
        break;
      }
    }
  }

  return { mapping, resolvedMapping, missingMappedColumns };
}

function isValidIsoDateOrDateTime(value: string): boolean {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && value.includes("T");
}

/**
 * Parses a CSV ticket sheet with optional custom column mapping, required-field validation, and
 * row-level error diagnostics.
 */
export function parseTicketsCsv(
  csvText: string,
  options: {
    columnMapping?: Partial<Record<CsvTicketField, string>>;
    defaultStatus?: TicketStatus;
    defaultPriority?: TicketPriority;
  } = {},
): CsvParseResult {
  const rows = parseRawCsvRows(csvText);
  if (rows.length === 0) {
    return {
      tickets: [],
      errors: [
        {
          row: 1,
          column: "",
          code: "EMPTY_CSV",
          message: "CSV input is empty.",
        },
      ],
      totalRows: 0,
      validRows: 0,
      headers: [],
      resolvedMapping: {},
    };
  }

  const headerRow = rows[0]!;
  const headers = headerRow.cells.map((cell) => cell.trim());
  const { mapping, resolvedMapping, missingMappedColumns } = resolveCsvColumnMapping(
    headers,
    options.columnMapping,
  );
  const errors: CsvParseError[] = [...missingMappedColumns];

  if (mapping.title === undefined) {
    errors.push({
      row: 1,
      column: "title",
      code: "MISSING_REQUIRED_COLUMN",
      message: 'Required column "title" is missing from CSV header.',
    });
  }
  if (mapping.sourceKey === undefined && mapping.sourceRef === undefined) {
    errors.push({
      row: 1,
      column: "sourceKey",
      code: "MISSING_REQUIRED_COLUMN",
      message: 'CSV header must include "sourceKey" or "sourceRef" for idempotent import.',
    });
  }

  const dataRows = rows.slice(1);
  if (errors.length > 0) {
    return {
      tickets: [],
      errors,
      totalRows: dataRows.length,
      validRows: 0,
      headers,
      resolvedMapping,
    };
  }

  const seenKeys = new Set<string>();
  const tickets: ExportedTicket[] = [];

  for (const row of dataRows) {
    const read = (field: CsvTicketField): string => {
      const colIndex = mapping[field];
      return colIndex === undefined ? "" : (row.cells[colIndex] ?? "").trim();
    };

    const rowErrors: CsvParseError[] = [];
    const title = read("title");
    if (!title) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.title ?? "title",
        code: "REQUIRED_FIELD",
        message: `Row ${row.lineNumber}: title is required.`,
      });
    }

    const rawSourceRef = read("sourceRef");
    const sourceKey = read("sourceKey") || rawSourceRef;
    if (!sourceKey) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.sourceKey ?? "sourceKey",
        code: "REQUIRED_FIELD",
        message: `Row ${row.lineNumber}: sourceKey is required.`,
      });
    } else if (seenKeys.has(sourceKey)) {
      rowErrors.push({
        row: row.lineNumber,
        column: resolvedMapping.sourceKey ?? "sourceKey",
        code: "DUPLICATE_SOURCE_KEY",
        message: `Row ${row.lineNumber}: duplicate sourceKey "${sourceKey}" in CSV.`,
      });
    }

    const rawStatus = read("status");
    let status: TicketStatus = options.defaultStatus ?? "todo";
    if (rawStatus) {
      const normalizedStatus = rawStatus.toLowerCase();
      if (!VALID_STATUS_SET.has(normalizedStatus)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.status ?? "status",
          code: "INVALID_STATUS",
          message: `Row ${row.lineNumber}: invalid status "${rawStatus}". Allowed: ${TICKET_STATUSES.join(", ")}.`,
        });
      } else {
        status = normalizedStatus as TicketStatus;
      }
    }

    const rawPriority = read("priority");
    let priority: TicketPriority = options.defaultPriority ?? "normal";
    if (rawPriority) {
      const normalizedPriority = rawPriority.toLowerCase();
      const mapped = normalizedPriority === "medium" ? "normal" : normalizedPriority;
      if (!VALID_PRIORITY_SET.has(mapped)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.priority ?? "priority",
          code: "INVALID_PRIORITY",
          message: `Row ${row.lineNumber}: invalid priority "${rawPriority}". Allowed: ${TICKET_PRIORITIES.join(", ")}.`,
        });
      } else {
        priority = mapped as TicketPriority;
      }
    }

    const rawEstimate = read("estimateHours");
    let estimateHours: number | null | undefined;
    if (rawEstimate) {
      const numeric = Number(rawEstimate);
      if (!Number.isFinite(numeric) || numeric < 0) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.estimateHours ?? "estimateHours",
          code: "INVALID_NUMBER",
          message: `Row ${row.lineNumber}: estimateHours "${rawEstimate}" must be a non-negative number.`,
        });
      } else {
        estimateHours = numeric;
      }
    }

    const rawDueDate = read("dueDate");
    let dueDate: string | null | undefined;
    if (rawDueDate) {
      if (!isValidIsoDateOrDateTime(rawDueDate)) {
        rowErrors.push({
          row: row.lineNumber,
          column: resolvedMapping.dueDate ?? "dueDate",
          code: "INVALID_DATE",
          message: `Row ${row.lineNumber}: dueDate "${rawDueDate}" must be a valid ISO date.`,
        });
      } else {
        dueDate = rawDueDate;
      }
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }

    seenKeys.add(sourceKey);
    const description = read("description");
    const labelKeys = read("labelKeys")
      ? read("labelKeys")
          .split(";")
          .map((item) => item.trim())
          .filter(Boolean)
      : undefined;
    const assigneeAgentKey = read("assigneeAgentKey") || undefined;
    const assigneeCrewKey = read("assigneeCrewKey") || undefined;
    const assigneeMemberEmail = read("assigneeMemberEmail") || undefined;
    const attachments = parseAttachmentDigests(read("attachmentDigests"));

    tickets.push({
      sourceKey,
      ...(rawSourceRef ? { sourceRef: rawSourceRef } : {}),
      title,
      ...(description ? { description } : {}),
      status,
      priority,
      ...(labelKeys && labelKeys.length > 0 ? { labelKeys } : {}),
      ...(assigneeAgentKey ? { assigneeAgentKey } : {}),
      ...(assigneeCrewKey ? { assigneeCrewKey } : {}),
      ...(assigneeMemberEmail ? { assigneeMemberEmail } : {}),
      ...(estimateHours !== undefined ? { estimateHours } : {}),
      ...(dueDate !== undefined ? { dueDate } : {}),
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  }

  return {
    tickets,
    errors,
    totalRows: dataRows.length,
    validRows: tickets.length,
    headers,
    resolvedMapping,
  };
}

export function ticketsCsvToBundle(
  csvResult: CsvParseResult,
  space: { sourceSpaceId: string; name: string },
  exportedAt = new Date().toISOString(),
): SpacePackageBundle {
  return exportSpaceBundle(
    {
      space,
      tickets: csvResult.tickets as Array<ExportedTicket & Record<string, unknown>>,
    },
    { exportedAt },
  );
}
