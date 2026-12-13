import { SectionHeading } from "@rakazo/ui-web";
import type { ReactNode } from "react";
import { SettingsCard } from "../../../components/settings/SettingsRows";

/** The heading block every settings page shares: a title, one line of purpose, and its actions. */
export function SettingsSection({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <SectionHeading
            as="h2"
            variant="heading"
            data-testid="settings-section-title"
            className="text-heading2"
          >
            {title}
          </SectionHeading>
          {description ? (
            <p className="mt-1 text-body-sm text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

/** One titled card of settings, as HiFox's settings pages group them. */
export function SettingsCardBlock({
  title,
  description,
  actions,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <SettingsCard className="bg-card p-0">
      <header className="flex min-h-12 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div className="min-w-0">
          <SectionHeading as="h3" variant="title">
            {title}
          </SectionHeading>
          {description ? (
            <p className="mt-0.5 text-caption text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
      </header>
      <div className="p-4">{children}</div>
    </SettingsCard>
  );
}

/** A read-only note for a member who may see a setting but not change it. */
export function ReadOnlyNotice({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-border bg-muted/50 px-3 py-2 text-caption text-muted-foreground">
      {children}
    </p>
  );
}
