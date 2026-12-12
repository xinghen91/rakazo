import { Trans, useLingui } from "@lingui/react/macro";
import type { Group, ListedBot } from "@rakazo/contracts";
import { GROUP_MEMBER_MAX, GROUP_MEMBER_MIN } from "@rakazo/contracts";
import { Badge, Button, OptionSelect } from "@rakazo/ui-web";
import { Label } from "@rakazo/ui-web/components/ui/label";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";

type Member = Pick<ListedBot, "id" | "name" | "spaceId" | "archivedAt">;

export function crewCandidates<T extends Member>(bots: T[], spaceId: string) {
  return bots.filter((bot) => bot.spaceId === spaceId && !bot.archivedAt);
}

// Only the server knows the stable join order. Never promote a replacement by list position.
export function useCrewLeader(bots: Member[], selected: string[], group?: Group, disabled = false) {
  const { t } = useLingui();
  const id = useId();
  const options = bots
    .filter((bot) => selected.includes(bot.id))
    .map((bot) => ({ value: bot.id, label: bot.name }));
  const [choice, setChoice] = useState<string | null>();
  const original = group?.leaderBotId;
  const candidate = choice === undefined ? original : choice;
  const valid = options.find((option) => option.value === candidate);
  if (candidate && !valid && choice !== null) setChoice(null);
  const pending = valid && choice === undefined && !group?.leaderConfirmed;
  const leaderBotId = pending ? undefined : valid?.value;
  const field = (
    <div className="mt-3 space-y-2">
      <Label htmlFor={id} className="block text-body-sm font-medium">
        <Trans>小队队长</Trans>
      </Label>
      <OptionSelect
        id={id}
        value={valid?.value ?? null}
        options={options}
        disabled={disabled || !options.length}
        placeholder={options.length ? t`请选择队长` : t`请先添加成员`}
        onValueChange={setChoice}
      />
      {pending ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-body-sm text-muted-foreground">
            <Trans>按加入顺序推荐，待核对。</Trans>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => setChoice(valid.value)}
          >
            <Trans>确认队长</Trans>
          </Button>
        </div>
      ) : !valid && (original === null || choice === null) ? (
        <Notice tone="error">
          <Trans>原队长已失效，请重新指定队长。</Trans>
        </Notice>
      ) : !valid && group ? (
        <p className="text-body-sm text-muted-foreground">
          <Trans>暂无队长信息，请明确选择队长。</Trans>
        </p>
      ) : null}
    </div>
  );
  return { field, leaderBotId };
}

export function CrewRoster({
  availableBots,
  selectedBotIds,
  leader,
  busy,
  toggleMember,
}: {
  availableBots: Member[];
  selectedBotIds: string[];
  leader: ReturnType<typeof useCrewLeader>;
  busy: boolean;
  toggleMember: (botId: string) => void;
}) {
  const { t } = useLingui();
  return (
    <section className="space-y-2.5 rounded-lg border bg-card/50 p-4">
      <div className="flex items-center justify-between">
        <p className="text-body-sm font-semibold">
          <Trans>小队成员编排</Trans>
        </p>
        <span className="text-caption text-muted-foreground">
          {t`已选 ${selectedBotIds.length} 名（需 ${GROUP_MEMBER_MIN}–${GROUP_MEMBER_MAX} 名）`}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {availableBots.map((bot) => {
          const active = selectedBotIds.includes(bot.id);
          return (
            <button
              key={bot.id}
              type="button"
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left text-body-sm transition-colors ${
                active
                  ? "border-primary bg-primary/5 font-medium text-foreground"
                  : "border-border text-muted-foreground hover:bg-muted/50"
              }`}
              aria-pressed={active}
              disabled={busy || (!active && selectedBotIds.length >= GROUP_MEMBER_MAX)}
              onClick={() => toggleMember(bot.id)}
            >
              <span className="truncate">{bot.name}</span>
              <Badge variant={active ? "default" : "outline"}>
                {leader.leaderBotId === bot.id ? (
                  <Trans>队长</Trans>
                ) : active ? (
                  <Trans>已加入</Trans>
                ) : (
                  <Trans>加入</Trans>
                )}
              </Badge>
            </button>
          );
        })}
      </div>
      {leader.field}
    </section>
  );
}
