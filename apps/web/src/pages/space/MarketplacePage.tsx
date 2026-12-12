import { Trans, useLingui } from "@lingui/react/macro";
import { CURATED_MARKETPLACE_AGENTS, CURATED_MARKETPLACE_SKILLS } from "@rakazo/contracts";
import { Badge, Button, Input, Spinner } from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Check, Download, Search, Sparkles, Trash2, Wrench } from "lucide-react";
import { useMemo, useState } from "react";
import { Notice } from "../../components/Notice";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

type MarketplaceTab = "agents" | "skills";

export function MarketplacePage({ embedded = false }: { embedded?: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<MarketplaceTab>("agents");
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);

  const catalogQuery = useQuery({
    queryKey: ["workspace", "marketplace", "catalog"],
    queryFn: () => rpc.marketplace.catalog(),
  });

  const installAgent = useMutation({
    mutationFn: (templateId: string) =>
      rpc.marketplace.installAgent({ templateId, installRecommendedSkills: true }),
    onSuccess: (result) => {
      setFeedback(
        result.alreadyInstalled ? t`该 Agent 模板已安装在当前空间中。` : t`已成功添加到当前工程空间。`,
      );
      void queryClient.invalidateQueries({ queryKey: ["workspace", "marketplace"] });
      void queryClient.invalidateQueries();
    },
  });

  const installSkill = useMutation({
    mutationFn: (skillId: string) => rpc.marketplace.installSkill({ skillId }),
    onSuccess: (result) => {
      setFeedback(
        result.alreadyInstalled ? t`该技能包已安装在当前空间中。` : t`技能已成功添加到当前工程空间。`,
      );
      void queryClient.invalidateQueries({ queryKey: ["workspace", "marketplace"] });
      void queryClient.invalidateQueries();
    },
  });

  const uninstallSkill = useMutation({
    mutationFn: (skillId: string) => rpc.marketplace.uninstallSkill({ skillId }),
    onSuccess: () => {
      setFeedback(t`已从当前空间卸载该技能包并解除 Agent 绑定。`);
      void queryClient.invalidateQueries({ queryKey: ["workspace", "marketplace"] });
      void queryClient.invalidateQueries();
    },
  });

  const agents = useMemo(() => {
    const source =
      catalogQuery.data?.agents ??
      CURATED_MARKETPLACE_AGENTS.map((item) => ({
        ...item,
        recommendedSkills: [...item.recommendedSkills],
        installed: false,
        installedBotId: null,
      }));
    const q = search.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.role.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q),
    );
  }, [catalogQuery.data, search]);

  const skills = useMemo(() => {
    const source =
      catalogQuery.data?.skills ??
      CURATED_MARKETPLACE_SKILLS.map((item) => ({
        ...item,
        requiredTools: [...item.requiredTools],
        installed: false,
        installedSkillId: null,
      }));
    const q = search.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q),
    );
  }, [catalogQuery.data, search]);

  const mutationError = installAgent.error ?? installSkill.error ?? uninstallSkill.error;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!embedded ? (
        <header className="rk-page-header">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <h1 className="text-body font-semibold">
              <Trans>市场（Agent & Skill）</Trans>
            </h1>
          </div>
          <div className="rk-pill-group ml-auto">
            <button
              type="button"
              className="rk-pill"
              data-active={tab === "agents" || undefined}
              onClick={() => setTab("agents")}
            >
              <Bot className="size-3.5" />
              <span>{t`精选 Agents (${agents.length})`}</span>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={tab === "skills" || undefined}
              onClick={() => setTab("skills")}
            >
              <Wrench className="size-3.5" />
              <span>{t`精选 Skills (${skills.length})`}</span>
            </button>
          </div>
        </header>
      ) : null}

      <div className="rk-page-subbar">
        <div className="relative max-w-sm flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={tab === "agents" ? t`搜索精选 Agent 模板...` : t`搜索精选技能包...`}
            className="pl-8"
          />
        </div>
        {embedded ? (
          <div className="rk-pill-group">
            <button
              type="button"
              className="rk-pill"
              data-active={tab === "agents" || undefined}
              onClick={() => setTab("agents")}
            >
              <span>{t`Agents (${agents.length})`}</span>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={tab === "skills" || undefined}
              onClick={() => setTab("skills")}
            >
              <span>{t`Skills (${skills.length})`}</span>
            </button>
          </div>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {feedback ? (
          <div className="mb-3">
            <Notice tone="info">{feedback}</Notice>
          </div>
        ) : null}
        {mutationError ? (
          <div className="mb-3">
            <Notice tone="error">{errorText(mutationError)}</Notice>
          </div>
        ) : null}

        {catalogQuery.isPending ? (
          <div className="flex items-center justify-center py-12">
            <Spinner />
          </div>
        ) : tab === "agents" ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {agents.map((agent) => {
              const installing =
                installAgent.isPending && installAgent.variables === agent.id;
              return (
                <article
                  key={agent.id}
                  className="rk-surface-card flex flex-col justify-between gap-3 p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h2 className="text-body-sm font-semibold">{agent.name}</h2>
                        <p className="text-caption text-muted-foreground">{agent.role}</p>
                      </div>
                      <Badge variant="secondary">{agent.category}</Badge>
                    </div>
                    <p className="text-caption text-muted-foreground">{agent.summary}</p>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t pt-3">
                    <span className="text-caption text-muted-foreground">
                      {t`并发 ${agent.defaultConcurrency} · 上限 ${agent.defaultMaxRunMinutes}m`}
                    </span>
                    <Button
                      size="sm"
                      variant={agent.installed ? "secondary" : "default"}
                      disabled={agent.installed || installing}
                      onClick={() => installAgent.mutate(agent.id)}
                    >
                      {agent.installed ? (
                        <>
                          <Check className="mr-1 size-3.5" />
                          <Trans>已添加到工程</Trans>
                        </>
                      ) : (
                        <>
                          <Download className="mr-1 size-3.5" />
                          {installing ? <Trans>安装中...</Trans> : <Trans>添加到工程</Trans>}
                        </>
                      )}
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {skills.map((skill) => {
              const installing =
                installSkill.isPending && installSkill.variables === skill.id;
              return (
                <article
                  key={skill.id}
                  className="rk-surface-card flex flex-col justify-between gap-3 p-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="text-body-sm font-semibold">{skill.name}</h2>
                      <Badge variant="secondary">{skill.category}</Badge>
                    </div>
                    <p className="text-caption text-muted-foreground">{skill.summary}</p>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t pt-3">
                    <span className="truncate font-mono text-caption text-muted-foreground">
                      {skill.slug}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {skill.installed ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={uninstallSkill.isPending}
                          onClick={() => uninstallSkill.mutate(skill.id)}
                        >
                          <Trash2 className="mr-1 size-3.5" />
                          <Trans>卸载</Trans>
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant={skill.installed ? "secondary" : "default"}
                        disabled={skill.installed || installing}
                        onClick={() => installSkill.mutate(skill.id)}
                      >
                        {skill.installed ? (
                          <>
                            <Check className="mr-1 size-3.5" />
                            <Trans>已安装</Trans>
                          </>
                        ) : (
                          <>
                            <Download className="mr-1 size-3.5" />
                            {installing ? <Trans>安装中...</Trans> : <Trans>添加到工程</Trans>}
                          </>
                        )}
                      </Button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
