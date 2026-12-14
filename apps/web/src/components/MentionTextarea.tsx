import type { BotAvatarSet } from "@rakazo/contracts";
import type { ComposerMention } from "@rakazo/core";
import { buildComposerMentionOptions } from "@rakazo/core";
import { Textarea } from "@rakazo/ui-web";
import {
  type ChangeEvent,
  type KeyboardEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { MentionPicker } from "../pages/shell/composer/composer-parts";

type MentionTarget = { id: string; name: string; email?: string };

export type MentionTextareaProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  /** Picked @ targets so far, for the parent to send along and turn into assignments. */
  onMentionsChange?: (mentions: ComposerMention[]) => void;
  /** Space agents, or a squad's members when used inside a squad page. */
  bots?: readonly { id: string; name: string; color?: string; avatarSet?: BotAvatarSet }[];
  /** Space people, or a squad's people when used inside a squad page. */
  members?: readonly MentionTarget[];
  placeholder?: string;
  disabled?: boolean;
  maxLength?: number;
  className?: string;
  textareaClassName?: string;
};

/**
 * A plain textarea with the `@` picker. Picked targets are remembered so the parent can send
 * them as structured mentions; the server turns those into assignments.
 */
export function MentionTextarea({
  id,
  value,
  onChange,
  onMentionsChange,
  bots = [],
  members = [],
  placeholder,
  disabled,
  maxLength,
  className,
  textareaClassName,
}: MentionTextareaProps) {
  const reactId = useId();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [query, setQuery] = useState("");
  const [anchorStart, setAnchorStart] = useState<number | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const pickedRef = useRef<ComposerMention[]>([]);

  const options = buildComposerMentionOptions({
    query,
    bots,
    groups: [],
    routines: [],
    connectors: [],
    members,
    limit: 20,
  });
  const open = anchorStart !== null;
  const listboxId = `mention-listbox-${(id ?? reactId).replace(/[^a-zA-Z0-9_-]/gu, "")}`;

  function close() {
    setAnchorStart(null);
    setQuery("");
    setActiveIndex(0);
  }

  /** The words after `@`, up to the caret. */
  function currentQuery(text: string, caret: number) {
    const before = text.slice(0, caret);
    const at = before.lastIndexOf("@");
    if (at < 0) return null;
    const queryText = before.slice(at + 1);
    // A space or new line closes the mention.
    if (/[\s]/u.test(queryText)) return null;
    return { anchor: at, query: queryText };
  }

  function syncFromText(next: string) {
    // A picked target stays valid while its name is still in the text.
    const alive = pickedRef.current.filter((picked) =>
      next.includes(`@${picked.name}`),
    );
    if (alive.length !== pickedRef.current.length) {
      pickedRef.current = alive;
      onMentionsChange?.(alive);
    }
  }

  function handlePick(mention: ComposerMention) {
    if (anchorStart === null) return;
    const before = value.slice(0, anchorStart);
    const caret = textareaRef.current?.selectionStart ?? value.length;
    const after = value.slice(caret);
    const nextValue = `${before}@${mention.name} ${after}`;
    const nextCaret = before.length + mention.name.length + 2;
    if (!pickedRef.current.some((picked) => picked.id === mention.id && picked.kind === mention.kind)) {
      pickedRef.current = [...pickedRef.current, mention];
      onMentionsChange?.(pickedRef.current);
    }
    close();
    onChange(nextValue);
    requestAnimationFrame(() => {
      const node = textareaRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(nextCaret, nextCaret);
    });
  }

  function handleChange(event: ChangeEvent<HTMLTextAreaElement>) {
    const next = event.target.value;
    const caret = event.target.selectionStart ?? next.length;
    onChange(next);
    syncFromText(next);
    const found = currentQuery(next, caret);
    if (found) {
      setAnchorStart(found.anchor);
      setQuery(found.query);
      setActiveIndex(0);
    } else if (open) {
      close();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || options.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => (index + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + options.length) % options.length);
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      const chosen = options[activeIndex] ?? options[0];
      if (chosen) handlePick(chosen);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  // When the parent clears the text after a send, drop the picks with it.
  useEffect(() => {
    if (!value) {
      pickedRef.current = [];
      onMentionsChange?.([]);
    }
  }, [value, onMentionsChange]);

  return (
    <div className={className}>
      {open && options.length > 0 ? (
        <MentionPicker
          listboxId={listboxId}
          options={options}
          activeIndex={activeIndex}
          onPick={handlePick}
          onHighlight={(mention) => {
            const index = options.findIndex(
              (option) => option.kind === mention.kind && option.id === mention.id,
            );
            if (index >= 0) setActiveIndex(index);
          }}
        />
      ) : null}
      <Textarea
        ref={textareaRef}
        id={id}
        value={value}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        disabled={disabled}
        maxLength={maxLength}
        className={textareaClassName}
        aria-label={placeholder}
      />
      {open && options.length === 0 ? (
        <p className="mb-2 px-3 text-caption text-muted-foreground">
          没有匹配的成员，继续输入或删除 @ 后重试
        </p>
      ) : null}
    </div>
  );
}
