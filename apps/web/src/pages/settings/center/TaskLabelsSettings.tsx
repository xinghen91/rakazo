import { Trans, useLingui } from "@lingui/react/macro";
import type { SaveTaskLabelInput, TaskLabel } from "@rakazo/contracts";
import { Button, Field, FieldLabel, Input, OptionSelect } from "@rakazo/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2, X } from "lucide-react";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";
import { SettingsCardBlock, SettingsSection } from "./SettingsSection";

/** A label's color is user-chosen data stored as hex, not a UI theme token. */
const LABEL_COLORS: readonly string[] = [
  "3d5afe",
  "7c3aed",
  "0891b2",
  "16a34a",
  "ca8a04",
  "ea580c",
  "e11d48",
  "6b7280",
].map((hex) => `#${hex}`);

type Draft = SaveTaskLabelInput & { editing: boolean };

function emptyDraft(): Draft {
  return {
    editing: false,
    name: "",
    color: LABEL_COLORS[0] as string,
    description: "",
    spaceId: null,
    groupId: null,
  };
}

/** Organization and Space task labels, with optional groups and a color per label. */
export function TaskLabelsSettings() {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const _queryClient = useQueryClient();
  const navigation = useQuery(queries.spaces.list.queryOptions());
  const query = useQuery(queries.workspaceSettings.labels.list.queryOptions());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [filter, setFilter] = useState("");
  const [scope, setScope] = useState<"all" | "organization" | "space">("all");
  const [groupDraft, setGroupDraft] = useState("");
  const [groupEditingId, setGroupEditingId] = useState<string | null>(null);
  const nameId = useId();
  const groupId = useId();

  const labelsKey = queries.workspaceSettings.labels.list.queryKey();
  const save = useSave({
    save: (input: SaveTaskLabelInput, rpc) => rpc.workspaceSettings.labels.save(input),
    stale: [labelsKey],
    onSaved: () => setDraft(null),
    failed: t`Could not save the label.`,
  });
  const remove = useSave({
    save: (id: string, rpc) => rpc.workspaceSettings.labels.remove({ id }),
    stale: [labelsKey],
    failed: t`Could not delete the label.`,
  });
  const saveGroup = useSave({
    save: (input: { id?: string; name: string }, rpc) =>
      rpc.workspaceSettings.labels.saveGroup(input),
    stale: [labelsKey],
    onSaved: () => {
      setGroupDraft("");
      setGroupEditingId(null);
    },
    failed: t`Could not save the group.`,
  });
  const removeGroup = useSave({
    save: (id: string, rpc) => rpc.workspaceSettings.labels.removeGroup({ id }),
    stale: [labelsKey],
    failed: t`Could not delete the group.`,
  });

  if (query.isPending) return null;
  if (query.error) return <Notice tone="error">{errorText(query.error)}</Notice>;
  const data = query.data;
  const groups = data.groups;
  const labels = data.labels.filter((label) => {
    if (scope === "organization" && label.spaceId) return false;
    if (scope === "space" && !label.spaceId) return false;
    if (filter && !label.name.toLowerCase().includes(filter.toLowerCase())) return false;
    return true;
  });
  const spaceName = (id: string) =>
    navigation.data?.spaces.find((space) => space.id === id)?.name ?? id;
  const groupName = (id: string | null) => groups.find((group) => group.id === id)?.name;
  const canManage = data.canManage;
  const startNew = (groupIdValue: string | null = null) =>
    setDraft({ ...emptyDraft(), groupId: groupIdValue });
  const edit = (label: TaskLabel) =>
    setDraft({
      editing: true,
      id: label.id,
      name: label.name,
      color: label.color,
      description: label.description,
      spaceId: label.spaceId,
      groupId: label.groupId,
    });
  const submit = () => {
    if (!draft?.name.trim()) return;
    save.run({
      id: draft.id,
      name: draft.name.trim(),
      color: draft.color,
      description: draft.description.trim(),
      spaceId: draft.spaceId,
      groupId: draft.groupId,
    });
  };
  return (
    <SettingsSection
      title={<Trans>任务标签</Trans>}
      description={<Trans>用颜色和分组整理任务，可作用于整个组织或单个空间。</Trans>}
      actions={
        canManage ? (
          <Button onClick={() => startNew()}>
            <Plus data-icon="inline-start" />
            <Trans>新建标签</Trans>
          </Button>
        ) : null
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1 rounded-lg border border-border p-0.5">
          {(["all", "organization", "space"] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={`rounded-md px-3 py-1.5 text-caption transition-colors ${
                scope === value
                  ? "bg-primary/10 font-medium text-primary"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => setScope(value)}
            >
              {value === "all" ? (
                <Trans>全部</Trans>
              ) : value === "organization" ? (
                <Trans>组织</Trans>
              ) : (
                <Trans>空间</Trans>
              )}
            </button>
          ))}
        </div>
        <Input
          size="sm"
          className="w-48"
          placeholder={t`按名称筛选`}
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
      {remove.error ? <Notice tone="error">{errorText(remove.error)}</Notice> : null}
      {draft ? (
        <SettingsCardBlock
          title={draft.editing ? <Trans>编辑标签</Trans> : <Trans>新建标签</Trans>}
        >
          <div className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor={nameId}>
                  <Trans>名称</Trans>
                </FieldLabel>
                <Input
                  id={nameId}
                  value={draft.name}
                  maxLength={60}
                  autoFocus
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel>
                  <Trans>颜色</Trans>
                </FieldLabel>
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {LABEL_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      aria-label={color}
                      aria-pressed={draft.color === color}
                      className="flex size-7 items-center justify-center rounded-full border border-transparent transition-transform hover:scale-110 aria-pressed:border-foreground"
                      style={{ backgroundColor: color }}
                      onClick={() => setDraft({ ...draft, color })}
                    >
                      {draft.color === color ? <Check className="size-3.5 text-white" /> : null}
                    </button>
                  ))}
                </div>
              </Field>
            </div>
            <Field>
              <FieldLabel htmlFor={`${nameId}-description`}>
                <Trans>描述</Trans>
              </FieldLabel>
              <Input
                id={`${nameId}-description`}
                value={draft.description}
                maxLength={240}
                placeholder={t`这个标签用于什么？`}
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel>
                  <Trans>作用范围</Trans>
                </FieldLabel>
                <OptionSelect
                  value={draft.spaceId ? "space" : "organization"}
                  options={[
                    { value: "organization", label: t`整个组织` },
                    { value: "space", label: t`仅当前空间` },
                  ]}
                  onValueChange={(value) =>
                    setDraft({
                      ...draft,
                      spaceId: value === "space" ? (navigation.data?.current.id ?? null) : null,
                    })
                  }
                />
              </Field>
              <Field>
                <FieldLabel htmlFor={groupId}>
                  <Trans>分组</Trans>
                </FieldLabel>
                <OptionSelect
                  id={groupId}
                  value={draft.groupId ?? "none"}
                  options={[
                    { value: "none", label: t`不分组` },
                    ...groups.map((group) => ({ value: group.id, label: group.name })),
                  ]}
                  onValueChange={(value) =>
                    setDraft({ ...draft, groupId: value === "none" ? null : value })
                  }
                />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="ghost" onClick={() => setDraft(null)}>
                <Trans>取消</Trans>
              </Button>
              <Button disabled={save.pending || !draft.name.trim()} onClick={submit}>
                {save.pending ? <Trans>保存中…</Trans> : <Trans>保存标签</Trans>}
              </Button>
            </div>
          </div>
        </SettingsCardBlock>
      ) : null}
      <SettingsCardBlock title={<Trans>标签</Trans>} description={t`${labels.length} 个标签`}>
        <ul className="flex flex-col divide-y divide-border">
          {labels.map((label) => (
            <li key={label.id} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full"
                style={{ backgroundColor: label.color }}
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-body font-medium">{label.name}</p>
                <div className="flex items-center gap-2 truncate text-caption text-muted-foreground">
                  <span className="truncate">{label.description || t`无描述`}</span>
                  {label.groupId ? (
                    <span className="shrink-0">{groupName(label.groupId)}</span>
                  ) : null}
                </div>
              </div>
              <span className="rounded-full border border-border px-2 py-0.5 text-caption text-muted-foreground">
                {label.spaceId ? spaceName(label.spaceId) : t`组织`}
              </span>
              {canManage ? (
                <div className="flex items-center gap-0.5">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t`编辑 ${label.name}`}
                    onClick={() => edit(label)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    variant="destructive-ghost"
                    size="icon"
                    aria-label={t`删除 ${label.name}`}
                    disabled={remove.pending}
                    onClick={() => void remove.run(label.id)}
                  >
                    <Trash2 />
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
          {!labels.length ? (
            <li className="py-6 text-center text-caption text-muted-foreground">
              <Trans>还没有匹配的标签。</Trans>
            </li>
          ) : null}
        </ul>
      </SettingsCardBlock>
      <SettingsCardBlock
        title={<Trans>标签分组</Trans>}
        description={<Trans>分组让标签在任务表单里按用途排列。</Trans>}
      >
        <ul className="flex flex-col gap-1">
          {groups.map((group) => (
            <li
              key={group.id}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/50"
            >
              {groupEditingId === group.id ? (
                <>
                  <Input
                    value={groupDraft}
                    maxLength={60}
                    autoFocus
                    onChange={(event) => setGroupDraft(event.target.value)}
                  />
                  <Button
                    size="sm"
                    disabled={saveGroup.pending || !groupDraft.trim()}
                    onClick={() => saveGroup.run({ id: group.id, name: groupDraft.trim() })}
                  >
                    <Trans>保存</Trans>
                  </Button>
                  <Button size="icon" variant="ghost" onClick={() => setGroupEditingId(null)}>
                    <X />
                  </Button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-body">{group.name}</span>
                  <span className="text-caption text-muted-foreground">
                    {t`${data.labels.filter((label) => label.groupId === group.id).length} 个标签`}
                  </span>
                  {canManage ? (
                    <>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t`重命名 ${group.name}`}
                        onClick={() => {
                          setGroupEditingId(group.id);
                          setGroupDraft(group.name);
                        }}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        size="icon"
                        variant="destructive-ghost"
                        aria-label={t`删除分组 ${group.name}`}
                        disabled={removeGroup.pending}
                        onClick={() => void removeGroup.run(group.id)}
                      >
                        <Trash2 />
                      </Button>
                    </>
                  ) : null}
                </>
              )}
            </li>
          ))}
          {!groups.length ? (
            <li className="py-4 text-center text-caption text-muted-foreground">
              <Trans>还没有分组。</Trans>
            </li>
          ) : null}
        </ul>
        {canManage ? (
          <div className="mt-3 flex items-center gap-2 border-t border-border pt-3">
            <Input
              size="sm"
              placeholder={t`新分组名称`}
              value={groupDraft}
              maxLength={60}
              disabled={groupEditingId !== null}
              onChange={(event) => setGroupDraft(event.target.value)}
            />
            <Button
              variant="secondary"
              disabled={saveGroup.pending || groupEditingId !== null || !groupDraft.trim()}
              onClick={() => saveGroup.run({ name: groupDraft.trim() })}
            >
              <Plus data-icon="inline-start" />
              <Trans>新建分组</Trans>
            </Button>
          </div>
        ) : null}
      </SettingsCardBlock>
    </SettingsSection>
  );
}
