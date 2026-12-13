import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  Input,
  OptionSelect,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Textarea,
  writeClipboard,
} from "@rakazo/ui-web";
import {
  Copy,
  Download,
  FileUp,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
} from "lucide-react";
import type { ChangeEvent } from "react";
import { useId, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsCard,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";

type ImportExportRpc = RpcClient["importExport"];
type ExportBundleOutput = Awaited<ReturnType<ImportExportRpc["exportBundle"]>>;
type ExportCsvOutput = Awaited<ReturnType<ImportExportRpc["exportTicketsCsv"]>>;
type PreflightInput = Parameters<ImportExportRpc["preflight"]>[0];
type PreflightOutput = Awaited<ReturnType<ImportExportRpc["preflight"]>>;
type BatchRecord = Awaited<ReturnType<ImportExportRpc["getBatch"]>>;
type RedactionAudit = ExportBundleOutput["redactionAudit"];
type ConflictStrategy = "skip" | "update";
type ImportFormat = "json" | "csv";
type FeedbackBanner = { tone: "success" | "warning" | "error"; message: string };

function isPermissionDeniedError(error: unknown): boolean {
  const code = String(errorCode(error) ?? "");
  return ["UNAUTHORIZED", "FORBIDDEN", "SPACE_MEMBERSHIP_REQUIRED"].includes(code);
}

function downloadTextFile(filename: string, content: string, mimeType: string) {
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

function batchStatusVariant(
  status: BatchRecord["status"],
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

function itemStatusVariant(
  status: BatchRecord["items"][number]["status"],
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

export function ImportExportSettingsPanel({
  spaceId,
  canManage,
}: {
  spaceId?: string;
  canManage?: boolean;
} = {}) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = spaceId === undefined && bound === undefined ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const target = spaceId ?? (bound === undefined ? selected : bound);

  return (
    <SpaceRpcProvider spaceId={target} key={JSON.stringify([user, target ?? ""])}>
      <ImportExportWorkbench canManage={canManage} />
    </SpaceRpcProvider>
  );
}

function ImportExportWorkbench({ canManage }: { canManage?: boolean }) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const id = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestCounter = useRef(0);

  const [includeArchivedTickets, setIncludeArchivedTickets] = useState(false);
  const [exportedBundle, setExportedBundle] = useState<ExportBundleOutput | null>(null);
  const [exportedBundleText, setExportedBundleText] = useState("");
  const [exportedCsv, setExportedCsv] = useState<ExportCsvOutput | null>(null);

  const [importFormat, setImportFormat] = useState<ImportFormat>("json");
  const [conflictStrategy, setConflictStrategy] = useState<ConflictStrategy>("skip");
  const [importText, setImportText] = useState("");
  const [preflightResult, setPreflightResult] = useState<PreflightOutput | null>(null);

  const [batchIdInput, setBatchIdInput] = useState("");
  const [activeBatch, setActiveBatch] = useState<BatchRecord | null>(null);
  const [lastReplayed, setLastReplayed] = useState(false);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [managerDenied, setManagerDenied] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);

  const isReadOnly = canManage === false || managerDenied;

  const entityKindLabels: Record<PreflightOutput["items"][number]["kind"], string> = {
    status: t`任务状态`,
    label: t`标签`,
    skill: "Skill",
    mcp: "MCP",
    agent: "Agent",
    crew: t`小队`,
    ticket: t`工单`,
    ticket_link: t`工单关联`,
  };

  const plannedActionLabels: Record<PreflightOutput["items"][number]["action"], string> = {
    create: t`新增`,
    update: t`更新`,
    skip_duplicate: t`跳过重复`,
  };

  const dependencyKindLabels: Record<
    PreflightOutput["missingDependencies"][number]["kind"],
    string
  > = {
    skill: "Skill",
    mcp: t`MCP 服务`,
    model_connection: t`模型连接`,
    member: t`空间成员`,
  };

  const batchStatusLabels: Record<BatchRecord["status"], string> = {
    completed: t`已完成`,
    partial_failed: t`部分失败`,
    failed: t`执行失败`,
  };

  const itemStatusLabels: Record<BatchRecord["items"][number]["status"], string> = {
    created: t`已新增`,
    updated: t`已更新`,
    skipped_duplicate: t`已跳过重复`,
    failed: t`失败`,
  };

  const handleRpcError = (error: unknown, fallback: string) => {
    if (isPermissionDeniedError(error)) {
      setManagerDenied(true);
      setBanner({
        tone: "warning",
        message: t`当前账号权限不足，仅空间所有者或管理员可执行导入与导出操作。`,
      });
      return;
    }
    setBanner({
      tone: "error",
      message: errorText(error, fallback),
    });
  };

  const buildImportPayload = ():
    | { ok: true; payload: PreflightInput }
    | { ok: false; message: string } => {
    const raw = importText.trim();
    if (!raw) {
      return {
        ok: false,
        message:
          importFormat === "json"
            ? t`请先粘贴或上传空间 JSON 版本包内容。`
            : t`请先粘贴或上传工单 CSV 内容。`,
      };
    }
    if (importFormat === "csv") {
      return {
        ok: true,
        payload: {
          csv: raw,
          conflictStrategy,
        },
      };
    }
    try {
      const parsed = JSON.parse(raw) as PreflightInput["bundle"];
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          ok: false,
          message: t`JSON 版本包必须是对象结构（包含 schemaVersion 与 space 字段）。`,
        };
      }
      return {
        ok: true,
        payload: {
          bundle: parsed,
          conflictStrategy,
        },
      };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        message: t`JSON 格式解析失败：${detail}`,
      };
    }
  };

  const renderRedactionSummary = (audit: RedactionAudit, testId: string) => (
    <div
      data-testid={testId}
      className="mt-2 flex flex-col gap-1.5 rounded-lg border border-border bg-muted/40 p-3 text-body-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <ShieldCheck className="size-4 text-success" />
        <span className="font-medium text-foreground">
          <Trans>脱敏审计摘要</Trans>
        </span>
        <Badge variant="secondary">
          <Trans>累计脱敏 {audit.totalRedactedCount} 处</Trans>
        </Badge>
        <Badge variant="outline">
          <Trans>敏感字段 {audit.redactedFieldCount}</Trans>
        </Badge>
        <Badge variant="outline">
          <Trans>凭据模式 {audit.redactedPatternCount}</Trans>
        </Badge>
      </div>
      <p className="text-caption text-muted-foreground">
        <Trans>导出物已自动剔除密钥、访问令牌与私密凭据，不会包含明文机密信息。</Trans>
      </p>
      {audit.redactedPaths.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted-foreground">
          <span>
            <Trans>脱敏路径：</Trans>
          </span>
          {audit.redactedPaths.map((path) => (
            <code key={path} className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
              {path}
            </code>
          ))}
        </div>
      ) : null}
    </div>
  );

  async function handleExportBundle() {
    if (busyAction) return;
    setBusyAction("export-bundle");
    setBanner(null);
    try {
      const bundle = await rpc.importExport.exportBundle({ includeArchivedTickets });
      const text = JSON.stringify(bundle, null, 2);
      setExportedBundle(bundle);
      setExportedBundleText(text);
      setBanner({
        tone: "success",
        message: t`已导出空间版本包（${bundle.schemaVersion}），共 ${bundle.tickets.length} 条工单，已自动脱敏 ${bundle.redactionAudit.totalRedactedCount} 处凭据。`,
      });
    } catch (error) {
      handleRpcError(error, t`导出空间 JSON 版本包失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExportCsv() {
    if (busyAction) return;
    setBusyAction("export-csv");
    setBanner(null);
    try {
      const result = await rpc.importExport.exportTicketsCsv({ includeArchivedTickets });
      setExportedCsv(result);
      setBanner({
        tone: "success",
        message: t`已导出工单 CSV，共 ${result.ticketCount} 条记录，脱敏审计已记录 ${result.redactionAudit.totalRedactedCount} 处处理。`,
      });
    } catch (error) {
      handleRpcError(error, t`导出工单 CSV 失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyText(content: string, label: string) {
    const copied = await writeClipboard(content);
    setBanner(
      copied
        ? { tone: "success", message: t`已复制${label}到剪贴板。` }
        : { tone: "warning", message: t`无法自动写入剪贴板，请直接从下方文本框手动复制。` },
    );
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setImportText(text);
      setPreflightResult(null);
      if (file.name.toLowerCase().endsWith(".csv")) {
        setImportFormat("csv");
      } else if (file.name.toLowerCase().endsWith(".json")) {
        setImportFormat("json");
      }
      setBanner({
        tone: "success",
        message: t`已载入文件“${file.name}”，请点击“运行导入预检”核验变更与依赖。`,
      });
    } catch {
      setBanner({
        tone: "error",
        message: t`读取上传文件失败，请确认文件可读后重试。`,
      });
    } finally {
      event.target.value = "";
    }
  }

  async function handlePreflight() {
    if (busyAction) return;
    const built = buildImportPayload();
    if (!built.ok) {
      setBanner({ tone: "warning", message: built.message });
      return;
    }
    setBusyAction("preflight");
    setBanner(null);
    try {
      const result = await rpc.importExport.preflight(built.payload);
      setPreflightResult(result);
      if (!result.canExecute) {
        setBanner({
          tone: "warning",
          message: t`预检发现 ${result.summary.formatErrorCount} 项格式错误与 ${result.summary.missingDependencyCount} 项缺失依赖，请按下方逐项说明修复后再执行导入。`,
        });
      } else if (result.summary.missingDependencyCount > 0) {
        setBanner({
          tone: "warning",
          message: t`预检通过（新增 ${result.summary.toCreate} / 更新 ${result.summary.toUpdate} / 跳过 ${result.summary.toSkipDuplicate}），但存在 ${result.summary.missingDependencyCount} 项缺失外部依赖提醒。`,
        });
      } else {
        setBanner({
          tone: "success",
          message: t`导入预检通过：预计新增 ${result.summary.toCreate} 项、更新 ${result.summary.toUpdate} 项、跳过重复 ${result.summary.toSkipDuplicate} 项。`,
        });
      }
    } catch (error) {
      handleRpcError(error, t`运行导入预检失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExecuteImport() {
    if (isReadOnly || busyAction) return;
    const built = buildImportPayload();
    if (!built.ok) {
      setBanner({ tone: "warning", message: built.message });
      return;
    }
    setBusyAction("execute");
    setBanner(null);
    try {
      requestCounter.current += 1;
      const requestId = `imp-req-${Date.now()}-${requestCounter.current}`;
      const result = await rpc.importExport.execute({
        ...built.payload,
        requestId,
      });
      setActiveBatch(result.batch);
      setBatchIdInput(result.batch.batchId);
      setLastReplayed(result.replayed);
      setBanner({
        tone: result.batch.counts.failed > 0 ? "warning" : "success",
        message:
          result.batch.counts.failed > 0
            ? t`导入批次 ${result.batch.batchId} 执行完成，但有 ${result.batch.counts.failed} 项失败，可在下方定向重试失败项。`
            : t`导入批次 ${result.batch.batchId} 执行成功：新增 ${result.batch.counts.created} 项、更新 ${result.batch.counts.updated} 项、跳过重复 ${result.batch.counts.skippedDuplicate} 项。`,
      });
    } catch (error) {
      handleRpcError(error, t`执行导入失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleLookupBatch() {
    if (busyAction) return;
    const trimmed = batchIdInput.trim();
    if (!trimmed) {
      setBanner({ tone: "warning", message: t`请输入要查询的导入批次 ID。` });
      return;
    }
    setBusyAction("get-batch");
    setBanner(null);
    try {
      const batch = await rpc.importExport.getBatch({ batchId: trimmed });
      setActiveBatch(batch);
      setLastReplayed(false);
      setBanner({
        tone: "success",
        message: t`已加载导入批次 ${batch.batchId}（状态：${batchStatusLabels[batch.status]}）。`,
      });
    } catch (error) {
      handleRpcError(error, t`查询导入批次失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRetryBatch(itemSourceKeys?: string[]) {
    if (isReadOnly || busyAction || !activeBatch) return;
    const actionKey = itemSourceKeys ? `retry-${itemSourceKeys.join(",")}` : "retry-all";
    setBusyAction(actionKey);
    setBanner(null);
    try {
      const result = await rpc.importExport.retryBatch({
        batchId: activeBatch.batchId,
        ...(itemSourceKeys && itemSourceKeys.length > 0 ? { itemSourceKeys } : {}),
      });
      setActiveBatch(result.batch);
      setLastReplayed(false);
      setBanner({
        tone: result.batch.counts.failed > 0 ? "warning" : "success",
        message: t`已重试 ${result.retriedItemCount} 项失败记录，成功恢复 ${result.resolvedItemCount} 项，剩余失败 ${result.batch.counts.failed} 项。`,
      });
    } catch (error) {
      handleRpcError(error, t`重试导入失败项失败。`);
    } finally {
      setBusyAction(null);
    }
  }

  const failedBatchItems = activeBatch?.items.filter((item) => item.status === "failed") ?? [];

  return (
    <div
      data-testid="import-export-settings-panel"
      className={`space-y-6 ${SETTINGS_CONTENT_WIDTH}`}
    >
      <div className="space-y-1">
        <h2 className="text-heading2 font-semibold text-foreground">
          <Trans>统一导入与导出</Trans>
        </h2>
        <p className="text-body-sm text-muted-foreground">
          <Trans>
            导出当前空间的脱敏 JSON 版本包或工单
            CSV，并支持导入前依赖预检、冲突策略执行、批次状态回读与失败项定向重试。
          </Trans>
        </p>
      </div>

      {isReadOnly ? (
        <Notice tone="warning">
          <Trans>当前账号为只读权限，可查看导出与预检结果，但无法执行导入写入或批次重试。</Trans>
        </Notice>
      ) : null}

      {banner ? <Notice tone={banner.tone}>{banner.message}</Notice> : null}

      <SettingsGroup title={t`空间数据导出`}>
        <SettingsSwitchRow
          label={t`包含已归档工单`}
          description={t`同时应用于空间 JSON 版本包与工单 CSV 导出。`}
          checked={includeArchivedTickets}
          disabled={Boolean(busyAction)}
          onCheckedChange={setIncludeArchivedTickets}
        />

        <SettingsRow
          label={t`空间 JSON 版本包`}
          description={t`导出空间配置、状态、标签、Skill/MCP 声明、Agent、小队、工单与关联，并自动脱敏全部凭据。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={Boolean(busyAction)}
                onClick={() => void handleExportBundle()}
              >
                <Download className="size-3.5" />
                {busyAction === "export-bundle" ? (
                  <Trans>导出中…</Trans>
                ) : (
                  <Trans>导出空间 JSON 版本包</Trans>
                )}
              </Button>
              {exportedBundle ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyText(exportedBundleText, t`空间 JSON 版本包`)}
                  >
                    <Copy className="size-3.5" />
                    <Trans>复制 JSON</Trans>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      downloadTextFile(
                        `rakazo-space-${exportedBundle.space.sourceSpaceId}.json`,
                        exportedBundleText,
                        "application/json;charset=utf-8",
                      )
                    }
                  >
                    <Download className="size-3.5" />
                    <Trans>下载 JSON</Trans>
                  </Button>
                </>
              ) : null}
            </div>
          }
        >
          {exportedBundle ? (
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <Badge variant="outline">{exportedBundle.schemaVersion}</Badge>
                <span>
                  <Trans>
                    空间：{exportedBundle.space.name} · Agent {exportedBundle.agents.length} · 工单{" "}
                    {exportedBundle.tickets.length} · 关联 {exportedBundle.ticketLinks.length}
                  </Trans>
                </span>
              </div>
              {renderRedactionSummary(exportedBundle.redactionAudit, "bundle-redaction-audit")}
              <Textarea
                aria-label={t`导出的空间 JSON 版本包预览`}
                readOnly
                rows={5}
                className="font-mono text-caption"
                value={exportedBundleText}
              />
            </div>
          ) : null}
        </SettingsRow>

        <SettingsRow
          label={t`工单 CSV 导出`}
          description={t`按标准列头导出当前空间工单列表，可用于电子表格审阅或跨空间迁移。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={Boolean(busyAction)}
                onClick={() => void handleExportCsv()}
              >
                <Download className="size-3.5" />
                {busyAction === "export-csv" ? <Trans>导出中…</Trans> : <Trans>导出工单 CSV</Trans>}
              </Button>
              {exportedCsv ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleCopyText(exportedCsv.csv, t`工单 CSV`)}
                  >
                    <Copy className="size-3.5" />
                    <Trans>复制 CSV</Trans>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      downloadTextFile(
                        "rakazo-tickets.csv",
                        exportedCsv.csv,
                        "text/csv;charset=utf-8",
                      )
                    }
                  >
                    <Download className="size-3.5" />
                    <Trans>下载 CSV</Trans>
                  </Button>
                </>
              ) : null}
            </div>
          }
        >
          {exportedCsv ? (
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-caption text-muted-foreground">
                <Badge variant="secondary">
                  <Trans>共 {exportedCsv.ticketCount} 条工单</Trans>
                </Badge>
              </div>
              {renderRedactionSummary(exportedCsv.redactionAudit, "csv-redaction-audit")}
              <Textarea
                aria-label={t`导出的工单 CSV 预览`}
                readOnly
                rows={4}
                className="font-mono text-caption"
                value={exportedCsv.csv}
              />
            </div>
          ) : null}
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup
        title={t`导入预检与执行`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={Boolean(busyAction)}
              onClick={() => void handlePreflight()}
            >
              <Search className="size-3.5" />
              {busyAction === "preflight" ? <Trans>预检中…</Trans> : <Trans>运行导入预检</Trans>}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                isReadOnly ||
                Boolean(busyAction) ||
                !importText.trim() ||
                (preflightResult !== null && !preflightResult.canExecute)
              }
              onClick={() => void handleExecuteImport()}
            >
              <Play className="size-3.5" />
              {busyAction === "execute" ? <Trans>导入中…</Trans> : <Trans>执行导入</Trans>}
            </Button>
          </div>
        }
      >
        <SettingsRow
          label={t`导入数据格式`}
          labelFor={`${id}-import-format`}
          control={
            <OptionSelect
              id={`${id}-import-format`}
              aria-label={t`导入数据格式`}
              size="sm"
              className="w-44"
              value={importFormat}
              disabled={Boolean(busyAction)}
              options={[
                { value: "json", label: t`JSON 版本包` },
                { value: "csv", label: t`工单 CSV` },
              ]}
              onValueChange={(next) => {
                setImportFormat(next);
                setPreflightResult(null);
              }}
            />
          }
        />

        <SettingsRow
          label={t`源键冲突策略`}
          labelFor={`${id}-conflict-strategy`}
          description={t`重复导入同一 sourceKey 时决定跳过已有记录或覆盖更新。`}
          control={
            <OptionSelect
              id={`${id}-conflict-strategy`}
              aria-label={t`源键冲突策略`}
              size="sm"
              className="w-44"
              value={conflictStrategy}
              disabled={Boolean(busyAction)}
              options={[
                { value: "skip", label: t`跳过重复（skip）` },
                { value: "update", label: t`覆盖更新（update）` },
              ]}
              onValueChange={(next) => {
                setConflictStrategy(next);
                setPreflightResult(null);
              }}
            />
          }
        />

        <SettingsRow
          label={t`导入源内容`}
          labelFor={`${id}-import-text`}
          description={t`支持直接粘贴 JSON / CSV 文本或上传本地文件，建议先运行预检再执行写入。`}
          control={
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.csv,application/json,text/csv"
                className="sr-only"
                aria-label={t`上传导入文件`}
                onChange={(event) => void handleFileUpload(event)}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={Boolean(busyAction)}
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUp className="size-3.5" />
                <Trans>上传 JSON / CSV 文件</Trans>
              </Button>
            </div>
          }
        >
          <div className="mt-2">
            <Textarea
              id={`${id}-import-text`}
              aria-label={t`导入源文本`}
              rows={6}
              className="font-mono text-caption"
              placeholder={
                importFormat === "json"
                  ? t`粘贴 rakazo.space-package/v1 JSON 内容…`
                  : t`粘贴包含 title,status,priority 等列头的 CSV 内容…`
              }
              value={importText}
              disabled={Boolean(busyAction)}
              onChange={(event) => {
                setImportText(event.target.value);
                setPreflightResult(null);
              }}
            />
          </div>
        </SettingsRow>
      </SettingsGroup>

      {preflightResult ? (
        <SettingsCard data-testid="import-preflight-result" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-body font-semibold text-foreground">
                <Trans>导入预检报告</Trans>
              </h3>
              <Badge variant={preflightResult.canExecute ? "secondary" : "destructive"}>
                {preflightResult.canExecute ? <Trans>可执行</Trans> : <Trans>存在阻断项</Trans>}
              </Badge>
              {preflightResult.schemaVersion ? (
                <Badge variant="outline">{preflightResult.schemaVersion}</Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-caption">
              <Badge variant="default">
                <Trans>新增 {preflightResult.summary.toCreate}</Trans>
              </Badge>
              <Badge variant="secondary">
                <Trans>更新 {preflightResult.summary.toUpdate}</Trans>
              </Badge>
              <Badge variant="outline">
                <Trans>跳过重复 {preflightResult.summary.toSkipDuplicate}</Trans>
              </Badge>
              {preflightResult.summary.missingDependencyCount > 0 ? (
                <Badge variant="destructive">
                  <Trans>缺失依赖 {preflightResult.summary.missingDependencyCount}</Trans>
                </Badge>
              ) : null}
            </div>
          </div>

          {preflightResult.formatErrors.length > 0 ||
          (preflightResult.csvParse?.errors.length ?? 0) > 0 ? (
            <div className="space-y-2">
              <h4 className="text-body-sm font-medium text-destructive">
                <Trans>格式与行级错误定位</Trans>
              </h4>
              <Table aria-label={t`导入格式错误列表`} className="text-body-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>位置</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>错误码</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>错误说明</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preflightResult.formatErrors.map((err, index) => (
                    <TableRow key={`fmt-${err.path}-${err.code}-${index}`}>
                      <TableCell className="font-mono text-caption">{err.path || "$"}</TableCell>
                      <TableCell className="font-mono text-caption text-destructive">
                        {err.code}
                      </TableCell>
                      <TableCell>{err.message}</TableCell>
                    </TableRow>
                  ))}
                  {(preflightResult.csvParse?.errors ?? []).map((err, index) => (
                    <TableRow key={`csv-${err.row}-${err.column}-${index}`}>
                      <TableCell className="font-mono text-caption">
                        <Trans>
                          第 {err.row} 行 · {err.column}
                        </Trans>
                      </TableCell>
                      <TableCell className="font-mono text-caption text-destructive">
                        {err.code}
                      </TableCell>
                      <TableCell>{err.message}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}

          {preflightResult.missingDependencies.length > 0 ? (
            <div className="space-y-2">
              <h4 className="text-body-sm font-medium text-foreground">
                <Trans>缺失外部依赖逐项说明</Trans>
              </h4>
              <Table aria-label={t`缺失外部依赖列表`} className="text-body-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>依赖类型 / 标识</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>级别</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>引用项</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>说明与修复建议</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preflightResult.missingDependencies.map((dep) => (
                    <TableRow key={`${dep.kind}-${dep.dependencyKey}`}>
                      <TableCell>
                        <div className="font-medium">{dependencyKindLabels[dep.kind]}</div>
                        <div className="font-mono text-caption text-muted-foreground">
                          {dep.dependencyKey}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={dep.severity === "blocking" ? "destructive" : "outline"}>
                          {dep.severity === "blocking" ? <Trans>阻断</Trans> : <Trans>提醒</Trans>}
                        </Badge>
                      </TableCell>
                      <TableCell className="font-mono text-caption text-muted-foreground">
                        {dep.referencedBy.join(", ")}
                      </TableCell>
                      <TableCell className="whitespace-normal">
                        <div>{dep.message}</div>
                        <div className="mt-0.5 text-caption text-muted-foreground">
                          <Trans>建议：{dep.suggestedAction}</Trans>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}

          {preflightResult.items.length > 0 ? (
            <div className="space-y-2">
              <h4 className="text-body-sm font-medium text-foreground">
                <Trans>变更计划明细（共 {preflightResult.items.length} 项）</Trans>
              </h4>
              <Table aria-label={t`预检变更明细表`} className="text-body-sm">
                <TableHeader>
                  <TableRow>
                    <TableHead>
                      <Trans>对象类型</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>名称 / 源键</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>计划动作</Trans>
                    </TableHead>
                    <TableHead>
                      <Trans>说明</Trans>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {preflightResult.items.map((item) => (
                    <TableRow key={`${item.kind}-${item.sourceKey}`}>
                      <TableCell>{entityKindLabels[item.kind]}</TableCell>
                      <TableCell>
                        <div className="font-medium">{item.label}</div>
                        <div className="font-mono text-caption text-muted-foreground">
                          {item.sourceKey}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={
                            item.action === "create"
                              ? "default"
                              : item.action === "update"
                                ? "secondary"
                                : "outline"
                          }
                        >
                          {plannedActionLabels[item.action]}
                        </Badge>
                      </TableCell>
                      <TableCell className="whitespace-normal text-caption text-muted-foreground">
                        {item.reason ?? "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null}
        </SettingsCard>
      ) : null}

      <SettingsGroup title={t`导入批次回读与失败项重试`}>
        <SettingsRow
          label={t`按批次 ID 回读`}
          labelFor={`${id}-batch-id`}
          description={t`输入执行导入返回的 batchId 回读逐项状态，并支持仅重试失败记录。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={`${id}-batch-id`}
                aria-label={t`导入批次 ID`}
                className="w-56 font-mono text-caption"
                placeholder={t`输入 batchId，例如 batch-1`}
                value={batchIdInput}
                disabled={Boolean(busyAction)}
                onChange={(event) => setBatchIdInput(event.target.value)}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={Boolean(busyAction)}
                onClick={() => void handleLookupBatch()}
              >
                <RefreshCw className="size-3.5" />
                {busyAction === "get-batch" ? <Trans>查询中…</Trans> : <Trans>查询批次</Trans>}
              </Button>
            </div>
          }
        />
      </SettingsGroup>

      {activeBatch ? (
        <SettingsCard data-testid="import-batch-result" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-body font-semibold text-foreground">
                <Trans>批次详情</Trans>
              </h3>
              <code className="rounded bg-muted px-2 py-0.5 font-mono text-caption text-foreground">
                {activeBatch.batchId}
              </code>
              <Badge variant={batchStatusVariant(activeBatch.status)}>
                {batchStatusLabels[activeBatch.status]}
              </Badge>
              {lastReplayed ? (
                <Badge variant="outline">
                  <Trans>幂等重放</Trans>
                </Badge>
              ) : null}
              <span className="text-caption text-muted-foreground">
                <Trans>已重试 {activeBatch.retryCount} 次</Trans>
              </span>
            </div>
            {failedBatchItems.length > 0 ? (
              <Button
                type="button"
                size="sm"
                disabled={isReadOnly || Boolean(busyAction)}
                onClick={() => void handleRetryBatch()}
              >
                <RotateCcw className="size-3.5" />
                {busyAction === "retry-all" ? (
                  <Trans>正在重试…</Trans>
                ) : (
                  <Trans>仅重试失败项（{failedBatchItems.length}）</Trans>
                )}
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-caption">
            <Badge variant="outline">
              <Trans>总计 {activeBatch.counts.total}</Trans>
            </Badge>
            <Badge variant="default">
              <Trans>新增 {activeBatch.counts.created}</Trans>
            </Badge>
            <Badge variant="secondary">
              <Trans>更新 {activeBatch.counts.updated}</Trans>
            </Badge>
            <Badge variant="outline">
              <Trans>跳过重复 {activeBatch.counts.skippedDuplicate}</Trans>
            </Badge>
            <Badge variant={activeBatch.counts.failed > 0 ? "destructive" : "outline"}>
              <Trans>失败 {activeBatch.counts.failed}</Trans>
            </Badge>
          </div>

          <Table aria-label={t`导入批次明细表`} className="text-body-sm">
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Trans>对象</Trans>
                </TableHead>
                <TableHead>
                  <Trans>状态</Trans>
                </TableHead>
                <TableHead>
                  <Trans>尝试次数</Trans>
                </TableHead>
                <TableHead>
                  <Trans>目标 ID / 错误信息</Trans>
                </TableHead>
                <TableHead className="text-right">
                  <Trans>操作</Trans>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {activeBatch.items.map((item) => (
                <TableRow key={`${item.kind}-${item.sourceKey}`}>
                  <TableCell>
                    <div className="font-medium">
                      {entityKindLabels[item.kind]} · {item.label}
                    </div>
                    <div className="font-mono text-caption text-muted-foreground">
                      {item.sourceKey}
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={itemStatusVariant(item.status)}>
                      {itemStatusLabels[item.status]}
                    </Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{item.attempts}</TableCell>
                  <TableCell className="whitespace-normal">
                    {item.targetId ? (
                      <code className="font-mono text-caption text-muted-foreground">
                        {item.targetId}
                      </code>
                    ) : null}
                    {item.error ? (
                      <div className="text-caption text-destructive">{item.error}</div>
                    ) : null}
                    {!item.targetId && !item.error ? (
                      <span className="text-muted-foreground">—</span>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right">
                    {item.status === "failed" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isReadOnly || Boolean(busyAction)}
                        aria-label={t`重试失败项：${item.sourceKey}`}
                        onClick={() => void handleRetryBatch([item.sourceKey])}
                      >
                        <RotateCcw className="size-3.5" />
                        <Trans>重试此项</Trans>
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SettingsCard>
      ) : null}
    </div>
  );
}
