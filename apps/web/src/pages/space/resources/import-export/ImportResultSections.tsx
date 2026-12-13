import { Trans, useLingui } from "@lingui/react/macro";
import {
  Badge,
  Button,
  FieldError,
  SectionHeading,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import { RotateCcw, ShieldCheck } from "lucide-react";
import { SettingsCard } from "../../../../components/settings/SettingsRows";
import type {
  BatchItemStatus,
  BatchRecord,
  BatchStatus,
  DependencyKind,
  EntityKind,
  PlannedAction,
  PreflightOutput,
  RedactionAudit,
} from "./types";
import { batchStatusVariant, itemStatusVariant } from "./types";

export function RedactionAuditSummary({
  audit,
  testId,
}: {
  audit: RedactionAudit;
  testId: string;
}) {
  return (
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
}

export function ImportPreflightReportCard({
  result,
  entityKindLabels,
}: {
  result: PreflightOutput;
  entityKindLabels: Record<EntityKind, string>;
}) {
  const { t } = useLingui();

  const plannedActionLabels: Record<PlannedAction, string> = {
    create: t`新增`,
    update: t`更新`,
    skip_duplicate: t`跳过重复`,
  };

  const dependencyKindLabels: Record<DependencyKind, string> = {
    skill: "Skill",
    mcp: t`MCP 服务`,
    model_connection: t`模型连接`,
    member: t`空间成员`,
  };

  return (
    <SettingsCard data-testid="import-preflight-result" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SectionHeading as="h3" variant="title">
            <Trans>导入预检报告</Trans>
          </SectionHeading>
          <Badge variant={result.canExecute ? "secondary" : "destructive"}>
            {result.canExecute ? <Trans>可执行</Trans> : <Trans>存在阻断项</Trans>}
          </Badge>
          {result.schemaVersion ? <Badge variant="outline">{result.schemaVersion}</Badge> : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-caption">
          <Badge variant="default">
            <Trans>新增 {result.summary.toCreate}</Trans>
          </Badge>
          <Badge variant="secondary">
            <Trans>更新 {result.summary.toUpdate}</Trans>
          </Badge>
          <Badge variant="outline">
            <Trans>跳过重复 {result.summary.toSkipDuplicate}</Trans>
          </Badge>
          {result.summary.missingDependencyCount > 0 ? (
            <Badge variant="destructive">
              <Trans>缺失依赖 {result.summary.missingDependencyCount}</Trans>
            </Badge>
          ) : null}
        </div>
      </div>

      {result.formatErrors.length > 0 || (result.csvParse?.errors.length ?? 0) > 0 ? (
        <div className="space-y-2">
          <SectionHeading as="h4" variant="label">
            <Trans>格式与行级错误定位</Trans>
          </SectionHeading>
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
              {result.formatErrors.map((err, index) => (
                <TableRow key={`fmt-${err.path}-${err.code}-${index}`}>
                  <TableCell className="font-mono text-caption">{err.path || "$"}</TableCell>
                  <TableCell>
                    <Badge variant="destructive" className="font-mono">
                      {err.code}
                    </Badge>
                  </TableCell>
                  <TableCell>{err.message}</TableCell>
                </TableRow>
              ))}
              {(result.csvParse?.errors ?? []).map((err, index) => (
                <TableRow key={`csv-${err.row}-${err.column}-${index}`}>
                  <TableCell className="font-mono text-caption">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span>
                        <Trans>第 {err.row} 行</Trans>
                      </span>
                      <span className="text-muted-foreground">{err.column}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Badge variant="destructive" className="font-mono">
                      {err.code}
                    </Badge>
                  </TableCell>
                  <TableCell>{err.message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}

      {result.missingDependencies.length > 0 ? (
        <div className="space-y-2">
          <SectionHeading as="h4" variant="label">
            <Trans>缺失外部依赖逐项说明</Trans>
          </SectionHeading>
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
              {result.missingDependencies.map((dep) => (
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

      {result.items.length > 0 ? (
        <div className="space-y-2">
          <SectionHeading as="h4" variant="label">
            <Trans>变更计划明细（共 {result.items.length} 项）</Trans>
          </SectionHeading>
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
              {result.items.map((item) => (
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
  );
}

export function ImportBatchResultCard({
  batch,
  replayed,
  isReadOnly,
  retrying,
  disabled,
  entityKindLabels,
  batchStatusLabels,
  onRetryAll,
  onRetryItem,
}: {
  batch: BatchRecord;
  replayed: boolean;
  isReadOnly: boolean;
  retrying: boolean;
  disabled: boolean;
  entityKindLabels: Record<EntityKind, string>;
  batchStatusLabels: Record<BatchStatus, string>;
  onRetryAll: () => void;
  onRetryItem: (sourceKey: string) => void;
}) {
  const { t } = useLingui();

  const itemStatusLabels: Record<BatchItemStatus, string> = {
    created: t`已新增`,
    updated: t`已更新`,
    skipped_duplicate: t`已跳过重复`,
    failed: t`失败`,
  };

  const failedItems = batch.items.filter((item) => item.status === "failed");

  return (
    <SettingsCard data-testid="import-batch-result" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <SectionHeading as="h3" variant="title">
            <Trans>批次详情</Trans>
          </SectionHeading>
          <code className="rounded bg-muted px-2 py-0.5 font-mono text-caption text-foreground">
            {batch.batchId}
          </code>
          <Badge variant={batchStatusVariant(batch.status)}>
            {batchStatusLabels[batch.status]}
          </Badge>
          {replayed ? (
            <Badge variant="outline">
              <Trans>幂等重放</Trans>
            </Badge>
          ) : null}
          <span className="text-caption text-muted-foreground">
            <Trans>已重试 {batch.retryCount} 次</Trans>
          </span>
        </div>
        {failedItems.length > 0 ? (
          <Button type="button" size="sm" disabled={isReadOnly || disabled} onClick={onRetryAll}>
            <RotateCcw className="size-3.5" />
            {retrying ? (
              <Trans>正在重试…</Trans>
            ) : (
              <Trans>仅重试失败项（{failedItems.length}）</Trans>
            )}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-caption">
        <Badge variant="outline">
          <Trans>总计 {batch.counts.total}</Trans>
        </Badge>
        <Badge variant="default">
          <Trans>新增 {batch.counts.created}</Trans>
        </Badge>
        <Badge variant="secondary">
          <Trans>更新 {batch.counts.updated}</Trans>
        </Badge>
        <Badge variant="outline">
          <Trans>跳过重复 {batch.counts.skippedDuplicate}</Trans>
        </Badge>
        <Badge variant={batch.counts.failed > 0 ? "destructive" : "outline"}>
          <Trans>失败 {batch.counts.failed}</Trans>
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
          {batch.items.map((item) => (
            <TableRow key={`${item.kind}-${item.sourceKey}`}>
              <TableCell>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline">{entityKindLabels[item.kind]}</Badge>
                  <span className="font-medium">{item.label}</span>
                </div>
                <div className="font-mono text-caption text-muted-foreground">{item.sourceKey}</div>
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
                {item.error ? <FieldError>{item.error}</FieldError> : null}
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
                    disabled={isReadOnly || disabled}
                    aria-label={t`重试失败项：${item.sourceKey}`}
                    onClick={() => onRetryItem(item.sourceKey)}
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
  );
}
