import React from "react";
import {
  Button,
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@docfabric/ui";
import type { KdocEditorVariant } from "@docfabric/kdoc-editor";
import type { EditorWidthMode } from "../layout/layoutPreferences.tsx";
import { EditorVariantToggle } from "./EditorVariantToggle.tsx";
import { EditorWidthToggle } from "./EditorWidthToggle.tsx";
import { EditorZenControls } from "./EditorZenControls.tsx";
import {
  EditorPropertiesToggle,
  type useEditorProperties,
} from "./EditorProperties.tsx";

type PropertiesPanelHandle = ReturnType<typeof useEditorProperties>;

export interface ContentEditorReviewAction {
  label?: string;
  title?: string;
  testId?: string;
  onClick: () => void;
}

export interface ContentEditorActionBarProps {
  leftSlot?: React.ReactNode;
  zenMode: boolean;
  onZenModeChange: (zen: boolean) => void;
  editorWidthMode: EditorWidthMode;
  onEditorWidthModeChange: (mode: EditorWidthMode) => void;
  editorVariant?: KdocEditorVariant;
  onEditorVariantChange?: (variant: KdocEditorVariant) => void;
  previewMode: boolean;
  onTogglePreview: () => void;
  hasOpenOverlay: boolean;
  undoDisabled?: boolean;
  onUndo: () => void;
  redoDisabled?: boolean;
  onRedo: () => void;
  zenSaveStatusTestId?: string;
  zenSaveStatusText: React.ReactNode;
  saveDisabled?: boolean;
  onSave: () => void;
  submitReady: boolean;
  submitDisabled?: boolean;
  submitTitle?: string;
  onSubmit: () => void;
  reviewAction?: ContentEditorReviewAction | null;
  onOpenHistory: () => void;
  historyTestId?: string;
  exportSlot?: React.ReactNode;
  annotationSlot?: React.ReactNode;
  moreMenuItems?: React.ReactNode;
  moreTriggerRef?: React.RefObject<HTMLButtonElement | null>;
  moreTestId?: string;
  moreAriaLabel?: string;
  propertiesPanel: PropertiesPanelHandle;
}

/**
 * Shared 40px action bar aligned across Document, FAQ, and Snippet editors.
 */
export const ContentEditorActionBar: React.FC<ContentEditorActionBarProps> = ({
  leftSlot,
  zenMode,
  onZenModeChange,
  editorWidthMode,
  onEditorWidthModeChange,
  editorVariant,
  onEditorVariantChange,
  previewMode,
  onTogglePreview,
  hasOpenOverlay,
  undoDisabled = false,
  onUndo,
  redoDisabled = false,
  onRedo,
  zenSaveStatusTestId = "zen-save-status",
  zenSaveStatusText,
  saveDisabled = false,
  onSave,
  submitReady,
  submitDisabled = false,
  submitTitle,
  onSubmit,
  reviewAction,
  onOpenHistory,
  historyTestId,
  exportSlot,
  annotationSlot,
  moreMenuItems,
  moreTriggerRef,
  moreTestId = "editor-more-menu",
  moreAriaLabel = "更多操作",
  propertiesPanel,
}) => {
  return (
    <div className="editor-actionbar">
      {!zenMode && leftSlot && (
        <>
          {leftSlot}
          <span className="mx-1 h-4 w-px bg-border" aria-hidden="true" />
        </>
      )}
      {!previewMode && (
        <>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label="撤销"
            title="撤销"
            disabled={undoDisabled}
            onClick={onUndo}
          >
            <ConsoleIcon name="undo" size={14} className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-xs"
            type="button"
            aria-label="重做"
            title="重做"
            disabled={redoDisabled}
            onClick={onRedo}
          >
            <ConsoleIcon name="redo" size={14} className="size-3.5" />
          </Button>
        </>
      )}
      <EditorWidthToggle
        mode={editorWidthMode}
        onModeChange={onEditorWidthModeChange}
      />
      {!previewMode && (
        <EditorVariantToggle
          variant={editorVariant}
          onVariantChange={onEditorVariantChange}
        />
      )}
      <EditorZenControls
        zenMode={zenMode}
        onZenModeChange={onZenModeChange}
        previewMode={previewMode}
        hasOpenOverlay={hasOpenOverlay}
      />
      <Button
        type="button"
        variant={previewMode ? "secondary" : "ghost"}
        size="xs"
        aria-pressed={previewMode}
        data-testid="editor-preview-toggle"
        title={previewMode ? "退出预览并回到编辑 (Esc)" : "切换到只读预览模式"}
        onClick={onTogglePreview}
        className={
          previewMode
            ? "gap-1.5 border border-primary/30 bg-accent text-accent-foreground font-medium shadow-xs"
            : "gap-1 text-muted-foreground hover:text-foreground"
        }
      >
        <ConsoleIcon name={previewMode ? "edit" : "visibility"} size={14} />
        <span>{previewMode ? "退出预览" : "预览"}</span>
      </Button>
      <span className="flex-1" />
      {zenMode ? (
        !previewMode && (
          <>
            <span
              data-testid={zenSaveStatusTestId}
              className="editor-toolbar-status"
            >
              {zenSaveStatusText}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={saveDisabled}
              onClick={onSave}
            >
              保存草稿
            </Button>
          </>
        )
      ) : (
        <>
          {!previewMode && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={saveDisabled}
                onClick={onSave}
              >
                保存草稿
              </Button>
              <Button
                type="button"
                variant={submitReady ? "default" : "outline"}
                size="xs"
                disabled={submitDisabled}
                title={submitTitle}
                onClick={onSubmit}
              >
                <ConsoleIcon name="send" size={14} />
                <span>提交审核</span>
              </Button>
            </>
          )}
          {reviewAction && (
            <Button
              type="button"
              variant="secondary"
              size="xs"
              data-testid={reviewAction.testId}
              title={reviewAction.title}
              onClick={reviewAction.onClick}
            >
              <ConsoleIcon name="fact_check" size={14} />
              <span>{reviewAction.label ?? "审阅修订"}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-testid={historyTestId}
            onClick={onOpenHistory}
          >
            <ConsoleIcon name="history" size={14} />
            <span>修订历史</span>
          </Button>
          {exportSlot}
          {annotationSlot}
          {moreMenuItems && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={moreTriggerRef}
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-label={moreAriaLabel}
                  data-testid={moreTestId}
                >
                  <ConsoleIcon name="more_horiz" size={14} />
                  <span>更多</span>
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {moreMenuItems}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <EditorPropertiesToggle panel={propertiesPanel} />
        </>
      )}
    </div>
  );
};

export interface ContentEditorPreviewBannerProps {
  description: React.ReactNode;
  onExitPreview: () => void;
}

/**
 * Shared read-only preview banner across Document, FAQ, and Snippet editors.
 */
export const ContentEditorPreviewBanner: React.FC<
  ContentEditorPreviewBannerProps
> = ({ description, onExitPreview }) => {
  return (
    <div
      role="status"
      data-testid="preview-banner"
      className="px-4 py-2.5 bg-muted text-foreground text-xs sm:text-sm border-b border-border flex flex-wrap items-center justify-between gap-x-3 gap-y-1"
    >
      <span>{description}</span>
      <Button type="button" variant="outline" size="xs" onClick={onExitPreview}>
        退出预览 (Esc)
      </Button>
    </div>
  );
};
