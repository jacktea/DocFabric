import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chromium } from "playwright";
const fixtureModule = "../apps/admin-web/src/fixtures/editorFixture.ts";
const { FixtureEditorService } = await import(fixtureModule);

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
    if (prefix !== "P2-T007-" && fs.existsSync(file)) {
      const existing = previousReport.find(
        (/** @type {{scenario:string}} */ r) => r.scenario === scenario,
      );
      if (existing) {
        results.push(existing);
        return;
      }
    }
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
    await page.getByRole("textbox", { name: "文档正文" }).waitFor();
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
    await page.getByRole("menu", { name: "插入内容" }).waitFor();
    await page.getByRole("menuitem", { name: "正文文本", exact: true }).click();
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
    const secondHandle = page.getByRole("button", {
      name: `操作块 ${ids[1]}`,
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
    await page
      .getByRole("button", { name: "表格：添加行", exact: true })
      .click();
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
    assert.deepEqual(errors, [], "browser exceptions");
    console.log(
      `PASS: editor browser interactions and ${results.length} screenshots; no page exceptions`,
    );
    return results;
  } finally {
    await browser.close();
  }
}
