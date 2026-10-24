import test from "node:test";
import assert from "node:assert/strict";
import {
  THEME_BASELINE,
  THEME_CONTRAST_PAIRS,
  THEME_TOKEN_KEYS,
  effectiveThemeTokens,
  emptyOverrides,
  overriddenCount,
  overridesEqual,
  presetThemeTokens,
  themeContrastLevel,
  themeContrastReport,
  themeContrastSummary,
  themePresetLabel,
  themeRatio,
} from "../components/sites/siteTheme.ts";
import type { ThemeTokenOverrides } from "../services/siteService.ts";

const withOverrides = (
  values: Partial<ThemeTokenOverrides>,
): ThemeTokenOverrides => ({ ...emptyOverrides(), ...values });

test("theme tokens resolve overrides over the frozen baseline with the follow-brand rule", () => {
  const baseline = presetThemeTokens();
  assert.deepEqual(baseline, {
    brandPrimary: "#4338CA",
    pageBackground: "#FFFFFF",
    bodyText: "#1E293B",
    bodyLink: "#4338CA",
    sidebarBackground: "#F8FAFC",
    mutedText: "#64748B",
    borderDivider: "#E2E8F0",
    containerBackground: "#F1F5F9",
  });
  assert.equal(THEME_BASELINE.bodyLink, "");
  const resolved = effectiveThemeTokens(
    withOverrides({ brandPrimary: "#7C3AED", mutedText: "#CBD5E1" }),
  );
  assert.equal(resolved.brandPrimary, "#7C3AED");
  assert.equal(resolved.bodyLink, "#7C3AED");
  assert.equal(resolved.mutedText, "#CBD5E1");
  assert.equal(resolved.bodyText, "#1E293B");
  const explicit = effectiveThemeTokens(
    withOverrides({ brandPrimary: "#7C3AED", bodyLink: "#B45309" }),
  );
  assert.equal(explicit.bodyLink, "#B45309");
  const cleared = effectiveThemeTokens(withOverrides({}));
  assert.equal(cleared.brandPrimary, "#4338CA");
  assert.equal(cleared.bodyLink, "#4338CA");
});

test("contrast ratios match the contract fixtures exactly and grade thresholds", () => {
  assert.equal(themeRatio("#1E293B", "#FFFFFF"), 14.63);
  assert.equal(themeRatio("#7C3AED", "#FFFFFF"), 5.7);
  assert.equal(themeRatio("#64748B", "#FFFFFF"), 4.76);
  assert.equal(themeRatio("#64748B", "#F8FAFC"), 4.55);
  assert.equal(themeRatio("#1E293B", "#F8FAFC"), 13.98);
  assert.equal(themeRatio("#CBD5E1", "#FFFFFF"), 1.48);
  assert.equal(themeRatio("#CBD5E1", "#F8FAFC"), 1.42);
  assert.equal(themeContrastLevel(4.5), "ok");
  assert.equal(themeContrastLevel(4.49), "warn");
  assert.equal(themeContrastLevel(3), "warn");
  assert.equal(themeContrastLevel(2.99), "fail");
});

test("contrast report covers the fixed six pairs in contract order", () => {
  const report = themeContrastReport(
    effectiveThemeTokens(withOverrides({ brandPrimary: "#7C3AED" })),
  );
  assert.equal(report.length, 6);
  assert.deepEqual(
    report.map((c) => [c.foreground, c.background]),
    THEME_CONTRAST_PAIRS.map(([f, b]) => [f, b]),
  );
  const levels = report.map((c) => c.level);
  assert.deepEqual(levels, ["ok", "ok", "ok", "ok", "ok", "ok"]);
  assert.equal(report[1].ratio, 5.7);
});

test("override bookkeeping: count, equality and the closed key set", () => {
  assert.equal(overriddenCount(emptyOverrides()), 0);
  assert.equal(
    overriddenCount(withOverrides({ brandPrimary: "#000000", bodyText: null })),
    1,
  );
  assert.ok(overridesEqual(emptyOverrides(), emptyOverrides()));
  assert.ok(
    !overridesEqual(emptyOverrides(), withOverrides({ bodyText: "#123456" })),
  );
  assert.equal(THEME_TOKEN_KEYS.length, 8);
});

test("contrast summary names the binding figure and counts problems", () => {
  const good = themeContrastSummary(
    themeContrastReport(effectiveThemeTokens(emptyOverrides())),
  );
  assert.equal(good.tone, "ok");
  assert.match(good.label, /^对比度检查良好 4\.55:1$/);
  const weak = themeContrastSummary(
    themeContrastReport(
      effectiveThemeTokens(withOverrides({ mutedText: "#7C8CA0" })),
    ),
  );
  assert.equal(weak.tone, "warn");
  const bad = themeContrastSummary(
    themeContrastReport(
      effectiveThemeTokens(withOverrides({ mutedText: "#CBD5E1" })),
    ),
  );
  assert.equal(bad.tone, "fail");
  assert.match(bad.label, /2 项不足/);
});

test("preset labels resolve catalog keys and fall back to the raw key", () => {
  assert.equal(themePresetLabel("help-center"), "Help Center");
  assert.equal(themePresetLabel("blank"), "Blank Site");
  assert.equal(themePresetLabel("custom-brand-kit"), "custom-brand-kit");
});
