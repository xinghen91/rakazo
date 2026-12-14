import { Trans, useLingui } from "@lingui/react/macro";
import type { CustomField, OrgTaskStatus } from "@rakazo/contracts";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  SectionHeading,
  Table,
  TableBody,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { Notice } from "../../components/Notice";
import { errorText } from "../../lib/query/user-error";

export type Category = OrgTaskStatus["category"];
export type FieldKind = CustomField["kind"];
type FieldOption = { key: string; name: string };

export type StatusDraft = {
  name: string;
  category: Category;
  color: string;
  description: string;
};

export type FieldDraft = {
  key: string;
  name: string;
  kind: FieldKind;
  description: string;
  required: boolean;
  options: FieldOption[];
};

export type LinkDraft = {
  linkKey: string;
  name: string;
  outwardDescription: string;
  inwardDescription: string;
};

// Status colors are user-facing palette choices, so hex values are intentional here.
export const ROW_ACTION_CLASS =
  "lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100";

export function useCategoryLabels(): Record<Category, string> {
  const { t } = useLingui();
  return useMemo(
    () => ({
      triage: t`Triage`,
      backlog: t`Backlog`,
      unstarted: t`Unstarted`,
      started: t`In progress`,
      completed: t`Completed`,
      canceled: t`Canceled`,
      duplicate: t`Duplicate`,
    }),
    [t],
  );
}

export function useFieldKindLabels(): Record<FieldKind, string> {
  const { t } = useLingui();
  return useMemo(
    () => ({
      text: t`Text`,
      number: t`Number`,
      select: t`Single select`,
      multiSelect: t`Multiple select`,
      boolean: t`Boolean`,
      date: t`Date`,
      member: t`Member`,
      url: t`URL`,
      richText: t`Rich text`,
    }),
    [t],
  );
}

export function SettingsTable({
  headers,
  children,
}: {
  headers: ReactNode[];
  children: ReactNode;
}) {
  return (
    <div className="mt-4 overflow-hidden rounded-lg border bg-card">
      <Table className="text-body-sm">
        <TableHeader className="bg-surface text-label text-muted-foreground">
          <TableRow>
            {headers.map((header, index) => (
              <TableHead key={index} className="px-3 py-2 font-medium first:pl-4 last:pr-4">
                {header}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </div>
  );
}

export function EmptyRow({ children }: { children: ReactNode }) {
  return <p className="py-10 text-center text-body-sm text-muted-foreground">{children}</p>;
}

export function TabHeader({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <SectionHeading as="h2" variant="heading">
          {title}
        </SectionHeading>
        <p className="mt-1 max-w-xl text-body-sm text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function SimpleArchiveDialog({
  title,
  description,
  pending,
  error,
  blocked,
  onConfirm,
  onClose,
}: {
  title: string;
  description: string;
  pending: boolean;
  error: Error | null;
  blocked: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <AlertDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <Notice tone="error">{errorText(error)}</Notice> : null}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onClose} disabled={pending}>
            <Trans>Cancel</Trans>
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            disabled={pending || blocked}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            <Trans>Archive</Trans>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
