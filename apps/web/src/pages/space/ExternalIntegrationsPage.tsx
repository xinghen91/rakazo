import { Trans, useLingui } from "@lingui/react/macro";
import type { CnImProvider, GitLabSyncDirection } from "@rakazo/contracts";
import { Badge, Button, Field, FieldLabel, Input, Spinner } from "@rakazo/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  GitBranch,
  MessageSquare,
  Plug,
  RefreshCw,
  Send,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { Notice } from "../../components/Notice";
import { rpc } from "../../lib/query/rpc";
import { errorText } from "../../lib/query/user-error";

const IM_PROVIDER_META: Record<CnImProvider, { label: string; hint: string }> = {
  wecom: { label: "企业微信", hint: "支持群机器人 Webhook 或自建应用（CorpID / AgentID / Secret）" },
  dingtalk: { label: "钉钉", hint: "支持自定义群机器人 Webhook + 加签 Secret 或企业内部应用" },
  wechat: { label: "微信", hint: "支持公众号 / 服务号 / 开放平台 AppID + AppSecret 接入" },
  qq: { label: "QQ", hint: "支持 QQ 开放平台机器人 AppID + AppSecret 接入" },
};

export function ExternalIntegrationsPage({ embedded = false }: { embedded?: boolean }) {
  const { t } = useLingui();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<"gitlab" | "im">("gitlab");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // GitLab form state
  const [glName, setGlName] = useState("主仓库 GitLab 双向同步");
  const [glBaseUrl, setGlBaseUrl] = useState("https://gitlab.com");
  const [glProjectPath, setGlProjectPath] = useState("");
  const [glToken, setGlToken] = useState("");
  const [glDirection, setGlDirection] = useState<GitLabSyncDirection>("bidirectional");

  // IM form state
  const [imProvider, setImProvider] = useState<CnImProvider>("wecom");
  const [imName, setImName] = useState("研发协作群");
  const [imWebhookUrl, setImWebhookUrl] = useState("");
  const [imAppId, setImAppId] = useState("");
  const [imCorpId, setImCorpId] = useState("");
  const [imAgentId, setImAgentId] = useState("");
  const [imSecret, setImSecret] = useState("");

  const gitlabQuery = useQuery({
    queryKey: ["workspace", "gitlab-sync"],
    queryFn: () => rpc.gitlabSync.list(),
  });

  const imQuery = useQuery({
    queryKey: ["workspace", "cn-im-channels"],
    queryFn: () => rpc.cnImChannels.list(),
  });

  const saveGitLab = useMutation({
    mutationFn: () =>
      rpc.gitlabSync.save({
        name: glName,
        baseUrl: glBaseUrl,
        projectPath: glProjectPath,
        accessToken: glToken || undefined,
        direction: glDirection,
        enabled: true,
        syncComments: true,
        syncLabels: true,
      }),
    onSuccess: () => {
      setGlToken("");
      setStatusMessage(t`GitLab 双向同步配置已保存。`);
      void queryClient.invalidateQueries({ queryKey: ["workspace", "gitlab-sync"] });
    },
  });

  const testGitLab = useMutation({
    mutationFn: (id: string) => rpc.gitlabSync.test({ id }),
    onSuccess: (res) => setStatusMessage(res.message),
  });

  const syncGitLab = useMutation({
    mutationFn: (id: string) => rpc.gitlabSync.syncNow({ id, limit: 30 }),
    onSuccess: (res) => {
      setStatusMessage(res.message);
      void queryClient.invalidateQueries({ queryKey: ["workspace", "gitlab-sync"] });
    },
  });

  const removeGitLab = useMutation({
    mutationFn: (id: string) => rpc.gitlabSync.remove({ id }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["workspace", "gitlab-sync"] }),
  });

  const saveIm = useMutation({
    mutationFn: () =>
      rpc.cnImChannels.save({
        provider: imProvider,
        name: imName,
        enabled: true,
        webhookUrl: imWebhookUrl.trim() || null,
        appId: imAppId.trim() || null,
        corpId: imCorpId.trim() || null,
        agentId: imAgentId.trim() || null,
        secret: imSecret.trim() || undefined,
        receiveInbound: true,
        notifyEvents: ["assigned", "mentioned", "agent_blocked"],
      }),
    onSuccess: () => {
      setImSecret("");
      setStatusMessage(t`${IM_PROVIDER_META[imProvider].label} 渠道已保存。`);
      void queryClient.invalidateQueries({ queryKey: ["workspace", "cn-im-channels"] });
    },
  });

  const testIm = useMutation({
    mutationFn: (id: string) => rpc.cnImChannels.test({ id }),
    onSuccess: (res) => {
      setStatusMessage(res.message);
      void queryClient.invalidateQueries({ queryKey: ["workspace", "cn-im-channels"] });
    },
  });

  const removeIm = useMutation({
    mutationFn: (id: string) => rpc.cnImChannels.remove({ id }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["workspace", "cn-im-channels"] }),
  });

  const anyError =
    saveGitLab.error ?? testGitLab.error ?? syncGitLab.error ?? saveIm.error ?? testIm.error;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {!embedded ? (
        <header className="rk-page-header">
          <div className="flex items-center gap-2">
            <Plug className="size-4 text-primary" />
            <h1 className="text-body font-semibold">
              <Trans>外部平台同步</Trans>
            </h1>
          </div>
          <div className="rk-pill-group ml-auto">
            <button
              type="button"
              className="rk-pill"
              data-active={section === "gitlab" || undefined}
              onClick={() => setSection("gitlab")}
            >
              <GitBranch className="size-3.5" />
              <Trans>GitLab 双向同步</Trans>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={section === "im" || undefined}
              onClick={() => setSection("im")}
            >
              <MessageSquare className="size-3.5" />
              <Trans>企微 / 钉钉 / 微信 / QQ</Trans>
            </button>
          </div>
        </header>
      ) : (
        <div className="rk-page-subbar">
          <div className="rk-pill-group">
            <button
              type="button"
              className="rk-pill"
              data-active={section === "gitlab" || undefined}
              onClick={() => setSection("gitlab")}
            >
              <Trans>GitLab 双向同步</Trans>
            </button>
            <button
              type="button"
              className="rk-pill"
              data-active={section === "im" || undefined}
              onClick={() => setSection("im")}
            >
              <Trans>企微 / 钉钉 / 微信 / QQ</Trans>
            </button>
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {statusMessage ? <Notice tone="info">{statusMessage}</Notice> : null}
        {anyError ? <Notice tone="error">{errorText(anyError)}</Notice> : null}

        {section === "gitlab" ? (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rk-surface-card space-y-3 p-4">
              <h2 className="text-body-sm font-semibold">
                <Trans>新增 / 更新 GitLab 项目双向同步</Trans>
              </h2>
              <Field>
                <FieldLabel><Trans>连接名称</Trans></FieldLabel>
                <Input value={glName} onChange={(e) => setGlName(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel><Trans>GitLab 实例地址</Trans></FieldLabel>
                <Input
                  value={glBaseUrl}
                  onChange={(e) => setGlBaseUrl(e.target.value)}
                  placeholder="https://gitlab.com 或私有化域名"
                />
              </Field>
              <Field>
                <FieldLabel><Trans>项目路径（namespace/project）</Trans></FieldLabel>
                <Input
                  value={glProjectPath}
                  onChange={(e) => setGlProjectPath(e.target.value)}
                  placeholder="group/my-repo"
                />
              </Field>
              <Field>
                <FieldLabel><Trans>Access Token（api 权限）</Trans></FieldLabel>
                <Input
                  type="password"
                  value={glToken}
                  onChange={(e) => setGlToken(e.target.value)}
                  placeholder="glpat-..."
                />
              </Field>
              <Field>
                <FieldLabel><Trans>同步方向</Trans></FieldLabel>
                <select
                  className="w-full rounded-md border border-border bg-background px-2.5 py-2 text-body-sm"
                  value={glDirection}
                  onChange={(e) => setGlDirection(e.target.value as GitLabSyncDirection)}
                >
                  <option value="bidirectional">双向同步（推荐）</option>
                  <option value="pull_only">仅从 GitLab 拉取</option>
                  <option value="push_only">仅推送至 GitLab</option>
                </select>
              </Field>
              <Button
                disabled={!glProjectPath.trim() || saveGitLab.isPending}
                onClick={() => saveGitLab.mutate()}
              >
                <Trans>保存 GitLab 配置</Trans>
              </Button>
            </section>

            <section className="rk-surface-card space-y-3 p-4">
              <h2 className="text-body-sm font-semibold">
                <Trans>已配置的 GitLab 同步连接</Trans>
              </h2>
              {gitlabQuery.isPending ? (
                <Spinner />
              ) : (gitlabQuery.data?.connections.length ?? 0) === 0 ? (
                <p className="text-caption text-muted-foreground">
                  <Trans>暂未配置 GitLab 连接，请在左侧填写项目路径与 Token。</Trans>
                </p>
              ) : (
                <div className="space-y-3">
                  {gitlabQuery.data?.connections.map((conn) => (
                    <div key={conn.id} className="rounded-lg border border-border p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-body-sm font-medium">{conn.name}</p>
                          <p className="font-mono text-caption text-muted-foreground">
                            {conn.baseUrl}/{conn.projectPath}
                          </p>
                        </div>
                        <Badge variant="secondary">{conn.direction}</Badge>
                      </div>
                      {conn.lastSyncSummary ? (
                        <p className="text-caption text-muted-foreground">{conn.lastSyncSummary}</p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={testGitLab.isPending}
                          onClick={() => testGitLab.mutate(conn.id)}
                        >
                          <CheckCircle2 className="mr-1 size-3.5" />
                          <Trans>测试连接</Trans>
                        </Button>
                        <Button
                          size="sm"
                          disabled={syncGitLab.isPending}
                          onClick={() => syncGitLab.mutate(conn.id)}
                        >
                          <RefreshCw className="mr-1 size-3.5" />
                          <Trans>立即双向同步</Trans>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => removeGitLab.mutate(conn.id)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <section className="rk-surface-card space-y-3 p-4">
              <h2 className="text-body-sm font-semibold">
                <Trans>新增消息渠道接入（企微 / 钉钉 / 微信 / QQ）</Trans>
              </h2>
              <div className="rk-pill-group">
                {(["wecom", "dingtalk", "wechat", "qq"] as const).map((key) => (
                  <button
                    key={key}
                    type="button"
                    className="rk-pill"
                    data-active={imProvider === key || undefined}
                    onClick={() => setImProvider(key)}
                  >
                    {IM_PROVIDER_META[key].label}
                  </button>
                ))}
              </div>
              <p className="text-caption text-muted-foreground">
                {IM_PROVIDER_META[imProvider].hint}
              </p>
              <Field>
                <FieldLabel><Trans>渠道名称</Trans></FieldLabel>
                <Input value={imName} onChange={(e) => setImName(e.target.value)} />
              </Field>
              {imProvider === "wecom" || imProvider === "dingtalk" ? (
                <Field>
                  <FieldLabel><Trans>群机器人 Webhook URL</Trans></FieldLabel>
                  <Input
                    value={imWebhookUrl}
                    onChange={(e) => setImWebhookUrl(e.target.value)}
                    placeholder={
                      imProvider === "wecom"
                        ? "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
                        : "https://oapi.dingtalk.com/robot/send?access_token=..."
                    }
                  />
                </Field>
              ) : null}
              {imProvider === "wecom" ? (
                <div className="grid grid-cols-2 gap-2">
                  <Field>
                    <FieldLabel>CorpID</FieldLabel>
                    <Input value={imCorpId} onChange={(e) => setImCorpId(e.target.value)} />
                  </Field>
                  <Field>
                    <FieldLabel>AgentID</FieldLabel>
                    <Input value={imAgentId} onChange={(e) => setImAgentId(e.target.value)} />
                  </Field>
                </div>
              ) : (
                <Field>
                  <FieldLabel>AppID / AppKey</FieldLabel>
                  <Input value={imAppId} onChange={(e) => setImAppId(e.target.value)} />
                </Field>
              )}
              <Field>
                <FieldLabel><Trans>Secret / 加签密钥</Trans></FieldLabel>
                <Input
                  type="password"
                  value={imSecret}
                  onChange={(e) => setImSecret(e.target.value)}
                />
              </Field>
              <Button disabled={!imName.trim() || saveIm.isPending} onClick={() => saveIm.mutate()}>
                <Trans>保存渠道接入</Trans>
              </Button>
            </section>

            <section className="rk-surface-card space-y-3 p-4">
              <h2 className="text-body-sm font-semibold">
                <Trans>已接入的 IM 渠道</Trans>
              </h2>
              {imQuery.isPending ? (
                <Spinner />
              ) : (imQuery.data?.length ?? 0) === 0 ? (
                <p className="text-caption text-muted-foreground">
                  <Trans>暂未接入企业微信、钉钉、微信或 QQ 渠道。</Trans>
                </p>
              ) : (
                <div className="space-y-3">
                  {imQuery.data?.map((ch) => (
                    <div key={ch.id} className="rounded-lg border border-border p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div>
                          <p className="text-body-sm font-medium">{ch.name}</p>
                          <p className="text-caption text-muted-foreground">
                            {IM_PROVIDER_META[ch.provider].label} · 状态：{ch.lastStatus}
                          </p>
                        </div>
                        <Badge variant={ch.lastStatus === "connected" ? "default" : "secondary"}>
                          {ch.lastStatus}
                        </Badge>
                      </div>
                      {ch.lastError ? (
                        <p className="text-caption text-destructive">{ch.lastError}</p>
                      ) : null}
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={testIm.isPending}
                          onClick={() => testIm.mutate(ch.id)}
                        >
                          <Send className="mr-1 size-3.5" />
                          <Trans>发送测试消息</Trans>
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => removeIm.mutate(ch.id)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
