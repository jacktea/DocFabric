import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import type { JSONContent } from "@tiptap/core";
import { undo, redo } from "@tiptap/pm/history";
import { EditorSession } from "../../editor/editorSession.ts";
import {
  editorExtensions,
  editorJSON,
  contentForEditor,
  insertKinds,
  blockContent,
  newBlockId,
} from "../../editor/extensions.ts";
import {
  HttpEditorService,
  type EditorService,
  type Revision,
} from "../../services/editorService.ts";
import { FixtureEditorService } from "../../fixtures/editorFixture.ts";
import { EditorDialog } from "./EditorDialog.tsx";
import "./editor.css";

const stateNames = {
  draft: "草稿",
  in_review: "审核中",
  approved: "已批准",
  archived: "已归档",
};
const actionClass = "editor-action";
export function DocumentEditor({
  documentId,
  locale = "zh-CN",
  context,
  projectId,
  demo = false,
  scenario = "",
}: {
  documentId: string;
  locale?: string;
  context?: string | null;
  projectId: string;
  demo?: boolean;
  scenario?: string;
}) {
  const initialService = useMemo(
    () => (demo ? new FixtureEditorService(scenario) : new HttpEditorService()),
    [demo, scenario],
  );
  const [service, setService] = useState<EditorService>(initialService);
  const [session, setSession] = useState<EditorSession | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [connection, setConnection] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setSession(null);
    setError("");
    service
      .load(documentId, locale, demo ? undefined : projectId)
      .then((snapshot) => {
        if (live) setSession(new EditorSession(service, snapshot, context));
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
    // Context selection is local to the loaded identity, never a reason to reload the WorkingCopy.
  }, [service, documentId, locale, projectId, attempt, demo]);
  return (
    <main className="document-editor flex-1 min-w-0 flex flex-col overflow-hidden bg-white">
      {service.demo && (
        <div className="px-4 py-1 bg-amber-50 text-amber-900 text-xs border-b">
          演示模式 · 数据仅保存在当前页面内存中{" "}
          <button
            className="underline ml-3"
            onClick={() => {
              if (
                session &&
                (session.dirty || session.busy || session.pendingOperation) &&
                !confirm("连接其他服务将离开当前草稿，确定继续？")
              )
                return;
              setConnection(true);
            }}
          >
            连接 Core API
          </button>
        </div>
      )}
      {loading ? (
        <div
          role="status"
          aria-label="正在加载编辑器"
          className="animate-pulse p-12 space-y-6"
        >
          <div className="h-7 w-2/3 bg-slate-100 rounded" />
          <div className="h-4 bg-slate-100 rounded" />
          <div className="h-32 bg-slate-100 rounded" />
        </div>
      ) : error ? (
        <div role="alert" className="p-12 space-y-5">
          <h1 className="text-xl font-semibold">无法打开文档</h1>
          <p>{error}</p>
          <button
            className={actionClass}
            onClick={() => setAttempt((x) => x + 1)}
          >
            重试加载
          </button>
          <button className={actionClass} onClick={() => setConnection(true)}>
            连接 Core API
          </button>
        </div>
      ) : (
        session && (
          <EditorWorkspace
            key={`${documentId}/${locale}/${attempt}`}
            session={session}
            onReload={() => setAttempt((x) => x + 1)}
          />
        )
      )}
      {connection && (
        <EditorDialog
          title="连接 Core API"
          onClose={() => setConnection(false)}
        >
          <form
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              const f = new FormData(event.currentTarget);
              setService(
                new HttpEditorService(
                  String(f.get("base")),
                  String(f.get("token")),
                ),
              );
              setConnection(false);
            }}
          >
            <p className="text-sm text-slate-500">
              凭证仅用于当前页面内存。使用当前路由中的 Document ID 和 Locale。
            </p>
            <label className="block">
              API 地址
              <input
                autoFocus
                required
                name="base"
                defaultValue="/api/v1"
                className="editor-input"
              />
            </label>
            <label className="block">
              Bearer 凭证
              <input
                required
                name="token"
                type="password"
                autoComplete="off"
                className="editor-input"
              />
            </label>
            <button className="editor-primary">连接并加载</button>
          </form>
        </EditorDialog>
      )}
    </main>
  );
}

function EditorWorkspace({
  session: s,
  onReload,
}: {
  session: EditorSession;
  onReload: () => void;
}) {
  const [, render] = useState(0);
  const refresh = useCallback(() => render((x) => x + 1), []);
  const [contextOpen, setContextOpen] = useState(false);
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [focus, setFocus] = useState(false);
  const [menu, setMenu] = useState<"insert" | "block" | null>(null);
  const [modal, setModal] = useState<
    "submit" | "archive" | "history" | "compare" | null
  >(null);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [comparison, setComparison] = useState("");
  const [selection, setSelection] = useState(false);
  const [notice, setNotice] = useState("");
  const [linkOpen, setLinkOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const initialContent = useMemo(() => contentForEditor(s.content()), [s]);
  const editor = useEditor(
    {
      extensions: editorExtensions,
      content: initialContent,
      editable: s.writable,
      enableContentCheck: true,
      editorProps: {
        attributes: {
          "aria-label": "文档正文",
          role: "textbox",
          "aria-multiline": "true",
          spellcheck: "false",
        },
        handleKeyDown: (view, event) => {
          if (
            event.key === "/" &&
            !event.isComposing &&
            view.state.selection.$from.parent.textContent === ""
          ) {
            event.preventDefault();
            setMenu("insert");
            return true;
          }
          return false;
        },
      },
      onUpdate: ({ editor: e }) => {
        try {
          s.change(s.draft.title, editorJSON(e));
        } catch {
          /* validation banner retains input */
        }
        refresh();
      },
      onSelectionUpdate: ({ editor: e }) => {
        setSelection(!e.state.selection.empty);
        refresh();
      },
    },
    [s],
  );
  const run = useCallback(
    async (operation: () => Promise<unknown>) => {
      try {
        const result = operation();
        refresh();
        await result;
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "操作失败");
      } finally {
        refresh();
      }
    },
    [refresh],
  );
  useEffect(() => {
    editor?.setEditable(s.writable && !s.busy && !s.pendingOperation);
  }, [editor, s, s.busy, s.pendingOperation, s.writable]);
  useEffect(() => {
    if (!s.dirty || s.blocked || s.busy || !s.writable) return;
    const timer = setTimeout(() => {
      void run(() => s.save());
    }, 1200);
    return () => clearTimeout(timer);
  });
  useEffect(() => {
    let acceptedHash = window.location.hash;
    const pending = () => s.dirty || s.busy || s.pendingOperation;
    const unload = (event: BeforeUnloadEvent) => {
      if (pending()) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const navigate = (event: HashChangeEvent) => {
      if (
        window.location.hash !== acceptedHash &&
        pending() &&
        !window.confirm("草稿尚未保存或操作结果待确认，确定离开？")
      ) {
        history.replaceState(null, "", acceptedHash);
        event.stopImmediatePropagation();
        return;
      }
      acceptedHash = window.location.hash;
    };
    const keyboard = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void run(() => s.save());
      }
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("hashchange", navigate, true);
    window.addEventListener("keydown", keyboard);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("hashchange", navigate, true);
      window.removeEventListener("keydown", keyboard);
    };
  }, [s, run]);
  useEffect(() => {
    if (menu)
      menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);
  useEffect(() => {
    if (!editor) return;
    const open = (event: Event) => {
      if (s.writable && !s.busy && !s.pendingOperation)
        setMenu((event as CustomEvent).detail);
    };
    editor.view.dom.addEventListener("docfabric:block-menu", open);
    return () =>
      editor.view.dom.removeEventListener("docfabric:block-menu", open);
  }, [editor, s]);
  if (!editor) return null;
  const d = s.snapshot.draft.value;
  const disabled = !s.writable || s.busy || s.pendingOperation;
  const closeMenu = () => {
    setMenu(null);
    editor.commands.focus();
  };
  const insert = (kind: string) => {
    const { $from } = editor.state.selection;
    const pos = $from.depth > 0 ? $from.before(1) : 0;
    const node = editor.state.doc.nodeAt(pos);
    const replace = node?.type.name === "paragraph" && node.content.size === 0;
    editor
      .chain()
      .focus()
      .insertContentAt(
        {
          from: replace ? pos : pos + (node?.nodeSize ?? 0),
          to: replace ? pos + node!.nodeSize : pos + (node?.nodeSize ?? 0),
        },
        blockContent(kind),
      )
      .run();
    closeMenu();
  };
  const blockAction = (action: "duplicate" | "delete" | "up" | "down") => {
    const { $from } = editor.state.selection,
      index = $from.index(0);
    if (index >= editor.state.doc.childCount) {
      closeMenu();
      return;
    }
    const pos = $from.depth ? $from.before(1) : 0,
      node = editor.state.doc.child(index);
    const tr = editor.state.tr;
    if (action === "delete") tr.delete(pos, pos + node.nodeSize);
    if (action === "duplicate") {
      const fresh = (value: JSONContent): JSONContent => ({
        ...value,
        ...(value.attrs?.id
          ? { attrs: { ...value.attrs, id: newBlockId() } }
          : {}),
        ...(value.content ? { content: value.content.map(fresh) } : {}),
      });
      tr.insert(
        pos + node.nodeSize,
        editor.schema.nodeFromJSON(fresh(node.toJSON())),
      );
    }
    if (action === "up" && index > 0)
      tr.delete(pos, pos + node.nodeSize).insert(
        pos - editor.state.doc.child(index - 1).nodeSize,
        node,
      );
    if (action === "down" && index < editor.state.doc.childCount - 1)
      tr.delete(pos, pos + node.nodeSize).insert(
        pos + editor.state.doc.child(index + 1).nodeSize,
        node,
      );
    editor.view.dispatch(tr);
    closeMenu();
  };
  const historyOpen = async () => {
    setModal("history");
    setHistoryError("");
    try {
      setRevisions(await s.service.history(d.documentId, d.locale));
    } catch (e) {
      setHistoryError(e instanceof Error ? e.message : "历史读取失败");
    }
  };
  const compare = async () => {
    setModal("compare");
    setComparison("正在读取服务器草稿…");
    try {
      const server = await s.service.load(d.documentId, d.locale);
      setComparison(JSON.stringify(server.draft.value, null, 2));
    } catch (e) {
      setComparison(e instanceof Error ? e.message : "服务器版本读取失败");
    }
  };
  return (
    <>
      <div className="editor-actionbar border-b flex items-center flex-wrap gap-1 px-3 py-2">
        <button
          className={actionClass}
          aria-label="撤销"
          disabled={disabled || !undo(editor.state)}
          onClick={() => undo(editor.state, editor.view.dispatch)}
        >
          ↶
        </button>
        <button
          className={actionClass}
          aria-label="重做"
          disabled={disabled || !redo(editor.state)}
          onClick={() => redo(editor.state, editor.view.dispatch)}
        >
          ↷
        </button>
        <button
          className={actionClass}
          aria-pressed={focus}
          onClick={() => {
            setFocus(!focus);
            setPropertiesOpen(focus);
          }}
        >
          专注
        </button>
        <button
          className={actionClass}
          aria-expanded={contextOpen}
          onClick={() => setContextOpen(!contextOpen)}
        >
          空间上下文
        </button>
        <span className="flex-1" />
        <button
          className={actionClass}
          disabled={!s.writable || s.busy || s.blocked || !s.dirty}
          onClick={() => void run(() => s.save())}
        >
          保存草稿
        </button>
        <button
          className="editor-primary"
          disabled={!s.canSubmit || s.busy || s.blocked || s.pendingOperation}
          onClick={() => setModal("submit")}
        >
          提交审核
        </button>
        <button className={actionClass} onClick={() => void historyOpen()}>
          修订历史
        </button>
        <button
          className={actionClass}
          disabled={!s.writable || s.busy || s.pendingOperation}
          onClick={() => setModal("archive")}
        >
          归档
        </button>
        <button
          className={actionClass}
          aria-expanded={propertiesOpen}
          onClick={() => setPropertiesOpen(!propertiesOpen)}
        >
          属性
        </button>
      </div>
      {(s.error || notice) && (
        <div
          role="alert"
          className="p-3 bg-rose-50 text-rose-900 text-sm border-b space-x-3"
        >
          <span>{s.error || notice}</span>
          <button className="underline" onClick={() => void compare()}>
            比较服务器草稿
          </button>
          {s.pendingArchive ? (
            <button
              className="underline"
              onClick={() => {
                setNotice("");
                void run(() => s.retryArchive());
              }}
            >
              重试同一归档
            </button>
          ) : s.pendingSubmission ? (
            <button
              className="underline"
              onClick={() => {
                setNotice("");
                void run(() => s.retrySubmit());
              }}
            >
              重试同一提审
            </button>
          ) : (
            <button
              className="underline"
              onClick={() => {
                setNotice("");
                void run(() => s.retrySave());
              }}
            >
              用原基准重试保存
            </button>
          )}
          <button
            className="underline"
            onClick={() => {
              if (confirm("丢弃本地输入并重新加载服务器草稿？")) onReload();
            }}
          >
            放弃本地并重新加载
          </button>
        </div>
      )}
      {!s.writable && (
        <div role="status" className="p-3 bg-slate-100 text-sm">
          {s.snapshot.frozen
            ? "已归档 · 文档、空间或项目已冻结，只读查看"
            : "只读 · 当前没有编辑权限"}
        </div>
      )}
      <div className="editor-columns flex-1 flex min-h-0 overflow-hidden">
        {contextOpen && !focus && (
          <aside
            className="editor-context border-r bg-slate-50/60 p-4 overflow-y-auto"
            aria-label="Space Context"
          >
            <h2 className="font-semibold text-sm mb-4">空间内容上下文</h2>
            <p className="text-xs text-slate-500 mb-3">
              {s.snapshot.spaceName}
            </p>
            <a
              className="text-xs text-indigo-700"
              href={`#/project/${s.snapshot.document.projectId}/spaces?spaceId=${s.snapshot.document.spaceId}&tab=structure`}
            >
              管理空间结构 ↗
            </a>
            <p className="text-xs mt-5 text-slate-500">当前文档的所在位置</p>
            {s.snapshot.collections.length ? (
              s.snapshot.collections.map((c) => (
                <button
                  key={c.collectionId}
                  className={`context-occurrence ${s.activeContext === c.collectionId ? "active" : ""}`}
                  aria-pressed={s.activeContext === c.collectionId}
                  onClick={() => {
                    s.selectContext(c.collectionId);
                    refresh();
                  }}
                >
                  <span className="block text-xs mb-2">
                    ▱ {c.name}
                    {s.snapshot.document.membership.primaryCollectionId ===
                    c.collectionId
                      ? " ★ 主"
                      : ""}
                  </span>
                  <span className="text-sm">▤ {s.draft.title}</span>
                  <small className="block mt-2">
                    {s.activeContext === c.collectionId
                      ? "当前活动上下文"
                      : "同一文档"}
                  </small>
                </button>
              ))
            ) : (
              <button
                className="context-occurrence active"
                onClick={() => {
                  s.selectContext(null);
                  refresh();
                }}
              >
                Space 根节点 · 当前文档
              </button>
            )}
            {s.snapshot.collections.length > 0 && !s.activeContext && (
              <p className="text-xs text-slate-500">尚未选择活动上下文</p>
            )}
          </aside>
        )}
        <section
          className="editor-canvas flex-1 min-w-0 overflow-y-auto"
          aria-label="文档编辑区域"
        >
          <div className="editor-page mx-auto max-w-3xl px-10 py-9">
            <header className="mb-8 border-b pb-6">
              <div
                className="flex flex-wrap gap-2 text-xs text-slate-500 mb-4"
                aria-live="polite"
              >
                <span className="text-amber-700">
                  {stateNames[s.snapshot.editorial.value.editorialState]}
                </span>
                <span>·</span>
                <span data-testid="save-status">
                  {s.busy
                    ? "处理中…"
                    : s.savingDraft
                      ? "正在保存…"
                      : s.blocked
                        ? "保存已暂停"
                        : s.dirty
                          ? "未保存"
                          : "已保存"}
                </span>
                <span>
                  · 基于批准修订{" "}
                  {d.approvedRevision ? `#${d.approvedRevision}` : "无"}
                </span>
              </div>
              <input
                ref={titleRef}
                aria-label="文档标题"
                className="editor-title w-full text-3xl font-bold tracking-tight outline-none bg-transparent"
                value={s.draft.title}
                disabled={disabled}
                onChange={(e) => {
                  try {
                    s.change(e.target.value, editorJSON(editor));
                  } catch {
                    /* report inline */
                  }
                  refresh();
                }}
              />
              <p className="text-xs text-slate-400 mt-4">
                {s.snapshot.spaceName} /{" "}
                {s.snapshot.collections.find(
                  (c) => c.collectionId === s.activeContext,
                )?.name ??
                  (s.snapshot.collections.length
                    ? "未选择目录上下文"
                    : "Space 根节点")}
              </p>
            </header>
            {editor.isEmpty && (
              <p className="text-sm text-slate-400 mb-4">
                从这里开始。输入内容，或输入 “/” 插入内容…
              </p>
            )}
            {!disabled && (
              <div
                className="block-controls flex gap-1 mb-2"
                aria-label="当前块操作"
              >
                <button
                  className={actionClass}
                  aria-label="插入内容块"
                  aria-expanded={menu === "insert"}
                  onClick={() => setMenu(menu === "insert" ? null : "insert")}
                >
                  ＋
                </button>
                <button
                  className={actionClass}
                  aria-label="块菜单"
                  aria-expanded={menu === "block"}
                  onClick={() => setMenu(menu === "block" ? null : "block")}
                >
                  ⠿
                </button>
                {editor.isActive("codeBlock") && (
                  <label className="text-xs">
                    代码语言{" "}
                    <select
                      aria-label="代码语言"
                      value={editor.getAttributes("codeBlock").language ?? ""}
                      onChange={(e) =>
                        editor.commands.updateAttributes("codeBlock", {
                          language: e.target.value || undefined,
                        })
                      }
                    >
                      <option value="">纯文本</option>
                      <option>shell</option>
                      <option>javascript</option>
                      <option>json</option>
                    </select>
                  </label>
                )}
                {editor.isActive("table") && (
                  <button
                    className={actionClass}
                    onClick={() => {
                      const { $from } = editor.state.selection;
                      for (let depth = $from.depth; depth > 0; depth--) {
                        const table = $from.node(depth);
                        if (table.type.name !== "table") continue;
                        const cols = table.lastChild!.childCount;
                        const template = blockContent("table").content![0];
                        template.content = Array.from({ length: cols }, () => ({
                          type: "tableCell",
                          attrs: { id: newBlockId() },
                          content: [
                            { type: "paragraph", attrs: { id: newBlockId() } },
                          ],
                        }));
                        editor.view.dispatch(
                          editor.state.tr.insert(
                            $from.before(depth) + table.nodeSize - 1,
                            editor.schema.nodeFromJSON(template),
                          ),
                        );
                        editor.commands.focus();
                        break;
                      }
                    }}
                  >
                    表格：添加行
                  </button>
                )}
                {editor.isActive("callout") && (
                  <label className="text-xs">
                    提示类型{" "}
                    <select
                      aria-label="提示类型"
                      value={editor.getAttributes("callout").kind}
                      onChange={(e) =>
                        editor.commands.updateAttributes("callout", {
                          kind: e.target.value,
                        })
                      }
                    >
                      <option value="info">信息</option>
                      <option value="tip">建议</option>
                      <option value="warning">警告</option>
                      <option value="danger">危险</option>
                    </select>
                  </label>
                )}
              </div>
            )}
            {menu && !disabled && (
              <div
                className="editor-menu"
                ref={menuRef}
                role="menu"
                aria-label={menu === "insert" ? "插入内容" : "块操作"}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault();
                    e.stopPropagation();
                    closeMenu();
                  }
                  if (["ArrowDown", "ArrowUp"].includes(e.key)) {
                    e.preventDefault();
                    const buttons = [
                      ...e.currentTarget.querySelectorAll("button"),
                    ];
                    const index = buttons.indexOf(
                      document.activeElement as HTMLButtonElement,
                    );
                    buttons[
                      (index +
                        (e.key === "ArrowDown" ? 1 : buttons.length - 1)) %
                        buttons.length
                    ]?.focus();
                  }
                }}
              >
                {menu === "insert" ? (
                  insertKinds.map(([kind, label]) => (
                    <button
                      role="menuitem"
                      key={kind}
                      onClick={() => insert(kind)}
                    >
                      {label}
                    </button>
                  ))
                ) : (
                  <>
                    <button
                      role="menuitem"
                      onClick={() => blockAction("duplicate")}
                    >
                      复制块
                    </button>
                    <button role="menuitem" onClick={() => blockAction("up")}>
                      上移
                    </button>
                    <button role="menuitem" onClick={() => blockAction("down")}>
                      下移
                    </button>
                    <button
                      role="menuitem"
                      onClick={() => blockAction("delete")}
                    >
                      删除块
                    </button>
                  </>
                )}
              </div>
            )}
            {selection && !disabled && (
              <div
                className="editor-bubble"
                role="toolbar"
                aria-label="文本格式"
              >
                {(
                  [
                    ["bold", "B"],
                    ["italic", "I"],
                    ["underline", "U"],
                    ["strike", "S"],
                    ["code", "</>"],
                  ] as const
                ).map(([mark, label]) => (
                  <button
                    key={mark}
                    aria-label={mark}
                    aria-pressed={editor.isActive(mark)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() =>
                      editor.chain().focus().toggleMark(mark).run()
                    }
                  >
                    {label}
                  </button>
                ))}
                <button
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setLinkOpen(true)}
                >
                  链接
                </button>
              </div>
            )}
            <EditorContent editor={editor} />
          </div>
        </section>
        {propertiesOpen && !focus && (
          <aside
            className="editor-properties border-l p-5 overflow-y-auto"
            aria-label="文档属性"
          >
            <div className="flex justify-between mb-6">
              <h2 className="font-semibold">文档属性</h2>
              <button
                aria-label="收起文档属性"
                onClick={() => setPropertiesOpen(false)}
              >
                ✕
              </button>
            </div>
            <dl className="space-y-5 text-sm">
              <div>
                <dt>语言变体</dt>
                <dd>{d.locale}</dd>
                <p className="text-xs text-slate-400 mt-1">
                  其他语言：
                  {s.snapshot.document.variants
                    .filter((v) => v.locale !== d.locale)
                    .map((v) => v.locale)
                    .join(" · ") || "无"}
                </p>
              </div>
              <div>
                <dt>所属知识空间</dt>
                <dd>{s.snapshot.spaceName}</dd>
              </div>
              <div>
                <dt>所在集合</dt>
                <dd className="space-y-2">
                  {s.snapshot.collections.length
                    ? s.snapshot.collections.map((c) => (
                        <div
                          key={c.collectionId}
                          className="border rounded p-2 text-xs"
                        >
                          {s.snapshot.document.membership
                            .primaryCollectionId === c.collectionId
                            ? "★ "
                            : "▱ "}
                          {c.name}
                        </div>
                      ))
                    : "Space 根节点"}
                </dd>
              </div>
              <div>
                <dt>目标受众</dt>
                <dd className="capitalize">{s.draft.audience}</dd>
                <small className="text-slate-400">内容分类</small>
              </div>
              <div>
                <dt>适用产品版本</dt>
                <dd>
                  {s.draft.applicableProductVersionIds.join(" · ") || "未指定"}
                </dd>
              </div>
              <div>
                <dt>负责人</dt>
                <dd>{s.snapshot.document.ownerUserId ?? "未指定"}</dd>
              </div>
              <div>
                <dt>精确审核目标</dt>
                <dd>
                  {s.snapshot.editorial.value.reviewRevision
                    ? `修订 #${s.snapshot.editorial.value.reviewRevision}`
                    : "尚未提审"}
                </dd>
              </div>
              <div>
                <dt>修订记录</dt>
                <dd>
                  <button
                    className="text-indigo-700"
                    onClick={() => void historyOpen()}
                  >
                    查看不可变修订 →
                  </button>
                </dd>
              </div>
            </dl>
          </aside>
        )}
      </div>
      {modal === "submit" && (
        <EditorDialog title="提交精确修订审核" onClose={() => setModal(null)}>
          <p className="text-sm">
            确认后保存当前草稿，创建不可变修订，并以该精确修订作为审核目标。批准后由站点单独发布。
          </p>
          <p className="font-semibold">
            {s.draft.title} · {d.locale}
          </p>
          <button
            className="editor-primary"
            onClick={() => {
              setModal(null);
              void run(() => s.submit());
            }}
          >
            确认提交审核
          </button>
        </EditorDialog>
      )}
      {modal === "archive" && (
        <EditorDialog title="归档当前语言文档" onClose={() => setModal(null)}>
          <p className="text-sm">
            归档 {d.locale}{" "}
            后冻结编辑与提审，历史修订保留。此操作与移除集合归属不同。
          </p>
          <button
            className="editor-primary"
            onClick={() => {
              setModal(null);
              void run(() => s.archive());
            }}
          >
            确认归档
          </button>
        </EditorDialog>
      )}
      {modal === "history" && (
        <EditorDialog title="修订历史" onClose={() => setModal(null)}>
          {historyError ? (
            <p role="alert">{historyError}</p>
          ) : revisions.length ? (
            revisions.map((r) => (
              <div key={r.revision} className="border-b py-2 text-sm">
                修订 #{r.revision} · {r.title}
                <p className="text-xs text-slate-400">
                  {r.sourceWorkingCopyVersion}
                </p>
              </div>
            ))
          ) : (
            <p className="text-sm text-slate-500">
              暂无加载的不可变修订。保存草稿不会生成修订。
            </p>
          )}
        </EditorDialog>
      )}
      {modal === "compare" && (
        <EditorDialog title="比较并保留本地草稿" onClose={() => setModal(null)}>
          <p className="text-sm">
            本地输入保留在编辑器中；只读取服务器版本，不自动覆盖或更换保存基准。
          </p>
          <details>
            <summary>本地草稿（KDoc）</summary>
            <pre className="text-xs max-h-48 overflow-auto">
              {JSON.stringify(s.draft, null, 2)}
            </pre>
          </details>
          <pre className="text-xs max-h-60 overflow-auto">{comparison}</pre>
        </EditorDialog>
      )}
      {linkOpen && (
        <EditorDialog title="插入链接" onClose={() => setLinkOpen(false)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const href = String(new FormData(e.currentTarget).get("href"));
              if (
                /^(https?:\/\/[^\s<>"\\]+|mailto:[^\s<>"\\]+|#[A-Za-z0-9][A-Za-z0-9_-]{0,127})$/.test(
                  href,
                )
              ) {
                editor.chain().focus().setMark("link", { href }).run();
                setLinkOpen(false);
              } else setNotice("链接仅支持 http、https、mailto 与块锚点");
            }}
          >
            <label>
              链接地址
              <input name="href" autoFocus required className="editor-input" />
            </label>
            <button className="editor-primary mt-4">确认链接</button>
          </form>
        </EditorDialog>
      )}
    </>
  );
}
