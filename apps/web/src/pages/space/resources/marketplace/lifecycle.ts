import type { PluginPreview } from "@rakazo/contracts";
import { errorCode } from "../../../../lib/query/user-error";
import type { DuplicateTemplateInfo } from "../MarketplacePageCatalog";

export type RowUpgradeState =
  | { status: "checking" }
  | { status: "up_to_date"; version: string }
  | {
      status: "available";
      preview: PluginPreview;
      nextVersion: string;
      expectedDigest: string | null;
      expectedVersion: string | null;
      permissionChanges: string[];
      approved: boolean;
      applying: boolean;
      applyError?: { message: string; conflict: boolean };
    }
  | {
      status: "upgraded";
      version: string;
      previousRevisionId: string;
      currentDigest: string;
      rollingBack: boolean;
      rollbackError?: { message: string; conflict: boolean };
    }
  | {
      status: "rolled_back";
      version: string;
      rolledBackFromDigest: string;
    }
  | { status: "check_error"; message: string; conflict: boolean };

export type DuplicateIntent = {
  rowKey: string;
  info: DuplicateTemplateInfo;
  name: string;
  spawnKey: string;
};

export function isVersionConflict(error: unknown) {
  const code = String(errorCode(error) ?? "");
  if (code === "PERMISSION_CHANGES_APPROVAL_REQUIRED") return false;
  if (code === "CONFLICT" || code === "PRECONDITION_FAILED") return true;
  const status =
    error && typeof error === "object" && "status" in error
      ? Number((error as { status?: unknown }).status)
      : Number.NaN;
  return status === 409 || status === 412;
}

export function nextLifecycleRequestId(prefix: "upgrade" | "rollback", installId: string) {
  const suffix =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 16)
      : String(Date.now());
  return `${prefix}:${installId}:${suffix}`.slice(0, 128);
}
