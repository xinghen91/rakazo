import { Trans, useLingui } from "@lingui/react/macro";
import type { SaveGitSettingsInput } from "@rakazo/contracts";
import {
  Button,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { GitBranch, Plus, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  SETTINGS_CONTENT_WIDTH,
  SettingsGroup,
  SettingsRow,
  SettingsSwitchRow,
} from "../../../components/settings/SettingsRows";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { SpaceRpcProvider } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";

const ORG_GIT_SCOPE_VALUE = "__organization__";

/**
 * Git commit authors for the organization, a Space or an Agent, plus the repositories
 * each may read and write.
 */
export function GitSettingsPage({ fixedSpaceId }: { fixedSpaceId?: string } = {}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const navigation = useQuery({ ...queries.spaces.list.queryOptions(), enabled: !fixedSpaceId });
  const [selected, setSelected] = useState<string>();
  const ownerId = fixedSpaceId ?? selected;
  const user = useQueryUserId();
  const spaces = navigation.data?.spaces ?? [];
  const scope = ownerId ?? navigation.data?.current.id;
  const available = fixedSpaceId || (!navigation.error && spaces.some(({ id }) => id === scope));
  return (
    <div className={`${fixedSpaceId ? "" : "mx-auto "}space-y-6 ${SETTINGS_CONTENT_WIDTH}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SectionHeading as="h2" variant="heading">
          <Trans>Git 仓库与 Git 设置</Trans>
        </SectionHeading>
        {!fixedSpaceId ? (
          <OptionSelect
            aria-label={t`Git 设置范围`}
            className="max-w-60"
            value={available ? (selected ?? ORG_GIT_SCOPE_VALUE) : null}
            placeholder={t`空间不可用`}
            options={[
              { value: ORG_GIT_SCOPE_VALUE, label: t`组织` },
              ...spaces.map(({ id, name }) => ({ value: id, label: name })),
            ]}
            onValueChange={(value) =>
              setSelected(!value || value === ORG_GIT_SCOPE_VALUE ? undefined : value)
            }
          />
        ) : null}
      </div>
      {!fixedSpaceId && navigation.error ? (
        <Notice tone="error">{errorText(navigation.error)}</Notice>
      ) : null}
      {!fixedSpaceId && navigation.isPending ? <Spinner /> : null}
      {available ? (
        <SpaceRpcProvider key={JSON.stringify([user, scope, ownerId])} spaceId={scope}>
          <GitSettingsForm ownerId={ownerId} />
        </SpaceRpcProvider>
      ) : null}
    </div>
  );
}

function GitSettingsForm({ ownerId }: { ownerId?: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const ownerType = ownerId ? "space" : "organization";
  const [edits, setDraft] = useState<{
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
  const query = useQuery(
    queries.workspaceSettings.git.get.queryOptions({ input: { ownerType, ownerId } }),
  );
  const save = useSave({
    save: (input: SaveGitSettingsInput, rpc) => rpc.workspaceSettings.git.save(input),
    stale: [gitKey],
    onSaved: () => setDraft(null),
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

  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  if (query.isPending) return <Spinner />;
  const data = query.data;
  const canManage = data.canManage;
  const draft = edits ?? {
    committerName: data.committerName,
    committerEmail: data.committerEmail,
    useMachineGitConfig: data.useMachineGitConfig,
    coAuthoredByTrailer: data.coAuthoredByTrailer,
  };
  const dirty =
    draft.committerName !== data.committerName ||
    draft.committerEmail !== data.committerEmail ||
    draft.useMachineGitConfig !== data.useMachineGitConfig ||
    draft.coAuthoredByTrailer !== data.coAuthoredByTrailer;
  return (
    <>
      {!canManage ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>你只能查看此范围的 Git 设置。</Trans>
        </p>
      ) : null}
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      <SettingsGroup
        title={t`提交人`}
        action={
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
        <div className="flex flex-col gap-4 px-4 py-3">
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>提交人名称</Trans>
            </FieldLabel>
            <Input
              name="committerName"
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
        </div>
        <SettingsSwitchRow
          label={<Trans>读取所在机器的 Git 配置</Trans>}
          description={<Trans>未填写提交人时，使用执行任务的机器上的 Git 配置。</Trans>}
          checked={draft.useMachineGitConfig}
          disabled={!canManage || save.pending}
          onCheckedChange={(useMachineGitConfig) => setDraft({ ...draft, useMachineGitConfig })}
        />
        <SettingsSwitchRow
          label={<Trans>添加 Co-authored-by 尾注</Trans>}
          description={<Trans>在提交消息末尾记录参与协作的 Agent。</Trans>}
          checked={draft.coAuthoredByTrailer}
          disabled={!canManage || save.pending}
          onCheckedChange={(coAuthoredByTrailer) => setDraft({ ...draft, coAuthoredByTrailer })}
        />
      </SettingsGroup>
      {addRepo.error ? <Notice tone="error">{errorText(addRepo.error)}</Notice> : null}
      {removeRepo.error ? <Notice tone="error">{errorText(removeRepo.error)}</Notice> : null}
      <SettingsGroup
        title={t`Git 仓库`}
        action={
          canManage && !addingRepo ? (
            <Button variant="secondary" onClick={() => setAddingRepo(true)}>
              <Plus data-icon="inline-start" />
              <Trans>添加 Git 仓库</Trans>
            </Button>
          ) : null
        }
      >
        {canManage && addingRepo ? (
          <div className="flex flex-col gap-4 px-4 py-3">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={repoNameId}>
                  <Trans>名称</Trans>
                </FieldLabel>
                <Input
                  name="repositoryName"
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
                  name="repositoryUrl"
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
        {data.repositories.map((repository) => (
          <SettingsRow
            key={repository.id}
            label={
              <span className="flex items-center gap-2">
                <GitBranch aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{repository.name}</span>
              </span>
            }
            description={<span className="block truncate">{repository.url}</span>}
            control={
              <>
                <span className="truncate text-body-sm text-muted-foreground">
                  {repository.defaultBranch}
                </span>
                {canManage ? (
                  <Button
                    variant="destructive-ghost"
                    size="icon"
                    aria-label={t`移除 ${repository.name}`}
                    disabled={removeRepo.pending}
                    onClick={() => removeRepo.run(repository.id)}
                  >
                    <Trash2 />
                  </Button>
                ) : null}
              </>
            }
          />
        ))}
        {!data.repositories.length && !(canManage && addingRepo) ? (
          <SettingsRow label={t`还没有 Git 仓库。`} />
        ) : null}
      </SettingsGroup>
    </>
  );
}
