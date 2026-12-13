import { Trans, useLingui } from "@lingui/react/macro";
import { MAX_TICKET_ATTACHMENT_BYTES, MAX_TICKET_ATTACHMENTS } from "@rakazo/contracts";
import { Button, Field, FieldLabel, Input, Spinner, toast } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Notice } from "../../../components/Notice";
import {
  decodeArtifactBase64,
  downloadArtifactBytes,
  encodeArtifactBase64,
} from "../../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../../lib/query/query";
import { useSpaceRpc } from "../../../lib/query/space-rpc";
import { errorText } from "../../../lib/query/user-error";

export function TicketAttachments({ ticketId }: { ticketId: string }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const fileInput = useId();
  const [expanded, setExpanded] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const attachments = useQuery({
    ...queries.tickets.attachments.queryOptions({ input: { ticketId } }),
    enabled: expanded,
  });
  const upload = useSave({
    save: async (file: File, client) => {
      if (file.size > MAX_TICKET_ATTACHMENT_BYTES)
        throw new Error(t`Choose a file no larger than 256 KB.`);
      return client.tickets.attach({
        ticketId,
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        contentBase64: encodeArtifactBase64(new Uint8Array(await file.arrayBuffer())),
      });
    },
    stale: [queries.tickets.attachments.key()],
    failed: t`Could not attach file`,
  });
  async function download(attachmentId: string) {
    setDownloading(attachmentId);
    try {
      const file = await rpc.tickets.attachment({ ticketId, attachmentId });
      downloadArtifactBytes(
        file.name,
        "application/octet-stream",
        decodeArtifactBase64(file.contentBase64),
      );
    } catch (error) {
      toast.error(errorText(error));
    } finally {
      setDownloading(null);
    }
  }

  return (
    <div className="space-y-2">
      <Button
        type="button"
        variant="ghost"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Trans>Attachments</Trans>
      </Button>
      {expanded ? (
        <>
          {attachments.isPending ? <Spinner /> : null}
          {attachments.error ? <Notice tone="error">{errorText(attachments.error)}</Notice> : null}
          {attachments.data?.map((file) => (
            <Button
              key={file.id}
              type="button"
              variant="link"
              className="block"
              disabled={downloading !== null}
              onClick={() => void download(file.id)}
            >
              {file.name}
            </Button>
          ))}
          {attachments.data && attachments.data.length < MAX_TICKET_ATTACHMENTS ? (
            <Field>
              <FieldLabel className="sr-only" htmlFor={fileInput}>
                <Trans>Attach a file</Trans>
              </FieldLabel>
              <Input
                id={fileInput}
                type="file"
                disabled={upload.pending}
                onChange={(event) => {
                  const [file] = Array.from(event.currentTarget.files ?? []);
                  event.currentTarget.value = "";
                  if (file) upload.run(file);
                }}
              />
            </Field>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
