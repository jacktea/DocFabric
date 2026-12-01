import React, { useEffect, useRef } from "react";
import { Badge, Button, ConsoleIcon } from "@docfabric/ui";
import type {
  AnnotationClickHit,
  AnnotationSelectContext,
} from "@docfabric/kdoc-editor/core";
import type { DocumentAnnotationThread } from "../../services/annotationService.ts";
import { formatAnnotationAnchorQuote } from "./annotationMentionModel.ts";

export interface AnnotationOverlapPickerProps {
  hits: readonly AnnotationClickHit[];
  context: AnnotationSelectContext;
  threads: readonly DocumentAnnotationThread[];
  onSelectThread: (threadId: string) => void;
  onClose: () => void;
}

/**
 * Compact floating selector shown when a click on document highlights hits
 * multiple overlapping annotation threads.
 */
export const AnnotationOverlapPicker: React.FC<
  AnnotationOverlapPickerProps
> = ({ hits, context, threads, onSelectThread, onClose }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const firstBtn =
      containerRef.current?.querySelector<HTMLButtonElement>("button");
    firstBtn?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (
        containerRef.current &&
        e.target instanceof Node &&
        !containerRef.current.contains(e.target)
      ) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
    };
  }, [onClose]);

  const byId = new Map(threads.map((t) => [t.threadId, t]));

  const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(
    12,
    Math.min(
      (context.rect?.left ?? context.clientX) - 8,
      Math.max(12, viewportW - 316),
    ),
  );
  const top = Math.max(
    12,
    Math.min(
      (context.rect?.bottom ?? context.clientY) + 8,
      Math.max(12, viewportH - 260),
    ),
  );

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="选择重叠的批注线程"
      data-testid="annotation-overlap-picker"
      style={{ top, left }}
      className="fixed z-50 w-72 rounded-lg border border-border bg-popover p-2 text-popover-foreground shadow-xl"
    >
      <div className="mb-1.5 flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold text-muted-foreground">
          此处有 {hits.length} 条重叠批注
        </span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="关闭重叠批注选择"
          onClick={onClose}
        >
          <ConsoleIcon name="close" size={13} />
        </Button>
      </div>
      <div className="max-h-56 space-y-1 overflow-y-auto">
        {hits.map((hit) => {
          const thread = byId.get(hit.threadId);
          const rootComment = thread?.comments[0];
          const quoteInfo = formatAnnotationAnchorQuote(hit.anchor);
          return (
            <Button
              key={hit.threadId}
              type="button"
              variant="ghost"
              size="sm"
              data-testid={`annotation-overlap-item-${hit.threadId}`}
              className="h-auto w-full flex-col items-start gap-1 rounded-md border border-transparent px-2 py-1.5 text-left hover:border-border hover:bg-muted/60"
              onClick={() => {
                onSelectThread(hit.threadId);
                onClose();
              }}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-foreground">
                  {thread?.createdBy?.displayName ?? "已移除成员"}
                </span>
                <Badge
                  variant={hit.status === "open" ? "warning" : "success"}
                  className="shrink-0 px-1.5 py-0 text-[10px]"
                >
                  {hit.status === "open" ? "未解决" : "已解决"}
                </Badge>
              </div>
              <span className="line-clamp-1 w-full text-[11px] text-muted-foreground">
                “{quoteInfo.quote}”
              </span>
              {rootComment && (
                <span className="line-clamp-1 w-full text-[11px] text-foreground/90">
                  {rootComment.body}
                </span>
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
};
