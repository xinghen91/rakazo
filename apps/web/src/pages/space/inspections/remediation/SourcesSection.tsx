import { Trans, useLingui } from "@lingui/react/macro";
import type {
  AuthorizedBusinessSource,
  BusinessSourceConnectorKind,
  InspectionSource,
} from "@rakazo/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Switch,
  Textarea,
} from "@rakazo/ui-web";
import { Database, RefreshCw } from "lucide-react";
import { useId } from "react";
import { Notice } from "../../../../components/Notice";

type SourcesSectionProps = {
  canManage: boolean;
  loading: boolean;
  busyAction: string | null;
  sources: readonly AuthorizedBusinessSource[];
  sourceDomainLabels: Record<InspectionSource, string>;
  connectorLabels: Record<BusinessSourceConnectorKind, string>;
  sourceDomainOptions: readonly { value: InspectionSource; label: string }[];
  connectorOptions: readonly { value: BusinessSourceConnectorKind; label: string }[];
  sourceDomain: InspectionSource;
  sourceName: string;
  connectorKind: BusinessSourceConnectorKind;
  credentialRef: string;
  allowedFieldsText: string;
  timeZone: string;
  backfillSupported: boolean;
  revokingSourceId: string | null;
  revokeReason: string;
  onRefresh: () => void;
  onSourceDomainChange: (next: InspectionSource) => void;
  onSourceNameChange: (next: string) => void;
  onConnectorKindChange: (next: BusinessSourceConnectorKind) => void;
  onCredentialRefChange: (next: string) => void;
  onAllowedFieldsTextChange: (next: string) => void;
  onTimeZoneChange: (next: string) => void;
  onBackfillSupportedChange: (next: boolean) => void;
  onStartRevoke: (sourceId: string) => void;
  onCancelRevoke: () => void;
  onRevokeReasonChange: (next: string) => void;
  onConfirmRevoke: (sourceId: string) => void;
  onRegisterSource: () => void;
};

export function SourcesSection(props: SourcesSectionProps) {
  const { t } = useLingui();
  const sourceNameId = useId();
  const credentialRefId = useId();
  const allowedFieldsId = useId();
  const timeZoneId = useId();
  const backfillSupportedSwitchId = useId();
  const { canManage, loading, busyAction, sources, sourceDomainLabels, connectorLabels } = props;

  return (
    <section className="flex flex-col gap-3" data-testid="remediation-sources-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="size-4 text-muted-foreground" />
          <SectionHeading as="h2" variant="title">
            <Trans>经营源授权管理</Trans>
          </SectionHeading>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || busyAction !== null}
          onClick={props.onRefresh}
        >
          <RefreshCw className="size-3.5" />
          <Trans>刷新数据</Trans>
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="flex flex-col gap-3 xl:col-span-7">
          {sources.length === 0 ? (
            <Empty className="border border-border">
              <EmptyHeader>
                <EmptyTitle>
                  <Trans>尚未接入经营源</Trans>
                </EmptyTitle>
                <EmptyDescription>
                  <Trans>在右侧登记只读经营源授权后，即可触发定时或事件巡检。</Trans>
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            sources.map((item) => {
              const isRevoking = props.revokingSourceId === item.id;
              return (
                <Card key={item.id} size="sm" data-testid={`remediation-source-${item.id}`}>
                  <CardHeader>
                    <CardTitle className="flex flex-wrap items-center gap-2">
                      <span>{item.name}</span>
                      <Badge variant={item.status === "active" ? "default" : "destructive"}>
                        {item.status === "active" ? <Trans>生效中</Trans> : <Trans>已撤销</Trans>}
                      </Badge>
                      <Badge variant="outline">{connectorLabels[item.connectorKind]}</Badge>
                      <Badge variant="secondary">{sourceDomainLabels[item.source]}</Badge>
                    </CardTitle>
                    <CardDescription className="flex flex-wrap gap-x-3 gap-y-1">
                      <span>
                        <Trans>凭据引用 {item.credentialRef}</Trans>
                      </span>
                      <span>
                        <Trans>时区 {item.timeZone}</Trans>
                      </span>
                      <span>
                        {item.backfillSupported ? (
                          <Trans>支持窗口补算</Trans>
                        ) : (
                          <Trans>仅实时巡检</Trans>
                        )}
                      </span>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-2 text-body-sm">
                    <div className="text-muted-foreground">
                      <Trans>允许字段：{item.allowedFields.join(", ")}</Trans>
                    </div>
                    {item.status === "revoked" && item.revokeReason ? (
                      <Notice tone="error">
                        <Trans>撤销原因：{item.revokeReason}</Trans>
                      </Notice>
                    ) : null}
                    {isRevoking ? (
                      <div className="mt-1 flex flex-col gap-2 rounded-lg border border-border p-3">
                        <Input
                          aria-label={t`撤销授权原因`}
                          placeholder={t`请填写撤销原因（必填）`}
                          value={props.revokeReason}
                          disabled={busyAction !== null}
                          onChange={(event) => props.onRevokeReasonChange(event.target.value)}
                        />
                        <div className="flex justify-end gap-2">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyAction !== null}
                            onClick={props.onCancelRevoke}
                          >
                            <Trans>取消</Trans>
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            disabled={busyAction !== null}
                            onClick={() => props.onConfirmRevoke(item.id)}
                          >
                            <Trans>确认撤销</Trans>
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </CardContent>
                  {item.status === "active" && !isRevoking ? (
                    <CardFooter className="justify-end">
                      <Button
                        type="button"
                        size="sm"
                        variant="destructive"
                        disabled={!canManage || busyAction !== null}
                        onClick={() => props.onStartRevoke(item.id)}
                      >
                        <Trans>撤销授权</Trans>
                      </Button>
                    </CardFooter>
                  ) : null}
                </Card>
              );
            })
          )}
        </div>

        <Card size="sm" className="xl:col-span-5" data-testid="remediation-register-source-card">
          <CardHeader>
            <CardTitle>
              <Trans>新建经营源授权</Trans>
            </CardTitle>
            <CardDescription>
              <Trans>仅登记凭据引用名与只读字段白名单，不保存明文密钥。</Trans>
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-body-sm">
            <div className="space-y-1">
              <FieldLabel
                htmlFor={sourceNameId}
                className="text-body-sm font-normal text-muted-foreground"
              >
                <Trans>经营源名称</Trans>
              </FieldLabel>
              <Input
                id={sourceNameId}
                aria-label={t`经营源名称`}
                placeholder={t`例如：一厂 ERP 排产只读库`}
                value={props.sourceName}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => props.onSourceNameChange(event.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <span className="block text-muted-foreground">
                  <Trans>业务域</Trans>
                </span>
                <OptionSelect
                  aria-label={t`业务域`}
                  value={props.sourceDomain}
                  options={props.sourceDomainOptions}
                  disabled={!canManage || busyAction !== null}
                  onValueChange={props.onSourceDomainChange}
                />
              </div>
              <div className="space-y-1">
                <span className="block text-muted-foreground">
                  <Trans>连接类型</Trans>
                </span>
                <OptionSelect
                  aria-label={t`连接类型`}
                  value={props.connectorKind}
                  options={props.connectorOptions}
                  disabled={!canManage || busyAction !== null}
                  onValueChange={props.onConnectorKindChange}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <FieldLabel
                  htmlFor={credentialRefId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>凭据引用名</Trans>
                </FieldLabel>
                <Input
                  id={credentialRefId}
                  aria-label={t`凭据引用名`}
                  value={props.credentialRef}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onCredentialRefChange(event.target.value)}
                />
              </div>
              <div className="space-y-1">
                <FieldLabel
                  htmlFor={timeZoneId}
                  className="text-body-sm font-normal text-muted-foreground"
                >
                  <Trans>时区</Trans>
                </FieldLabel>
                <Input
                  id={timeZoneId}
                  aria-label={t`时区`}
                  value={props.timeZone}
                  disabled={!canManage || busyAction !== null}
                  onChange={(event) => props.onTimeZoneChange(event.target.value)}
                />
              </div>
            </div>
            <div className="space-y-1">
              <FieldLabel
                htmlFor={allowedFieldsId}
                className="text-body-sm font-normal text-muted-foreground"
              >
                <Trans>允许字段（逗号分隔）</Trans>
              </FieldLabel>
              <Textarea
                id={allowedFieldsId}
                aria-label={t`允许字段`}
                rows={2}
                value={props.allowedFieldsText}
                disabled={!canManage || busyAction !== null}
                onChange={(event) => props.onAllowedFieldsTextChange(event.target.value)}
              />
            </div>
            <div className="flex items-center justify-between gap-2 pt-1">
              <FieldLabel
                htmlFor={backfillSupportedSwitchId}
                className="text-body-sm font-normal text-muted-foreground"
              >
                <Trans>允许按时间窗口补算</Trans>
              </FieldLabel>
              <Switch
                id={backfillSupportedSwitchId}
                aria-label={t`允许按时间窗口补算`}
                checked={props.backfillSupported}
                disabled={!canManage || busyAction !== null}
                onCheckedChange={props.onBackfillSupportedChange}
              />
            </div>
          </CardContent>
          <CardFooter className="justify-end">
            <Button
              type="button"
              disabled={!canManage || busyAction !== null}
              onClick={props.onRegisterSource}
            >
              {busyAction === "registerSource" ? (
                <Trans>正在授权…</Trans>
              ) : (
                <Trans>登记经营源授权</Trans>
              )}
            </Button>
          </CardFooter>
        </Card>
      </div>
    </section>
  );
}
