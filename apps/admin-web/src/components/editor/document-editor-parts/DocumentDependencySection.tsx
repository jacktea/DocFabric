import type { DocumentPropertiesPanelProps as PanelProps } from "./DocumentPropertiesPanel.tsx";
import {
  ConsoleIcon,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@docfabric/ui";
import { Button } from "@docfabric/ui/components/button";
import { CopyableId } from "../../patterns/index.ts";
import { EditorIcon } from "@docfabric/kdoc-editor/react";
import { referenceKindIcon } from "./documentEditorConstants.ts";
import {
  buildTargetResourceHash,
  healthContextLabel,
  healthReasonLabel,
  healthReferenceLabel,
  safeExternalHref,
} from "../../../editor/documentReferencesPanel.ts";
import { openSnippetInNewTab } from "../../../editor/previewHost.ts";

export function DocumentDependencySection({ props }: { props: PanelProps }) {
  const {
    projectId,
    d,
    historyOpen,
    previewMode,
    s,
    setAssetPickerMode,
    setModal,
    setSelectedRef,
  } = props;
  const {
    currentDraftPanel,
    detachingBlockId,
    expandedRefIds,
    externalLinksExpanded,
    handleDetachSnippetRefFromPanel,
    health,
    healthRefreshing,
    healthState,
    locateInCurrentDraft,
    locateInOtherContext,
    openTargetResource,
    otherBrokenCount,
    otherHealthContexts,
    refPanelTab,
    refTargetNames,
    resolveEntryTitle,
    setExternalLinksExpanded,
    setHealthAttempt,
    setRefPanelTab,
    snippetApproved,
    toggleRefIdDetails,
    updateSnippetRefRevision,
  } = props.references;
  return (
    <>
      {/* SECTION 4: 正文引用与健康（合并依赖健康与当前草稿引用清单） */}
      <div className="h-px bg-border mb-6" />
      <div
        className="space-y-3 mb-6 text-xs min-w-0"
        aria-label="正文引用与健康"
        data-testid="editor-references-health"
      >
        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="flex items-center gap-1 min-w-0">
            <span className="editor-properties-label">正文引用与健康</span>
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="引用与依赖检测说明"
                  title="引用与依赖检测说明"
                  className="size-5 text-muted-foreground hover:text-foreground"
                >
                  <ConsoleIcon name="help_outline" size={13} />
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                className="w-72 space-y-2 p-3 text-xs leading-relaxed text-muted-foreground"
              >
                <p className="font-medium text-foreground">
                  检测范围与产品规则
                </p>
                <p>
                  仅只读检测当前各语言草稿与当前审核中/已批准
                  Revision；不改变编校状态，也不会自动修复引用。
                </p>
                <p>
                  线上站点（Publication）使用发布时固定的不可变快照，当前引用变化不会影响已发布站点。外链不做联网探测。
                </p>
                <p>
                  复用片段（Snippet）固定在精确已批准修订；显式升级只修改当前草稿并需重新提审。
                </p>
              </PopoverContent>
            </Popover>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1 shrink-0">
            {healthState === "ready" && health && (
              <>
                {health.summary.broken > 0 ? (
                  <span className="inline-flex items-center rounded-full border border-destructive-border bg-destructive-surface px-2 py-0.5 text-[11px] font-medium text-destructive-surface-foreground">
                    {health.summary.broken} 处坏链
                  </span>
                ) : (
                  <span className="inline-flex items-center rounded-full border border-success-border bg-success-surface px-2 py-0.5 text-[11px] font-medium text-success-surface-foreground">
                    引用健康
                  </span>
                )}
                {health.summary.unverified > 0 && (
                  <span className="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                    {health.summary.unverified} 条外链未校验
                  </span>
                )}
              </>
            )}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="重新检测依赖健康"
              title="重新检测"
              disabled={healthState === "loading" || healthRefreshing}
              className="size-5 text-muted-foreground hover:text-foreground"
              onClick={() => setHealthAttempt((value) => value + 1)}
            >
              <ConsoleIcon name="refresh" size={13} />
            </Button>
          </div>
        </div>

        {healthState === "loading" && (
          <div role="status" className="text-xs text-muted-foreground">
            正在检测依赖健康…
          </div>
        )}
        {healthState === "error" && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface/40 px-2.5 py-2 text-xs text-destructive-surface-foreground"
          >
            <span>依赖健康检测暂不可用。</span>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              className="text-primary underline"
              onClick={() => setHealthAttempt((value) => value + 1)}
            >
              重试检测
            </Button>
          </div>
        )}

        {healthState === "ready" &&
          otherBrokenCount > 0 &&
          refPanelTab === "current" && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive-border bg-destructive-surface/40 px-2.5 py-1.5 text-xs text-destructive-surface-foreground">
              <span className="min-w-0 break-words">
                其他语言或修订有 {otherBrokenCount} 处坏链
              </span>
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="shrink-0 text-primary underline"
                onClick={() => setRefPanelTab("other")}
              >
                查看详情 →
              </Button>
            </div>
          )}

        <Tabs
          value={refPanelTab}
          onValueChange={(value) =>
            setRefPanelTab(value === "other" ? "other" : "current")
          }
          className="gap-2.5 min-w-0"
        >
          <TabsList
            aria-label="引用查看范围"
            className="grid h-auto w-full grid-cols-2 p-0.5"
          >
            <TabsTrigger
              value="current"
              className="h-auto px-2 py-1 text-xs min-w-0"
            >
              <span className="truncate">草稿 · {d.locale}</span>
              {currentDraftPanel.brokenCount > 0 ? (
                <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 text-[10px] text-destructive-surface-foreground">
                  {currentDraftPanel.brokenCount}
                </span>
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground">
                  ({currentDraftPanel.entries.length})
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger
              value="other"
              className="h-auto px-2 py-1 text-xs min-w-0"
            >
              <span className="truncate">其他版本</span>
              {otherBrokenCount > 0 ? (
                <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 text-[10px] text-destructive-surface-foreground">
                  {otherBrokenCount} 异常
                </span>
              ) : (
                <span className="shrink-0 text-xs text-muted-foreground">
                  ({otherHealthContexts.length})
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="current" className="space-y-2 min-w-0 mt-0">
            {currentDraftPanel.entries.length === 0 &&
            currentDraftPanel.externalLinks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                当前草稿中暂无引用，也未发现异常引用
              </div>
            ) : (
              <>
                {currentDraftPanel.entries.map((entry) => {
                  const issue = entry.issue;
                  const ref = entry.draftRef;
                  const masked = issue?.reason === "target_unavailable";
                  const broken = entry.status === "broken";
                  const title = resolveEntryTitle(entry);
                  const excerpt = !masked
                    ? issue?.blockExcerpt?.trim() ||
                      ref?.blockExcerpt?.trim() ||
                      ""
                    : "";
                  const iconName = referenceKindIcon[entry.kind] ?? "file-text";
                  const typeLabel = healthReferenceLabel(entry.kind);
                  const targetHref =
                    !masked && entry.targetId
                      ? buildTargetResourceHash({
                          projectId,
                          referenceType: entry.kind,
                          targetId: entry.targetId,
                          locale: d.locale,
                          demo: s.service.demo,
                        })
                      : null;
                  const canOpenDocument =
                    !masked &&
                    Boolean(entry.targetId) &&
                    (entry.kind === "documentRef" ||
                      entry.kind === "documentLink" ||
                      entry.kind === "document_reference");
                  const externalHref =
                    entry.kind === "external_link"
                      ? safeExternalHref(entry.targetId)
                      : null;
                  const showIdToggle =
                    !masked &&
                    (Boolean(entry.targetId) || Boolean(entry.blockId));
                  const idExpanded = Boolean(expandedRefIds[entry.key]);

                  const snippetApprovedRevs =
                    ref?.kind === "snippetRef" && ref.targetId
                      ? snippetApproved[ref.targetId]
                      : undefined;
                  const snippetPinned = ref?.snippetRevision ?? 1;
                  const snippetLatest =
                    snippetApprovedRevs && snippetApprovedRevs.length > 0
                      ? Math.max(...snippetApprovedRevs)
                      : null;
                  const snippetUpgradeable =
                    snippetLatest !== null && snippetLatest > snippetPinned;

                  return (
                    <div
                      key={entry.key}
                      data-block-id={entry.blockId || undefined}
                      className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 text-xs ${
                        broken
                          ? "border-destructive-border bg-destructive-surface/30"
                          : "border-border bg-muted/40"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2 min-w-0">
                        <span className="inline-flex items-center gap-1 font-medium text-muted-foreground min-w-0">
                          <EditorIcon
                            name={iconName}
                            size={13}
                            className="shrink-0"
                          />
                          <span className="truncate">{typeLabel}</span>
                        </span>
                        {broken && issue ? (
                          <span className="shrink-0 rounded-full bg-destructive-surface px-1.5 py-0.5 text-[10px] font-medium text-destructive-surface-foreground border border-destructive-border">
                            {healthReasonLabel(issue.reason, d.locale)}
                          </span>
                        ) : snippetUpgradeable ? (
                          <span className="shrink-0 rounded-full bg-warning-surface px-1.5 py-0.5 text-[10px] font-medium text-warning-surface-foreground border border-warning-border">
                            有新修订 #{snippetLatest}
                          </span>
                        ) : healthState === "ready" ? (
                          <span className="shrink-0 rounded-full bg-success-surface px-1.5 py-0.5 text-[10px] font-medium text-success-surface-foreground border border-success-border">
                            正常
                          </span>
                        ) : null}
                      </div>

                      <div className="font-medium text-foreground break-words line-clamp-2">
                        {title}
                      </div>

                      {ref?.kind === "image" && (
                        <div className="text-xs text-muted-foreground break-words">
                          AltText：
                          {ref.altText === undefined
                            ? "继承素材默认"
                            : ref.altText === ""
                              ? "装饰图片 (留空)"
                              : `「${ref.altText}」`}
                        </div>
                      )}

                      {ref?.kind === "snippetRef" && (
                        <div className="text-xs text-muted-foreground">
                          固定已批准修订 #{snippetPinned}
                          {snippetLatest !== null &&
                            !snippetUpgradeable &&
                            "（已是最新）"}
                        </div>
                      )}

                      {excerpt && (
                        <div className="text-xs text-muted-foreground break-words line-clamp-2">
                          位于：「{excerpt}」
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                        {entry.blockId && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                            onClick={() => locateInCurrentDraft(entry.blockId)}
                          >
                            <ConsoleIcon name="search" size={12} />
                            定位正文
                          </Button>
                        )}
                        {canOpenDocument && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                            onClick={() =>
                              openTargetResource(
                                entry.kind,
                                entry.targetId,
                                entry.anchor,
                                d.locale,
                              )
                            }
                          >
                            <ConsoleIcon name="open_in_new" size={12} />
                            打开目标
                          </Button>
                        )}
                        {!masked &&
                          ref?.kind === "snippetRef" &&
                          ref.targetId && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              data-testid={`snippet-open-${ref.blockId}`}
                              className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                              onClick={() =>
                                openSnippetInNewTab({
                                  projectId,
                                  snippetId: ref.targetId,
                                  locale: d.locale,
                                  demo: s.service.demo,
                                })
                              }
                            >
                              <ConsoleIcon name="open_in_new" size={12} />
                              查看源片段
                            </Button>
                          )}
                        {targetHref && ref?.kind !== "snippetRef" && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                            onClick={() =>
                              openTargetResource(
                                entry.kind,
                                entry.targetId,
                                entry.anchor,
                                d.locale,
                              )
                            }
                          >
                            <ConsoleIcon name="open_in_new" size={12} />
                            {entry.kind === "snippet_reference"
                              ? "查看片段"
                              : entry.kind === "apiRef" ||
                                  entry.kind === "api_reference"
                                ? "查看接口"
                                : "打开素材库"}
                          </Button>
                        )}
                        {externalHref && (
                          <a
                            href={externalHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-1 py-0.5 text-xs text-primary hover:underline"
                          >
                            <ConsoleIcon name="open_in_new" size={12} />
                            访问外链
                          </a>
                        )}
                        {s.writable &&
                          !previewMode &&
                          ref?.kind === "image" && (
                            <>
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                disabled={s.busy}
                                className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setSelectedRef(ref.rawNode);
                                  setAssetPickerMode("replace");
                                }}
                              >
                                更换素材
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                disabled={s.busy}
                                className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setSelectedRef(ref.rawNode);
                                  setModal("edit_reference");
                                }}
                              >
                                编辑 AltText
                              </Button>
                            </>
                          )}
                        {s.writable &&
                          !previewMode &&
                          ref?.kind === "snippetRef" && (
                            <>
                              {snippetUpgradeable && snippetLatest !== null && (
                                <Button
                                  variant="ghost"
                                  size="xs"
                                  type="button"
                                  disabled={s.busy}
                                  data-testid={`snippet-upgrade-${ref.blockId}`}
                                  className="h-auto px-1 py-0.5 text-xs text-primary hover:underline disabled:opacity-40"
                                  onClick={() =>
                                    updateSnippetRefRevision(
                                      ref.blockId,
                                      snippetLatest,
                                    )
                                  }
                                >
                                  升级到 #{snippetLatest}
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                disabled={s.busy}
                                className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                onClick={() => {
                                  setSelectedRef(ref.rawNode);
                                  setModal("edit_reference");
                                }}
                              >
                                切换修订
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                type="button"
                                disabled={
                                  s.busy ||
                                  detachingBlockId === ref.blockId ||
                                  !ref.targetId
                                }
                                data-testid={`snippet-detach-${ref.blockId}`}
                                className="h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-40"
                                onClick={() =>
                                  handleDetachSnippetRefFromPanel(
                                    ref.blockId,
                                    ref.targetId,
                                    snippetPinned,
                                  )
                                }
                              >
                                {detachingBlockId === ref.blockId
                                  ? "正在转换…"
                                  : "转为可编辑内容"}
                              </Button>
                            </>
                          )}
                        {showIdToggle && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-expanded={idExpanded}
                            onClick={() => toggleRefIdDetails(entry.key)}
                            className="ml-auto h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                          >
                            {idExpanded ? "收起 ID" : "ID"}
                          </Button>
                        )}
                      </div>

                      {showIdToggle && idExpanded && (
                        <div className="space-y-1 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
                          {entry.targetId && entry.kind !== "external_link" && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="shrink-0">目标 ID</span>
                              <CopyableId
                                value={entry.targetId}
                                label="目标 ID"
                                truncate={{ head: 6, tail: 4 }}
                              />
                            </div>
                          )}
                          {entry.blockId && (
                            <div className="flex items-center justify-between gap-2">
                              <span className="shrink-0">所在块 ID</span>
                              <CopyableId
                                value={entry.blockId}
                                label="块 ID"
                                truncate={{ head: 6, tail: 4 }}
                              />
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}

                {currentDraftPanel.externalLinks.length > 0 && (
                  <div className="rounded-lg border border-border bg-muted/20 p-2 text-xs">
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-expanded={externalLinksExpanded}
                      onClick={() => setExternalLinksExpanded((prev) => !prev)}
                      className="flex h-auto w-full items-center justify-between gap-2 px-0 py-0.5 text-left text-xs font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
                    >
                      <span>
                        外部链接（未联网校验 ·{" "}
                        {currentDraftPanel.externalLinks.length} 条）
                      </span>
                      <ConsoleIcon
                        name={
                          externalLinksExpanded ? "expand_less" : "expand_more"
                        }
                        size={14}
                      />
                    </Button>
                    {externalLinksExpanded && (
                      <ul className="mt-2 space-y-1.5">
                        {currentDraftPanel.externalLinks.map((ext) => {
                          const href = safeExternalHref(ext.targetId);
                          return (
                            <li
                              key={ext.key}
                              className="min-w-0 rounded border border-border/60 bg-background p-2 space-y-1"
                            >
                              <div className="break-all line-clamp-2 font-medium text-foreground">
                                {ext.targetId}
                              </div>
                              {ext.issue?.blockExcerpt && (
                                <div className="break-words line-clamp-2 text-xs text-muted-foreground">
                                  位于：「{ext.issue.blockExcerpt}」
                                </div>
                              )}
                              <div className="flex flex-wrap items-center gap-2">
                                {ext.blockId && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                    onClick={() =>
                                      locateInCurrentDraft(ext.blockId)
                                    }
                                  >
                                    定位正文
                                  </Button>
                                )}
                                {href && (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 px-1 py-0.5 text-xs text-primary hover:underline"
                                  >
                                    <ConsoleIcon name="open_in_new" size={11} />
                                    访问外链
                                  </a>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </>
            )}
          </TabsContent>
          <TabsContent value="other" className="space-y-2.5 min-w-0 mt-0">
            {healthState !== "ready" ? (
              <div className="text-xs text-muted-foreground">
                {healthState === "loading"
                  ? "正在加载其他语言及修订的检测结果…"
                  : "依赖健康检测失败，请重试后查看其他版本。"}
              </div>
            ) : otherHealthContexts.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
                暂无其他语言变体或已提交修订
              </div>
            ) : (
              otherHealthContexts.map((context) => {
                const contextKey = `${context.kind}-${context.locale}-${context.revision ?? ""}`;
                return (
                  <div key={contextKey} className="space-y-1.5 min-w-0">
                    <div className="flex items-center justify-between gap-2 text-xs font-medium text-foreground">
                      <span className="truncate">
                        {healthContextLabel(context)}
                      </span>
                      <span
                        className={
                          context.summary.broken > 0
                            ? "shrink-0 text-destructive-surface-foreground"
                            : "shrink-0 text-muted-foreground"
                        }
                      >
                        {context.summary.broken > 0
                          ? `${context.summary.broken} 处坏链`
                          : `共 ${context.summary.references} 处 · 正常`}
                        {context.summary.unverified > 0
                          ? ` · ${context.summary.unverified} 未校验`
                          : ""}
                      </span>
                    </div>
                    {context.issues.length === 0 ? (
                      <div className="rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs text-muted-foreground">
                        该版本引用均可解析
                      </div>
                    ) : (
                      <ul className="space-y-1.5">
                        {context.issues.map((issue) => {
                          const masked = issue.reason === "target_unavailable";
                          const targetLabel = masked
                            ? "不可用或无权访问的目标"
                            : issue.targetTitle?.trim() ||
                              refTargetNames[
                                `doc:${context.locale}:${issue.targetId}`
                              ] ||
                              refTargetNames[
                                `doc:${d.locale}:${issue.targetId}`
                              ] ||
                              (issue.referenceType === "external_link"
                                ? issue.targetId
                                : "未命名目标");
                          const excerpt = !masked
                            ? issue.blockExcerpt?.trim() || ""
                            : "";
                          const issueKey = `${contextKey}:${issue.pointer}`;
                          const idExpanded = Boolean(expandedRefIds[issueKey]);
                          const canOpenTarget =
                            !masked &&
                            Boolean(issue.targetId) &&
                            (issue.referenceType === "document_reference" ||
                              buildTargetResourceHash({
                                projectId,
                                referenceType: issue.referenceType,
                                targetId: issue.targetId,
                                locale: context.locale,
                                demo: s.service.demo,
                              }) !== null);
                          const showIdToggle =
                            !masked &&
                            (Boolean(issue.targetId) || Boolean(issue.blockId));

                          return (
                            <li
                              key={issue.pointer}
                              data-block-id={issue.blockId}
                              className={`min-w-0 rounded-lg border p-2.5 space-y-1.5 text-xs ${
                                issue.status === "broken"
                                  ? "border-destructive-border bg-destructive-surface/30"
                                  : "border-border bg-muted/40"
                              }`}
                            >
                              <div className="flex items-start justify-between gap-2 min-w-0">
                                <span className="inline-flex items-center gap-1 text-muted-foreground min-w-0">
                                  <EditorIcon
                                    name={
                                      referenceKindIcon[issue.referenceType] ??
                                      "file-text"
                                    }
                                    size={12}
                                    className="shrink-0"
                                  />
                                  <span className="truncate">
                                    {healthReferenceLabel(issue.referenceType)}
                                  </span>
                                </span>
                                <span
                                  className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium border ${
                                    issue.status === "broken"
                                      ? "border-destructive-border bg-destructive-surface text-destructive-surface-foreground"
                                      : "border-border bg-muted text-muted-foreground"
                                  }`}
                                >
                                  {healthReasonLabel(
                                    issue.reason,
                                    context.locale,
                                  )}
                                </span>
                              </div>

                              <div className="font-medium text-foreground break-words line-clamp-2">
                                {targetLabel}
                              </div>

                              {excerpt && (
                                <div className="text-xs text-muted-foreground break-words line-clamp-2">
                                  位于：「{excerpt}」
                                </div>
                              )}

                              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                  onClick={() =>
                                    locateInOtherContext(context, issue)
                                  }
                                >
                                  <ConsoleIcon name="search" size={12} />
                                  {context.kind === "revision"
                                    ? `查看修订 #${context.revision}`
                                    : issue.blockId
                                      ? `切到 ${context.locale} 并定位`
                                      : `切到 ${context.locale}`}
                                </Button>
                                {canOpenTarget && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    className="h-auto px-1 py-0.5 text-xs text-primary hover:underline"
                                    onClick={() =>
                                      openTargetResource(
                                        issue.referenceType,
                                        issue.targetId,
                                        issue.anchor,
                                        context.locale,
                                      )
                                    }
                                  >
                                    <ConsoleIcon name="open_in_new" size={12} />
                                    打开目标
                                  </Button>
                                )}
                                {showIdToggle && (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="xs"
                                    aria-expanded={idExpanded}
                                    onClick={() => toggleRefIdDetails(issueKey)}
                                    className="ml-auto h-auto px-1 py-0.5 text-xs text-muted-foreground hover:text-foreground hover:underline"
                                  >
                                    {idExpanded ? "收起 ID" : "ID"}
                                  </Button>
                                )}
                              </div>

                              {showIdToggle && idExpanded && (
                                <div className="space-y-1 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
                                  {issue.targetId &&
                                    issue.referenceType !== "external_link" && (
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="shrink-0">
                                          目标 ID
                                        </span>
                                        <CopyableId
                                          value={issue.targetId}
                                          label="目标 ID"
                                          truncate={{ head: 6, tail: 4 }}
                                        />
                                      </div>
                                    )}
                                  {issue.blockId && (
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="shrink-0">
                                        所在块 ID
                                      </span>
                                      <CopyableId
                                        value={issue.blockId}
                                        label="块 ID"
                                        truncate={{ head: 6, tail: 4 }}
                                      />
                                    </div>
                                  )}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {context.issuesTruncated && (
                      <div className="text-xs text-warning-surface-foreground">
                        仅显示前 200 条，计数仍为完整结果。
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </TabsContent>
        </Tabs>

        <div className="pt-2 border-t border-border">
          <Button
            variant="ghost"
            size="xs"
            type="button"
            className="text-xs text-primary hover:underline"
            onClick={() => void historyOpen()}
          >
            查看修订历史 →
          </Button>
        </div>
      </div>
    </>
  );
}
