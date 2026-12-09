// Markdown 实时输入转换规则（按优先级分步匹配，遵守 KDoc V1 封闭合同与受限块白名单）。
//
// 优先级设计原则：
// 1. 先检查上下文安全：codeBlock / 行内 code mark / IME 组合态中绝不触发；
//    受限模式（如 FAQ_ANSWER_RESTRICTION）按 schema 存在性自动裁剪规则。
// 2. 块级规则优先于行内规则；同前缀中更具体的语法优先于通用语法：
//    - 任务列表（- [ ] / [ ] ）优先于无序列表（- ）
//    - 标题（# .. ###### ）
//    - 无序列表（- / * / + ）
//    - 有序列表（1. ，校验 start >= 1）
//    - 引用（> ）
// 3. 扩展块级与行内规则按长分隔符优先依次衔接（Step 2 / Step 3）。
import {
  Extension,
  getMarksBetween,
  InputRule,
  type InputRuleFinder,
  type InputRuleMatch,
} from "@tiptap/core";
import type {
  MarkType,
  Node as ProseMirrorNode,
  NodeType,
  Schema,
} from "@tiptap/pm/model";
import { TextSelection, type EditorState } from "@tiptap/pm/state";
import { canJoin, findWrapping } from "@tiptap/pm/transform";
import { normalizeSafeHref } from "./clipboardPaste.ts";

export interface MarkdownSyntaxPriorityItem {
  step: 1 | 2 | 3;
  priority: number;
  id: string;
  label: string;
  trigger: string;
  requiresNodes?: readonly string[];
  requiresMarks?: readonly string[];
}

/** 语法优先级表（按匹配顺序排列，供文档说明、测试断言与扩展裁剪对齐）。 */
export const MARKDOWN_INPUT_PRIORITIES: readonly MarkdownSyntaxPriorityItem[] =
  [
    {
      step: 1,
      priority: 1,
      id: "taskListInBullet",
      label: "无序列表项升级为任务列表",
      trigger: "- [ ] / [ ] ",
      requiresNodes: ["taskList", "taskItem"],
    },
    {
      step: 1,
      priority: 2,
      id: "taskList",
      label: "任务列表",
      trigger: "- [ ] / - [x] / [ ] ",
      requiresNodes: ["taskList", "taskItem"],
    },
    {
      step: 1,
      priority: 3,
      id: "heading",
      label: "标题 (H1–H6)",
      trigger: "# .. ###### + Space",
      requiresNodes: ["heading"],
    },
    {
      step: 1,
      priority: 4,
      id: "bulletList",
      label: "无序列表",
      trigger: "- / * / + + Space",
      requiresNodes: ["bulletList", "listItem"],
    },
    {
      step: 1,
      priority: 5,
      id: "orderedList",
      label: "有序列表",
      trigger: "1. + Space",
      requiresNodes: ["orderedList", "listItem"],
    },
    {
      step: 1,
      priority: 6,
      id: "blockquote",
      label: "引用块",
      trigger: "> + Space",
      requiresNodes: ["blockquote"],
    },
    {
      step: 2,
      priority: 7,
      id: "codeBlock",
      label: "围栏代码块",
      trigger: "```lang / ~~~lang + Space|Enter",
      requiresNodes: ["codeBlock"],
    },
    {
      step: 2,
      priority: 8,
      id: "horizontalRule",
      label: "水平分隔线",
      trigger: "--- / *** / ___ + Space|Enter",
      requiresNodes: ["horizontalRule"],
    },
    {
      step: 2,
      priority: 9,
      id: "callout",
      label: "Callout 提示块",
      trigger: ":::(info|tip|warning|danger) + Space|Enter",
      requiresNodes: ["callout"],
    },
    {
      step: 2,
      priority: 10,
      id: "mathBlock",
      label: "块级 LaTeX 公式",
      trigger: "$$ / $$formula$$ + Space|Enter",
      requiresNodes: ["mathBlock"],
    },
    {
      step: 2,
      priority: 10,
      id: "mermaidBlock",
      label: "Mermaid 图表",
      trigger: "```mermaid / ~~~mermaid + Space|Enter",
      requiresNodes: ["mermaidBlock"],
    },
    {
      step: 3,
      priority: 11,
      id: "inlineCode",
      label: "行内代码",
      trigger: "`code`",
      requiresMarks: ["code"],
    },
    {
      step: 3,
      priority: 12,
      id: "inlineMath",
      label: "行内 LaTeX 公式",
      trigger: "$formula$",
      requiresNodes: ["inlineMath"],
    },
    {
      step: 3,
      priority: 13,
      id: "boldItalic",
      label: "加粗斜体",
      trigger: "***text*** / ___text___",
      requiresMarks: ["bold", "italic"],
    },
    {
      step: 3,
      priority: 14,
      id: "bold",
      label: "加粗",
      trigger: "**text** / __text__",
      requiresMarks: ["bold"],
    },
    {
      step: 3,
      priority: 15,
      id: "strike",
      label: "删除线",
      trigger: "~~text~~",
      requiresMarks: ["strike"],
    },
    {
      step: 3,
      priority: 16,
      id: "highlight",
      label: "高亮",
      trigger: "==text==",
      requiresMarks: ["highlight"],
    },
    {
      step: 3,
      priority: 17,
      id: "italic",
      label: "斜体",
      trigger: "*text* / _text_",
      requiresMarks: ["italic"],
    },
    {
      step: 3,
      priority: 18,
      id: "link",
      label: "安全链接",
      trigger: "[label](href)",
      requiresMarks: ["link"],
    },
  ] as const;

const MAX_SAFE_LIST_START = 9_007_199_254_740_991;

const resolveId = (
  attrs: Record<string, unknown> | null | undefined,
  generateId: () => string,
): string =>
  typeof attrs?.id === "string" && attrs.id ? attrs.id : generateId();

function wrapParagraphWithBlockIds(
  state: EditorState,
  range: { from: number; to: number },
  wrapperType: NodeType,
  wrapperAttrs: Record<string, unknown>,
  generateId: () => string,
  options: {
    extraAttrsForType?: (type: NodeType) => Record<string, unknown> | undefined;
    joinPredicate?: (before: ProseMirrorNode) => boolean;
  } = {},
): boolean {
  const { tr } = state;
  const $start = state.doc.resolve(range.from);
  const paragraph = $start.parent;
  if (paragraph.type.name !== "paragraph" || range.from !== $start.start()) {
    return false;
  }

  tr.delete(range.from, range.to);
  const mappedStart = tr.mapping.map(range.from);
  const $mapped = tr.doc.resolve(mappedStart);
  const blockRange = $mapped.blockRange();
  if (!blockRange) return false;

  const wrapping = findWrapping(blockRange, wrapperType, wrapperAttrs);
  if (!wrapping) return false;

  // 外层新容器继承原段落块 ID（保持块链接稳定），内层新节点分配全新唯一 ID，
  // 避免 appendTransaction 再发二次事务清掉 inputRulesPlugin 的撤回状态。
  const outerId = resolveId(paragraph.attrs, generateId);
  const paraPosBeforeWrap = $mapped.before($mapped.depth);
  tr.setNodeMarkup(paraPosBeforeWrap, undefined, {
    ...paragraph.attrs,
    id: generateId(),
  });

  const hydratedWrapping = wrapping.map((entry, index) => ({
    type: entry.type,
    attrs: {
      ...(entry.attrs ?? {}),
      ...(options.extraAttrsForType?.(entry.type) ?? {}),
      id: index === 0 ? outerId : generateId(),
    },
  }));
  tr.wrap(blockRange, hydratedWrapping);

  const mappedParaPos = tr.mapping.map(paraPosBeforeWrap);
  const wrapperStart = tr.doc
    .resolve(Math.min(tr.doc.content.size, mappedParaPos + 1))
    .before(blockRange.depth + 1);
  const before = tr.doc.resolve(wrapperStart).nodeBefore;
  if (
    before &&
    before.type === wrapperType &&
    canJoin(tr.doc, wrapperStart) &&
    (!options.joinPredicate || options.joinPredicate(before))
  ) {
    tr.join(wrapperStart);
  }
  return true;
}

function convertBulletItemToTaskRule(
  taskListType: NodeType,
  taskItemType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^\[( |x|X)\]\s$/,
    handler: ({ state, range, match }) => {
      const $start = state.doc.resolve(range.from);
      if ($start.depth < 2 || $start.parent.type.name !== "paragraph")
        return null;
      if (range.from !== $start.start()) return null;
      const listItemDepth = $start.depth - 1;
      const bulletListDepth = $start.depth - 2;
      const listItem = $start.node(listItemDepth);
      const bulletList = $start.node(bulletListDepth);
      if (
        listItem.type.name !== "listItem" ||
        bulletList.type.name !== "bulletList" ||
        $start.index(listItemDepth) !== 0
      ) {
        return null;
      }

      const checked = match[1].toLowerCase() === "x";
      const listPos = $start.before(bulletListDepth);
      const itemIndex = $start.index(bulletListDepth);
      const parentOfList = $start.node(bulletListDepth - 1);
      const indexInParent = $start.index(bulletListDepth - 1);
      if (
        !parentOfList.canReplaceWith(
          indexInParent,
          indexInParent + 1,
          taskListType,
        )
      ) {
        return null;
      }

      const paragraph = $start.parent;
      const cutOffset = range.to - $start.start();
      const updatedParagraph = paragraph.cut(cutOffset);
      const restChildren: ProseMirrorNode[] = [];
      for (let i = 1; i < listItem.childCount; i += 1) {
        restChildren.push(listItem.child(i));
      }
      const newTaskItem = taskItemType.create({ id: generateId(), checked }, [
        updatedParagraph,
        ...restChildren,
      ]);

      const beforeItems: ProseMirrorNode[] = [];
      const afterItems: ProseMirrorNode[] = [];
      for (let i = 0; i < bulletList.childCount; i += 1) {
        if (i < itemIndex) beforeItems.push(bulletList.child(i));
        else if (i > itemIndex) afterItems.push(bulletList.child(i));
      }

      const originalListId = resolveId(bulletList.attrs, generateId);
      const replacements: ProseMirrorNode[] = [];
      if (beforeItems.length > 0) {
        replacements.push(
          bulletList.type.create({ id: originalListId }, beforeItems),
        );
      }
      const taskListNode = taskListType.create(
        { id: beforeItems.length === 0 ? originalListId : generateId() },
        [newTaskItem],
      );
      replacements.push(taskListNode);
      if (afterItems.length > 0) {
        replacements.push(
          bulletList.type.create({ id: generateId() }, afterItems),
        );
      }

      const { tr } = state;
      tr.replaceWith(listPos, listPos + bulletList.nodeSize, replacements);
      // 光标定位在转换后 taskItem 首段落的起始位置（原匹配前缀已剥除）。
      const taskListPos =
        listPos + (beforeItems.length > 0 ? replacements[0].nodeSize : 0);
      const cursorPos = taskListPos + 3; // taskList(1) + taskItem(1) + paragraph(1)
      tr.setSelection(TextSelection.near(tr.doc.resolve(cursorPos), 1));
    },
  });
}

function taskListInputRule(
  taskListType: NodeType,
  taskItemType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^\s*(?:[-+*]\s+)?\[( |x|X)\]\s$/,
    handler: ({ state, range, match }) => {
      const $start = state.doc.resolve(range.from);
      const parentContainer =
        $start.depth >= 1 ? $start.node($start.depth - 1) : null;
      if (
        parentContainer?.type.name === "taskItem" ||
        parentContainer?.type.name === "listItem"
      ) {
        return null;
      }
      const checked = match[1].toLowerCase() === "x";
      const ok = wrapParagraphWithBlockIds(
        state,
        range,
        taskListType,
        {},
        generateId,
        {
          extraAttrsForType: (type) =>
            type === taskItemType ? { checked } : undefined,
        },
      );
      if (!ok) return null;
    },
  });
}

function headingInputRule(
  headingType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^(#{1,6})\s$/,
    handler: ({ state, range, match }) => {
      const $start = state.doc.resolve(range.from);
      const parent = $start.parent;
      if (parent.type.name !== "paragraph" && parent.type.name !== "heading") {
        return null;
      }
      if (range.from !== $start.start()) return null;

      // Coexistence: typing `# `..`###### ` at the start of an orderedList item
      // converts that item into a numbered heading (`numbering: true`).
      if (
        parent.type.name === "paragraph" &&
        $start.depth >= 3 &&
        $start.node($start.depth - 1).type.name === "listItem" &&
        $start.node($start.depth - 2).type.name === "orderedList" &&
        $start.index($start.depth - 1) === 0
      ) {
        const listItemDepth = $start.depth - 1;
        const orderedListDepth = $start.depth - 2;
        const listItem = $start.node(listItemDepth);
        const orderedList = $start.node(orderedListDepth);
        const parentOfList = $start.node(orderedListDepth - 1);
        const indexInParent = $start.index(orderedListDepth - 1);
        if (
          !parentOfList.canReplaceWith(
            indexInParent,
            indexInParent + 1,
            headingType,
          )
        ) {
          return null;
        }
        const level = match[1].length;
        const listPos = $start.before(orderedListDepth);
        const itemIndex = $start.index(orderedListDepth);
        const listStart =
          typeof orderedList.attrs?.start === "number" &&
          Number.isSafeInteger(orderedList.attrs.start) &&
          orderedList.attrs.start >= 1
            ? orderedList.attrs.start
            : 1;
        const cutOffset = range.to - $start.start();
        const updatedParagraph = parent.cut(cutOffset);
        const restChildren: ProseMirrorNode[] = [];
        for (let i = 1; i < listItem.childCount; i += 1) {
          restChildren.push(listItem.child(i));
        }

        const beforeItems: ProseMirrorNode[] = [];
        const afterItems: ProseMirrorNode[] = [];
        for (let i = 0; i < orderedList.childCount; i += 1) {
          if (i < itemIndex) beforeItems.push(orderedList.child(i));
          else if (i > itemIndex) afterItems.push(orderedList.child(i));
        }

        const originalListId = resolveId(orderedList.attrs, generateId);
        const headingNode = headingType.create(
          {
            id: beforeItems.length === 0 ? originalListId : generateId(),
            level,
            numbering: true,
            ...(itemIndex === 0 && listStart > 1
              ? { numberingStart: listStart }
              : {}),
          },
          updatedParagraph.content,
        );
        const replacements: ProseMirrorNode[] = [];
        if (beforeItems.length > 0) {
          replacements.push(
            orderedList.type.create(
              { ...orderedList.attrs, id: originalListId },
              beforeItems,
            ),
          );
        }
        replacements.push(headingNode, ...restChildren);
        if (afterItems.length > 0) {
          replacements.push(
            orderedList.type.create({ id: generateId(), start: 1 }, afterItems),
          );
        }

        state.tr.replaceWith(
          listPos,
          listPos + orderedList.nodeSize,
          replacements,
        );
        const headingPos =
          listPos + (beforeItems.length > 0 ? replacements[0].nodeSize : 0);
        state.tr.setSelection(
          TextSelection.near(state.tr.doc.resolve(headingPos + 1), 1),
        );
        return;
      }

      if (
        !$start
          .node(-1)
          .canReplaceWith($start.index(-1), $start.indexAfter(-1), headingType)
      ) {
        return null;
      }
      const level = match[1].length;
      const nextAttrs: Record<string, unknown> = {
        ...parent.attrs,
        id: resolveId(parent.attrs, generateId),
        level,
      };
      state.tr
        .delete(range.from, range.to)
        .setBlockType(range.from, range.from, headingType, nextAttrs);
    },
  });
}

function bulletListInputRule(
  bulletListType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^\s*([-+*])\s$/,
    handler: ({ state, range }) => {
      const ok = wrapParagraphWithBlockIds(
        state,
        range,
        bulletListType,
        {},
        generateId,
      );
      if (!ok) return null;
    },
  });
}

function orderedListInputRule(
  orderedListType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^(\d+)\.\s$/,
    handler: ({ state, range, match }) => {
      const start = Number.parseInt(match[1], 10);
      if (
        !Number.isSafeInteger(start) ||
        start < 1 ||
        start > MAX_SAFE_LIST_START
      ) {
        return null;
      }
      const $start = state.doc.resolve(range.from);
      const parent = $start.parent;
      if (parent.type.name === "heading" && range.from === $start.start()) {
        const headingPos = $start.before($start.depth);
        state.tr
          .delete(range.from, range.to)
          .setNodeMarkup(headingPos, undefined, {
            ...parent.attrs,
            id: resolveId(parent.attrs, generateId),
            numbering: true,
            numberingStart: start > 1 ? start : undefined,
          });
        return;
      }
      const ok = wrapParagraphWithBlockIds(
        state,
        range,
        orderedListType,
        { start },
        generateId,
        {
          joinPredicate: (before) =>
            Number(before.attrs.start ?? 1) + before.childCount === start,
        },
      );
      if (!ok) return null;
    },
  });
}

function blockquoteInputRule(
  blockquoteType: NodeType,
  generateId: () => string,
): InputRule {
  return new InputRule({
    find: /^\s*>\s$/,
    handler: ({ state, range }) => {
      const $start = state.doc.resolve(range.from);
      if (
        $start.depth >= 1 &&
        $start.node($start.depth - 1).type.name === "blockquote"
      ) {
        return null;
      }
      const ok = wrapParagraphWithBlockIds(
        state,
        range,
        blockquoteType,
        {},
        generateId,
      );
      if (!ok) return null;
    },
  });
}

function codeBlockInputRules(
  codeBlockType: NodeType,
  generateId: () => string,
): InputRule[] {
  const createRule = (find: RegExp, undoable: boolean) =>
    new InputRule({
      find,
      undoable,
      handler: ({ state, range, match }) => {
        const $start = state.doc.resolve(range.from);
        const paragraph = $start.parent;
        if (
          paragraph.type.name !== "paragraph" ||
          range.from !== $start.start()
        ) {
          return null;
        }
        if (
          !$start
            .node(-1)
            .canReplaceWith(
              $start.index(-1),
              $start.indexAfter(-1),
              codeBlockType,
            )
        ) {
          return null;
        }
        const rawLanguage = match[1] ?? "";
        const language = /^[A-Za-z0-9_+.-]{1,64}$/.test(rawLanguage)
          ? rawLanguage
          : undefined;
        const blockPos = $start.before($start.depth);
        const afterText = paragraph.textBetween(
          range.to - $start.start(),
          paragraph.content.size,
          "\n",
        );
        const codeNode = codeBlockType.create(
          {
            id: resolveId(paragraph.attrs, generateId),
            ...(language ? { language } : {}),
          },
          afterText ? state.schema.text(afterText) : undefined,
        );
        const { tr } = state;
        tr.replaceWith(blockPos, blockPos + paragraph.nodeSize, codeNode);
        tr.setSelection(TextSelection.near(tr.doc.resolve(blockPos + 1), 1));
      },
    });
  return [
    createRule(/^(?:```|~~~)([A-Za-z0-9_+.#-]{0,64})\s$/, true),
    // Enter 触发时不挂 undoInputRule，避免 Tiptap 把 "\n" 当字面文本写回段落；Mod-z 仍可正常撤销。
    createRule(/^(?:```|~~~)([A-Za-z0-9_+.#-]{0,64})\n$/, false),
  ];
}

function mermaidBlockInputRules(
  mermaidBlockType: NodeType,
  generateId: () => string,
): InputRule[] {
  const createRule = (find: RegExp, undoable: boolean) =>
    new InputRule({
      find,
      undoable,
      handler: ({ state, range }) => {
        const $start = state.doc.resolve(range.from);
        const paragraph = $start.parent;
        if (
          paragraph.type.name !== "paragraph" ||
          range.from !== $start.start()
        ) {
          return null;
        }
        if (
          !$start
            .node(-1)
            .canReplaceWith(
              $start.index(-1),
              $start.indexAfter(-1),
              mermaidBlockType,
            )
        ) {
          return null;
        }
        const blockPos = $start.before($start.depth);
        const afterText = paragraph.textBetween(
          range.to - $start.start(),
          paragraph.content.size,
          "\n",
        );
        const mermaidNode = mermaidBlockType.create({
          id: resolveId(paragraph.attrs, generateId),
          code: afterText,
        });
        const { tr } = state;
        tr.replaceWith(blockPos, blockPos + paragraph.nodeSize, mermaidNode);
        tr.setSelection(TextSelection.near(tr.doc.resolve(blockPos), 1));
      },
    });
  return [
    createRule(/^(?:```|~~~)mermaid\s$/i, true),
    createRule(/^(?:```|~~~)mermaid\n$/i, false),
  ];
}

function horizontalRuleInputRules(
  horizontalRuleType: NodeType,
  paragraphType: NodeType,
  generateId: () => string,
): InputRule[] {
  const createRule = (find: RegExp, undoable: boolean) =>
    new InputRule({
      find,
      undoable,
      handler: ({ state, range }) => {
        const $start = state.doc.resolve(range.from);
        const paragraph = $start.parent;
        if (
          paragraph.type.name !== "paragraph" ||
          range.from !== $start.start() ||
          range.to !== $start.end()
        ) {
          return null;
        }
        const parent = $start.node(-1);
        const index = $start.index(-1);
        if (!parent.canReplaceWith(index, index + 1, horizontalRuleType)) {
          return null;
        }
        const blockPos = $start.before($start.depth);
        const hrNode = horizontalRuleType.create({
          id: resolveId(paragraph.attrs, generateId),
        });
        const nextSibling =
          index + 1 < parent.childCount ? parent.child(index + 1) : null;
        const hasEmptyNext =
          nextSibling?.type === paragraphType && nextSibling.content.size === 0;
        const replacements = hasEmptyNext
          ? [hrNode]
          : [hrNode, paragraphType.create({ id: generateId() })];
        const { tr } = state;
        tr.replaceWith(blockPos, blockPos + paragraph.nodeSize, replacements);
        tr.setSelection(
          TextSelection.near(tr.doc.resolve(blockPos + hrNode.nodeSize + 1), 1),
        );
      },
    });
  return [
    createRule(/^(?:---|[*]{3}|_{3})\s$/, true),
    createRule(/^(?:---|[*]{3}|_{3})\n$/, false),
  ];
}

function calloutInputRules(
  calloutType: NodeType,
  generateId: () => string,
): InputRule[] {
  const createRule = (find: RegExp, undoable: boolean) =>
    new InputRule({
      find,
      undoable,
      handler: ({ state, range, match }) => {
        const $start = state.doc.resolve(range.from);
        if (
          $start.depth >= 1 &&
          $start.node($start.depth - 1).type.name === "callout"
        ) {
          return null;
        }
        const ok = wrapParagraphWithBlockIds(
          state,
          range,
          calloutType,
          { kind: match[1] },
          generateId,
        );
        if (!ok) return null;
      },
    });
  return [
    createRule(/^:::(info|tip|warning|danger)\s$/, true),
    createRule(/^:::(info|tip|warning|danger)\n$/, false),
  ];
}

function mathBlockInputRules(
  mathBlockType: NodeType,
  generateId: () => string,
): InputRule[] {
  const createRule = (find: RegExp, undoable: boolean) =>
    new InputRule({
      find,
      undoable,
      handler: ({ state, range, match }) => {
        const $start = state.doc.resolve(range.from);
        const paragraph = $start.parent;
        if (
          paragraph.type.name !== "paragraph" ||
          range.from !== $start.start() ||
          range.to !== $start.end()
        ) {
          return null;
        }
        const parent = $start.node(-1);
        const index = $start.index(-1);
        if (!parent.canReplaceWith(index, index + 1, mathBlockType)) {
          return null;
        }
        const latex = (match[1] ?? "").trim();
        const blockPos = $start.before($start.depth);
        const mathNode = mathBlockType.create({
          id: resolveId(paragraph.attrs, generateId),
          latex,
        });
        const { tr } = state;
        tr.replaceWith(blockPos, blockPos + paragraph.nodeSize, mathNode);
        tr.setSelection(TextSelection.near(tr.doc.resolve(blockPos), 1));
      },
    });
  return [
    createRule(/^\$\$([^\n]+?)\$\$\s$/, true),
    createRule(/^\$\$([^\n]+?)\$\$\n$/, false),
    createRule(/^\$\$\s$/, true),
    createRule(/^\$\$\n$/, false),
  ];
}

function inlineMathInputRule(inlineMathType: NodeType): InputRule {
  const pattern = /\$([^\s$\n](?:[^$\n]*?[^\s$\\])?)\$$/;
  const find: InputRuleFinder = (text: string): InputRuleMatch | null => {
    const exec = pattern.exec(text);
    if (!exec || exec.index === undefined) return null;
    const before = text.slice(0, exec.index);
    if (hasUnclosedBacktick(before)) return null;
    if (before.endsWith("\\") || before.endsWith("$")) return null;
    const latex = (exec[1] ?? "").trim();
    if (!latex) return null;
    return {
      index: exec.index,
      text: exec[0],
      data: { latex },
    };
  };
  return new InputRule({
    find,
    handler: ({ state, range, match }) => {
      const latex = (match as unknown as { data?: { latex?: string } }).data
        ?.latex;
      if (!latex) return null;
      const $from = state.doc.resolve(range.from);
      if ($from.parent.type.spec.code) return null;
      const existingMarks = getMarksBetween(range.from, range.to, state.doc);
      if (
        existingMarks.some(
          (item) => item.mark.type.spec.code || item.mark.type.name === "code",
        )
      ) {
        return null;
      }
      const node = inlineMathType.create({ latex });
      state.tr.replaceRangeWith(range.from, range.to, node);
    },
  });
}

interface InlineMarkRuleSpec {
  pattern: RegExp;
  openLength: number;
  allowOuterWhitespace?: boolean;
  isValidPrefix?: (before: string) => boolean;
  marks: (
    exec: RegExpExecArray,
  ) => { type: MarkType; attrs?: Record<string, unknown> }[] | null;
}

const hasUnclosedBacktick = (before: string): boolean => {
  let count = 0;
  for (let i = 0; i < before.length; i += 1) {
    if (before[i] === "`") count += 1;
  }
  return count % 2 === 1;
};

function createInlineMarkInputRule(spec: InlineMarkRuleSpec): InputRule {
  const find: InputRuleFinder = (text: string): InputRuleMatch | null => {
    const exec = spec.pattern.exec(text);
    if (!exec || exec.index === undefined) return null;
    const before = text.slice(0, exec.index);
    if (spec.isValidPrefix && !spec.isValidPrefix(before)) return null;
    const content = exec[1] ?? "";
    if (!content) return null;
    if (spec.allowOuterWhitespace === false && /^\s|\s$/.test(content)) {
      return null;
    }
    return {
      index: exec.index,
      text: exec[0],
      data: { exec },
    };
  };

  return new InputRule({
    find,
    handler: ({ state, range, match }) => {
      const exec = (match as unknown as { data?: { exec?: RegExpExecArray } })
        .data?.exec;
      if (!exec) return null;
      const markSpecs = spec.marks(exec);
      if (!markSpecs || markSpecs.length === 0) return null;

      const $from = state.doc.resolve(range.from);
      if ($from.parent.type.spec.code) return null;

      const contentStart = range.from + spec.openLength;
      const existingMarks = getMarksBetween(range.from, range.to, state.doc);
      if (
        existingMarks.some(
          (item) => item.mark.type.spec.code || item.mark.type.name === "code",
        )
      ) {
        return null;
      }
      if (
        existingMarks.some(
          (item) =>
            item.to > contentStart &&
            markSpecs.some(
              (target) =>
                item.mark.type !== target.type &&
                item.mark.type.excludes(target.type),
            ),
        )
      ) {
        return null;
      }

      const contentLength = exec[1]?.length ?? 0;
      const closeLength = exec[0].length - spec.openLength - contentLength;
      if (closeLength < 0) return null;

      const { tr } = state;
      tr.delete(range.to - closeLength, range.to);
      tr.delete(range.from, range.from + spec.openLength);
      const markEnd = range.to - closeLength - spec.openLength;
      for (const item of markSpecs) {
        tr.addMark(range.from, markEnd, item.type.create(item.attrs));
      }
      // addStep 会清空 storedMarks，因此必须在全部 addMark 完成后再统一清除。
      for (const item of markSpecs) {
        tr.removeStoredMark(item.type);
      }
    },
  });
}

function createInlineMarkdownInputRules(schema: Schema): InputRule[] {
  const { marks } = schema;
  const rules: InputRule[] = [];
  const notInBacktickAnd =
    (extra: (before: string) => boolean) => (before: string) =>
      !hasUnclosedBacktick(before) && extra(before);

  if (marks.code) {
    const codeType = marks.code;
    rules.push(
      createInlineMarkInputRule({
        pattern: /`([^`\n]+)`$/,
        openLength: 1,
        isValidPrefix: (before) => !before.endsWith("`"),
        marks: () => [{ type: codeType }],
      }),
    );
  }

  if (marks.bold && marks.italic) {
    const boldType = marks.bold;
    const italicType = marks.italic;
    rules.push(
      createInlineMarkInputRule({
        pattern: /\*\*\*([^*\n]+)\*\*\*$/,
        openLength: 3,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("*")),
        marks: () => [{ type: boldType }, { type: italicType }],
      }),
      createInlineMarkInputRule({
        pattern: /___([^_\n]+)___$/,
        openLength: 3,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd(
          (before) => !/[A-Za-z0-9_]$/.test(before),
        ),
        marks: () => [{ type: boldType }, { type: italicType }],
      }),
    );
  }

  if (marks.bold) {
    const boldType = marks.bold;
    rules.push(
      createInlineMarkInputRule({
        pattern: /\*\*([^*\n]+)\*\*$/,
        openLength: 2,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("*")),
        marks: () => [{ type: boldType }],
      }),
      createInlineMarkInputRule({
        pattern: /__([^_\n]+)__$/,
        openLength: 2,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd(
          (before) => !/[A-Za-z0-9_]$/.test(before),
        ),
        marks: () => [{ type: boldType }],
      }),
    );
  }

  if (marks.strike) {
    const strikeType = marks.strike;
    rules.push(
      createInlineMarkInputRule({
        pattern: /~~([^~\n]+)~~$/,
        openLength: 2,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("~")),
        marks: () => [{ type: strikeType }],
      }),
    );
  }

  if (marks.highlight) {
    const highlightType = marks.highlight;
    rules.push(
      createInlineMarkInputRule({
        pattern: /==([^=\n]+)==$/,
        openLength: 2,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("=")),
        marks: () => [{ type: highlightType }],
      }),
    );
  }

  if (marks.italic) {
    const italicType = marks.italic;
    rules.push(
      createInlineMarkInputRule({
        pattern: /\*([^*\n]+)\*$/,
        openLength: 1,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("*")),
        marks: () => [{ type: italicType }],
      }),
      createInlineMarkInputRule({
        pattern: /_([^_\n]+)_$/,
        openLength: 1,
        allowOuterWhitespace: false,
        isValidPrefix: notInBacktickAnd(
          (before) => !/[A-Za-z0-9_]$/.test(before),
        ),
        marks: () => [{ type: italicType }],
      }),
    );
  }

  if (marks.link) {
    const linkType = marks.link;
    rules.push(
      createInlineMarkInputRule({
        pattern: /\[([^\]\n]+)\]\(([^)\s\n]+)\)$/,
        openLength: 1,
        isValidPrefix: notInBacktickAnd((before) => !before.endsWith("!")),
        marks: (exec) => {
          const href = normalizeSafeHref(exec[2] ?? "");
          return href ? [{ type: linkType, attrs: { href } }] : null;
        },
      }),
    );
  }

  return rules;
}

/** 根据当前编辑器 schema（已按 restriction 裁剪）按优先级构造 Markdown 输入规则。 */
export function createMarkdownInputRules(
  schema: Schema,
  generateId: () => string,
): InputRule[] {
  const rules: InputRule[] = [];
  const { nodes } = schema;

  // Step 1: 高频块级语法（任务列表优先于无序列表）
  if (nodes.taskList && nodes.taskItem) {
    rules.push(
      convertBulletItemToTaskRule(nodes.taskList, nodes.taskItem, generateId),
    );
    rules.push(taskListInputRule(nodes.taskList, nodes.taskItem, generateId));
  }
  if (nodes.heading) {
    rules.push(headingInputRule(nodes.heading, generateId));
  }
  if (nodes.bulletList && nodes.listItem) {
    rules.push(bulletListInputRule(nodes.bulletList, generateId));
  }
  if (nodes.orderedList && nodes.listItem) {
    rules.push(orderedListInputRule(nodes.orderedList, generateId));
  }
  if (nodes.blockquote) {
    rules.push(blockquoteInputRule(nodes.blockquote, generateId));
  }

  // Step 2: 结构扩展块（Mermaid 围栏优先于通用代码块，代码块优先于行内反引号）
  if (nodes.mermaidBlock) {
    rules.push(...mermaidBlockInputRules(nodes.mermaidBlock, generateId));
  }
  if (nodes.codeBlock) {
    rules.push(...codeBlockInputRules(nodes.codeBlock, generateId));
  }
  if (nodes.horizontalRule && nodes.paragraph) {
    rules.push(
      ...horizontalRuleInputRules(
        nodes.horizontalRule,
        nodes.paragraph,
        generateId,
      ),
    );
  }
  if (nodes.callout) {
    rules.push(...calloutInputRules(nodes.callout, generateId));
  }
  if (nodes.mathBlock) {
    rules.push(...mathBlockInputRules(nodes.mathBlock, generateId));
  }

  // Step 3: 行内格式与安全链接（长分隔符优先，且受未闭合反引号与 code mark 隔离）
  rules.push(...createInlineMarkdownInputRules(schema));
  if (nodes.inlineMath) {
    rules.push(inlineMathInputRule(nodes.inlineMath));
  }

  return rules;
}

export function createMarkdownInputExtension(generateId: () => string) {
  return Extension.create({
    name: "markdownInput",
    // 高于 draftHistoryAndIds / Keymap 默认优先级，确保回车/块级输入规则先于 listSplit / splitBlock 运行。
    priority: 200,
    addInputRules() {
      return createMarkdownInputRules(this.editor.schema, generateId);
    },
  });
}
