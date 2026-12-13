import { Trans, useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import type {
  DocumentItemDetail,
  DocumentItemSummary,
  DocumentLibrarySummary,
} from "@rakazo/contracts";
import { followStream, parseCsv } from "@rakazo/core";
import {
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Field,
  FieldLabel,
  ListSearchInput,
  OptionSelect,
  SectionHeading,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@rakazo/ui-web";
import { skipToken, useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  ChevronLeft,
  File,
  FileText,
  Folder,
  Globe,
  Lock,
  MoreHorizontal,
  Plus,
  Table2,
} from "lucide-react";
import { useDeferredValue, useEffect, useId, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Notice } from "../../components/Notice";
import { WindowChrome } from "../../components/WindowChrome";
import { decodeArtifactBase64, downloadArtifactBytes } from "../../lib/pages/artifact-open";
import { desktopBridge } from "../../lib/platform/desktop";
import { useSave, useSpaceQueries } from "../../lib/query/query";
import { spaceChanged } from "../../lib/query/space-changes";
import { errorText } from "../../lib/query/user-error";
import { DocumentImportForm, DocumentItemForm, DocumentLibraryForm } from "./DocumentLibraryForms";

const ICONS = { folder: Folder, markdown: FileText, table: Table2, file: File };

export function DocumentLibraryPage() {
  const queries = useSpaceQueries();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [create, setCreate] = useState(false);
  const reads = useQuery(queries.documents.libraries.queryOptions());
  const libraries = reads.data ?? [];
  const requestedLibraryId = params.get("library");
  const library =
    libraries.find((row) => row.id === requestedLibraryId) ??
    (requestedLibraryId ? undefined : libraries[0]);
  const privateLibraries = libraries.filter((row) => row.scope === "private");
  const sharedLibraries = libraries.filter((row) => row.scope === "shared");
  const [streamError, setStreamError] = useState(false);
  useEffect(
    () =>
      followStream(
        (signal) => queries.notifications.subscribe.call(undefined, { signal }),
        (frame) => {
          if (frame.type !== "documents") return;
          setStreamError(false);
          void spaceChanged("documents", queryClient);
        },
        () => setStreamError(true),
      ),
    [queries, queryClient],
  );
  return (
    <div className="flex h-full min-w-0 flex-col overflow-hidden bg-card text-foreground">
      <header className="rk-page-header app-drag">
        {desktopBridge() ? <WindowChrome /> : null}
        <div className="flex items-center gap-2">
          <FileText className="size-4 text-primary" />
          <SectionHeading as="h1" variant="heading" className="text-body font-semibold">
            <Trans>Document library</Trans>
          </SectionHeading>
        </div>
        <div className="ml-auto flex items-center gap-2">
          <Link
            to="/app/artifacts"
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "app-no-drag text-muted-foreground",
            })}
          >
            <Trans>产出物</Trans>
          </Link>
          <Button size="sm" className="app-no-drag" onClick={() => setCreate(true)}>
            <Plus className="size-4" />
            <Trans>New document library</Trans>
          </Button>
        </div>
      </header>
      {streamError ? (
        <Notice className="mx-4 mt-3" tone="error">
          <Trans>Live document updates are unavailable.</Trans>
        </Notice>
      ) : null}
      {reads.error ? (
        <Notice className="m-4" tone="error">
          {errorText(reads.error)}
        </Notice>
      ) : null}
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y md:grid-cols-[248px_minmax(0,1fr)] md:divide-x md:divide-y-0">
        <aside className="min-h-0 overflow-y-auto bg-background/40 p-3">
          {reads.isPending ? (
            <div className="flex justify-center py-6">
              <Spinner />
            </div>
          ) : (
            <div className="space-y-4">
              <section className="space-y-1">
                <p className="flex items-center gap-1.5 px-2 py-1 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                  <Globe className="size-3.5" />
                  <Trans>空间共享文档库</Trans>
                </p>
                {sharedLibraries.length ? (
                  <ul className="space-y-0.5">
                    {sharedLibraries.map((row) => {
                      const active = library?.id === row.id;
                      return (
                        <li key={row.id}>
                          <button
                            type="button"
                            className="rk-workspace-nav-link w-full text-left"
                            data-active={active || undefined}
                            onClick={() => setParams({ library: row.id })}
                          >
                            <BookOpen className="size-4 shrink-0" />
                            <span className="truncate">{row.name}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="px-2 py-1 text-caption text-muted-foreground">
                    <Trans>暂无共享文档库</Trans>
                  </p>
                )}
              </section>

              <section className="space-y-1 border-t pt-3">
                <p className="flex items-center gap-1.5 px-2 py-1 text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                  <Lock className="size-3.5" />
                  <Trans>我的文档库</Trans>
                </p>
                {privateLibraries.length ? (
                  <ul className="space-y-0.5">
                    {privateLibraries.map((row) => {
                      const active = library?.id === row.id;
                      return (
                        <li key={row.id}>
                          <button
                            type="button"
                            className="rk-workspace-nav-link w-full text-left"
                            data-active={active || undefined}
                            onClick={() => setParams({ library: row.id })}
                          >
                            <BookOpen className="size-4 shrink-0" />
                            <span className="truncate">{row.name}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="px-2 py-1 text-caption text-muted-foreground">
                    <Trans>暂无私人文档库</Trans>
                  </p>
                )}
              </section>
            </div>
          )}
        </aside>
        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          {library ? (
            <LibraryContents
              key={library.id}
              library={library}
              folder={params.get("folder")}
              itemId={params.get("document")}
              onNavigate={(folder, document) =>
                setParams({
                  library: library.id,
                  ...(folder ? { folder } : {}),
                  ...(document ? { document } : {}),
                })
              }
              onBack={() => setParams({})}
            />
          ) : !reads.isPending ? (
            <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
              <p className="text-body font-medium">
                <Trans>暂无文档库</Trans>
              </p>
              <p className="mt-1 text-body-sm text-muted-foreground">
                <Trans>创建空间共享或个人文档库，沉淀知识文档、表格和团队资料。</Trans>
              </p>
              <Button size="sm" className="mt-4" onClick={() => setCreate(true)}>
                <Plus className="size-4" />
                <Trans>New document library</Trans>
              </Button>
            </div>
          ) : null}
        </div>
      </div>
      {create ? (
        <DocumentLibraryForm
          onClose={() => setCreate(false)}
          onSaved={(row) => {
            setCreate(false);
            setParams({ library: row.id });
          }}
        />
      ) : null}
    </div>
  );
}

function LibraryContents({
  library,
  folder,
  itemId,
  onNavigate,
  onBack,
}: {
  library: DocumentLibrarySummary;
  folder: string | null;
  itemId: string | null;
  onNavigate: (folder: string | null, itemId?: string) => void;
  onBack: () => void;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const libraryId = library.id;
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim());
  const [dialog, setDialog] = useState<
    "create" | "settings" | "edit" | "import" | "move" | "delete" | "deleteLibrary" | null
  >(null);
  const [moveItem, setMoveItem] = useState<DocumentItemSummary | null>(null);
  const [deleteItem, setDeleteItem] = useState<DocumentItemSummary | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const rows = useInfiniteQuery(
    queries.documents.list.infiniteOptions({
      input: (after: string | null) => ({
        libraryId,
        parentId: folder,
        ...(query ? { query } : {}),
        ...(after ? { after } : {}),
      }),
      initialPageParam: null as string | null,
      getNextPageParam: (page) => page.next,
    }),
  );
  const requestedId = editingId ?? itemId;
  const detail = useQuery(
    queries.documents.get.queryOptions({
      input: requestedId ? { libraryId, itemId: requestedId } : skipToken,
    }),
  );
  const remove = useSave({
    save: (input: { library: boolean; itemId?: string }, rpc) =>
      input.library
        ? rpc.documents.removeLibrary({ libraryId })
        : rpc.documents.remove({ libraryId, itemId: input.itemId! }),
    stale: [
      queries.documents.libraries.key(),
      queries.documents.list.key(),
      queries.documents.get.key(),
    ],
    failed: t`Could not delete document`,
    onSaved: (_result, input) => {
      setDialog(null);
      if (input.library) onBack();
      else if (input.itemId === itemId) onNavigate(folder);
    },
  });
  const location = rows.data?.pages[0]?.location;
  const items = (rows.data?.pages ?? []).flatMap((page) => page.items);
  function show(item: DocumentItemSummary) {
    if (item.kind === "folder") {
      setSearch("");
      onNavigate(item.id);
    } else onNavigate(folder, item.id);
  }
  const close = () => {
    setDialog(null);
    setEditingId(null);
  };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3">
        <Button type="button" variant="ghost" onClick={onBack}>
          <Trans>Libraries</Trans>
        </Button>
        {location ? (
          <Button
            type="button"
            variant="ghost"
            onClick={() => {
              setSearch("");
              onNavigate(location.parentId);
            }}
          >
            <ChevronLeft />
            <Trans>Parent folder</Trans>
          </Button>
        ) : null}
        <SectionHeading as="h2" className="min-w-24 flex-1 truncate">
          {location?.name ?? library.name}
        </SectionHeading>
        <ListSearchInput
          query={search}
          setQuery={(value) => setSearch(value.slice(0, 200))}
          placeholder={t`Search documents`}
          label={t`Search documents`}
        />
        {library.canEdit ? (
          <>
            <Button variant="secondary" onClick={() => setDialog("import")}>
              <Trans>Import documents</Trans>
            </Button>
            <Button variant="secondary" onClick={() => setDialog("create")}>
              <Trans>New document</Trans>
            </Button>
          </>
        ) : null}
        {library.canManage ? (
          <Button variant="ghost" onClick={() => setDialog("settings")}>
            <Trans>Library settings</Trans>
          </Button>
        ) : null}
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-5">
        {rows.isPending ? <Spinner /> : null}
        {rows.error ? <Notice tone="error">{errorText(rows.error)}</Notice> : null}
        {rows.data && !items.length ? (
          <p className="text-body text-muted-foreground">
            <Trans>No documents found</Trans>
          </p>
        ) : null}
        <ul className="space-y-1">
          {items.map((item) => {
            const Icon = ICONS[item.kind];
            return (
              <li key={item.id} className="flex items-center gap-2 border-b pb-1">
                <Button
                  variant="ghost"
                  className="min-w-0 flex-1 justify-start"
                  onClick={() => show(item)}
                >
                  <Icon />
                  <span className="truncate">{item.name}</span>
                </Button>
                {library.canEdit ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={t`Document actions for ${item.name}`}
                        />
                      }
                    >
                      <MoreHorizontal />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onClick={() => {
                          setEditingId(item.id);
                          setDialog("edit");
                        }}
                      >
                        <Trans>Edit</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          setMoveItem(item);
                          setDialog("move");
                        }}
                      >
                        <Trans>Move</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => {
                          setDeleteItem(item);
                          setDialog("delete");
                        }}
                      >
                        <Trans>Delete</Trans>
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null}
              </li>
            );
          })}
        </ul>
        {rows.hasNextPage ? (
          <Button
            variant="secondary"
            disabled={rows.isFetchingNextPage}
            onClick={() => void rows.fetchNextPage()}
          >
            <Trans>Show more</Trans>
          </Button>
        ) : null}
      </div>
      {itemId && !dialog ? (
        <Dialog open onOpenChange={(open) => !open && onNavigate(folder)}>
          <DialogContent size="lg">
            <DialogHeader>
              <DialogTitle>{detail.data?.name ?? t`Document`}</DialogTitle>
            </DialogHeader>
            {detail.isPending ? <Spinner /> : null}
            {detail.error ? <Notice tone="error">{errorText(detail.error)}</Notice> : null}
            {detail.data ? (
              <>
                <DocumentBody item={detail.data} />
                {library.canEdit ? (
                  <DialogFooter>
                    <Button variant="secondary" onClick={() => setDialog("edit")}>
                      <Trans>Edit</Trans>
                    </Button>
                  </DialogFooter>
                ) : null}
              </>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
      {dialog === "create" || (dialog === "edit" && detail.data) ? (
        <DocumentItemForm
          libraryId={libraryId}
          parentId={folder}
          item={dialog === "edit" ? detail.data : undefined}
          onClose={close}
          onSaved={(id, kind) => {
            close();
            if (kind !== "folder") onNavigate(folder, id);
          }}
        />
      ) : null}
      {dialog === "edit" && !detail.data ? (
        <Dialog open onOpenChange={(open) => !open && close()}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>
                <Trans>Edit document</Trans>
              </DialogTitle>
            </DialogHeader>
            {detail.error ? <Notice tone="error">{errorText(detail.error)}</Notice> : <Spinner />}
          </DialogContent>
        </Dialog>
      ) : null}
      {dialog === "settings" ? (
        <DocumentLibraryForm
          library={library}
          onClose={close}
          onSaved={close}
          onDelete={() => setDialog("deleteLibrary")}
        />
      ) : null}
      {dialog === "import" ? (
        <DocumentImportForm libraryId={libraryId} parentId={folder} onClose={close} />
      ) : null}
      {dialog === "move" && moveItem ? <MoveDocument item={moveItem} onClose={close} /> : null}
      {dialog === "delete" && deleteItem ? (
        <ConfirmDialog
          title={t`Delete ${deleteItem.name}?`}
          description={
            deleteItem.kind === "folder"
              ? t`This deletes the folder and everything inside it.`
              : undefined
          }
          confirmLabel={t`Delete`}
          onCancel={close}
          busy={remove.pending}
          onConfirm={() => remove.run({ library: false, itemId: deleteItem.id })}
        />
      ) : null}
      {dialog === "deleteLibrary" ? (
        <ConfirmDialog
          title={t`Delete ${library.name}?`}
          description={t`This deletes the library and all of its documents.`}
          confirmLabel={t`Delete`}
          onCancel={close}
          busy={remove.pending}
          onConfirm={() => remove.run({ library: true })}
        />
      ) : null}
    </>
  );
}

function DocumentBody({ item }: { item: DocumentItemDetail }) {
  const { t } = useLingui();
  const { content, name } = item;
  if (content.kind === "markdown")
    return (
      <div className="min-h-0 overflow-auto">
        <ChatMarkdown>{content.text}</ChatMarkdown>
      </div>
    );
  if (content.kind === "table") {
    const csv = parseCsv(content.text, 101);
    return (
      <div className="min-h-0 space-y-2 overflow-auto">
        <Table aria-label={name}>
          <TableBody>
            {csv.slice(0, 100).map((row, index) => (
              // CSV has positional rows and may contain duplicate values.
              <TableRow key={index}>
                {row.slice(0, 40).map((cell, column) => (
                  <TableCell key={column} className="whitespace-pre-wrap">
                    {cell}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {csv.length > 100 || csv.some((row) => row.length > 40) ? (
          <p className="text-muted-foreground">
            <Trans>Download the CSV for the full table.</Trans>
          </p>
        ) : null}
        <Button
          variant="secondary"
          onClick={() =>
            downloadArtifactBytes(
              name.endsWith(".csv") ? name : `${name}.csv`,
              "text/csv",
              new TextEncoder().encode(content.text),
            )
          }
        >
          <Trans>Download</Trans>
        </Button>
      </div>
    );
  }
  if (content.kind === "folder") return null;
  return (
    <Button
      aria-label={t`Download ${name}`}
      onClick={() =>
        downloadArtifactBytes(
          name,
          "application/octet-stream",
          decodeArtifactBase64(content.base64),
        )
      }
    >
      <Trans>Download</Trans>
    </Button>
  );
}

function MoveDocument({ item, onClose }: { item: DocumentItemSummary; onClose: () => void }) {
  const { t } = useLingui();
  const formId = useId();
  const { libraryId } = item;
  const queries = useSpaceQueries();
  const [parent, setParent] = useState<string | null>(item.parentId);
  const [search, setSearch] = useState("");
  const q = useDeferredValue(search.trim());
  const folders = useQuery(
    queries.documents.list.queryOptions({
      input: { libraryId, onlyFolders: true, ...(q ? { query: q } : {}) },
    }),
  );
  const save = useSave({
    save: (_input, rpc) => rpc.documents.update({ libraryId, itemId: item.id, parentId: parent }),
    stale: [queries.documents.list.key(), queries.documents.get.key()],
    failed: t`Could not move document`,
    closesScreen: true,
    onSaved: onClose,
  });
  const options = (folders.data?.items ?? [])
    .filter((folder) => folder.kind === "folder" && folder.id !== item.id)
    .map((folder) => ({ value: folder.id, label: folder.name }));
  return (
    <Dialog open onOpenChange={(open) => !open && !save.pending && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Move ${item.name}`}</DialogTitle>
        </DialogHeader>
        <ListSearchInput
          query={search}
          setQuery={(value) => setSearch(value.slice(0, 200))}
          placeholder={t`Search folders`}
          label={t`Search folders`}
        />
        {folders.error ? <Notice tone="error">{errorText(folders.error)}</Notice> : null}
        <Field>
          <FieldLabel htmlFor={formId}>
            <Trans>Destination folder</Trans>
          </FieldLabel>
          <OptionSelect
            id={formId}
            value={parent ?? ""}
            onValueChange={(value) => setParent(value || null)}
            options={[{ value: "", label: t`Library root` }, ...options]}
          />
        </Field>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose} disabled={save.pending}>
            <Trans>Cancel</Trans>
          </Button>
          <Button
            type="button"
            onClick={() => save.run()}
            disabled={save.pending || parent === item.parentId}
          >
            <Trans>Move</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
