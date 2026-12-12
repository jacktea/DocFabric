import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatIsoDate,
  getTodayIsoDate,
  isIsoDateWithinBounds,
  parseIsoDate,
  resolveCalendarYearBounds,
} from "@docfabric/ui/components/date-picker-model";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("datePickerModel: parseIsoDate and formatIsoDate round-trip strictly without timezone drift", () => {
  const parsed = parseIsoDate("2026-11-17");
  assert.ok(parsed);
  assert.equal(parsed.getFullYear(), 2026);
  assert.equal(parsed.getMonth(), 10);
  assert.equal(parsed.getDate(), 17);
  assert.equal(formatIsoDate(parsed), "2026-11-17");

  assert.ok(parseIsoDate("2024-02-29"));
  assert.equal(parseIsoDate("2026-02-29"), undefined);
  assert.equal(parseIsoDate("2026-02-30"), undefined);
  assert.equal(parseIsoDate("2026-13-01"), undefined);
  assert.equal(parseIsoDate("not-a-date"), undefined);
  assert.equal(parseIsoDate(""), undefined);
  assert.equal(formatIsoDate(null), "");
  assert.equal(formatIsoDate(new Date("invalid")), "");
});

test("datePickerModel: getTodayIsoDate handles UTC and local modes", () => {
  const instant = new Date("2026-11-17T23:30:00.000Z");
  assert.equal(getTodayIsoDate(true, instant), "2026-11-17");
  assert.equal(
    getTodayIsoDate(false, instant),
    formatIsoDate(new Date(instant.getTime())),
  );
});

test("datePickerModel: isIsoDateWithinBounds enforces inclusive min and max bounds", () => {
  assert.equal(
    isIsoDateWithinBounds("2026-11-10", "2026-11-10", "2026-11-20"),
    true,
  );
  assert.equal(
    isIsoDateWithinBounds("2026-11-20", "2026-11-10", "2026-11-20"),
    true,
  );
  assert.equal(
    isIsoDateWithinBounds("2026-11-09", "2026-11-10", "2026-11-20"),
    false,
  );
  assert.equal(
    isIsoDateWithinBounds("2026-11-21", "2026-11-10", "2026-11-20"),
    false,
  );
  assert.equal(
    isIsoDateWithinBounds("2026-02-30", "2026-01-01", "2026-12-31"),
    false,
  );
});

test("datePickerModel: resolveCalendarYearBounds expands around selected and boundary years", () => {
  const todayDate = new Date(2026, 10, 17);
  const defaults = resolveCalendarYearBounds({ todayDate });
  assert.equal(defaults.startMonth.getFullYear(), 2016);
  assert.equal(defaults.endMonth.getFullYear(), 2036);

  const expanded = resolveCalendarYearBounds({
    todayDate,
    selectedDate: new Date(2010, 4, 1),
    maxDate: new Date(2042, 11, 31),
  });
  assert.equal(expanded.startMonth.getFullYear(), 2010);
  assert.equal(expanded.endMonth.getFullYear(), 2042);
});

test("@docfabric/ui DatePicker replaces retired common/DatePicker shim and native date inputs without direct Radix imports", () => {
  assert.equal(
    fs.existsSync(
      path.resolve(__dirname, "../components/common/DatePicker.tsx"),
    ),
    false,
  );
  assert.equal(
    fs.existsSync(
      path.resolve(__dirname, "../components/common/datePickerModel.ts"),
    ),
    false,
  );

  const uiDatePickerSource = fs.readFileSync(
    path.resolve(
      __dirname,
      "../../../../packages/ui/src/components/date-picker.tsx",
    ),
    "utf8",
  );
  assert.match(uiDatePickerSource, /\.\/popover\.tsx/);
  assert.match(uiDatePickerSource, /\.\/calendar\.tsx/);
  assert.match(uiDatePickerSource, /react-day-picker/);
  assert.match(uiDatePickerSource, /bg-surface|border-input/);

  for (const relPath of [
    "../components/analytics/AnalyticsDashboardView.tsx",
    "../components/editor/DocumentEditor.tsx",
  ]) {
    const source = documentEditorSource(path.resolve(__dirname, relPath));
    assert.doesNotMatch(
      source,
      /type=["']date["']/,
      `${relPath} must not use native input[type="date"]`,
    );
    assert.match(source, /<DatePicker\b/);
    assert.doesNotMatch(source, /<UiDatePicker\b/);
    assert.match(source, /@docfabric\/ui/);
    if (relPath.includes("/analytics/")) {
      assert.equal(
        Array.from(source.matchAll(/<DatePicker[^>]*\buseUtcToday/g)).length,
        2,
      );
    }
  }
});
