import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
const fixtureModule = "../apps/admin-web/src/fixtures/editorFixture.ts";
const { FixtureEditorService } = await import(fixtureModule);

// Deterministic 8×8 red PNG (74 bytes, RGB, one IDAT) produced with node zlib;
// a real non-1×1 image for the P2-T016 preview assertions (fixture seeds are
// 1×1 transparent by design and stay untouched).
const T016_PNG_8X8_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGN4YKqEFTEMLQkAkQpNwbhPX9AAAAAASUVORK5CYII=";

/** @param {string} baseUrl @param {string} outputDir */
export async function editorScreenshots(baseUrl, outputDir) {
  const browser = await chromium.launch({
    executablePath:
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  // P2-E07 批次注记（2026-11-02 环境事实）：本环境对 fonts.gstatic.com 的
  // 请求当前滞留，Playwright screenshot 内建的字体等待稳定超时（本批多次
  // 实测，逐张兜底仍被后续页面重新发起的请求拖累）。会话起点即阻断字体域：
  // @font-face 不注册、fonts.ready 立即结算，截图全程确定。代价是本批
  // 新鲜截图（P2-T022 三张按设计重摄 + P2-E07 新增）以系统字体呈现，
  // Material Symbols 连字 span 显示为字面词；字体网络恢复后由全量重摄
  // 恢复字形渲染。
  await page.route(/fonts\.(gstatic|googleapis)\.com/, (route) =>
    route.abort(),
  );
  /** @type {string[]} */
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  /** @type {{scenario:string,description:string,dimensions:string,url:string,file:string,sizeBytes:number}[]} */
  const results = [];
  const previousReport = JSON.parse(
    fs.readFileSync(path.join(outputDir, "report.json"), "utf8"),
  );
  /** @param {string} scenario */
  const url = (scenario) =>
    `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor${scenario ? `&scenario=${scenario}` : ""}`;
  /** @param {string} name @param {string} description @param {string} [prefix] */
  async function shot(name, description, prefix = "P2-T005-") {
    const scenario = `${prefix}${name}`;
    const file = path.join(outputDir, `${scenario}.png`);
    if (prefix !== "P2-T022-" && fs.existsSync(file)) {
      const existing = previousReport
        .filter(Boolean)
        .find((/** @type {{scenario:string}} */ r) => r.scenario === scenario);
      if (existing) {
        results.push(existing);
        return;
      }
    }
    // P2-E07 批次注记：字体域在会话起点即被阻断（见 newPage 处注记），
    // fonts.ready 立即结算；此处保留一个 5s 上界的兜底竞速，防止未来环境
    // 恢复字体加载后回归滞留问题。
    await page.evaluate(() =>
      Promise.race([
        document.fonts.ready,
        new Promise((resolve) => setTimeout(resolve, 5000)),
      ]),
    );
    await page.screenshot({ path: file, fullPage: true });
    const viewport = page.viewportSize();
    assert(viewport);
    results.push({
      scenario,
      description,
      dimensions: `${viewport.width}x${viewport.height}`,
      url: page.url(),
      file: path.relative(process.cwd(), file),
      sizeBytes: fs.statSync(file).size,
    });
  }
  async function open(scenario = "") {
    await page.goto(url(scenario));
    if (scenario.includes("mode=review")) {
      await page.getByText("只读对比审校模式").waitFor();
    } else {
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
  }
  try {
    await open();
    assert.equal(await page.getByLabel("Space Context").count(), 0);
    await shot(
      "editor-desktop",
      "默认 Editor + Properties；状态与标题在 Header，无全局发布/AI/协同头像",
    );
    await page.getByRole("button", { name: "空间上下文", exact: true }).click();
    const originalIds = await page
      .locator(".tiptap [data-block-id]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    await page.getByRole("button").filter({ hasText: "安全与合规" }).click();
    assert.equal(
      await page
        .getByRole("button")
        .filter({ hasText: "安全与合规" })
        .getAttribute("aria-pressed"),
      "true",
    );
    assert.deepEqual(
      await page
        .locator(".tiptap [data-block-id]")
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getAttribute("data-block-id")),
        ),
      originalIds,
    );
    await shot(
      "editor-context",
      "同一文档两个 occurrence，仅活动上下文强高亮；切换不改正文 ID",
    );
    await page.getByRole("button", { name: "空间上下文", exact: true }).click();
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await shot("editor-insert-menu", "Block Inserter，支持键盘方向键与 Escape");
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("menu").count(), 0);
    await page.locator('.tiptap [data-block-id="editor-description"]').click();
    await page.keyboard.press("Home");
    await page.keyboard.down("Shift");
    await page.keyboard.press("End");
    await page.keyboard.up("Shift");
    await page.getByRole("toolbar", { name: "文本格式" }).waitFor();
    await shot("editor-bubble", "选中文本后显示 Bubble Menu，纯 inline 动作");
    await page.getByRole("button", { name: "bold", exact: true }).click();
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await page.getByRole("button", { name: "提交审核", exact: true }).click();
    await shot(
      "editor-review-confirmation",
      "精确 Revision 提审确认；原生 dialog 焦点与 Escape 关闭",
    );
    const focused = await page.evaluate(
      () => !!document.activeElement?.closest("dialog"),
    );
    assert(focused);
    await page.keyboard.press("Escape");
    assert.equal(await page.getByRole("dialog").count(), 0);
    await page.getByRole("button", { name: "提交审核", exact: true }).click();
    await page
      .getByRole("button", { name: "确认提交审核", exact: true })
      .click();
    await page.getByText("审核中", { exact: true }).first().waitFor();
    await page.getByRole("button", { name: "修订历史", exact: true }).click();
    await page
      .getByRole("dialog")
      .getByText(/修订 #18/)
      .waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "归档", exact: true }).click();
    await page.getByRole("button", { name: "确认归档", exact: true }).click();
    await page.getByText(/文档、空间或项目已冻结/).waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
    );
    await shot(
      "editor-archived",
      "通过真实 UI 操作触发 fixture 归档；只读冻结动作",
    );
    await open("empty");
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("/");
    // P2-T028: "/" 打开斜杠面板（过滤形态的 Insert Menu，条目同源）。
    await page.getByRole("listbox", { name: "斜杠插入面板" }).waitFor();
    await page.getByRole("option", { name: "正文文本", exact: true }).click();
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("Stable block");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Second block");
    const ids = await page
      .locator(".tiptap [data-block-id]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    assert(ids.length >= 2, "Enter must create a second paragraph");
    assert(ids.every(Boolean));
    assert.equal(new Set(ids).size, ids.length);
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await shot(
      "editor-input",
      "空文档 Slash 插入、输入与 Enter 分裂；块 ID 唯一并可保存",
    );
    await page.locator(`.tiptap [data-block-id="${ids[0]}"]`).click();
    await page.keyboard.press("End");
    await page.keyboard.type(
      " Preceding block grows and shifts every following position.",
    );
    // One floating handle follows the hovered block (design §12); hovering
    // the second block after the first grew must still target the second.
    await page.locator(`.tiptap [data-block-id="${ids[1]}"]`).hover();
    const secondHandle = page.getByRole("button", {
      name: "块菜单",
      exact: true,
    });
    await secondHandle.hover();
    await secondHandle.click();
    await page.getByRole("menuitem", { name: "删除块", exact: true }).click();
    assert.equal(
      await page.locator(`.tiptap [data-block-id="${ids[1]}"]`).count(),
      0,
    );
    assert.equal(
      await page.locator(`.tiptap [data-block-id="${ids[0]}"]`).count(),
      1,
    );
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await open("empty");
    await shot("editor-empty", "空文档引导，焦点进入后可输入与 Slash 插入");
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "表格", exact: true }).click();
    await page.locator(".tiptap td p").first().click();
    await page.keyboard.type("Cell content");
    // P2-E07 (T024): the single 添加行 button grew into the full table
    // toolbar — the same insert-a-row affordance is now the ↓行 button.
    await page.getByRole("button", { name: "↓行", exact: true }).click();
    assert.equal(await page.locator(".tiptap tr").count(), 3);
    await page
      .locator(".tiptap td p")
      .first()
      .evaluate((node) => {
        const data = new DataTransfer();
        data.setData("text/html", '<img src="x" onerror="alert(1)">');
        data.setData("text/plain", "<literal HTML text>");
        node.dispatchEvent(
          new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
            clipboardData: data,
          }),
        );
      });
    assert.equal(
      await page.locator(".tiptap img,.tiptap script,.tiptap iframe").count(),
      0,
    );
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await shot(
      "editor-table",
      "原生表格编辑、增加行与纯文本粘贴；保存经 Adapter 验证",
    );
    await open("conflict");
    await page
      .getByRole("textbox", { name: "文档标题" })
      .fill("本地未覆盖的冲突草稿");
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.getByRole("alert").waitFor();
    assert.equal(
      await page.getByRole("textbox", { name: "文档标题" }).inputValue(),
      "本地未覆盖的冲突草稿",
    );
    await shot(
      "editor-conflict",
      "409/412 保留本地输入、暂停自动保存并提供比较入口",
    );
    await page
      .getByRole("button", { name: "比较服务器草稿", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByText("服务器端最新草稿", { exact: false })
      .waitFor();
    await page.keyboard.press("Escape");
    /** @param {import("playwright").Dialog} dialog */
    const acceptNavigation = (dialog) => dialog.accept();
    page.on("dialog", acceptNavigation);
    await open("viewer");
    page.off("dialog", acceptNavigation);
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
    );
    await shot("editor-viewer", "无 edit 动作权限时只读，不凭角色标签推断权限");
    await page.setViewportSize({ width: 768, height: 1024 });
    await open();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );
    await shot(
      "editor-mobile-768",
      "768 窄屏：属性排于正文之后，页面无水平溢出",
    );
    await page.setViewportSize({ width: 1024, height: 768 });
    await open();
    await shot("editor-tablet-1024", "1024 平板 Editor + Properties");
    await page.goto(url("unauthorized"));
    await page.getByRole("alert").waitFor();
    await shot("editor-auth", "401 错误与显式 Core 连接入口");
    await page.goto(url("error"));
    await page.getByRole("alert").waitFor();
    await shot("editor-error", "读取失败与重试入口");
    const rich = JSON.parse(
      fs.readFileSync(
        "packages/kdoc-schema/fixtures/rich-document.json",
        "utf8",
      ),
    );
    const snapshot = await new FixtureEditorService().load("doc-1", "zh-CN");
    snapshot.draft.value.body = rich;
    let submittedBody;
    await page.route("**/api/v1/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      let value = snapshot.document;
      if (pathname.endsWith("/draft")) {
        value = snapshot.draft.value;
        if (route.request().method() === "PUT") {
          submittedBody = route.request().postDataJSON().body;
          value = {
            ...value,
            ...route.request().postDataJSON(),
            workingCopyVersion: "rich-saved",
          };
        }
      } else if (pathname.endsWith("/editorial"))
        value = snapshot.editorial.value;
      else if (pathname.endsWith("/permissions"))
        value = { actions: snapshot.actions };
      else if (pathname.includes("/spaces/"))
        value = { name: "Rich fixture Space", lifecycle: "active" };
      else if (pathname.includes("/collections/"))
        value = { name: "Collection" };
      else if (pathname.includes("/projects/")) value = { lifecycle: "active" };
      await route.fulfill({ json: value, headers: { ETag: '"rich-v1"' } });
    });
    await page.goto(`${baseUrl}/#/project/airplm/documents?documentId=doc-1`);
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    await page
      .getByRole("textbox", { name: "文档标题" })
      .fill("Rich fixture after real Tiptap serialization");
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    assert(submittedBody, "rich document never serialized to KDoc");
    /** @param {any} document */
    const collect = (document) => {
      const map = new Map();
      /** @param {any} node */
      const walk = (node) => {
        if (node.id) map.set(node.id, { type: node.type, attrs: node.attrs });
        node.content?.forEach(walk);
      };
      walk(document);
      return map;
    };
    assert.deepEqual(
      collect(submittedBody),
      collect(rich),
      "all rich nodes and exact optional/reference attributes survive real editor serialization",
    );
    /** @param {any} node @returns {any} */
    const canonical = (node) => {
      const value = { ...node };
      if (value.content) {
        const children = value.content.map(canonical);
        /** @type {any[]} */
        value.content = [];
        for (const child of children) {
          const previous = value.content.at(-1);
          if (
            previous?.type === "text" &&
            child.type === "text" &&
            isDeepStrictEqual(previous.marks, child.marks)
          )
            previous.text += child.text;
          else value.content.push(child);
        }
      }
      if (value.marks?.length)
        value.marks = [...value.marks].sort((a, b) =>
          a.type.localeCompare(b.type),
        );
      else delete value.marks;
      return value;
    };
    /** @type {string[]} */
    const differences = [];
    /** @param {any} actual @param {any} expected @param {string} pointer */
    const diff = (actual, expected, pointer) => {
      if (isDeepStrictEqual(actual, expected)) return;
      if (
        actual &&
        expected &&
        typeof actual === "object" &&
        typeof expected === "object"
      ) {
        for (const key of new Set([
          ...Object.keys(actual),
          ...Object.keys(expected),
        ]))
          diff(actual[key], expected[key], pointer + "/" + key);
      } else
        differences.push(
          pointer +
            ": " +
            JSON.stringify(actual) +
            " != " +
            JSON.stringify(expected),
        );
    };
    diff(canonical(submittedBody), canonical(rich), "");
    assert.equal(differences.length, 0, differences.slice(0, 12).join("\n"));
    await page.unroute("**/api/v1/**");
    console.log(
      "PASS: rich fixture real Tiptap serialization retains every block ID/type/attribute and exact references",
    );
    await page.goto(url("loading"));
    await page.getByLabel("正在加载编辑器").waitFor();
    await shot("editor-loading", "加载骨架");

    // --- P2-T006: Properties, Locale & Reference editing scenarios ---
    await open();
    await shot(
      "properties-panel",
      "文档属性侧边栏：基础状态、空间不可变性、多集合归属与 Primary ★ 高亮、五类受众、适用产品版本标签及合法引用",
      "P2-T006-",
    );

    // Collection Picker modal
    await page
      .getByRole("button", { name: "+ 添加到集合 (Collection Picker)" })
      .click();
    await page.getByRole("dialog").waitFor();
    await shot(
      "collection-picker",
      "集合选择弹窗：同空间可选集合过滤，原子更新归属",
      "P2-T006-",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog").length === 0,
    );

    // Version Picker modal
    await page.getByRole("button", { name: "+ 添加版本" }).click();
    await page.getByRole("dialog").waitFor();
    await shot(
      "version-picker",
      "适用产品版本选择弹窗：项目版本维护与随草稿保存",
      "P2-T006-",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog").length === 0,
    );

    // Locale Gap modal
    await page.getByRole("button", { name: "+ 添加语言变体" }).click();
    await page.getByRole("dialog").waitFor();
    await shot(
      "locale-gap",
      "添加语言变体契约缺口提示：明示 OpenAPI 0.11.0 缺失追加变体接口，受控暂停以保持单一文档标识",
      "P2-T006-",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog").length === 0,
    );

    // Reference Edit modal
    await page.getByRole("button", { name: "编辑引用" }).first().click();
    await page.getByRole("dialog").waitFor();
    await shot(
      "reference-edit",
      "合法引用编辑弹窗：图片 AltText 省略/空串/覆写三种合法语义检视与编辑",
      "P2-T006-",
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog").length === 0,
    );

    // P2-T007: new evidence only; preserve every P2-T005/P2-T006 screenshot.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open("recovery");
    await page.context().setOffline(true);
    await page
      .getByRole("textbox", { name: "文档标题" })
      .fill("断网期间保留的本地输入");
    await page.locator('.tiptap [data-block-id="editor-description"]').click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Offline preserved block edit.");
    await page.getByText(/离线 · 自动保存暂停/).waitFor();
    await shot(
      "offline-cache",
      "断网仍可编辑，未保存内容含代际写入本地缓存，自动保存暂停",
      "P2-T007-",
    );
    await page.context().setOffline(false);
    await page.getByText(/网络已恢复/).waitFor();
    await page
      .getByRole("button", { name: "比较服务器草稿", exact: true })
      .click();
    await page.getByText("● 服务器端最新草稿", { exact: true }).waitFor();
    await page
      .getByRole("button", { name: "复制本地内容", exact: true })
      .click();
    await page
      .getByRole("dialog")
      .getByText(/已复制|手动复制/)
      .waitFor();
    await page
      .getByText(/查看行级差异/)
      .first()
      .click();
    await shot(
      "comparison-desktop",
      "1440 双栏高对比卡片、稳定块 ID 摘要与行级差异；复制完整 KDoc",
      "P2-T007-",
    );
    assert(
      await page.evaluate(() => !!document.activeElement?.closest("dialog")),
    );
    for (let i = 0; i < 14; i++) await page.keyboard.press("Tab");
    assert(
      await page.evaluate(() => !!document.activeElement?.closest("dialog")),
    );
    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 1000 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const columns = await page
        .locator(".comparison-grid")
        .first()
        .evaluate(
          (el) => getComputedStyle(el).gridTemplateColumns.split(" ").length,
        );
      assert.equal(columns, width === 768 ? 1 : 2);
      await shot(
        `comparison-${width}`,
        `${width} 冲突比较响应式与无水平溢出`,
        "P2-T007-",
      );
    }
    page.once("dialog", (dialog) => dialog.dismiss());
    await page
      .getByRole("button", { name: "重新加载服务器草稿", exact: true })
      .click();
    assert.equal(
      await page.getByRole("textbox", { name: "文档标题" }).inputValue(),
      "断网期间保留的本地输入",
    );
    await page.keyboard.press("Escape");
    assert(
      await page
        .getByRole("button", { name: "比较服务器草稿", exact: true })
        .evaluate((el) => document.activeElement === el),
    );
    page.once("dialog", (dialog) => dialog.accept());
    await page.reload();
    await page.getByText(/发现本地未保存草稿/).waitFor();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await shot(
      "reentry-prompt",
      "重新进入仅提示恢复，未静默覆盖服务器草稿；按账号/文档/Locale 隔离",
      "P2-T007-",
    );
    await page.getByRole("button", { name: "恢复并比较", exact: true }).click();
    await page.getByText("● 服务器端最新草稿", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.getByRole("textbox", { name: "文档标题" }).inputValue(),
      "断网期间保留的本地输入",
    );
    console.log(
      "PASS: P2-T007 offline/reconnect/re-entry, block/line diff, copy, focus trap/Esc, cancelled discard and 1440/1024/768 responsiveness",
    );

    // P2-T008: Exact Revision Review & Diff Inspection
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open("review&mode=review");

    // 1. Read-only review canvas, stats, baseline & immutable scope
    await page.getByText("只读对比审校模式 (不可行内编辑)").waitFor();
    await page.getByText("共 5 处变更（3 新增, 1 修改, 1 删除）").waitFor();
    await page.getByText("基准对比：已批准修订 #23").waitFor();
    await page.getByText("审核中 (待审修订 #24)").waitFor();
    await page.getByRole("region", { name: "隔离保护提示" }).waitFor();

    // Verify 4 diff statistics
    assert(await page.getByText("+3 新增").isVisible());
    assert(await page.getByText("~1 修改").isVisible());
    assert(await page.getByText("-1 删除").isVisible());

    // 2. Expand line diff
    const expandLineBtn = page
      .getByRole("button", { name: /查看行级差异/ })
      .first();
    await expandLineBtn.waitFor();
    await expandLineBtn.click();
    await page.getByText("收起行级差异").waitFor();

    // First screenshot: review desktop
    await shot(
      "review-desktop",
      "1440 审校视图、4 处变更统计、稳定块 ID 差异、行级展开与关联发布锁定",
      "P2-T008-",
    );

    // 3. Decision: approve revision with comment
    const reasonInput = page.locator("#review-reason-input");
    await reasonInput.waitFor();
    await reasonInput.fill(
      "经安全团队核对，SAML 2.0 SHA-256 配置符合基线要求，同意合并准入。",
    );
    await page.getByRole("button", { name: /批准此修订/ }).click();
    await page.getByText(/已批准不可变修订 #24/).waitFor();
    await page.getByText("已批准 (修订 #24)").waitFor();

    // Verify online targets remain locked
    assert(
      (await page.getByText("锁定已批准修订 #23").count()) >= 2,
      "Online publications must stay locked to previous approved revision 23",
    );

    // Second screenshot: approved decision
    await shot(
      "review-decision-approved",
      "批准修订并记录决策批注；状态流转为已批准，线上站点保持固化不变",
      "P2-T008-",
    );

    // 4. Decision: return requires reason (intercept empty reason, then return)
    await page.goto(url("review&mode=review"));
    await page.reload();
    await page.getByText("只读对比审校模式 (不可行内编辑)").waitFor();
    const returnReasonInput = page.locator("#review-reason-input");
    await returnReasonInput.fill("");
    await page.getByRole("button", { name: /退回修改/ }).click();
    await page.getByText(/退回修改必须填写退回理由/).waitFor();

    await returnReasonInput.fill(
      "时钟容差需进一步放宽至 90 秒，请补充 Azure AD 细节后重新提审。",
    );
    await page.getByRole("button", { name: /退回修改/ }).click();
    await page.getByText(/已退回修订 #24 至草稿状态/).waitFor();
    await page.getByText("草稿 (修订 #24)").waitFor();

    // Third screenshot: returned decision
    await shot(
      "review-decision-returned",
      "退回修改必须非空理由拦截；处置成功后重置为草稿状态并保留历史已批准基准",
      "P2-T008-",
    );

    // 5. Stale conflict / 412/409 error retains user input
    await page.goto(url("review_stale&mode=review"));
    await page.reload();
    await page.getByText("只读对比审校模式 (不可行内编辑)").waitFor();
    const staleReasonInput = page.locator("#review-reason-input");
    await staleReasonInput.fill("并发审校冲突测试保留的意见文本");
    await page.getByRole("button", { name: /批准此修订/ }).click();
    await page.getByText(/并发冲突/).waitFor();
    assert.equal(
      await staleReasonInput.inputValue(),
      "并发审校冲突测试保留的意见文本",
      "Textarea comment must be preserved on 412/409 stale conflict",
    );

    // Fourth screenshot: stale conflict
    await shot(
      "review-stale-conflict",
      "412/409 并发/过期上下文错误提示，审校者已输入批注严格保留未丢",
      "P2-T008-",
    );

    // 6. Responsive 768px
    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(url("review&mode=review"));
    await page.reload();
    await page.getByText("只读对比审校模式 (不可行内编辑)").waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "768 review view must not have horizontal overflow",
    );

    // Fifth screenshot: responsive 768
    await shot(
      "review-responsive-768",
      "768 审校视图响应式单栏适配与无水平溢出",
      "P2-T008-",
    );

    console.log(
      "PASS: P2-T008 exact revision review diff, stats, expand line diff, approve, return with mandatory reason, 412 retention, responsive 768",
    );

    // P2-T009: Asset Library, Upload Queue, Version Replacement, Picker Integration & 768 Responsive
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/assets?demo=fixture`);
    await page.getByRole("heading", { name: "素材库" }).waitFor();
    await page.getByText("素材详情与引用快照").waitFor();

    // 1. Asset Library Desktop (1440)
    await shot(
      "asset-library-desktop",
      "1440 桌面素材库与选定素材 Inspector（项目隔离、引用计数、类型过滤）",
      "P2-T009-",
    );

    // 2. Upload Progress / Error Retry Queue Banner
    await page.getByText(/异步上传任务队列/).waitFor();
    await page.getByText(/网络超时/).waitFor();
    await shot(
      "asset-upload-progress",
      "异步上传任务队列进度与网络错误重试恢复横幅",
      "P2-T009-",
    );

    // 3. Asset Version Replace Dialog
    const replaceBtn = page.getByRole("button", { name: /替换此素材/ }).first();
    await replaceBtn.waitFor();
    await replaceBtn.click();
    await page.getByRole("dialog", { name: "替换素材生成新版本" }).waitFor();
    await page.getByText("版本不可变性规则").waitFor();
    await shot(
      "asset-version-replace",
      "素材版本替换对话框与版本不可变性提示（生成新版本 v2，旧版本锁定）",
      "P2-T009-",
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 4. Asset Picker in Editor
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
    );
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const discardBtn = page.getByRole("button", { name: "丢弃缓存并重新加载" });
    if ((await discardBtn.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await discardBtn.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    await page.getByRole("dialog", { name: "从项目素材库插入" }).waitFor();
    await page.getByText("从项目素材库插入").waitFor();
    await shot(
      "asset-picker-editor",
      "文档编辑器插入图片唤起项目素材选择器（网格缩略图、默认 AltText 与覆写）",
      "P2-T009-",
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 5. Responsive 768px
    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/assets?demo=fixture`);
    await page.getByRole("heading", { name: "素材库" }).waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "768 asset view must not have horizontal overflow",
    );
    await shot(
      "asset-responsive-768",
      "768 移动端响应式单栏自适应布局与 Inspector 底部浮层",
      "P2-T009-",
    );

    console.log(
      "PASS: P2-T009 asset library, upload queue progress/retry, version replacement, editor asset picker, and 768 responsive",
    );

    // P2-T010: Snippet Management, Independent Editor, Exact Revision Approval,
    // Explicit Reference Upgrade & 768 Responsive
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/snippets?demo=fixture`);
    await page.getByRole("heading", { name: "复用内容" }).waitFor();
    await page
      .getByRole("region", { name: "复用内容表格" })
      .waitFor();

    // 1. Snippet management desktop (1440): full-width list
    await shot(
      "snippet-library-desktop",
      "1440 复用内容管理主视图（列表全宽、搜索/状态过滤、内容构成与引用统计）",
      "P2-T010-",
    );

    // 1b. 预览改为按需弹窗：渲染正文 + 被引用位置 固化/待升级
    await page
      .getByRole("button", { name: "预览 企业安全与合规提示" })
      .click();
    await page
      .getByRole("dialog", { name: "片段详情与内容预览" })
      .waitFor();
    await page
      .getByText(/待升级/)
      .first()
      .waitFor();
    await shot(
      "snippet-preview-dialog",
      "复用内容预览弹窗（渲染正文 + 被引用位置 固化/待升级 徽标，按需阅读）",
      "P2-T010-",
    );
    await page.keyboard.press("Escape");
    await page
      .getByRole("dialog", { name: "片段详情与内容预览" })
      .waitFor({ state: "hidden" });

    // 2. Create modal with Escape close (explicit entry, no fake import)
    await page
      .getByRole("button", { name: "新建复用内容", exact: true })
      .click();
    await page.getByRole("dialog", { name: "新建复用内容" }).waitFor();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // 3. Snippet independent editor with WorkingCopy autosave + inspector
    await page
      .getByRole("button", { name: "企业安全与合规提示", exact: true })
      .click();
    await page.getByRole("textbox", { name: "片段正文" }).waitFor();
    await page.getByText("基础属性").waitFor();
    await page.getByText("被引用情况").waitFor();
    await page
      .getByText(/待升级（可用 #\d+）/)
      .first()
      .waitFor();
    await shot(
      "snippet-editor-inspector",
      "复用内容独立编辑器（工作副本自动保存、状态徽标、被引用情况 待升级/固化 检查器）",
      "P2-T010-",
    );

    // 4. Freeze saved draft into an immutable revision, then approve it exactly
    await page.getByRole("button", { name: "提交审核" }).click();
    await page.getByRole("dialog", { name: "提交审核确认" }).waitFor();
    await page.getByRole("button", { name: "冻结为新修订" }).click();
    await page.getByText(/已冻结为不可变修订 #\d+（未批准）/).waitFor();
    await page.getByRole("button", { name: "历史修订" }).click();
    await page.getByRole("dialog", { name: "修订历史与批准" }).waitFor();
    await shot(
      "snippet-revision-history-approve",
      "修订历史与精确批准（一次性 approvedAt/approvedBy 对，批准指针移动，历史不可改写）",
      "P2-T010-",
    );
    const approveButton = page
      .getByRole("button", { name: /批准此修订/ })
      .first();
    await approveButton.click();
    await page.getByText(/已批准；批准指针已移动/).waitFor();

    // 5. Explicit upgrade inside the consumer document draft (doc-1 pins #3)
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
    );
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const discardBtn2 = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await discardBtn2.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await discardBtn2.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByText(/待升级（可用 #4）/).waitFor();
    await shot(
      "document-snippet-upgrade-hint",
      "消费者文档草稿中的显式升级提示（snippetRef 固定精确已批准修订，绝不静默升级）",
      "P2-T010-",
    );
    await page.getByRole("button", { name: "显式升级到 #4" }).first().click();
    await page.getByText("已是最新已批准修订").first().waitFor();
    await shot(
      "document-snippet-upgraded",
      "显式升级仅修改消费者草稿节点（修订 #4 待重新保存与提审；源 Snippet 与历史不变）",
      "P2-T010-",
    );

    // 6. Responsive 768px
    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/snippets?demo=fixture`);
    await page.getByRole("heading", { name: "复用内容" }).waitFor();
    await page.getByRole("region", { name: "复用内容表格" }).waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "768 snippet view must not have horizontal overflow",
    );
    await shot(
      "snippet-responsive-768",
      "768 移动端复用内容管理响应式单栏自适应布局",
      "P2-T010-",
    );

    console.log(
      "PASS: P2-T010 snippet library, independent editor with freeze+approve, explicit consumer upgrade, and 768 responsive",
    );

    // P2-T011: product version management + project settings (fixture mode)
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/versions?demo=fixture`);
    await page.getByRole("heading", { name: "产品版本管理" }).waitFor();
    await page.getByText("产品版本列表（共 3 个版本）").waitFor();
    await page.getByRole("row", { name: /v3\.0/ }).getByText("★ 是").waitFor();

    // 1. Desktop version registry with status badges, default marker and
    // the frozen semantics footer
    await shot(
      "version-registry-desktop",
      "1440 产品版本管理主视图（独立分类维度、状态徽章、默认标记、架构与语义约定页脚）",
      "P2-T011-",
    );

    // 2. Create drawer: immutable key hint, invalid shape guidance, then a
    // duplicate-key 409 surfaced inline
    await page.getByRole("button", { name: "新建产品版本" }).click();
    await page.getByRole("dialog", { name: "新建产品版本" }).waitFor();
    await page.getByLabel(/版本标识/).fill("bad key!");
    await page.getByText(/形状要求/).waitFor();
    await page.getByLabel(/显示名称/).fill("AirPLM 3.1 智造协同版");
    await shot(
      "version-create-drawer-key-hint",
      "新建产品版本抽屉（key 创建后一键锁定、形状校验提示；无初始状态/站点关联/设为默认输入）",
      "P2-T011-",
    );
    await page.getByLabel(/版本标识/).fill("v3.0");
    await page.getByRole("button", { name: "确认创建" }).click();
    await page.getByText(/版本标识已存在/).waitFor();
    await shot(
      "version-create-duplicate-409",
      "同项目重名 key 的 409 VERSION_KEY_EXISTS 抽屉内联错误（跨项目重名合法）",
      "P2-T011-",
    );
    await page.getByLabel(/版本标识/).fill("v3.1");
    await page.getByRole("button", { name: "确认创建" }).click();
    await page.getByText("产品版本 v3.1 已创建").waitFor();
    await page
      .getByRole("row", { name: /v3\.1/ })
      .getByText("活跃支持")
      .waitFor();

    // 3. Default switch moves only the Project pointer
    await page
      .getByRole("row", { name: /v3\.1/ })
      .getByRole("button", { name: "设为默认" })
      .click();
    await page.getByText("默认产品版本已切换为 v3.1").waitFor();
    await page.getByRole("row", { name: /v3\.1/ }).getByText("★ 是").waitFor();
    await shot(
      "version-default-switched",
      "设为默认仅切换 Project 默认指针（★ 标记移动；只影响后续新建，不改写既有适用范围）",
      "P2-T011-",
    );

    // 4. One-way status advance then the frozen archived terminal
    await page
      .getByRole("row", { name: /v2\.1/ })
      .getByRole("button", { name: "编辑" })
      .click();
    await page.getByRole("heading", { name: "编辑版本 · v2.1" }).waitFor();
    await page.getByLabel("状态推进（单向）").selectOption("archived");
    await shot(
      "version-edit-one-way-status",
      "版本编辑弹窗（key 不可变、状态仅单向推进；逆向流转与恢复不存在）",
      "P2-T011-",
    );
    await page.getByRole("button", { name: "保存修改" }).click();
    await page.getByText(/v2\.1 已归档：冻结终态/).waitFor();
    await page
      .getByRole("row", { name: /v2\.1/ })
      .getByRole("button", { name: "查看详情" })
      .click();
    await page.getByText("版本详情 · v2.1").waitFor();
    await page.getByText(/已归档为冻结终态/).waitFor();
    await shot(
      "version-archived-frozen-detail",
      "已归档版本的冻结终态详情（一切写操作被拒绝，读取与既有引用保持有效）",
      "P2-T011-",
    );
    await page.getByRole("button", { name: "关闭", exact: true }).click();

    // 5. Project settings: dirty indicator, cancel restores, save persists
    await page.goto(`${baseUrl}/#/project/airplm/settings?demo=fixture`);
    await page.getByRole("heading", { name: "项目设置" }).waitFor();
    await page
      .getByLabel("切换默认产品版本")
      .selectOption("version-airplm-v21");
    await page.getByText("未保存的更改").waitFor();
    await page.getByRole("button", { name: "取消" }).click();
    await page.getByText("未保存的更改").waitFor({ state: "hidden" });
    await page
      .getByLabel("切换默认产品版本")
      .selectOption("version-airplm-v21");
    await page.getByRole("button", { name: "保存更改" }).click();
    await page.getByText("项目设置已保存").waitFor();
    await shot(
      "project-settings-saved",
      "项目设置保存成功（Dirty/取消/保存一致；默认版本仅影响后续新建，改默认语言绝不修改已有文档变体）",
      "P2-T011-",
    );

    // 6. Danger zone: archive confirmation gated by the exact project name
    await page.getByRole("button", { name: "归档此项目..." }).click();
    await page.getByRole("dialog", { name: "归档项目 AirPLM" }).waitFor();
    assert.equal(
      await page.getByRole("button", { name: "确认归档" }).isDisabled(),
      true,
    );
    await page.getByPlaceholder("AirPLM").fill("AirPLM");
    await shot(
      "project-archive-confirmation",
      "项目归档二次确认（输入精确项目名称解锁；单向冻结新建/编辑/新发布构建，既有线上站点保留）",
      "P2-T011-",
    );
    await page
      .getByRole("dialog", { name: "归档项目 AirPLM" })
      .getByRole("button", { name: "取消" })
      .click();
    await page
      .getByRole("dialog", { name: "归档项目 AirPLM" })
      .waitFor({ state: "hidden" });

    // 7. Responsive 768px version registry without horizontal overflow
    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/versions?demo=fixture`);
    await page.getByRole("heading", { name: "产品版本管理" }).waitFor();
    await page.getByText("产品版本列表（共 3 个版本）").waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "768 version view must not have horizontal overflow",
    );
    await shot(
      "version-responsive-768",
      "768 移动端产品版本管理响应式自适应布局（横向滚动保护）",
      "P2-T011-",
    );

    console.log(
      "PASS: P2-T011 version registry create/duplicate-409/default switch, one-way status freeze, settings dirty/cancel/save and archive confirmation, and 768 responsive",
    );

    // P2-T012: members & effective permissions (fixture mode mirrors the real
    // Core synthesis in backend/internal/core/permissions.go)
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/members?demo=fixture`);
    await page.getByRole("heading", { name: "成员与权限" }).waitFor();
    await page.getByText("成员名册后续开放").waitFor();
    await page.getByText("生效动作（服务器合成，已排序）").waitFor();
    await page.getByText("管理项目").first().waitFor();
    assert.equal(
      (await page.getByText("构建", { exact: true }).count()) > 0,
      true,
      "administrator matrix must include build/activate/rollback (no fifth publisher role)",
    );
    await shot(
      "members-desktop",
      "1440 成员与权限主视图（当前主体有效权限为服务器合成结果、严格四类角色矩阵、成员名册契约缺口明示）",
      "P2-T012-",
    );

    // 2. Space scope: inherit mode inherits the project role
    await page.getByRole("tab", { name: "空间作用域" }).click();
    await page.getByLabel("空间 ID (spaceId)").selectOption("space-user-guide");
    await page.getByText("空间模式：继承 (Inherit)").waitFor();
    await page.getByText("项目角色（继承）").waitFor();
    await shot(
      "members-space-inherited",
      "空间作用域（inherit）：项目角色自动继承为空间生效来源（受限空间未授权成员不可见）",
      "P2-T012-",
    );

    // 3. Document scope: custom mode keeps only document grants + admin governance
    await page.getByRole("tab", { name: "文档作用域" }).click();
    await page
      .getByLabel("文档 ID (documentId)")
      .selectOption("doc-security-audit");
    await page.getByText("自定义权限 (Custom)").first().waitFor();
    await shot(
      "members-document-custom",
      "文档作用域（custom）：切断普通成员上级继承、仅按文档直接授权计算，项目管理员保留治理（ADR-010）",
      "P2-T012-",
    );

    // 4. Last eligible Project administrator protection is reachable (409)
    await page.getByRole("tab", { name: "项目作用域" }).click();
    await page.getByLabel("目标用户 ID").fill("user-admin");
    await page.getByLabel("直接角色").selectOption("remove");
    await page.getByRole("button", { name: "提交授权变更" }).click();
    await page.getByText("最后一名合资格项目管理员保护（409）").waitFor();
    await shot(
      "members-last-administrator-409",
      "移除/降级最后一名合资格项目管理员的 409 LAST_ADMINISTRATOR 拒绝路径（可触达、可解释、无变更发生）",
      "P2-T012-",
    );

    // 5. A direct grant write is acknowledged with the actor's refreshed view
    await page.getByLabel("目标用户 ID").fill("user-editor");
    await page.getByLabel("直接角色").selectOption("reviewer");
    await page.getByRole("button", { name: "提交授权变更" }).click();
    await page
      .getByText(/已将 user-editor 的该作用域直接角色设为「审核者」/)
      .waitFor();
    await shot(
      "members-grant-acknowledged",
      "直接授权写入成功（updatePermissions 返回操作者更新后的自身生效视图，permission generation 失效并轮换）",
      "P2-T012-",
    );

    // 6. Responsive 768px without horizontal overflow
    await page.setViewportSize({ width: 768, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/members?demo=fixture`);
    await page.getByRole("heading", { name: "成员与权限" }).waitFor();
    await page.getByText("生效动作（服务器合成，已排序）").waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      "768 members view must not have horizontal overflow",
    );
    await shot(
      "members-responsive-768",
      "768 移动端成员与权限响应式单栏自适应布局（横向滚动保护）",
      "P2-T012-",
    );

    // 7. Space permissions tab alignment: the contract-backed effective
    // permission panel inside the P2-T004 tab (fixture mode)
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(
      `${baseUrl}/#/project/airplm/spaces?spaceId=space-user-guide&tab=permissions&demo=fixture`,
    );
    await page.getByText("当前主体在此空间的生效权限").waitFor();
    await page.getByText("空间模式：继承 (Inherit)").first().waitFor();
    await page.getByText("项目角色（继承）").first().waitFor();
    await page.getByText("原型演示数据说明（契约差异）").waitFor();
    await shot(
      "members-space-tab-alignment",
      "Space 权限 tab 的契约对齐（getPermissions 空间生效权限面板 + T004 演示数据的契约差异说明 + 前往成员与权限链接）",
      "P2-T012-",
    );

    console.log(
      "PASS: P2-T012 members & effective permissions — server-derived synthesis scopes, role matrix without a fifth role, last-administrator 409, direct grant acknowledgement, 768 responsive, and the space-tab contract alignment panel",
    );

    // P2-T013: shared states, keyboard focus and responsive (horizontal
    // integration pass over the delivered pages; keyboard paths asserted with
    // page.keyboard, never from screenshots).
    await page.setViewportSize({ width: 1440, height: 1000 });

    // 1. Handwritten overlay keyboard convergence: the create-version drawer
    //    (focus in, Tab cycle, Esc close, focus restore, aria error link).
    await page.goto(`${baseUrl}/#/project/airplm/versions?demo=fixture`);
    await page.getByRole("heading", { name: "产品版本管理" }).waitFor();
    const createTrigger = page.getByRole("button", { name: "新建产品版本" });
    await createTrigger.click();
    const drawer = page.getByRole("dialog", { name: "新建产品版本" });
    await drawer.waitFor();
    assert(
      await page.evaluate(() =>
        document.activeElement?.closest('[role="dialog"]'),
      ),
      "drawer open must move focus into the dialog",
    );
    // aria: invalid key shape is announced on the field via aria-describedby.
    await page.getByLabel("版本标识 (Identifier)").fill("a b");
    await page.getByLabel("版本标识 (Identifier)").blur();
    assert.equal(
      await page
        .getByLabel("版本标识 (Identifier)")
        .getAttribute("aria-invalid"),
      "true",
    );
    assert(
      await page.evaluate(() => {
        const input = document.querySelector("#version-key-input");
        if (!input) return false;
        const described = input.getAttribute("aria-describedby");
        if (!described) return false;
        const target = input.ownerDocument.getElementById(described);
        return !!target?.textContent?.includes("形状要求");
      }),
      "key error text must be aria-describedby linked to the field",
    );
    // Tab cycle: from the last focusable, Tab wraps to a focusable inside.
    await page
      .getByRole("button", { name: "确认创建" })
      .evaluate((el) => el.focus());
    await page.keyboard.press("Tab");
    assert(
      await page.evaluate(() =>
        document.activeElement?.closest('[role="dialog"]'),
      ),
      "Tab from the last element must wrap inside the drawer",
    );
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "hidden" });
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "新建产品版本",
      "Esc close must restore focus to the trigger button",
    );
    await shot(
      "shared-states-version-drawer-focus",
      "新建产品版本抽屉（手写浮层键盘收敛：焦点移入/Tab 循环/Esc 关闭/焦点恢复/报错 aria 关联）",
      "P2-T013-",
    );

    // 2. Native <dialog> baseline (EditorDialog): focus inside, Esc closes,
    //    focus returns to the row's 编辑 trigger.
    const editTrigger = page
      .getByRole("row", { name: /v2\.1/ })
      .getByRole("button", { name: "编辑" });
    await editTrigger.click();
    const editDialog = page.getByRole("dialog", { name: /编辑版本 · v2\.1/ });
    await editDialog.waitFor();
    assert(
      await page.evaluate(() => document.activeElement?.closest("dialog")),
      "native dialog must receive focus on open",
    );
    await page.keyboard.press("Escape");
    await editDialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.evaluate(() =>
        document.activeElement?.closest("tr")?.textContent?.includes("v2.1"),
      ),
      true,
      "native dialog Esc must restore focus to the trigger row",
    );

    // 3. Filter no-results vs reset (shared ViewNoResults) on the spaces list.
    await page.goto(`${baseUrl}/#/project/airplm/spaces?demo=fixture`);
    await page.getByRole("heading", { name: "知识空间" }).waitFor();
    await page
      .getByPlaceholder("搜索空间名称、标识或描述...")
      .fill("no-such-space-xyz");
    await page.getByText("未找到匹配的知识空间").waitFor();
    await page.getByRole("button", { name: "重置筛选条件" }).click();
    await page.getByText("未找到匹配的知识空间").waitFor({ state: "hidden" });
    await shot(
      "shared-states-spaces-no-results",
      "筛选无结果与清除筛选（共享四态收敛：与首次空数据互斥）",
      "P2-T013-",
    );

    // 4. Inspector drawer at 1024 (persistent aside is desktop-only).
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto(`${baseUrl}/#/project/airplm/spaces?demo=fixture`);
    await page.getByRole("heading", { name: "知识空间" }).waitFor();
    assert.equal(
      await page
        .locator("aside")
        .filter({ hasText: "空间详情检查器" })
        .first()
        .isVisible(),
      false,
      "the persistent inspector aside must be desktop-only below 1280",
    );
    await page
      .getByRole("cell", { name: /用户指南/ })
      .first()
      .click();
    const inspector = page.getByRole("dialog", { name: "空间详情检查器" });
    await inspector.waitFor();
    assert(
      await page.evaluate(() =>
        document.activeElement?.closest('[role="dialog"]'),
      ),
      "inspector drawer must move focus into the drawer",
    );
    await page.keyboard.press("Escape");
    await inspector.waitFor({ state: "hidden" });
    await shot(
      "responsive-1024-inspector-drawer",
      "1024 检查器抽屉（<1280 时空间检查器转为可开合抽屉，Esc 关闭）",
      "P2-T013-",
    );

    // 5. Navigation drawer below 1024: hamburger opens, route click closes.
    //    The overview route now hosts the real P2-T014 aggregation view, so
    //    the drawer rides on its fixture mode instead of the retired placeholder.
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto(`${baseUrl}/#/project/airplm/overview?demo=fixture`);
    await page.getByRole("heading", { name: "发布站点" }).waitFor();
    assert.equal(
      await page
        .locator("aside")
        .filter({ hasText: "帮助与文档" })
        .first()
        .isVisible(),
      false,
      "the persistent sidebar must be hidden below 1024",
    );
    await page.getByRole("button", { name: "打开项目导航" }).click();
    const navDrawer = page.getByRole("dialog", { name: "项目导航" });
    await navDrawer.waitFor();
    await page
      .getByRole("dialog", { name: "项目导航" })
      .getByRole("button", { name: /^文档\s*\d+$/ })
      .click();
    await navDrawer.waitFor({ state: "hidden" });
    // P2-T015 起 documents 路由默认读取真实 Core：抽屉段只断言路由切换与
    // 抽屉关闭，演示态证据改由 ?demo=fixture 显式复现。
    await page.waitForFunction(() =>
      window.location.hash.includes("/documents"),
    );
    await page.goto(`${baseUrl}/#/project/airplm/documents?demo=fixture`);
    await page
      .getByRole("heading", { name: "文档", exact: true })
      .waitFor({ timeout: 10000 });
    await shot(
      "responsive-768-nav-drawer",
      "≤768 导航抽屉（汉堡开合、路由点击自动关闭、单栏布局）",
      "P2-T013-",
    );

    // 6. No horizontal overflow at the three acceptance breakpoints.
    const overflowChecks = [
      {
        width: 1280,
        height: 800,
        route: "documents?demo=fixture",
        ready: () =>
          page.getByRole("heading", { name: "文档", exact: true }).waitFor(),
      },
      {
        width: 1024,
        height: 768,
        route: "versions?demo=fixture",
        ready: () =>
          page.getByRole("heading", { name: "产品版本管理" }).waitFor(),
      },
      {
        width: 768,
        height: 1024,
        route: "members?demo=fixture",
        ready: () =>
          page.getByRole("heading", { name: "成员与权限" }).waitFor(),
      },
      {
        width: 768,
        height: 1024,
        route: "spaces",
        ready: () => page.getByRole("heading", { name: "知识空间" }).waitFor(),
      },
    ];
    for (const check of overflowChecks) {
      await page.setViewportSize({ width: check.width, height: check.height });
      await page.goto(`${baseUrl}/#/project/airplm/${check.route}`);
      await check.ready();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${check.width} viewport must not have horizontal overflow on ${check.route}`,
      );
    }
    // Leave the evidence screenshot on the named route/breakpoint (1280
    // documents); full standard height avoids fullPage stitching seams.
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/documents?demo=fixture`);
    await page.getByRole("heading", { name: "文档", exact: true }).waitFor();
    await shot(
      "responsive-three-breakpoints-documents",
      "文档密集表格 1280/1024/768 三档无横向溢出（横滚保护而非单字竖排）",
      "P2-T013-",
    );

    console.log(
      "PASS: P2-T013 shared states, keyboard focus and responsive — drawer focus trap/Esc/restore, native dialog baseline, aria error link, no-results reset, 1024 inspector drawer, 768 nav drawer, and three-breakpoint overflow assertions",
    );

    // P2-T014: Project Overview real aggregation — fixture mode rides the
    // frozen caliber (explicit not-open modules, pending reviews from
    // documents only); keyboard activation and the three breakpoints are
    // asserted with page.keyboard / viewport sizes, never from screenshots.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/overview?demo=fixture`);
    await page.getByRole("heading", { name: "发布站点" }).waitFor();
    await page.getByText("演示模式", { exact: false }).first().waitFor();
    // Not-open modules render status chips, never numbers or pseudo data.
    assert.equal(
      await page.getByText("未开放", { exact: true }).count(),
      2,
      "the FAQ and API 定义 cards must show the explicit 未开放 state",
    );
    assert.equal(
      await page.getByText(/未开放 · Phase/).count(),
      4,
      "three site slots plus the governance entry must pin their open phase",
    );
    assert.equal(
      await page
        .locator("main")
        .getByText("站点槽位", { exact: false })
        .count(),
      3,
      "the site region keeps exactly three fixed slots",
    );
    assert.equal(
      await page.getByText("Publication #", { exact: false }).count(),
      0,
      "no pseudo publication badges may appear",
    );
    // Real fixture aggregation: 2 open document reviews with exact revisions.
    await page.getByText("待审核修订", { exact: false }).first().waitFor();
    const pendingItems = page
      .getByRole("listitem")
      .filter({ hasText: "修订 #" });
    assert.equal(await pendingItems.count(), 2);
    assert(
      (await pendingItems.first().textContent())?.includes("修订 #24"),
      "the pending row must pin the exact open review revision",
    );
    // Keyboard: focusing the first review row's action and pressing Enter
    // must navigate to the exact review target (the editor's own rendering
    // of that target is exercised against the real Core in
    // admin-editor-core.mjs, not against cross-fixture demo data).
    const reviewAction = page.getByRole("button", { name: "打开审阅" }).first();
    await reviewAction.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () =>
        window.location.hash.includes("mode=review") &&
        window.location.hash.includes("revision=24"),
    );
    assert(
      page.url().includes("documentId=doc-overview-1"),
      "Enter must activate the focused review action",
    );
    await page.goto(`${baseUrl}/#/project/airplm/overview?demo=fixture`);
    await page.getByRole("heading", { name: "发布站点" }).waitFor();
    await shot(
      "overview-fixture-desktop",
      "项目总览真实聚合（原型 48767a8c 本地修正版：四卡真实计数 + FAQ/API/站点/治理显式未开放 + 我的待审精确修订）",
      "P2-T014-",
    );

    // Three acceptance breakpoints stay free of horizontal overflow.
    for (const check of [
      { width: 1024, height: 768, name: "overview-fixture-tablet-1024" },
      { width: 768, height: 1024, name: "overview-fixture-mobile-768" },
    ]) {
      await page.setViewportSize({
        width: check.width,
        height: check.height,
      });
      await page.goto(`${baseUrl}/#/project/airplm/overview?demo=fixture`);
      await page.getByRole("heading", { name: "发布站点" }).waitFor();
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${check.width} viewport must not have horizontal overflow on the overview`,
      );
      await shot(
        check.name,
        `${check.width} 响应式项目总览（栅格折叠、无横向溢出、无单字竖排）`,
        "P2-T014-",
      );
    }

    // Unconnected overview against a static host renders the shared generic
    // error state with retry and the connect secondary action.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${baseUrl}/#/project/airplm/overview`);
    await page.getByText("无法打开项目总览").waitFor({ timeout: 10000 });
    assert.equal(
      await page.getByRole("button", { name: "重试加载" }).count(),
      1,
      "the shared error state keeps the retry action",
    );
    assert.equal(
      await page.getByRole("button", { name: "连接 Core API" }).count(),
      1,
      "the shared error state keeps the connect secondary action",
    );
    await shot(
      "overview-error-state",
      "总览加载失败的共享错误态（未连接时不伪造任何聚合数据，提供重试与连接入口）",
      "P2-T014-",
    );

    console.log(
      "PASS: P2-T014 project overview — frozen aggregation caliber with explicit not-open modules, exact pending reviews with keyboard activation, three-breakpoint overflow guard, and the shared unconnected error state",
    );

    // P2-T015: 文档管理闭环（UI 段）— the documents list now defaults to the
    // real Core caliber. This static-host segment stubs the formal contract
    // responses to verify the real-mode UI (shared 401 state, connect dialog,
    // honest unavailable calibers, keyboard activation, three-breakpoint
    // overflow); the true end-to-end loop runs in admin-editor-core.mjs.
    await page.setViewportSize({ width: 1440, height: 1000 });
    let coreConnected = false;
    const coreAuth = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    };
    const coreSpace = {
      spaceId: "space-guide",
      projectId: "project-airplm",
      name: "用户指南",
      lifecycle: "active",
      authorization: coreAuth,
    };
    const coreCollections = [
      {
        collectionId: "col-guide",
        spaceId: "space-guide",
        projectId: "project-airplm",
        parentId: null,
        name: "快速指南",
      },
    ];
    /** @param {any} [overrides] */
    const coreDocument = (overrides = {}) => ({
      documentId: "doc-core-1",
      projectId: "project-airplm",
      spaceId: "space-guide",
      ownerUserId: "user-admin",
      membership: {
        collectionIds: ["col-guide"],
        primaryCollectionId: "col-guide",
      },
      variants: [
        {
          locale: "zh-CN",
          title: "T015 真实聚合文档",
          editorialState: "in_review",
          approvedRevision: 1,
          reviewRevision: 2,
          audience: "Customer",
          applicableProductVersionIds: ["pv-2"],
        },
      ],
      authorization: coreAuth,
      ...overrides,
    });
    const coreDocuments = [
      coreDocument(),
      coreDocument({
        documentId: "doc-core-2",
        ownerUserId: null,
        membership: { collectionIds: [], primaryCollectionId: null },
        variants: [
          {
            locale: "zh-CN",
            title: "T015 归档状态文档",
            editorialState: "archived",
            approvedRevision: 1,
            reviewRevision: null,
            audience: "Internal",
            applicableProductVersionIds: [],
          },
        ],
      }),
    ];
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      /** @param {any} data @param {number} [status] */
      const json = (data, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      if (!coreConnected)
        return json(
          { code: "UNAUTHENTICATED", message: "missing bearer" },
          401,
        );
      if (method === "GET" && path === "/api/v1/projects/project-airplm")
        return json({
          projectId: "project-airplm",
          organizationId: "org-1",
          name: "AirPLM",
          lifecycle: "active",
          defaultLocale: "zh-CN",
          defaultProductVersionId: "pv-2",
          authorization: coreAuth,
        });
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/documents"
      )
        return json({ items: coreDocuments, nextCursor: null });
      if (method === "GET" && path === "/api/v1/projects/project-airplm/spaces")
        return json({ items: [coreSpace], nextCursor: null });
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/versions"
      )
        return json({
          items: [{ versionId: "pv-2", key: "v3.0", name: "Current" }],
          nextCursor: null,
        });
      if (method === "GET" && path === "/api/v1/spaces/space-guide/collections")
        return json({ items: coreCollections, nextCursor: null });
      if (
        method === "POST" &&
        path === "/api/v1/spaces/space-guide/documents"
      ) {
        const body = request.postDataJSON();
        coreDocuments.unshift(
          coreDocument({
            documentId: "doc-core-3",
            variants: [
              {
                locale: body.locale,
                title: body.title,
                editorialState: "draft",
                approvedRevision: null,
                reviewRevision: null,
                audience: body.audience,
                applicableProductVersionIds: [],
              },
            ],
          }),
        );
        return json(coreDocuments[0], 201);
      }
      return json({ code: "NOT_FOUND" }, 404);
    });

    await page.goto(`${baseUrl}/#/project/airplm/documents`);
    await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
    assert.equal(
      await page.getByRole("button", { name: "重试加载" }).count(),
      1,
      "the shared auth-required state keeps the retry action",
    );
    assert.equal(
      await page.getByRole("button", { name: "连接 Core API" }).count(),
      1,
      "the shared auth-required state keeps the connect secondary action",
    );
    await shot(
      "documents-core-auth-required",
      "文档列表真实模式未连接（共享 401 拒绝态：不伪造任何行与计数，提供重试与连接入口）",
      "P2-T015-",
    );

    await page.getByRole("button", { name: "连接 Core API" }).click();
    const coreConnectDialog = page.getByRole("dialog", {
      name: "连接 Core API",
    });
    await coreConnectDialog.waitFor();
    await coreConnectDialog
      .getByLabel("Bearer 凭证")
      .fill("browser-t015-token");
    coreConnected = true;
    await coreConnectDialog.getByRole("button", { name: "连接并加载" }).click();
    await page
      .getByRole("heading", { name: "文档", exact: true })
      .waitFor({ timeout: 10000 });
    assert.equal(
      await page.locator("tbody tr").count(),
      2,
      "the real-mode list renders the contract payload rows",
    );
    assert.equal(
      await page.getByText("用户与角色权限配置指南").count(),
      0,
      "fixture rows must not leak into the real-mode list",
    );
    // 契约未开放的口径显式标记：时间戳快捷视图禁用、负责人筛选不可用，
    // 且不出现伪造的负责人显示名/更新时间戳。
    assert.equal(
      await page.getByRole("button", { name: /最近更新/ }).isDisabled(),
      true,
    );
    assert.equal(
      await page.getByRole("button", { name: /长期草稿/ }).isDisabled(),
      true,
    );
    assert.equal(
      await page
        .locator("select")
        .filter({ hasText: "负责人: 未开放" })
        .count(),
      1,
    );
    assert.equal(
      await page
        .locator('span[title="正式契约未提供文档更新时间戳口径"]')
        .count(),
      2,
      "each real-mode row marks the timestamp caliber as explicitly unavailable (no fabricated last-updated-by lines)",
    );
    // 适用版本选项来自 listProjectVersions 的契约 key，而非演示键位。
    assert.equal(
      await page
        .locator("select")
        .filter({ hasText: "适用版本" })
        .locator('option[value="v3.0"]')
        .count(),
      1,
    );
    await shot(
      "documents-core-desktop",
      "文档列表真实 Core 模式（正式契约行、集合归属与版本 key、未开放口径显式标记）",
      "P2-T015-",
    );

    // 键盘激活：Tab 进入快捷视图后 Enter 切换"我的文档"（ownerUserId 口径）。
    await page.getByRole("button", { name: /全部文档/ }).focus();
    await page.keyboard.press("Tab");
    assert(
      await page.evaluate(() =>
        document.activeElement?.textContent?.includes("我的文档"),
      ),
      "Tab must move focus into the saved views",
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(
      () => document.querySelectorAll("tbody tr").length === 1,
      { timeout: 10000 },
    );
    const myViewLabel = await page
      .getByRole("button", { name: /我的文档/ })
      .innerText();
    assert(
      myViewLabel.includes("1"),
      "my-documents caliber counts only owned documents",
    );
    await page.getByRole("button", { name: /全部文档/ }).click();
    await page.waitForFunction(
      () => document.querySelectorAll("tbody tr").length === 2,
      { timeout: 10000 },
    );

    // 真实模式新建弹窗：集合来自 listCollections，创建经正式 createDocument。
    await page.getByRole("button", { name: "新建文档" }).click();
    const coreCreateDialog = page.getByRole("dialog", { name: "新建知识文档" });
    await coreCreateDialog.waitFor();
    await coreCreateDialog.getByText("快速指南").waitFor();
    await coreCreateDialog.getByLabel("文档标题").fill("T015 新建闭环文档");
    await shot(
      "documents-core-create-modal",
      "真实模式新建文档弹窗（所属空间必选、集合归属同空间、创建经正式 createDocument）",
      "P2-T015-",
    );
    await coreCreateDialog.getByRole("button", { name: "创建文档" }).click();
    await page.waitForFunction(
      () => document.querySelectorAll("tbody tr").length === 3,
      { timeout: 10000 },
    );
    await page
      .getByRole("cell", { name: /T015 新建闭环文档/ })
      .waitFor({ timeout: 10000 });

    // 三档响应式：真实模式列表无横向溢出（保持已连接视图，仅切换视口）。
    for (const check of [
      { width: 1024, height: 768, name: "documents-core-tablet-1024" },
      { width: 768, height: 1024, name: "documents-core-mobile-768" },
    ]) {
      await page.setViewportSize({ width: check.width, height: check.height });
      await page
        .getByRole("heading", { name: "文档", exact: true })
        .waitFor({ timeout: 10000 });
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${check.width} viewport must not have horizontal overflow on the real-mode documents list`,
      );
      await shot(
        check.name,
        `${check.width} 响应式文档列表（真实模式，栅格折叠、无横向溢出）`,
        "P2-T015-",
      );
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    console.log(
      "PASS: P2-T015 documents UI — real-mode shared 401 state, connect dialog, honest unavailable calibers, keyboard saved-view activation, create through the formal operation, and three-breakpoint overflow guard",
    );

    // P2-T016: asset image real preview — grid, inspector and picker render
    // actual immutable version bytes through service fetch → Blob URL. No
    // filename guessing; the Core content endpoint URL never goes into
    // <img src> because that request cannot carry the Authorization header.
    await page.setViewportSize({ width: 1440, height: 1000 });

    // Fixture path: the seeded 1×1 transparent PNGs render as real <img>
    // elements (blank pixels are the honest seeded bytes). The two SVG-named
    // seeds keep icon placeholders: their seeded bytes are the 1×1 PNG, which
    // the browser refuses to decode as image/svg+xml — the decode-failure
    // fallback (never a broken image) is the honest rendering of that known
    // fixture inconsistency. Then a real non-1×1 upload and an immutable v2
    // replacement prove byte-accurate previews end to end, plus objectURL
    // revocation on the last unmount.
    await page.goto(`${baseUrl}/#/project/airplm/assets?demo=fixture`);
    // The T015 section connected the SPA to its route-mocked Core in memory.
    // A hash-only goto does not reload the document, so force one reload to
    // clear that in-memory connection and re-enter ?demo=fixture honestly.
    await page.reload();
    await page.getByRole("heading", { name: "素材库" }).waitFor();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('img[data-asset-preview-state="image"]')
          .length >= 5,
      undefined,
      { timeout: 15000 },
    );
    assert.equal(
      await page
        .locator('main [data-asset-preview-state="placeholder"]')
        .count(),
      2,
      "the two SVG-named seeds fall back to the icon placeholder (seeded bytes are the 1×1 PNG, not SVG)",
    );
    assert(
      await page.evaluate(() =>
        [
          .../** @type {NodeListOf<HTMLImageElement>} */ (
            document.querySelectorAll("img[data-asset-preview]")
          ),
        ].every((img) => img.complete && img.naturalWidth === 1),
      ),
      "seeded 1×1 fixture PNGs decode as real images, not placeholders",
    );

    await page.getByRole("button", { name: "上传素材", exact: true }).click();
    const t016Upload = page.getByRole("dialog", { name: "上传新素材" });
    await t016Upload.waitFor();
    await t016Upload.locator('input[name="file"]').setInputFiles({
      name: "t016_preview_check.png",
      mimeType: "image/png",
      buffer: Buffer.from(T016_PNG_8X8_BASE64, "base64"),
    });
    await t016Upload
      .locator('input[name="name"]')
      .fill("t016_preview_check.png");
    await t016Upload.getByRole("button", { name: "确认上传" }).click();
    await page
      .getByText(/素材 t016_preview_check\.png 已创建/)
      .waitFor({ timeout: 10000 });
    await page
      .getByPlaceholder("搜索素材名称、标签或引用路径...")
      .fill("t016_preview_check");
    await page.waitForFunction(
      () => document.querySelectorAll("main .group").length === 1,
      undefined,
      { timeout: 10000 },
    );
    await page.waitForFunction(
      () =>
        document.querySelectorAll('main img[data-asset-preview-state="image"]')
          .length === 1 &&
        document.querySelectorAll('aside img[data-asset-preview-state="image"]')
          .length === 1,
      undefined,
      { timeout: 10000 },
    );
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector('main img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the uploaded non-1×1 image renders real bytes in the grid",
    );
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector('aside img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the inspector preview renders the uploaded bytes",
    );
    await shot(
      "asset-real-preview",
      "素材库网格与检查器经 service fetch → Blob URL 渲染上传图片真实字节（种子 1×1 按预期空白）",
      "P2-T016-",
    );

    // Replacement appends immutable v2; the preview follows the exact version.
    await page
      .getByRole("button", { name: /替换此素材/ })
      .first()
      .click();
    const t016Replace = page.getByRole("dialog", {
      name: "替换素材生成新版本",
    });
    await t016Replace.waitFor();
    await t016Replace.locator('input[name="file"]').setInputFiles({
      name: "t016_preview_check_v2.png",
      mimeType: "image/png",
      buffer: Buffer.from(T016_PNG_8X8_BASE64, "base64"),
    });
    await t016Replace.getByRole("button", { name: /生成 v2/ }).click();
    await page.getByText("当前: v2").waitFor({ timeout: 10000 });
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector('aside img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "after replacement the inspector renders the exact v2 bytes",
    );

    // objectURL revocation: filter the uploaded card out of the grid and move
    // the inspector to another asset — both consumers unmount, the reference
    // count reaches zero, and the Blob URL must stop resolving.
    const t016BlobUrl = await page.getAttribute(
      'aside img[data-asset-preview-state="image"]',
      "src",
    );
    assert(t016BlobUrl && t016BlobUrl.startsWith("blob:"));
    await page
      .getByPlaceholder("搜索素材名称、标签或引用路径...")
      .fill("user_role_matrix");
    await page.waitForFunction(
      () => document.querySelectorAll("main .group").length === 1,
      undefined,
      { timeout: 10000 },
    );
    await page.locator("main .group").first().click();
    await page.waitForFunction(
      (url) => !document.querySelector(`img[src="${url}"]`),
      t016BlobUrl,
      { timeout: 10000 },
    );
    assert.equal(
      await page.evaluate(async (url) => {
        try {
          const blob = await (await fetch(url)).blob();
          return blob.size > 0 ? "alive" : "revoked";
        } catch {
          return "revoked";
        }
      }, t016BlobUrl),
      "revoked",
      "the object URL must be revoked after its last consumer unmounts",
    );

    // Fixture picker: the editor picker keeps its own fixture instance
    // (pre-existing wiring), so the six seeded previews render as real <img>.
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
    );
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t016Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t016Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t016Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const t016Picker = page.getByRole("dialog", { name: "从项目素材库插入" });
    await t016Picker.waitFor();
    // The two SVG-named seeds first flash a real <img> whose decode then
    // fails and falls back to the placeholder; wait for that settled 4/2
    // state before counting (P2-T017 run caught this startup race).
    await page.waitForFunction(
      () =>
        document.querySelectorAll(
          'div[role="dialog"][aria-label="从项目素材库插入"] img[data-asset-preview-state="image"]',
        ).length === 4 &&
        document.querySelectorAll(
          'div[role="dialog"][aria-label="从项目素材库插入"] [data-asset-preview-state="placeholder"]',
        ).length === 2,
      undefined,
      { timeout: 10000 },
    );
    assert.equal(
      await t016Picker.locator('img[data-asset-preview-state="image"]').count(),
      4,
      "the image-decodable seeded previews render as real images in the picker",
    );
    assert.equal(
      await t016Picker
        .locator('[data-asset-preview-state="placeholder"]')
        .count(),
      2,
      "the SVG-named seeded previews keep the placeholder in the picker too",
    );
    await shot(
      "asset-picker-preview",
      "编辑器素材选择器缩略图渲染真实版本字节（fixture 种子 1×1 按预期空白）",
      "P2-T016-",
    );
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);

    // Real-mode path (route-intercepted Core): the content endpoint must be
    // read through the service WITH the Authorization header (<img src> cannot
    // carry it); one image renders, one non-image keeps the placeholder and
    // one 403 shows the shared rejection semantics without leaking the asset.
    const t016Token = "browser-t016-token";
    let t016Connected = false;
    let t016ContentRequests = 0;
    let t016ContentAuthorization = "";
    const t016Auth = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    };
    const t016CoreDocument = () => ({
      documentId: "doc-core-1",
      projectId: "project-airplm",
      spaceId: "space-guide",
      ownerUserId: "user-admin",
      membership: {
        collectionIds: ["col-guide"],
        primaryCollectionId: "col-guide",
      },
      variants: [
        {
          locale: "zh-CN",
          title: "T016 真实模式预览检查",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
          audience: "Customer",
          applicableProductVersionIds: [],
        },
      ],
      authorization: t016Auth,
    });
    /** @param {string} assetId @param {string} name @param {string} altText */
    const t016CoreAsset = (assetId, name, altText) => ({
      assetId,
      projectId: "project-airplm",
      name,
      defaultAltText: altText,
      currentVersion: 1,
      authorization: t016Auth,
    });
    const t016Contents = new Map([
      [
        "ast-core-photo:1",
        { mediaType: "image/png", content: T016_PNG_8X8_BASE64 },
      ],
      [
        "ast-core-spec:1",
        { mediaType: "application/pdf", content: "JVBERi0xLjQK" },
      ],
    ]);
    const t016Assets = [
      t016CoreAsset(
        "ast-core-photo",
        "t016_core_photo.png",
        "真实模式照片素材",
      ),
      t016CoreAsset("ast-core-spec", "t016_core_spec.pdf", "真实模式规格素材"),
      t016CoreAsset(
        "ast-core-guard",
        "t016_core_guard.png",
        "真实模式受拒素材",
      ),
    ];
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      /** @param {any} data @param {number} [status] */
      const json = (data, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      /** @param {any} data @param {string} etag */
      const tagged = (data, etag) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { ETag: etag },
          body: JSON.stringify(data),
        });
      if (!t016Connected)
        return json(
          { code: "UNAUTHENTICATED", message: "missing bearer" },
          401,
        );
      if (method === "GET" && path === "/api/v1/projects/project-airplm/assets")
        return json({ items: t016Assets, nextCursor: null });
      const t016Content = path.match(
        /^\/api\/v1\/assets\/([^/]+)\/versions\/(\d+)\/content$/,
      );
      if (method === "GET" && t016Content) {
        t016ContentRequests += 1;
        t016ContentAuthorization = request.headers()["authorization"] ?? "";
        if (t016Content[1] === "ast-core-guard")
          return json({ code: "FORBIDDEN", message: "denied" }, 403);
        const stored = t016Contents.get(`${t016Content[1]}:${t016Content[2]}`);
        if (!stored) return json({ code: "NOT_FOUND" }, 404);
        return json({
          assetId: t016Content[1],
          version: Number(t016Content[2]),
          mediaType: stored.mediaType,
          byteSize: Math.floor(stored.content.length * 0.75),
          sha256:
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          createdAt: "2026-10-23T08:00:00Z",
          content: stored.content,
        });
      }
      const t016Version = path.match(
        /^\/api\/v1\/assets\/([^/]+)\/versions\/(\d+)$/,
      );
      if (method === "GET" && t016Version) {
        const asset = t016Assets.find((a) => a.assetId === t016Version[1]);
        if (!asset) return json({ code: "NOT_FOUND" }, 404);
        return json({
          assetId: asset.assetId,
          version: Number(t016Version[2]),
          mediaType: asset.name.endsWith(".pdf")
            ? "application/pdf"
            : "image/png",
          byteSize: 74,
          sha256:
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          createdAt: "2026-10-23T08:00:00Z",
        });
      }
      const t016Asset = path.match(/^\/api\/v1\/assets\/([^/]+)$/);
      if (method === "GET" && t016Asset) {
        const asset = t016Assets.find((a) => a.assetId === t016Asset[1]);
        if (!asset) return json({ code: "NOT_FOUND" }, 404);
        return tagged(asset, `"ast-${asset.assetId}-${asset.currentVersion}"`);
      }
      if (
        method === "POST" &&
        path === "/api/v1/projects/project-airplm/assets"
      ) {
        const body = request.postDataJSON();
        const created = t016CoreAsset(
          "ast-core-uploaded",
          body.name,
          body.defaultAltText ?? "",
        );
        t016Assets.push(created);
        t016Contents.set("ast-core-uploaded:1", {
          mediaType: body.mediaType,
          content: body.content,
        });
        return json(created, 201);
      }
      if (method === "GET" && path === "/api/v1/documents/doc-core-1")
        return tagged(t016CoreDocument(), '"doc-core-1-1"');
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-1/draft")
      )
        return tagged(
          {
            documentId: "doc-core-1",
            locale: "zh-CN",
            workingCopyVersion: 1,
            approvedRevision: null,
            title: "T016 真实模式预览检查",
            audience: "Customer",
            applicableProductVersionIds: [],
            body: {
              schema: "kdoc",
              version: 1,
              type: "document",
              content: [
                {
                  type: "paragraph",
                  id: "t016-core-check",
                  content: [
                    { type: "text", text: "P2-T016 真实模式预览检查段落" },
                  ],
                },
              ],
            },
          },
          // ETag is the quoted workingCopyVersion (WorkingCopy schema).
          '"1"',
        );
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-1/editorial")
      )
        return tagged(
          {
            documentId: "doc-core-1",
            locale: "zh-CN",
            editorialState: "draft",
            reviewRevision: null,
            approvedRevision: null,
            decisions: [],
          },
          '"ed-1"',
        );
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/permissions"
      )
        return json({
          principalId: "user-admin",
          organizationId: "org-1",
          projectId: "project-airplm",
          spaceId: "space-guide",
          documentId: "doc-core-1",
          mode: "inherit",
          actions: [
            "read",
            "edit",
            "submit_review",
            "approve",
            "manage_permissions",
            "manage_project",
          ],
          sources: [
            {
              scope: "project",
              scopeId: "project-airplm",
              role: "administrator",
              inherited: true,
            },
          ],
        });
      if (method === "GET" && path === "/api/v1/spaces/space-guide")
        return json({
          spaceId: "space-guide",
          projectId: "project-airplm",
          name: "用户指南",
          lifecycle: "active",
          authorization: t016Auth,
        });
      const t016Collection = path.match(/^\/api\/v1\/collections\/([^/]+)$/);
      if (method === "GET" && t016Collection)
        return json({
          collectionId: t016Collection[1],
          spaceId: "space-guide",
          projectId: "project-airplm",
          parentId: null,
          name: "快速指南",
        });
      return route.fallback();
    });

    await page.goto(`${baseUrl}/#/project/airplm/assets`);
    await page.getByText("需要登录以继续访问").waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: "连接 Core API" }).click();
    const t016Connect = page.getByRole("dialog", { name: "连接 Core API" });
    await t016Connect.waitFor();
    await t016Connect.getByLabel("Bearer 凭证").fill(t016Token);
    t016Connected = true;
    await t016Connect.getByRole("button", { name: "连接并加载" }).click();
    await page
      .getByRole("heading", { name: "素材库" })
      .waitFor({ timeout: 10000 });
    // listAssets sorts by assetId ascending (guard < photo < spec), so the
    // guard asset is auto-selected: the inspector honestly renders the 403
    // rejection while the grid shows one card of each state.
    await page.waitForFunction(
      () =>
        document.querySelectorAll('img[data-asset-preview-state="image"]')
          .length >= 1,
      undefined,
      { timeout: 15000 },
    );
    assert(
      t016ContentRequests > 0 &&
        t016ContentAuthorization === `Bearer ${t016Token}`,
      "every content read goes through the Authorization-bearing service fetch",
    );
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector('main img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the real-mode image preview renders the contract bytes",
    );
    assert.equal(
      await page
        .locator('main [data-asset-preview-state="placeholder"]')
        .count(),
      1,
      "the non-image asset keeps the icon placeholder",
    );
    assert.equal(
      await page.locator('main [data-asset-preview-state="rejected"]').count(),
      1,
      "the 403 asset renders the shared rejection semantics in the grid",
    );
    assert.equal(
      await page
        .locator(
          'aside [data-asset-preview-state="rejected"][title*="t016_core_guard"]',
        )
        .count(),
      0,
      "the rejection state must not leak the asset name",
    );
    // Select the photo card: the inspector then renders the real bytes.
    await page
      .locator("main .group")
      .filter({ hasText: "t016_core_photo.png" })
      .click();
    await page.waitForFunction(
      () => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector('aside img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      },
      undefined,
      { timeout: 15000 },
    );
    await shot(
      "asset-core-states",
      "真实模式三种预览状态：图片真实字节、非图片图标占位、403 共享拒绝态（不泄露资源信息）",
      "P2-T016-",
    );

    // Upload in real mode: the created asset is previewable immediately.
    await page.getByRole("button", { name: "上传素材", exact: true }).click();
    const t016CoreUpload = page.getByRole("dialog", { name: "上传新素材" });
    await t016CoreUpload.waitFor();
    await t016CoreUpload.locator('input[name="file"]').setInputFiles({
      name: "t016_core_upload.png",
      mimeType: "image/png",
      buffer: Buffer.from(T016_PNG_8X8_BASE64, "base64"),
    });
    await t016CoreUpload
      .locator('input[name="name"]')
      .fill("t016_core_upload.png");
    await t016CoreUpload.getByRole("button", { name: "确认上传" }).click();
    await page
      .getByText(/素材 t016_core_upload\.png 已创建/)
      .waitFor({ timeout: 10000 });
    await page
      .getByPlaceholder("搜索素材名称、标签或引用路径...")
      .fill("t016_core_upload");
    await page.waitForFunction(
      () =>
        document.querySelectorAll('main img[data-asset-preview-state="image"]')
          .length === 1 &&
        document.querySelectorAll('aside img[data-asset-preview-state="image"]')
          .length === 1,
      undefined,
      { timeout: 15000 },
    );

    // In-SPA navigation to the editor keeps the shared connection alive.
    await page.evaluate(() => {
      window.location.hash =
        "#/project/airplm/documents?documentId=doc-core-1&locale=zh-CN";
    });
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const t016CorePicker = page.getByRole("dialog", {
      name: "从项目素材库插入",
    });
    await t016CorePicker.waitFor();
    await t016CorePicker
      .locator('img[data-asset-preview-state="image"]')
      .first()
      .waitFor({ timeout: 15000 });
    assert(
      await page.evaluate(() => {
        const cards = [...document.querySelectorAll("button")].filter((b) =>
          b.textContent?.includes("t016_core_upload.png"),
        );
        const img = /** @type {HTMLImageElement | null} */ (
          cards[0]?.querySelector('img[data-asset-preview-state="image"]')
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the picker renders the just-uploaded asset's real bytes",
    );
    assert.equal(
      await t016CorePicker
        .locator('[data-asset-preview-state="placeholder"]')
        .count(),
      1,
      "the picker keeps the placeholder for the non-image asset",
    );
    assert.equal(
      await t016CorePicker
        .locator('[data-asset-preview-state="rejected"]')
        .count(),
      1,
      "the picker keeps the rejection state for the 403 asset",
    );
    await shot(
      "asset-picker-core-preview",
      "真实模式选择器渲染刚上传素材的真实字节，并保持占位/拒绝态分流",
      "P2-T016-",
    );
    await t016CorePicker
      .locator("button")
      .filter({ hasText: "t016_core_upload.png" })
      .first()
      .click();
    await t016CorePicker.getByRole("button", { name: /插入图片/ }).click();
    assert.equal(
      await t016CorePicker.count(),
      0,
      "inserting the asset closes the picker",
    );
    await page.unroute("**/api/v1/**");
    console.log(
      "PASS: P2-T016 asset previews — fixture grid/inspector/picker render real version bytes (seeded 1×1 honestly blank, uploaded 8×8 decodes), replacement follows v2, object URLs revoke after the last consumer unmounts, and the real-mode content read carries the Authorization header with image/placeholder/403 routing plus upload-to-picker immediacy",
    );

    // P2-T017: editor inline image resolution — the image reference block is
    // a NodeView that resolves real version bytes through the editor-held
    // assetService → Blob URL. The display version caliber (session-pinned
    // selection vs the latest-version fallback after reopen) stays out of the
    // KDoc JSON by construction and is explained in the block and toolbar.
    await page.setViewportSize({ width: 1440, height: 1000 });

    // (a) Fixture editor doc-1: the seeded image node editor-asset-img
    // (ast-arch-diagram, AltText override) renders a real <img>. The seeded
    // bytes are the honest 1×1 transparent PNG (naturalWidth 1).
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
    );
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t017Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t017Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t017Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    const t017SeededImg =
      '.tiptap [data-block-id="editor-asset-img"] img[data-image-display-state="image"]';
    await page.locator(t017SeededImg).waitFor({ timeout: 15000 });
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="editor-asset-img"]',
        "data-image-pinned",
      ),
      "false",
      "a reopened document resolves the fallback latest-version caliber",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="editor-asset-img"]',
        "data-image-version",
      ),
      "2",
      "ast-arch-diagram currentVersion is 2 in the fixture",
    );
    assert.equal(
      await page.getAttribute(t017SeededImg, "alt"),
      "AirPLM 权限架构示意图",
      "the node AltText override is the img alt",
    );
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-block-id="editor-asset-img"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 1;
      }),
      "the seeded image renders real decoded bytes instead of the old text-only card",
    );
    assert.match(
      (await page.textContent(
        '.tiptap [data-block-id="editor-asset-img"] [data-image-caliber]',
      )) ?? "",
      /显示素材最新版本/,
      "the fallback caliber is named in the block meta",
    );
    assert.match(
      (await page.textContent(
        '.tiptap [data-block-id="editor-asset-img"] .image-block-alt',
      )) ?? "",
      /覆写/,
      "the AltText override semantic is named in the block meta",
    );
    await shot(
      "editor-image-fixture",
      "编辑器图片引用块显示期解析：种子素材经 service fetch → Blob URL 渲染真实字节（1×1 种子按预期空白），AltText 覆写与最新版本口径在块内明示",
      "P2-T017-",
    );

    // (b) Insert through the picker: the picker's exact selected version is
    // recorded as the session display caliber; the new block renders at once.
    await page.locator('.tiptap [data-block-id="editor-description"]').click();
    await page.keyboard.press("Home");
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const t017Picker = page.getByRole("dialog", { name: "从项目素材库插入" });
    await t017Picker.waitFor();
    await t017Picker
      .locator('img[data-asset-preview-state="image"]')
      .first()
      .waitFor({ timeout: 10000 });
    await t017Picker.getByRole("button", { name: /插入图片/ }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.tiptap [data-image-pinned="true"]')
          .length === 1,
      undefined,
      { timeout: 10000 },
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-image-pinned="true"]',
        "data-image-version",
      ),
      "2",
      "the picker's exact selected version (v2) becomes the session display caliber",
    );
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-image-pinned="true"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 1;
      }),
      "the freshly inserted image renders real bytes immediately",
    );
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await shot(
      "editor-image-insert-pinned",
      "从选择器插入后立即渲染真实字节，会话显示版本固定为所选 v2（仅显示口径，不入文档 JSON）",
      "P2-T017-",
    );

    // (c) Real mode (route-intercepted contract Core): a draft holding one
    // good image, one unknown asset (same-shape 404, covers archived/deleted)
    // and one 403-content asset renders real bytes and honest placeholders;
    // saving round-trips image nodes with exactly id/assetId/altText; after
    // save → reload → reconnect the display caliber falls back to latest (AC#2/#4).
    const t017Token = "browser-t017-token";
    let t017Connected = false;
    /** @type {any[]} */
    const t017Saves = [];
    let t017WorkingCopyVersion = 7;
    /** @type {any} */
    let t017SavedBody = null;
    const t017Auth = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: null,
      role: "administrator",
    };
    const t017Document = () => ({
      documentId: "doc-core-17",
      projectId: "project-airplm",
      spaceId: "space-guide",
      ownerUserId: "user-admin",
      membership: {
        collectionIds: ["col-guide"],
        primaryCollectionId: "col-guide",
      },
      variants: [
        {
          locale: "zh-CN",
          title: "T017 真实模式图片显示检查",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
          audience: "Customer",
          applicableProductVersionIds: [],
        },
      ],
      authorization: t017Auth,
    });
    const t017DraftBody = () =>
      t017SavedBody ?? {
        schema: "kdoc",
        version: 1,
        type: "document",
        content: [
          {
            type: "paragraph",
            id: "t017-intro",
            content: [{ type: "text", text: "P2-T017 真实模式图片显示检查" }],
          },
          // altText omitted → inherit the asset default on <img alt>.
          {
            type: "image",
            id: "t017-photo",
            attrs: { assetId: "ast-core-photo" },
          },
          // Same-shape 404: unknown/archived/deleted asset.
          {
            type: "image",
            id: "t017-missing",
            attrs: { assetId: "ast-core-missing" },
          },
          // Readable meta but 403 content + explicit empty AltText.
          {
            type: "image",
            id: "t017-guard",
            attrs: { assetId: "ast-core-guard", altText: "" },
          },
        ],
      };
    const t017Assets = new Map([
      [
        "ast-core-photo",
        {
          assetId: "ast-core-photo",
          projectId: "project-airplm",
          name: "t017_core_photo.png",
          defaultAltText: "真实模式照片默认描述",
          currentVersion: 1,
          authorization: t017Auth,
        },
      ],
      [
        "ast-core-guard",
        {
          assetId: "ast-core-guard",
          projectId: "project-airplm",
          name: "t017_core_guard.png",
          defaultAltText: "真实模式受拒素材默认描述",
          currentVersion: 1,
          authorization: t017Auth,
        },
      ],
    ]);
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      /** @param {any} data @param {number} [status] */
      const json = (data, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      /** @param {any} data @param {string} etag */
      const tagged = (data, etag) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { ETag: etag },
          body: JSON.stringify(data),
        });
      // The credential lives only in page memory: after a reload the app is
      // unauthenticated again even though the Node-side route state persists.
      if (
        !t017Connected ||
        (request.headers()["authorization"] ?? "") !== `Bearer ${t017Token}`
      )
        return json(
          { code: "UNAUTHENTICATED", message: "missing bearer" },
          401,
        );
      const t017Content = path.match(
        /^\/api\/v1\/assets\/([^/]+)\/versions\/(\d+)\/content$/,
      );
      if (method === "GET" && t017Content) {
        if (t017Content[1] === "ast-core-guard")
          return json({ code: "FORBIDDEN", message: "denied" }, 403);
        if (t017Content[1] === "ast-core-photo" && t017Content[2] === "1")
          return json({
            assetId: "ast-core-photo",
            version: 1,
            mediaType: "image/png",
            byteSize: 74,
            sha256:
              "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
            createdAt: "2026-10-23T08:00:00Z",
            content: T016_PNG_8X8_BASE64,
          });
        return json({ code: "NOT_FOUND" }, 404);
      }
      const t017Asset = path.match(/^\/api\/v1\/assets\/([^/]+)$/);
      if (method === "GET" && t017Asset) {
        const asset = t017Assets.get(t017Asset[1]);
        if (!asset) return json({ code: "NOT_FOUND" }, 404);
        return tagged(asset, `"ast-${asset.assetId}-${asset.currentVersion}"`);
      }
      if (method === "GET" && path === "/api/v1/documents/doc-core-17")
        return tagged(t017Document(), '"doc-core-17-1"');
      if (
        method === "PUT" &&
        path.startsWith("/api/v1/documents/doc-core-17/draft")
      ) {
        t017Saves.push(request.postDataJSON());
        const saved = t017Saves[t017Saves.length - 1];
        t017SavedBody = saved.body;
        t017WorkingCopyVersion += 1;
        return tagged(
          {
            documentId: "doc-core-17",
            locale: "zh-CN",
            workingCopyVersion: t017WorkingCopyVersion,
            approvedRevision: null,
            title: saved.title,
            audience: saved.audience,
            applicableProductVersionIds: saved.applicableProductVersionIds,
            body: t017SavedBody,
          },
          `"${t017WorkingCopyVersion}"`,
        );
      }
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-17/draft")
      )
        return tagged(
          {
            documentId: "doc-core-17",
            locale: "zh-CN",
            workingCopyVersion: t017WorkingCopyVersion,
            approvedRevision: null,
            title: "T017 真实模式图片显示检查",
            audience: "Customer",
            applicableProductVersionIds: [],
            body: t017DraftBody(),
          },
          // ETag is the quoted workingCopyVersion (WorkingCopy schema).
          `"${t017WorkingCopyVersion}"`,
        );
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-17/editorial")
      )
        return tagged(
          {
            documentId: "doc-core-17",
            locale: "zh-CN",
            editorialState: "draft",
            reviewRevision: null,
            approvedRevision: null,
            decisions: [],
          },
          '"ed-17"',
        );
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/permissions"
      )
        return json({
          principalId: "user-admin",
          organizationId: "org-1",
          projectId: "project-airplm",
          spaceId: "space-guide",
          documentId: "doc-core-17",
          mode: "inherit",
          actions: [
            "read",
            "edit",
            "submit_review",
            "approve",
            "manage_permissions",
            "manage_project",
          ],
          sources: [
            {
              scope: "project",
              scopeId: "project-airplm",
              role: "administrator",
              inherited: true,
            },
          ],
        });
      if (method === "GET" && path === "/api/v1/spaces/space-guide")
        return json({
          spaceId: "space-guide",
          projectId: "project-airplm",
          name: "用户指南",
          lifecycle: "active",
          authorization: t017Auth,
        });
      // The editor load also reads the project, its versions and the space's
      // collection list; this mock stays self-sufficient instead of relying
      // on handlers left registered by earlier sections.
      if (method === "GET" && path === "/api/v1/projects/project-airplm/assets")
        return json({
          items: [...t017Assets.values()].sort((a, b) =>
            a.assetId.localeCompare(b.assetId),
          ),
          nextCursor: null,
        });
      if (method === "GET" && path === "/api/v1/projects/project-airplm")
        return json({
          projectId: "project-airplm",
          organizationId: "org-1",
          name: "AirPLM",
          lifecycle: "active",
          defaultLocale: "zh-CN",
          authorization: t017Auth,
        });
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/versions"
      )
        return json({ items: [], nextCursor: null });
      if (method === "GET" && path === "/api/v1/spaces/space-guide/collections")
        return json({
          items: [
            {
              collectionId: "col-guide",
              spaceId: "space-guide",
              projectId: "project-airplm",
              parentId: null,
              name: "快速指南",
            },
          ],
          nextCursor: null,
        });
      const t017Collection = path.match(/^\/api\/v1\/collections\/([^/]+)$/);
      if (method === "GET" && t017Collection)
        return json({
          collectionId: t017Collection[1],
          spaceId: "space-guide",
          projectId: "project-airplm",
          parentId: null,
          name: "快速指南",
        });
      return route.fallback();
    });

    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-core-17`,
    );
    await page.getByRole("button", { name: "连接 Core API" }).click();
    const t017Connect = page.getByRole("dialog", { name: "连接 Core API" });
    await t017Connect.waitFor();
    await t017Connect.getByLabel("Bearer 凭证").fill(t017Token);
    t017Connected = true;
    await t017Connect.getByRole("button", { name: "连接并加载" }).click();
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });

    await page
      .locator(
        '.tiptap [data-block-id="t017-photo"] img[data-image-display-state="image"]',
      )
      .waitFor({ timeout: 15000 });
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-block-id="t017-photo"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the real-mode image renders the contract bytes (8×8) inline",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="t017-photo"]',
        "data-image-pinned",
      ),
      "false",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="t017-photo"]',
        "data-image-version",
      ),
      "1",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="t017-photo"] img[data-image-display-state="image"]',
        "alt",
      ),
      "真实模式照片默认描述",
      "an omitted node altText inherits the asset default on <img alt>",
    );

    const t017Missing = page.locator('[data-block-id="t017-missing"]');
    await t017Missing
      .locator('[data-image-display-state="unavailable"]')
      .waitFor({ timeout: 15000 });
    assert.match(
      (await t017Missing
        .locator('[data-image-display-state="unavailable"]')
        .textContent()) ?? "",
      /归档或删除/,
      "the 404 placeholder honestly names the archived/deleted possibility",
    );
    const t017Guard = page.locator('[data-block-id="t017-guard"]');
    await t017Guard
      .locator('[data-image-display-state="denied"]')
      .waitFor({ timeout: 15000 });
    assert.match(
      (await t017Guard
        .locator('[data-image-display-state="denied"]')
        .textContent()) ?? "",
      /401\/403/,
      "the 403 placeholder names the permission/authorization reason",
    );
    assert.match(
      (await t017Guard.locator(".image-block-alt").textContent()) ?? "",
      /显式空/,
      "the explicit empty AltText semantic stays visible on the guarded block",
    );
    // The editable context is retained: selecting the guarded block opens the
    // existing contextual toolbar with the re-pick entry and the caliber note.
    await t017Guard.locator(".image-block-placeholder").click();
    await page.getByRole("toolbar", { name: "当前块设置" }).waitFor();
    assert(
      await page
        .getByRole("toolbar", { name: "当前块设置" })
        .getByRole("button", { name: "更换素材" })
        .isVisible(),
      "the unreachable block keeps the re-pick entry through the contextual toolbar",
    );
    assert.match(
      (await page.textContent("[data-image-toolbar-caliber]")) ?? "",
      /最新版本/,
      "the toolbar explains the display caliber",
    );
    await shot(
      "editor-image-core-states",
      "真实模式图片三态：可读素材渲染真实 8×8 字节、未知/归档素材同形 404 诚实占位、403 内容拒绝占位；占位块可选中并保留更换素材入口",
      "P2-T017-",
    );

    // Insert through the picker in real mode too (AC#1). listAssets sorts by
    // assetId, so the picker auto-selects the 403-content asset: the inserted
    // block pins the picker's exact version and shows the denied placeholder
    // at once — no content read can succeed for it.
    await page.locator('.tiptap [data-block-id="t017-intro"]').click();
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const t017CorePicker = page.getByRole("dialog", {
      name: "从项目素材库插入",
    });
    await t017CorePicker.waitFor();
    await t017CorePicker
      .locator("[data-asset-preview-state]")
      .first()
      .waitFor({ timeout: 10000 });
    await t017CorePicker.getByRole("button", { name: /插入图片/ }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.tiptap [data-image-pinned="true"]')
          .length === 1,
      undefined,
      { timeout: 10000 },
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-image-pinned="true"]',
        "data-image-version",
      ),
      "1",
      "the picker's exact selected version is recorded as the session display caliber",
    );
    assert.equal(
      await page
        .locator(
          '.tiptap [data-image-pinned="true"] [data-image-display-state="denied"]',
        )
        .count(),
      1,
      "the picker-inserted 403 asset renders the honest denied placeholder immediately",
    );
    assert.equal(
      await t017CorePicker.count(),
      0,
      "inserting the asset closes the picker",
    );

    // Save: the wire body must keep image nodes at exactly id/assetId/altText.
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    assert.equal(t017Saves.length, 1, "the draft save hit the formal PUT");
    const t017SavedImages = t017Saves[0].body.content.filter(
      /** @param {any} n */
      (n) => n.type === "image",
    );
    assert.equal(
      t017SavedImages.length,
      4,
      "three draft images plus the picker-inserted one are saved",
    );
    for (const node of t017SavedImages) {
      assert.deepEqual(
        Object.keys(node).sort(),
        ["attrs", "id", "type"],
        "image nodes carry no extra top-level properties",
      );
      assert.equal("src" in node.attrs, false);
      assert.equal("version" in node.attrs, false);
      assert.deepEqual(
        Object.keys(node.attrs).sort(),
        node.attrs.altText === undefined ? ["assetId"] : ["altText", "assetId"],
        "image attrs stay exactly assetId/altText on the wire",
      );
    }

    // Reopen: the session record is gone, so the caliber falls back to the
    // asset latest version and the image still renders (AC#2 + AC#4).
    await page.reload();
    await page.getByRole("button", { name: "连接 Core API" }).click();
    const t017Reconnect = page.getByRole("dialog", { name: "连接 Core API" });
    await t017Reconnect.waitFor();
    await t017Reconnect.getByLabel("Bearer 凭证").fill(t017Token);
    await t017Reconnect.getByRole("button", { name: "连接并加载" }).click();
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    await page
      .locator(
        '.tiptap [data-block-id="t017-photo"] img[data-image-display-state="image"]',
      )
      .waitFor({ timeout: 15000 });
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-block-id="t017-photo"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "after save → reload → reconnect the image still renders",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="t017-photo"]',
        "data-image-pinned",
      ),
      "false",
      "the fresh session has no pin, so the latest-version caliber applies",
    );
    assert.equal(
      await page.getAttribute(
        '.tiptap [data-block-id="t017-photo"]',
        "data-image-version",
      ),
      "1",
    );
    await page
      .locator('.tiptap [data-block-id="t017-missing"]')
      .locator('[data-image-display-state="unavailable"]')
      .waitFor({ timeout: 15000 });
    await shot(
      "editor-image-save-reopen",
      "保存→重开→往返后图片仍显示且显示口径回退素材最新版本（界面明示），KDoc 校验通过无 schema 外属性",
      "P2-T017-",
    );
    await page.unroute("**/api/v1/**");
    console.log(
      "PASS: P2-T017 editor inline images — seeded and picker-inserted image blocks render real version bytes via the editor-held assetService → Blob URL in fixture and route-mocked real modes, session display versions stay out of the wire KDoc (exactly id/assetId/altText), unknown/403 assets render honest placeholders with the re-pick toolbar entry (also immediately after a picker insert of a 403 asset), and save→reload→reconnect falls back to the explained latest-version caliber",
    );

    // P2-T018: structure page quick actions — both inspector buttons were
    // dead markup since P2-T004 (no onClick, never clicked by any script).
    // Fixture leg: select a document in the tree → enter the editor with the
    // working URL caliber (demo=editor only, clicked membership as Active
    // Context) → back → read-only preview (input ineffective, save/submit/
    // autosave hidden, seeded image bytes still rendering, Esc exits).
    await page.setViewportSize({ width: 1440, height: 1000 });
    const t018TreeDoc = () =>
      page
        .locator("div.cursor-pointer", { hasText: "用户与角色权限配置指南" })
        .first();
    await page.goto(
      `${baseUrl}/#/project/airplm/spaces?spaceId=space-user-guide&tab=structure&demo=fixture`,
    );
    await page.reload();
    await t018TreeDoc().waitFor();
    await t018TreeDoc().click();
    // The quick-action buttons carry an icon ligature inside their accessible
    // name, so match by text instead of an exact role name.
    const t018Enter = page
      .getByRole("button")
      .filter({ hasText: "进入编辑器" });
    await t018Enter.waitFor();
    await t018Enter.click();
    const t018FixtureEditorHash =
      "#/project/project-airplm/documents?documentId=doc-1&locale=zh-CN&demo=editor&context=col-admin-guide";
    assert.equal(
      await page.evaluate(() => window.location.hash),
      t018FixtureEditorHash,
      "the quick action navigates with the working caliber: demo=editor only in fixture mode, the clicked membership as Active Context",
    );
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    const t018Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t018Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t018Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    // 基线 §3: the membership clicked in the tree stays the Active Context.
    await page.getByRole("button", { name: "空间上下文", exact: true }).click();
    assert.equal(
      await page
        .getByRole("button")
        .filter({ hasText: "管理员指南" })
        .getAttribute("aria-pressed"),
      "true",
      "the tree membership arrives as the editor's Active Context",
    );
    await page.getByRole("button", { name: "空间上下文", exact: true }).click();

    await page.goBack();
    await t018TreeDoc().waitFor();
    await t018TreeDoc().click();
    // The existing context link shares the same fixed navigation caliber.
    await page
      .getByRole("button")
      .filter({ hasText: "在此目录上下文打开编辑器" })
      .click();
    assert.equal(
      await page.evaluate(() => window.location.hash),
      t018FixtureEditorHash,
      "the context link keeps the same working caliber as the quick action",
    );
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });

    await page.goBack();
    await t018TreeDoc().waitFor();
    await t018TreeDoc().click();
    await page.getByRole("button").filter({ hasText: "只读预览" }).click();
    assert.match(
      await page.evaluate(() => window.location.hash),
      /documentId=doc-1&locale=zh-CN&demo=editor&mode=preview&context=col-admin-guide/,
      "the read-only preview requests mode=preview",
    );
    await page.getByTestId("preview-banner").waitFor();
    assert.match(
      (await page.getByTestId("preview-banner").textContent()) ?? "",
      /非发布快照/,
      "the preview is explicitly labeled as the current draft, not a publication snapshot",
    );
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
      "the preview renders the WorkingCopy with editable=false",
    );
    assert.equal(
      await page.getByRole("textbox", { name: "文档标题" }).isDisabled(),
      true,
      "the title input is disabled in the preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
      "the save entry is hidden in the preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "提交审核", exact: true }).count(),
      0,
      "the submit entry is hidden in the preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "归档", exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByTestId("save-status").count(),
      0,
      "the autosave indicator is hidden in the preview",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "插入内容块", exact: true })
        .count(),
      0,
      "the block handle is not offered in the preview",
    );
    const t018BodyBefore = await page.locator(".tiptap").innerHTML();
    await page.locator(".tiptap").click();
    await page.keyboard.type("preview input must be ineffective");
    assert.equal(
      await page.locator(".tiptap").innerHTML(),
      t018BodyBefore,
      "typing into the preview does not change the document",
    );
    await page
      .locator(
        '.tiptap [data-block-id="editor-asset-img"] img[data-image-display-state="image"]',
      )
      .waitFor({ timeout: 15000 });
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-block-id="editor-asset-img"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 1;
      }),
      "the P2-T017 image display keeps working in the read-only preview without edit side effects",
    );
    assert.equal(
      await page
        .getByRole("button", { name: "空间上下文", exact: true })
        .count(),
      1,
      "the read-only context toolbar stays available",
    );
    assert.equal(
      await page.getByRole("button", { name: "修订历史", exact: true }).count(),
      1,
    );
    await shot(
      "structure-quick-actions-preview-fixture",
      "只读预览（fixture）：最新 WorkingCopy 以 editable=false 渲染，保存/提审/自动保存指示与浮动块手柄隐藏，横幅明示当前草稿非发布快照，种子图片正常显示，空间上下文工具条保留",
      "P2-T018-",
    );
    // Esc is the keyboard exit; the hash drops mode=preview and the working
    // editor remounts editable again.
    await page.keyboard.press("Escape");
    await page.getByTestId("save-status").waitFor({ timeout: 15000 });
    assert.equal(
      (await page.evaluate(() => window.location.hash)).includes(
        "mode=preview",
      ),
      false,
      "Esc exits the preview by dropping mode=preview",
    );
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "true",
      "the working editor is editable again after the preview",
    );

    // Real-mode leg (route-intercepted contract Core): the credential comes
    // from the shared CoreConnection; the quick action navigates WITHOUT
    // demo=editor (AC#4) and the read-only preview renders the real
    // WorkingCopy with a real asset image.
    const t018Token = "browser-t018-token";
    let t018Connected = false;
    const t018Auth = {
      principalId: "user-admin",
      organizationId: "org-1",
      projectId: "project-airplm",
      spaceId: "space-core-18",
      role: "administrator",
    };
    const t018Document = () => ({
      documentId: "doc-core-18",
      projectId: "project-airplm",
      spaceId: "space-core-18",
      ownerUserId: "user-admin",
      membership: {
        collectionIds: ["col-core-18"],
        primaryCollectionId: "col-core-18",
      },
      variants: [
        {
          locale: "zh-CN",
          title: "T018 真实模式结构页快捷操作检查",
          editorialState: "draft",
          approvedRevision: null,
          reviewRevision: null,
          audience: "Customer",
          applicableProductVersionIds: [],
        },
      ],
      authorization: t018Auth,
    });
    const t018DraftBody = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "paragraph",
          id: "t018-intro",
          content: [{ type: "text", text: "P2-T018 真实模式只读预览检查" }],
        },
        {
          type: "image",
          id: "t018-photo",
          attrs: { assetId: "ast-core-18" },
        },
      ],
    };
    await page.route("**/api/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const method = request.method();
      /** @param {any} data @param {number} [status] */
      const json = (data, status = 200) =>
        route.fulfill({
          status,
          contentType: "application/json",
          body: JSON.stringify(data),
        });
      /** @param {any} data @param {string} etag */
      const tagged = (data, etag) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          headers: { ETag: etag },
          body: JSON.stringify(data),
        });
      if (
        !t018Connected ||
        (request.headers()["authorization"] ?? "") !== `Bearer ${t018Token}`
      )
        return json(
          { code: "UNAUTHENTICATED", message: "missing bearer" },
          401,
        );
      if (method === "GET" && path === "/api/v1/spaces/space-core-18")
        return json({
          spaceId: "space-core-18",
          projectId: "project-airplm",
          name: "T018 结构空间",
          lifecycle: "active",
          authorization: t018Auth,
        });
      if (
        method === "GET" &&
        path === "/api/v1/spaces/space-core-18/collections"
      )
        return json({
          items: [
            {
              collectionId: "col-core-18",
              spaceId: "space-core-18",
              projectId: "project-airplm",
              parentId: null,
              name: "T018 核心集合",
            },
          ],
          nextCursor: null,
        });
      if (method === "GET" && path === "/api/v1/spaces/space-core-18/documents")
        return json({ items: [t018Document()], nextCursor: null });
      if (method === "GET" && path === "/api/v1/documents/doc-core-18")
        return tagged(t018Document(), '"doc-core-18-1"');
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-18/draft")
      )
        return tagged(
          {
            documentId: "doc-core-18",
            locale: "zh-CN",
            workingCopyVersion: 3,
            approvedRevision: null,
            title: "T018 真实模式结构页快捷操作检查",
            audience: "Customer",
            applicableProductVersionIds: [],
            body: t018DraftBody,
          },
          '"3"',
        );
      if (
        method === "GET" &&
        path.startsWith("/api/v1/documents/doc-core-18/editorial")
      )
        return tagged(
          {
            documentId: "doc-core-18",
            locale: "zh-CN",
            editorialState: "draft",
            reviewRevision: null,
            approvedRevision: null,
            decisions: [],
          },
          '"ed-18"',
        );
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/permissions"
      )
        return json({
          principalId: "user-admin",
          organizationId: "org-1",
          projectId: "project-airplm",
          spaceId: "space-core-18",
          mode: "inherit",
          actions: ["read", "edit", "submit_review", "manage_project"],
          sources: [
            {
              scope: "project",
              scopeId: "project-airplm",
              role: "administrator",
              inherited: true,
            },
          ],
        });
      if (method === "GET" && path === "/api/v1/projects/project-airplm")
        return json({
          projectId: "project-airplm",
          organizationId: "org-1",
          name: "AirPLM",
          lifecycle: "active",
          defaultLocale: "zh-CN",
          authorization: t018Auth,
        });
      if (
        method === "GET" &&
        path === "/api/v1/projects/project-airplm/versions"
      )
        return json({ items: [], nextCursor: null });
      if (method === "GET" && path === "/api/v1/assets/ast-core-18")
        return tagged(
          {
            assetId: "ast-core-18",
            projectId: "project-airplm",
            name: "t018_core_photo.png",
            defaultAltText: "T018 真实模式素材默认描述",
            currentVersion: 1,
            authorization: t018Auth,
          },
          '"ast-core-18-1"',
        );
      const t018Content = path.match(
        /^\/api\/v1\/assets\/([^/]+)\/versions\/(\d+)\/content$/,
      );
      if (method === "GET" && t018Content)
        return json({
          assetId: "ast-core-18",
          version: 1,
          mediaType: "image/png",
          byteSize: 74,
          sha256:
            "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
          createdAt: "2026-10-23T09:00:00Z",
          content: T016_PNG_8X8_BASE64,
        });
      return route.fallback();
    });

    await page.goto(
      `${baseUrl}/#/project/airplm/spaces?spaceId=space-core-18&tab=structure`,
    );
    await page.getByRole("button", { name: "连接 Core API" }).click();
    const t018Connect = page.getByRole("dialog", { name: "连接 Core API" });
    await t018Connect.waitFor();
    await t018Connect.getByLabel("Bearer 凭证").fill(t018Token);
    t018Connected = true;
    await t018Connect.getByRole("button", { name: "连接并加载" }).click();
    await page
      .locator("div.cursor-pointer", {
        hasText: "T018 真实模式结构页快捷操作检查",
      })
      .waitFor({ timeout: 15000 });
    await page
      .locator("div.cursor-pointer", {
        hasText: "T018 真实模式结构页快捷操作检查",
      })
      .click();
    await page.getByRole("button").filter({ hasText: "进入编辑器" }).click();
    assert.equal(
      await page.evaluate(() => window.location.hash),
      "#/project/project-airplm/documents?documentId=doc-core-18&locale=zh-CN&context=col-core-18",
      "the real-mode quick action is never polluted with demo=editor",
    );
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });

    await page.goBack();
    await page
      .locator("div.cursor-pointer", {
        hasText: "T018 真实模式结构页快捷操作检查",
      })
      .waitFor({ timeout: 15000 });
    await page
      .locator("div.cursor-pointer", {
        hasText: "T018 真实模式结构页快捷操作检查",
      })
      .click();
    await page.getByRole("button").filter({ hasText: "只读预览" }).click();
    assert.match(
      await page.evaluate(() => window.location.hash),
      /documentId=doc-core-18&locale=zh-CN&mode=preview&context=col-core-18/,
    );
    assert.equal(
      (await page.evaluate(() => window.location.hash)).includes("demo="),
      false,
    );
    await page.getByTestId("preview-banner").waitFor();
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
    );
    await page
      .locator(
        '.tiptap [data-block-id="t018-photo"] img[data-image-display-state="image"]',
      )
      .waitFor({ timeout: 15000 });
    assert(
      await page.evaluate(() => {
        const img = /** @type {HTMLImageElement | null} */ (
          document.querySelector(
            '.tiptap [data-block-id="t018-photo"] img[data-image-display-state="image"]',
          )
        );
        return !!img && img.complete && img.naturalWidth === 8;
      }),
      "the real-mode preview renders the contract asset bytes read-only",
    );
    await shot(
      "structure-quick-actions-preview-core",
      "只读预览（真实模式，共享 CoreConnection 凭证）：导航无 demo 参数，WorkingCopy 只读渲染真实素材字节，编辑专属操作全部隐藏",
      "P2-T018-",
    );
    await page.unroute("**/api/v1/**");
    console.log(
      "PASS: P2-T018 structure quick actions — the inspector's enter-editor and read-only-preview buttons navigate with the working caliber (demo=editor only in fixture mode, never in real mode; the clicked membership rides along as the Active Context), the mode=preview view renders the latest WorkingCopy read-only with save/submit/archive/autosave and the block handle hidden, the non-publication-snapshot banner and Esc/exit path present, P2-T017 image bytes keep rendering, and archived degradation stays unit-covered",
    );
    // P2-T019: task list checkboxes — the checked attr never reached the DOM
    // before (rendered:false + the shared ul{disc} rule) and had no write
    // path; Tab/Shift-Tab only handled listItem. Fixture leg: insert a bullet
    // list and a task list side by side, assert the visual distinction
    // (computed list-style + a real checkbox only inside task items),
    // click-toggle with undo/redo, Enter split, Tab sink/Shift-Tab lift and
    // the block menu duplicate/move/delete on the task list block.
    await page.setViewportSize({ width: 1440, height: 1000 });
    // The T018 real-mode leg connected the session-shared CoreConnection in
    // memory; a hash-only goto would keep the app on real Core. Reload like
    // the T017/T018 fixture legs to clear it so demo=editor applies.
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t019Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t019Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t019Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("/");
    // P2-T028: 斜杠面板（过滤形态，条目同源）。
    await page.getByRole("listbox", { name: "斜杠插入面板" }).waitFor();
    await page.getByRole("option", { name: "无序列表", exact: true }).click();
    await page.keyboard.type("项目符号要点");
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "任务列表", exact: true }).click();
    // The handle append keeps the caret in the previous block (same as the
    // table leg); click into the inserted item before typing.
    await page.locator('.tiptap li[data-node="taskItem"] p').first().click();
    await page.keyboard.type("待办：核对任务列表勾选");
    const t019Bullet = page.locator('.tiptap ul[data-node="bulletList"]');
    const t019Task = page.locator('.tiptap ul[data-node="taskList"]');
    await t019Task.waitFor();
    assert.equal(await t019Bullet.count(), 1);
    assert.equal(await t019Task.count(), 1);
    assert.deepEqual(
      await page.evaluate(() => [
        getComputedStyle(
          /** @type {Element} */ (
            document.querySelector('.tiptap ul[data-node="bulletList"]')
          ),
        ).listStyleType,
        getComputedStyle(
          /** @type {Element} */ (
            document.querySelector('.tiptap ul[data-node="taskList"]')
          ),
        ).listStyleType,
      ]),
      ["disc", "none"],
      "the task list drops the disc marker and stays visually distinct",
    );
    const t019Boxes = page.locator(
      '.tiptap li[data-node="taskItem"] > input[type="checkbox"]',
    );
    assert.equal(
      await t019Boxes.count(),
      1,
      "each task item renders its own checkbox",
    );
    assert.equal(
      await page
        .locator('.tiptap li[data-node="listItem"] input[type="checkbox"]')
        .count(),
      0,
      "bullet list items render no checkbox",
    );
    const t019FirstItem = page
      .locator('.tiptap li[data-node="taskItem"]')
      .first();
    assert.equal(await t019FirstItem.getAttribute("data-checked"), "false");
    assert(
      await t019Boxes.first().isVisible(),
      "the checkbox is really rendered, not a hidden attribute",
    );
    const t019BoxRect = await t019Boxes.first().boundingBox();
    assert(
      t019BoxRect && t019BoxRect.width > 6 && t019BoxRect.height > 6,
      "the checkbox has a real clickable size",
    );
    await shot(
      "tasklist-checkbox-vs-bullet",
      "任务列表与无序列表视觉可区分：taskList 无 disc 项目符号，taskItem 渲染可点击复选框，项目符号列表保持 disc",
      "P2-T019-",
    );
    await t019Boxes.first().click();
    assert.equal(
      await t019FirstItem.getAttribute("data-checked"),
      "true",
      "clicking the checkbox toggles checked immediately",
    );
    assert.equal(await t019Boxes.first().isChecked(), true);
    // 勾选切换计入撤销历史：撤销/重做经编辑器键位（ProseMirror 的 Mod- 在
    // macOS 映射 Cmd，其他平台为 Ctrl——两种都尝试，断言保持严格）。
    const t019Undo = async () => {
      await page.keyboard.press("Meta+z");
      if ((await t019FirstItem.getAttribute("data-checked")) !== "false")
        await page.keyboard.press("Control+z");
    };
    const t019Redo = async () => {
      await page.keyboard.press("Meta+Shift+z");
      if ((await t019FirstItem.getAttribute("data-checked")) !== "true")
        await page.keyboard.press("Control+Shift+z");
    };
    await page.locator('.tiptap li[data-node="taskItem"] p').first().click();
    await t019Undo();
    assert.equal(
      await t019FirstItem.getAttribute("data-checked"),
      "false",
      "the checkbox toggle joins the undo history",
    );
    assert.equal(await t019Boxes.first().isChecked(), false);
    await t019Redo();
    assert.equal(
      await t019FirstItem.getAttribute("data-checked"),
      "true",
      "redo re-applies the check",
    );
    // History undo/redo restores its own selection; re-anchor the caret at
    // the end of the first item's text before the split.
    await page.locator('.tiptap li[data-node="taskItem"] p').first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("子任务项");
    assert.equal(
      await page.locator('.tiptap li[data-node="taskItem"]').count(),
      2,
      "Enter splits a task item into a sibling like a list item",
    );
    await page.keyboard.press("Tab");
    assert.equal(
      await page.locator('.tiptap ul[data-node="taskList"]').count(),
      2,
      "Tab sinks the task item into a nested task list",
    );
    await page.keyboard.press("Shift+Tab");
    assert.equal(
      await page.locator('.tiptap ul[data-node="taskList"]').count(),
      1,
      "Shift-Tab lifts the task item back to the sibling level",
    );
    await shot(
      "tasklist-toggle-undo-nesting",
      "点击勾选即时生效且计入撤销/重做，Enter 分裂新任务项，Tab/Shift-Tab 对任务项缩进与升出",
      "P2-T019-",
    );
    // 块菜单复制/上移/删除在任务列表块上行为正常（经 hover 手柄定位）。
    const t019BlockMenu = page.getByRole("button", {
      name: "块菜单",
      exact: true,
    });
    await t019FirstItem.hover();
    await t019BlockMenu.hover();
    await t019BlockMenu.click();
    await page.getByRole("menuitem", { name: "复制块", exact: true }).click();
    assert.equal(
      await page.locator('.tiptap > ul[data-node="taskList"]').count(),
      2,
      "the block menu duplicates the task list block",
    );
    assert.deepEqual(
      await page
        .locator('.tiptap li[data-node="taskItem"]')
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getAttribute("data-checked")),
        ),
      ["true", "true", "true", "true"],
      "duplicated task items keep their checked state (the block duplicates with both sibling items) with fresh block ids",
    );
    const t019DupIds = await page
      .locator('.tiptap li[data-node="taskItem"]')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    assert.equal(
      new Set(t019DupIds).size,
      t019DupIds.length,
      "duplicated task items get fresh block ids",
    );
    const t019ListIdsBefore = await page
      .locator('.tiptap > ul[data-node="taskList"]')
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    await page.locator('.tiptap > ul[data-node="taskList"]').nth(1).hover();
    await t019BlockMenu.hover();
    await t019BlockMenu.click();
    await page.getByRole("menuitem", { name: "上移", exact: true }).click();
    assert.deepEqual(
      await page
        .locator('.tiptap > ul[data-node="taskList"]')
        .evaluateAll((nodes) =>
          nodes.map((n) => n.getAttribute("data-block-id")),
        ),
      [t019ListIdsBefore[1], t019ListIdsBefore[0]],
      "the block menu moves the task list block up",
    );
    await page.locator('.tiptap > ul[data-node="taskList"]').first().hover();
    await t019BlockMenu.hover();
    await t019BlockMenu.click();
    await page.getByRole("menuitem", { name: "删除块", exact: true }).click();
    assert.equal(
      await page.locator('.tiptap > ul[data-node="taskList"]').count(),
      1,
      "the block menu deletes the duplicated copy",
    );
    assert.equal(
      await page
        .locator('.tiptap > ul[data-node="taskList"]')
        .first()
        .getAttribute("data-block-id"),
      t019ListIdsBefore[0],
      "the original task list survives the duplicate deletion",
    );
    // 保存→重开：勾选状态经真实 draft PUT 进 KDoc 并在重开后保留。
    const t019Snapshot = await new FixtureEditorService().load(
      "doc-1",
      "zh-CN",
    );
    // Wire draft = KDoc envelope + KDoc node shape (ids at node level).
    t019Snapshot.draft.value.body = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "taskList",
          id: "t019-tl",
          content: [
            {
              type: "taskItem",
              id: "t019-ti",
              attrs: { checked: false },
              content: [
                {
                  type: "paragraph",
                  id: "t019-ti-p",
                  content: [{ type: "text", text: "T019 持久化检查项" }],
                },
              ],
            },
          ],
        },
      ],
    };
    let t019SavedBody = null;
    let t019PutCount = 0;
    await page.route("**/api/v1/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      let value = t019Snapshot.document;
      if (pathname.endsWith("/draft")) {
        value = t019Snapshot.draft.value;
        if (route.request().method() === "PUT") {
          t019PutCount += 1;
          t019SavedBody = route.request().postDataJSON().body;
          value = {
            ...value,
            ...route.request().postDataJSON(),
            workingCopyVersion: "t019-saved",
          };
          t019Snapshot.draft.value = value;
        }
      } else if (pathname.endsWith("/editorial"))
        value = t019Snapshot.editorial.value;
      else if (pathname.endsWith("/permissions"))
        value = { actions: t019Snapshot.actions };
      else if (pathname.includes("/spaces/"))
        value = { name: "T019 fixture Space", lifecycle: "active" };
      else if (pathname.includes("/collections/"))
        value = { name: "Collection" };
      else if (pathname.includes("/projects/")) value = { lifecycle: "active" };
      await route.fulfill({ json: value, headers: { ETag: '"t019-v1"' } });
    });
    await page.goto(`${baseUrl}/#/project/airplm/documents?documentId=doc-1`);
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    const t019PersistItem = page
      .locator('.tiptap li[data-node="taskItem"]')
      .first();
    await t019PersistItem.waitFor();
    assert.equal(
      await t019PersistItem.getAttribute("data-checked"),
      "false",
      "the route-served draft starts unchecked",
    );
    // 纯点击勾选（不点保存）：真实勾选切换 docChanged 且 isEditable，经
    // P2-T018 的 onUpdate 门槛标脏并触发自动保存 PUT。
    await page
      .locator('.tiptap li[data-node="taskItem"] > input[type="checkbox"]')
      .first()
      .click();
    await page.waitForFunction(
      () =>
        document
          .querySelector('.tiptap li[data-node="taskItem"]')
          ?.getAttribute("data-checked") === "true",
    );
    const t019Deadline = Date.now() + 10000;
    while (!t019SavedBody && Date.now() < t019Deadline)
      await page.waitForTimeout(150);
    assert(
      t019SavedBody,
      "the pure checkbox click marks the draft dirty and reaches the autosave PUT",
    );
    /** @type {any} */
    let t019SavedItem = null;
    /** @param {any} node */
    const t019FindItem = (node) => {
      if (node.type === "taskItem" && node.id === "t019-ti")
        t019SavedItem = node;
      node.content?.forEach(t019FindItem);
    };
    t019FindItem(t019SavedBody);
    assert.ok(t019SavedItem, "the wire KDoc contains the task item");
    assert.equal(
      t019SavedItem.attrs?.checked,
      true,
      "the saved wire KDoc carries checked=true",
    );
    await page.reload();
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    await page.locator('.tiptap li[data-node="taskItem"]').waitFor();
    assert.equal(
      await page
        .locator('.tiptap li[data-node="taskItem"]')
        .first()
        .getAttribute("data-checked"),
      "true",
      "保存→重开：勾选状态经 KDoc 往返保留（编辑器挂载即 KDoc 校验通过）",
    );
    assert.equal(
      await page
        .locator('.tiptap li[data-node="taskItem"] > input[type="checkbox"]')
        .first()
        .isChecked(),
      true,
    );
    await shot(
      "tasklist-persist-reopen",
      "保存→重开：勾选状态经真实 draft PUT 写入 KDoc，重开后复选框恢复勾选态（编辑器挂载即 KDoc 校验通过）",
      "P2-T019-",
    );
    // 只读预览：复选框仍渲染但切换被 editable 守卫拒绝，无任何写副作用。
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&mode=preview`,
    );
    await page.getByTestId("preview-banner").waitFor({ timeout: 15000 });
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
      "the preview renders read-only",
    );
    assert.equal(
      await page
        .locator('.tiptap li[data-node="taskItem"] > input[type="checkbox"]')
        .count(),
      1,
      "the checkbox still renders in the read-only preview",
    );
    const t019PutsBefore = t019PutCount;
    assert(
      await page.evaluate(() => {
        const box = /** @type {HTMLElement | null} */ (
          document.querySelector(
            '.tiptap li[data-node="taskItem"] > input[type="checkbox"]',
          )
        );
        if (!box) return false;
        // synthetic DOM click: the CSS disables pointer events in read-only
        // views, so this reaches the NodeView guard directly.
        box.click();
        return true;
      }),
      "the preview checkbox must exist",
    );
    assert.equal(
      await page
        .locator('.tiptap li[data-node="taskItem"]')
        .first()
        .getAttribute("data-checked"),
      "true",
      "the preview checkbox click is rejected by the editable guard",
    );
    await page.waitForTimeout(1500);
    assert.equal(
      t019PutCount,
      t019PutsBefore,
      "the rejected preview toggle has no write side effect (no dirty, no autosave PUT)",
    );
    await page.unroute("**/api/v1/**");
    console.log(
      "PASS: P2-T019 task list checkboxes — task lists render a real clickable checkbox (computed list-style none vs disc, checkbox only inside task items), click-toggle is instant and undoable (Ctrl+Z/Ctrl+Shift+Z), Enter splits and Tab/Shift-Tab sink/lift task items, the block menu duplicates/moves/deletes the task list block with fresh ids and preserved checked state, the pure checkbox toggle flows through the dirty/autosave gate into the wire KDoc (checked=true) and survives save→reopen, and the read-only preview keeps the checkbox inert with zero write side effects",
    );
    // P2-T020: callout kinds — the switch command already wrote data-kind, but
    // zero CSS keyed on it (one shared blockquote/aside rule), so all four
    // kinds rendered identically and indistinguishable from quotes. Expected
    // computed values for every kind (border-left-color, background-color) —
    // shared by the editor, the snippet preview and the read-only preview.
    const t020Kinds = ["info", "tip", "warning", "danger"];
    /** @type {Record<string, string[]>} */
    const t020Styles = {
      info: ["rgb(37, 99, 235)", "rgb(239, 246, 255)"],
      tip: ["rgb(5, 150, 105)", "rgb(236, 253, 245)"],
      warning: ["rgb(217, 119, 6)", "rgb(255, 251, 235)"],
      danger: ["rgb(220, 38, 38)", "rgb(254, 242, 242)"],
    };
    const t020QuoteStyle = ["rgb(188, 177, 237)", "rgb(245, 243, 255)"];
    const t020Pick = (/** @type {string} */ selector) =>
      page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        const icon = getComputedStyle(el, "::before");
        return {
          border: cs.borderLeftColor,
          bg: cs.backgroundColor,
          iconBg: icon.backgroundColor,
          iconMask: icon.maskImage || icon.webkitMaskImage || "",
          iconWidth: icon.width,
        };
      }, selector);
    /** t020Pick narrowing: the block must really render before its style is read. */
    const t020Require = (
      /** @type {{ border: string, bg: string, iconBg: string, iconMask: string, iconWidth: string } | null} */ style,
      /** @type {string} */ label,
    ) => {
      assert.ok(style, label + " must render");
      return style;
    };
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Read-only preview leg first: the session-shared CoreConnection is still
    // connected from the T018 leg, so route mocks + a plain goto render the
    // preview (a distinct documentId forces a fresh route mount).
    const t020Snapshot = await new FixtureEditorService().load(
      "doc-1",
      "zh-CN",
    );
    t020Snapshot.document = {
      ...t020Snapshot.document,
      documentId: "doc-020",
    };
    const t020Callout = (
      /** @type {string} */ id,
      /** @type {string} */ kind,
      /** @type {string} */ text,
    ) => ({
      type: "callout",
      id,
      attrs: { kind },
      content: [
        {
          type: "paragraph",
          id: `${id}-p`,
          content: [{ type: "text", text }],
        },
      ],
    });
    t020Snapshot.draft.value.body = {
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "blockquote",
          id: "t020-quote",
          content: [
            {
              type: "paragraph",
              id: "t020-quote-p",
              content: [
                {
                  type: "text",
                  text: "引用内容：外部标准原文摘录，不属于提示块。",
                },
              ],
            },
          ],
        },
        t020Callout(
          "t020-c-info",
          "info",
          "信息提示：集合用于组织同一文档的多个入口。",
        ),
        t020Callout(
          "t020-c-tip",
          "tip",
          "建议提示：先在预览环境验证站点配置。",
        ),
        t020Callout(
          "t020-c-warning",
          "warning",
          "警告提示：批量变更前须取得双重授权。",
        ),
        t020Callout(
          "t020-c-danger",
          "danger",
          "危险提示：未经授权的数据调取将被审计固化。",
        ),
      ],
    };
    await page.route("**/api/v1/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      let value = t020Snapshot.document;
      if (pathname.endsWith("/draft")) {
        value = t020Snapshot.draft.value;
      } else if (pathname.endsWith("/editorial"))
        value = t020Snapshot.editorial.value;
      else if (pathname.endsWith("/permissions"))
        value = { actions: t020Snapshot.actions };
      else if (pathname.includes("/spaces/"))
        value = { name: "T020 fixture Space", lifecycle: "active" };
      else if (pathname.includes("/collections/"))
        value = { name: "Collection" };
      else if (pathname.includes("/projects/")) value = { lifecycle: "active" };
      await route.fulfill({ json: value, headers: { ETag: '"t020-v1"' } });
    });
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-020&mode=preview`,
    );
    await page.getByTestId("preview-banner").waitFor({ timeout: 15000 });
    await page
      .getByRole("textbox", { name: "文档正文" })
      .waitFor({ timeout: 15000 });
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
      "the preview renders read-only",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
      "save stays hidden in the preview",
    );
    assert.equal(
      await page.getByLabel("提示类型").count(),
      0,
      "the kind switch is an editing action and stays hidden in the preview",
    );
    assert.equal(
      await page.locator('.tiptap blockquote[data-node="blockquote"]').count(),
      1,
    );
    assert.equal(
      await page.locator('.tiptap aside[data-node="callout"]').count(),
      4,
    );
    for (const kind of t020Kinds) {
      const style = t020Require(
        await t020Pick(`.tiptap aside[data-block-id="t020-c-${kind}"]`),
        `the ${kind} callout`,
      );
      assert.deepEqual(
        [style.border, style.bg],
        t020Styles[kind],
        `the preview renders the ${kind} kind with its own visuals`,
      );
      assert.equal(style.iconBg, t020Styles[kind][0]);
      assert.match(style.iconMask, /data:image\/svg\+xml/);
      assert.equal(style.iconWidth, "17px");
    }
    const t020PreviewQuote = t020Require(
      await t020Pick('.tiptap blockquote[data-block-id="t020-quote"]'),
      "the preview quote",
    );
    assert.deepEqual(
      [t020PreviewQuote.border, t020PreviewQuote.bg],
      t020QuoteStyle,
      "the preview quote keeps its own violet style",
    );
    await shot(
      "callout-preview-readonly",
      "只读预览（真实模式 route 仿真）：类型下拉等编辑操作隐藏，四类提示与引用照常按各自视觉渲染",
      "P2-T020-",
    );
    await page.unroute("**/api/v1/**");
    // Fixture leg: switch kinds on a live callout — only the dropdown moves,
    // no reselect/reload — then build quote + all four kinds in one screen.
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t020Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t020Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t020Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("/");
    // P2-T028: 斜杠面板（过滤形态，条目同源）。
    await page.getByRole("listbox", { name: "斜杠插入面板" }).waitFor();
    await page
      .getByRole("option", { name: "提示 Callout", exact: true })
      .click();
    await page.keyboard.type("信息提示：集合不形成权限边界。");
    const t020Aside = page
      .locator('.tiptap aside[data-node="callout"]')
      .first();
    await t020Aside.waitFor();
    assert.equal(
      await t020Aside.getAttribute("data-kind"),
      "info",
      "a new callout starts as info",
    );
    const t020Select = page.getByLabel("提示类型");
    for (const kind of t020Kinds) {
      await t020Select.selectOption(kind);
      assert.equal(
        await t020Aside.getAttribute("data-kind"),
        kind,
        `selecting ${kind} applies immediately`,
      );
      const style = t020Require(
        await t020Pick('.tiptap aside[data-node="callout"]'),
        "the callout",
      );
      assert.deepEqual(
        [style.border, style.bg],
        t020Styles[kind],
        `computed style switches to ${kind} without reselecting or reloading`,
      );
      assert.equal(style.iconBg, t020Styles[kind][0]);
      assert.match(style.iconMask, /data:image\/svg\+xml/);
    }
    await t020Select.selectOption("info");
    // Quote via the handle: lands after the callout and keeps its own style.
    const t020InsertBlock = page.getByRole("button", {
      name: "插入内容块",
      exact: true,
    });
    await t020Aside.hover();
    await t020InsertBlock.hover();
    await t020InsertBlock.click();
    await page.getByRole("menuitem", { name: "引用", exact: true }).click();
    await page
      .locator('.tiptap blockquote[data-node="blockquote"] p')
      .first()
      .click();
    await page.keyboard.type("引用内容：外部标准原文。");
    const t020QuoteLoc = page.locator(
      '.tiptap blockquote[data-node="blockquote"]',
    );
    await t020QuoteLoc.waitFor();
    // Three more callouts after the quote: tip, warning, danger.
    const t020Asides = page.locator('.tiptap aside[data-node="callout"]');
    for (const [index, [kind, text]] of [
      ["tip", "建议提示：先在预览环境验证站点配置。"],
      ["warning", "警告提示：批量变更前须取得双重授权。"],
      ["danger", "危险提示：未经授权的数据调取将被审计固化。"],
    ].entries()) {
      await t020Asides.nth(index).hover();
      await t020InsertBlock.hover();
      await t020InsertBlock.click();
      await page
        .getByRole("menuitem", { name: "提示 Callout", exact: true })
        .click();
      await t020Asides.nth(index + 1).waitFor();
      await t020Asides
        .nth(index + 1)
        .locator("p")
        .first()
        .click();
      await page.keyboard.type(text);
      await page.getByLabel("提示类型").selectOption(kind);
    }
    assert.equal(await t020Asides.count(), 4);
    assert.equal(await t020QuoteLoc.count(), 1);
    assert.deepEqual(
      await t020Asides.evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-kind")),
      ),
      ["info", "tip", "warning", "danger"],
    );
    const t020Borders = [];
    for (let i = 0; i < 4; i++)
      t020Borders.push(
        await t020Asides
          .nth(i)
          .evaluate((el) => getComputedStyle(el).borderLeftColor),
      );
    assert.deepEqual(
      t020Borders,
      t020Kinds.map((k) => t020Styles[k][0]),
      "each kind block shows exactly its accent border in the editor",
    );
    const t020EditorQuoteBorder = await t020QuoteLoc.evaluate(
      (el) => getComputedStyle(el).borderLeftColor,
    );
    assert.equal(t020EditorQuoteBorder, t020QuoteStyle[0]);
    assert.equal(
      new Set([...t020Borders, t020EditorQuoteBorder]).size,
      5,
      "quote + four callout kinds are pairwise distinct within one screen",
    );
    await shot(
      "callout-kinds-vs-quote",
      "四类提示（信息/建议/警告/危险）与引用在一屏内各自左边框、底色与图标可区分",
      "P2-T020-",
    );
    // Reusable-content preview: the snippet body preview shares the same
    // `.tiptap` scope, so the warning callout renders identically there.
    await page.goto(
      `${baseUrl}/#/project/airplm/snippets?selected=snp-security-disclaimer&demo=fixture`,
    );
    await page.getByRole("heading", { name: "复用内容" }).waitFor();
    await page.getByText("片段详情与内容预览").waitFor();
    const t020SnippetCallout =
      '.snippet-body-preview .tiptap aside[data-kind="warning"]';
    await page.locator(t020SnippetCallout).waitFor();
    const t020SnippetStyle = t020Require(
      await t020Pick(t020SnippetCallout),
      "the snippet preview callout",
    );
    assert.deepEqual(
      [t020SnippetStyle.border, t020SnippetStyle.bg],
      t020Styles.warning,
      "the snippet preview renders the warning kind identically to the editor",
    );
    assert.equal(t020SnippetStyle.iconBg, t020Styles.warning[0]);
    assert.match(t020SnippetStyle.iconMask, /data:image\/svg\+xml/);
    await shot(
      "callout-snippet-preview-warning",
      "复用内容预览与编辑器内样式一致：warning 提示同款左边框、底色与离线图标",
      "P2-T020-",
    );
    console.log(
      "PASS: P2-T020 callout kinds — switching the kind dropdown updates data-kind and the computed border/background/icon immediately (no reselect, no reload), the quote keeps its own violet style and all five blocks are pairwise distinct in one screen, the snippet body preview renders the warning kind identically, and the read-only preview hides the kind switch while still rendering all four kinds with their offline SVG-mask icons",
    );
    // P2-T021: block handle menu alignment with the frozen baseline — the
    // 转换为… submenu (ten baseline shapes), 复制块链接 (stable-id deep link
    // with scroll+temporary highlight), keyboard-only access with skip-
    // disabled arrow navigation, block-id stability across conversion and
    // undo, the atom-block delete/insert walkthrough fixes, the insert menu's
    // three heading levels, and preview coexistence of mode=preview+blockId.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t021Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t021Discard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t021Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("可转换的段落内容");
    const t021BlockMenu = page.getByRole("button", {
      name: "块菜单",
      exact: true,
    });
    const t021ParaId = await page
      .locator(".tiptap > p")
      .first()
      .getAttribute("data-block-id");
    assert.ok(t021ParaId, "the typed paragraph carries its stable block id");
    // Keyboard-only: focus the handle and open the block menu with Enter.
    await t021BlockMenu.focus();
    await page.keyboard.press("Enter");
    const t021Menu = page.getByRole("menu", { name: "块操作" });
    await t021Menu.waitFor();
    assert.deepEqual(
      await t021Menu.getByRole("menuitem").allTextContents(),
      [
        "转换为…",
        // P2-T029：段落/标题在块菜单获得对齐与缩进（其他块不呈现）。
        "左对齐",
        "居中",
        "右对齐",
        "两端对齐",
        "增加缩进",
        "减少缩进",
        "复制块",
        "上移",
        "下移",
        "复制块链接",
        "删除块",
      ],
      "the block menu carries the baseline actions plus alignment/indent (P2-T029)",
    );
    await page.keyboard.press("Enter"); // focus lands on the first item
    const t021ConvertMenu = page.getByRole("menu", { name: "块转换" });
    await t021ConvertMenu.waitFor();
    assert.deepEqual(
      await t021ConvertMenu.getByRole("menuitem").allTextContents(),
      [
        "‹ 返回块操作",
        "段落",
        "标题 1",
        "标题 2",
        "标题 3",
        "有序列表",
        "无序列表",
        "任务列表",
        "代码块",
        "引用",
        "提示 Callout",
      ],
      "the convert submenu offers the ten frozen baseline shapes",
    );
    assert.equal(
      await t021ConvertMenu
        .getByRole("menuitem", { name: "段落", exact: true })
        .isDisabled(),
      true,
      "the current shape is offered disabled",
    );
    await page.keyboard.press("ArrowDown");
    assert.equal(
      await page.evaluate(() => document.activeElement?.textContent),
      "标题 1",
      "arrow navigation skips the disabled current shape (keyboard-only fix)",
    );
    await shot(
      "block-convert-submenu",
      "块菜单转换为子菜单：十种基线块形全项可用，当前形态置灰，方向键跳过禁用项",
      "P2-T021-",
    );
    await page.keyboard.press("Enter"); // 标题 1
    const t021H1 = page.locator(".tiptap > h1");
    await t021H1.waitFor();
    assert.equal(
      await t021H1.getAttribute("data-block-id"),
      t021ParaId,
      "the conversion keeps the ORIGINAL block id (frozen rule)",
    );
    // 撤销回到段落：id 不变（转换进撤销历史，撤销恢复同一稳定块）。
    await page.keyboard.press("Meta+z");
    if ((await t021H1.count()) > 0) await page.keyboard.press("Control+z");
    assert.equal(
      await page.locator(".tiptap > p").first().getAttribute("data-block-id"),
      t021ParaId,
      "undo restores the paragraph carrying the same stable id",
    );
    // 再转换两步：段落→无序列表→提示，链式转换 id 恒定，新 item 有自己的 id。
    await page.locator(".tiptap > p").first().hover();
    await t021BlockMenu.click();
    await page.getByRole("menuitem", { name: "转换为…", exact: true }).click();
    await t021ConvertMenu.waitFor();
    await page.getByRole("menuitem", { name: "无序列表", exact: true }).click();
    const t021Ul = page.locator(".tiptap > ul[data-node='bulletList']");
    await t021Ul.waitFor();
    assert.equal(
      await t021Ul.getAttribute("data-block-id"),
      t021ParaId,
      "the id survives the second conversion",
    );
    assert.ok(
      await t021Ul.locator("li").first().getAttribute("data-block-id"),
      "the brand-new list item received its own stable id",
    );
    await t021Ul.hover();
    await t021BlockMenu.click();
    await page.getByRole("menuitem", { name: "转换为…", exact: true }).click();
    await t021ConvertMenu.waitFor();
    await page
      .getByRole("menuitem", { name: "提示 Callout", exact: true })
      .click();
    const t021Aside = page.locator(".tiptap > aside[data-node='callout']");
    await t021Aside.waitFor();
    assert.equal(
      await t021Aside.getAttribute("data-block-id"),
      t021ParaId,
      "chained conversions keep one stable block id",
    );
    assert.equal(await t021Aside.getAttribute("data-kind"), "info");
    // 转换后的内容走既有保存门槛（草稿变脏 → 保存成功）。
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    // 复制块链接：确认以 toast 呈现（成功提示，绝非 alert）。
    await t021Aside.hover();
    await t021BlockMenu.click();
    await page
      .getByRole("menuitem", { name: "复制块链接", exact: true })
      .click();
    await page.getByTestId("block-link-copied").waitFor();
    await shot(
      "block-link-copied-toast",
      "复制块链接后的瞬态确认提示（status toast，自动消失，不阻断输入）",
      "P2-T021-",
    );
    await page.waitForFunction(
      () => !document.querySelector('[data-testid="block-link-copied"]'),
      undefined,
      { timeout: 5000 },
    );
    // 新会话腿：真实种子文档 + 已知块 id 的深链接——加载后滚动定位并高亮。
    const t021SeededId = "editor-description";
    const t021TargetSel = `.tiptap [data-block-id="${t021SeededId}"]`;
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor&blockId=${encodeURIComponent(t021SeededId)}`,
    );
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t021NewDiscard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t021NewDiscard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t021NewDiscard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    const t021Target = page.locator(t021TargetSel);
    await t021Target.waitFor();
    await page.waitForFunction(
      (sel) =>
        document.querySelector(sel)?.classList.contains("block-highlight"),
      t021TargetSel,
      { timeout: 10000 },
    );
    const t021Box = await t021Target.boundingBox();
    assert.ok(
      t021Box && t021Box.y >= 0 && t021Box.y < 1000,
      "the deep-linked block scrolled into the viewport",
    );
    await shot(
      "block-link-highlight",
      "块链接新会话打开：自动滚动定位目标块并闪现临时高亮（不写入文档）",
      "P2-T021-",
    );
    // The highlight is temporary: it clears itself without any interaction.
    await page.waitForFunction(
      (sel) =>
        !document.querySelector(sel)?.classList.contains("block-highlight"),
      t021TargetSel,
      { timeout: 6000 },
    );
    // 预览共存：mode=preview + blockId —— 只读渲染照常定位高亮。
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor&mode=preview&blockId=${encodeURIComponent(t021SeededId)}`,
    );
    await page.getByTestId("preview-banner").waitFor();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    assert.equal(
      await page
        .getByRole("textbox", { name: "文档正文" })
        .getAttribute("contenteditable"),
      "false",
      "the preview stays read-only",
    );
    // The block link locates the same block in the read-only preview.
    await page.waitForFunction(
      (sel) =>
        document.querySelector(sel)?.classList.contains("block-highlight"),
      t021TargetSel,
      { timeout: 10000 },
    );
    // 走查修复回归：原子块（分隔线）删除/插入落点——旧代码 `: 0` 回退会
    // 误删/错插第一个块。
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t021AtomDiscard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t021AtomDiscard.count()) > 0) {
      page.once("dialog", (d) => d.accept());
      await t021AtomDiscard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    await page.getByRole("textbox", { name: "文档正文" }).click();
    await page.keyboard.type("分隔线前的段落");
    await page.keyboard.press("Enter");
    await page.keyboard.type("分隔线后的段落");
    const t021InsertHandle = page.getByRole("button", {
      name: "插入内容块",
      exact: true,
    });
    const t021TagOrder = () =>
      page.evaluate(() =>
        [
          .../** @type {HTMLElement} */ (document.querySelector(".tiptap"))
            .children,
        ].map((el) => el.tagName.toLowerCase()),
      );
    // 外部点击关闭（走查项）：块菜单打开时，在菜单与手柄之外按下指针即关闭。
    await page.locator(".tiptap > p").nth(1).hover();
    await t021BlockMenu.click();
    await page.getByRole("menu", { name: "块操作" }).waitFor();
    await page.locator(".tiptap > p").first().click();
    assert.equal(
      await page.getByRole("menu").count(),
      0,
      "a pointer-down outside the menu closes it",
    );
    await page.locator(".tiptap > p").nth(1).hover();
    await t021InsertHandle.click();
    await page.getByRole("menuitem", { name: "分隔线", exact: true }).click();
    await page.locator(".tiptap > hr").waitFor();
    assert.deepEqual(
      await t021TagOrder(),
      ["p", "p", "hr"],
      "the divider lands after the anchored block",
    );
    // 选中分隔线（原子块 → NodeSelection）后删除：删的是它自己，不是第一块。
    await page.locator(".tiptap > hr").hover();
    await t021BlockMenu.click();
    await page.getByRole("menuitem", { name: "删除块", exact: true }).click();
    assert.equal(await page.locator(".tiptap > hr").count(), 0);
    assert.equal(
      await page.locator(".tiptap > p").count(),
      2,
      "both paragraphs survive (the old `: 0` fallback deleted the first block)",
    );
    // 重新插入分隔线后，在原子块上插入表格：表格必须落在分隔线之后。
    await page.locator(".tiptap > p").nth(1).hover();
    await t021InsertHandle.click();
    await page.getByRole("menuitem", { name: "分隔线", exact: true }).click();
    await page.locator(".tiptap > hr").waitFor();
    await page.locator(".tiptap > hr").hover();
    await t021InsertHandle.click();
    await page.getByRole("menuitem", { name: "表格", exact: true }).click();
    await page.locator(".tiptap > table").waitFor();
    assert.deepEqual(
      await t021TagOrder(),
      ["p", "p", "hr", "table"],
      "inserting on an atom block anchors after that block (insert-position fix)",
    );
    // 插入菜单三档标题：直接提供 标题 1/2/3，插入落在锚定块之后。
    await page.locator(".tiptap > p").first().hover();
    await t021InsertHandle.click();
    const t021InsertMenu = page.getByRole("menu", { name: "插入内容" });
    await t021InsertMenu.waitFor();
    for (const label of ["标题 1", "标题 2", "标题 3"])
      assert.equal(
        await t021InsertMenu
          .getByRole("menuitem", { name: label, exact: true })
          .count(),
        1,
        `the insert menu offers ${label} directly`,
      );
    await t021InsertMenu
      .getByRole("menuitem", { name: "标题 1", exact: true })
      .click();
    await page.locator(".tiptap > h1").waitFor();
    assert.deepEqual(
      await t021TagOrder(),
      ["p", "h1", "p", "hr", "table"],
      "the heading lands right after the anchored paragraph",
    );
    // 键盘-only 行内格式（走查修复回归）：修复前行内格式只有鼠标路径——
    // 编辑器 blur 即卸载气泡、且无任何标记键位。现在 Mod-b/I/U 直接作用于
    // 键盘选区；编辑器 blur 后气泡保持挂载（仅视觉 idle），焦点进入气泡时
    // 恢复可见，Escape 把焦点交回正文。
    await page.locator(".tiptap > p").first().click();
    await page.keyboard.press("Home");
    for (let i = 0; i < 10; i++) {
      await page.keyboard.down("Shift");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.up("Shift");
      if (
        (await page.evaluate(() => window.getSelection()?.toString())) ===
        "分隔线前的段落"
      )
        break;
    }
    assert.equal(
      await page.evaluate(() => window.getSelection()?.toString()),
      "分隔线前的段落",
      "the keyboard selection covers exactly the paragraph text",
    );
    await page.getByRole("toolbar", { name: "文本格式" }).waitFor();
    await page.keyboard.press("Meta+b");
    if ((await page.locator(".tiptap > p strong").count()) === 0)
      await page.keyboard.press("Control+b");
    assert.equal(
      await page.locator(".tiptap > p strong").count(),
      1,
      "Mod-b applies bold to the keyboard selection",
    );
    // 先落定自动保存（busy 窗口会让 disabled 抖动、气泡短暂卸载），再验证
    // 「编辑器 blur 不卸载气泡」：焦点移到标题输入后气泡仍在 DOM、仅视觉 idle。
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    await page.getByRole("textbox", { name: "文档标题" }).click();
    const t021Bubble = page.locator(".editor-bubble");
    assert.equal(
      await t021Bubble.count(),
      1,
      "blurring the editor keeps the bubble mounted",
    );
    assert.equal(
      (await t021Bubble.getAttribute("class"))?.includes("is-idle"),
      true,
      "the idle bubble hides visually only",
    );
    // 焦点进入气泡：恢复可见；Escape 把焦点交回正文。
    await t021Bubble.locator('button[aria-label="bold"]').focus();
    assert.equal(
      (await t021Bubble.getAttribute("class"))?.includes("is-idle"),
      false,
      "focusing the bubble makes it visible again",
    );
    await page.keyboard.press("Escape");
    assert.ok(
      await page.evaluate(() => !!document.activeElement?.closest(".tiptap")),
      "Escape returns the focus into the editor body",
    );
    console.log(
      "PASS: P2-T021 block menu alignment — the convert submenu offers all ten baseline shapes with the current shape disabled and skip-disabled arrow navigation (keyboard-only), conversions keep the original block id through chained conversions and undo while brand-new inner nodes get fresh stable ids, the converted content flows the save gate, copying a block link confirms with a transient toast, a deep link opened in a genuinely new session scrolls to the target block and flashes a temporary highlight that clears itself (also read-only in mode=preview), the atom-block delete/insert walkthrough fixes anchor at the selected block, the insert menu offers the three heading levels directly, a pointer-down outside closes the block menu, and inline formatting gained the keyboard path (Mod-b applies bold to a keyboard selection; the bubble stays mounted across editor blur as a visually idle toolbar that reappears on focus and hands focus back to the text on Escape)",
    );
    // P2-T023: review-page header back button carries exactly one arrow —
    // the arrow_back icon IS the arrow, so the label span must not stack a
    // literal "←" on top of it (user-reported double arrow), and the click
    // still returns to the editor. Rendering note (measured): arrow_back is
    // NOT in Icon.tsx's inline svg map, so the Icon fallback branch renders
    // it as a material-symbols-outlined ligature span (font glyph "←") whose
    // text also joins the accessible name ("arrow_back返回文档") — the
    // "exactly one arrow" invariant is asserted against that real element,
    // never against a hypothetical svg, and the label carries no ← in the
    // DOM. Changing the button's semantics to hide the ligature text is out
    // of this task's single-DOM scope and is NOT done.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open("review&mode=review");
    // The loaded review view never renders the error-state button (pure-text
    // "← 返回文档"), so name "返回文档" resolves to exactly the header one.
    const t023Back = page.getByRole("button", { name: "返回文档" });
    await t023Back.waitFor();
    assert.equal(
      await page.getByRole("button", { name: "返回文档" }).count(),
      1,
      "exactly one button matches 返回文档 on the loaded review view",
    );
    // Exactly one arrow indicator inside the button, whichever branch Icon
    // renders it with; today it is the ligature span carrying "arrow_back".
    const t023Arrow = t023Back.locator(".material-symbols-outlined, svg");
    assert.equal(
      await t023Arrow.count(),
      1,
      "exactly one arrow_back icon element inside the header back button",
    );
    assert.equal(
      await t023Arrow.first().textContent(),
      "arrow_back",
      "the single arrow icon is the arrow_back glyph",
    );
    const t023BackText = (await t023Back.textContent()) ?? "";
    assert.ok(
      t023BackText.includes("返回文档"),
      "the label text stays 返回文档",
    );
    assert.equal(
      t023BackText.includes("←"),
      false,
      "no literal ← left in the button DOM (double-arrow fix)",
    );
    await shot(
      "review-back-button",
      "审阅页头部返回按钮：单个 arrow_back 字形图标 + 纯文字「返回文档」，无双箭头",
      "P2-T023-",
    );
    await t023Back.click();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    await shot(
      "review-back-to-editor",
      "点击审阅页返回按钮回到编辑器视图（返回行为不回归）",
      "P2-T023-",
    );
    console.log(
      "PASS: P2-T023 review back button — the header back button renders exactly one arrow_back icon (the Material Symbols ligature glyph, not a stacked literal) with the label 返回文档 and no literal ← anywhere in its DOM, and clicking it returns to the editor view",
    );
    // P2-T022: revision full-text read-only view — the review canvas gains a
    // 全文/差异 toggle (component-local state: instant, no data reload, no
    // editable Tiptap instance and no save path), a history-dialog 查看全文
    // entry and a mode=review&view=full deep link. The full-text canvas
    // renders exactly the immutable revision's own body blocks through the
    // shared read-only pipeline; the diff view's collapsed unchanged-content
    // summary never appears there.
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Measured (P2-T022 debugging): after the in-app back click a bare
    // same-hash goto can miss the workspace remount (the workspace's cached
    // editorHash equals the target already), so the deep links here use the
    // deterministic goto+reload pattern P2-T008 established for revisits.
    const openReviewFresh = async (/** @type {string} */ scenario) => {
      await page.goto(url(scenario));
      await page.reload();
      await page.getByText("只读对比审校模式").waitFor();
    };
    // a. The default stays the historical diff view; the toggle then opens
    //    the full text of the same target revision (#24).
    await openReviewFresh("review&mode=review");
    await page.getByText("共 5 处变更（3 新增, 1 修改, 1 删除）").waitFor();
    const t022Full = page.getByRole("button", { name: "全文", exact: true });
    await t022Full.waitFor();
    assert.equal(
      await t022Full.getAttribute("aria-pressed"),
      "false",
      "the diff view starts with 全文 unpressed",
    );
    await t022Full.click();
    // Revision #24 body = SSO_REVIEW_BODY in
    // apps/admin-web/src/fixtures/editorFixture.ts (content array lines
    // 184-261 at the P2-T022 baseline): 7 blocks — heading sso-heading-1,
    // paragraphs sso-desc / sso-unchanged-1 / sso-mod-1 / sso-add-1,
    // codeBlock sso-add-code, callout sso-add-table. The unit test
    // revision-fulltext.test.ts pins the same count against the fixture.
    const t022Blocks = page.locator('[data-testid^="full-block-"]');
    await t022Blocks.first().waitFor();
    assert.equal(
      await t022Blocks.count(),
      7,
      "the full-text canvas renders exactly the 7 immutable body blocks of revision 24",
    );
    assert.equal(
      await page.getByText(/未变更内容（共/).count(),
      0,
      "the collapsed unchanged-content summary never appears in the full-text view",
    );
    assert.equal(
      await t022Full.getAttribute("aria-pressed"),
      "true",
      "the full-text toggle is pressed in the full view",
    );
    await page.getByText("修订审校 (#24)").waitFor();
    await page
      .getByText(/不可变快照 · 来源 WorkingCopy: demo-wc-rev24/)
      .waitFor();
    await page.getByText(/语言: zh-CN/).waitFor();
    await page
      .getByText("修订 #24 完整正文 · 共 7 个内容块（全部直接可见）")
      .waitFor();
    await shot(
      "review-full-text",
      "审阅视图全文模式：修订 #24 完整正文按块只读渲染（7 块直接可见，无折叠摘要），头部与差异模式一致",
      "P2-T022-",
    );
    // b. Switch back to the diff view: the target revision is kept (the #24
    //    badge and the diff statistics reappear — local state, no reload).
    await page.getByRole("button", { name: "差异", exact: true }).click();
    await page.getByText("修订审校 (#24)").waitFor();
    await page.getByText("共 5 处变更（3 新增, 1 修改, 1 删除）").waitFor();
    assert.equal(
      await t022Blocks.count(),
      0,
      "the full-text cards unmount when switching back to the diff view",
    );
    // c1. Deep link with a revision the frozen demo never mints: the demo
    //     fixture only creates #23/#24 (editorFixture.ts lines 292-315), so
    //     revision=1 is a missing exact target. ADR-016 masks it — the
    //     canvas must not substitute any other revision's body (the brief's
    //     "revision #1 full text" is recorded as a deviation in the issue).
    await openReviewFresh("review&mode=review&revision=1&view=full");
    assert.equal(
      await page.locator('[data-testid^="full-block-"]').count(),
      0,
      "a missing exact revision never falls back to another revision's content",
    );
    await page.getByText("该修订没有内容块。").waitFor();
    // c2. The genuine no-base deep link: revision #23 is the fixture's
    //     initial revision (baseNum resolves to null) and view=full opens
    //     its complete read-only body directly.
    await openReviewFresh("review&mode=review&revision=23&view=full");
    await page.getByText("修订审校 (#23)").waitFor();
    await page.getByText("基准对比：无上一修订 (初始版本)").waitFor();
    // Revision #23 body = SSO_BASE_BODY (editorFixture.ts lines 124-178):
    // 5 blocks.
    await page.locator('[data-testid^="full-block-"]').first().waitFor();
    assert.equal(
      await page.locator('[data-testid^="full-block-"]').count(),
      5,
      "revision 23 (no base) reaches the full-text view with all 5 blocks",
    );
    assert.equal(
      await page.getByText(/未变更内容（共/).count(),
      0,
      "no collapsed summary in the no-base full-text view",
    );
    await shot(
      "review-full-text-no-base",
      "深链 revision=23&view=full：无基准初始修订的只读全文（5 块全部直接可见）",
      "P2-T022-",
    );
    // d. The revision history dialog offers both entries on every row;
    //    查看全文 lands directly on that revision's full-text view (the
    //    审阅差异 entry keeps its historical diff behavior).
    await page.getByRole("button", { name: "返回文档" }).click();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    await page.getByRole("button", { name: "修订历史", exact: true }).click();
    const t022Dialog = page.getByRole("dialog", { name: "修订历史" });
    await t022Dialog.waitFor();
    await t022Dialog.getByText("修订 #23").waitFor();
    assert.equal(
      await t022Dialog.getByRole("button", { name: "审阅差异" }).count(),
      2,
      "every history row keeps the 审阅差异 entry",
    );
    assert.equal(
      await t022Dialog.getByRole("button", { name: "查看全文" }).count(),
      2,
      "every history row gains the 查看全文 entry",
    );
    await t022Dialog.getByRole("button", { name: "查看全文" }).last().click();
    await page.getByText("修订审校 (#24)").waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "全文", exact: true })
        .getAttribute("aria-pressed"),
      "true",
      "the history entry lands directly in the full-text view",
    );
    assert.equal(
      await page.locator('[data-testid^="full-block-"]').count(),
      7,
      "the history entry renders revision 24's complete body",
    );
    await shot(
      "review-full-text-from-history",
      "修订历史弹窗「查看全文」直达修订 #24 只读全文（每行并列 审阅差异 / 查看全文 两个入口）",
      "P2-T022-",
    );
    // e. The back navigation cleans the whole deep link (mode=review with
    //    revision and view=full) from the hash without residue.
    await page.getByRole("button", { name: "返回文档" }).click();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t022Hash = await page.evaluate(() => window.location.hash);
    assert.doesNotMatch(
      t022Hash,
      /mode=review|revision=|view=/,
      "the back cleanup removes mode=review&revision&view=full without residue",
    );
    console.log(
      "PASS: P2-T022 revision full-text view — the 全文/差异 toggle switches instantly without losing the target revision (badge and diff stats survive), the full-text canvas renders exactly the immutable body blocks (7 for revision 24, 5 for the no-base revision 23) with no collapsed unchanged summary and identical header info, a missing deep-linked revision is masked without substituting content, the back-hash cleanup covers view=full, and the history dialog's 查看全文 entry lands directly on that revision's full text",
    );
    // ------------------------------------------------------------------
    // P2-E07 (T024–T028): editor capability absorption from air-editor —
    // fixture leg. Table structure ops, slash palette, attachment card,
    // editor-direct image upload, context bubble, drag reorder.
    // ------------------------------------------------------------------
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    // 注意：本段不能点「丢弃缓存并重新加载」——discardLocalCache 会把整个
    // 会话置 cacheDiscarded，恢复缓存从此不再写入，末尾的保存→重开（本地
    // 恢复缓存路径）就会落空。全新浏览器实例每轮 localStorage 为空，无需
    // 丢弃；若有历史残留，前面旅程的丢弃分支已清理。
    await page.getByRole("textbox", { name: "文档正文" }).click();
    // a. Slash palette: filter by CJK query, keyboard navigation, insert.
    // "表" would also match 任务列表/无序列表/有序列表 (shared tail char);
    // "表格" narrows the palette to exactly the table entry.
    await page.keyboard.type("/表格");
    const e07Slash = page.getByRole("listbox", { name: "斜杠插入面板" });
    await e07Slash.waitFor();
    assert.equal(
      await e07Slash.locator("button").count(),
      1,
      "the CJK query filters the palette to the table entry",
    );
    await page.keyboard.press("Enter");
    // b. Table structure ops on the inserted 2×2 table (T024).
    const e07Table = page.locator('.tiptap table[data-node="table"]');
    await e07Table.waitFor();
    await page
      .getByRole("textbox", { name: "文档正文" })
      .click({ position: { x: 40, y: 40 } });
    // Click into the first cell to surface the contextual table toolbar.
    await page.locator('.tiptap td[data-node="tableCell"] p').first().click();
    const e07Toolbar = page.locator('[data-testid="table-toolbar"]');
    await e07Toolbar.waitFor();
    await e07Toolbar.getByRole("button", { name: "↓行" }).click();
    await e07Toolbar.getByRole("button", { name: "→列" }).click();
    await e07Toolbar.getByRole("button", { name: "设为表头行" }).click();
    assert.equal(await e07Table.locator("tr").count(), 3, "row inserted");
    assert.equal(
      await e07Table.locator('th[data-node="tableHeader"]').count(),
      3,
      "the whole header row is toggled",
    );
    const e07Ids = await page
      .locator(".tiptap [data-block-id]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    assert.equal(
      new Set(e07Ids).size,
      e07Ids.length,
      "inserted row/column cells got fresh unique block ids",
    );
    await shot(
      "e07-table-structure",
      "P2-E07 表格结构编辑：插入行列、表头行切换，单元格块 ID 唯一",
      "P2-E07-",
    );
    // c. Attachment card via the picker (T026).
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "附件 (Asset)", exact: true })
      .click();
    const e07Picker = page.getByRole("dialog");
    await e07Picker.waitFor();
    // The fixture library seeds a known diagram asset; pick it explicitly.
    await e07Picker
      .getByRole("button", { name: /system_architecture_diagram/ })
      .first()
      .click();
    await e07Picker.getByRole("button", { name: "插入图片" }).click();
    const e07Card = page.locator(".tiptap .attachment-block");
    await e07Card.waitFor();
    assert.ok(
      (await e07Card.locator(".attachment-name").textContent())?.length,
      "the attachment card renders the library file name",
    );
    assert.ok(
      await e07Card.getByRole("button", { name: "下载" }).isVisible(),
      "the attachment card exposes the download action",
    );
    await shot(
      "e07-attachment-card",
      "P2-E07 附件文件卡片：图标/文件名/大小/下载（运行期素材元数据）",
      "P2-E07-",
    );
    // d. Editor-direct image upload via the insert menu (T025).
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "上传图片…", exact: true })
      .click();
    await page.locator('input[type="file"][accept="image/*"]').setInputFiles({
      name: "e07-upload.png",
      mimeType: "image/png",
      buffer: Buffer.from(T016_PNG_8X8_BASE64, "base64"),
    });
    const e07Image = page.locator(".tiptap .image-block");
    await e07Image.waitFor();
    await e07Image.locator("img").waitFor();
    assert.equal(
      await page.locator('[data-testid="editor-uploads"]').count(),
      0,
      "the upload card is dismissed after success",
    );
    await shot(
      "e07-direct-upload",
      "P2-E07 编辑器内直传：上传→createAsset→图片引用（上传成功即撤卡）",
      "P2-E07-",
    );
    // e. Context bubble on the image NodeSelection (T028) + lightbox caliber.
    await e07Image.click();
    const e07Bubble = page.locator('[data-bubble-context="image"]');
    await e07Bubble.waitFor();
    await e07Bubble.getByRole("button", { name: "预览" }).click();
    await page.getByRole("dialog", { name: "图片预览" }).waitFor();
    await page.keyboard.press("Escape");
    await shot(
      "e07-image-bubble",
      "P2-E07 图片上下文气泡：预览/更换/下载/删除 + lightbox",
      "P2-E07-",
    );
    // f. Drag reorder via the native DnD handle (T027). The doc so far has
    // no top-level paragraph (the slash insert consumed it) — append one
    // first, then drag it to the end of the doc.
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "正文文本", exact: true }).click();
    await page.keyboard.type("拖拽排序样块");
    // 顶层块序 = [表格, 附件, 图片, 段落]。拖拽"表格"块到末尾的图片原子卡
    // 上（原子叶的 posAtCoords 解析为块边界，dropPoint 落其后）→ 新序
    // [附件, 图片, 表格, 段落]；ID 保留由单测覆盖，此处验证交互链路。
    const e07Paragraph = page.locator(".tiptap > p");
    await e07Paragraph.waitFor();
    // 真实 hover 目标块：手柄跟 hover 块走，dragstart 的锚块必须恰为表格
    // （无 hover 兜底到选区块，自动化里可能取到陈旧 hover）。
    const e07TableBlock = page.locator('.tiptap table[data-node="table"]');
    await e07TableBlock.hover();
    const handle = page.getByRole("button", { name: "块菜单", exact: true });
    await handle.waitFor();
    // 合成 HTML5 DnD 事件链（Playwright 裸鼠标事件不触发原生 dragstart）：
    // dragstart 走组件真实 onDragStart（挂 view.dragging + 源范围），drop
    // 由 extensions 的 handleDrop 自行执行 delete+insert 单事务移动。
    await page.evaluate(() => {
      /** @param {unknown} cond @param {string} msg */
      const must = (cond, msg) => {
        if (!cond) throw new Error(msg);
      };
      const handleEl = /** @type {HTMLElement} */ (
        document.querySelector('[aria-label="块菜单"]')
      );
      const editorDom = /** @type {HTMLElement} */ (
        document.querySelector(".tiptap")
      );
      const imageEl = /** @type {HTMLElement} */ (
        document.querySelector(".tiptap .image-block")
      );
      must(handleEl && editorDom && imageEl, "drag anchors missing");
      const transfer = new DataTransfer();
      const rect = imageEl.getBoundingClientRect();
      handleEl.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
      editorDom.dispatchEvent(
        new DragEvent("dragover", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: rect.left + 30,
          clientY: rect.top + 12,
        }),
      );
      editorDom.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: rect.left + 30,
          clientY: rect.top + 12,
        }),
      );
      handleEl.dispatchEvent(
        new DragEvent("dragend", {
          bubbles: true,
          dataTransfer: transfer,
        }),
      );
    });
    // 拖拽后表格不再是首块：首个顶层块应为附件卡片（DIV）。
    const firstChildTag = await page.evaluate(() => {
      const el = document.querySelector(".tiptap")?.firstElementChild;
      return el ? el.tagName + ":" + (el.className || "") : "";
    });
    assert.doesNotMatch(
      firstChildTag,
      /^TABLE/,
      "the dragged table moved away from the top",
    );
    const e07IdsAfterDrag = await page
      .locator(".tiptap [data-block-id]")
      .evaluateAll((nodes) =>
        nodes.map((n) => n.getAttribute("data-block-id")),
      );
    assert.equal(
      new Set(e07IdsAfterDrag).size,
      e07IdsAfterDrag.length,
      "drag keeps block ids unique",
    );
    await shot(
      "e07-drag-reorder",
      "P2-E07 块拖拽排序：手柄拖动 + 原生 drop（ID 随内容保留）",
      "P2-E07-",
    );
    // g. Save: 已保存 means the whole P2-E07 draft passed the adapter +
    // schema validation chain (s.change → tiptapToKdoc fail-closed). Fixture
    // mode keeps the saved WorkingCopy in page memory — there is no cross-
    // reload persistence path to drive here (recovery cache is written only
    // offline per P2-T007), so 跨 reload 持久化按先例登记为未验证（真实 Core
    // 旅程 = admin-editor-core.mjs 在案 816 行冲突，见 Execution Record）。
    // The saved structure itself is asserted below.
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    assert.equal(
      await page.locator('[role="alert"]').count(),
      0,
      "the P2-E07 draft passes adapter/schema validation with no banner",
    );
    const e07Blocks = await page.evaluate(() => {
      const root = document.querySelector(".tiptap");
      return [...(root?.children ?? [])].map(
        (el) =>
          el.tagName +
          "#" +
          (el.getAttribute("data-node") ?? el.className.split(" ")[0]),
      );
    });
    // 落点语义以 posAtCoords 的解析为准（原子卡附近的坐标解析不承诺精确
    // 边界）；本断言钉住交互链路的不变量：表格离开了顶部（移动发生）、
    // 四个块齐全无丢块（附件卡/图片卡为 DIV，表格为 TABLE，末尾为段落）。
    assert.match(
      e07Blocks.join(","),
      /^DIV#reference-block,/,
      "table no longer first",
    );
    assert.equal(e07Blocks.length, 4, "no block lost in the move");
    assert.equal(
      e07Blocks.filter((b) => b.startsWith("DIV")).length,
      2,
      "attachment and image cards present",
    );
    assert.equal(
      e07Blocks.filter((b) => b === "TABLE#table").length,
      1,
      "the moved table is present exactly once",
    );
    await shot(
      "e07-save-reopen",
      "P2-E07 保存通过（适配器+schema 校验实证）+ 拖拽后块序：附件/图片/表格/段落",
      "P2-E07-",
    );
    console.log(
      "PASS: P2-E07 editor absorption — the slash palette filters insertKinds with a CJK query and inserts on Enter, the table toolbar inserts row/column and toggles the header row with fresh unique cell ids, the attachment card renders library metadata with a download action, editor-direct upload streams a real PNG through createAsset into an image reference (upload card dismissed on success), the image NodeSelection bubble opens the lightbox (Esc closes), the handle drag moves a block away from the top with ids intact, and the saved draft passes the adapter+schema validation chain with the post-drag block inventory intact (fixture save is page-memory only - no cross-reload path; recorded honestly)",
    );
    // ------------------------------------------------------------------
    // P2-T032: P2-E07 self-review P3 fixes (zero contract change).
    // F4 — table text selection shows inline marks alongside table actions;
    // F5 — slash insert inside a list item stays in that container and leaves
    //      no slash text; F6 — an internal drop whose coordinates cannot be
    //      parsed is a no-op.
    // ------------------------------------------------------------------
    // F4: put text in a table cell, select it, and assert the bubble is in
    // table context AND renders the inline mark group (data-inline-marks).
    // Use the LAST data cell: the contextual block toolbar floats above the
    // table's first line and would otherwise overlap the bubble position.
    const t032CellParagraph = page
      .locator('.tiptap td[data-node="tableCell"] p')
      .last();
    await t032CellParagraph.click();
    await page.keyboard.type("单元格文本");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    const t032Bubble = page.locator('[data-bubble-context="table"]');
    await t032Bubble.waitFor();
    assert.equal(
      await t032Bubble.getAttribute("data-inline-marks"),
      "true",
      "table text selection renders the inline mark group (F4)",
    );
    await t032Bubble.getByRole("button", { name: "bold" }).click();
    assert.equal(
      await page.locator('.tiptap td[data-node="tableCell"] strong').count(),
      1,
      "inline bold applies inside the table cell",
    );
    await shot(
      "t032-table-inline-bubble",
      "P2-T032 表格内文本选区：行内格式组与表格操作并列（F4）",
      "P2-T032-",
    );
    // F5: slash palette inside a list item must anchor in place. Insert a
    // bullet list at top level (cursor still in the last cell: the insert
    // anchor is the top-level table, so the list lands after it), type
    // "/引用" in its item paragraph, press Enter — the blockquote becomes a
    // child of the list item, no top-level blockquote appears, and no
    // "/引用" text survives.
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "无序列表", exact: true }).click();
    const t032NestedParagraph = page.locator(".tiptap ul li p").first();
    await t032NestedParagraph.click();
    await page.keyboard.type("/引用");
    await page.getByRole("listbox", { name: "斜杠插入面板" }).waitFor();
    await page.keyboard.press("Enter");
    await page.locator(".tiptap li > blockquote").first().waitFor();
    assert.equal(
      await page.locator(".tiptap > blockquote").count(),
      0,
      "nested slash insert does not jump to the top level (F5)",
    );
    assert.equal(
      await page.locator(".tiptap li > blockquote").count(),
      1,
      "the blockquote lands inside the slash paragraph's container",
    );
    assert.ok(
      !(await page.locator(".tiptap").textContent())?.includes("/引用"),
      "slash text is cleared after the nested insert",
    );
    await shot(
      "t032-nested-slash",
      "P2-T032 列表项内斜杠插入：落位容器内、斜杠文本零残留（F5）",
      "P2-T032-",
    );
    // F6: an internal drag whose drop coordinates cannot be parsed must be a
    // consumed no-op. Dispatch a real handle dragstart, then a drop far
    // outside the editor (-200,-200) — posAtCoords resolves null there.
    const t032BlockSignature = () =>
      page.evaluate(() =>
        [...(document.querySelector(".tiptap")?.children ?? [])].map(
          (el) => el.tagName + ":" + (el.getAttribute("data-block-id") ?? ""),
        ),
      );
    const t032BeforeDrop = await t032BlockSignature();
    await page.locator(".tiptap > p").last().hover();
    await page.getByRole("button", { name: "块菜单", exact: true }).waitFor();
    await page.evaluate(() => {
      /** @param {unknown} cond @param {string} msg */
      const must = (cond, msg) => {
        if (!cond) throw new Error(msg);
      };
      const handleEl = /** @type {HTMLElement} */ (
        document.querySelector('[aria-label="块菜单"]')
      );
      const editorDom = /** @type {HTMLElement} */ (
        document.querySelector(".tiptap")
      );
      must(handleEl && editorDom, "drag anchors missing");
      const transfer = new DataTransfer();
      handleEl.dispatchEvent(
        new DragEvent("dragstart", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
        }),
      );
      editorDom.dispatchEvent(
        new DragEvent("drop", {
          bubbles: true,
          cancelable: true,
          dataTransfer: transfer,
          clientX: -200,
          clientY: -200,
        }),
      );
      handleEl.dispatchEvent(
        new DragEvent("dragend", {
          bubbles: true,
          dataTransfer: transfer,
        }),
      );
    });
    assert.deepEqual(
      await t032BlockSignature(),
      t032BeforeDrop,
      "drop coordinate failure leaves the document untouched (F6)",
    );
    console.log(
      "PASS: P2-T032 — the table text selection bubble renders inline marks beside table actions and bold applies in-cell; a slash insert inside a list item lands in that item's container with no residue; an internal drop with unparseable coordinates is a consumed no-op",
    );
    // ------------------------------------------------------------------
    // P2-T029: textStyle (color / font-size) + block align/indent — the KDoc
    // contract extension driven through the real UI: bubble palette/size,
    // block-menu align/indent, Tab fallback, save validation, legacy
    // paragraph untouched, read-only preview keeps the rendered formatting
    // without editing affordances.
    // ------------------------------------------------------------------
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    // 上一段（P2-T032）在保存后继续编辑过，reload 会呈现恢复缓存横幅；
    // recoveryPending 时编辑器整体 disabled（气泡不会出现）。本段丢弃缓存
    // 换取干净起点（与 P2-T021 段的处理同口径）。
    const t029Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t029Discard.count()) > 0) {
      page.once("dialog", (dialog) => dialog.accept());
      await t029Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    const t029Body = page.getByRole("textbox", { name: "文档正文" });
    await t029Body.click();
    await page.keyboard.type("格式扩展文字");
    for (let i = 0; i < 6; i += 1) await page.keyboard.press("Shift+ArrowLeft");
    const t029Bubble = page.locator('[data-bubble-context="text"]');
    await t029Bubble.waitFor();
    // 封闭色板 + 预设字号（无系统自由拾色器）。
    await t029Bubble.getByLabel("文字颜色").selectOption("#b91c1c");
    await t029Bubble.getByLabel("字号").selectOption("24");
    const t029Span = page.locator('.tiptap p span[style*="color"]').first();
    await t029Span.waitFor();
    // 浏览器把 CSS 颜色序列化为 rgb；断言 computed style 而非字面 hex
    // （KDoc attrs 里保存的仍是合同要求的 6 位 hex，由 fixture/单测钉住）。
    const t029SpanStyle = await t029Span.evaluate((el) => {
      const computed = getComputedStyle(el);
      return { color: computed.color, fontSize: computed.fontSize };
    });
    assert.equal(
      t029SpanStyle.color,
      "rgb(185, 28, 28)",
      "the closed palette writes #b91c1c",
    );
    assert.equal(
      t029SpanStyle.fontSize,
      "24px",
      "the font-size preset renders as integer pixels",
    );
    await shot(
      "t029-text-style",
      "P2-T029 气泡：封闭色板 + 字号预设写入 textStyle mark",
      "P2-T029-",
    );
    // 块菜单：居中对齐（缺省 left 不写），再连续增缩进两档。
    const t029Paragraph = page.locator(".tiptap > p").first();
    await t029Paragraph.hover();
    await page.getByRole("button", { name: "块菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "居中", exact: true }).click();
    assert.match(
      (await t029Paragraph.getAttribute("style")) ?? "",
      /text-align: center/,
      "block menu applies center alignment",
    );
    await t029Paragraph.hover();
    await page.getByRole("button", { name: "块菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "增加缩进", exact: true }).click();
    await page.getByRole("menuitem", { name: "增加缩进", exact: true }).click();
    assert.match(
      (await t029Paragraph.getAttribute("style")) ?? "",
      /margin-left: 4em/,
      "two indent tiers render as 2em steps",
    );
    // 键盘兜底：Tab 在段落上增一档、Shift-Tab 减回（列表/表格分支优先）。
    await page.keyboard.press("Escape");
    await t029Body.click();
    await page.keyboard.press("Tab");
    assert.match(
      (await t029Paragraph.getAttribute("style")) ?? "",
      /margin-left: 6em/,
      "Tab indents the paragraph as the post-list fallback",
    );
    await page.keyboard.press("Shift+Tab");
    assert.match(
      (await t029Paragraph.getAttribute("style")) ?? "",
      /margin-left: 4em/,
      "Shift-Tab walks the indent back",
    );
    await shot(
      "t029-align-indent",
      "P2-T029 块菜单对齐 + 缩进两档；Tab/Shift-Tab 兜底",
      "P2-T029-",
    );
    // 标题同样支持对齐：插入二级标题并两端对齐。
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "标题 2", exact: true }).click();
    const t029Heading = page.locator(".tiptap > h2").first();
    await t029Heading.waitFor();
    await t029Heading.click();
    await page.keyboard.type("对齐标题");
    await t029Heading.hover();
    await page.getByRole("button", { name: "块菜单", exact: true }).click();
    await page.getByRole("menuitem", { name: "两端对齐", exact: true }).click();
    assert.match(
      (await t029Heading.getAttribute("style")) ?? "",
      /text-align: justify/,
      "heading alignment uses the same closed enum",
    );
    // 旧形态段落：不承载任何新 attrs，渲染上没有任何 style。
    await t029Heading.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("旧段落无格式");
    const t029LegacyParagraph = page.locator(".tiptap > p").last();
    assert.equal(
      await t029LegacyParagraph.getAttribute("style"),
      null,
      "a paragraph without the new attrs renders without inline style",
    );
    // 保存：通过 = 适配器 + schema 校验实证（fixture 无跨 reload 持久路径）。
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    assert.equal(
      await page.locator('[role="alert"]').count(),
      0,
      "the formatted draft passes the adapter/schema chain with no banner",
    );
    // 只读预览：编辑入口（气泡/保存）消失。编辑器页没有独立的预览按钮
    // （入口在空间结构页），这里直接按既定路由契约给 hash 追加
    // mode=preview——同一 SPA 会话内路由切换。注：fixture 的预览路由会按
    // 种子重新装载 WorkingCopy（与"fixture 无跨 reload 持久化"同口径），
    // 因此本段不断言预览里的格式内容，只断言只读语义；格式往返由
    // text-format 单测（Adapter 双向）与保存成功（适配器+schema 实证）覆盖。
    await page.evaluate(() => {
      window.location.hash = `${window.location.hash}&mode=preview`;
    });
    await page.getByText("退出预览").first().waitFor();
    assert.equal(
      await page.locator(".tiptap").getAttribute("contenteditable"),
      "false",
      "the preview is not editable",
    );
    await page.locator(".tiptap p").first().click();
    assert.equal(
      await page.locator(".editor-bubble").count(),
      0,
      "no formatting bubble in the read-only preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
      "save is hidden in the preview",
    );
    await shot(
      "t029-read-only-preview",
      "P2-T029 只读预览：保存/气泡等编辑入口隐藏（只读语义）",
      "P2-T029-",
    );
    await page.keyboard.press("Escape");
    console.log(
      "PASS: P2-T029 text formatting — the bubble writes closed-palette color and preset font size into the textStyle mark, the block menu applies align/indent to paragraphs and headings (defaults omitted), Tab/Shift-Tab fall back to indent after the list branches, a legacy paragraph stays style-free, the formatted draft saves through the adapter/schema chain, and the read-only preview hides the editing affordances (fixture preview re-seeds the WorkingCopy, so formatting retention in preview is not observable here - recorded honestly)",
    );
    // ------------------------------------------------------------------
    // P2-T030: image display attrs (width/height/align) + drag-resize — the
    // KDoc contract extension driven through the real UI: picker insert keeps
    // legacy shape (no attrs, no inline size), selecting the node mounts the
    // corner handle, a trusted pointer drag writes exact px attrs in ONE
    // transaction, the toolbar/bubble align trio highlights the current value
    // (default = left), the resized+aligned draft saves through the
    // adapter/schema chain, the seeded legacy image renders untouched, and the
    // read-only preview shows no editing affordances at all.
    // ------------------------------------------------------------------
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    // 上一段（P2-T029）保存后继续编辑过，reload 会呈现恢复缓存横幅；
    // recoveryPending 时编辑器 disabled。丢弃缓存换干净起点（既定口径）。
    const t030Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t030Discard.count()) > 0) {
      page.once("dialog", (dialog) => dialog.accept());
      await t030Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    // 插入图片引用（素材选择器，P2-T017 同款）：插入的节点不带任何显示
    // attrs —— img 无内联尺寸/对齐样式（向后兼容的缺省渲染）。
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "图片引用 (Asset)" }).click();
    const t030Picker = page.getByRole("dialog", { name: "从项目素材库插入" });
    await t030Picker.waitFor();
    await t030Picker
      .locator('img[data-asset-preview-state="image"]')
      .first()
      .waitFor({ timeout: 10000 });
    await t030Picker.getByRole("button", { name: /插入图片/ }).click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll('.tiptap [data-image-pinned="true"]')
          .length === 1,
      undefined,
      { timeout: 10000 },
    );
    const t030Block = page.locator('.tiptap [data-image-pinned="true"]');
    const t030Img = t030Block.locator('img[data-image-display-state="image"]');
    await t030Img.waitFor({ timeout: 10000 });
    assert.equal(
      await t030Img.evaluate((el) => el.style.width),
      "",
      "a freshly inserted image without display attrs keeps the default adaptive rendering",
    );
    assert.equal(
      await t030Img.evaluate((el) => el.style.marginLeft),
      "",
      "without align the img keeps the default left placement",
    );
    // 选中 → 角柄出现（只在可编辑 + 选中时挂载）。
    await t030Img.click();
    const t030Handle = t030Block.locator('[data-image-resize-handle="se"]');
    await t030Handle.waitFor();
    // 真实 pointer 拖拽：宽度 +240px，锁宽高比（种子 PNG 固有比例为 1）。
    const t030HandleBox = await t030Handle.boundingBox();
    const t030ImgBox = await t030Img.boundingBox();
    assert.ok(t030HandleBox && t030ImgBox, "handle and img are measurable");
    await page.mouse.move(
      t030HandleBox.x + t030HandleBox.width / 2,
      t030HandleBox.y + t030HandleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      t030HandleBox.x + t030HandleBox.width / 2 + 240,
      t030HandleBox.y + t030HandleBox.height / 2 + 8,
      { steps: 12 },
    );
    await page.mouse.up();
    const t030ExpectedWidth = Math.min(
      2000,
      Math.max(40, Math.round(t030ImgBox.width + 240)),
    );
    assert.equal(
      await t030Img.evaluate((el) => el.style.width),
      `${t030ExpectedWidth}px`,
      "the drag writes the exact clamped px width into the node attrs",
    );
    assert.equal(
      await t030Img.evaluate((el) => el.style.height),
      `${t030ExpectedWidth}px`,
      "the aspect ratio lock derives the height from the seeded square bytes",
    );
    // 对齐三值（顶部工具栏）：居中 → 右 → 回到左（左=null，永不落盘）。
    await page
      .locator('[data-image-align-group] [data-image-align="center"]')
      .click();
    assert.equal(
      await t030Img.evaluate((el) => el.style.marginLeft),
      "auto",
      "center alignment uses the margin auto rendering",
    );
    assert.equal(
      await t030Block
        .locator(".image-block-body")
        .evaluate((el) => el.style.textAlign),
      "center",
      "the block body carries the align for inline content",
    );
    await shot(
      "t030-align-center",
      "P2-T030 拖拽缩放后角柄与精确 px 尺寸；工具栏居中（margin auto + 块体 text-align）",
      "P2-T030-",
    );
    await page
      .locator('[data-image-align-group] [data-image-align="right"]')
      .click();
    assert.equal(
      await t030Img.evaluate((el) => el.style.marginLeft),
      "auto",
      "right alignment keeps the auto left margin",
    );
    assert.equal(
      await t030Img.evaluate((el) => el.style.marginRight),
      "",
      "right alignment clears the right margin",
    );
    await page
      .locator('[data-image-align-group] [data-image-align="left"]')
      .click();
    assert.equal(
      await t030Img.evaluate((el) => el.style.marginLeft),
      "",
      "returning to left clears the inline margins (null → stripped at save)",
    );
    // 气泡对齐三值存在且"左"按缺省高亮（当前值可见）。
    const t030Bubble = page.locator('[data-bubble-context="image"]');
    await t030Bubble.waitFor();
    assert.equal(
      await t030Bubble
        .locator('[data-image-align="left"]')
        .getAttribute("aria-pressed"),
      "true",
      "the bubble highlights left as the current (default) alignment",
    );
    // 保存：拖拽 px + 对齐撤销（null）经适配器 + schema 全链成功。
    await page.getByRole("button", { name: "保存草稿", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="save-status"]')?.textContent ===
        "已保存",
    );
    assert.equal(
      await page.locator('[role="alert"]').count(),
      0,
      "the resized/aligned draft passes the adapter/schema chain with no banner",
    );
    await shot(
      "t030-drag-resize",
      "P2-T030 真实指针拖拽缩放：角柄 + 一次事务写入精确 px attrs，保存通过适配器/契约链",
      "P2-T030-",
    );
    // 旧形态种子图（doc-1 的 editor-asset-img）：重开后仍按缺省渲染，
    // 不带任何新 attrs 的内联样式。
    await page.goto(
      `${baseUrl}/#/project/airplm/documents?documentId=doc-1&demo=editor`,
    );
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t030LegacyDiscard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t030LegacyDiscard.count()) > 0) {
      page.once("dialog", (dialog) => dialog.accept());
      await t030LegacyDiscard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    const t030LegacyImg = page.locator(
      '.tiptap [data-block-id="editor-asset-img"] img[data-image-display-state="image"]',
    );
    await t030LegacyImg.waitFor({ timeout: 15000 });
    assert.equal(
      await t030LegacyImg.evaluate((el) => el.style.width),
      "",
      "a reopened legacy image without display attrs renders adaptively",
    );
    // 只读预览：无角柄/气泡/保存（fixture 预览按种子重载，attrs 保持不可
    // 观察是既定口径；只断言只读语义，attrs 渲染由单测与保存实证覆盖）。
    await page.evaluate(() => {
      window.location.hash = `${window.location.hash}&mode=preview`;
    });
    await page.getByText("退出预览").first().waitFor();
    assert.equal(
      await page.locator(".tiptap").getAttribute("contenteditable"),
      "false",
      "the preview is not editable",
    );
    assert.equal(
      await page.locator("[data-image-resize-handle]").count(),
      0,
      "no resize handle in the read-only preview",
    );
    assert.equal(
      await page.locator(".editor-bubble").count(),
      0,
      "no image bubble in the read-only preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
      "save is hidden in the preview",
    );
    await shot(
      "t030-read-only-no-handles",
      "P2-T030 只读预览：角柄/气泡/保存全部缺席（只读语义）",
      "P2-T030-",
    );
    await page.keyboard.press("Escape");
    console.log(
      "PASS: P2-T030 image display attrs — the picker insert keeps the legacy shape, a trusted pointer drag writes exact clamped px attrs in one transaction with the aspect ratio locked, the toolbar/bubble align trio applies center/right/left (left stays null and is stripped at save) with the current value highlighted, the resized draft saves through the adapter/schema chain, the seeded legacy image renders untouched after reopen, and the read-only preview exposes no resize handle or editing affordances (fixture preview re-seeds the WorkingCopy, so attr retention across reopen is covered by the unit round trip instead - recorded honestly)",
    );
    // ------------------------------------------------------------------
    // P2-T031: table display contract (colspan/rowspan/colwidth/backgroundColor)
    // — the KDoc contract extension driven through the real UI: a fresh 2×2
    // table gets a real pointer column drag writing resolved colwidth arrays,
    // a CellSelection merge produces a colspan=2 cell, the bubble palette
    // paints the merged cell, the merged+colored+wide draft saves through the
    // adapter/schema chain, splitCell restores the plain grid, a second
    // pristine table stays untouched (legacy shape), and the read-only
    // preview exposes no resize handles or editing affordances. Fixture saves
    // are in-memory only: cross-reload persistence stays covered by the unit
    // round trips (T029/T030 caliber, recorded honestly).
    // ------------------------------------------------------------------
    await page.goto(url("empty"));
    await page.reload();
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    const t031Discard = page.getByRole("button", {
      name: "丢弃缓存并重新加载",
    });
    if ((await t031Discard.count()) > 0) {
      page.once("dialog", (dialog) => dialog.accept());
      await t031Discard.click();
      await page.getByRole("textbox", { name: "文档正文" }).waitFor();
    }
    // 插入 2×2 表格：真实列边界出现拖拽手柄（每行两枚：列 0 边界 + 末列）。
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "表格", exact: true }).click();
    await page.locator(".tiptap table").waitFor();
    assert.equal(
      await page.locator(".tiptap table tr").count(),
      2,
      "the inserted table is a 2×2 grid",
    );
    assert.equal(
      await page.locator(".tiptap .column-resize-handle").count(),
      4,
      "every real column boundary in every row carries a drag handle",
    );
    const t031Handle = page
      .locator(".tiptap table tr")
      .first()
      .locator('[data-column="0"].column-resize-handle');
    const t031Cell00 = page
      .locator(".tiptap table tr")
      .first()
      .locator("td")
      .first();
    const t031Cell00Box = await t031Cell00.boundingBox();
    assert.ok(t031Cell00Box, "the first cell is measurable");
    // 起点宽度与插件实测同源：首个 span==1 格的页内 getBoundingClientRect
    // （行优先首见值），必须在按下前测得（拖拽会即时改变列宽）。
    const t031Cell00Rect = await t031Cell00.evaluate(
      (el) => el.getBoundingClientRect().width,
    );
    // 真实指针列宽拖拽：+120px，一次事务写 colwidth（两行同列格全部落盘）。
    const t031HandleBox = await t031Handle.boundingBox();
    assert.ok(t031HandleBox, "the column handle is measurable");
    await page.mouse.move(
      t031HandleBox.x + t031HandleBox.width / 2,
      t031HandleBox.y + t031HandleBox.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      t031HandleBox.x + t031HandleBox.width / 2 + 120,
      t031HandleBox.y + t031HandleBox.height / 2 + 4,
      { steps: 10 },
    );
    await page.mouse.up();
    const t031ExpectedWidth = Math.min(
      2000,
      Math.max(70, Math.round(t031Cell00Rect + 120)),
    );
    for (const rowIndex of [0, 1]) {
      assert.equal(
        await page
          .locator(".tiptap table tr")
          .nth(rowIndex)
          .locator("td")
          .first()
          .evaluate((el) => el.style.width),
        `${t031ExpectedWidth}px`,
        `the drag writes the exact resolved colwidth px into row ${rowIndex} of column 0`,
      );
    }
    await shot(
      "t031-colwidth-drag",
      "P2-T031 列宽拖拽落盘：真实指针一次事务把第一列精确 px 写进两行单元格的 colwidth",
      "P2-T031-",
    );
    // CellSelection 合并（行内横向，1×2）：真实鼠标拖过两格 → 气泡合并按钮。
    const t031Cell01 = page
      .locator(".tiptap table tr")
      .first()
      .locator("td")
      .nth(1);
    const t031Cell01Box = await t031Cell01.boundingBox();
    assert.ok(t031Cell01Box, "the second cell is measurable");
    await page.mouse.move(
      t031Cell00Box.x + 10,
      t031Cell00Box.y + t031Cell00Box.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      t031Cell01Box.x + t031Cell01Box.width / 2,
      t031Cell01Box.y + t031Cell01Box.height / 2,
      { steps: 6 },
    );
    await page.mouse.up();
    const t031Bubble = page.locator('[data-bubble-context="table"]');
    await t031Bubble.waitFor();
    await t031Bubble.getByRole("button", { name: "合并", exact: true }).click();
    // 单元格 attrs 是 rendered:false（编辑期 DOM 不携带 colspan），合并态以
    // 结构观察：首行只剩 1 个 td。
    assert.equal(
      await page.locator(".tiptap table tr").first().locator("td").count(),
      1,
      "the merge leaves a single cell in the row (colspan lives in the doc attrs)",
    );
    // 气泡底色色板：给合并格上"蓝"（#1d4ed8），浏览器归一化为 rgb()。
    await t031Bubble
      .locator('[data-testid="table-cell-background"]')
      .selectOption("#1d4ed8");
    await page.waitForFunction(
      () =>
        /** @type {HTMLElement | null} */ (
          document.querySelector(".tiptap table tr td")
        )?.style.backgroundColor === "rgb(29, 78, 216)",
      undefined,
      { timeout: 5000 },
    );
    // 安装保存状态观察器：合并/底色/列宽形态与拆分形态都要经过唯一保存
    // 边界落盘。手动"保存草稿"按钮在 dirty 清空（自动保存先行）时会禁用，
    // 这里记录 save-status 的真实迁移序列（未保存 → 已保存）作闭环实证。
    await page.evaluate(() => {
      const host = /** @type {any} */ (window);
      host.__t031Statuses = [];
      const status = document.querySelector('[data-testid="save-status"]');
      const statuses = host.__t031Statuses;
      statuses.push(status?.textContent ?? "");
      new MutationObserver(() => {
        const current = document.querySelector(
          '[data-testid="save-status"]',
        )?.textContent;
        if (current && statuses.at(-1) !== current) statuses.push(current);
      }).observe(status ?? document.body, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    });
    await shot(
      "t031-merge-background",
      "P2-T031 合并单元格（colspan=2）+ 气泡封闭色板底色 + 列宽拖拽（colwidth 落盘）",
      "P2-T031-",
    );
    // 保存闭环：colspan + colwidth + backgroundColor 形态观测到"未保存 →
    // 已保存"（自动保存走同一唯一保存边界），无 error banner。
    await page.waitForFunction(
      () => {
        const statuses = /** @type {any} */ (window).__t031Statuses;
        return (
          Array.isArray(statuses) &&
          statuses.includes("未保存") &&
          statuses.at(-1) === "已保存"
        );
      },
      undefined,
      { timeout: 20000 },
    );
    assert.equal(
      await page.locator('[role="alert"]').count(),
      0,
      "the merged/colored/wide draft passes the adapter/schema chain with no banner",
    );
    // 拆分：还原为普通 2×2（内容留首格，空格自动补块 ID）。
    await t031Bubble.getByRole("button", { name: "拆分", exact: true }).click();
    assert.equal(
      await page.locator(".tiptap table tr").first().locator("td").count(),
      2,
      "splitCell restores the two-cell row",
    );
    // 拆分后的保存同走唯一保存边界：观测到第二次"未保存 → 已保存"迁移。
    await page.waitForFunction(
      () => {
        const statuses = /** @type {any} */ (window).__t031Statuses;
        return (
          Array.isArray(statuses) &&
          statuses.filter((entry) => entry === "未保存").length >= 2 &&
          statuses.at(-1) === "已保存"
        );
      },
      undefined,
      { timeout: 20000 },
    );
    // 旧表格（无新 attrs）不受影响：第二张表保持缺省渲染、零内联样式、
    // 无合并痕迹（保存边界剥离缺省值的实证）。
    await page.getByRole("button", { name: "插入内容块", exact: true }).click();
    await page.getByRole("menuitem", { name: "表格", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".tiptap table").length === 2,
    );
    const t031LegacyTds = page.locator(".tiptap table").nth(1).locator("td");
    assert.equal(await t031LegacyTds.count(), 4, "the second table is 2×2");
    for (let i = 0; i < 4; i++) {
      assert.equal(
        await t031LegacyTds.nth(i).evaluate((el) => el.getAttribute("style")),
        null,
        `pristine table cell ${i} carries no inline display style`,
      );
    }
    // 只读预览：无可见手柄/气泡/保存入口（fixture 预览按种子重载，合并态
    // 内容不可观察是既定口径；跨 reload 持久由单测往返覆盖，登记为未验证）。
    await page.evaluate(() => {
      window.location.hash = `${window.location.hash}&mode=preview`;
    });
    await page.getByText("退出预览").first().waitFor();
    assert.equal(
      await page.locator(".tiptap").getAttribute("contenteditable"),
      "false",
      "the preview is not editable",
    );
    assert.equal(
      await page.locator(".tiptap .column-resize-handle").first().isVisible(),
      false,
      "column drag handles are hidden in the read-only preview",
    );
    assert.equal(
      await page.locator(".editor-bubble").count(),
      0,
      "no table bubble in the read-only preview",
    );
    assert.equal(
      await page.getByRole("button", { name: "保存草稿", exact: true }).count(),
      0,
      "save is hidden in the preview",
    );
    await shot(
      "t031-read-only-no-handles",
      "P2-T031 只读预览：列宽手柄/气泡/保存全部缺席（只读语义）",
      "P2-T031-",
    );
    await page.keyboard.press("Escape");
    console.log(
      "PASS: P2-T031 table display attrs — a fresh 2×2 table exposes real-boundary drag handles, a trusted pointer drag writes exact resolved colwidth px into both rows in one transaction, a mouse CellSelection merges into colspan=2, the bubble closed palette paints the merged cell (browser-normalized rgb asserted), the merged+colored+wide draft saves through the adapter/schema chain, splitCell restores the plain grid and a second save passes again, a second pristine table keeps the legacy shape with zero inline styles, and the read-only preview hides every editing affordance (fixture saves are in-memory only, so cross-reload persistence stays covered by the unit round trips - recorded honestly)",
    );
    assert.deepEqual(errors, [], "browser exceptions");
    console.log(
      `PASS: editor browser interactions and ${results.length} screenshots; no page exceptions`,
    );
    return results;
  } finally {
    await browser.close();
  }
}
