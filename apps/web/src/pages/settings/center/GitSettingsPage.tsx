import { Trans, useLingui } from "@lingui/react/macro";
import type { GitOwnerType } from "@rakazo/contracts";
import { Button, Field, FieldLabel, Input, Switch } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { GitBranch, Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { ReadOnlyNotice, SettingsCardBlock, SettingsSection } from "./SettingsSection";

/**
 * Git commit authors for the organization, a Space or an Agent, plus the repositories
 * each may read and write.
 */
export function GitSettingsPage({ fixedSpaceId }: { fixedSpaceId?: string } = {}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const [ownerType, setOwnerType] = useState<GitOwnerType>(fixedSpaceId ? "space" : "organization");
  const [ownerId, setOwnerId] = useState<string | undefined>(fixedSpaceId);

  useEffect(() => {
    if (fixedSpaceId) {
      setOwnerType("space");
      setOwnerId(fixedSpaceId);
    }
  }, [fixedSpaceId]);
  const [draft, setDraft] = useState<{
    committerName: string;
    committerEmail: string;
    useMachineGitConfig: boolean;
    coAuthoredByTrailer: boolean;
  } | null>(null);
  const [repoDraft, setRepoDraft] = useState({
    name: "",
    url: "",
    description: "",
    defaultBranch: "main",
  });
  const [addingRepo, setAddingRepo] = useState(false);
  const nameId = useId();
  const emailId = useId();
  const repoNameId = useId();
  const repoUrlId = useId();
  const repoBranchId = useId();
  const repoDescriptionId = useId();

  const gitKey = queries.workspaceSettings.git.get.queryKey({
    input: { ownerType, ownerId },
  });
  const query = useQuery({
    ...queries.workspaceSettings.git.get.queryOptions({ input: { ownerType, ownerId } }),
    enabled: ownerType !== "bot" || Boolean(ownerId),
  });
  useEffect(() => {
    if (query.data) {
      setDraft({
        committerName: query.data.committerName,
        committerEmail: query.data.committerEmail,
        useMachineGitConfig: query.data.useMachineGitConfig,
        coAuthoredByTrailer: query.data.coAuthoredByTrailer,
      });
    }
  }, [query.data]);
  const save = useSave({
    save: (
      input: {
        ownerType: GitOwnerType;
        ownerId?: string;
        committerName: string;
        committerEmail: string;
        useMachineGitConfig: boolean;
        coAuthoredByTrailer: boolean;
      },
      rpc,
    ) => rpc.workspaceSettings.git.save(input),
    stale: [gitKey],
    failed: t`Could not save Git settings.`,
  });
  const addRepo = useSave({
    save: (input: { name: string; url: string; description: string; defaultBranch: string }, rpc) =>
      rpc.workspaceSettings.git.addRepo({ ...input, ownerType, ownerId }),
    stale: [gitKey],
    onSaved: () => {
      setAddingRepo(false);
      setRepoDraft({ name: "", url: "", description: "", defaultBranch: "main" });
    },
    failed: t`Could not add the repository.`,
  });
  const removeRepo = useSave({
    save: (id: string, rpc) => rpc.workspaceSettings.git.removeRepo({ id }),
    stale: [gitKey],
    failed: t`Could not remove the repository.`,
  });

  if (query.isPending) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  const data = query.data;
  if (!draft) return null;
  const canManage = data.canManage;
  const dirty =
    draft.committerName !== data.committerName ||
    draft.committerEmail !== data.committerEmail ||
    draft.useMachineGitConfig !== data.useMachineGitConfig ||
    draft.coAuthoredByTrailer !== data.coAuthoredByTrailer;
  const ownerLabel =
    ownerType === "organization"
      ? t`组织`
      : ownerType === "space"
        ? (navigation.data?.spaces.find((space) => space.id === ownerId)?.name ?? t`空间`)
        : (ownerId ?? t`Agent`);
  return (
    <SettingsSection
      title={<Trans>Git 仓库与 Git 设置</Trans>}
      description={<Trans>设置提交人信息，并指定任务可以读写的仓库。</Trans>}
      actions={
        canManage ? (
          <Button
            disabled={!dirty || save.pending}
            onClick={() => save.run({ ...draft, ownerType, ownerId })}
          >
            {save.pending ? <Trans>保存中…</Trans> : <Trans>保存更改</Trans>}
          </Button>
        ) : null
      }
    >
      {!fixedSpaceId ? (
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-border p-0.5">
            {(["organization", "space"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={`rounded-md px-3 py-1.5 text-caption transition-colors ${
                  ownerType === value
                    ? "bg-primary/10 font-medium text-primary"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                onClick={() => {
                  setOwnerType(value);
                  setOwnerId(value === "space" ? navigation.data?.current.id : undefined);
                }}
              >
                {value === "organization" ? <Trans>组织</Trans> : <Trans>空间</Trans>}
              </button>
            ))}
          </div>
          {ownerType === "space" ? (
            <select
              aria-label={t`选择空间`}
              className="h-8 rounded-md border border-border bg-background px-2 text-caption"
              value={ownerId ?? ""}
              onChange={(event) => setOwnerId(event.target.value)}
            >
              {navigation.data?.spaces.map((space) => (
                <option key={space.id} value={space.id}>
                  {space.name}
                </option>
              ))}
            </select>
          ) : null}
          <span className="text-caption text-muted-foreground">{ownerLabel}</span>
        </div>
      ) : null}
      {!canManage ? (
        <ReadOnlyNotice>
          <Trans>只有组织所有者、管理员或空间所有者可以更改这些 Git 设置。</Trans>
        </ReadOnlyNotice>
      ) : null}
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      {addRepo.error ? <Notice tone="error">{errorText(addRepo.error)}</Notice> : null}
      <SettingsCardBlock
        title={<Trans>提交人</Trans>}
        description={<Trans>写入任务提交的作者信息。</Trans>}
      >
        <div className="flex flex-col gap-5">
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>提交人名称</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              value={draft.committerName}
              maxLength={120}
              disabled={!canManage || save.pending}
              onChange={(event) => setDraft({ ...draft, committerName: event.target.value })}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={emailId}>
              <Trans>提交人邮箱</Trans>
            </FieldLabel>
            <Input
              id={emailId}
              type="email"
              value={draft.committerEmail}
              maxLength={160}
              disabled={!canManage || save.pending}
              onChange={(event) => setDraft({ ...draft, committerEmail: event.target.value })}
            />
          </Field>
          <div className="flex flex-col gap-3 border-t border-border pt-4">
            <SwitchRow
              id="git-machine-config"
              label={<Trans>读取所在机器的 Git 配置</Trans>}
              description={<Trans>未填写提交人时，使用执行任务的机器上的 Git 配置。</Trans>}
              checked={draft.useMachineGitConfig}
              disabled={!canManage || save.pending}
              onChange={(useMachineGitConfig) => setDraft({ ...draft, useMachineGitConfig })}
            />
            <SwitchRow
              id="git-coauthor"
              label={<Trans>添加 Co-authored-by 尾注</Trans>}
              description={<Trans>在提交消息末尾记录参与协作的 Agent。</Trans>}
              checked={draft.coAuthoredByTrailer}
              disabled={!canManage || save.pending}
              onChange={(coAuthoredByTrailer) => setDraft({ ...draft, coAuthoredByTrailer })}
            />
          </div>
        </div>
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>Git 仓库</Trans>}
        description={t`${data.repositories.length} 个仓库`}
        actions={
          canManage ? (
            <Button variant="secondary" size="sm" onClick={() => setAddingRepo(true)}>
              <Plus data-icon="inline-start" />
              <Trans>添加 Git 仓库</Trans>
            </Button>
          ) : null
        }
      >
        {addingRepo ? (
          <div className="mb-4 flex flex-col gap-4 rounded-lg border border-border p-3">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={repoNameId}>
                  <Trans>名称</Trans>
                </FieldLabel>
                <Input
                  id={repoNameId}
                  value={repoDraft.name}
                  maxLength={120}
                  placeholder={t`例如 rakazo`}
                  onChange={(event) => setRepoDraft({ ...repoDraft, name: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={repoUrlId}>
                  <Trans>仓库地址</Trans>
                </FieldLabel>
                <Input
                  id={repoUrlId}
                  value={repoDraft.url}
                  placeholder="https://github.com/owner/repo.git"
                  onChange={(event) => setRepoDraft({ ...repoDraft, url: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={repoBranchId}>
                  <Trans>默认分支</Trans>
                </FieldLabel>
                <Input
                  id={repoBranchId}
                  value={repoDraft.defaultBranch}
                  maxLength={80}
                  onChange={(event) =>
                    setRepoDraft({ ...repoDraft, defaultBranch: event.target.value })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={repoDescriptionId}>
                  <Trans>描述</Trans>
                </FieldLabel>
                <Input
                  id={repoDescriptionId}
                  value={repoDraft.description}
                  maxLength={300}
                  onChange={(event) =>
                    setRepoDraft({ ...repoDraft, description: event.target.value })
                  }
                />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setAddingRepo(false)}>
                <Trans>取消</Trans>
              </Button>
              <Button
                disabled={
                  addRepo.pending ||
                  !repoDraft.name.trim() ||
                  !repoDraft.url.trim() ||
                  !repoDraft.defaultBranch.trim()
                }
                onClick={() =>
                  addRepo.run({
                    name: repoDraft.name.trim(),
                    url: repoDraft.url.trim(),
                    description: repoDraft.description.trim(),
                    defaultBranch: repoDraft.defaultBranch.trim(),
                  })
                }
              >
                <Trans>添加仓库</Trans>
              </Button>
            </div>
          </div>
        ) : null}
        <ul className="flex flex-col divide-y divide-border">
          {data.repositories.map((repository) => (
            <li key={repository.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <GitBranch className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium">{repository.name}</p>
                <p className="truncate text-caption text-muted-foreground">{repository.url}</p>
              </div>
              <span className="rounded-full border border-border px-2 py-0.5 text-caption text-muted-foreground">
                {repository.defaultBranch}
              </span>
              {canManage ? (
                <Button
                  variant="destructive-ghost"
                  size="icon-sm"
                  aria-label={t`移除 ${repository.name}`}
                  disabled={removeRepo.pending}
                  onClick={() => void removeRepo.run(repository.id)}
                >
                  <Trash2 />
                </Button>
              ) : null}
            </li>
          ))}
          {!data.repositories.length ? (
            <li className="flex flex-col items-center gap-1 py-6 text-center">
              <p className="text-caption text-muted-foreground">
                <Trans>还没有 Git 仓库。</Trans>
              </p>
              {canManage ? (
                <Button variant="link" size="sm" onClick={() => setAddingRepo(true)}>
                  <Trans>添加第一个仓库</Trans>
                </Button>
              ) : null}
            </li>
          ) : null}
        </ul>
      </SettingsCardBlock>
      <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
        <Trans>Agent 专用的仓库与提交人设置在 Agent 设置面板的 Git 分区中配置。</Trans>
      </p>
    </SettingsSection>
  );
}

function SwitchRow({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: ReactNode;
  description: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-body font-medium">
          {label}
        </label>
        <p className="mt-0.5 text-caption text-muted-foreground">{description}</p>
      </div>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}
