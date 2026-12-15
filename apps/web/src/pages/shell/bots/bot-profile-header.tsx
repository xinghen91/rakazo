import { useLingui } from "@lingui/react/macro";
import type { Bot, BotAvatarSet } from "@rakazo/contracts";
import { BOT_NAME_MAX_LENGTH } from "@rakazo/contracts";
import { Input } from "@rakazo/ui-web";
import { useRef, useState } from "react";
import { BotEmailAddressField } from "../../../components/BotEmailAddressField";
import { AvatarStudioPopover } from "./avatar-studio-popover";

export function BotProfileHeader({
  bot,
  name,
  color,
  avatarSet,
  canGenerateAvatar,
  disabled,
  onGenerateAvatar,
  onChangeAvatar,
  onCommitName,
  email,
  claimingEmail,
}: {
  bot: Pick<Bot, "id" | "status">;
  name: string;
  color: string;
  avatarSet: BotAvatarSet;
  canGenerateAvatar: boolean | undefined;
  /** Read-only viewers see a plain name instead of an edit control. */
  disabled?: boolean;
  onGenerateAvatar: () => void;
  onChangeAvatar: (newColor: string, nextAvatarSet?: BotAvatarSet) => void;
  onCommitName: (value: string) => void;
  email: { domain: string; address: string | null } | null | undefined;
  claimingEmail: boolean;
}) {
  const { t } = useLingui();
  return (
    <div data-testid="bot-profile-header" className="flex flex-col items-center pb-5 text-center">
      <div className="flex justify-center pb-4">
        <AvatarStudioPopover
          value={color}
          identity={bot.id}
          status={bot.status}
          size={76}
          onGenerate={canGenerateAvatar ? onGenerateAvatar : undefined}
          avatarSet={avatarSet}
          disabled={disabled}
          onChange={onChangeAvatar}
        />
      </div>
      <InlineProfileField
        label={t`Name`}
        editLabel={t`Edit name`}
        value={name}
        maxLength={BOT_NAME_MAX_LENGTH}
        className="text-heading2 font-semibold"
        disabled={disabled}
        onCommit={onCommitName}
      />
      {email && (email.address || claimingEmail) ? (
        <div data-testid="bot-email" className="mt-2 w-full max-w-sm text-left">
          <BotEmailAddressField
            bot={{ id: bot.id, name }}
            domain={email.domain}
            address={email.address}
          />
        </div>
      ) : null}
    </div>
  );
}

function InlineProfileField({
  label,
  editLabel,
  value,
  maxLength,
  className,
  disabled,
  onCommit,
}: {
  label: string;
  editLabel: string;
  value: string;
  maxLength: number;
  className: string;
  disabled?: boolean;
  onCommit: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);
  if (disabled) {
    return <span className={`min-w-0 max-w-full break-words px-2 ${className}`}>{value}</span>;
  }
  function commit() {
    if (cancelled.current) return;
    setEditing(false);
    if (draft.trim() !== value.trim()) onCommit(draft);
  }
  return editing ? (
    <Input
      autoFocus
      aria-label={label}
      value={draft}
      maxLength={maxLength}
      className={`h-auto border-transparent bg-transparent p-0 text-center shadow-none ${className}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) {
          if (event.key === "Escape") event.stopPropagation();
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
        if (event.key === "Escape") {
          cancelled.current = true;
          setEditing(false);
        }
      }}
    />
  ) : (
    <button
      type="button"
      aria-label={editLabel}
      className={`min-w-0 max-w-full cursor-text break-words rounded px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}
      onClick={() => {
        cancelled.current = false;
        setDraft(value);
        setEditing(true);
      }}
    >
      {value}
    </button>
  );
}
