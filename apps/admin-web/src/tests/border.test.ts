// P2-T033 边框纯逻辑测试：合同取值域、attrs→CSS、UI 状态→可落盘 attrs。
// 不依赖 DOM/ProseMirror；编辑器渲染/命令与读者端共用同一组判定。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BORDER_WIDTH_OPTIONS,
  DEFAULT_BORDER_COLOR,
  UNSET_BORDER,
  borderAttrsOf,
  borderCss,
  isContractBorderStyle,
  isContractBorderWidth,
  isUnsetBorder,
  readBorder,
} from "@docfabric/kdoc-editor/core";

test("合同边框样式：none/solid/dashed/dotted，其余拒绝", () => {
  for (const style of ["none", "solid", "dashed", "dotted"])
    assert.equal(isContractBorderStyle(style), true, style);
  for (const style of ["double", "groove", "", null, 1])
    assert.equal(isContractBorderStyle(style), false, String(style));
});

test("合同边框粗细：整数 1..8，UI 四档在合同内", () => {
  assert.equal(isContractBorderWidth(1), true);
  assert.equal(isContractBorderWidth(8), true);
  assert.equal(isContractBorderWidth(0), false);
  assert.equal(isContractBorderWidth(9), false);
  assert.equal(isContractBorderWidth(1.5), false);
  assert.equal(isContractBorderWidth("2"), false);
  for (const width of BORDER_WIDTH_OPTIONS)
    assert.equal(isContractBorderWidth(width), true, String(width));
});

test("未设置边框：四件套全空/缺省才是继承默认", () => {
  assert.equal(isUnsetBorder({}), true);
  assert.equal(
    isUnsetBorder({
      borderStyle: null,
      borderWidth: null,
      borderColor: null,
      borderOpacity: null,
    }),
    true,
  );
  assert.equal(isUnsetBorder({ borderStyle: "none" }), false);
  assert.equal(isUnsetBorder({ borderWidth: 1 }), false);
});

test("readBorder：缺省补 1px/默认灰/100%，非法值回退", () => {
  assert.deepEqual(readBorder(null), UNSET_BORDER);
  assert.deepEqual(readBorder({ borderStyle: "dashed" }), {
    style: "dashed",
    width: 1,
    color: DEFAULT_BORDER_COLOR,
    opacity: 100,
  });
  assert.deepEqual(
    readBorder({
      borderStyle: "solid",
      borderWidth: 4,
      borderColor: "#2563eb",
      borderOpacity: 60,
    }),
    { style: "solid", width: 4, color: "#2563eb", opacity: 60 },
  );
  assert.deepEqual(
    readBorder({
      borderStyle: "double" as never,
      borderWidth: 99,
      borderColor: "#fff",
      borderOpacity: 0,
    }),
    UNSET_BORDER,
  );
});

test("borderCss：未设置 null；none 显式；100% 用 hex，其余 rgba", () => {
  assert.equal(borderCss(null), null);
  assert.equal(borderCss({}), null);
  assert.equal(borderCss({ borderStyle: "none" }), "border: none");
  assert.equal(
    borderCss({
      borderStyle: "solid",
      borderWidth: 2,
      borderColor: "#94a3b8",
    }),
    "border: 2px solid #94a3b8",
  );
  assert.equal(
    borderCss({
      borderStyle: "dotted",
      borderWidth: 8,
      borderColor: "#AABBCC",
      borderOpacity: 1,
    }),
    "border: 8px dotted rgba(170, 187, 204, 0.01)",
  );
  // 样式存在但 width/color 缺省时补默认值；非法值不进入 CSS。
  assert.equal(
    borderCss({ borderStyle: "dashed", borderWidth: 99, borderColor: "red" }),
    `border: 1px dashed ${DEFAULT_BORDER_COLOR}`,
  );
});

test("borderAttrsOf：默认态不落盘；none 只保留 style；100% 省略", () => {
  assert.equal(borderAttrsOf(UNSET_BORDER), null);
  assert.deepEqual(borderAttrsOf({ ...UNSET_BORDER, style: "none" }), {
    borderStyle: "none",
  });
  assert.deepEqual(
    borderAttrsOf({
      style: "solid",
      width: 2,
      color: "#2563eb",
      opacity: 100,
    }),
    { borderStyle: "solid", borderWidth: 2, borderColor: "#2563eb" },
  );
  assert.deepEqual(
    borderAttrsOf({
      style: "dashed",
      width: 3,
      color: "#2563eb",
      opacity: 40,
    }),
    {
      borderStyle: "dashed",
      borderWidth: 3,
      borderColor: "#2563eb",
      borderOpacity: 40,
    },
  );
});
