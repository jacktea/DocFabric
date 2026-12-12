import type { Dispatch, SetStateAction } from "react";
import {
  ConsoleIcon,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@docfabric/ui";
import { Button } from "@docfabric/ui/components/button";
import type { EditorSession } from "../../../editor/editorSession.ts";
import { stateNames } from "./documentEditorConstants.ts";
import type {
  DeleteVariantTarget,
  EditorModalKind,
} from "./DocumentPropertiesPanel.tsx";

interface EditorLocaleMenuProps {
  s: EditorSession;
  d: EditorSession["snapshot"]["draft"]["value"];
  orderedVariants: EditorSession["snapshot"]["document"]["variants"];
  editorialState: EditorSession["snapshot"]["editorial"]["value"]["editorialState"];
  previewMode: boolean;
  onSwitchLocale?: (locale: string) => void;
  setDeleteVariantTarget: Dispatch<SetStateAction<DeleteVariantTarget | null>>;
  setModal: Dispatch<SetStateAction<EditorModalKind | null>>;
}

export function EditorLocaleMenu({
  s,
  d,
  orderedVariants,
  editorialState,
  previewMode,
  onSwitchLocale,
  setDeleteVariantTarget,
  setModal,
}: EditorLocaleMenuProps) {
  const activeVariant = orderedVariants.find((v) => v.locale === d.locale);
  const activeState = activeVariant?.editorialState ?? editorialState;
  const activePending = activeState === "approved" && s.hasUnapprovedChanges;
  const localeSummaryLabel = `${d.locale} · ${stateNames[activeState]}${
    activeVariant?.approvedRevision ? ` #${activeVariant.approvedRevision}` : ""
  }`;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="h-7 shrink-0 gap-1.5 font-medium text-foreground"
          title={
            activePending
              ? `切换文档语言（当前 ${d.locale} 草稿有未提审修改）`
              : `切换文档语言（当前 ${d.locale}）`
          }
          aria-label={`${localeSummaryLabel}${activePending ? " · 有新修改" : ""} · 切换文档语言`}
          data-testid="locale-dropdown-trigger"
        >
          <ConsoleIcon name="translate" size={13} />
          <span>{localeSummaryLabel}</span>
          {activePending && (
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
          )}
          <ConsoleIcon name="expand_more" size={13} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          文档语言变体（{orderedVariants.length}）
        </DropdownMenuLabel>
        <TooltipProvider delayDuration={150}>
          {orderedVariants.map((v) => {
            const active = v.locale === d.locale;
            const canDeleteLocale =
              s.writable &&
              !previewMode &&
              !s.offline &&
              orderedVariants.length > 1;
            const deleteLocaleReason =
              orderedVariants.length <= 1
                ? "至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」"
                : !s.writable
                  ? "只读或已归档状态不可删除语种"
                  : `删除语言 ${v.locale}`;
            return (
              <div key={v.locale} className="flex items-center gap-1">
                <DropdownMenuItem
                  className={
                    active
                      ? "min-w-0 flex-1 font-semibold text-foreground"
                      : "min-w-0 flex-1"
                  }
                  aria-current={active ? "page" : undefined}
                  data-testid={`locale-tab-${v.locale}`}
                  onSelect={() => {
                    if (!active) onSwitchLocale?.(v.locale);
                  }}
                >
                  <ConsoleIcon
                    name="check"
                    size={13}
                    className={
                      active ? "text-primary opacity-100" : "opacity-0"
                    }
                  />
                  <span className="truncate">
                    {v.locale} · {stateNames[v.editorialState]}
                    {v.approvedRevision ? ` #${v.approvedRevision}` : ""}
                    {v.editorialState === "approved" &&
                    (active ? s.hasUnapprovedChanges : v.hasUnapprovedChanges)
                      ? " · 有新修改"
                      : ""}
                  </span>
                </DropdownMenuItem>
                {s.snapshot.actions.includes("edit") && !previewMode && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="inline-flex shrink-0">
                        <DropdownMenuItem
                          disabled={!canDeleteLocale}
                          aria-label={`删除语言 ${v.locale}`}
                          title={deleteLocaleReason}
                          data-testid={`bar-delete-locale-${v.locale}`}
                          className="px-1.5 text-muted-foreground focus:bg-destructive-surface focus:text-destructive-surface-foreground"
                          onSelect={() =>
                            setDeleteVariantTarget({
                              locale: v.locale,
                              title: v.title,
                              editorialState: v.editorialState,
                              approvedRevision: v.approvedRevision,
                              reviewRevision: v.reviewRevision,
                            })
                          }
                        >
                          <ConsoleIcon name="delete" size={13} />
                        </DropdownMenuItem>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>{deleteLocaleReason}</TooltipContent>
                  </Tooltip>
                )}
              </div>
            );
          })}
        </TooltipProvider>
        {orderedVariants.length <= 1 &&
          s.snapshot.actions.includes("edit") &&
          !previewMode && (
            <p
              className="px-2 py-1 text-xs text-muted-foreground"
              data-testid="locale-last-variant-hint"
            >
              至少保留 1 个活跃语种，如需移除整篇请使用「删除文档」
            </p>
          )}
        {s.writable && !previewMode && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-primary focus:text-primary"
              onSelect={() => setModal("add_variant")}
              data-testid="header-add-locale-btn"
            >
              <ConsoleIcon name="add" size={13} />
              <span>添加语言</span>
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
