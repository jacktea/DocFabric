#!/usr/bin/env node
// Playwright Chromium E2E acceptance suite for P2-T183 (ADR-083 / Spec §9 #1-#18).
//
// Starts `scripts/kdoc-block-permissions-demo.mjs --no-build` on an ephemeral port,
// exercises real browser interactions across block/classic shells, React/Vanilla/Shadow DOM,
// light/dark themes, all 7 writable NodeViews, documentInclude expansion/cycle/max-depth,
// Track 2 compose/decompose, TS+Go parity verifier, and writes a JSON report.
//
// Usage:
//   node scripts/p2-t183-block-permissions-e2e.mjs
//   node scripts/p2-t183-block-permissions-e2e.mjs --report /tmp/p2-t183-report.json
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const args = process.argv.slice(2);
const reportIdx = args.indexOf("--report");
const reportPath =
  reportIdx >= 0 && args[reportIdx + 1]
    ? path.resolve(args[reportIdx + 1])
    : path.join(repoRoot, "docs/issues/evidence/P2-T183-report.json");

const MOD = process.platform === "darwin" ? "Meta" : "Control";

function startDemoServer() {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        path.join(repoRoot, "scripts/kdoc-block-permissions-demo.mjs"),
        "--no-build",
      ],
      {
        cwd: repoRoot,
        env: { ...process.env, GOTOOLCHAIN: "local" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(
        new Error(
          `Demo server timed out starting.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
        ),
      );
    }, 45000);

    /** @param {Buffer | string} chunk */
    const onData = (chunk) => {
      stdout += chunk.toString();
      const m = /http:\/\/127\.0\.0\.1:(\d+)\//.exec(stdout);
      if (m) {
        clearTimeout(timer);
        resolve({ child, baseUrl: `http://127.0.0.1:${m[1]}` });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("exit", (code) => {
      if (!/http:\/\/127\.0\.0\.1:(\d+)\//.test(stdout)) {
        clearTimeout(timer);
        reject(
          new Error(
            `Demo server exited early (${code}).\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`,
          ),
        );
      }
    });
  });
}

/**
 * @param {import("playwright").Page} page
 * @param {string} selector
 * @param {number} [offsetStart]
 * @param {number} [offsetEnd]
 */
async function selectElementText(page, selector, offsetStart = 0, offsetEnd) {
  await page.evaluate(
    /** @param {{ sel: string, start: number, end?: number }} arg */
    ({ sel, start, end }) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`Missing element for selection: ${sel}`);
      el.scrollIntoView({ block: "center" });
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const node = walker.nextNode();
      const range = document.createRange();
      if (node) {
        const len = node.textContent?.length ?? 0;
        range.setStart(node, Math.min(start, len));
        range.setEnd(node, Math.min(end ?? len, len));
      } else {
        range.selectNodeContents(el);
      }
      const selObj = window.getSelection();
      selObj?.removeAllRanges();
      selObj?.addRange(range);
      const editor = el.closest(".tiptap");
      if (editor instanceof HTMLElement) editor.focus();
    },
    { sel: selector, start: offsetStart, end: offsetEnd },
  );
  await page.waitForTimeout(80);
}

/**
 * @param {import("playwright").Page} page
 * @param {string} fromSel
 * @param {string} toSel
 */
async function selectAcrossElements(page, fromSel, toSel) {
  await page.evaluate(
    /** @param {{ a: string, b: string }} arg */
    ({ a, b }) => {
      const elA = document.querySelector(a);
      const elB = document.querySelector(b);
      if (!elA || !elB) {
        throw new Error(`Missing elements for cross selection: ${a}, ${b}`);
      }
      elA.scrollIntoView({ block: "center" });
      const wA = document.createTreeWalker(elA, NodeFilter.SHOW_TEXT);
      const wB = document.createTreeWalker(elB, NodeFilter.SHOW_TEXT);
      const tA = wA.nextNode();
      const tB = wB.nextNode();
      if (!tA || !tB) throw new Error("Missing text nodes for cross selection");
      const range = document.createRange();
      range.setStart(tA, 0);
      range.setEnd(tB, Math.min(4, tB.textContent?.length ?? 0));
      const selObj = window.getSelection();
      selObj?.removeAllRanges();
      selObj?.addRange(range);
      const editor = elA.closest(".tiptap");
      if (editor instanceof HTMLElement) editor.focus();
    },
    { a: fromSel, b: toSel },
  );
  await page.waitForTimeout(80);
}

async function run() {
  const startedAt = new Date().toISOString();
  const { child, baseUrl } = await startDemoServer();
  let browser = null;
  /** @type {string[]} */
  const pageErrors = [];
  /** @type {string[]} */
  const consoleErrors = [];
  /** @type {Array<{ id: number, title: string, passed: boolean, detail?: unknown, error?: string }>} */
  const checks = [];

  /**
   * @param {number} id
   * @param {string} title
   * @param {() => Promise<unknown>} fn
   */
  const record = async (id, title, fn) => {
    try {
      const detail = await fn();
      checks.push({ id, title, passed: true, detail });
      console.log(`PASS [#${id}] ${title}`);
    } catch (err) {
      checks.push({
        id,
        title,
        passed: false,
        error: err instanceof Error ? err.message : String(err),
      });
      console.error(`FAIL [#${id}] ${title}:`, err);
    }
  };

  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    const page = await context.newPage();
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto(baseUrl + "/", { waitUntil: "networkidle" });
    await page.waitForSelector('[data-ready="react"][data-state="ready"]', {
      timeout: 15000,
    });
    await page.waitForSelector('[data-ready="vanilla"][data-state="ready"]', {
      timeout: 15000,
    });
    await page.waitForSelector('[data-ready="wc"][data-state="ready"]', {
      timeout: 15000,
    });
    // Allow async documentInclude resolution and TOC refresh to settle.
    await page.waitForTimeout(600);

    // #1 普通只读块全写入口拦截
    await record(
      1,
      "普通只读块全写入口拦截（输入/粘贴/拖拽/InputRules/格式化/拒绝事件）",
      async () => {
        const sel = '#react-host [data-block-id="req-002-locked-p"]';
        const before = await page.locator(sel).textContent();
        const tagBefore = await page.locator(sel).evaluate((el) => el.tagName);
        const deniedBefore = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state.deniedCount,
        );
        await page.locator(sel).click();
        await page.keyboard.type("TAMPER");
        await page.keyboard.press(`${MOD}+b`);
        await page.evaluate((s) => {
          const el = document.querySelector(s);
          const dt = new DataTransfer();
          dt.setData("text/plain", "PASTE_TAMPER");
          el?.dispatchEvent(
            new ClipboardEvent("paste", {
              clipboardData: dt,
              bubbles: true,
              cancelable: true,
            }),
          );
        }, sel);
        // 拖拽写入拦截
        await page.evaluate((s) => {
          const el = document.querySelector(s);
          if (!(el instanceof HTMLElement)) return;
          const rect = el.getBoundingClientRect();
          const dt = new DataTransfer();
          dt.setData("text/plain", "DROP_TAMPER");
          el.dispatchEvent(
            new DragEvent("drop", {
              dataTransfer: dt,
              clientX: rect.left + 8,
              clientY: rect.top + rect.height / 2,
              bubbles: true,
              cancelable: true,
            }),
          );
        }, sel);
        // InputRules（# 转标题 / - 转列表）拦截
        await selectElementText(page, sel, 0, 0);
        await page.keyboard.type("# ");
        await page.keyboard.type("- ");
        await page.waitForTimeout(150);
        const after = await page.locator(sel).textContent();
        const tagAfter = await page.locator(sel).evaluate((el) => el.tagName);
        const deniedAfter = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state.deniedCount,
        );
        assert.equal(after, before, "readonly paragraph must stay unchanged");
        assert.equal(
          tagAfter,
          tagBefore,
          "InputRules must not convert readonly paragraph",
        );
        assert.ok(
          deniedAfter > deniedBefore,
          `expected deniedCount to grow (${deniedBefore} -> ${deniedAfter})`,
        );
        return {
          deniedDelta: deniedAfter - deniedBefore,
          textUnchanged: true,
          dropBlocked: true,
          inputRulesBlocked: true,
          tagAfter,
        };
      },
    );

    // #2 跨“可写 + 只读”选区操作原子拒绝
    await record(
      2,
      "跨可写+只读选区删除/输入整体原子拒绝（Fail-Closed）",
      async () => {
        const rwSel = '#react-host [data-block-id="req-003-p1"]';
        const roSel = '#react-host [data-block-id="call-003-p"]';
        const rwBefore = await page.locator(rwSel).textContent();
        const roBefore = await page.locator(roSel).textContent();
        await selectAcrossElements(page, rwSel, roSel);
        await page.keyboard.press("Backspace");
        await page.keyboard.type("CROSS_TAMPER");
        await page.waitForTimeout(150);
        const rwAfter = await page.locator(rwSel).textContent();
        const roAfter = await page.locator(roSel).textContent();
        assert.equal(
          rwAfter,
          rwBefore,
          "writable block must not be partially edited",
        );
        assert.equal(
          roAfter,
          roBefore,
          "readonly callout child must stay intact",
        );
        return { rwUnchanged: true, roUnchanged: true };
      },
    );

    // #3 跨边界 Backspace / Delete
    await record(3, "跨边界 Backspace / Delete 不触发合并", async () => {
      const rwSel = '#react-host [data-block-id="req-003-p1"]';
      const roSel = '#react-host [data-block-id="call-003-p"]';
      const rwBefore = await page.locator(rwSel).textContent();
      const roBefore = await page.locator(roSel).textContent();
      const blockCountBefore = await page
        .locator("#react-host [data-block-id]")
        .count();
      const rwLen = rwBefore?.length ?? 0;
      await selectElementText(page, rwSel, rwLen, rwLen);
      await page.keyboard.press("Delete");
      await page.waitForTimeout(100);
      const afterDeleteRw = await page.locator(rwSel).textContent();
      const afterDeleteRo = await page.locator(roSel).textContent();
      const blockCountAfterDelete = await page
        .locator("#react-host [data-block-id]")
        .count();
      assert.equal(
        blockCountAfterDelete,
        blockCountBefore,
        "boundary Delete must not change block count",
      );
      assert.equal(
        afterDeleteRw,
        rwBefore,
        "boundary Delete must not alter preceding writable block",
      );
      assert.equal(
        afterDeleteRo,
        roBefore,
        "boundary Delete must not merge into following readonly block",
      );

      // Start of req-004-p1 (preceded by req-004-h)
      const roPrevSel = '#react-host [data-block-id="req-004-h"]';
      const roStartSel = '#react-host [data-block-id="req-004-p1"]';
      const roPrevBefore = await page.locator(roPrevSel).textContent();
      const roStartBefore = await page.locator(roStartSel).textContent();
      await selectElementText(page, roStartSel, 0, 0);
      await page.keyboard.press("Backspace");
      await page.waitForTimeout(100);
      assert.equal(
        await page.locator("#react-host [data-block-id]").count(),
        blockCountBefore,
        "boundary Backspace must not change block count",
      );
      assert.equal(await page.locator(roPrevSel).textContent(), roPrevBefore);
      assert.equal(await page.locator(roStartSel).textContent(), roStartBefore);
      return {
        blockCountStable: blockCountBefore,
        boundaryDeleteBlocked: true,
        boundaryBackspaceBlocked: true,
      };
    });

    // #4 Mod-a 分层全选
    await record(
      4,
      "Mod-a 分层全选（首次限可写范围，二次全选整篇）",
      async () => {
        const rwSel = '#react-host [data-block-id="req-003-p1"]';
        await page.locator(rwSel).click();
        await page.waitForTimeout(80);
        await page.keyboard.press(`${MOD}+a`);
        await page.waitForTimeout(100);
        const firstSel = await page.evaluate(() =>
          String(window.getSelection()?.toString() ?? ""),
        );
        await page.keyboard.press(`${MOD}+a`);
        await page.waitForTimeout(100);
        // ProseMirror AllSelection exposes full-document content through copy event
        // even when Chromium omits contenteditable=false subtrees from window.getSelection().toString().
        const secondCopy = await page.evaluate(() => {
          const editor = document.querySelector("#react-host .tiptap");
          const dt = new DataTransfer();
          const ev = new ClipboardEvent("copy", {
            clipboardData: dt,
            bubbles: true,
            cancelable: true,
          });
          editor?.dispatchEvent(ev);
          return dt.getData("text/plain");
        });
        assert.ok(
          firstSel.length > 0,
          "first Mod-a must select editable scope",
        );
        assert.ok(
          firstSel.includes("可编辑安全描述"),
          `first Mod-a must cover active editable block, got: ${firstSel}`,
        );
        assert.ok(
          !firstSel.includes("合规提示"),
          "first Mod-a must exclude readonly callout text",
        );
        assert.ok(
          secondCopy.length > firstSel.length,
          `second Mod-a must expand selection (${firstSel.length} -> ${secondCopy.length})`,
        );
        assert.ok(
          secondCopy.includes("合规提示") && secondCopy.includes("基线模块"),
          "second Mod-a must select full document including readonly blocks",
        );
        // Collapse selection back safely inside req-001-p1 before next test
        await page.locator('#react-host [data-block-id="req-001-p1"]').click();
        await page.waitForTimeout(120);
        return { firstLen: firstSel.length, secondCopyLen: secondCopy.length };
      },
    );

    // #5 section 自身结构锁 + 正文可写 & #6 section 回车防拆裂
    await record(5, "section 自身结构锁 + 正文可写且删空保留空段", async () => {
      const secCountBefore = await page
        .locator("#react-host .kdoc-section")
        .count();
      const bodySel = '#react-host [data-block-id="req-001-p1"]';
      await page.locator(bodySel).click();
      await page.keyboard.type(" [EDIT_OK]");
      await page.waitForTimeout(120);
      const editedText = await page.locator(bodySel).textContent();
      assert.ok(
        editedText?.includes("[EDIT_OK]"),
        "editable section body must accept input",
      );

      // 真实删空 wl-sec（edit:true, delete:false）内唯一子块：先删 wl-h 再经 deleteBlockTransaction 删唯一子块 wl-p，
      // 断言原地保留空段落且 section.id 不变
      const wlSecSel = '#whitelist-host section[data-block-id="wl-sec"]';
      assert.equal(await page.locator(wlSecSel).count(), 1);
      const deletedH = await page.evaluate(() =>
        /** @type {any} */ (window).__kdocPermissionsDemo.whitelist.deleteBlock(
          "wl-h",
        ),
      );
      assert.equal(
        deletedH,
        true,
        "deleting wl-h inside editable wl-sec must succeed",
      );
      const deletedOnlyP = await page.evaluate(() =>
        /** @type {any} */ (window).__kdocPermissionsDemo.whitelist.deleteBlock(
          "wl-p",
        ),
      );
      assert.equal(
        deletedOnlyP,
        true,
        "deleting last child wl-p inside delete:false wl-sec must succeed via empty paragraph fallback",
      );
      await page.waitForTimeout(120);
      const wlSecEmptyState = await page.evaluate(() => {
        const sec = document.querySelector(
          '#whitelist-host section[data-block-id="wl-sec"]',
        );
        const body = sec?.querySelector(".kdoc-section-body");
        const children = Array.from(body?.children ?? []);
        return {
          exists: Boolean(sec),
          id: sec?.getAttribute("data-block-id") ?? null,
          childCount: children.length,
          firstTag: children[0]?.tagName ?? null,
          text: (body?.textContent ?? "").trim(),
        };
      });
      assert.equal(
        wlSecEmptyState.exists,
        true,
        "wl-sec must survive emptying",
      );
      assert.equal(
        wlSecEmptyState.id,
        "wl-sec",
        "wl-sec id must remain intact",
      );
      assert.equal(
        wlSecEmptyState.childCount,
        1,
        `expected 1 empty fallback paragraph inside emptied wl-sec, got ${JSON.stringify(wlSecEmptyState)}`,
      );
      assert.equal(wlSecEmptyState.firstTag, "P");
      assert.equal(wlSecEmptyState.text, "");

      assert.equal(
        await page.evaluate(() =>
          /** @type {any} */ (
            window
          ).__kdocPermissionsDemo.whitelist.attemptUnauthorizedEdit(
            "wl-ro-p",
            "X",
          ),
        ),
        true,
      );
      const secCountAfter = await page
        .locator("#react-host .kdoc-section")
        .count();
      assert.equal(secCountAfter, secCountBefore);
      return {
        editableBodyUpdated: true,
        sectionCountStable: secCountAfter,
        wlSecEmptyState,
      };
    });

    await record(
      6,
      "section 回车防拆裂（连续回车不拆出新 section）",
      async () => {
        const secCountBefore = await page
          .locator("#react-host .kdoc-section")
          .count();
        const bodySel = '#react-host [data-block-id="req-001-p1"]';
        const len = (await page.locator(bodySel).textContent())?.length ?? 0;
        await selectElementText(page, bodySel, len, len);
        await page.keyboard.press("Enter");
        await page.keyboard.type("同段续写");
        await page.keyboard.press("Enter");
        await page.keyboard.type("再次回车");
        await page.waitForTimeout(150);
        const secCountAfter = await page
          .locator("#react-host .kdoc-section")
          .count();
        assert.equal(
          secCountAfter,
          secCountBefore,
          "pressing Enter inside section must not split section",
        );
        const req001Text = await page
          .locator('#react-host section[data-block-id="req-001"]')
          .textContent();
        assert.ok(req001Text?.includes("同段续写"));
        assert.ok(req001Text?.includes("再次回车"));
        return { sectionCount: secCountAfter };
      },
    );

    // #7 父只读 + 子可写
    await record(
      7,
      "父只读 + 子可写（req-002 锁定，仅表格单元格可改）",
      async () => {
        const roBrother = '#react-host [data-block-id="req-002-locked-p"]';
        const cellSel = '#react-host [data-block-id="req-002-cell-p1"]';
        const broBefore = await page.locator(roBrother).textContent();
        await page.locator(roBrother).click();
        await page.keyboard.type("NO");
        await page.locator(cellSel).click();
        await page.keyboard.type("!");
        await page.waitForTimeout(120);
        assert.equal(await page.locator(roBrother).textContent(), broBefore);
        assert.ok((await page.locator(cellSel).textContent())?.includes("!"));
        return { brotherLocked: true, cellEditable: true };
      },
    );

    // #8 父可写 + 子只读
    await record(
      8,
      "父可写 + 子只读（req-003 可写，callout 锁定）",
      async () => {
        const rwOuter = '#react-host [data-block-id="req-003-p1"]';
        const roInner = '#react-host [data-block-id="call-003-p"]';
        const roBefore = await page.locator(roInner).textContent();
        await page.locator(rwOuter).click();
        await page.keyboard.type(" +OK");
        await page.locator(roInner).click();
        await page.keyboard.type("BAD");
        await page.waitForTimeout(120);
        assert.ok((await page.locator(rwOuter).textContent())?.includes("+OK"));
        assert.equal(await page.locator(roInner).textContent(), roBefore);
        return { outerEditable: true, calloutLocked: true };
      },
    );

    // #9 default-readonly 白名单新建
    await record(
      9,
      "default-readonly 白名单新建、连续输入与显式锁收紧",
      async () => {
        const createdBefore = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .createdCount,
        );
        await page.locator("#wl-insert-root-btn").click();
        await page.waitForTimeout(120);
        await page.keyboard.type("白名单新段可写");
        await page.waitForTimeout(120);
        const createdAfter = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .createdCount,
        );
        const textAfterType = await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.whitelist.getText(),
        );
        assert.ok(
          createdAfter > createdBefore,
          "expected onBlockCreated event",
        );
        assert.ok(
          textAfterType.includes("白名单新段可写"),
          "newly created root block must be editable immediately",
        );
        await page.locator("#wl-lock-new-btn").click();
        await page.waitForTimeout(120);
        const newId = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .lastWhitelistCreatedId,
        );
        const canEditAfterLock = await page.evaluate(
          (id) =>
            /** @type {any} */ (
              window
            ).__kdocPermissionsDemo.whitelist.canEditBlock(id),
          newId,
        );
        assert.equal(
          canEditAfterLock,
          false,
          "explicit host lock must apply immediately",
        );
        return { createdDelta: createdAfter - createdBefore, lockedId: newId };
      },
    );

    // #11 远端协同预留通道（在历史清空前顺便独立验证）
    await record(
      11,
      "远端协同预留通道（blockPermissionBypass: remote）",
      async () => {
        const deniedResult = await page.evaluate(() =>
          /** @type {any} */ (
            window
          ).__kdocPermissionsDemo.whitelist.attemptUnauthorizedEdit(
            "wl-ro-p",
            "ILLEGAL",
          ),
        );
        assert.equal(deniedResult, true, "unauthorized edit must be blocked");
        await page.locator("#wl-remote-bypass-btn").click();
        await page.waitForTimeout(100);
        const updated = await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.whitelist.getText(),
        );
        assert.ok(
          updated.includes("[remote-sync]"),
          "remote bypass transaction must update readonly block",
        );
        return { unauthorizedBlocked: true, remoteBypassApplied: true };
      },
    );

    // #10 权限热收紧、浮层关闭、Undo 拦截与 clearHistory()
    await record(
      10,
      "权限热收紧关闭浮层、Undo 原子拦截与 clearHistory()",
      async () => {
        // Switch to classic so we can inspect toolbar readonly & open dropdown
        await page.locator('[data-variant-choice="classic"]').click();
        await page.waitForTimeout(200);
        await page.locator('#react-host [data-block-id="req-001-p1"]').click();
        await page.keyboard.type(" UNDO_TEST");
        await page.waitForTimeout(150);

        const toolbar = page.locator(
          '#react-host [data-testid="classic-toolbar"]',
        );
        assert.equal(await toolbar.getAttribute("data-readonly"), "false");

        // Open a classic toolbar dropdown and verify it is open before hot tightening
        const styleTrigger = toolbar.locator(
          '[data-classic-action="block-style"]',
        );
        assert.ok(
          (await styleTrigger.count()) > 0,
          "expected classic toolbar text-style dropdown trigger",
        );
        await styleTrigger.first().click();
        await page.waitForTimeout(100);
        const dropdownExpandedBefore = await styleTrigger
          .first()
          .getAttribute("aria-expanded");
        assert.equal(
          dropdownExpandedBefore,
          "true",
          "expected classic toolbar dropdown to open before hot tighten",
        );

        // Check in req-001 (hot tighten -> readonly)
        await page
          .locator('#react-host .doors-checkout-btn[data-block-id="req-001"]')
          .click();
        await page.waitForTimeout(180);
        assert.equal(await toolbar.getAttribute("data-readonly"), "true");
        const dropdownExpandedAfter = await styleTrigger
          .first()
          .getAttribute("aria-expanded");
        assert.equal(
          dropdownExpandedAfter,
          "false",
          "expected classic toolbar dropdown to close on hot tighten",
        );
        assert.equal(
          await page
            .locator(
              '#react-host [data-testid="classic-toolbar"] .kdoc-classic-dropdown',
            )
            .count(),
          0,
          "expected no open dropdown panel remaining after hot tighten",
        );

        // Undo touching now-locked req-001 must be rejected without wiping stack
        const canUndoBefore = await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.reactCanUndo(),
        );
        assert.equal(canUndoBefore, true, "expected undo stack non-empty");
        const req001BeforeUndo = await page
          .locator('#react-host [data-block-id="req-001-p1"]')
          .textContent();
        await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.reactUndo(),
        );
        await page.waitForTimeout(120);
        const req001AfterUndo = await page
          .locator('#react-host [data-block-id="req-001-p1"]')
          .textContent();
        assert.equal(
          req001AfterUndo,
          req001BeforeUndo,
          "locked undo must fail closed",
        );
        assert.equal(
          await page.evaluate(() =>
            /** @type {any} */ (window).__kdocPermissionsDemo.reactCanUndo(),
          ),
          true,
          "undo stack must remain intact after rejected undo",
        );

        // Explicit clearHistory clears stack
        await page.locator("#clear-history-btn").click();
        await page.waitForTimeout(100);
        assert.equal(
          await page.evaluate(() =>
            /** @type {any} */ (window).__kdocPermissionsDemo.reactCanUndo(),
          ),
          false,
          "clearHistory must empty undo stack",
        );

        // Unlock req-001 again for subsequent checks
        await page
          .locator('#react-host .doors-checkout-btn[data-block-id="req-001"]')
          .click();
        await page.waitForTimeout(150);
        return {
          hotTightenToolbarReadonly: true,
          undoBlocked: true,
          cleared: true,
        };
      },
    );

    // #12 7 类可写 NodeView 与编号/表列宽命令禁用态
    await record(
      12,
      "7 类可写 NodeView 与编号/表列宽只读态禁用且不可绕过",
      async () => {
        const nv = page.locator("#nodeviews-host");
        const taskCheckboxDisabled = await nv
          .locator(".kdoc-task-checkbox")
          .isDisabled();
        assert.equal(
          taskCheckboxDisabled,
          true,
          "taskItem checkbox must be disabled",
        );

        // codeBlock: readonly title/language spans (no input) and hidden resize handle
        const codeRoState = await nv
          .locator(".kdoc-code")
          .first()
          .evaluate((el) => ({
            hasTitleInput: Boolean(
              el.querySelector("input.kdoc-code-title-input"),
            ),
            hasTitleSpan: Boolean(el.querySelector("span.kdoc-code-title")),
            hasLangSpan: Boolean(el.querySelector("span.kdoc-code-lang")),
            resizeHidden:
              el
                .querySelector(".kdoc-code-resize-handle")
                ?.hasAttribute("hidden") ?? true,
          }));
        assert.equal(
          codeRoState.hasTitleInput,
          false,
          "codeBlock title input must be absent in readonly",
        );
        assert.equal(
          codeRoState.hasTitleSpan,
          true,
          "codeBlock title must render as readonly span",
        );
        assert.equal(
          codeRoState.hasLangSpan,
          true,
          "codeBlock lang must render as readonly badge",
        );
        assert.equal(
          codeRoState.resizeHidden,
          true,
          "codeBlock resize handle must be hidden in readonly",
        );

        // image: no resize handles rendered in readonly
        assert.equal(
          await nv
            .locator('[data-block-id="nv-img"] .image-resize-handle')
            .count(),
          0,
          "image resize handles must not render in readonly",
        );

        // drawing: no resize handles or edit button in readonly
        const drawingRoState = await nv
          .locator('[data-block-id="nv-drawing"]')
          .evaluate((el) => ({
            resizeCount: el.querySelectorAll(".kdoc-drawing-resize-handle")
              .length,
            hasEditBtn: Boolean(el.querySelector('button[title*="编辑"]')),
          }));
        assert.equal(
          drawingRoState.resizeCount,
          0,
          "drawing resize handles must be absent in readonly",
        );
        assert.equal(
          drawingRoState.hasEditBtn,
          false,
          "drawing edit button must be hidden in readonly",
        );

        // mathBlock & inlineMath: preview is not an interactive editor trigger in readonly
        const mathBlockPreview = nv.locator(
          '[data-block-id="nv-math"] .kdoc-math-block-preview',
        );
        const inlineMathEl = nv.locator(
          '[data-block-id="nv-inline-math-p"] .kdoc-math-inline',
        );
        assert.equal(
          await mathBlockPreview.getAttribute("role"),
          null,
          "mathBlock preview must not expose button role in readonly",
        );
        assert.equal(
          await inlineMathEl.getAttribute("role"),
          null,
          "inlineMath must not expose button role in readonly",
        );
        await mathBlockPreview.click();
        await inlineMathEl.click();
        await page.waitForTimeout(80);
        assert.equal(
          await nv
            .locator('[data-block-id="nv-math"] .kdoc-math-source-panel')
            .isVisible()
            .catch(() => false),
          false,
          "mathBlock source panel must not open on click in readonly",
        );
        assert.equal(
          await page.locator(".kdoc-math-inline-popover").count(),
          0,
          "inlineMath popover must not open on click in readonly",
        );

        // mermaid: clicking preview must not reveal editor panel in readonly
        await nv
          .locator('[data-block-id="nv-mermaid"] .kdoc-mermaid-preview')
          .click();
        await page.waitForTimeout(80);
        assert.equal(
          await nv
            .locator('[data-block-id="nv-mermaid"] .kdoc-mermaid-editor-panel')
            .isVisible()
            .catch(() => false),
          false,
          "mermaid editor panel must stay closed in readonly",
        );

        const colsEditableAttr = await nv
          .locator('[data-block-id="nv-cols"]')
          .getAttribute("data-columns-editable");
        assert.equal(
          colsEditableAttr,
          null,
          "columns must not be editable in readonly",
        );

        const headingNumDisabled = await nv
          .locator(".kdoc-heading-number-btn")
          .first()
          .isDisabled();
        assert.equal(
          headingNumDisabled,
          true,
          "heading numbering button must be disabled",
        );

        const blockedAttrs = await page.evaluate(() => {
          const d = /** @type {any} */ (window).__kdocPermissionsDemo;
          return {
            taskItem: d.nodeViews.attemptMutateBlockAttr("nv-task", {
              checked: true,
            }),
            codeBlock: d.nodeViews.attemptMutateBlockAttr("nv-code", {
              language: "py",
            }),
            image: d.nodeViews.attemptMutateBlockAttr("nv-img", { width: 400 }),
            drawing: d.nodeViews.attemptMutateBlockAttr("nv-drawing", {
              title: "hacked",
            }),
            mathBlock: d.nodeViews.attemptMutateBlockAttr("nv-math", {
              latex: "1+1",
            }),
            inlineMath: d.nodeViews.attemptMutateBlockAttr("nv-inline-math-p", {
              align: "center",
            }),
            mermaid: d.nodeViews.attemptMutateBlockAttr("nv-mermaid", {
              code: "graph TD; A-->B",
            }),
            columns: d.nodeViews.attemptMutateBlockAttr("nv-cols", { gap: 32 }),
            tableCellWidth: d.nodeViews.attemptMutateBlockAttr("nv-tc-1", {
              colwidth: [300],
            }),
          };
        });
        for (const [k, blocked] of Object.entries(blockedAttrs)) {
          assert.equal(
            blocked,
            true,
            `readonly mutation must be blocked for ${k}`,
          );
        }

        // Toggle editable and confirm controls re-enable
        await page.locator("#nv-toggle-btn").click();
        await page.waitForTimeout(150);
        assert.equal(
          await nv.locator(".kdoc-task-checkbox").isDisabled(),
          false,
        );
        assert.equal(
          await nv.locator(".kdoc-heading-number-btn").first().isDisabled(),
          false,
          "heading numbering button must re-enable in editable mode",
        );
        assert.equal(
          (await nv.locator(".kdoc-code input").count()) > 0,
          true,
          "codeBlock title input must re-appear in editable mode",
        );
        assert.equal(
          await nv
            .locator('[data-block-id="nv-drawing"] .kdoc-drawing-resize-handle')
            .count(),
          7,
          "drawing resize handles must re-mount in editable mode",
        );
        assert.equal(
          await mathBlockPreview.getAttribute("role"),
          "button",
          "mathBlock preview must expose button role in editable mode",
        );
        assert.equal(
          await inlineMathEl.getAttribute("role"),
          "button",
          "inlineMath must expose button role in editable mode",
        );
        assert.notEqual(
          await nv
            .locator('[data-block-id="nv-cols"]')
            .getAttribute("data-columns-editable"),
          null,
        );
        // Restore readonly
        await page.locator("#nv-toggle-btn").click();
        await page.waitForTimeout(100);
        return {
          codeRoState,
          drawingRoState,
          blockedAttrs,
          reEnabledOnEditable: true,
        };
      },
    );

    // #13 只读非写交互保留（复制/链接/切Tab/跨section折叠/Lightbox/批注）
    await record(
      13,
      "只读非写交互保留（复制/链接/Tab/跨section折叠/Lightbox/批注）",
      async () => {
        // Switch back to block shell for fold anchor handle test
        await page.locator('[data-variant-choice="block"]').click();
        await page.waitForTimeout(200);

        // Copy selection + link exists in readonly req-004 (focus editor via scroll+drag)
        const linkHref = await page
          .locator('#react-host [data-block-id="req-004-p1"] a')
          .getAttribute("href");
        assert.equal(linkHref, "https://example.com/spec");
        const roLocator = page.locator(
          '#react-host [data-block-id="req-004-p1"]',
        );
        await roLocator.scrollIntoViewIfNeeded();
        const box = await roLocator.boundingBox();
        assert.ok(box, "readonly paragraph boundingBox must exist");
        await page.mouse.move(box.x + 12, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + 180, box.y + box.height / 2, {
          steps: 6,
        });
        await page.mouse.up();
        await page.waitForTimeout(100);
        const copiedText = await page.evaluate(() =>
          String(window.getSelection()?.toString() ?? ""),
        );
        assert.ok(copiedText.length > 0, "readonly text must be selectable");

        // Switch tab inside tabs block
        const tab2Btn = page
          .locator('#react-host [data-block-id="req-001-tabs"] .kdoc-tab-btn')
          .nth(1);
        await tab2Btn.click();
        await page.waitForTimeout(100);
        assert.equal(await tab2Btn.getAttribute("aria-selected"), "true");

        // Cross-section fold on readonly req-004-h should hide req-004b
        const roHeading = page.locator(
          '#react-host [data-block-id="req-004-h"]',
        );
        await roHeading.scrollIntoViewIfNeeded();
        await roHeading.hover();
        await page.waitForTimeout(260);
        const foldBtn = page.locator(
          '#react-host [data-testid="block-fold-toggle"]',
        );
        await foldBtn.first().waitFor({ state: "visible", timeout: 5000 });
        await foldBtn.first().click();
        await page.waitForTimeout(180);
        const foldedCrossSection = await page
          .locator('#react-host section[data-block-id="req-004b"]')
          .evaluate((el) => el.classList.contains("kdoc-folded-hidden"));
        assert.equal(
          foldedCrossSection,
          true,
          "folding readonly section heading must also hide following child section req-004b",
        );
        // Unfold so subsequent tests see req-004b normally
        await foldBtn.first().click();
        await page.waitForTimeout(150);

        // Open drawing lightbox in readonly nodeviews sandbox
        const drawingPreview = page.locator(
          '#nodeviews-host [data-block-id="nv-drawing"]',
        );
        await drawingPreview.scrollIntoViewIfNeeded();
        await drawingPreview.hover();
        await page.waitForTimeout(150);
        const previewBtn = drawingPreview.locator(
          'button[title="全屏放大查看"], .kdoc-drawing-surface',
        );
        await previewBtn.first().click();
        await page.waitForTimeout(150);
        const lightboxOpened = !(await page
          .locator("#demo-lightbox")
          .isHidden());
        assert.equal(
          lightboxOpened,
          true,
          "readonly drawing preview click must open lightbox",
        );
        await page.locator("#demo-lightbox-close").click();

        // Create annotation in classic readonly state
        await page.locator('[data-variant-choice="classic"]').click();
        await page.waitForTimeout(180);
        await page.locator('#react-host [data-block-id="req-004-p1"]').click();
        await page.waitForTimeout(100);
        const annotateBtn = page.locator(
          '#react-host [data-testid="classic-annotation-btn"]',
        );
        assert.equal(await annotateBtn.isDisabled(), false);
        await annotateBtn.click();
        await page.waitForTimeout(150);
        const annCount = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state.annotations
              .length,
        );
        assert.ok(
          annCount >= 2,
          "expected new annotation to be created from readonly block",
        );

        return {
          linkHref,
          tabSwitched: true,
          foldedCrossSection,
          lightboxOpened,
          annCount,
        };
      },
    );

    // #14 双外壳 × 三端 × 明暗双主题 + 定制插槽热更新
    await record(
      14,
      "双外壳 × 三端 × 明暗双主题 + 需求头部插槽热更新",
      async () => {
        const matrix = [];
        for (const variant of ["block", "classic"]) {
          await page.locator(`[data-variant-choice="${variant}"]`).click();
          for (const theme of ["light", "dark"]) {
            await page.locator(`[data-theme-choice="${theme}"]`).click();
            await page.waitForTimeout(120);
            const check = await page.evaluate(
              ({ expectedVariant, expectedTheme }) => {
                const reactReady = Boolean(
                  document.querySelector(
                    '#react-host .kdoc-section-header .doors-sec-chrome[data-block-id="req-001"]',
                  ),
                );
                const reactFooterReady = Boolean(
                  document.querySelector(
                    '#react-host .kdoc-section-footer .doors-sec-footer[data-block-id="req-001"]',
                  ),
                );
                const vanillaReady = Boolean(
                  document.querySelector(
                    '#vanilla-host .doors-sec-chrome[data-block-id="req-001"]',
                  ),
                );
                const wcEl = document.querySelector("#wc-host kdoc-editor");
                const wcShadow = wcEl?.shadowRoot;
                const wcReady = Boolean(
                  wcShadow?.querySelector(
                    '.doors-sec-chrome[data-block-id="req-001"]',
                  ),
                );
                const hasClassicToolbar = Boolean(
                  document.querySelector(
                    '#react-host [data-testid="classic-toolbar"]',
                  ),
                );
                const hostTheme = document.documentElement.dataset.hostTheme;
                const bg = getComputedStyle(document.body).backgroundColor;
                return {
                  variant: expectedVariant,
                  theme: expectedTheme,
                  hostTheme,
                  bg,
                  reactReady,
                  reactFooterReady,
                  vanillaReady,
                  wcReady,
                  hasClassicToolbar,
                };
              },
              { expectedVariant: variant, expectedTheme: theme },
            );
            assert.equal(check.hostTheme, theme);
            assert.equal(check.reactReady, true);
            assert.equal(check.reactFooterReady, true);
            assert.equal(check.vanillaReady, true);
            assert.equal(check.wcReady, true);
            assert.equal(check.hasClassicToolbar, variant === "classic");
            matrix.push(check);
          }
        }

        // React Portal footer button click must not disturb editor caret selection
        await selectElementText(
          page,
          '#react-host [data-block-id="req-001-p1"]',
          2,
          2,
        );
        const caretBefore = await page.evaluate(() => {
          const sel = window.getSelection();
          return {
            blockId:
              sel?.anchorNode?.parentElement
                ?.closest("[data-block-id]")
                ?.getAttribute("data-block-id") ?? null,
            offset: sel?.anchorOffset ?? -1,
          };
        });
        const footerClicksBefore = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .footerClicks,
        );
        await page
          .locator(
            '#react-host .doors-footer-ping-btn[data-block-id="req-001"]',
          )
          .click();
        await page.waitForTimeout(100);
        const footerAfter = await page.evaluate(() => {
          const sel = window.getSelection();
          return {
            clicks: /** @type {any} */ (window).__kdocPermissionsDemo.state
              .footerClicks,
            blockId:
              sel?.anchorNode?.parentElement
                ?.closest("[data-block-id]")
                ?.getAttribute("data-block-id") ?? null,
            offset: sel?.anchorOffset ?? -1,
          };
        });
        assert.equal(footerAfter.clicks, footerClicksBefore + 1);
        assert.equal(footerAfter.blockId, caretBefore.blockId);
        assert.equal(footerAfter.offset, caretBefore.offset);

        // Click header button in Vanilla and verify React header/footer + Vanilla + WC hot-sync
        const clicksBefore = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .headerClicks,
        );
        await page
          .locator('#vanilla-host .doors-checkout-btn[data-block-id="req-001"]')
          .click();
        await page.waitForTimeout(150);
        const syncState = await page.evaluate(() => {
          const r = document
            .querySelector(
              '#react-host .doors-sec-chrome[data-block-id="req-001"]',
            )
            ?.getAttribute("data-readonly");
          const rf = document
            .querySelector(
              '#react-host .doors-sec-footer[data-block-id="req-001"]',
            )
            ?.getAttribute("data-readonly");
          const v = document
            .querySelector(
              '#vanilla-host .doors-sec-chrome[data-block-id="req-001"]',
            )
            ?.getAttribute("data-readonly");
          const wcEl = document.querySelector("#wc-host kdoc-editor");
          const w = wcEl?.shadowRoot
            ?.querySelector('.doors-sec-chrome[data-block-id="req-001"]')
            ?.getAttribute("data-readonly");
          return {
            r,
            rf,
            v,
            w,
            clicks: /** @type {any} */ (window).__kdocPermissionsDemo.state
              .headerClicks,
          };
        });
        assert.equal(syncState.r, "true");
        assert.equal(syncState.rf, "true");
        assert.equal(syncState.v, "true");
        assert.equal(syncState.w, "true");
        assert.equal(syncState.clicks, clicksBefore + 1);
        // Restore light + block + unlock req-001
        await page
          .locator('#vanilla-host .doors-checkout-btn[data-block-id="req-001"]')
          .click();
        await page.locator('[data-theme-choice="light"]').click();
        await page.locator('[data-variant-choice="block"]').click();
        await page.waitForTimeout(120);

        // Verify Shadow DOM standalone ?wc=only page has zero host editor CSS link
        const wcPage = await context.newPage();
        wcPage.on("pageerror", (err) =>
          pageErrors.push(`wc-only: ${err.message}`),
        );
        await wcPage.goto(baseUrl + "/?wc=only&theme=dark", {
          waitUntil: "networkidle",
        });
        await wcPage.waitForSelector('[data-ready="wc"][data-state="ready"]', {
          timeout: 15000,
        });
        const wcOnlyCheck = await wcPage.evaluate(() => {
          const hasHostCss = Boolean(
            document.querySelector('link[href="/host.css"]'),
          );
          const wcEl = document.querySelector("#wc-host kdoc-editor");
          const hasStyle = Boolean(
            wcEl?.shadowRoot?.querySelector(
              "style[data-kdoc-editor-shadow-style]",
            ),
          );
          return { hasHostCss, hasStyle };
        });
        await wcPage.close();
        assert.equal(wcOnlyCheck.hasHostCss, false);
        assert.equal(wcOnlyCheck.hasStyle, true);
        return { matrixCount: matrix.length, syncState, wcOnlyCheck };
      },
    );

    // #15 documentInclude 展开、防环、16 层上限、无权中性占位与 TOC/编号联动
    await record(
      15,
      "documentInclude Live/Pinned 展开、防环/超深/无权中性卡片与 TOC 联动",
      async () => {
        // Open floating TOC if collapsed and verify embedded heading (with headingOffset: 1) joined TOC
        const tocToggle = page.locator(
          '#react-host [data-testid="editor-toc-toggle"]',
        );
        if ((await tocToggle.count()) > 0) {
          const panelVisible = await page
            .locator("#react-host .editor-toc-panel")
            .isVisible()
            .catch(() => false);
          if (!panelVisible) {
            await tocToggle.first().click();
            await page.waitForTimeout(150);
          }
        }
        const incInfo = await page.evaluate(() => {
          const live = document.querySelector(
            '#react-host .kdoc-include[data-block-id="inc-live"]',
          );
          const pinned = document.querySelector(
            '#react-host .kdoc-include[data-block-id="inc-pinned"]',
          );
          const cycle = document.querySelector(
            '#react-host .kdoc-include[data-block-id="inc-cycle"]',
          );
          const chain = document.querySelector(
            '#react-host .kdoc-include[data-block-id="inc-chain"]',
          );
          const secret = document.querySelector(
            '#react-host .kdoc-include[data-block-id="inc-secret"]',
          );
          const bodyText = document.body.innerText;
          const tocText =
            document.querySelector(
              '#react-host .editor-toc-panel, #react-host [data-testid="editor-toc"]',
            )?.textContent ?? "";
          const chain16 = chain?.querySelector('[data-document-id="chain-16"]');
          const chain17 = chain?.querySelector('[data-document-id="chain-17"]');
          const chain18 = chain?.querySelector('[data-document-id="chain-18"]');
          const chainMaxDepthMissing = Boolean(
            chain17?.querySelector(
              '.kdoc-missing[data-include-unavailable="max_depth"]',
            ),
          );
          return {
            liveBadge:
              live?.querySelector(".kdoc-include-badge")?.textContent ?? "",
            pinnedBadge:
              pinned?.querySelector(".kdoc-include-badge")?.textContent ?? "",
            liveText: live?.textContent ?? "",
            cycleMissing: Boolean(cycle?.querySelector(".kdoc-missing")),
            chainMissing: Boolean(chain?.querySelector(".kdoc-missing")),
            chain16Expanded:
              Boolean(chain16?.querySelector(".kdoc-include-head")) &&
              (
                chain16?.querySelector(".kdoc-include-title")?.textContent ?? ""
              ).includes("递归层 16"),
            chainMaxDepthMissing,
            chain18Rendered: Boolean(chain18),
            secretMissing: Boolean(secret?.querySelector(".kdoc-missing")),
            leakedSecretTitle: bodyText.includes("绝密文档标题-不得泄露"),
            leakedSecretBody: bodyText.includes("绝密正文-不得泄露"),
            leakedDeepLeaf: bodyText.includes("超深正文-不得渲染"),
            tocText,
          };
        });
        assert.match(incInfo.liveBadge, /实时/);
        assert.match(incInfo.pinnedBadge, /基线 v3/);
        assert.match(incInfo.liveText, /1\.1/);
        assert.ok(
          incInfo.tocText.includes("展开子标题"),
          `expected floating TOC to include embedded documentInclude heading, got: ${incInfo.tocText}`,
        );
        assert.equal(
          incInfo.cycleMissing,
          true,
          "cycle include must show .kdoc-missing",
        );
        assert.equal(
          incInfo.chain16Expanded,
          true,
          "inc-chain must expand cleanly through level 16",
        );
        assert.equal(
          incInfo.chainMaxDepthMissing,
          true,
          "inc-chain must stop at level 17 with neutral .kdoc-missing[data-include-unavailable=max_depth]",
        );
        assert.equal(
          incInfo.chain18Rendered,
          false,
          "inc-chain must not render beyond level 17",
        );
        assert.equal(
          incInfo.chainMissing,
          true,
          "max-depth include must show .kdoc-missing",
        );
        assert.equal(
          incInfo.secretMissing,
          true,
          "forbidden include must show .kdoc-missing",
        );
        assert.equal(incInfo.leakedSecretTitle, false);
        assert.equal(incInfo.leakedSecretBody, false);
        assert.equal(incInfo.leakedDeepLeaf, false);

        // Click open source document button on pinned include
        await page
          .locator(
            '#react-host .kdoc-include[data-block-id="inc-pinned"] .kdoc-include-open',
          )
          .click();
        await page.waitForTimeout(100);
        const opened = await page.evaluate(
          () =>
            /** @type {any} */ (window).__kdocPermissionsDemo.state
              .openedIncludes,
        );
        assert.ok(
          opened.some(
            /** @param {any} r */
            (r) => r.documentId === "doc-spec-pinned" && r.revision === 3,
          ),
          "open button must invoke onOpenIncludedDocument",
        );
        return { ...incInfo, openedCount: opened.length };
      },
    );

    // #16 Track 2 复合组装 / 拆解
    await record(
      16,
      "Track 2 复合组装防冲突映射、Pinned 锁定与 decompose 回写",
      async () => {
        const sourceMap = await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.getSourceMap(),
        );
        const baseMeta = sourceMap.sources.find(
          /** @param {any} s */ (s) => s.sourceId === "mod-base",
        );
        assert.equal(baseMeta?.readOnly, true);
        assert.equal(baseMeta?.revision, 2);
        const remappedShared = sourceMap.bySourceKey["mod-base::shared-p1"];
        assert.ok(
          remappedShared && remappedShared !== "shared-p1",
          `expected conflict remap for mod-base::shared-p1, got ${remappedShared}`,
        );
        await page.locator("#decompose-btn").click();
        await page.waitForTimeout(120);
        const decomposed = JSON.parse(
          (await page.locator("#decompose-output").textContent()) ?? "{}",
        );
        assert.equal(Array.isArray(decomposed.sources), true);
        assert.equal(decomposed.unassignedBlockIds.length, 0);
        const liveSrc = decomposed.sources.find(
          /** @param {any} s */ (s) => s.sourceId === "mod-live",
        );
        const baseSrc = decomposed.sources.find(
          /** @param {any} s */ (s) => s.sourceId === "mod-base",
        );
        assert.equal(liveSrc?.changed, true);
        assert.equal(baseSrc?.changed, false);
        return {
          remappedShared,
          ok: decomposed.ok,
          sources: decomposed.sources,
        };
      },
    );

    // #17 TS / Go 防篡改校验一致性
    await record(
      17,
      "TS / Go 防篡改校验 100% 逐条一致（共享矩阵 + 6 类样本）",
      async () => {
        const matrix = await page.evaluate(() =>
          /** @type {any} */ (
            window
          ).__kdocPermissionsDemo.runFixtureMatrixCompare(),
        );
        assert.equal(
          matrix.allMatch,
          true,
          `fixture mismatches: ${JSON.stringify(matrix.mismatches)}`,
        );
        const samples = [
          "valid",
          "edit_forbidden",
          "delete_forbidden",
          "move_forbidden",
          "insert_forbidden",
          "structure_violation",
        ];
        /** @type {Record<string, { ok: boolean, codes: string[] }>} */
        const sampleResults = {};
        for (const s of samples) {
          const res = await page.evaluate(
            (kind) =>
              /** @type {any} */ (window).__kdocPermissionsDemo.runVerifySample(
                kind,
              ),
            s,
          );
          assert.equal(
            res.match,
            true,
            `TS/Go mismatch for sample ${s}: ${JSON.stringify(res)}`,
          );
          if (s === "valid") assert.equal(res.ts.ok, true);
          else assert.equal(res.ts.ok, false);
          sampleResults[s] = {
            ok: res.ts.ok,
            codes: res.ts.violations.map(/** @param {any} v */ (v) => v.code),
          };
        }
        return {
          matrixTotal: matrix.total,
          matrixMatched: matrix.matched,
          sampleResults,
        };
      },
    );

    // #18 通用结构约束解耦
    await record(
      18,
      "通用结构约束解耦（DOORS 约束拦截 vs 普通 section 允许多标题）",
      async () => {
        const freeHeadings = await page
          .locator(
            '#free-section-host [data-block-id="free-sec-1"] h1, #free-section-host [data-block-id="free-sec-1"] h2, #free-section-host [data-block-id="free-sec-1"] h3',
          )
          .count();
        assert.equal(
          freeHeadings,
          2,
          "unconstrained section must allow multiple headings",
        );

        const topLevelViolation = await page.evaluate(() =>
          /** @type {any} */ (window).__kdocPermissionsDemo.runVerifyRequest({
            baseDoc: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "section",
                  id: "s1",
                  content: [
                    {
                      type: "paragraph",
                      id: "p1",
                      content: [{ type: "text", text: "ok" }],
                    },
                  ],
                },
              ],
            },
            nextDoc: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "paragraph",
                  id: "top-p",
                  content: [
                    { type: "text", text: "illegal top-level paragraph" },
                  ],
                },
              ],
            },
            policy: {},
            checkDoorsStructure: true,
          }),
        );
        assert.equal(topLevelViolation.match, true);
        assert.equal(topLevelViolation.ts.ok, false);
        assert.ok(
          topLevelViolation.ts.violations.some(
            /** @param {any} v */ (v) => v.code === "top_level_must_be_section",
          ),
        );
        return {
          freeSectionHeadingCount: freeHeadings,
          topLevelViolationCodes: topLevelViolation.ts.violations.map(
            /** @param {any} v */ (v) => v.code,
          ),
        };
      },
    );

    const report = {
      startedAt,
      finishedAt: new Date().toISOString(),
      browserVersion: browser.version(),
      total: checks.length,
      passed: checks.filter((c) => c.passed).length,
      failed: checks.filter((c) => !c.passed).length,
      pageErrors,
      consoleErrors,
      checks,
    };
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(
      reportPath,
      JSON.stringify(report, null, 2) + "\n",
      "utf8",
    );
    console.log(
      `\nREPORT ${reportPath}: ${report.passed}/${report.total} passed, pageErrors=${pageErrors.length}`,
    );

    if (report.failed > 0 || pageErrors.length > 0) {
      if (pageErrors.length > 0) {
        console.error("PAGE ERRORS:", pageErrors);
      }
      process.exitCode = 1;
    }
  } finally {
    if (browser) await browser.close();
    child.kill("SIGTERM");
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
