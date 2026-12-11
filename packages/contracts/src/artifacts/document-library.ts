import * as z from "zod";
import { hasNoNulByte, Id, IsoDate, NO_NUL_MESSAGE } from "../ids.js";

export const DOCUMENT_NAME_MAX = 240;
export const DOCUMENT_TEXT_MAX = 256 * 1024;
export const DOCUMENT_FILE_MAX_BYTES = 1024 * 1024;
export const DOCUMENT_IMPORT_MAX_BYTES = 4 * 1024 * 1024;
const Name = z.string().trim().min(1).max(DOCUMENT_NAME_MAX).refine(hasNoNulByte, NO_NUL_MESSAGE);
const Body = z.string().max(DOCUMENT_TEXT_MAX).refine(hasNoNulByte, NO_NUL_MESSAGE);
const SourceKey = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9:_-]+$/);

export const DocumentLibraryAccess = z.enum(["members", "managers"]);
export const DocumentItemKind = z.enum(["folder", "markdown", "table", "file"]);
export const DocumentContent = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("folder") }),
  z.object({ kind: z.literal("markdown"), text: Body }),
  z.object({ kind: z.literal("table"), text: Body }),
  z.object({
    kind: z.literal("file"),
    mimeType: z
      .string()
      .max(128)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*\/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*$/),
    base64: z
      .string()
      .min(4)
      .max(Math.ceil(DOCUMENT_FILE_MAX_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
]);
export type DocumentContent = z.infer<typeof DocumentContent>;

export const DocumentLibrarySummary = z.object({
  id: Id,
  name: Name,
  scope: z.enum(["private", "shared"]),
  access: DocumentLibraryAccess,
  canEdit: z.boolean(),
  canManage: z.boolean(),
});
export type DocumentLibrarySummary = z.infer<typeof DocumentLibrarySummary>;

export const CreateDocumentLibraryInput = z.object({
  name: Name,
  scope: DocumentLibrarySummary.shape.scope,
  access: DocumentLibraryAccess.default("members"),
});
export type CreateDocumentLibraryInput = z.infer<typeof CreateDocumentLibraryInput>;
export const UpdateDocumentLibraryInput = z.object({
  libraryId: Id,
  name: Name,
  access: DocumentLibraryAccess,
});
export type UpdateDocumentLibraryInput = z.infer<typeof UpdateDocumentLibraryInput>;

export const DocumentItemSummary = z.object({
  id: Id,
  libraryId: Id,
  parentId: Id.nullable(),
  kind: DocumentItemKind,
  name: Name,
  updatedAt: IsoDate,
});
export type DocumentItemSummary = z.infer<typeof DocumentItemSummary>;
export const DocumentItemDetail = DocumentItemSummary.extend({ content: DocumentContent });
export type DocumentItemDetail = z.infer<typeof DocumentItemDetail>;

export const ListDocumentItemsInput = z.object({
  libraryId: Id,
  parentId: Id.nullish(),
  query: z.string().trim().min(1).max(200).refine(hasNoNulByte, NO_NUL_MESSAGE).optional(),
  after: Id.optional(),
  onlyFolders: z.boolean().optional(),
});
export type ListDocumentItemsInput = z.infer<typeof ListDocumentItemsInput>;
export const ListDocumentItemsOutput = z.object({
  items: z.array(DocumentItemSummary),
  location: DocumentItemSummary.nullable(),
  next: Id.nullable(),
});

export const CreateDocumentItemInput = z.object({
  libraryId: Id,
  parentId: Id.nullish(),
  name: Name,
  content: DocumentContent,
});
export type CreateDocumentItemInput = z.infer<typeof CreateDocumentItemInput>;
export const DocumentItemKey = z.object({ libraryId: Id, itemId: Id });
export type DocumentItemKey = z.infer<typeof DocumentItemKey>;
export const UpdateDocumentItemInput = DocumentItemKey.extend({
  name: Name.optional(),
  parentId: Id.nullish(),
  content: DocumentContent.optional(),
}).refine(
  (item) => item.name !== undefined || item.parentId !== undefined || item.content !== undefined,
);
export type UpdateDocumentItemInput = z.infer<typeof UpdateDocumentItemInput>;

export const DocumentImportFile = z
  .object({
    version: z.literal(1),
    items: z
      .array(
        z.object({
          key: SourceKey,
          parentKey: SourceKey.nullish(),
          name: Name,
          content: DocumentContent,
        }),
      )
      .min(1)
      .max(150),
  })
  .superRefine(({ items }, ctx) => {
    const types = new Map(items.map((item) => [item.key, item.content.kind]));
    if (types.size !== items.length) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: "Document source keys must be unique.",
      });
    }
    const parents = new Map(items.map((item) => [item.key, item.parentKey]));
    let size = 0;
    items.forEach((item, index) => {
      if (item.content.kind === "file") size += item.content.base64.length;
      else if (item.content.kind !== "folder") size += item.content.text.length;
      if (item.parentKey && types.get(item.parentKey) !== "folder") {
        ctx.addIssue({
          code: "custom",
          path: ["items", index, "parentKey"],
          message: "A parent must be a folder in this file.",
        });
      }
      const ancestors = new Set([item.key]);
      let parent = item.parentKey;
      while (parent) {
        if (ancestors.has(parent)) {
          ctx.addIssue({
            code: "custom",
            path: ["items", index, "parentKey"],
            message: "The folders form a cycle.",
          });
          break;
        }
        ancestors.add(parent);
        parent = parents.get(parent);
      }
    });
    if (size > DOCUMENT_IMPORT_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["items"],
        message: "The document import content exceeds 4 MB.",
      });
    }
  });
export type DocumentImportFile = z.infer<typeof DocumentImportFile>;
export const ImportDocumentItemsInput = z.object({
  libraryId: Id,
  parentId: Id.nullish(),
  file: DocumentImportFile,
});
export type ImportDocumentItemsInput = z.infer<typeof ImportDocumentItemsInput>;
