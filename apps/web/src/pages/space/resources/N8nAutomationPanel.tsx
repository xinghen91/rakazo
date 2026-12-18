import { Trans, useLingui } from "@lingui/react/macro";
import type { N8nConnection, N8nTrigger, N8nWorkflow } from "@rakazo/contracts";
import {
  Button,
  Input,
  SectionHeading,
  Spinner,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Play, RefreshCw, Trash2, Unplug, Workflow } from "lucide-react";
import { N8N_EDITOR_PATH, n8nEditorUrl } from "../../../lib/n8n-editor";
import { useState } from "react";
import { Notice } from "../../../components/Notice";
import { useQueryUserId } from "../../../lib/query/query";
import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId, useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";
import { useEventListener } from "../../../lib/use-event-listener";

const TRIGGERS: { value: N8nTrigger; label: string; hint: string }[] = [
  { value: "manual", label: "手动执行", hint: "在 Rakazo 点击「立即执行」，或由绑定的智能体触发" },
  { value: "webhook", label: "Webhook", hint: "调用 n8n 中该流程的 Webhook 地址（流程需已激活）" },
  { value: "schedule", label: "定时", hint: "调度由 n8n 的 Schedule Trigger 负责，Rakazo 只记录手动触发" },
];

export function N8nAutomationPanel() {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const [selected, setSelected] = useState(selectedSpaceId);
  const listener = bound === undefined ? window : null;
  const refresh = () => setSelected(selectedSpaceId());
  useEventListener<EventTarget, string>(listener, SPACE_SELECTED_EVENT, refresh);
  useEventListener(listener, "storage", refresh);
  const target = bound === undefined ? selected : bound;

  return (
    <SpaceRpcProvider spaceId={target} key={JSON.stringify([user, target ?? ""])}>
      <N8nWorkbench />
    </SpaceRpcProvider>
  );
}

function N8nWorkbench() {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [editorSrc, setEditorSrc] = useState<string | null>(null);
  const [payload, setPayload] = useState("{}");
  const [busy, setBusy] = useState<string | null>(null);
  const [editor, setEditor] = useState<Partial<N8nWorkflow> | "new" | null>(null);
  const [tab, setTab] = useState("list");
  const [editingWorkflowId, setEditingWorkflowId] = useState<string | null>(null);

  const connectionQuery = useQuery({
    queryKey: ["space-rpc", "n8n", "connection"],
    queryFn: () => rpc.n8n.get(),
  });
  const workflowsQuery = useQuery({
    queryKey: ["space-rpc", "n8n", "workflows"],
    queryFn: () => rpc.n8n.listWorkflows(),
  });
  const runsQuery = useQuery({
    queryKey: ["space-rpc", "n8n", "runs"],
    queryFn: () => rpc.n8n.listRuns({ limit: 30 }),
  });
  const botsQuery = useQuery({
    queryKey: ["space-rpc", "n8n", "bots"],
    queryFn: () => rpc.bots.list(),
  });
  const remoteQuery = useQuery({
    queryKey: ["space-rpc", "n8n", "remote"],
    queryFn: () => rpc.n8n.listRemoteWorkflows(),
    enabled: connectionQuery.data !== null && connectionQuery.data !== undefined,
    retry: false,
  });

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["space-rpc", "n8n"] });

  const run = async (key: string, action: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    try {
      await action();
      await invalidate();
      if (done) toast.success(done);
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setBusy(null);
    }
  };

  const connection = connectionQuery.data ?? null;
  const workflows = workflowsQuery.data ?? [];
  const runs = runsQuery.data ?? [];
  const bots = botsQuery.data ?? [];
  const importedIds = new Set(workflows.map((item) => item.workflowId));

  if (connectionQuery.isPending) return <Spinner aria-label={t`正在读取 n8n 配置`} />;

  const remote = remoteQuery.data ?? [];
  const remoteById = new Map(remote.map((item) => [item.id, item]));
  const editorTarget = n8nEditorUrl(editingWorkflowId);
  const openEditor = (workflowId?: string) => {
    setEditingWorkflowId(workflowId ?? null);
    setTab("editor");
    void openSignedEditor(n8nEditorUrl(workflowId));
  };
  /** Points the frame at the sign-in hop, which exchanges a one-time token for n8n's cookie. */
  const openSignedEditor = async (next: string) => {
    if (!connection?.loginEmail) {
      setEditorSrc(next);
      return;
    }
    try {
      const { token } = await rpc.n8n.createEditorToken();
      setEditorSrc(`${N8N_EDITOR_PATH}/rakazo-login?token=${encodeURIComponent(token)}&next=${encodeURIComponent(next)}`);
    } catch (error) {
      toast.error(errorText(error));
      setEditorSrc(next);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-4">
      <div className="flex shrink-0 items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold">
            <Trans>n8n 流程自动化</Trans>
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            <Trans>
              流程清单与流程设计直接使用 n8n 原生编辑器；在 Rakazo 中配置触发方式、绑定智能体并执行。
            </Trans>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {connection?.status === "ok" ? (
            <span className="text-success inline-flex items-center gap-1 text-xs">
              <span className="inline-block size-2 rounded-full bg-success" />
              <Trans>n8n 已连接</Trans>
            </span>
          ) : connection?.status === "error" ? (
            <span className="text-destructive inline-flex items-center gap-1 text-xs">
              <span className="inline-block size-2 rounded-full bg-destructive" />
              <Trans>n8n 连接异常</Trans>
            </span>
          ) : null}
          <a href={N8N_EDITOR_PATH} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs">
            <ExternalLink className="size-3.5" />
            <Trans>新窗口打开 n8n</Trans>
          </a>
        </div>
      </div>

      {connectionQuery.isError ? (
        <Notice tone="error">
          <Trans>无法读取 n8n 配置：{errorText(connectionQuery.error)}</Trans>
        </Notice>
      ) : null}
      {!connection ? (
        <Notice tone="warning">
          <Trans>尚未配置 n8n 连接，请先在「触发配置」中填写 n8n 地址与 API Key。</Trans>
        </Notice>
      ) : null}

      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value === "editor" && editorSrc === null) void openSignedEditor(editorTarget);
        }}
        className="flex min-h-0 flex-1 flex-col gap-3"
      >
        <TabsList>
          <TabsTrigger value="list">
            <Trans>流程清单</Trans>
          </TabsTrigger>
          <TabsTrigger value="editor">
            <Trans>流程设计</Trans>
          </TabsTrigger>
          <TabsTrigger value="trigger">
            <Trans>触发配置</Trans>
          </TabsTrigger>
          <TabsTrigger value="runs">
            <Trans>执行记录</Trans>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="min-h-0 flex-1 overflow-auto">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="text-muted-foreground text-sm">
              {remoteQuery.isPending ? <Trans>正在从 n8n 读取流程…</Trans> : <Trans>共 {remote.length} 个流程</Trans>}
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={busy !== null || !connection} onClick={() => void run("remote", () => remoteQuery.refetch())}>
                {busy === "remote" ? <Spinner className="size-3.5" /> : <RefreshCw className="size-3.5" />}
                <Trans>刷新</Trans>
              </Button>
              <Button size="sm" disabled={!connection} onClick={() => openEditor()}>
                <Trans>新建流程</Trans>
              </Button>
            </div>
          </div>
          {remoteQuery.isError ? <Notice tone="error">{errorText(remoteQuery.error)}</Notice> : null}
          {remote.length === 0 && !remoteQuery.isPending && !remoteQuery.isError ? (
            <div className="text-muted-foreground rounded-lg border border-dashed p-8 text-center text-sm">
              <Trans>n8n 中还没有流程。点击「新建流程」在 n8n 编辑器中创建。</Trans>
            </div>
          ) : null}
          <ul className="divide-y rounded-lg border">
            {remote.map((item) => {
              const bound = workflows.find((workflow) => workflow.workflowId === item.id);
              return (
                <li key={item.id} className="flex flex-col gap-2 px-3 py-2.5">
                  <div className="flex items-center justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => openEditor(item.id)}
                      className="hover:text-primary min-w-0 truncate text-left text-sm font-medium"
                      title={t`在 n8n 编辑器中打开`}
                    >
                      {item.name}
                    </button>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className={`rounded px-1.5 py-0.5 text-xs ${item.active ? "bg-success/15 text-success" : "bg-muted text-muted-foreground"}`}>
                        {item.active ? <Trans>已激活</Trans> : <Trans>未激活</Trans>}
                      </span>
                      {bound ? (
                        <span className="bg-primary/10 text-primary rounded px-1.5 py-0.5 text-xs">
                          {TRIGGERS.find((trigger) => trigger.value === bound.trigger)?.label}
                        </span>
                      ) : (
                        <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs">
                          <Trans>未配置触发</Trans>
                        </span>
                      )}
                      <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => openEditor(item.id)}>
                        <Trans>设计</Trans>
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null || !connection}
                        onClick={() =>
                          void run(
                            "import",
                            async () => {
                              await rpc.n8n.saveWorkflow({
                                id: bound?.id,
                                workflowId: item.id,
                                name: item.name,
                                ...(bound
                                  ? { description: bound.description, trigger: bound.trigger, botId: bound.botId, enabled: bound.enabled, webhookPath: bound.webhookPath }
                                  : {}),
                              });
                              setTab("trigger");
                            },
                            t`已加入触发配置`,
                          )
                        }
                      >
                        {bound ? <Trans>触发配置</Trans> : <Trans>配置触发</Trans>}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null || !bound?.enabled}
                        onClick={() => {
                          let parsed: Record<string, unknown> | undefined;
                          if (payload.trim()) {
                            try {
                              parsed = JSON.parse(payload) as Record<string, unknown>;
                            } catch {
                              toast.error(t`入参不是合法 JSON`);
                              return;
                            }
                          }
                          void run(
                            `run-${item.id}`,
                            () => rpc.n8n.trigger({ workflowId: bound!.id, ...(parsed ? { payload: parsed } : {}) }),
                            t`已触发`,
                          );
                        }}
                      >
                        <Play className="size-3.5" />
                        <Trans>执行</Trans>
                      </Button>
                    </div>
                  </div>
                  <div className="text-muted-foreground truncate font-mono text-xs">{item.id}</div>
                </li>
              );
            })}
          </ul>
        </TabsContent>

        <TabsContent value="editor" className="min-h-0 flex-1">
          {!connection ? (
            <Notice tone="warning">
              <Trans>请先在「触发配置」中连接 n8n。</Trans>
            </Notice>
          ) : (
            <div className="border-border flex h-full min-h-[560px] flex-col overflow-hidden rounded-lg border">
              <div className="bg-muted/40 flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs">
                <span className="truncate font-mono">{editingWorkflowId ? remoteById.get(editingWorkflowId)?.name ?? editingWorkflowId : t`新建流程`}</span>
                <a href={editorTarget} target="_blank" rel="noreferrer" className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
                  <ExternalLink className="size-3" />
                  <Trans>新窗口</Trans>
                </a>
              </div>
              <iframe
                key={editorSrc ?? editorTarget}
                title={t`n8n 流程编辑器`}
                src={editorSrc ?? editorTarget}
                className="min-h-0 w-full flex-1 border-0 bg-white"
                allow="clipboard-write"
              />
            </div>
          )}
        </TabsContent>

        <TabsContent value="trigger" className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-3xl space-y-6">
            <section className="rounded-lg border p-4">
              <SectionHeading>
                <Trans>连接配置</Trans>
              </SectionHeading>
              <p className="text-muted-foreground mb-3 mt-1 text-xs">
                <Trans>
                  在 n8n「设置 → n8n API」创建 API Key。内网或本机地址需服务端开启 MCP_ALLOW_PRIVATE_ENDPOINT。
                </Trans>
              </p>
              <div className="space-y-3">
                <Field label={t`n8n 地址`}>
                  <Input
                    value={baseUrl || connection?.baseUrl || ""}
                    onChange={(event) => setBaseUrl(event.target.value)}
                    placeholder="https://n8n.example.com"
                    disabled={busy !== null}
                  />
                </Field>
                <Field label={t`API Key`}>
                  <Input
                    type="password"
                    value={apiKey}
                    onChange={(event) => setApiKey(event.target.value)}
                    placeholder={connection?.hasApiKey ? "已保存，留空则保持不变" : "n8n_api_xxx"}
                    autoComplete="off"
                    disabled={busy !== null}
                  />
                </Field>
                {connection?.status === "ok" ? (
                  <Notice tone="success">
                    <Trans>连接正常</Trans>
                    {connection.checkedAt ? <span className="text-muted-foreground ml-2 text-xs">{connection.checkedAt}</span> : null}
                  </Notice>
                ) : connection?.status === "error" ? (
                  <Notice tone="error">{connection.message}</Notice>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(
                        "save",
                        async () =>
                          rpc.n8n.saveConnection({
                            baseUrl: (baseUrl || connection?.baseUrl || "").trim(),
                            ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
                          }),
                        t`连接已保存`,
                      )
                    }
                  >
                    <Trans>保存连接</Trans>
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy !== null || !connection} onClick={() => void run("test", () => rpc.n8n.testConnection())}>
                    {busy === "test" ? <Spinner className="size-3.5" /> : null}
                    <Trans>测试连接</Trans>
                  </Button>
                  {connection ? (
                    <Button
                      size="sm"
                      variant="destructive-secondary"
                      disabled={busy !== null}
                      onClick={() => {
                        if (!window.confirm(t`移除 n8n 连接？已导入的流程会保留，但无法再执行。`)) return;
                        void run("remove", () => rpc.n8n.removeConnection(), t`连接已移除`);
                      }}
                    >
                      <Unplug className="size-3.5" />
                      <Trans>移除</Trans>
                    </Button>
                  ) : null}
                </div>
              </div>
            </section>

            <section className="rounded-lg border p-4">
              <SectionHeading>
                <Trans>编辑器登录账号</Trans>
              </SectionHeading>
              <p className="text-muted-foreground mb-3 mt-1 text-xs">
                <Trans>用于在「流程设计」中自动登录 n8n 编辑器（n8n「设置 → 用户」中的账号）。密码加密保存。</Trans>
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t`邮箱`}>
                  <Input
                    type="email"
                    value={loginEmail || connection?.loginEmail || ""}
                    onChange={(event) => setLoginEmail(event.target.value)}
                    placeholder="admin@n8n.local"
                    disabled={busy !== null}
                  />
                </Field>
                <Field label={t`密码`}>
                  <Input
                    type="password"
                    value={loginPassword}
                    onChange={(event) => setLoginPassword(event.target.value)}
                    placeholder={connection?.loginEmail ? "已保存，留空则保持不变" : "n8n 登录密码"}
                    autoComplete="off"
                    disabled={busy !== null}
                  />
                </Field>
              </div>
              {connection?.loginStatus === "ok" ? (
                <Notice tone="success" className="mt-3">
                  <Trans>编辑器可自动登录</Trans>
                </Notice>
              ) : connection?.loginStatus === "error" ? (
                <Notice tone="error" className="mt-3">{connection.loginMessage}</Notice>
              ) : null}
              <div className="mt-3">
                <Button
                  size="sm"
                  disabled={busy !== null || !connection || !(loginEmail || connection?.loginEmail) || !(loginPassword || connection?.loginEmail)}
                  onClick={() =>
                    void run(
                      "login",
                      () =>
                        rpc.n8n.saveLogin({
                          email: (loginEmail || connection?.loginEmail || "").trim(),
                          ...(loginPassword ? { password: loginPassword } : {}),
                        }),
                      t`登录账号已保存`,
                    )
                  }
                >
                  <Trans>保存并验证登录</Trans>
                </Button>
              </div>
            </section>

            <section className="rounded-lg border p-4">
              <div className="mb-1 flex items-center justify-between gap-3">
                <SectionHeading>
                  <Trans>流程触发配置</Trans>
                </SectionHeading>
                <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setEditor("new")}>
                  <Trans>手动添加</Trans>
                </Button>
              </div>
              <p className="text-muted-foreground mb-3 text-xs">
                <Trans>设置每个流程在 Rakazo 中的触发方式并绑定智能体；流程内容本身在「流程设计」中用 n8n 编辑。</Trans>
              </p>
              {editor ? (
                <WorkflowEditor
                  value={editor === "new" ? undefined : editor}
                  bots={bots}
                  busy={busy !== null}
                  onCancel={() => setEditor(null)}
                  onSubmit={(input) =>
                    run(
                      "workflow",
                      async () => {
                        await rpc.n8n.saveWorkflow(input);
                        setEditor(null);
                      },
                      t`流程已保存`,
                    )
                  }
                />
              ) : null}
              {workflowsQuery.isPending ? <Spinner aria-label={t`正在读取流程`} /> : null}
              {workflows.length === 0 && !editor ? (
                <p className="text-muted-foreground text-sm">
                  <Trans>还没有配置任何流程。到「流程清单」中点击「配置触发」。</Trans>
                </p>
              ) : (
                <ul className="divide-y">
                  {workflows.map((item) => {
                    const remoteItem = remoteById.get(item.workflowId);
                    return (
                      <li key={item.id} className="py-3 first:pt-0 last:pb-0">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <button type="button" onClick={() => openEditor(item.workflowId)} className="hover:text-primary truncate text-left font-medium">
                                {remoteItem?.name ?? item.name}
                              </button>
                              <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs">
                                {TRIGGERS.find((trigger) => trigger.value === item.trigger)?.label}
                              </span>
                              {!item.enabled ? (
                                <span className="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-xs">
                                  <Trans>已停用</Trans>
                                </span>
                              ) : null}
                              {remoteItem && !remoteItem.active && item.trigger !== "manual" ? (
                                <span className="bg-warning/15 text-warning rounded px-1.5 py-0.5 text-xs">
                                  <Trans>n8n 中未激活</Trans>
                                </span>
                              ) : null}
                            </div>
                            <div className="text-muted-foreground mt-1 truncate text-xs">
                              {item.description || item.workflowId}
                              {item.botId ? ` · ${bots.find((bot) => bot.id === item.botId)?.name ?? t`智能体`}` : ""}
                              {item.webhookPath ? ` · ${item.webhookPath}` : ""}
                            </div>
                            {item.lastRunAt ? (
                              <div className="text-muted-foreground mt-1 text-xs">
                                <Trans>上次执行 {item.lastRunAt}</Trans>
                                {item.lastStatus === "failed" ? <span className="text-destructive ml-2">{item.lastMessage}</span> : null}
                              </div>
                            ) : null}
                          </div>
                          <div className="flex shrink-0 gap-1">
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={t`执行`}
                              disabled={busy !== null || !item.enabled}
                              onClick={() => {
                                let parsed: Record<string, unknown> | undefined;
                                if (payload.trim()) {
                                  try {
                                    parsed = JSON.parse(payload) as Record<string, unknown>;
                                  } catch {
                                    toast.error(t`入参不是合法 JSON`);
                                    return;
                                  }
                                }
                                void run(
                                  `run-${item.id}`,
                                  () => rpc.n8n.trigger({ workflowId: item.id, ...(parsed ? { payload: parsed } : {}) }),
                                  t`已触发`,
                                );
                              }}
                            >
                              <Play className="size-4" />
                            </Button>
                            <Button size="icon-sm" variant="ghost" aria-label={t`编辑`} disabled={busy !== null} onClick={() => setEditor(item)}>
                              <Trans>编辑</Trans>
                            </Button>
                            <Button
                              size="icon-sm"
                              variant="ghost"
                              aria-label={t`删除`}
                              disabled={busy !== null}
                              onClick={() => {
                                if (!window.confirm(t`删除流程「{item.name}」的触发配置？n8n 中的流程不受影响。`)) return;
                                void run("delete", () => rpc.n8n.removeWorkflow({ id: item.id }), t`已删除`);
                              }}
                            >
                              <Trash2 className="size-4" />
                            </Button>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section className="rounded-lg border p-4">
              <SectionHeading>
                <Trans>执行入参（可选，JSON）</Trans>
              </SectionHeading>
              <Textarea
                className="mt-2 font-mono text-xs"
                rows={3}
                value={payload}
                onChange={(event) => setPayload(event.target.value)}
                placeholder='{"ticketId":"RAK-1","action":"sync"}'
              />
            </section>
          </div>
        </TabsContent>

        <TabsContent value="runs" className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto max-w-3xl rounded-lg border p-4">
            <SectionHeading>
              <Trans>执行记录</Trans>
            </SectionHeading>
            {runsQuery.isPending ? <Spinner aria-label={t`正在读取记录`} /> : null}
            {runs.length === 0 ? (
              <p className="text-muted-foreground mt-2 text-sm">
                <Trans>还没有执行记录。</Trans>
              </p>
            ) : (
              <ul className="mt-2 divide-y">
                {runs.map((item) => (
                  <li key={item.id} className="py-2 text-sm first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`inline-block size-2 rounded-full ${item.status === "succeeded" ? "bg-success" : item.status === "failed" ? "bg-destructive" : "bg-warning"}`} />
                      <span className="font-medium">{item.workflowName ?? item.workflowId}</span>
                      <span className="text-muted-foreground text-xs">{item.createdAt}</span>
                      {item.runId ? <span className="text-muted-foreground font-mono text-xs">{item.runId}</span> : null}
                    </div>
                    {item.message ? <div className="text-muted-foreground mt-0.5 text-xs">{item.message}</div> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-sm font-medium">{label}</span>
      {children}
    </label>
  );
}

function WorkflowEditor({
  value,
  bots,
  busy,
  onCancel,
  onSubmit,
}: {
  value?: Partial<N8nWorkflow>;
  bots: { id: string; name: string }[];
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: {
    id?: string;
    workflowId: string;
    name: string;
    description: string;
    trigger: N8nTrigger;
    botId: string | null;
    enabled: boolean;
    webhookPath: string | null;
  }) => void;
}) {
  const { t } = useLingui();
  const [workflowId, setWorkflowId] = useState(value?.workflowId ?? "");
  const [name, setName] = useState(value?.name ?? "");
  const [description, setDescription] = useState(value?.description ?? "");
  const [trigger, setTrigger] = useState<N8nTrigger>(value?.trigger ?? "manual");
  const [botId, setBotId] = useState(value?.botId ?? "");
  const [webhookPath, setWebhookPath] = useState(value?.webhookPath ?? "");
  const [enabled, setEnabled] = useState(value?.enabled ?? true);

  return (
    <div className="mb-4 space-y-3 rounded-md border bg-muted/20 p-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t`名称`}>
          <Input value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
        </Field>
        <Field label={t`n8n 流程 ID`}>
          <Input value={workflowId} onChange={(event) => setWorkflowId(event.target.value)} disabled={busy} />
        </Field>
      </div>
      <Field label={t`说明`}>
        <Textarea rows={2} value={description} onChange={(event) => setDescription(event.target.value)} disabled={busy} />
      </Field>
      <Field label={t`触发方式`}>
        <select
          className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
          value={trigger}
          onChange={(event) => setTrigger(event.target.value as N8nTrigger)}
          disabled={busy}
        >
          {TRIGGERS.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground block text-xs">
          {TRIGGERS.find((item) => item.value === trigger)?.hint}
        </span>
      </Field>
      {trigger === "webhook" ? (
        <Field label={t`Webhook 路径`}>
          <Input
            value={webhookPath}
            onChange={(event) => setWebhookPath(event.target.value)}
            placeholder="/webhook/xxxx"
            disabled={busy}
          />
        </Field>
      ) : null}
      <Field label={t`绑定智能体`}>
        <select
          className="border-input bg-background h-9 w-full rounded-md border px-3 text-sm"
          value={botId}
          onChange={(event) => setBotId(event.target.value)}
          disabled={busy}
        >
          <option value="">{t`不绑定`}</option>
          {bots.map((bot) => (
            <option key={bot.id} value={bot.id}>
              {bot.name}
            </option>
          ))}
        </select>
        <span className="text-muted-foreground block text-xs">
          <Trans>绑定后，智能体在任务中可以触发该流程（工具接入开发中）。</Trans>
        </span>
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} disabled={busy} />
        <Trans>启用</Trans>
      </label>
      <div className="flex gap-2">
        <Button
          size="sm"
          disabled={busy || !workflowId.trim() || !name.trim()}
          onClick={() =>
            onSubmit({
              id: value?.id,
              workflowId: workflowId.trim(),
              name: name.trim(),
              description,
              trigger,
              botId: botId || null,
              enabled,
              webhookPath: trigger === "webhook" ? webhookPath.trim() || null : null,
            })
          }
        >
          <Trans>保存</Trans>
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel} disabled={busy}>
          <Trans>取消</Trans>
        </Button>
      </div>
    </div>
  );
}
