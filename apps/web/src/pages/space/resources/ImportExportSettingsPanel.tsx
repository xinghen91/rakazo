import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  Input,
  OptionSelect,
  SectionHeading,
  Textarea,
  writeClipboard,
} from "@rakazo/ui-web";
import { Copy, Download, FileUp, Play, RefreshCw, Search } from "lucide-react";
import type { ChangeEvent } from "react";
import { useId, useRef, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";
import {
  ImportBatchResultCard,
  ImportPreflightReportCard,
  RedactionAuditSummary,
} from "./import-export/ImportResultSections";
import type {
  BatchRecord,
  BatchStatus,
  ConflictStrategy,
  EntityKind,
  ExecuteInput,
  ExportBundleOutput,
  ExportCsvOutput,
  FeedbackBanner,
  ImportFormat,
  PreflightInput,
  PreflightOutput,
  RetryBatchInput,
} from "./import-export/types";
import { downloadTextFile, isPermissionDeniedError } from "./import-export/types";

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

  const [managerDenied, setManagerDenied] = useState(false);
  const [banner, setBanner] = useState<FeedbackBanner | null>(null);

  const isReadOnly = canManage === false || managerDenied;

  const entityKindLabels: Record<EntityKind, string> = {
    status: t`任务状态`,
    label: t`标签`,
    skill: "Skill",
    mcp: "MCP",
    agent: "Agent",
    crew: t`小队`,
    ticket: t`工单`,
    ticket_link: t`工单关联`,
  };

  const batchStatusLabels: Record<BatchStatus, string> = {
    completed: t`已完成`,
    partial_failed: t`部分失败`,
    failed: t`执行失败`,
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

  const exportBundleSave = useSave({
    save: (includeArchived: boolean, client) =>
      client.importExport.exportBundle({ includeArchivedTickets: includeArchived }),
    onSaved: (bundle) => {
      const text = JSON.stringify(bundle, null, 2);
      setExportedBundle(bundle);
      setExportedBundleText(text);
      setBanner({
        tone: "success",
        message: t`已导出空间版本包（${bundle.schemaVersion}），共 ${bundle.tickets.length} 条工单，已自动脱敏 ${bundle.redactionAudit.totalRedactedCount} 处凭据。`,
      });
    },
    onFailed: (error) => handleRpcError(error, t`导出空间 JSON 版本包失败。`),
  });

  const exportCsvSave = useSave({
    save: (includeArchived: boolean, client) =>
      client.importExport.exportTicketsCsv({ includeArchivedTickets: includeArchived }),
    onSaved: (result) => {
      setExportedCsv(result);
      setBanner({
        tone: "success",
        message: t`已导出工单 CSV，共 ${result.ticketCount} 条记录，脱敏审计已记录 ${result.redactionAudit.totalRedactedCount} 处处理。`,
      });
    },
    onFailed: (error) => handleRpcError(error, t`导出工单 CSV 失败。`),
  });

  const preflightSave = useSave({
    save: (payload: PreflightInput, client) => client.importExport.preflight(payload),
    onSaved: (result) => {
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
    },
    onFailed: (error) => handleRpcError(error, t`运行导入预检失败。`),
  });

  const executeSave = useSave({
    save: (payload: ExecuteInput, client) => client.importExport.execute(payload),
    onSaved: (result) => {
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
    },
    onFailed: (error) => handleRpcError(error, t`执行导入失败。`),
  });

  const lookupBatchSave = useSave({
    save: (batchId: string, client) => client.importExport.getBatch({ batchId }),
    onSaved: (batch) => {
      setActiveBatch(batch);
      setLastReplayed(false);
      setBanner({
        tone: "success",
        message: t`已加载导入批次 ${batch.batchId}（状态：${batchStatusLabels[batch.status]}）。`,
      });
    },
    onFailed: (error) => handleRpcError(error, t`查询导入批次失败。`),
  });

  const retryBatchSave = useSave({
    save: (input: RetryBatchInput, client) => client.importExport.retryBatch(input),
    onSaved: (result) => {
      setActiveBatch(result.batch);
      setLastReplayed(false);
      setBanner({
        tone: result.batch.counts.failed > 0 ? "warning" : "success",
        message: t`已重试 ${result.retriedItemCount} 项失败记录，成功恢复 ${result.resolvedItemCount} 项，剩余失败 ${result.batch.counts.failed} 项。`,
      });
    },
    onFailed: (error) => handleRpcError(error, t`重试导入失败项失败。`),
  });

  const isWorking =
    exportBundleSave.pending ||
    exportCsvSave.pending ||
    preflightSave.pending ||
    executeSave.pending ||
    lookupBatchSave.pending ||
    retryBatchSave.pending;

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

  function handleExportBundle() {
    if (isWorking) return;
    setBanner(null);
    exportBundleSave.run(includeArchivedTickets);
  }

  function handleExportCsv() {
    if (isWorking) return;
    setBanner(null);
    exportCsvSave.run(includeArchivedTickets);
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

  function handlePreflight() {
    if (isWorking) return;
    const built = buildImportPayload();
    if (!built.ok) {
      setBanner({ tone: "warning", message: built.message });
      return;
    }
    setBanner(null);
    preflightSave.run(built.payload);
  }

  function handleExecuteImport() {
    if (isReadOnly || isWorking) return;
    const built = buildImportPayload();
    if (!built.ok) {
      setBanner({ tone: "warning", message: built.message });
      return;
    }
    setBanner(null);
    requestCounter.current += 1;
    executeSave.run({
      ...built.payload,
      requestId: `imp-req-${Date.now()}-${requestCounter.current}`,
    });
  }

  function handleLookupBatch() {
    if (isWorking) return;
    const trimmed = batchIdInput.trim();
    if (!trimmed) {
      setBanner({ tone: "warning", message: t`请输入要查询的导入批次 ID。` });
      return;
    }
    setBanner(null);
    lookupBatchSave.run(trimmed);
  }

  function handleRetryBatch(itemSourceKeys?: string[]) {
    if (isReadOnly || isWorking || !activeBatch) return;
    setBanner(null);
    retryBatchSave.run({
      batchId: activeBatch.batchId,
      ...(itemSourceKeys && itemSourceKeys.length > 0 ? { itemSourceKeys } : {}),
    });
  }

  return (
    <div
      data-testid="import-export-settings-panel"
      className={`space-y-6 ${SETTINGS_CONTENT_WIDTH}`}
    >
      <div className="space-y-1">
        <SectionHeading as="h2" variant="heading">
          <Trans>统一导入与导出</Trans>
        </SectionHeading>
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
          disabled={isWorking}
          onCheckedChange={setIncludeArchivedTickets}
        />

        <SettingsRow
          label={t`空间 JSON 版本包`}
          description={t`导出空间配置、状态、标签、Skill/MCP 声明、Agent、小队、工单与关联，并自动脱敏全部凭据。`}
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={isWorking} onClick={handleExportBundle}>
                <Download className="size-3.5" />
                {exportBundleSave.pending ? (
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
              <div className="flex flex-wrap items-center gap-3 text-caption text-muted-foreground">
                <Badge variant="outline">{exportedBundle.schemaVersion}</Badge>
                <span>
                  <Trans>空间：{exportedBundle.space.name}</Trans>
                </span>
                <span>
                  <Trans>Agent {exportedBundle.agents.length}</Trans>
                </span>
                <span>
                  <Trans>工单 {exportedBundle.tickets.length}</Trans>
                </span>
                <span>
                  <Trans>关联 {exportedBundle.ticketLinks.length}</Trans>
                </span>
              </div>
              <RedactionAuditSummary
                audit={exportedBundle.redactionAudit}
                testId="bundle-redaction-audit"
              />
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
                disabled={isWorking}
                onClick={handleExportCsv}
              >
                <Download className="size-3.5" />
                {exportCsvSave.pending ? <Trans>导出中…</Trans> : <Trans>导出工单 CSV</Trans>}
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
              <RedactionAuditSummary
                audit={exportedCsv.redactionAudit}
                testId="csv-redaction-audit"
              />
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
              disabled={isWorking}
              onClick={handlePreflight}
            >
              <Search className="size-3.5" />
              {preflightSave.pending ? <Trans>预检中…</Trans> : <Trans>运行导入预检</Trans>}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={
                isReadOnly ||
                isWorking ||
                !importText.trim() ||
                (preflightResult !== null && !preflightResult.canExecute)
              }
              onClick={handleExecuteImport}
            >
              <Play className="size-3.5" />
              {executeSave.pending ? <Trans>导入中…</Trans> : <Trans>执行导入</Trans>}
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
              disabled={isWorking}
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
              disabled={isWorking}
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
                disabled={isWorking}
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
              disabled={isWorking}
              onChange={(event) => {
                setImportText(event.target.value);
                setPreflightResult(null);
              }}
            />
          </div>
        </SettingsRow>
      </SettingsGroup>

      {preflightResult ? (
        <ImportPreflightReportCard result={preflightResult} entityKindLabels={entityKindLabels} />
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
                disabled={isWorking}
                onChange={(event) => setBatchIdInput(event.target.value)}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={isWorking}
                onClick={handleLookupBatch}
              >
                <RefreshCw className="size-3.5" />
                {lookupBatchSave.pending ? <Trans>查询中…</Trans> : <Trans>查询批次</Trans>}
              </Button>
            </div>
          }
        />
      </SettingsGroup>

      {activeBatch ? (
        <ImportBatchResultCard
          batch={activeBatch}
          replayed={lastReplayed}
          isReadOnly={isReadOnly}
          retrying={retryBatchSave.pending}
          disabled={isWorking}
          entityKindLabels={entityKindLabels}
          batchStatusLabels={batchStatusLabels}
          onRetryAll={() => handleRetryBatch()}
          onRetryItem={(sourceKey) => handleRetryBatch([sourceKey])}
        />
      ) : null}
    </div>
  );
}
