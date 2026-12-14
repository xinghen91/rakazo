import { useLingui } from "@lingui/react/macro";
import { ChatMarkdown } from "@rakazo/chat-ui/web";
import { Button, FieldLabel, Textarea } from "@rakazo/ui-web";
import { cn } from "@rakazo/ui-web/lib/utils";
import { Code2, Eye, PenLine } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";

/** Renders Markdown text consistently using the shared ChatMarkdown engine (GFM, tables, code, math, Mermaid). */
export function MarkdownContent({
  text,
  className,
  testId,
}: {
  text: string;
  className?: string;
  testId?: string;
}) {
  return (
    <div
      data-testid={testId}
      dir="auto"
      className={cn("min-w-0 text-body-sm leading-6 text-foreground", className)}
    >
      <ChatMarkdown>{text}</ChatMarkdown>
    </div>
  );
}

/** Read-only Markdown viewer with a quick toggle between rendered Markdown and raw source. */
export function MarkdownSourceViewer({
  text,
  title,
  className,
  maxHeightClassName = "max-h-96",
}: {
  text: string;
  title?: ReactNode;
  className?: string;
  maxHeightClassName?: string;
}) {
  const { t } = useLingui();
  const [showSource, setShowSource] = useState(false);

  return (
    <div className={cn("space-y-2", className)}>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">{title}</div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-caption text-muted-foreground"
          onClick={() => setShowSource((current) => !current)}
        >
          {showSource ? (
            <>
              <Eye className="size-3.5" aria-hidden="true" />
              <span>{t`渲染视图`}</span>
            </>
          ) : (
            <>
              <Code2 className="size-3.5" aria-hidden="true" />
              <span>{t`查看源码`}</span>
            </>
          )}
        </Button>
      </div>
      {showSource ? (
        <pre
          className={cn(
            "overflow-auto whitespace-pre-wrap break-words rounded-xl border border-border/80 bg-muted/40 p-4 font-mono text-caption leading-relaxed text-foreground",
            maxHeightClassName,
          )}
          dir="auto"
        >
          {text}
        </pre>
      ) : (
        <div
          className={cn(
            "overflow-auto rounded-xl border border-border/80 bg-muted/20 px-4 py-3.5",
            maxHeightClassName,
          )}
        >
          <MarkdownContent text={text} />
        </div>
      )}
    </div>
  );
}

/** Editable Markdown field that defaults to rendered preview for existing content and supports toggling edit/preview. */
export function MarkdownEditorField({
  id,
  ariaLabel,
  label,
  value,
  onChange,
  defaultMode,
  resetKey,
  readOnly = false,
  disabled = false,
  maxLength,
  rows,
  placeholder,
  emptyText,
  testId,
  textareaClassName,
  previewClassName,
  headerExtra,
}: {
  id?: string;
  ariaLabel?: string;
  label?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  defaultMode?: "preview" | "edit";
  resetKey?: string;
  readOnly?: boolean;
  disabled?: boolean;
  maxLength?: number;
  rows?: number;
  placeholder?: string;
  emptyText?: string;
  testId?: string;
  textareaClassName?: string;
  previewClassName?: string;
  headerExtra?: ReactNode;
}) {
  const { t } = useLingui();
  const resolvedDefault = defaultMode ?? (value.trim() ? "preview" : "edit");
  const [mode, setMode] = useState<"preview" | "edit">(readOnly ? "preview" : resolvedDefault);

  useEffect(() => {
    setMode(readOnly ? "preview" : resolvedDefault);
    // Reset view mode only when switching target record or toggling readOnly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, readOnly]);

  const canEdit = !readOnly && !disabled;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {label ? <FieldLabel htmlFor={id}>{label}</FieldLabel> : null}
          {headerExtra}
        </div>
        {readOnly ? null : (
          <div
            role="group"
            aria-label={t`显示模式`}
            className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5"
          >
            <button
              type="button"
              data-testid={testId ? `${testId}-preview-toggle` : undefined}
              disabled={disabled}
              onClick={() => setMode("preview")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-caption font-medium transition-colors",
                mode === "preview"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Eye className="size-3" aria-hidden="true" />
              <span>{t`预览`}</span>
            </button>
            <button
              type="button"
              data-testid={testId ? `${testId}-edit-toggle` : undefined}
              disabled={disabled}
              onClick={() => setMode("edit")}
              className={cn(
                "inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-caption font-medium transition-colors",
                mode === "edit"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <PenLine className="size-3" aria-hidden="true" />
              <span>{t`编辑`}</span>
            </button>
          </div>
        )}
      </div>
      {mode === "preview" ? (
        <div
          data-testid={testId}
          onDoubleClick={() => {
            if (canEdit) setMode("edit");
          }}
          title={canEdit ? t`双击编辑 Markdown 内容` : undefined}
          className={cn(
            "min-h-24 rounded-xl border border-border/80 bg-muted/15 px-4 py-3.5 text-body-sm leading-6 text-foreground transition-colors",
            canEdit ? "cursor-text hover:border-border" : undefined,
            previewClassName,
          )}
        >
          {value.trim() ? (
            <MarkdownContent text={value} />
          ) : (
            <p className="text-body-sm text-muted-foreground">
              {emptyText ?? t`暂无内容，点击右上角「编辑」录入 Markdown`}
            </p>
          )}
        </div>
      ) : (
        <Textarea
          id={id}
          aria-label={ariaLabel}
          data-testid={testId}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className={cn("min-h-36 font-mono text-body-sm leading-6", textareaClassName)}
          maxLength={maxLength}
          rows={rows}
          disabled={disabled}
          readOnly={readOnly}
          placeholder={placeholder}
          dir="auto"
        />
      )}
    </div>
  );
}
