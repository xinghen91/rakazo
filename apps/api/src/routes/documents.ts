import {
  createDocumentItem,
  createDocumentLibrary,
  getDocumentItem,
  importDocumentItems,
  listDocumentItems,
  listDocumentLibraries,
  removeDocumentItem,
  removeDocumentLibrary,
  updateDocumentItem,
  updateDocumentLibrary,
} from "../content/document-library.js";
import type { RouterContext } from "./context.js";

export function documentsRoutes({ deps, authed }: RouterContext) {
  const { prisma } = deps;
  return {
    documents: {
      libraries: authed.documents.libraries.handler(({ context }) =>
        listDocumentLibraries(prisma, context.actor),
      ),
      createLibrary: authed.documents.createLibrary.handler(({ context, input }) =>
        createDocumentLibrary(prisma, context.actor, input),
      ),
      updateLibrary: authed.documents.updateLibrary.handler(({ context, input }) =>
        updateDocumentLibrary(prisma, context.actor, input),
      ),
      removeLibrary: authed.documents.removeLibrary.handler(async ({ context, input }) => {
        await removeDocumentLibrary(prisma, context.actor, input.libraryId);
        return { removed: true };
      }),
      list: authed.documents.list.handler(({ context, input }) =>
        listDocumentItems(prisma, context.actor, input),
      ),
      get: authed.documents.get.handler(({ context, input }) =>
        getDocumentItem(prisma, context.actor, input),
      ),
      create: authed.documents.create.handler(({ context, input }) =>
        createDocumentItem(prisma, context.actor, input),
      ),
      update: authed.documents.update.handler(({ context, input }) =>
        updateDocumentItem(prisma, context.actor, input),
      ),
      remove: authed.documents.remove.handler(async ({ context, input }) => ({
        removed: await removeDocumentItem(prisma, context.actor, input),
      })),
      import: authed.documents.import.handler(({ context, input }) =>
        importDocumentItems(prisma, context.actor, input),
      ),
    },
  };
}
