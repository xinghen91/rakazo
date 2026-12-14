import { Trans, useLingui } from "@lingui/react/macro";
import type { CrewEvaluation, Group } from "@rakazo/contracts";
import {
  Button,
  Field,
  FieldLabel,
  OptionSelect,
  SectionHeading,
  Spinner,
  Textarea,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { MarkdownContent } from "../../../components/MarkdownContent";
import { Notice } from "../../../components/Notice";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { errorText } from "../../../lib/query/user-error";

/** A crew leader's star rating and note for one member's work on this ticket. */
export function TicketCrewEvaluation({
  ticketId,
  crewId,
  groups,
}: {
  ticketId: string;
  crewId: string | null;
  groups: Group[];
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const formId = useId();
  const [memberBotId, setMemberBotId] = useState<string | null>(null);
  const [rating, setRating] = useState(0);
  const [note, setNote] = useState("");
  const evaluations = useQuery(
    queries.tickets.crewEvaluations.queryOptions({ input: { ticketId } }),
  );
  const save = useSave({
    save: (input: { memberBotId: string; rating: number; note: string }, rpc) =>
      rpc.tickets.saveCrewEvaluation({ ticketId, ...input }),
    stale: [queries.tickets.crewEvaluations.key(), queries.tickets.timeline.key()],
    failed: t`Could not save the evaluation`,
    onSaved: () => {
      setMemberBotId(null);
      setRating(0);
      setNote("");
    },
  });
  if (!crewId) return null;
  const members = groups.find(({ id }) => id === crewId)?.members ?? [];

  return (
    <section className="space-y-3 border-t pt-3" data-testid="ticket-crew-evaluation">
      <div className="flex items-center justify-between gap-2">
        <SectionHeading>
          <Trans>Crew evaluation</Trans>
        </SectionHeading>
        <span className="text-label text-muted-foreground">
          <Trans>Rate this crew's work</Trans>
        </span>
      </div>
      {evaluations.isPending ? <Spinner /> : null}
      {evaluations.error ? <Notice tone="error">{errorText(evaluations.error)}</Notice> : null}
      {evaluations.data?.length ? (
        <ul className="space-y-2">
          {evaluations.data.map((row) => (
            <EvaluationRow key={row.id} row={row} />
          ))}
        </ul>
      ) : null}
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (memberBotId && rating > 0) save.run({ memberBotId, rating, note: note.trim() });
        }}
      >
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <Field>
            <FieldLabel htmlFor={`${formId}-member`}>
              <Trans>Member</Trans>
            </FieldLabel>
            <OptionSelect
              id={`${formId}-member`}
              value={memberBotId ?? ""}
              disabled={save.pending}
              options={members.map(({ botId, name }) => ({ value: botId, label: name }))}
              onValueChange={setMemberBotId}
            />
          </Field>
          <Field className="w-auto">
            <FieldLabel>
              <Trans>Rating</Trans>
            </FieldLabel>
            <div className="flex h-9 items-center gap-0.5" role="radiogroup" aria-label={t`Rating`}>
              {[1, 2, 3, 4, 5].map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={rating === value}
                  aria-label={t`${value} star${value === 1 ? "" : "s"}`}
                  className="p-1 text-heading3 leading-none transition-colors hover:text-foreground"
                  style={{ color: value <= rating ? "var(--warning)" : "var(--muted-foreground)" }}
                  onClick={() => setRating(value)}
                >
                  {value <= rating ? "★" : "☆"}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <Field>
          <FieldLabel htmlFor={`${formId}-note`}>
            <Trans>Note</Trans>
          </FieldLabel>
          <Textarea
            id={`${formId}-note`}
            value={note}
            maxLength={2_000}
            disabled={save.pending}
            placeholder={t`What went well, and what should change next time?`}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        {save.error ? <Notice tone="error">{errorText(save.error)}</Notice> : null}
        <div className="flex justify-end">
          <Button type="submit" disabled={save.pending || !memberBotId || rating === 0}>
            <Trans>Submit evaluation</Trans>
          </Button>
        </div>
      </form>
    </section>
  );
}

function EvaluationRow({ row }: { row: CrewEvaluation }) {
  const { t, i18n } = useLingui();
  const date = new Intl.DateTimeFormat(i18n.locale || undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return (
    <li className="rounded-md border p-2 text-body">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{row.memberName}</span>
        <span className="text-warning">
          {"★".repeat(row.rating)}
          <span className="text-muted-foreground">{"☆".repeat(5 - row.rating)}</span>
        </span>
        <span className="sr-only">{t`${row.rating} of 5 stars`}</span>
        <time dateTime={row.createdAt} className="text-label text-muted-foreground">
          {date.format(new Date(row.createdAt))}
        </time>
      </div>
      {row.note ? <MarkdownContent text={row.note} className="mt-1 text-body" /> : null}
    </li>
  );
}
