import { Trans, useLingui } from "@lingui/react/macro";
import { BOT_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { Button, buttonVariants, Field, FieldError, FieldLabel, Input } from "@rakazo/ui-web";
import { useId } from "react";
import { Link } from "react-router-dom";
import { ConfirmDialog } from "../../../../components/ConfirmDialog";
import { Notice } from "../../../../components/Notice";
import { errorText } from "../../../../lib/query/user-error";
import type { DuplicateIntent } from "./lifecycle";

export function DuplicateTemplateDialog({
  spaceName,
  intent,
  existingInstanceTo,
  pending,
  error,
  onNameChange,
  onOpenExisting,
  onCancel,
  onConfirm,
  onRecheck,
}: {
  spaceName: string;
  intent: DuplicateIntent;
  existingInstanceTo: string;
  pending: boolean;
  error: unknown;
  onNameChange: (name: string) => void;
  onOpenExisting: () => void;
  onCancel: () => void;
  onConfirm: (trimmedName: string) => void;
  onRecheck: () => void;
}) {
  const { t } = useLingui();
  const duplicateNameId = useId();
  const duplicateTrimmedName = intent.name.trim();
  const duplicateSameName = Boolean(
    duplicateTrimmedName &&
      duplicateTrimmedName.toLocaleLowerCase() ===
        intent.info.defaultName.trim().toLocaleLowerCase(),
  );
  const canCreateDuplicate = Boolean(duplicateTrimmedName && !duplicateSameName && !pending);

  return (
    <ConfirmDialog
      variant="default"
      title={t`当前空间已有此模板实例`}
      description={t`空间「${spaceName}」已使用模板「${intent.info.defaultName}」（版本 ${intent.info.templateVersion}）创建过 Agent。如需继续配置请打开已有实例；如需保留原实例并另建新实例，请填写新名称确认，避免误重复创建。`}
      confirmLabel={t`确认另建新实例`}
      busy={pending}
      confirmDisabled={!canCreateDuplicate}
      onCancel={onCancel}
      onConfirm={() => {
        if (!canCreateDuplicate) return;
        onConfirm(duplicateTrimmedName);
      }}
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-body-sm">
          <span>
            <Trans>优先复用已有实例，避免重复创建相同职责的 Agent。</Trans>
          </span>
          <Link
            className={buttonVariants({ size: "sm", variant: "secondary" })}
            to={existingInstanceTo}
            onClick={onOpenExisting}
          >
            <Trans>打开已有实例</Trans>
          </Link>
        </div>
        <Field>
          <FieldLabel htmlFor={duplicateNameId}>
            <Trans>新实例名称</Trans>
          </FieldLabel>
          <Input
            id={duplicateNameId}
            value={intent.name}
            maxLength={BOT_NAME_MAX_LENGTH}
            placeholder={t`例如：${intent.info.defaultName}（新实例）`}
            disabled={pending}
            onChange={(event) => onNameChange(event.target.value)}
          />
          {duplicateSameName ? (
            <FieldError>
              <Trans>请使用与模板默认名称不同的实例名，避免与已有实例混淆。</Trans>
            </FieldError>
          ) : null}
        </Field>
        {intent.info.skillCount || intent.info.routineCount || intent.info.appCount ? (
          <p className="text-body-sm text-muted-foreground">
            <Trans>
              新实例将复制模板说明与指令；如需模板内置技能、定时任务或应用授权，请在创建后进入配置页逐项确认。
            </Trans>
          </p>
        ) : null}
        {error ? (
          <Notice tone="error">
            {t`创建新实例失败（${errorText(error, t`无法创建新实例`)}）。已保留已有实例正常运行。`}{" "}
            <Button type="button" variant="text" disabled={pending} onClick={onRecheck}>
              <Trans>重新检查</Trans>
            </Button>
          </Notice>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
