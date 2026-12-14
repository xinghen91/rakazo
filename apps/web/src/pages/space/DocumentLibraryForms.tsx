import { Trans, useLingui } from "@lingui/react/macro";
import type {
  DocumentContent,
  DocumentItemDetail,
  DocumentLibrarySummary,
} from "@rakazo/contracts";
import {
  DOCUMENT_FILE_MAX_BYTES,
  DOCUMENT_IMPORT_MAX_BYTES,
  DOCUMENT_NAME_MAX,
  DOCUMENT_TEXT_MAX,
  DocumentImportFile,
} from "@rakazo/contracts";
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
  Textarea,
  toast,
} from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useId, useState } from "react";
import { encodeArtifactBase64 } from "../../lib/pages/artifact-open";
import { useSave, useSpaceQueries } from "../../lib/query/query";

function DocumentForm({
  title,
  disabled,
  busy,
  onSubmit,
  onClose,
  children,
}: {
  title: ReactNode;
  disabled: boolean;
  busy: boolean;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && !busy) onSubmit();
          }}
        >
          {children}
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={busy} onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={disabled || busy}>
              <Trans>Save</Trans>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DocumentLibraryForm({
  library,
  onSaved,
  onClose,
  onDelete,
}: {
  library?: DocumentLibrarySummary;
  onSaved: (library: DocumentLibrarySummary) => void;
  onClose: () => void;
  onDelete?: () => void;
}) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  const [name, setName] = useState(library?.name ?? "");
  const [scope, setScope] = useState<DocumentLibrarySummary["scope"]>(library?.scope ?? "private");
  const [access, setAccess] = useState<DocumentLibrarySummary["access"]>(
    library?.access ?? "members",
  );
  const save = useSave({
    save: (_input, rpc) => {
      const fields = { name: name.trim(), access };
      return library
        ? rpc.documents.updateLibrary({ libraryId: library.id, ...fields })
        : rpc.documents.createLibrary({ ...fields, scope });
    },
    stale: [queries.documents.libraries.key()],
    failed: t`Could not save document library`,
    closesScreen: true,
    onSaved,
  });
  return (
    <DocumentForm
      title={library ? t`Library settings` : t`New document library`}
      disabled={!name.trim()}
      busy={save.pending}
      onSubmit={() => save.run()}
      onClose={onClose}
    >
      <Field>
        <FieldLabel htmlFor={formId}>
          <Trans>Library name</Trans>
        </FieldLabel>
        <Input
          id={formId}
          value={name}
          maxLength={DOCUMENT_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {!library ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-scope`}>
            <Trans>Library access</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${formId}-scope`}
            value={scope}
            onValueChange={setScope}
            options={[
              { value: "private", label: t`My documents` },
              { value: "shared", label: t`Shared documents` },
            ]}
          />
        </Field>
      ) : null}
      {scope === "shared" ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-edit`}>
            <Trans>Who can edit documents</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${formId}-edit`}
            value={access}
            onValueChange={setAccess}
            options={[
              { value: "members", label: t`Space members` },
              { value: "managers", label: t`Library creator and space owners` },
            ]}
          />
        </Field>
      ) : null}
      {onDelete ? (
        <Button
          type="button"
          variant="destructive-secondary"
          disabled={save.pending}
          onClick={onDelete}
        >
          <Trans>Delete library</Trans>
        </Button>
      ) : null}
    </DocumentForm>
  );
}

export function DocumentItemForm({
  libraryId,
  parentId,
  item,
  onClose,
  onSaved,
}: {
  libraryId: string;
  parentId: string | null;
  item?: DocumentItemDetail;
  onClose: () => void;
  onSaved: (id: string, kind: DocumentContent["kind"]) => void;
}) {
  const { t } = useLingui();
  const formId = useId();
  const queries = useSpaceQueries();
  const [name, setName] = useState(item?.name ?? "");
  const [kind, setKind] = useState<DocumentContent["kind"]>(item?.kind ?? "markdown");
  const [text, setText] = useState(item && "text" in item.content ? item.content.text : "");
  const [file, setFile] = useState<File | null>(null);
  const save = useSave({
    save: async (_input, rpc) => {
      let content: DocumentContent;
      if (kind === "file") {
        if (file) {
          if (!file.size || file.size > DOCUMENT_FILE_MAX_BYTES)
            throw new Error(t`Choose a file between 1 byte and 1 MB.`);
          content = {
            kind,
            mimeType: file.type || "application/octet-stream",
            base64: encodeArtifactBase64(new Uint8Array(await file.arrayBuffer())),
          };
        } else if (item?.content.kind === "file") content = item.content;
        else throw new Error(t`Choose a document file.`);
      } else if (kind === "folder") content = { kind };
      else content = { kind, text };
      return item
        ? rpc.documents.update({ libraryId, itemId: item.id, name: name.trim(), content })
        : rpc.documents.create({ libraryId, parentId, name: name.trim(), content });
    },
    failed: t`Could not save document`,
    stale: [queries.documents.list.key(), queries.documents.get.key()],
    closesScreen: true,
    onSaved: ({ id, kind }) => onSaved(id, kind),
  });
  return (
    <DocumentForm
      title={item ? t`Edit document` : t`New document`}
      disabled={!name.trim() || (kind === "file" && !file && !item)}
      busy={save.pending}
      onSubmit={() => save.run()}
      onClose={onClose}
    >
      {!item ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-kind`}>
            <Trans>Document type</Trans>
          </FieldLabel>
          <OptionSelect
            id={`${formId}-kind`}
            value={kind}
            onValueChange={setKind}
            options={[
              { value: "markdown", label: t`Markdown document` },
              { value: "folder", label: t`Folder` },
              { value: "table", label: t`CSV table` },
              { value: "file", label: t`File` },
            ]}
          />
        </Field>
      ) : null}
      <Field>
        <FieldLabel htmlFor={formId}>
          <Trans>Name</Trans>
        </FieldLabel>
        <Input
          id={formId}
          value={name}
          maxLength={DOCUMENT_NAME_MAX}
          onChange={(e) => setName(e.target.value)}
        />
      </Field>
      {kind === "markdown" || kind === "table" ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-body`}>
            {kind === "markdown" ? t`Markdown content` : t`CSV content`}
          </FieldLabel>
          <Textarea
            id={`${formId}-body`}
            value={text}
            className="min-h-40"
            maxLength={DOCUMENT_TEXT_MAX}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
      ) : kind === "file" ? (
        <Field>
          <FieldLabel htmlFor={`${formId}-file`}>
            <Trans>Document file</Trans>
          </FieldLabel>
          <Input
            id={`${formId}-file`}
            type="file"
            onChange={(e) => {
              const next = e.target.files?.[0] ?? null;
              setFile(next);
              if (next && !name) setName(next.name.slice(0, DOCUMENT_NAME_MAX));
            }}
          />
        </Field>
      ) : null}
    </DocumentForm>
  );
}

export function DocumentImportForm({
  libraryId,
  parentId,
  onClose,
}: {
  libraryId: string;
  parentId: string | null;
  onClose: () => void;
}) {
  const { t } = useLingui();
  const formId = useId();
  const [file, setFile] = useState<File | null>(null);
  const queries = useSpaceQueries();
  const save = useSave({
    save: async (file: File, rpc) => {
      if (file.size > DOCUMENT_IMPORT_MAX_BYTES) throw new Error(t`Choose a JSON file under 4 MB.`);
      const fileText = await file.text();
      let payload: unknown;
      try {
        payload = JSON.parse(fileText);
      } catch {
        throw new Error(t`This file does not contain valid JSON.`);
      }
      const parsed = DocumentImportFile.safeParse(payload);
      if (!parsed.success) throw new Error(t`This file is not a valid document import.`);
      return rpc.documents.import({ libraryId, parentId, file: parsed.data });
    },
    failed: t`Could not import documents`,
    stale: [queries.documents.list.key()],
    closesScreen: true,
    onSaved: ({ added, skipped }) => {
      toast.success(t`Imported ${added} documents and skipped ${skipped} existing entries.`);
      onClose();
    },
  });
  return (
    <DocumentForm
      title={t`Import documents`}
      disabled={!file}
      busy={save.pending}
      onSubmit={() => file && save.run(file)}
      onClose={onClose}
    >
      <Field>
        <FieldLabel htmlFor={formId}>
          <Trans>Document import file</Trans>
        </FieldLabel>
        <Input
          id={formId}
          type="file"
          accept=".json,application/json"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
        />
      </Field>
    </DocumentForm>
  );
}
