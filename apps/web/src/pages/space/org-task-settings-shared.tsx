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
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rakazo/ui-web";
import type { ReactNode } from "react";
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

export const STATUS_PALETTE = [
  "#9aa3b2",
  "#3d5afe",
  "#0891b2",
  "#16a34a",
  "#d97706",
  "#e11d48",
  "#7c3aed",
  "#db2777",
  "#0284c7",
  "#4f46e5",
];

export const ROW_ACTION_CLASS =
  "lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100";

export function categoryLabel(category: Category) {
  const { t } = useLingui();
  switch (category) {
    case "triage":
      return t`Triage`;
    case "backlog":
      return t`Backlog`;
    case "unstarted":
      return t`Unstarted`;
    case "started":
      return t`In progress`;
    case "completed":
      return t`Completed`;
    case "canceled":
      return t`Canceled`;
    case "duplicate":
      return t`Duplicate`;
  }
}

export function fieldKindLabel(kind: FieldKind) {
  const { t } = useLingui();
  switch (kind) {
    case "text":
      return t`Text`;
    case "number":
      return t`Number`;
    case "select":
      return t`Single select`;
    case "multiSelect":
      return t`Multiple select`;
    case "boolean":
      return t`Boolean`;
    case "date":
      return t`Date`;
    case "member":
      return t`Member`;
    case "url":
      return t`URL`;
    case "richText":
      return t`Rich text`;
  }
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
        <TableHeader className="bg-surface text-xs text-muted-foreground">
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
