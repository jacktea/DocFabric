// 2026-11-05 统一取色器的纯逻辑测试：HEX/RGB/HSV 互转、输入归一化、
// 受控色板合法性与预览用 rgba。DOM 交互（拖拽 SVG 面板）由浏览器走查覆盖。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  colorWithOpacity,
  cssRgba,
  fillDarkPresets,
  fillLightPresets,
  hexToHsv,
  hexToRgb,
  highlightBackgroundStyle,
  highlightColor,
  highlightPresets,
  hsvToHex,
  hsvToRgb,
  isContractColor,
  isContractOpacity,
  normalizeHex,
  rgbToHex,
  rgbToHsv,
  textColorPresets,
} from "@docfabric/kdoc-editor/core";

test("normalizeHex：接受 #rgb/#rrggbb，省略 # 也可，输出小写 6 位", () => {
  assert.equal(normalizeHex("#abc"), "#aabbcc");
  assert.equal(normalizeHex("AABBCC"), "#aabbcc");
  assert.equal(normalizeHex("  #1f2937 "), "#1f2937");
  assert.equal(normalizeHex("#12345"), null);
  assert.equal(normalizeHex("#gggggg"), null);
  assert.equal(normalizeHex(""), null);
});

test("HEX ↔ RGB ↔ HSV 互转保持颜色不变（无颜色漂移）", () => {
  for (const hex of [
    "#000000",
    "#ffffff",
    "#1f2937",
    "#7c3aed",
    "#2563eb",
    "#059669",
    "#d97706",
    "#b91c1c",
    "#fce7f3",
  ]) {
    const rgb = hexToRgb(hex);
    assert.ok(rgb, hex);
    assert.equal(rgbToHex(rgb), hex);
    assert.equal(hsvToHex(hexToHsv(hex)), hex, `hsv roundtrip ${hex}`);
    assert.equal(rgbToHex(hsvToRgb(rgbToHsv(rgb))), hex, `hsv rgb ${hex}`);
  }
});

test("HSV 边界：色相环绕、饱和度为 0 时为灰阶", () => {
  assert.equal(hsvToHex({ h: 360, s: 100, v: 100 }), "#ff0000");
  assert.equal(hsvToHex({ h: 0, s: 0, v: 0 }), "#000000");
  assert.equal(hsvToHex({ h: 0, s: 0, v: 100 }), "#ffffff");
  assert.equal(hsvToHex({ h: 120, s: 100, v: 100 }), "#00ff00");
  assert.equal(hsvToHex({ h: 240, s: 100, v: 100 }), "#0000ff");
});

test("cssRgba：预览用 alpha，不进入文档", () => {
  assert.equal(cssRgba("#1f2937", 100), "rgba(31, 41, 55, 1)");
  assert.equal(cssRgba("#1f2937", 50), "rgba(31, 41, 55, 0.5)");
  assert.equal(cssRgba("not-a-color", 100), "rgba(0, 0, 0, 1)");
});

test("受控色板：全部是合法 6 位 HEX、无重复，受控高亮合法", () => {
  const all = [
    ...textColorPresets.map((preset) => preset.value),
    ...fillLightPresets.map((preset) => preset.value),
    ...fillDarkPresets.map((preset) => preset.value),
    highlightColor,
  ];
  for (const value of all) assert.equal(normalizeHex(value), value, value);
  assert.equal(
    new Set(textColorPresets.map((preset) => preset.value)).size,
    textColorPresets.length,
  );
  assert.equal(
    new Set(fillLightPresets.map((preset) => preset.value)).size,
    fillLightPresets.length,
  );
  assert.equal(
    new Set(fillDarkPresets.map((preset) => preset.value)).size,
    fillDarkPresets.length,
  );
});

test("合同形态：颜色 6 位 HEX、透明度整数 1..100", () => {
  assert.equal(isContractColor("#aabbcc"), true);
  assert.equal(isContractColor("#AABBCC"), true);
  assert.equal(isContractColor("#fff"), false);
  assert.equal(isContractColor("rgb(0,0,0)"), false);
  assert.equal(isContractColor(null), false);
  assert.equal(isContractOpacity(1), true);
  assert.equal(isContractOpacity(100), true);
  assert.equal(isContractOpacity(0), false);
  assert.equal(isContractOpacity(101), false);
  assert.equal(isContractOpacity(50.5), false);
  assert.equal(isContractOpacity("50"), false);
});

test("highlight 呈现：无 attrs 走默认黄色；合法颜色/透明度转 rgba", () => {
  assert.equal(highlightBackgroundStyle(null), null);
  assert.equal(highlightBackgroundStyle({}), null);
  assert.equal(
    highlightBackgroundStyle({ color: "#fde68a" }),
    "background-color: #fde68a",
  );
  assert.equal(
    highlightBackgroundStyle({ color: "#fde68a", opacity: 60 }),
    "background-color: rgba(253, 230, 138, 0.6)",
  );
  assert.equal(
    highlightBackgroundStyle({ opacity: 40 }),
    "background-color: rgba(254, 240, 138, 0.4)",
  );
  // 非法值是编辑器内部脏数据：回退默认，不把 CSS 注入 style。
  assert.equal(
    highlightBackgroundStyle({ color: "red", opacity: 60 }),
    "background-color: rgba(254, 240, 138, 0.6)",
  );
});

test("色板与透明度组合：100% 保留 HEX，其余 rgba；高亮预设含默认黄", () => {
  assert.equal(colorWithOpacity("#dbeafe", 100), "#dbeafe");
  assert.equal(colorWithOpacity("#dbeafe", 70), "rgba(219, 234, 254, 0.7)");
  assert.ok(
    highlightPresets.some((preset) => preset.value === highlightColor),
    "默认黄色在文字背景色板中",
  );
  for (const preset of highlightPresets)
    assert.equal(normalizeHex(preset.value), preset.value, preset.value);
});
