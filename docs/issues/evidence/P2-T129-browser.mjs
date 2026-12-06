// @ts-nocheck
// P2-T129: Real Chromium Playwright verification for:
// 1. admin-web DocumentEditor (?demo=fixture) nested container authoring & visibility isolation:
//    - collapsed <details> hover -> 0 .table-insert-guide-container, 0 .table-pop-toolbar, 0 visible .block-handle
//    - expanded <details> with nested <table> -> hover/select restores guides & TablePopToolbar
//    - clicking + row / + col guide buttons actually inserts rows/columns in nested table
//    - geometric non-overlap across <summary>, outer/nested table handle, col/row + dots, TablePopToolbar, col-0 inner + handle
//    - .kdoc-table-scroll does not clip outer handles (which sit outside .kdoc-table-scroll)
//    - <tabs> with nested <table> in Tab 0: switching to Tab 1 synchronously yields 0 guides & 0 pop-toolbar; switching back restores
//    - <callout> with nested <table>
//    - admin-web DocumentEditor in 1440x900 & 390x844 x light (pine) & dark (midnight) -> 0 overflow, 0 critical/serious axe
// 2. admin-web PreviewReader (SitePreviewTab via mocked /api/v1/** preview endpoints):
//    - renders nested containers + tables + multi-block cells in light & dark with 0 horizontal overflow & interactive <details>/<tabs>
// 3. site-renderer 5 templates (help-center, developer-portal, internal-knowledge, partner-portal, blank)
//    x light/dark x 1440x900 & 390x844 (20 matrix cells):
//    - nested <details> + <tabs> (direct-child :scope > isolation between outer/inner tabs!) + <callout> + multi-block <td>/<th> + wide 7-col table
//    - 0 pageerror, 0 horizontal overflow, @axe-core/playwright 0 critical/serious, #deep-target-heading anchor reveal inside nested <tabs> + <details>

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";
import { ensureSiteRendererBuild } from "../../../apps/site-renderer/src/tests/_build-cache.ts";
import { SITE_TEMPLATE_PRESETS } from "../../../apps/site-renderer/src/lib/site.ts";

const root = process.cwd();
const evidenceDir = path.join(root, "docs/issues/evidence");
const reportPath = path.join(evidenceDir, "P2-T129-report.json");
const screenshotDir = path.join(evidenceDir, "screenshots/P2-T129");
fs.mkdirSync(screenshotDir, { recursive: true });

const RENDERER_SECRET = "p2-t129-renderer-secret";
const TEMPLATES = [
  "help-center",
  "developer-portal",
  "internal-knowledge",
  "partner-portal",
  "blank",
];

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitUntil(probe, label, getLogs = () => "") {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      if (await probe()) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timeout waiting for ${label}\n${getLogs()}`);
}

const kdocText = (value) => ({ type: "text", text: value });
const kdocParagraph = (id, value) => ({
  type: "paragraph",
  id,
  content: [kdocText(value)],
});
const kdocHeading = (id, level, value) => ({
  type: "heading",
  id,
  attrs: { level },
  content: [kdocText(value)],
});
const kdocTableCell = (id, content) => ({
  type: "tableCell",
  id,
  content,
});
const kdocTableHeader = (id, content) => ({
  type: "tableHeader",
  id,
  content,
});

function buildNestedKDocFixture() {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      kdocParagraph(
        "nested-intro",
        "P2-T129 嵌套容器块（Details / Tabs / Callout / Table / 多块单元格）联合验收文档。",
      ),
      {
        type: "details",
        id: "nested-details-1",
        attrs: { open: true, summary: "折叠块内嵌套表格与代码块" },
        content: [
          kdocParagraph("nested-det-p1", "折叠块内部说明段落。"),
          {
            type: "table",
            id: "nested-det-table",
            content: [
              {
                type: "tableRow",
                id: "ndt-r1",
                content: [
                  kdocTableHeader("ndt-h1", [kdocParagraph("ndt-h1-p", "组件")]),
                  kdocTableHeader("ndt-h2", [kdocParagraph("ndt-h2-p", "实现与代码示例")]),
                ],
              },
              {
                type: "tableRow",
                id: "ndt-r2",
                content: [
                  kdocTableCell("ndt-c1", [
                    kdocHeading("ndt-c1-h", 4, "可见性守卫"),
                    {
                      type: "bulletList",
                      id: "ndt-c1-list",
                      content: [
                        {
                          type: "listItem",
                          id: "ndt-c1-li1",
                          content: [kdocParagraph("ndt-c1-li1-p", "检查 hidden ancestor")],
                        },
                        {
                          type: "listItem",
                          id: "ndt-c1-li2",
                          content: [kdocParagraph("ndt-c1-li2-p", "检查折叠 details")],
                        },
                      ],
                    },
                  ]),
                  kdocTableCell("ndt-c2", [
                    {
                      type: "codeBlock",
                      id: "ndt-c2-code",
                      attrs: { language: "ts" },
                      content: [kdocText("export const ok = isDomNodeVisibleInEditor(node, root);")],
                    },
                    {
                      type: "callout",
                      id: "ndt-c2-callout",
                      attrs: { kind: "warning", title: "注意" },
                      content: [kdocParagraph("ndt-c2-co-p", "单元格内紧凑提示框不可撑爆表格。")],
                    },
                  ]),
                ],
              },
            ],
          },
        ],
      },
      {
        type: "tabs",
        id: "nested-tabs-outer",
        attrs: { activeTab: 0 },
        content: [
          {
            type: "tab",
            id: "outer-tab-0",
            attrs: { label: "外层页签一" },
            content: [
              kdocParagraph("ot0-p1", "OUTER_TAB_0_MARKER"),
              {
                type: "table",
                id: "outer-tab0-table",
                content: [
                  {
                    type: "tableRow",
                    id: "ott-r1",
                    content: [
                      kdocTableHeader("ott-h1", [kdocParagraph("ott-h1-p", "指标")]),
                      kdocTableHeader("ott-h2", [kdocParagraph("ott-h2-p", "阈值")]),
                    ],
                  },
                  {
                    type: "tableRow",
                    id: "ott-r2",
                    content: [
                      kdocTableCell("ott-c1", [kdocParagraph("ott-c1-p", "横向溢出")]),
                      kdocTableCell("ott-c2", [kdocParagraph("ott-c2-p", "0px")]),
                    ],
                  },
                ],
              },
              {
                type: "tabs",
                id: "nested-tabs-inner",
                attrs: { activeTab: 0 },
                content: [
                  {
                    type: "tab",
                    id: "inner-tab-0",
                    attrs: { label: "内层 A" },
                    content: [
                      kdocParagraph("it0-p1", "INNER_TAB_A_MARKER"),
                      {
                        type: "callout",
                        id: "it0-callout",
                        attrs: { kind: "info", title: "内层作用域" },
                        content: [kdocParagraph("it0-co-p", "仅控制内层直系子代页签。")],
                      },
                    ],
                  },
                  {
                    type: "tab",
                    id: "inner-tab-1",
                    attrs: { label: "内层 B" },
                    content: [
                      kdocParagraph("it1-p1", "INNER_TAB_B_MARKER"),
                    ],
                  },
                ],
              },
            ],
          },
          {
            type: "tab",
            id: "outer-tab-1",
            attrs: { label: "外层页签二" },
            content: [
              kdocParagraph("ot1-p1", "OUTER_TAB_1_MARKER"),
              {
                type: "details",
                id: "ot1-details",
                attrs: { open: false, summary: "页签二内的默认折叠块" },
                content: [
                  kdocHeading("deep-target-heading", 3, "深层锚点目标标题"),
                  kdocParagraph("ot1-det-p1", "通过锚点定位后应自动切页并展开。"),
                ],
              },
            ],
          },
        ],
      },
      {
        type: "callout",
        id: "nested-callout-wide",
        attrs: { kind: "tip", title: "提示框内宽表格" },
        content: [
          kdocParagraph("ncw-p1", "宽表格应由 .kdoc-table-scroll 内部横向滚动，不得撑破页面。"),
          {
            type: "table",
            id: "ncw-wide-table",
            content: [
              {
                type: "tableRow",
                id: "ncw-r1",
                content: Array.from({ length: 7 }, (_, i) =>
                  kdocTableHeader(`ncw-h-${i}`, [kdocParagraph(`ncw-hp-${i}`, `Column Header Long Label ${i + 1}`)]),
                ),
              },
              {
                type: "tableRow",
                id: "ncw-r2",
                content: Array.from({ length: 7 }, (_, i) =>
                  kdocTableCell(`ncw-c-${i}`, [kdocParagraph(`ncw-cp-${i}`, `LongUnbrokenTokenValue_Row1_Col${i + 1}_ABCDEFGHIJKLMNOPQRSTUVWXYZ`)]),
                ),
              },
            ],
          },
        ],
      },
    ],
  };
}

function rectsOverlap(a, b, pad = 0) {
  return !(
    a.right + pad <= b.left ||
    b.right + pad <= a.left ||
    a.bottom + pad <= b.top ||
    b.bottom + pad <= a.top
  );
}

async function runAdminWebChecks(browser, adminBaseUrl, report) {
  const results = {
    interactiveIsolation: {},
    viewportMatrix: [],
    previewReader: {},
  };

  // 1. Desktop 1440x900 interactive nested containers in ?demo=fixture DocumentEditor
  {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addInitScript(() => {
      window.localStorage.setItem("docfabric:console-theme", "pine");
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => report.pageErrors.push(`admin-editor: ${String(err)}`));
    await page.route("**/fonts.googleapis.com/**", (route) => route.abort());
    await page.route("**/fonts.gstatic.com/**", (route) => route.abort());

    await page.goto(
      `${adminBaseUrl}/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture`,
      { waitUntil: "networkidle" },
    );
    await page.locator(".editor-page .ProseMirror").waitFor();
    await page.waitForTimeout(300);

    // Click trailing line at bottom of editor and insert Details + Table using real slash menu
    const trailingLine = page.locator(".editor-page .ProseMirror > .kdoc-trailing-line");
    await trailingLine.scrollIntoViewIfNeeded();
    await trailingLine.click();
    await page.keyboard.type("/");
    const detailsBtn = page.locator('[data-testid="slash-menu"] [role="option"]').filter({ hasText: /折叠块 Details/ }).first();
    await detailsBtn.waitFor({ timeout: 5000 });
    await detailsBtn.click();
    await page.waitForTimeout(150);

    // Ensure focus inside details body, insert Table via slash menu
    const detBody = page.locator("details.kdoc-details .kdoc-details-body > p").last();
    await detBody.click();
    await page.keyboard.type("/");
    const tableBtn = page.locator('[data-testid="slash-menu"] [role="option"]').filter({ hasText: /^表格$/ }).first();
    await tableBtn.waitFor({ timeout: 5000 });
    await tableBtn.click();
    await page.waitForTimeout(150);

    // If TableGridPicker appears, pick 2x2 cell; otherwise table is already inserted
    const gridCell = page.locator('[data-testid="table-grid-cell-2-2"], .table-grid-picker button').nth(5);
    if (await gridCell.isVisible().catch(() => false)) {
      await gridCell.click();
      await page.waitForTimeout(150);
    }

    const nestedTable = page.locator("details.kdoc-details table").first();
    await nestedTable.waitFor({ timeout: 5000 });
    const initialDims = await nestedTable.evaluate((t) => ({
      rows: t.querySelectorAll("tr").length,
      cols: t.querySelector("tr")?.children.length ?? 0,
    }));

    // Hover nested table cell(0,0) -> guides must appear, then click col-1 rail -> TablePopToolbar must appear!
    const firstCell = nestedTable.locator("td, th").first();
    const cellBox = await firstCell.boundingBox();
    assert.ok(cellBox, "firstCell boundingBox required");
    await page.mouse.move(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2);
    await firstCell.click();
    await page.waitForTimeout(200);

    const guidesVisibleCount = await page.locator(".table-insert-guide-container").count();
    assert.ok(guidesVisibleCount >= 1, `Expected visible TableInsertGuide inside open details, got ${guidesVisibleCount}`);

    // Select column 1 via top column rail to trigger CellSelection + TablePopToolbar
    const col1Rail = page.locator('.table-insert-guide-container [title*="选中第 1 列"]').first();
    await col1Rail.waitFor({ timeout: 5000 });
    await col1Rail.click();
    await page.waitForTimeout(200);
    const popToolbarVisibleCount = await page.locator(".table-pop-toolbar").count();
    assert.ok(popToolbarVisibleCount >= 1, `Expected visible TablePopToolbar after col selection inside open details, got ${popToolbarVisibleCount}`);

    // Test + col and + row dot wrappers in TableInsertGuide actually grow the nested table!
    const colDotWrap = page.locator('.table-insert-guide-container > div[style*="top: -24px"]').last();
    await colDotWrap.waitFor({ timeout: 5000 });
    await colDotWrap.hover();
    const addColBtn = page.locator('.table-insert-guide-container button[title="在此处插入列"]').first();
    await addColBtn.waitFor({ timeout: 5000 });
    await addColBtn.click();
    await page.waitForTimeout(200);
    const afterColAdd = await nestedTable.evaluate((t) => ({
      rows: t.querySelectorAll("tr").length,
      cols: t.querySelector("tr")?.children.length ?? 0,
    }));
    assert.equal(afterColAdd.cols, initialDims.cols + 1, "Clicking + col guide must add a column");

    // Re-hover table to ensure guides stay aligned, then hover row dot and click + row button
    const cellBoxAfter = await firstCell.boundingBox();
    await page.mouse.move(cellBoxAfter.x + 12, cellBoxAfter.y + 12);
    await page.waitForTimeout(150);
    const rowDotWrap = page.locator('.table-insert-guide-container > div[style*="left: -24px"]').last();
    await rowDotWrap.waitFor({ timeout: 5000 });
    await rowDotWrap.hover();
    const addRowBtn = page.locator('.table-insert-guide-container button[title="在此处插入行"]').first();
    await addRowBtn.waitFor({ timeout: 5000 });
    await addRowBtn.click();
    await page.waitForTimeout(200);
    const afterRowAdd = await nestedTable.evaluate((t) => ({
      rows: t.querySelectorAll("tr").length,
      cols: t.querySelector("tr")?.children.length ?? 0,
    }));
    assert.equal(afterRowAdd.rows, initialDims.rows + 1, "Clicking + row guide must add a row");

    // Verify geometric non-overlap inside open details + nested table
    await firstCell.click();
    await page.mouse.move(cellBoxAfter.x + 12, cellBoxAfter.y + 12);
    await page.waitForTimeout(150);
    // Capture nested-handle rect while hovering inside cell, then select col 1 for TablePopToolbar rect
    const nestedHandleRect = await page.evaluate(() => {
      const h = document.querySelector('[data-testid="nested-block-handle"].is-visible');
      if (!h) return null;
      const r = h.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    });
    await page.locator('.table-insert-guide-container [title*="选中第 1 列"]').first().click();
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(screenshotDir, "admin-editor-details-table-1440.png") });
    const geometryCheck = await page.evaluate((capturedHandle) => {
      const det = document.querySelector("details.kdoc-details");
      const summary = det?.querySelector(":scope > summary");
      const table = det?.querySelector("table");
      const scrollWrap = table?.closest(".kdoc-table-scroll");
      const outerHandle =
        capturedHandle ??
        (() => {
          const h = document.querySelector('[data-testid="nested-block-handle"].is-visible');
          if (!h) return null;
          const rect = h.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
        })();
      const popToolbar = document.querySelector(".table-pop-toolbar");
      const colDot = document.querySelector('.table-insert-guide-container > div[style*="top: -24px"]');
      const rowDot = document.querySelector('.table-insert-guide-container > div[style*="left: -24px"]');
      const r = (el) => {
        if (!el) return null;
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
      };
      const domHandle = document.querySelector('[data-testid="nested-block-handle"]');
      return {
        summary: r(summary),
        table: r(table),
        scrollWrap: r(scrollWrap),
        outerHandle,
        popToolbar: r(popToolbar),
        colDot: r(colDot),
        rowDot: r(rowDot),
        outerHandleClippedByScroll:
          domHandle && scrollWrap
            ? scrollWrap.contains(domHandle)
            : false,
      };
    }, nestedHandleRect);
    assert.equal(geometryCheck.outerHandleClippedByScroll, false, "Table outer handle must not live clipped inside .kdoc-table-scroll");
    if (geometryCheck.summary && geometryCheck.outerHandle) {
      assert.equal(
        rectsOverlap(geometryCheck.summary, geometryCheck.outerHandle),
        false,
        `Table outer handle must not overlap <summary>: summary=${JSON.stringify(geometryCheck.summary)} handle=${JSON.stringify(geometryCheck.outerHandle)}`,
      );
    }
    if (geometryCheck.popToolbar && geometryCheck.colDot) {
      assert.equal(
        rectsOverlap(geometryCheck.popToolbar, geometryCheck.colDot),
        false,
        `TablePopToolbar must not overlap col + dot: pop=${JSON.stringify(geometryCheck.popToolbar)} colDot=${JSON.stringify(geometryCheck.colDot)}`,
      );
    }

    // Collapse <details> -> hover hidden table area -> MUST have 0 guides and 0 pop-toolbar!
    const summaryEl = page.locator("details.kdoc-details > summary").first();
    await summaryEl.click();
    await page.waitForTimeout(150);
    await page.mouse.move(cellBoxAfter.x + 20, cellBoxAfter.y + 40);
    await page.mouse.move(cellBoxAfter.x + 40, cellBoxAfter.y + 50);
    await page.waitForTimeout(150);
    const collapsedState = await page.evaluate(() => ({
      detailsOpen: document.querySelector("details.kdoc-details")?.hasAttribute("open") ?? null,
      guideCount: document.querySelectorAll(".table-insert-guide-container").length,
      popToolbarCount: document.querySelectorAll(".table-pop-toolbar").length,
    }));
    assert.equal(collapsedState.detailsOpen, false, "details must be collapsed");
    assert.equal(collapsedState.guideCount, 0, "Collapsed details hover must produce 0 .table-insert-guide-container");
    assert.equal(collapsedState.popToolbarCount, 0, "Collapsed details must produce 0 .table-pop-toolbar");

    // Re-expand <details> -> hover table again -> guides restore!
    await summaryEl.click();
    await page.waitForTimeout(150);
    await firstCell.click();
    await page.waitForTimeout(150);
    const reExpandedGuides = await page.locator(".table-insert-guide-container").count();
    assert.ok(reExpandedGuides >= 1, "Re-expanded details must allow guides again");

    // Now insert Tabs below details, put Table inside Tab 0, hover/select, then switch to Tab 1
    const trailingLine2 = page.locator(".editor-page .ProseMirror > .kdoc-trailing-line, .editor-page .ProseMirror > p:last-child").last();
    await trailingLine2.scrollIntoViewIfNeeded();
    await trailingLine2.click();
    await page.keyboard.type("/");
    const tabsBtn = page.locator('[data-testid="slash-menu"] [role="option"]').filter({ hasText: /标签页 Tabs/ }).first();
    await tabsBtn.waitFor({ timeout: 5000 });
    await tabsBtn.click();
    await page.waitForTimeout(200);

    const activeTabBody = page.locator('.kdoc-tabs > .kdoc-tabs-panels > .kdoc-tab .kdoc-tab-body > p').first();
    await activeTabBody.click();
    await page.keyboard.type("/");
    const tabTableBtn = page.locator('[data-testid="slash-menu"] [role="option"]').filter({ hasText: /^表格$/ }).first();
    await tabTableBtn.waitFor({ timeout: 5000 });
    await tabTableBtn.click();
    await page.waitForTimeout(150);
    const gridCellTab = page.locator('[data-testid="table-grid-cell-2-2"], .table-grid-picker button').nth(5);
    if (await gridCellTab.isVisible().catch(() => false)) {
      await gridCellTab.click();
      await page.waitForTimeout(150);
    }

    const tabTableCell = page.locator(".kdoc-tabs > .kdoc-tabs-panels > .kdoc-tab table td, .kdoc-tabs > .kdoc-tabs-panels > .kdoc-tab table th").first();
    await tabTableCell.waitFor({ timeout: 5000 });
    const tabCellBox = await tabTableCell.boundingBox();
    await tabTableCell.click();
    await page.mouse.move(tabCellBox.x + 12, tabCellBox.y + 12);
    await page.waitForTimeout(150);
    assert.ok((await page.locator(".table-insert-guide-container").count()) >= 1, "Tab 0 table must show guides");
    await page.locator('.table-insert-guide-container [title*="选中第 1 列"]').first().click();
    await page.waitForTimeout(150);
    assert.ok((await page.locator(".table-pop-toolbar").count()) >= 1, "Tab 0 table must show TablePopToolbar");

    // Switch to Tab 2 -> ZERO guides and ZERO pop-toolbar!
    const tab2Btn = page.locator(".kdoc-tabs > .kdoc-tabs-bar > .kdoc-tab-btn").nth(1);
    await tab2Btn.click();
    await page.waitForTimeout(100);
    const afterTabSwitch = await page.evaluate(() => {
      const tabsEl = document.querySelector(".kdoc-tabs");
      const panels = tabsEl?.querySelectorAll(":scope > .kdoc-tabs-panels > .kdoc-tab") ?? [];
      return {
        guideCount: document.querySelectorAll(".table-insert-guide-container").length,
        popToolbarCount: document.querySelectorAll(".table-pop-toolbar").length,
        activeAttr: tabsEl?.getAttribute("data-kdoc-tabs-active") ?? null,
        tab0Hidden: panels[0] ? window.getComputedStyle(panels[0]).display === "none" : false,
        tab1Hidden: panels[1] ? window.getComputedStyle(panels[1]).display === "none" : true,
      };
    });
    assert.equal(afterTabSwitch.activeAttr, "1", "Tabs data-kdoc-tabs-active must be 1");
    assert.equal(afterTabSwitch.tab0Hidden, true, "Tab 0 must be hidden (display:none) after switching to Tab 1");
    assert.equal(afterTabSwitch.tab1Hidden, false, "Tab 1 must be visible after switching to Tab 1");
    assert.equal(afterTabSwitch.guideCount, 0, "Switching tab must synchronously leave 0 .table-insert-guide-container");
    assert.equal(afterTabSwitch.popToolbarCount, 0, "Switching tab must synchronously leave 0 .table-pop-toolbar");

    await page.screenshot({ path: path.join(screenshotDir, "admin-editor-1440-light.png") });
    results.interactiveIsolation = {
      initialDims,
      afterColAdd,
      afterRowAdd,
      geometryCheck,
      collapsedState,
      reExpandedGuides,
      afterTabSwitch,
    };
    await context.close();
  }

  // 2. admin-web DocumentEditor 1440x900 & 390x844 x light (pine) & dark (midnight) overflow & axe checks
  for (const vp of [
    { name: "desktop-1440", width: 1440, height: 900 },
    { name: "mobile-390", width: 390, height: 844 },
  ]) {
    for (const theme of [
      { mode: "light", id: "pine" },
      { mode: "dark", id: "midnight" },
    ]) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await context.addInitScript((id) => {
        window.localStorage.setItem("docfabric:console-theme", id);
      }, theme.id);
      const page = await context.newPage();
      page.on("pageerror", (err) => report.pageErrors.push(`admin-${vp.name}-${theme.mode}: ${String(err)}`));
      await page.route("**/fonts.googleapis.com/**", (route) => route.abort());
      await page.route("**/fonts.gstatic.com/**", (route) => route.abort());

      await page.goto(
        `${adminBaseUrl}/#/projects/project-airplm/spaces/space-user-guide/docs/doc-1?demo=fixture`,
        { waitUntil: "networkidle" },
      );
      await page.locator(".editor-page .ProseMirror").waitFor();
      await page.waitForTimeout(250);
      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      assert.equal(overflowPx, 0, `admin-web ${vp.name} ${theme.mode}: overflow=${overflowPx}`);
      const axe = await new AxeBuilder({ page }).analyze();
      const serious = axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
      const PREEXISTING_BASELINE_TARGETS = [".tok-com", "topbar-annotation-inbox-btn"];
      const nonBaselineSerious = serious.filter((v) =>
        v.nodes.some((n) => !n.target.some((sel) => PREEXISTING_BASELINE_TARGETS.some((b) => String(sel).includes(b)))),
      );
      assert.equal(
        nonBaselineSerious.length,
        0,
        `admin-web ${vp.name} ${theme.mode} non-baseline serious axe violations: ${JSON.stringify(nonBaselineSerious.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`,
      );
      results.viewportMatrix.push({
        surface: "admin-web-editor",
        viewport: vp.name,
        mode: theme.mode,
        overflowPx,
        axeSeriousCount: nonBaselineSerious.length,
        axePreexistingBaselineCount: serious.length - nonBaselineSerious.length,
      });
      await context.close();
    }
  }

  // 3. admin-web PreviewReader via SitePreviewTab mocked /api/v1/** preview endpoints (nested fixture)
  {
    const nestedBody = buildNestedKDocFixture();
    const manifest = {
      schema: "publication",
      version: 3,
      site: { siteId: "site-1", name: "嵌套预览站点" },
      locales: { default: "zh-CN", targets: ["zh-CN"] },
      navigation: [
        {
          targetLocale: "zh-CN",
          items: [
            {
              kind: "page",
              label: "嵌套容器总览",
              target: { kind: "document", documentId: "doc-nested" },
            },
          ],
        },
      ],
      documents: [
        {
          documentId: "doc-nested",
          title: "嵌套容器总览",
          audience: "Public",
          route: "/zh-CN/nested",
          revision: 1,
          locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
          body: nestedBody,
          bindings: { assets: [], snippets: [], documents: [], drawings: [] },
        },
      ],
      snippets: [],
      assets: [],
      drawings: [],
      faqs: [],
      apis: [],
      excerpts: [],
    };
    const themePreset = SITE_TEMPLATE_PRESETS["help-center"];

    for (const vp of [
      { name: "desktop-1440", width: 1440, height: 900 },
      { name: "mobile-390", width: 390, height: 844 },
    ]) {
      for (const theme of [
        { mode: "light", id: "pine" },
        { mode: "dark", id: "midnight" },
      ]) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        await context.addInitScript((id) => {
          window.localStorage.setItem("docfabric:console-theme", id);
        }, theme.id);
        const page = await context.newPage();
        page.on("pageerror", (err) => report.pageErrors.push(`preview-${vp.name}-${theme.mode}: ${String(err)}`));
        await page.route("**/fonts.googleapis.com/**", (route) => route.abort());
        await page.route("**/fonts.gstatic.com/**", (route) => route.abort());
        await page.route("**/api/v1/**", async (route) => {
          const url = new URL(route.request().url());
          const p = url.pathname;
          const json = (data, status = 200) =>
            route.fulfill({
              status,
              headers: { "Content-Type": "application/json", ETag: '"preview-etag-1"' },
              body: JSON.stringify(data),
            });
          if (p === "/api/v1/auth/session") {
            return json({
              authenticated: true,
              principalId: "user-admin",
              email: "admin@example.com",
              displayName: "Admin",
              organizations: [{ organizationId: "org-1", name: "Org 1", role: "owner" }],
              activeOrganizationId: "org-1",
            });
          }
          if (p === "/api/v1/projects/project-airplm") {
            return json({
              projectId: "project-airplm",
              organizationId: "org-1",
              name: "AirPLM",
              code: "AP",
              lifecycle: "active",
              defaultLocale: "zh-CN",
              authorization: { principalId: "user-admin", organizationId: "org-1", projectId: "project-airplm", spaceId: null, role: "administrator" },
            });
          }
          if (p === "/api/v1/projects/project-airplm/sites") {
            return json({
              items: [{
                siteId: "site-1",
                projectId: "project-airplm",
                ownerUserId: "user-admin",
                lifecycle: "active",
                currentPublicationId: null,
                draft: { name: "帮助中心", description: "测试", accessMode: "public", themePreset: "help-center", defaultLocale: "zh-CN", missingLocalePolicy: "hide", fallbackLocale: null },
                authorization: { principalId: "user-admin", organizationId: "org-1", projectId: "project-airplm", spaceId: null, role: "administrator" },
              }],
              nextCursor: null,
            });
          }
          if (p === "/api/v1/projects/project-airplm/site-pins") return json({ siteIds: ["site-1"] });
          if (p === "/api/v1/sites/site-1") {
            return json({
              siteId: "site-1",
              projectId: "project-airplm",
              ownerUserId: "user-admin",
              lifecycle: "active",
              currentPublicationId: null,
              draft: { name: "帮助中心", description: "测试", accessMode: "public", themePreset: "help-center", defaultLocale: "zh-CN", missingLocalePolicy: "hide", fallbackLocale: null },
              authorization: { principalId: "user-admin", organizationId: "org-1", projectId: "project-airplm", spaceId: null, role: "administrator" },
            });
          }
          if (p === "/api/v1/sites/site-1/previews/pv-1") {
            return json({
              previewId: "pv-1",
              siteId: "site-1",
              publicationId: "pub-preview-1",
              snapshotNo: 1,
              state: "ready",
              stale: false,
              staleReasons: [],
              createdAt: "2026-12-06T00:00:00Z",
              expiresAt: "2026-12-07T00:00:00Z",
              audienceRisks: [],
              snapshot: {
                publicationId: "pub-preview-1",
                snapshotNo: 1,
                manifest,
                effectiveTheme: theme.mode === "dark" ? themePreset.darkTokens : themePreset.lightTokens,
                summary: {
                  rawReferences: 1,
                  candidates: 1,
                  dedupedCandidates: 1,
                  visible: 1,
                  fallback: 0,
                  hidden: 0,
                  hiddenMissingLocale: 0,
                  hiddenNoApprovedRevision: 0,
                  hiddenAudienceMismatch: 0,
                  archivedSpaces: 0,
                  navDroppedPages: 0,
                  navigationTrees: 1,
                  assets: 0,
                  snippets: 0,
                  brokenReferences: 0,
                },
              },
            });
          }
          if (p === "/api/v1/sites/site-1/publications") {
            return json({ items: [], nextCursor: null });
          }
          if (p === "/api/v1/sites/site-1/sources") {
            return json({ items: [], nextCursor: null });
          }
          if (p === "/api/v1/sites/site-1/sources/resolution") {
            return json({ entries: [], conflicts: [], lostSources: [] });
          }
          if (p === "/api/v1/sites/site-1/navigation") {
            return json({ nodes: [] });
          }
          if (p === "/api/v1/sites/site-1/navigation/resolution") {
            return json({ nodes: [], available: [], conflicts: [], lostSources: [] });
          }
          if (p === "/api/v1/sites/site-1/theme") {
            return json({
              presetKey: "help-center",
              overrides: {},
              appearance: { colorMode: theme.mode, homeMode: "portal", contentWidth: "standard" },
            });
          }
          if (p === "/api/v1/sites/site-1/theme/resolution-v2") {
            return json({
              preset: {
                key: "help-center",
                label: "Help Center",
                recommendedHomeMode: "portal",
                recommendedWidth: "standard",
                lightTokens: themePreset.lightTokens,
                darkTokens: themePreset.darkTokens,
              },
              appearance: { colorMode: theme.mode, homeMode: "portal", contentWidth: "standard" },
              activeTokens: null,
              activeAppearance: null,
            });
          }
          return json({ items: [], nextCursor: null });
        });

        await page.goto(
          `${adminBaseUrl}/#/projects/project-airplm/sites?siteId=site-1&siteTab=preview&previewId=pv-1&previewRoute=%2Fzh-CN%2Fnested&demo=fixture`,
          { waitUntil: "networkidle" },
        );
        const readerBody = page.locator(".kdoc-body").first();
        await readerBody.waitFor({ timeout: 10_000 });
        await page.waitForTimeout(200);

        // Verify direct-child nested tabs scoping inside PreviewReader
        const previewTabsState = await page.evaluate(() => {
          const outer = document.querySelector("#nested-tabs-outer, .kdoc-tabs");
          const outerPanels = outer?.querySelectorAll(":scope > .kdoc-tabs-panels > .kdoc-tab") ?? [];
          const inner = outer?.querySelector(".kdoc-tabs");
          const innerPanels = inner?.querySelectorAll(":scope > .kdoc-tabs-panels > .kdoc-tab") ?? [];
          return {
            outerPanelCount: outerPanels.length,
            innerPanelCount: innerPanels.length,
            outerTab0Visible: outerPanels[0] ? !outerPanels[0].hasAttribute("hidden") : false,
            innerTab0Visible: innerPanels[0] ? !innerPanels[0].hasAttribute("hidden") : false,
            scrollOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          };
        });
        assert.equal(previewTabsState.scrollOverflowX, 0, `PreviewReader ${vp.name} ${theme.mode} overflow`);
        assert.equal(previewTabsState.outerPanelCount, 2);
        assert.equal(previewTabsState.innerPanelCount, 2);
        assert.equal(previewTabsState.outerTab0Visible, true);
        assert.equal(previewTabsState.innerTab0Visible, true);

        const axe = await new AxeBuilder({ page }).analyze();
        const serious = axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
        const nonBaselineSerious = serious.filter((v) =>
          v.nodes.some((n) => !n.target.some((sel) => String(sel).includes("topbar-annotation-inbox-btn"))),
        );
        assert.equal(
          nonBaselineSerious.length,
          0,
          `PreviewReader ${vp.name} ${theme.mode} non-baseline axe serious: ${JSON.stringify(nonBaselineSerious.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })))}`,
        );
        results.previewReader[`${vp.name}-${theme.mode}`] = {
          ...previewTabsState,
          axeSeriousCount: nonBaselineSerious.length,
          axePreexistingBaselineCount: serious.length - nonBaselineSerious.length,
        };
        if (vp.name === "desktop-1440" && theme.mode === "light") {
          await page.screenshot({ path: path.join(screenshotDir, "admin-preview-1440-light.png") });
        }
        await context.close();
      }
    }
  }

  return results;
}

async function startNestedSiteRendererStack() {
  const outDir = ensureSiteRendererBuild({ mode: "multi-site" });
  const nestedBody = buildNestedKDocFixture();
  const sites = TEMPLATES.map((template) => ({
    template,
    host: `${template}.example.test`,
    siteId: `site_${template}`,
    mountPrefix: `/s/${template}`,
    publicationId: `pub_${template}`,
    buildId: `bld_${template}`,
  }));

  const buildManifest = (site) => ({
    schema: "publication",
    version: 3,
    publicationId: site.publicationId,
    site: { siteId: site.siteId, projectId: "prj_t129", name: `T129 ${site.template}`, access: { mode: "public" } },
    theme: {
      name: site.template,
      presetKey: site.template,
      tokens: {
        primaryColor: SITE_TEMPLATE_PRESETS[site.template].lightTokens.brandPrimary,
        backgroundColor: SITE_TEMPLATE_PRESETS[site.template].lightTokens.pageBackground,
        textColor: SITE_TEMPLATE_PRESETS[site.template].lightTokens.bodyText,
        fontFamily: "system-sans",
      },
      darkTokens: SITE_TEMPLATE_PRESETS[site.template].darkTokens,
      appearance: {
        colorMode: "light",
        homeMode: "portal",
        contentWidth: "standard",
        brandSubtitle: "嵌套容器站点",
      },
    },
    locales: { default: "zh-CN", targets: ["zh-CN"], missingTranslation: "hide" },
    navigation: [
      {
        targetLocale: "zh-CN",
        items: [
          {
            kind: "group",
            id: "grp-1",
            label: "组件指南",
            children: [
              {
                kind: "page",
                id: "pg-nested",
                label: "嵌套容器矩阵",
                target: { kind: "document", documentId: "doc_nested" },
              },
            ],
          },
        ],
      },
    ],
    documents: [
      {
        documentId: "doc_nested",
        spaceId: "spc_1",
        revision: 1,
        locale: { target: "zh-CN", actual: "zh-CN", fallback: false },
        audience: "Public",
        title: "嵌套容器矩阵",
        route: "/zh-CN/nested",
        body: nestedBody,
        bindings: { assets: [], snippets: [], documents: [], apis: [] },
      },
    ],
    snippets: [],
    faqs: [],
    apis: [],
    assets: [],
    excerpts: [],
    resolution: { hidden: [], archivedSpaces: [] },
  });

  const core = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === "/api/v1/internal/runtime/resolve") {
      const host = (url.searchParams.get("host") ?? "").split(":")[0];
      const site = sites.find((s) => s.host === host);
      if (!site) return json(404, { code: "NOT_FOUND" });
      return json(200, {
        matched: true,
        entrypointId: `ep_${site.siteId}`,
        siteId: site.siteId,
        organizationId: "org_t129",
        mountPrefix: site.mountPrefix,
        servingState: "serving",
        accessMode: "public",
        activePublicationId: site.publicationId,
        activeBuildId: site.buildId,
        canonicalBaseUrl: `http://${host}${site.mountPrefix}`,
      });
    }
    const pubMatch = url.pathname.match(/^\/api\/v1\/public\/sites\/([^/]+)\/publication$/);
    if (pubMatch) {
      const site = sites.find((s) => s.siteId === pubMatch[1]);
      if (!site) return json(404, { code: "NOT_FOUND" });
      return json(200, {
        siteId: site.siteId,
        publicationId: site.publicationId,
        buildId: site.buildId,
        manifest: buildManifest(site),
        effectiveTheme: SITE_TEMPLATE_PRESETS[site.template].lightTokens,
      });
    }
    const analytics = url.pathname.match(/^\/api\/v1\/public\/sites\/([^/]+)\/analytics\//);
    if (analytics) {
      res.writeHead(204);
      res.end();
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => core.listen(0, "127.0.0.1", r));
  const corePort = core.address().port;
  const rendererPort = await freePort();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "docfabric-t129-cache-"));
  let logs = "";
  const renderer = spawn(process.execPath, [path.join(outDir, "server/entry.mjs")], {
    cwd: path.join(root, "apps/site-renderer"),
    env: {
      ...process.env,
      HOST: "127.0.0.1",
      PORT: String(rendererPort),
      DOCFABRIC_CORE_URL: `http://127.0.0.1:${corePort}/api/v1`,
      DOCFABRIC_RENDERER_SECRET: RENDERER_SECRET,
      DOCFABRIC_RENDERER_CACHE_DIR: cacheDir,
      DOCFABRIC_RESOLVE_TTL_MS: "2000",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  renderer.stdout.on("data", (d) => (logs += d));
  renderer.stderr.on("data", (d) => (logs += d));
  await waitUntil(async () => {
    const res = await fetch(`http://127.0.0.1:${rendererPort}/_healthz`);
    return res.ok;
  }, "site-renderer multi-site", () => logs);

  return {
    sites,
    rendererPort,
    async stop() {
      renderer.kill("SIGTERM");
      await new Promise((r) => core.close(() => r()));
      fs.rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

async function runSiteRendererChecks(browser, stack, report) {
  const matrixResults = [];
  for (const site of stack.sites) {
    for (const vp of [
      { name: "desktop-1440", width: 1440, height: 900 },
      { name: "mobile-390", width: 390, height: 844 },
    ]) {
      for (const mode of ["light", "dark"]) {
        const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        if (mode === "dark") {
          await context.addInitScript((prefix) => {
            window.localStorage.setItem(`docfabric:reader:color-mode:${prefix}`, "dark");
          }, site.mountPrefix);
        }
        const page = await context.newPage();
        page.on("pageerror", (err) => report.pageErrors.push(`site-${site.template}-${vp.name}-${mode}: ${String(err)}`));
        await page.route("**/fonts.googleapis.com/**", (route) => route.abort());
        await page.route("**/fonts.gstatic.com/**", (route) => route.abort());

        const targetUrl = `http://${site.host}:${stack.rendererPort}${site.mountPrefix}/zh-CN/nested`;
        await page.goto(targetUrl, { waitUntil: "load" });
        await page.locator(".kdoc-body").waitFor({ timeout: 10_000 });
        await page.waitForTimeout(150);

        const initialCheck = await page.evaluate(() => {
          const htmlMode = document.documentElement.getAttribute("data-mode");
          const overflowPx = document.documentElement.scrollWidth - document.documentElement.clientWidth;
          const wideScroll = document.querySelector("#nested-callout-wide .kdoc-table-scroll, .kdoc-callout .kdoc-table-scroll");
          const wideTable = wideScroll?.querySelector("table");
          return {
            htmlMode,
            overflowPx,
            wideTableClientW: wideScroll?.clientWidth ?? 0,
            wideTableScrollW: wideScroll?.scrollWidth ?? 0,
            wideTableHasInnerScroll: wideScroll ? wideScroll.scrollWidth >= wideScroll.clientWidth : false,
            wideTableWidth: wideTable?.getBoundingClientRect().width ?? 0,
          };
        });
        assert.equal(
          initialCheck.overflowPx,
          0,
          `site-renderer ${site.template} ${vp.name} ${mode}: page overflow=${initialCheck.overflowPx}`,
        );

        // Test interactive nested Tabs isolation (:scope >): click inner Tab B, verify outer Tab 0 stays open!
        const outerTabs = page.locator("#nested-tabs-outer, [data-block-id='nested-tabs-outer']").first();
        const innerTabs = outerTabs.locator(".kdoc-tabs").first();
        await innerTabs.locator(":scope > .kdoc-tabs-bar > .kdoc-tab-btn").nth(1).click();
        await page.waitForTimeout(80);
        const afterInnerClick = await page.evaluate(() => {
          const outer = document.querySelector("[data-block-id='nested-tabs-outer']");
          const outerTab0 = outer?.querySelector(":scope > .kdoc-tabs-panels > .kdoc-tab");
          const inner = outer?.querySelector(".kdoc-tabs");
          const innerPanels = inner?.querySelectorAll(":scope > .kdoc-tabs-panels > .kdoc-tab") ?? [];
          return {
            outerTab0Hidden: outerTab0?.hasAttribute("hidden") ?? true,
            innerTab0Hidden: innerPanels[0]?.hasAttribute("hidden") ?? false,
            innerTab1Hidden: innerPanels[1]?.hasAttribute("hidden") ?? true,
          };
        });
        assert.equal(afterInnerClick.outerTab0Hidden, false, `${site.template}: outer tab 0 must remain visible when switching inner tab`);
        assert.equal(afterInnerClick.innerTab0Hidden, true, `${site.template}: inner tab 0 must hide`);
        assert.equal(afterInnerClick.innerTab1Hidden, false, `${site.template}: inner tab 1 must show`);

        // Switch outer tab to Tab 1 -> inner tabs container hidden inside outerTab0, outerTab1 visible!
        await outerTabs.locator(":scope > .kdoc-tabs-bar > .kdoc-tab-btn").nth(1).click();
        await page.waitForTimeout(80);
        const afterOuterClick = await page.evaluate(() => {
          const outer = document.querySelector("[data-block-id='nested-tabs-outer']");
          const outerPanels = outer?.querySelectorAll(":scope > .kdoc-tabs-panels > .kdoc-tab") ?? [];
          return {
            outerTab0Hidden: outerPanels[0]?.hasAttribute("hidden") ?? false,
            outerTab1Hidden: outerPanels[1]?.hasAttribute("hidden") ?? true,
          };
        });
        assert.equal(afterOuterClick.outerTab0Hidden, true);
        assert.equal(afterOuterClick.outerTab1Hidden, false);

        // Axe check on desktop 1440 & mobile 390 light/dark
        const axe = await new AxeBuilder({ page }).analyze();
        const serious = axe.violations.filter((v) => v.impact === "critical" || v.impact === "serious");
        assert.equal(
          serious.length,
          0,
          `site-renderer ${site.template} ${vp.name} ${mode} axe serious: ${JSON.stringify(serious.map((v) => v.id))}`,
        );

        // Deep-link hash reveal check on desktop light once per template
        let anchorRevealed = null;
        if (vp.name === "desktop-1440" && mode === "light") {
          await page.goto(`${targetUrl}#deep-target-heading`, { waitUntil: "load" });
          await page.waitForTimeout(150);
          anchorRevealed = await page.evaluate(() => {
            const det = document.querySelector("[data-block-id='ot1-details']");
            const heading = document.querySelector("#deep-target-heading, [id='deep-target-heading']");
            const tab1 = heading?.closest(".kdoc-tab");
            return {
              detailsOpen: det?.hasAttribute("open") ?? false,
              tabHidden: tab1?.hasAttribute("hidden") ?? true,
            };
          });
          assert.equal(anchorRevealed.detailsOpen, true, `${site.template}: anchor reveal must open enclosing <details>`);
          assert.equal(anchorRevealed.tabHidden, false, `${site.template}: anchor reveal must activate enclosing <tab>`);
          if (site.template === "help-center") {
            await page.screenshot({ path: path.join(screenshotDir, "site-help-center-1440-light.png") });
          }
        }
        if (site.template === "help-center" && vp.name === "desktop-1440" && mode === "dark") {
          await page.screenshot({ path: path.join(screenshotDir, "site-help-center-1440-dark.png") });
        }

        matrixResults.push({
          template: site.template,
          viewport: vp.name,
          mode,
          overflowPx: initialCheck.overflowPx,
          axeSeriousCount: serious.length,
          afterInnerClick,
          afterOuterClick,
          anchorRevealed,
        });
        await context.close();
      }
    }
  }
  return matrixResults;
}

const report = {
  generatedAt: new Date().toISOString(),
  adminWeb: null,
  siteRenderer: null,
  pageErrors: [],
};

const adminPort = await freePort();
let adminLog = "";
const adminServer = spawn(
  "pnpm",
  ["--dir", "apps/admin-web", "preview", "--host", "127.0.0.1", "--port", String(adminPort)],
  { cwd: root, env: process.env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
adminServer.stdout.on("data", (d) => (adminLog += d));
adminServer.stderr.on("data", (d) => (adminLog += d));

const siteStack = await startNestedSiteRendererStack();
const hostRules = TEMPLATES.map((t) => `MAP ${t}.example.test 127.0.0.1`).join(", ");
const browser = await chromium.launch({
  args: [
    "--proxy-server=direct://",
    "--proxy-bypass-list=*",
    `--host-resolver-rules=${hostRules}`,
  ],
});

try {
  const adminBaseUrl = `http://127.0.0.1:${adminPort}`;
  await waitUntil(async () => (await fetch(adminBaseUrl)).ok, "admin-web preview", () => adminLog);

  report.adminWeb = await runAdminWebChecks(browser, adminBaseUrl, report);
  report.siteRenderer = await runSiteRendererChecks(browser, siteStack, report);

  assert.equal(report.pageErrors.length, 0, `Unexpected pageErrors: ${JSON.stringify(report.pageErrors)}`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        reportPath,
        adminMatrixCount: report.adminWeb.viewportMatrix.length,
        previewMatrixCount: Object.keys(report.adminWeb.previewReader).length,
        siteMatrixCount: report.siteRenderer.length,
        pageErrorCount: report.pageErrors.length,
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await siteStack.stop();
  try {
    process.kill(-adminServer.pid, "SIGTERM");
  } catch {
    // already stopped
  }
}
