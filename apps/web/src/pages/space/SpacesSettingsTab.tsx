import { Trans } from "@lingui/react/macro";
import { Button, SectionHeading, Spinner } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { Notice } from "../../components/Notice";
import { useSpaceQueries } from "../../lib/query/query";
import { errorText } from "../../lib/query/user-error";

/** Every Space this person can open, each leading to its own settings page. */
export function SpacesSettingsTab() {
  const queries = useSpaceQueries();
  const query = useQuery(queries.spaces.list.queryOptions());
  return (
    <div className="max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <SectionHeading as="h2" variant="heading">
            <Trans>Spaces</Trans>
          </SectionHeading>
          <p className="mt-1 text-body-sm text-muted-foreground">
            <Trans>Each Space keeps its own members, task types and automations.</Trans>
          </p>
        </div>
        <Button variant="secondary">
          <Plus className="size-4" />
          <Trans>New Space</Trans>
        </Button>
      </div>
      {query.error ? <Notice tone="error">{errorText(query.error)}</Notice> : null}
      {query.isPending ? (
        <div className="flex items-center gap-2 py-10 text-body-sm text-muted-foreground">
          <Spinner />
          <Trans>Loading</Trans>
        </div>
      ) : null}
      <div className="mt-4 overflow-hidden rounded-lg border bg-card">
        {query.data?.spaces.map((space) => (
          <Link
            key={space.id}
            to={`/app/board/settings/spaces/${space.id}/general`}
            className="flex items-center justify-between gap-3 border-b px-4 py-3 text-body last:border-b-0 hover:bg-accent"
          >
            <span className="min-w-0">
              <span className="font-medium">{space.name}</span>
              {space.isDefault ? (
                <span className="ml-2 text-xs text-muted-foreground">
                  <Trans>Default</Trans>
                </span>
              ) : null}
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </Link>
        ))}
      </div>
    </div>
  );
}
