import { Trans, useLingui } from "@lingui/react/macro";
import type { BoardViewFilters, SavedBoardView } from "@rakazo/contracts";
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  FieldLabel,
  Input,
  OptionSelect,
  SectionHeading,
  Spinner,
} from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../components/Notice";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

type ViewAccess = "personal" | "shared";

export function BoardViewsDialog({
  filters,
  onApply,
  onClose,
}: {
  filters: BoardViewFilters;
  onApply: (filters: BoardViewFilters) => void;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const nameId = useId();
  const [name, setName] = useState("");
  const [access, setAccess] = useState<ViewAccess>("personal");
  const views = useQuery(queries.boards.views.queryOptions());
  const shared = useQuery(queries.boards.sharedViews.queryOptions());
  const canManageShared = shared.data?.canManage ?? false;
  const selectedAccess = canManageShared ? access : "personal";
  const stale = [queries.boards.views.key(), queries.boards.sharedViews.key()];
  const save = useSave({
    save: (input: { name: string; access: ViewAccess }, rpc) =>
      input.access === "shared"
        ? rpc.boards.saveSharedView({ name: input.name, filters })
        : rpc.boards.saveView({ name: input.name, filters }),
    stale,
    failed: t`Could not save view`,
    onSaved: () => setName(""),
  });
  const remove = useSave({
    save: ({ id, access }: { id: string; access: ViewAccess }, rpc) =>
      access === "shared" ? rpc.boards.removeSharedView({ id }) : rpc.boards.removeView({ id }),
    stale,
    failed: t`Could not remove view`,
  });
  const busy = save.pending || remove.pending;
  const candidates = selectedAccess === "shared" ? shared.data?.views : views.data;
  const exists = candidates?.some((view) => view.name === name.trim());

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <Trans>Saved views</Trans>
          </DialogTitle>
        </DialogHeader>
        {views.isPending ? <Spinner /> : null}
        {views.error ? <Notice tone="error">{errorText(views.error)}</Notice> : null}
        {views.data?.length ? (
          <div className="min-w-0">
            {shared.data?.views.length ? (
              <SectionHeading className="mb-1">
                <Trans>Personal views</Trans>
              </SectionHeading>
            ) : null}
            <ViewList
              views={views.data}
              busy={busy}
              onApply={onApply}
              onRemove={(id) => remove.run({ id, access: "personal" })}
            />
          </div>
        ) : null}
        {shared.data?.views.length ? (
          <div className="min-w-0">
            <SectionHeading className="mb-1">
              <Trans>Shared views</Trans>
            </SectionHeading>
            <ViewList
              views={shared.data.views}
              busy={busy}
              onApply={onApply}
              onRemove={canManageShared ? (id) => remove.run({ id, access: "shared" }) : undefined}
            />
          </div>
        ) : null}
        <form
          className="min-w-0 space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (name.trim() && !busy && candidates) {
              save.run({ name: name.trim(), access: selectedAccess });
            }
          }}
        >
          <Field>
            <FieldLabel htmlFor={nameId}>
              <Trans>View name</Trans>
            </FieldLabel>
            <Input
              id={nameId}
              value={name}
              maxLength={80}
              disabled={busy}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </Field>
          {canManageShared ? (
            <Field>
              <FieldLabel htmlFor={`${nameId}-access`}>
                <Trans>View access</Trans>
              </FieldLabel>
              <OptionSelect
                id={`${nameId}-access`}
                value={selectedAccess}
                onValueChange={setAccess}
                disabled={busy}
                options={[
                  { value: "personal", label: t`Only me` },
                  { value: "shared", label: t`Space members` },
                ]}
              />
            </Field>
          ) : null}
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || busy || !candidates}>
              {exists ? <Trans>Update view</Trans> : <Trans>Save current view</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ViewList({
  views,
  busy,
  onApply,
  onRemove,
}: {
  views: SavedBoardView[];
  busy: boolean;
  onApply: (filters: BoardViewFilters) => void;
  onRemove?: (id: string) => void;
}) {
  const { t } = useLingui();
  return (
    <ul className="max-h-48 min-w-0 space-y-1 overflow-y-auto">
      {views.map((view) => (
        <li className="flex min-w-0 items-center justify-between gap-2" key={view.id}>
          <Button
            className="min-w-0 flex-1 justify-start text-left"
            variant="link"
            disabled={busy}
            onClick={() => onApply(view.filters)}
            title={view.name}
          >
            <span className="truncate">{view.name}</span>
          </Button>
          {onRemove ? (
            <Button
              className="shrink-0"
              variant="ghost"
              disabled={busy}
              aria-label={t`Remove view ${view.name}`}
              onClick={() => onRemove(view.id)}
            >
              <Trans>Remove</Trans>
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
