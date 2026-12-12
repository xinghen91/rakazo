import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Textarea } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Bot, Sparkles } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSpaceQueries } from "../../lib/query/query";

const QUICK_PROMPTS = [
  "梳理当前迭代处于阻塞状态的任务，并给出解除阻塞建议",
  "将最近从 GitLab 同步进来的 Issue 按优先级归类并拆分子任务",
  "生成今日工程进展摘要，准备推送到企业微信 / 钉钉研发群",
  "检查当前空间的 Agent 并发上限与运行超时配置是否合理",
];

export function WorkspaceAssistantPage() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const queries = useSpaceQueries();
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const [prompt, setPrompt] = useState("");
  const bots = botsQuery.data ?? [];
  const defaultBot = bots[0];

  function launchSession(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (defaultBot) {
      navigate(`/app/${defaultBot.id}?draft=${encodeURIComponent(trimmed)}`);
    } else {
      navigate("/app/board/marketplace");
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="rk-page-header">
        <Sparkles className="size-4 text-primary" />
        <h1 className="text-body font-semibold">
          <Trans>工作空间助手</Trans>
        </h1>
      </header>
      <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-5 p-6">
        <div className="space-y-2 text-center">
          <h2 className="text-xl font-semibold">
            <Trans>在一个入口调度空间内的 Agent、任务与外部同步</Trans>
          </h2>
          <p className="text-body-sm text-muted-foreground">
            <Trans>输入需求或选择下方常用指令，直接唤起默认 Agent 开始执行。</Trans>
          </p>
        </div>

        <div className="rk-surface-card space-y-3 p-4">
          <Textarea
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={t`例如：帮我同步 GitLab 最新 Issue 并分配给后端 Agent...`}
            className="min-h-28"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-caption text-muted-foreground">
              <Bot className="size-3.5" />
              {defaultBot
                ? t`当前执行 Agent：${defaultBot.name}`
                : t`当前空间尚未添加 Agent，可先前往市场一键安装`}
            </span>
            <Button disabled={!prompt.trim()} onClick={() => launchSession(prompt)}>
              <Trans>发起执行</Trans>
              <ArrowRight className="ml-1 size-3.5" />
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {QUICK_PROMPTS.map((item) => (
            <button
              key={item}
              type="button"
              className="rk-surface-card p-3 text-left text-caption text-foreground hover:border-primary"
              onClick={() => setPrompt(item)}
            >
              {item}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
