import { Trans, useLingui } from "@lingui/react/macro";
import type { Group, ListedBot, UpdateGroupInput } from "@rakazo/contracts";
import { GROUP_MEMBER_MAX, GROUP_MEMBER_MIN } from "@rakazo/contracts";
import {
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  SectionHeading,
  Spinner,
  Textarea,
  toast,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { Archive, MessageSquare, RotateCcw, ShieldAlert, Users } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router-dom";
import { Notice } from "../../../components/Notice";
import { useQueryUserId, useSave, useSpaceQueries } from "../../../lib/query/query";
import { selectedSpaceId } from "../../../lib/query/rpc";
import { SpaceRpcProvider, useBoundSpaceId } from "../../../lib/query/space-rpc";
import { errorCode, errorText } from "../../../lib/query/user-error";
import { CrewRoster, crewCandidates, useCrewLeader } from "../crews/CrewLeader";
import { SwitchField } from "./SwitchField";

export function CrewSettingsDrawer({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const user = useQueryUserId();
  const bound = useBoundSpaceId();
  const spaceId = bound === undefined ? selectedSpaceId() : bound;
  return (
    <SpaceRpcProvider spaceId={spaceId} key={JSON.stringify([user, spaceId, groupId])}>
      <CrewDetails groupId={groupId} onClose={onClose} />
    </SpaceRpcProvider>
  );
}

function CrewDetails({ groupId, onClose }: { groupId: string; onClose: () => void }) {
  const queries = useSpaceQueries();
  const spaceId = useBoundSpaceId();
  const groupQuery = useQuery(queries.groups.get.queryOptions({ input: { groupId } }));
  const botsQuery = useQuery(queries.bots.list.queryOptions());
  const [generation, setGeneration] = useState(0);
  const group = groupQuery.data;
  const pending = groupQuery.isPending || botsQuery.isPending;
  async function reload() {
    const results = await Promise.all([groupQuery.refetch(), botsQuery.refetch()]);
    if (results.every((result) => result.isSuccess)) setGeneration((value) => value + 1);
  }
  if (
    pending ||
    groupQuery.error ||
    botsQuery.error ||
    !group ||
    group.id !== groupId ||
    (spaceId != null && group.spaceId !== spaceId)
  ) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              <Trans>小队设置</Trans>
            </DialogTitle>
          </DialogHeader>
          {pending ? (
            <Spinner />
          ) : (
            <>
              <Notice tone="error">
                <Trans>无法核对当前空间的小队和成员。</Trans>
              </Notice>
              <Button variant="secondary" onClick={() => void reload()}>
                <Trans>重试</Trans>
              </Button>
            </>
          )}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <CrewEditor
      key={generation}
      latest={group}
      availableBots={crewCandidates(botsQuery.data ?? [], group.spaceId)}
      reload={reload}
      reloading={groupQuery.isFetching || botsQuery.isFetching}
      onClose={onClose}
    />
  );
}

function CrewEditor({
  latest,
  availableBots,
  onClose,
  reload,
  reloading,
}: {
  latest: Group;
  availableBots: ListedBot[];
  onClose: () => void;
  reload: () => Promise<void>;
  reloading: boolean;
}) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  // Preserve the exact preconditions the user reviewed across background refetches.
  const [group] = useState(latest);
  const groupId = group.id;
  const [name, setName] = useState(group.name);
  const [description, setDescription] = useState(group.description);
  const [instructions, setInstructions] = useState(group.instructions);
  const [sharedTaskDirectory, setSharedTaskDirectory] = useState(group.sharedTaskDirectory);
  const [pinned, setPinned] = useState(group.pinned);
  const expectedBotIds = group.members.map((member) => member.botId);
  const [selectedBotIds, setSelectedBotIds] = useState(expectedBotIds);

  const save = useSave({
    save: (input: UpdateGroupInput, rpc) => rpc.groups.update(input),
    stale: [queries.groups.list.key(), queries.groups.get.key(), queries.spaces.list.key()],
    onSaved: () => {
      toast.success(t`已保存小队设置`);
      onClose();
    },
  });

  const toggleArchive = useSave({
    save: (archived: boolean, rpc) =>
      archived ? rpc.groups.restore({ groupId }) : rpc.groups.archive({ groupId }),
    stale: [queries.groups.list.key(), queries.groups.get.key(), queries.spaces.list.key()],
    failed: t`更新小队归档状态失败`,
    onSaved: () => {
      toast.success(t`已更新小队归档状态`);
      onClose();
    },
  });

  const busy = save.pending || toggleArchive.pending;
  const leader = useCrewLeader(availableBots, selectedBotIds, group, busy);
  const changed =
    latest.updatedAt !== group.updatedAt ||
    latest.leaderBotId !== group.leaderBotId ||
    latest.leaderConfirmed !== group.leaderConfirmed ||
    latest.members.length !== expectedBotIds.length ||
    latest.members.some((member) => !expectedBotIds.includes(member.botId)) ||
    selectedBotIds.some((id) => !availableBots.some((bot) => bot.id === id)) ||
    errorCode(save.error) === "CONFLICT" ||
    errorCode(save.error) === "NOT_FOUND";
  const membersValid =
    selectedBotIds.length >= GROUP_MEMBER_MIN && selectedBotIds.length <= GROUP_MEMBER_MAX;
  const ready = !busy && !changed && !!name.trim() && membersValid && !!leader.leaderBotId;

  function toggleMember(botId: string) {
    setSelectedBotIds((prev) =>
      prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId],
    );
  }

  function handleSave(event: React.FormEvent) {
    event.preventDefault();
    if (!ready) return;
    save.run({
      groupId: group.id,
      leaderBotId: leader.leaderBotId,
      expectedUpdatedAt: group.updatedAt,
      expectedBotIds,
      name: name.trim(),
      description: description.trim(),
      instructions: instructions.trim(),
      sharedTaskDirectory,
      pinned,
      botIds: selectedBotIds,
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] w-[min(96vw,44rem)] max-w-none overflow-y-auto sm:max-w-none">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex min-w-0 flex-wrap items-center gap-2">
              <Users className="size-4 shrink-0 text-primary" />
              <span className="min-w-0 break-words">{t`小队设置：${group.name}`}</span>
            </DialogTitle>
            {!busy ? (
              <Link
                to={`/app/g/${group.id}`}
                className={buttonVariants({ variant: "secondary", size: "sm" })}
                onClick={onClose}
              >
                <MessageSquare className="size-3.5" />
                <Trans>进入小队群聊</Trans>
              </Link>
            ) : null}
          </div>
        </DialogHeader>

        <form onSubmit={handleSave} className="space-y-4">
          {changed ? (
            <div className="space-y-2">
              <Notice tone="warning">
                <Trans>小队或成员已变更。重新加载会丢弃未保存的修改，请核对后再保存。</Trans>
              </Notice>
              <Button
                type="button"
                variant="secondary"
                disabled={busy || reloading}
                onClick={() => void reload()}
              >
                <Trans>重新加载小队</Trans>
              </Button>
            </div>
          ) : save.error ? (
            <Notice tone="error">{errorText(save.error, t`保存小队配置失败`)}</Notice>
          ) : null}

          <section className="space-y-3 rounded-lg border bg-card/50 p-4">
            <p className="text-body-sm font-semibold">
              <Trans>基本信息与协作指令</Trans>
            </p>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-name`}>
                <Trans>小队名称</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-crew-name`}
                value={name}
                required
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-desc`}>
                <Trans>小队职责描述</Trans>
              </FieldLabel>
              <Input
                id={`${formId}-crew-desc`}
                value={description}
                placeholder={t`例如：负责前端视觉与交互交付，含设计评审与验收...`}
                onChange={(event) => setDescription(event.currentTarget.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${formId}-crew-inst`}>
                <Trans>小队系统指令</Trans>
              </FieldLabel>
              <Textarea
                id={`${formId}-crew-inst`}
                className="min-h-24 font-mono text-caption"
                value={instructions}
                placeholder={t`规定小队成员之间的分工流程、交接标准与负责人评估规则...`}
                onChange={(event) => setInstructions(event.currentTarget.value)}
              />
            </Field>
          </section>

          <CrewRoster
            availableBots={availableBots}
            selectedBotIds={selectedBotIds}
            leader={leader}
            busy={busy}
            toggleMember={toggleMember}
          />
          <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
            <p className="text-body-sm font-semibold">
              <Trans>运行设置</Trans>
            </p>
            <SwitchField
              id={`${formId}-crew-shared-dir`}
              label={<Trans>共享任务工作目录（小队成员可访问同一任务产出文件）</Trans>}
              checked={sharedTaskDirectory}
              onCheckedChange={setSharedTaskDirectory}
            />
            <SwitchField
              id={`${formId}-crew-pinned`}
              label={<Trans>置顶到空间 Agents 列表</Trans>}
              checked={pinned}
              onCheckedChange={setPinned}
            />
          </section>

          <section className="space-y-2 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <SectionHeading
                  as="h3"
                  variant="label"
                  className="flex items-center gap-1.5 text-body-sm font-semibold text-foreground"
                >
                  <ShieldAlert className="size-4 text-destructive" />
                  <Trans>归档小队</Trans>
                </SectionHeading>
                <p className="mt-0.5 text-caption text-muted-foreground">
                  <Trans>归档后小队不再出现在任务指派列表中，可随时恢复。</Trans>
                </p>
              </div>
              <Button
                type="button"
                variant={group.archivedAt ? "secondary" : "destructive"}
                size="sm"
                disabled={busy}
                onClick={() => toggleArchive.run(Boolean(group.archivedAt))}
              >
                {group.archivedAt ? (
                  <>
                    <RotateCcw className="size-3.5" />
                    <Trans>恢复小队</Trans>
                  </>
                ) : (
                  <>
                    <Archive className="size-3.5" />
                    <Trans>归档小队</Trans>
                  </>
                )}
              </Button>
            </div>
          </section>

          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              <Trans>取消</Trans>
            </Button>
            <Button type="submit" disabled={!ready}>
              {save.pending ? <Trans>保存中…</Trans> : <Trans>保存小队设置</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
