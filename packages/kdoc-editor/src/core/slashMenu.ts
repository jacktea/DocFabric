// 斜杠插入面板（P2-T028）。交互范式吸收自 air-editor 未使用的
// @tiptap/suggestion 依赖与 Notion 式面板（过滤 + 键盘导航），实现收敛为
// 自研过滤逻辑：条目来源与 `+` 块菜单共用同一 insertKinds 定义（冻结规则
// "`/` 与 + 打开同一 Block Insert Menu"的过滤形态——同一来源，防分叉）。
// 纯逻辑，node:test 可测。
import type { EditorState } from "@tiptap/pm/state";
import type { EditorBlockRestriction } from "./extensions.ts";
import { canInsertBlockKindAt } from "./nestingPolicy.ts";

export interface SlashItem {
  kind: string;
  label: string;
  keywords?: string;
  /** True when the item inserts inline content (allowed mid-sentence via `/`). */
  inline?: boolean;
}

export interface SlashCursorContext {
  query: string;
  /** True when `/` is triggered mid-sentence or inside a non-paragraph textblock. */
  inlineOnly: boolean;
  /** Document range of `/query` (inclusive of `/`). */
  from: number;
  to: number;
}

/**
 * 解析光标所在段落是否处于斜杠输入态：段落文本以 "/" 开头时返回 "/" 之后
 * 的查询串（空串 = 刚输入 "/"）；否则 null。面板随查询串过滤，段落不再是
 * 斜杠形态（输入被清空/移动到别的段落）即关闭。
 */
export function slashQueryFromParagraph(
  paragraphText: string | null,
): string | null {
  if (paragraphText === null) return null;
  if (!paragraphText.startsWith("/")) return null;
  // 查询串本身不再允许空格：含空格视为已放弃过滤、回到普通文本输入。
  const query = paragraphText.slice(1);
  if (/\s/.test(query)) return null;
  return query;
}

/**
 * 解析光标处是否处于斜杠命令输入态（支持段首块级插入，也支持段落/标题等
 * 文本流中在空白后输入 `/公式` 触发行内插入；排除 URL/路径中的 `a/b`）。
 */
export function slashContextAtCursor(
  state: EditorState,
): SlashCursorContext | null {
  const { selection } = state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code) return null;

  const textBefore = parent.textBetween(0, $from.parentOffset, "\0", "\0");
  const match = /(?:^|\s)(\/([^\s]*))$/.exec(textBefore);
  if (!match) return null;

  const token = match[1];
  const query = match[2] ?? "";
  const slashOffsetInParent = textBefore.length - token.length;
  const atParagraphStart =
    parent.type.name === "paragraph" &&
    slashOffsetInParent === 0 &&
    $from.parentOffset === parent.content.size;

  return {
    query,
    inlineOnly: !atParagraphStart,
    from: $from.start() + slashOffsetInParent,
    to: $from.pos,
  };
}

/** 判断按下 `/` 键时光标前是否允许唤起斜杠面板（段首或空白之后）。 */
export function shouldOpenSlashOnKey(state: EditorState): boolean {
  const { selection } = state;
  if (!selection.empty) return false;
  const { $from } = selection;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code) return false;
  if ($from.parentOffset === 0) return true;
  const textBefore = parent.textBetween(0, $from.parentOffset, "\0", "\0");
  return /\s$/.test(textBefore);
}

/** 按查询串与当前光标嵌套上下文过滤条目：label 的不区分大小写子串匹配，并剔除当前上下文非法的块类型。 */
export function filterSlashItems(
  items: readonly SlashItem[],
  query: string,
  options?: {
    inlineOnly?: boolean;
    state?: EditorState;
    anchorPos?: number;
    restriction?: EditorBlockRestriction;
  },
): SlashItem[] {
  let pool = options?.inlineOnly
    ? items.filter((item) => item.inline === true)
    : [...items];
  if (options?.state !== undefined) {
    const pos = options.anchorPos ?? options.state.selection.from;
    pool = pool.filter(
      (item) =>
        item.inline === true ||
        item.kind === "ai" ||
        canInsertBlockKindAt(
          options.state!,
          pos,
          item.kind,
          options.restriction,
        ),
    );
  }
  const needle = query.trim().toLowerCase();
  if (!needle) return pool;
  return pool.filter(
    (item) =>
      item.label.toLowerCase().includes(needle) ||
      Boolean(item.keywords && item.keywords.toLowerCase().includes(needle)),
  );
}

/** 键盘导航：index 在 [0, len) 内循环。 */
export function moveSlashIndex(
  index: number,
  delta: 1 | -1,
  len: number,
): number {
  if (len === 0) return 0;
  return (index + delta + len) % len;
}

/**
 * 计算斜杠列表在键盘切换选中项后需要调整的 `scrollTop`。
 * 选中项已在容器可视范围内（含上下留白 `padding`）时返回 `null`。
 */
export function computeScrollIntoViewTop(params: {
  itemTop: number;
  itemHeight: number;
  scrollTop: number;
  clientHeight: number;
  padding?: number;
}): number | null {
  const { itemTop, itemHeight, scrollTop, clientHeight, padding = 5 } = params;
  if (clientHeight <= 0 || itemHeight <= 0) return null;
  const itemBottom = itemTop + itemHeight;
  const viewBottom = scrollTop + clientHeight;
  if (itemTop - padding < scrollTop) {
    return Math.max(0, itemTop - padding);
  }
  if (itemBottom + padding > viewBottom) {
    return Math.max(0, itemBottom + padding - clientHeight);
  }
  return null;
}
