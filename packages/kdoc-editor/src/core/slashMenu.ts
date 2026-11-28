// 斜杠插入面板（P2-T028）。交互范式吸收自 air-editor 未使用的
// @tiptap/suggestion 依赖与 Notion 式面板（过滤 + 键盘导航），实现收敛为
// 自研过滤逻辑：条目来源与 `+` 块菜单共用同一 insertKinds 定义（冻结规则
// "`/` 与 + 打开同一 Block Insert Menu"的过滤形态——同一来源，防分叉）。
// 纯逻辑，node:test 可测。

export interface SlashItem {
  kind: string;
  label: string;
  keywords?: string;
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

/** 按查询串过滤条目：label 的不区分大小写子串匹配（CJK 场景即包含匹配）。 */
export function filterSlashItems(
  items: readonly SlashItem[],
  query: string,
): SlashItem[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...items];
  return items.filter(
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
