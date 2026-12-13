import type { RpcClient } from "../../../../lib/query/rpc";
import { errorCode } from "../../../../lib/query/user-error";

type ImportExportRpc = RpcClient["importExport"];
export type ExportBundleOutput = Awaited<ReturnType<ImportExportRpc["exportBundle"]>>;
export type ExportCsvOutput = Awaited<ReturnType<ImportExportRpc["exportTicketsCsv"]>>;
export type PreflightInput = Parameters<ImportExportRpc["preflight"]>[0];
export type PreflightOutput = Awaited<ReturnType<ImportExportRpc["preflight"]>>;
export type ExecuteInput = Parameters<ImportExportRpc["execute"]>[0];
export type BatchRecord = Awaited<ReturnType<ImportExportRpc["getBatch"]>>;
export type RetryBatchInput = Parameters<ImportExportRpc["retryBatch"]>[0];
export type RedactionAudit = ExportBundleOutput["redactionAudit"];
export type ConflictStrategy = "skip" | "update";
export type ImportFormat = "json" | "csv";
export type FeedbackBanner = { tone: "success" | "warning" | "error"; message: string };

export type EntityKind = PreflightOutput["items"][number]["kind"];
export type PlannedAction = PreflightOutput["items"][number]["action"];
export type DependencyKind = PreflightOutput["missingDependencies"][number]["kind"];
export type BatchStatus = BatchRecord["status"];
export type BatchItemStatus = BatchRecord["items"][number]["status"];

export function isPermissionDeniedError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return ["UNAUTHORIZED", "FORBIDDEN", "SPACE_MEMBERSHIP_REQUIRED"].includes(code);
}

export function downloadTextFile(filename: string, content: string, mimeType: string) {
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return;
  const blob = new Blob([content], { type: mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(objectUrl);
}

export function batchStatusVariant(
  status: BatchStatus,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "completed":
      return "secondary";
    case "partial_failed":
      return "outline";
    case "failed":
      return "destructive";
  }
}

export function itemStatusVariant(
  status: BatchItemStatus,
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "created":
      return "default";
    case "updated":
      return "secondary";
    case "skipped_duplicate":
      return "outline";
    case "failed":
      return "destructive";
  }
}
