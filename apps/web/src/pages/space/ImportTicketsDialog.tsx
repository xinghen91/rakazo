import { Trans, useLingui } from "@lingui/react/macro";
import { ImportTicketsInput } from "@rakazo/contracts";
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
  toast,
} from "@rakazo/ui-web";
import { useId, useState } from "react";
import { useSave, useSpaceQueries } from "../../lib/query/query";

const MAX_FILE_BYTES = 2 * 1024 * 1024;

export function ImportTicketsDialog({ onClose }: { onClose: () => void }) {
  const { t } = useLingui();
  const fileInput = useId();
  const [file, setFile] = useState<File | null>(null);
  const queries = useSpaceQueries();
  const importing = useSave({
    save: async (selected: File, rpc) => {
      if (selected.size > MAX_FILE_BYTES) throw new Error(t`Choose a JSON file under 2 MB.`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(await selected.text());
      } catch {
        throw new Error(t`This file does not contain valid JSON.`);
      }
      const payload = ImportTicketsInput.safeParse(parsed);
      if (!payload.success) throw new Error(t`This file is not a valid ticket import.`);
      return rpc.tickets.import(payload.data);
    },
    stale: [
      queries.tickets.list.key(),
      queries.boards.plans.key(),
      queries.boards.workflows.key(),
      queries.tickets.fields.key(),
      queries.tickets.links.key(),
      queries.tickets.conversations.key(),
    ],
    failed: t`Could not import tickets`,
    closesScreen: true,
    onSaved({
      created,
      skipped,
      plansCreated,
      attachmentsCreated,
      linksCreated,
      conversationsCreated,
    }) {
      toast.success(
        plansCreated
          ? t`Imported ${created} tickets and ${plansCreated} plans. Already imported tickets: ${skipped}.`
          : t`Imported: ${created}. Already imported: ${skipped}.`,
      );

      if (attachmentsCreated) toast.success(t`Imported ${attachmentsCreated} attachments.`);
      if (conversationsCreated) toast.success(t`Imported ${conversationsCreated} conversations.`);
      if (linksCreated) toast.success(t`Imported ${linksCreated} ticket relationships.`);
      onClose();
    },
  });

  return (
    <Dialog open onOpenChange={(open) => !open && !importing.pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <Trans>Import tickets</Trans>
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (file) importing.run(file);
          }}
        >
          <Field>
            <FieldLabel htmlFor={fileInput}>
              <Trans>Ticket import file</Trans>
            </FieldLabel>
            <Input
              id={fileInput}
              type="file"
              accept=".json,application/json"
              disabled={importing.pending}
              onChange={(event) => setFile(event.currentTarget.files?.[0] ?? null)}
            />
          </Field>
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={importing.pending}
              onClick={onClose}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!file || importing.pending}>
              <Trans>Import</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
