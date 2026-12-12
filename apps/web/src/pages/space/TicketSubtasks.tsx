import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input } from "@rakazo/ui-web";
import { CheckCircle2, Circle, Plus } from "lucide-react";
import { useState } from "react";

export interface LocalSubtaskItem {
  id: string;
  title: string;
  done: boolean;
}

export function TicketSubtasks({ ticketId }: { ticketId: string }) {
  const { t } = useLingui();
  const [items, setItems] = useState<LocalSubtaskItem[]>([]);
  const [draft, setDraft] = useState("");

  function addItem() {
    const title = draft.trim();
    if (!title) return;
    setItems((prev) => [...prev, { id: `${ticketId}-sub-${Date.now()}`, title, done: false }]);
    setDraft("");
  }

  const completed = items.filter((item) => item.done).length;

  return (
    <section className="space-y-2.5 border-t pt-4" data-testid="ticket-subtasks">
      <div className="flex items-center justify-between">
        <h3 className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
          <Trans>子任务清单</Trans>
        </h3>
        {items.length > 0 ? (
          <span className="text-caption text-muted-foreground">
            {completed}/{items.length}
          </span>
        ) : null}
      </div>

      {items.length > 0 ? (
        <ul className="space-y-1.5">
          {items.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md border border-border/70 px-2.5 py-1.5 text-left text-body-sm hover:bg-accent/50"
                onClick={() =>
                  setItems((prev) =>
                    prev.map((row) => (row.id === item.id ? { ...row, done: !row.done } : row)),
                  )
                }
              >
                {item.done ? (
                  <CheckCircle2 className="size-4 shrink-0 text-primary" />
                ) : (
                  <Circle className="size-4 shrink-0 text-muted-foreground" />
                )}
                <span className={item.done ? "line-through text-muted-foreground" : ""}>
                  {item.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t`添加子任务并回车...`}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addItem();
            }
          }}
        />
        <Button type="button" size="sm" variant="secondary" disabled={!draft.trim()} onClick={addItem}>
          <Plus className="size-3.5" />
        </Button>
      </div>
    </section>
  );
}
