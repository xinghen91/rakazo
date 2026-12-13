import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Checkbox, Field, FieldLabel, Spinner } from "@rakazo/ui-web";
import { Notice } from "../../../../components/Notice";
import type { RowUpgradeState } from "./lifecycle";

export function UpgradeLifecyclePanel({
  rowKey,
  approvalIdPrefix,
  upgrade,
  fallbackVersion,
  onToggleApproved,
  onApplyUpgrade,
  onApplyRollback,
  onRecheck,
  onDismiss,
}: {
  rowKey: string;
  approvalIdPrefix: string;
  upgrade: RowUpgradeState;
  fallbackVersion: string;
  onToggleApproved: (checked: boolean) => void;
  onApplyUpgrade: () => void;
  onApplyRollback: () => void;
  onRecheck: () => void;
  onDismiss: () => void;
}) {
  const { t } = useLingui();

  return (
    <div className="space-y-2 rounded-lg border border-border bg-background/60 p-3">
      {upgrade.status === "checking" ? (
        <div className="flex items-center gap-2 text-body-sm text-muted-foreground">
          <Spinner />
          <span>
            <Trans>正在检查最新版本与权限变更…</Trans>
          </span>
        </div>
      ) : upgrade.status === "check_error" ? (
        <Notice tone="error">
          {upgrade.conflict
            ? t`检查更新时发生版本冲突（${upgrade.message}）。已保留旧版本正常运行（${fallbackVersion}）。`
            : t`检查更新失败（${upgrade.message}）。已保留旧版本正常运行（${fallbackVersion}）。`}{" "}
          <Button type="button" variant="text" onClick={onRecheck}>
            <Trans>重新检查</Trans>
          </Button>
        </Notice>
      ) : upgrade.status === "up_to_date" ? (
        <Notice tone="success">
          {t`当前已是最新版本（${upgrade.version}），已锁版正常运行。`}{" "}
          <Button type="button" variant="text" onClick={onRecheck}>
            <Trans>重新检查</Trans>
          </Button>
        </Notice>
      ) : upgrade.status === "upgraded" ? (
        <div className="space-y-2">
          <Notice tone="success">
            {t`已升级至版本 ${upgrade.version} 并更新锁版。`}{" "}
            <Button
              type="button"
              variant="text"
              disabled={upgrade.rollingBack}
              onClick={onApplyRollback}
            >
              {upgrade.rollingBack ? <Spinner /> : null}
              <Trans>回退到上一版本</Trans>
            </Button>
          </Notice>
          {upgrade.rollbackError ? (
            <Notice tone="error">
              {upgrade.rollbackError.conflict
                ? t`回退发生版本冲突（${upgrade.rollbackError.message}）。请重新检查当前版本后再试。`
                : t`回退失败（${upgrade.rollbackError.message}）。请重新检查或前往配置页处理。`}{" "}
              <Button
                type="button"
                variant="text"
                disabled={upgrade.rollingBack}
                onClick={onRecheck}
              >
                <Trans>重新检查</Trans>
              </Button>
            </Notice>
          ) : null}
        </div>
      ) : upgrade.status === "rolled_back" ? (
        <Notice tone="success">
          {t`已回退到稳定版本，未恢复已撤销权限（${upgrade.version}）。`}{" "}
          <Button type="button" variant="text" onClick={onRecheck}>
            <Trans>重新检查</Trans>
          </Button>
        </Notice>
      ) : (
        <div className="space-y-2.5">
          <p className="text-body-sm">
            {t`检测到新版本：${fallbackVersion} → ${upgrade.nextVersion}（升级验证通过后更新锁版）。`}
          </p>
          {upgrade.permissionChanges.length ? (
            <>
              <Notice tone="warning">
                {t`权限变更需重审：新版本涉及 ${upgrade.permissionChanges.join("、")}，须核对并确认后才能升级。`}
              </Notice>
              <Field orientation="horizontal">
                <Checkbox
                  id={`${approvalIdPrefix}-${rowKey}`}
                  checked={upgrade.approved}
                  disabled={upgrade.applying}
                  onCheckedChange={(checked) => onToggleApproved(checked === true)}
                />
                <FieldLabel htmlFor={`${approvalIdPrefix}-${rowKey}`}>
                  <Trans>我已核对版本差异与权限变更</Trans>
                </FieldLabel>
              </Field>
            </>
          ) : null}
          {upgrade.applyError ? (
            <Notice tone="error">
              {upgrade.applyError.conflict
                ? t`升级发生版本冲突（${upgrade.applyError.message}）。已保留旧版本正常运行（${fallbackVersion}），请重新检查后再试。`
                : t`升级失败（${upgrade.applyError.message}）。已保留旧版本正常运行（${fallbackVersion}），请重新检查或前往配置页处理。`}
            </Notice>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={
                upgrade.applying || (upgrade.permissionChanges.length > 0 && !upgrade.approved)
              }
              onClick={onApplyUpgrade}
            >
              {upgrade.applying ? <Spinner /> : null}
              <Trans>确认升级</Trans>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={upgrade.applying}
              onClick={onRecheck}
            >
              <Trans>重新检查</Trans>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={upgrade.applying}
              onClick={onDismiss}
            >
              <Trans>收起</Trans>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
