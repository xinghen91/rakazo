import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Checkbox, Field, FieldLabel, Textarea } from "@rakazo/ui-web";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { ConfirmDialog } from "../../../components/ConfirmDialog";
import { MarkdownContent } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { SettingsCard } from "../../../components/settings/SettingsRows";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import type { RpcClient } from "../../../lib/query/rpc";
import { errorCode } from "../../../lib/query/user-error";

type Assets = RpcClient["assets"];
type Comparison = Awaited<ReturnType<Assets["compare"]>>;
type Evidence = Awaited<ReturnType<Assets["evidence"]>>["items"];
type Decision = Parameters<Assets["review"]>[0]["decision"];
type Action = Decision | "submit" | "publish" | "withdraw";
type Intent = { action: Action; reason: string; requestId: string };

export function LearningAssetsReview({
  comparison,
  readable,
  title,
  scope,
  validity,
  evidence,
  done,
  block,
}: {
  comparison: Comparison;
  readable: boolean;
  title: string;
  scope: string;
  validity: string;
  evidence: Evidence;
  done: (message: string) => void;
  block: () => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const queries = useSpaceQueries();
  const client = useQueryClient();
  const { candidate: row, affectedBindings } = comparison;
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState<Intent>();
  const [redistribute, setRedistribute] = useState(false);

  const labels = {
    submit: t`提交审核`,
    approve: t`通过审核`,
    reject: t`退回`,
    request_evidence: t`要求补证`,
    publish: t`发布`,
    withdraw: t`撤回发布`,
  };
  const messages = {
    submit: t`已提交，需由其他审核人独立审核。`,
    approve: t`审核已通过，尚未发布。`,
    reject: t`已退回此版本。`,
    request_evidence: t`已要求补充证据。`,
    publish: t`已向${scope}发布此版本。`,
    withdraw: t`已撤回此版本。`,
  };
  const save = useSave({
    save: async ({ action, reason, requestId }: Intent, rpc) => {
      const write: Parameters<Assets["submit"]>[0] = {
        revisionId: row.revisionId,
        expectedVersion: row.version,
        expectedManifestVersion: row.manifestVersion,
        contentDigest: row.contentDigest,
        evidenceDigest: row.evidenceDigest,
        permissionDigest: row.permissionDigest,
        audience: row.audience,
        confirmed: true,
        requestId,
      };
      switch (action) {
        case "submit":
          return rpc.assets.submit(write);
        case "publish":
          if (!row.reviewId || row.decision !== "approve") throw new Error("Missing approval");
          return rpc.assets.publish({
            ...write,
            reviewId: row.reviewId,
          });
        case "withdraw":
          if (!row.publicationId) throw new Error("Missing publication");
          return rpc.assets.withdraw({
            ...write,
            publicationId: row.publicationId,
          });
        default:
          return rpc.assets.review({
            ...write,
            decision: action,
            reason,
            redistributionConfirmed:
              action === "approve" && row.audience === "organization" && redistribute,
          });
      }
    },
    onSaved: (receipt, { action }) => {
      if (
        receipt.revisionId !== row.revisionId ||
        receipt.version !== row.version ||
        receipt.manifestVersion !== row.manifestVersion ||
        ("decision" in receipt && receipt.decision !== action) ||
        ("audience" in receipt &&
          (receipt.audience !== row.audience || receipt.reviewId !== row.reviewId)) ||
        (action === "withdraw" &&
          (!("publicationId" in receipt) || receipt.publicationId !== row.publicationId))
      ) {
        block();
        return;
      }
      if (action === "publish" || action === "withdraw")
        void client.invalidateQueries({ queryKey: queries.assets.catalog.key() });
      done(
        "affectedBindings" in receipt
          ? t`已撤回此版本，影响 ${receipt.affectedBindings} 个绑定。`
          : messages[action],
      );
    },
    onFailed: (error) => {
      if (["FORBIDDEN", "UNAUTHORIZED", "CONFLICT", "NOT_FOUND"].includes(String(errorCode(error))))
        block();
    },
  });
  if (row.withdrawnAt || row.decision === "reject" || row.decision === "request_evidence")
    return null;
  const reviewing = !!row.submittedAt && !row.reviewId;
  const expired = !!row.validUntil && Date.parse(row.validUntil) <= Date.now();
  const releasable =
    row.status === "draft" && !expired && !evidence.some((item) => item.role === "conflict");
  const canVerify = readable && evidence.length > 0;
  function ask(action: Action) {
    const note = reviewing ? reason.trim() : "";
    const retry = save.error && save.input?.action === action && save.input.reason === note;
    setRedistribute(false);
    setConfirm({
      action,
      reason: note,
      requestId: retry && save.input ? save.input.requestId : crypto.randomUUID(),
    });
  }
  const needsConsent = confirm?.action === "approve" && row.audience === "organization";
  const descriptions = {
    submit: t`提交后此版本的内容和依赖将冻结，需要独立审核。`,
    approve: t`我已独立核对脱敏内容、证据、权限、依赖及有效期。通过后仍需单独发布。`,
    reject: t`退回后此版本不能发布，修改后需要重新送审。`,
    request_evidence: t`此版本暂不发布，补充证据后需要重新送审。`,
    publish: t`将向${scope}发布已审核的脱敏版本。请确认依赖和使用权限。`,
    withdraw: t`撤回后此版本不再提供使用。预计影响 ${affectedBindings} 个绑定，历史凭证保留。`,
  };
  return (
    <SettingsCard>
      <div className="space-y-3">
        {reviewing ? (
          <Field>
            <FieldLabel htmlFor={id}>
              <Trans>审核意见（必填）</Trans>
            </FieldLabel>
            <Textarea
              id={id}
              value={reason}
              maxLength={2000}
              disabled={save.pending}
              placeholder={t`说明审核依据、需修正的问题或缺少的证据`}
              onChange={(event) => {
                save.reset();
                setReason(event.currentTarget.value);
              }}
            />
          </Field>
        ) : null}
        {!row.publicationId && !canVerify ? (
          <Notice tone="warning">
            <Trans>缺少可核验的脱敏内容或证据，不能提交、通过或发布。</Trans>
          </Notice>
        ) : !row.publicationId && !releasable ? (
          <Notice tone="warning">
            {expired
              ? t`此版本已过期，不能通过或发布。`
              : t`候选尚未满足通过和发布条件，请核对证据、冲突或接入需求。`}
          </Notice>
        ) : null}
        {save.error ? (
          <Notice tone="error">
            <Trans>操作未确认，请刷新核对或重试本次操作。</Trans>
          </Notice>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {row.publicationId ? (
            <Button variant="destructive" disabled={save.pending} onClick={() => ask("withdraw")}>
              {labels.withdraw}
            </Button>
          ) : row.decision === "approve" ? (
            <Button
              disabled={!canVerify || !releasable || save.pending}
              onClick={() => ask("publish")}
            >
              {labels.publish}
            </Button>
          ) : reviewing ? (
            <>
              <Button
                variant="secondary"
                disabled={!reason.trim() || save.pending}
                onClick={() => ask("reject")}
              >
                {labels.reject}
              </Button>
              <Button
                variant="secondary"
                disabled={!reason.trim() || save.pending}
                onClick={() => ask("request_evidence")}
              >
                {labels.request_evidence}
              </Button>
              <Button
                disabled={!reason.trim() || !canVerify || !releasable || save.pending}
                onClick={() => ask("approve")}
              >
                {labels.approve}
              </Button>
            </>
          ) : (
            <Button disabled={!canVerify || save.pending} onClick={() => ask("submit")}>
              {labels.submit}
            </Button>
          )}
        </div>
      </div>
      {confirm ? (
        <ConfirmDialog
          title={t`确认${labels[confirm.action]}？`}
          description={descriptions[confirm.action]}
          confirmLabel={t`确认${labels[confirm.action]}`}
          variant={
            confirm.action === "withdraw" || confirm.action === "reject" ? "destructive" : "default"
          }
          confirmDisabled={needsConsent && !redistribute}
          onCancel={() => setConfirm(undefined)}
          onConfirm={() => {
            if (save.pending || (needsConsent && !redistribute)) return;
            setConfirm(undefined);
            save.run(confirm);
          }}
        >
          <div className="space-y-1 text-body-sm">
            <p>
              {title}（{scope}）
            </p>
            <p>{validity}</p>
            <p>{t`依赖 ${row.dependencyIds.length} 项，清单第 ${row.manifestVersion} 版`}</p>
            {confirm.reason ? (
              <div className="max-h-40 overflow-y-auto rounded-lg bg-muted/20 p-2.5">
                <MarkdownContent text={confirm.reason} />
              </div>
            ) : null}
          </div>
          {needsConsent ? (
            <Field orientation="horizontal">
              <Checkbox
                id={`${id}-share`}
                checked={redistribute}
                onCheckedChange={(value) => setRedistribute(value === true)}
              />
              <FieldLabel htmlFor={`${id}-share`}>
                <Trans>我已核实来源方授权在当前组织内再分发此版本。</Trans>
              </FieldLabel>
            </Field>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </SettingsCard>
  );
}
