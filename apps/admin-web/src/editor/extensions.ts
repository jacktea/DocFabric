import {
  Extension,
  Mark,
  Node,
  type JSONContent,
  type Editor,
} from "@tiptap/core";
import { Plugin, TextSelection, NodeSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { history, undo, redo } from "@tiptap/pm/history";
import {
  splitListItem,
  sinkListItem,
  liftListItem,
} from "@tiptap/pm/schema-list";

export const newBlockId = () => `b-${crypto.randomUUID()}`;
const attrs = (names: string[], defaults: Record<string, unknown> = {}) =>
  Object.fromEntries(
    names.map((name) => [name, { default: defaults[name], rendered: false }]),
  );
const leaves: Record<string, string[]> = {
  image: ["assetId", "altText"],
  attachment: ["assetId"],
  snippetRef: ["snippetId", "revision"],
  documentRef: ["documentId", "blockId"],
  apiRef: ["apiDefinitionId", "operationId"],
  embed: ["provider", "resourceId"],
};
const containers: Record<
  string,
  {
    content: string;
    tag: string;
    attrs?: string[];
    defaults?: Record<string, unknown>;
  }
> = {
  paragraph: { content: "inline*", tag: "p" },
  heading: {
    content: "inline*",
    tag: "h2",
    attrs: ["level"],
    defaults: { level: 2 },
  },
  blockquote: { content: "block+", tag: "blockquote" },
  codeBlock: { content: "text*", tag: "pre", attrs: ["language"] },
  bulletList: { content: "listItem+", tag: "ul" },
  orderedList: {
    content: "listItem+",
    tag: "ol",
    attrs: ["start"],
    defaults: { start: 1 },
  },
  listItem: { content: "block+", tag: "li" },
  taskList: { content: "taskItem+", tag: "ul" },
  taskItem: {
    content: "block+",
    tag: "li",
    attrs: ["checked"],
    defaults: { checked: false },
  },
  table: { content: "tableRow+", tag: "table" },
  tableRow: { content: "(tableCell | tableHeader)+", tag: "tr" },
  tableCell: { content: "block+", tag: "td" },
  tableHeader: { content: "block+", tag: "th" },
  callout: {
    content: "block+",
    tag: "aside",
    attrs: ["kind"],
    defaults: { kind: "info" },
  },
  steps: { content: "step+", tag: "ol" },
  step: { content: "block+", tag: "li" },
  tabs: { content: "tab+", tag: "section" },
  tab: {
    content: "block+",
    tag: "section",
    attrs: ["label"],
    defaults: { label: "标签" },
  },
  details: {
    content: "block+",
    tag: "section",
    attrs: ["summary"],
    defaults: { summary: "详情" },
  },
};
const internal = new Set([
  "listItem",
  "taskItem",
  "tableRow",
  "tableCell",
  "tableHeader",
  "step",
  "tab",
]);

// Explicit KDoc names/attributes. No HTML importer or generic HTML node is registered.
export const editorExtensions = [
  Node.create({ name: "doc", topNode: true, content: "block*" }),
  Node.create({ name: "text", group: "inline" }),
  Node.create({
    name: "hardBreak",
    group: "inline",
    inline: true,
    renderHTML: () => ["br"],
  }),
  Node.create({
    name: "mention",
    group: "inline",
    inline: true,
    atom: true,
    addAttributes: () => attrs(["userId"]),
    renderHTML: ({ node }) => [
      "span",
      { class: "mention" },
      `@${node.attrs.userId}`,
    ],
  }),
  ...Object.entries(containers).map(([name, spec]) =>
    Node.create({
      name,
      group: internal.has(name) ? undefined : "block",
      content: spec.content,
      code: name === "codeBlock",
      marks: name === "codeBlock" ? "" : undefined,
      defining: name !== "paragraph",
      isolating: ["tableCell", "tableHeader"].includes(name),
      addAttributes: () =>
        attrs(["id", ...(spec.attrs ?? [])], { id: null, ...spec.defaults }),
      renderHTML: ({ node }) => {
        const tag = name === "heading" ? `h${node.attrs.level}` : spec.tag;
        const html = {
          "data-block-id": node.attrs.id,
          "data-kind": node.attrs.kind,
          "data-node": name,
          ...(name === "orderedList" ? { start: node.attrs.start } : {}),
        };
        return name === "codeBlock"
          ? ["pre", html, ["code", 0]]
          : [tag, html, 0];
      },
    }),
  ),
  Node.create({
    name: "horizontalRule",
    group: "block",
    atom: true,
    addAttributes: () => attrs(["id"], { id: null }),
    renderHTML: ({ node }) => ["hr", { "data-block-id": node.attrs.id }],
  }),
  ...Object.entries(leaves).map(([name, properties]) =>
    Node.create({
      name,
      group: "block",
      atom: true,
      selectable: true,
      addAttributes: () => attrs(["id", ...properties], { id: null }),
      renderHTML: ({ node }) => {
        let label = `${name} · ${node.attrs.assetId ?? node.attrs.snippetId ?? node.attrs.documentId ?? node.attrs.apiDefinitionId ?? node.attrs.resourceId ?? ""}`;
        if (name === "snippetRef") {
          label = `复用片段 · ${node.attrs.snippetId} · 已批准修订 #${node.attrs.revision}`;
        } else if (name === "image") {
          const alt =
            node.attrs.altText !== undefined
              ? node.attrs.altText === ""
                ? " [显式空 AltText]"
                : ` [AltText: "${node.attrs.altText}"]`
              : " [继承默认 AltText]";
          label = `图片 Asset · ${node.attrs.assetId}${alt}`;
        } else if (name === "attachment") {
          label = `附件 Asset · ${node.attrs.assetId}`;
        }
        return [
          "div",
          {
            "data-block-id": node.attrs.id,
            class: "reference-block",
            contenteditable: "false",
          },
          label + "（引用保留）",
        ];
      },
    }),
  ),
  ...Object.entries({
    bold: "strong",
    italic: "em",
    underline: "u",
    strike: "s",
    code: "code",
    highlight: "mark",
    link: "a",
  }).map(([name, tag]) =>
    Mark.create({
      name,
      addAttributes: () =>
        name === "link" ? { href: { default: undefined } } : {},
      renderHTML: ({ HTMLAttributes }) => [
        tag,
        name === "link"
          ? { ...HTMLAttributes, rel: "noopener noreferrer", tabindex: "-1" }
          : {},
        0,
      ],
    }),
  ),
  Extension.create({
    name: "draftHistoryAndIds",
    addKeyboardShortcuts() {
      return {
        "Mod-z": () => undo(this.editor.state, this.editor.view.dispatch),
        "Mod-Shift-z": () => redo(this.editor.state, this.editor.view.dispatch),
        "Mod-y": () => redo(this.editor.state, this.editor.view.dispatch),
        "Shift-Enter": () =>
          this.editor.commands.insertContent({ type: "hardBreak" }),
        Enter: () =>
          splitListItem(this.editor.schema.nodes.listItem)(
            this.editor.state,
            this.editor.view.dispatch,
          ) ||
          splitListItem(this.editor.schema.nodes.taskItem)(
            this.editor.state,
            this.editor.view.dispatch,
          ),
        Tab: () =>
          sinkListItem(this.editor.schema.nodes.listItem)(
            this.editor.state,
            this.editor.view.dispatch,
          ),
        "Shift-Tab": () =>
          liftListItem(this.editor.schema.nodes.listItem)(
            this.editor.state,
            this.editor.view.dispatch,
          ),
      };
    },
    addProseMirrorPlugins: () => [
      history(),
      new Plugin({
        appendTransaction(transactions, _oldState, state) {
          if (!transactions.some((t) => t.docChanged)) return;
          const seen = new Set<string>(),
            reserved = new Set<string>();
          state.doc.descendants((node) => {
            if (node.attrs.id) reserved.add(node.attrs.id);
          });
          const tr = state.tr;
          state.doc.descendants((node, pos) => {
            if (!node.isBlock) return;
            let id = node.attrs.id;
            if (!id || seen.has(id)) {
              do {
                id = newBlockId();
              } while (reserved.has(id));
              reserved.add(id);
              tr.setNodeMarkup(pos, undefined, { ...node.attrs, id });
            }
            seen.add(id);
          });
          return tr.docChanged ? tr : undefined;
        },
        props: {
          decorations(state) {
            const widgets: Decoration[] = [];
            state.doc.forEach((node, pos) => {
              widgets.push(
                Decoration.widget(
                  pos,
                  (view, getPos) => {
                    const rail = document.createElement("span");
                    rail.className = "block-rail";
                    rail.contentEditable = "false";
                    for (const [menu, text] of [
                      ["insert", "+"],
                      ["block", "⠿"],
                    ]) {
                      const button = document.createElement("button");
                      button.type = "button";
                      button.textContent = text;
                      button.setAttribute(
                        "aria-label",
                        `${menu === "insert" ? "插入块" : "操作块"} ${node.attrs.id}`,
                      );
                      button.onmousedown = (event) => event.preventDefault();
                      button.onclick = () => {
                        const currentPos = getPos();
                        if (currentPos === undefined) return;
                        const currentNode = view.state.doc.nodeAt(currentPos);
                        if (!currentNode) return;
                        const selection = currentNode.isAtom
                          ? NodeSelection.create(view.state.doc, currentPos)
                          : TextSelection.near(
                              view.state.doc.resolve(currentPos + 1),
                            );
                        view.dispatch(view.state.tr.setSelection(selection));
                        view.dom.dispatchEvent(
                          new CustomEvent("docfabric:block-menu", {
                            detail: menu,
                          }),
                        );
                      };
                      rail.append(button);
                    }
                    return rail;
                  },
                  {
                    side: -1,
                    key: `rail-${node.attrs.id}`,
                    ignoreSelection: true,
                  },
                ),
              );
            });
            return DecorationSet.create(state.doc, widgets);
          },
          handlePaste(view, event) {
            // External rich HTML is always pasted as literal text; no script/style/iframe parsing.
            const text = event.clipboardData?.getData("text/plain") ?? "";
            event.preventDefault();
            if (text) view.dispatch(view.state.tr.insertText(text));
            return true;
          },
          handleDrop: (_view, event) => {
            event.preventDefault();
            return true;
          },
        },
      }),
    ],
  }),
];

export const editorJSON = (editor: Editor) =>
  JSON.parse(JSON.stringify(editor.getJSON()));
export function contentForEditor(content: JSONContent): JSONContent {
  return content.content?.length
    ? content
    : {
        type: "doc",
        content: [{ type: "paragraph", attrs: { id: newBlockId() } }],
      };
}
export const insertKinds = [
  ["paragraph", "正文文本"],
  ["heading", "标题 2"],
  ["bulletList", "无序列表"],
  ["orderedList", "有序列表"],
  ["taskList", "任务列表"],
  ["blockquote", "引用"],
  ["codeBlock", "代码块"],
  ["callout", "提示 Callout"],
  ["table", "表格"],
  ["image", "图片引用 (Asset)"],
  ["snippetRef", "复用片段 (Snippet)"],
  ["horizontalRule", "分隔线"],
] as const;
export function blockContent(kind: string): JSONContent {
  const p = (): JSONContent => ({
    type: "paragraph",
    attrs: { id: newBlockId() },
    content: [],
  });
  const base = { type: kind, attrs: { id: newBlockId() } };
  if (["bulletList", "orderedList", "taskList"].includes(kind))
    return {
      ...base,
      attrs: { ...base.attrs, ...(kind === "orderedList" ? { start: 1 } : {}) },
      content: [
        {
          type: kind === "taskList" ? "taskItem" : "listItem",
          attrs: {
            id: newBlockId(),
            ...(kind === "taskList" ? { checked: false } : {}),
          },
          content: [p()],
        },
      ],
    };
  if (kind === "table")
    return {
      ...base,
      content: Array.from({ length: 2 }, () => ({
        type: "tableRow",
        attrs: { id: newBlockId() },
        content: Array.from({ length: 2 }, () => ({
          type: "tableCell",
          attrs: { id: newBlockId() },
          content: [p()],
        })),
      })),
    };
  if (kind === "blockquote" || kind === "callout")
    return {
      ...base,
      attrs: { ...base.attrs, ...(kind === "callout" ? { kind: "info" } : {}) },
      content: [p()],
    };
  if (kind === "image")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        assetId: "ast_preview",
        altText: "",
      },
    };
  if (kind === "snippetRef")
    return {
      ...base,
      attrs: {
        ...base.attrs,
        snippetId: "snp_reusable",
        revision: 1,
      },
    };
  return {
    ...base,
    attrs: { ...base.attrs, ...(kind === "heading" ? { level: 2 } : {}) },
    ...(kind !== "horizontalRule" ? { content: [] } : {}),
  };
}
export function selectBlock(editor: Editor, pos: number) {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.near(editor.state.doc.resolve(pos)),
    ),
  );
  editor.commands.focus();
}
