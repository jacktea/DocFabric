import React from "react";
import { Button } from "@docfabric/ui";
import { StatusBadge, type StatusTone } from "../patterns/index.ts";
import type { StatusBadgeProps } from "../patterns/StatusBadge.tsx";

export interface ContentEditorHeaderBadge {
  label: string;
  tone: StatusTone;
  variant?: StatusBadgeProps["variant"];
  title?: string;
  testId?: string;
}

export interface ContentEditorHeaderProps {
  barTestId?: string;
  localeSlot: React.ReactNode;
  rightSlot?: React.ReactNode;
  editorialBadge: ContentEditorHeaderBadge;
  syncBadge?: ContentEditorHeaderBadge | null;
  previewMode: boolean;
  saveStatusText?: React.ReactNode;
  saveStatusTestId?: string;
  revisionBaselineText: React.ReactNode;
  revisionBaselineTitle?: string;
  compareDraftAction?: {
    label?: string;
    onClick: () => void;
    testId?: string;
  } | null;
  pendingReviewAction?: {
    label: string;
    onClick: () => void;
    testId?: string;
  } | null;
  children: React.ReactNode;
}

/**
 * Shared canvas header for Document, FAQ, and Snippet editors:
 * compact single-row locale/editorial/save metadata + title/subtitle slot.
 */
export const ContentEditorHeader: React.FC<ContentEditorHeaderProps> = ({
  barTestId,
  localeSlot,
  rightSlot,
  editorialBadge,
  syncBadge,
  previewMode,
  saveStatusText,
  saveStatusTestId,
  revisionBaselineText,
  revisionBaselineTitle,
  compareDraftAction,
  pendingReviewAction,
  children,
}) => {
  return (
    <header className="mb-5 border-b border-border pb-4">
      <div
        className="mb-3 flex items-start justify-between gap-3 text-xs text-muted-foreground"
        data-testid={barTestId}
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5 min-h-7">
          {localeSlot}
          <div
            className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1"
            aria-live="polite"
          >
            <StatusBadge
              tone={editorialBadge.tone}
              variant={editorialBadge.variant}
              title={editorialBadge.title}
              data-testid={editorialBadge.testId}
            >
              {editorialBadge.label}
            </StatusBadge>
            {syncBadge && (
              <StatusBadge
                tone={syncBadge.tone}
                variant={syncBadge.variant}
                title={syncBadge.title}
                data-testid={syncBadge.testId}
              >
                {syncBadge.label}
              </StatusBadge>
            )}
            {!previewMode && saveStatusText !== undefined && (
              <>
                <span className="text-muted-foreground/60">·</span>
                <span
                  data-testid={saveStatusTestId}
                  className="whitespace-nowrap"
                >
                  {saveStatusText}
                </span>
              </>
            )}
            <span className="text-muted-foreground/60">·</span>
            <span className="whitespace-nowrap" title={revisionBaselineTitle}>
              {revisionBaselineText}
            </span>
            {!previewMode && compareDraftAction && (
              <>
                <span className="text-muted-foreground/60">·</span>
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  data-testid={compareDraftAction.testId}
                  onClick={compareDraftAction.onClick}
                  className="h-auto px-0.5 py-0 text-xs font-medium text-primary hover:bg-transparent hover:underline"
                >
                  {compareDraftAction.label ?? "对比差异"}
                </Button>
              </>
            )}
            {pendingReviewAction && (
              <>
                <span className="text-muted-foreground/60">·</span>
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  data-testid={pendingReviewAction.testId}
                  onClick={pendingReviewAction.onClick}
                  className="h-auto px-0.5 py-0 text-xs font-medium text-primary hover:bg-transparent hover:underline"
                >
                  {pendingReviewAction.label}
                </Button>
              </>
            )}
          </div>
        </div>
        {rightSlot && <div className="shrink-0">{rightSlot}</div>}
      </div>
      {children}
    </header>
  );
};
