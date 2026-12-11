import { Trans, useLingui } from "@lingui/react/macro";
import type { BoardTableColumn, TicketWorkflow } from "@rakazo/contracts";
import { BoardTableColumns } from "@rakazo/contracts";
import { Button } from "@rakazo/ui-web";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@rakazo/ui-web/components/ui/dropdown-menu";
import { Columns3 } from "lucide-react";

export function BoardTableColumnMenu({
  columns,
  workflow,
  onChange,
}: {
  columns: BoardTableColumn[];
  workflow?: TicketWorkflow;
  onChange: (columns: BoardTableColumn[]) => void;
}) {
  const { t } = useLingui();
  const options: { key: BoardTableColumn; name: string }[] = [
    { key: "status", name: t`Status` },
    { key: "owner", name: t`Owner` },
    { key: "priority", name: t`Priority` },
    ...(workflow?.fields.map(({ key, name }) => ({ key: `field:${key}` as const, name })) ?? []),
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="secondary" className="app-no-drag" />}>
        <Columns3 />
        <Trans>Table columns</Trans>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-80 overflow-y-auto">
        {options.map(({ key, name }) => {
          const checked = columns.includes(key);
          const next = checked ? columns.filter((column) => column !== key) : [...columns, key];
          return (
            <DropdownMenuCheckboxItem
              key={key}
              checked={checked}
              disabled={!BoardTableColumns.safeParse(next).success}
              onCheckedChange={() => onChange(next)}
              closeOnClick={false}
            >
              {name}
            </DropdownMenuCheckboxItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
