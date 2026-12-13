import { Trans, useLingui } from "@lingui/react/macro";
import type { CapabilityImprovementProposal, CapabilityProposalTargetKind } from "@rakazo/core";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FieldLabel,
  Input,
  SectionHeading,
} from "@rakazo/ui-web";
import { Sparkles } from "lucide-react";
import { useId } from "react";

type ProposalsSectionProps = {
  canManage: boolean;
  busyAction: string | null;
  proposals: readonly CapabilityImprovementProposal[];
  recurrenceThreshold: string;
  targetKindLabels: Record<CapabilityProposalTargetKind, string>;
  onRecurrenceThresholdChange: (next: string) => void;
  onGenerateProposals: () => void;
};

export function ProposalsSection(props: ProposalsSectionProps) {
  const { t } = useLingui();
  const recurrenceThresholdInputId = useId();
  const { canManage, busyAction, proposals, targetKindLabels } = props;

  return (
    <section className="flex flex-col gap-3" data-testid="remediation-proposals-section">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-muted-foreground" />
          <SectionHeading as="h2" variant="title">
            <Trans>能力改进提案</Trans>
          </SectionHeading>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-body-sm">
          <FieldLabel
            htmlFor={recurrenceThresholdInputId}
            className="text-body-sm font-normal text-muted-foreground"
          >
            <Trans>复发阈值</Trans>
          </FieldLabel>
          <Input
            id={recurrenceThresholdInputId}
            aria-label={t`复发阈值`}
            type="number"
            min={1}
            className="w-20"
            value={props.recurrenceThreshold}
            disabled={!canManage || busyAction !== null}
            onChange={(event) => props.onRecurrenceThresholdChange(event.target.value)}
          />
          <Button
            type="button"
            size="sm"
            disabled={!canManage || busyAction !== null}
            onClick={props.onGenerateProposals}
          >
            {busyAction === "proposals" ? <Trans>正在生成…</Trans> : <Trans>生成改进提案</Trans>}
          </Button>
        </div>
      </div>

      {proposals.length === 0 ? (
        <Empty className="border border-border">
          <EmptyHeader>
            <EmptyTitle>
              <Trans>暂无能力改进提案</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>同类异常重复发生达到阈值后，可归纳生成待审改进提案。</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {proposals.map((proposal) => (
            <Card key={proposal.id} size="sm" data-testid={`remediation-proposal-${proposal.id}`}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center gap-2">
                  <span>{proposal.title}</span>
                  <Badge variant="outline">
                    <Trans>草稿（待人工审核）</Trans>
                  </Badge>
                </CardTitle>
                <CardDescription className="flex flex-wrap gap-x-3 gap-y-1">
                  <span>
                    <Trans>重复 {proposal.recurrenceCount} 次</Trans>
                  </span>
                  <span>
                    <Trans>指标 {proposal.metricKey}</Trans>
                  </span>
                  <span>
                    <Trans>关联工单 {proposal.ticketIds.join(", ") || t`暂无`}</Trans>
                  </span>
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-2 text-body-sm">
                <div className="flex flex-wrap gap-1.5">
                  {proposal.targetKinds.map((kind) => (
                    <Badge key={kind} variant="secondary">
                      {targetKindLabels[kind]}
                    </Badge>
                  ))}
                </div>
                <p className="text-muted-foreground">{proposal.problemSummary}</p>
                <p className="text-foreground">
                  <Trans>建议护栏：{proposal.proposedGuardrail}</Trans>
                </p>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}
