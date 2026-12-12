import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@rakazo/ui-web";
import { Bot, ExternalLink, MessageSquare } from "lucide-react";
import { Link } from "react-router-dom";

export function TicketInlineChatPane({
  ticketRef,
  ticketTitle,
  assigneeBotId,
  assigneeBotName,
}: {
  ticketRef: string;
  ticketTitle: string;
  assigneeBotId?: string | null;
  assigneeBotName?: string | null;
}) {
  const { t } = useLingui();
  const prompt = `处理任务 ${ticketRef}：${ticketTitle}`;

  return (
    <div className="rounded-lg border border-border bg-card p-3 space-y-2" data-testid="ticket-inline-chat">
      <div className="flex items-center gap-1.5 text-caption font-semibold text-foreground">
        <MessageSquare className="size-3.5 text-primary" />
        <Trans>任务关联会话</Trans>
      </div>
      <p className="text-caption text-muted-foreground">
        {assigneeBotName
          ? t`当前负责人为 ${assigneeBotName}，可携带任务上下文直接进入执行对话。`
          : t`指派 Agent 后，可直接在此打开带任务上下文的会话窗格。`}
      </p>
      {assigneeBotId ? (
        <Link to={`/app/${assigneeBotId}?draft=${encodeURIComponent(prompt)}`}>
          <Button size="sm" variant="secondary" className="w-full">
            <Bot className="mr-1.5 size-3.5" />
            <Trans>带上下文进入会话</Trans>
            <ExternalLink className="ml-auto size-3" />
          </Button>
        </Link>
      ) : null}
    </div>
  );
}
