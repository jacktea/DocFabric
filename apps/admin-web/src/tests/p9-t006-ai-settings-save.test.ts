import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const readAdminSrc = (rel: string): string =>
  fs.readFileSync(path.resolve(__dirname, "../", rel), "utf8");

test("P9-T006: AI settings sections without a <form> must wire FormActions submit via button mode", () => {
  // 回归背景（真实栈验收暴露）：FormActions 默认 submitType="submit" 渲染
  // <Button type="submit" onClick={undefined}>，只有包裹在 <form onSubmit> 内才会触发提交。
  // ProjectAiSettingsSection / SiteAiSettingsSection 均未包裹 <form>，
  // 点击「保存 AI 能力设置 / 保存站点 AI 设置」静默无效（设置永远无法经 UI 保存）。
  // 修复方式：显式 submitType="button" 让 onClick 直连 handleSave。
  for (const rel of [
    "components/settings/ProjectAiSettingsSection.tsx",
    "components/sites/SiteAiSettingsSection.tsx",
  ]) {
    const src = readAdminSrc(rel);
    assert.match(
      src,
      /submitType="button"/,
      `${rel} renders FormActions outside an onSubmit <form> wrapper; it must pass submitType="button" or the save button silently does nothing`,
    );
  }
});

test("FormActions button mode must route clicks to onSubmit; submit mode stays form-driven", () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, "../components/patterns/FormActions.tsx"),
    "utf8",
  );
  // 守卫 FormActions 的契约本身：button 模式必须绑定 onClick，submit 模式必须交还 <form>。
  assert.match(
    src,
    /type=\{submitType\}/,
    "FormActions must render the button with the caller-provided submitType",
  );
  assert.match(
    src,
    /onClick=\{submitType === "button" \? onSubmit : undefined\}/,
    "FormActions button mode must call onSubmit directly; submit mode must rely on the surrounding <form>",
  );
});
