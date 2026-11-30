// P2-T028 斜杠面板纯逻辑单测：斜杠形态解析（含空格放弃过滤）、过滤匹配
// （CJK 子串/大小写）、键盘下标循环。条目来源一致性（insertKinds 与 + 菜单
// 同源）与上下文气泡判定为 React/DOM 行为，由浏览器走查覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import { insertKinds } from "@docfabric/kdoc-editor/core";
import {
  filterSlashItems,
  moveSlashIndex,
  slashQueryFromParagraph,
} from "@docfabric/kdoc-editor/core";

const items = insertKinds.map(([kind, label]) => ({ kind, label }));

test("斜杠形态：/ 开头返回查询串，空查询=刚输入 /", () => {
  assert.equal(slashQueryFromParagraph("/"), "");
  assert.equal(slashQueryFromParagraph("/表"), "表");
  assert.equal(slashQueryFromParagraph("表"), null);
  assert.equal(slashQueryFromParagraph(""), null);
  assert.equal(slashQueryFromParagraph(null), null);
});

test("含空格的查询视为放弃过滤（面板关闭）", () => {
  assert.equal(slashQueryFromParagraph("/表 格"), null);
  assert.equal(slashQueryFromParagraph("/ "), null);
});

test("过滤：CJK 与英文标签的包含匹配", () => {
  const tables = filterSlashItems(items, "表");
  assert.ok(tables.length >= 1);
  assert.ok(tables.every((t) => t.label.includes("表")));
  const headings = filterSlashItems(items, "标题");
  assert.deepEqual(
    headings.map((h) => h.kind),
    ["heading-1", "heading-2", "heading-3", "heading-4"],
  );
  assert.equal(filterSlashItems(items, "附件").length, 1);
  // 空查询返回全部条目。
  assert.equal(filterSlashItems(items, "").length, items.length);
  assert.equal(filterSlashItems(items, "不存在的类别XYZ").length, 0);
});

test("条目来源与 + 菜单同源且含新增项（附件/上传图片/行内公式）", () => {
  const kinds = items.map((i) => i.kind);
  assert.ok(kinds.includes("attachment"), "attachment entry");
  assert.ok(kinds.includes("image-upload"), "image-upload entry");
  assert.ok(kinds.includes("image"), "asset-picker image entry");
  assert.ok(kinds.includes("inlineMath"), "inlineMath entry");
  assert.ok(kinds.includes("mathBlock"), "mathBlock entry");
  assert.ok(kinds.includes("mermaidBlock"), "mermaidBlock entry");
  assert.ok(kinds.includes("table"));
});

test("键盘下标循环与空列表夹紧", () => {
  assert.equal(moveSlashIndex(0, 1, 3), 1);
  assert.equal(moveSlashIndex(2, 1, 3), 0);
  assert.equal(moveSlashIndex(0, -1, 3), 2);
  assert.equal(moveSlashIndex(0, 1, 0), 0);
});
