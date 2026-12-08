// 编辑态文字链接（documentLink mark）的目标文档预览浮层。
//
// 视觉与行为对齐 documentRef 块引用浮层（kdoc-ref-popover）：标题 + 来源 +
// 摘要正文 + 底部操作行「打开目标 / 更换目标 / 移除引用」。跳转与编辑操作
// 都经由宿主与核心模块：打开目标走 documentReferences.open（真实权限/保存
// 守卫在宿主侧）；更换目标复用宿主引用选择器（onRequestDocumentLink，基于
// occurrenceId 回写同一段文字）；移除引用直接摘除整段 mark。浮层自身只读。

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import {
  isInsideKdocPopover,
  positionKdocPopover,
  renderKdocHtml,
  type KDocNode,
} from "@docfabric/kdoc-renderer";
import type { Editor } from "@tiptap/core";
import { isEventInsideNode } from "../../core/domRoot.ts";
import {
  EDITOR_VISIBILITY_SYNC_EVENT,
  isDomNodeVisibleInEditor,
} from "../../core/domVisibility.ts";
import {
  removeDocumentLinkOccurrence,
  replaceDocumentLinkOccurrence,
  type DocumentLinkRequest,
} from "../../core/documentLinks.ts";
import type { KdocPreviewHostRef } from "../../core/kdocPreview.ts";
import { KdocEditorPortal } from "./EditorPrimitives.tsx";

const sourceLabel = (source: "live" | "draft" | "approved" | undefined) =>
  source === "approved"
    ? "已批准修订"
    : source === "draft"
      ? "最新草稿"
      : source === "live"
        ? "当前草稿"
        : "";

interface LinkPreviewState {
  title: string;
  issue?: string;
  warning?: string;
  source?: string;
  excerptHtml: string | null;
}

export function LinkPreviewPopover({
  trigger,
  documentId,
  blockId,
  occurrenceId,
  host,
  editor,
  editable,
  onRequestDocumentLink,
  onClose,
}: {
  trigger: HTMLElement;
  documentId: string;
  blockId?: string;
  /** 同一段文字的引用标识；缺失（旧文档/异常路径）时隐藏编辑操作。 */
  occurrenceId?: string | null;
  host: KdocPreviewHostRef;
  editor: Editor;
  editable: boolean;
  onRequestDocumentLink?: (request: DocumentLinkRequest) => void;
  onClose: () => void;
}): ReactElement | null {
  const cardRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<LinkPreviewState | null>(null);

  // 解析目标：标题 + 摘要（一次读取；弹层是短暂交互，不做轮询刷新）。
  useEffect(() => {
    const controller = new AbortController();
    const documentReferences = host.current?.documentReferences;
    if (!documentReferences) return;
    documentReferences
      .resolve(documentId, blockId, controller.signal)
      .then(async (result) => {
        if (controller.signal.aborted) return;
        let excerptHtml: string | null = null;
        if (result.excerpt && !result.issue) {
          excerptHtml = renderKdocHtml(result.excerpt.content as KDocNode[], {
            emitIds: false,
            emitBlockIds: false,
            // 弹层是嵌套预览：不产生跳转、不带块 id 进宿主 id 空间。
            suppressLinks: true,
          });
        }
        setState({
          title: result.title,
          issue: result.issue,
          warning: result.warning,
          source: result.excerpt
            ? `${sourceLabel(result.excerpt.source)} · ${result.excerpt.locale}`
            : undefined,
          excerptHtml,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setState({
            title: "",
            issue: "目标不可用或不可见",
            excerptHtml: null,
          });
      });
    return () => controller.abort();
  }, [documentId, blockId, host]);

  // 定位与关闭语义与读者端弹层一致：fixed + 视口钳制，滚动跟随重定位，
  // 触发元素滚出视口即关闭；Escape / 点击外部关闭，弹层内部点击不关闭。
  useLayoutEffect(() => {
    const editorDom = editor.view?.dom;
    if (
      editorDom?.isConnected &&
      !isDomNodeVisibleInEditor(trigger, editorDom)
    ) {
      onClose();
      return;
    }
    const card = cardRef.current;
    if (card) positionKdocPopover(card, trigger);
  }, [trigger, state, editor, onClose]);

  useEffect(() => {
    const onVisibilitySync = () => {
      const editorDom = editor.view?.dom;
      if (
        !trigger.isConnected ||
        (editorDom?.isConnected &&
          !isDomNodeVisibleInEditor(trigger, editorDom))
      ) {
        onClose();
      }
    };
    const editorDom = editor.view?.dom;
    editorDom?.addEventListener(EDITOR_VISIBILITY_SYNC_EVENT, onVisibilitySync);
    editorDom?.addEventListener("toggle", onVisibilitySync, true);
    const onPointerDown = (event: PointerEvent) => {
      if (
        isEventInsideNode(event, cardRef.current) ||
        isEventInsideNode(event, trigger)
      )
        return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const view = window;
    const onScroll = (event: Event) => {
      const card = cardRef.current;
      if (!card || isInsideKdocPopover(event.target)) return;
      const rect = trigger.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > view.innerHeight) {
        onClose();
        return;
      }
      positionKdocPopover(card, trigger);
    };
    const onResize = () => {
      const card = cardRef.current;
      if (card) positionKdocPopover(card, trigger);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("scroll", onScroll, true);
    view.addEventListener("resize", onResize);
    return () => {
      editorDom?.removeEventListener(
        EDITOR_VISIBILITY_SYNC_EVENT,
        onVisibilitySync,
      );
      editorDom?.removeEventListener("toggle", onVisibilitySync, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("scroll", onScroll, true);
      view.removeEventListener("resize", onResize);
    };
  }, [trigger, editor, onClose]);

  const openOriginal = () => {
    const documentReferences = host.current?.documentReferences;
    if (!documentReferences) return;
    void documentReferences.open(documentId, blockId).finally(onClose);
  };

  const replaceTarget = () => {
    if (!occurrenceId || !onRequestDocumentLink) return;
    const request = replaceDocumentLinkOccurrence(editor.view, occurrenceId);
    if (!request) return;
    onRequestDocumentLink(request);
    onClose();
  };

  const removeReference = () => {
    if (!occurrenceId) return;
    if (removeDocumentLinkOccurrence(editor.view, occurrenceId)) onClose();
  };

  const unavailable = Boolean(state?.issue);
  const canEdit = editable && Boolean(occurrenceId);

  return (
    <KdocEditorPortal
      ref={cardRef}
      anchorEl={trigger}
      className="kdoc-ref-popover kdoc-link-popover"
      role="dialog"
      aria-label={state?.title ? `文档预览：${state.title}` : "文档预览"}
      tabIndex={-1}
    >
      <div className="kdoc-ref-popover-head">
        <span className="kdoc-ref-popover-title">
          {state?.title || (unavailable ? "文档预览" : "正在读取目标…")}
        </span>
        {state?.source ? (
          <span className="kdoc-ref-source">{state.source}</span>
        ) : null}
        <button
          type="button"
          className="kdoc-ref-close"
          aria-label="关闭文档预览"
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {state?.warning ? (
        <p className="kdoc-ref-warning">{state.warning}</p>
      ) : null}
      <div className="kdoc-ref-popover-body kdoc-body">
        {unavailable ? (
          <div className="kdoc-missing">
            {state?.title ? state.issue : "目标不可用或不可见"}
          </div>
        ) : state?.excerptHtml ? (
          <div
            // renderKdocHtml 输出经过闭合转义的合同 HTML；links 已被抑制。
            dangerouslySetInnerHTML={{ __html: state.excerptHtml }}
          />
        ) : state ? (
          <div className="kdoc-missing">
            {blockId ? "引用内容不可用。" : "目标文档暂无可预览的正文内容。"}
          </div>
        ) : (
          <div className="kdoc-missing">正在读取目标…</div>
        )}
      </div>
      <div className="kdoc-ref-actions kdoc-link-popover-actions">
        <button
          type="button"
          onClick={openOriginal}
          disabled={!state || unavailable}
        >
          打开目标
        </button>
        {canEdit && onRequestDocumentLink ? (
          <button type="button" onClick={replaceTarget} disabled={unavailable}>
            更换目标
          </button>
        ) : null}
        {canEdit ? (
          <button type="button" onClick={removeReference}>
            移除引用
          </button>
        ) : null}
      </div>
    </KdocEditorPortal>
  );
}
