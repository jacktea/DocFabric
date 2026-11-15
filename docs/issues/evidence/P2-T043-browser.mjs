import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const project = `${process.env.DOCFABRIC_VISUAL_ORIGIN ?? "http://127.0.0.1:5193"}/#/project/airplm`;
const output = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const routes = {
  document: ["documents?documentId=doc-1", "文档正文", "文档属性"],
  faq: ["faq?faqId=faq-sso-config", "FAQ 答案", "FAQ 属性"],
  snippet: [
    "snippets?snippetId=snp-security-disclaimer",
    "片段正文",
    "属性检查器",
  ],
};
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function open(width, kind, params = "") {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`${project}/${routes[kind][0]}&demo=fixture${params}`);
  return page;
}

async function shot(page, name) {
  if (!output) return;
  await mkdir(output, { recursive: true });
  await page.screenshot({
    path: path.join(output, `${name}.png`),
    animations: "disabled",
  });
}

for (const width of [1440, 1024, 768, 390]) {
  for (const [kind, [, bodyName, title]] of Object.entries(routes)) {
    const page = await open(width, kind);
    try {
      const body = page.getByRole("textbox", { name: bodyName, exact: true });
      await body.waitFor();
      const toggle = page.getByRole("button", { name: "属性", exact: true });
      const drawer = width < 1280;
      const inspector = page.getByRole(drawer ? "dialog" : "complementary", {
        name: title,
        exact: true,
      });
      const geometry = await body.evaluate((el) => {
        const workspace = el.closest(".editor-workspace");
        const toolbar = workspace.querySelector(".editor-actionbar");
        const canvas = workspace.querySelector(".editor-canvas");
        return {
          viewport: document.documentElement.scrollWidth,
          toolbar: toolbar.scrollWidth - toolbar.clientWidth,
          canvas: canvas.clientWidth,
          body: el.getBoundingClientRect().width,
          primary: getComputedStyle(toolbar.querySelector(".editor-primary"))
            .backgroundColor,
        };
      });
      assert(
        geometry.viewport <= width && geometry.toolbar <= 1,
        JSON.stringify(geometry),
      );
      assert(geometry.body > 260, JSON.stringify(geometry));
      if (width < 1024) assert.equal(geometry.canvas, width);
      assert.equal(geometry.primary, "rgb(26, 94, 72)");
      assert.equal(await toggle.getAttribute("aria-expanded"), String(!drawer));
      await shot(page, `after-${kind}-${width}`);

      if (drawer) {
        await toggle.focus();
        await page.keyboard.press("Enter");
        assert.equal(await inspector.getAttribute("aria-modal"), "true");
        const close = inspector.getByRole("button", { name: `收起${title}` });
        await page.waitForFunction(() =>
          document.activeElement?.classList.contains("editor-icon-button"),
        );
        assert(await close.evaluate((el) => el === document.activeElement));
        assert.equal(
          await close.evaluate((el) => getComputedStyle(el).outlineColor),
          "rgb(26, 94, 72)",
        );
        if (width === 390) await shot(page, `drawer-${kind}-390`);
        await page.keyboard.press("Shift+Tab");
        assert(
          await inspector.evaluate((el) => el.contains(document.activeElement)),
        );
        await page.keyboard.press("Tab");
        assert(await close.evaluate((el) => el === document.activeElement));

        // Escape closes the top overlay first, then the properties drawer.
        const nested =
          kind === "document"
            ? inspector.getByRole("button", { name: /添加到集合/ })
            : kind === "snippet"
              ? inspector.getByRole("button", { name: /查看修订历史/ })
              : null;
        if (nested && width === 390) {
          await nested.click();
          const overlay = page.getByRole("dialog", {
            name: kind === "document" ? "添加到集合" : "修订历史与批准",
            exact: true,
          });
          await overlay.waitFor();
          await page.keyboard.press("Escape");
          await overlay.waitFor({ state: "hidden" });
          assert(await inspector.isVisible());
          await page.waitForFunction(
            (element) => element === document.activeElement,
            await nested.elementHandle(),
          );
        }
        await page.keyboard.press("Escape");
        await inspector.waitFor({ state: "hidden" });
        assert(await toggle.evaluate((el) => el === document.activeElement));
      } else {
        await inspector.waitFor();
        await inspector.getByRole("button", { name: `收起${title}` }).click();
        assert(await toggle.evaluate((el) => el === document.activeElement));
        await toggle.click();
        await inspector.waitFor();
      }
      console.log("PASS layout and properties", width, kind, geometry);
    } finally {
      await page.close();
    }
  }
}

{
  const page = await open(1440, "document");
  try {
    const body = page.getByRole("textbox", { name: "文档正文", exact: true });
    const undo = page.getByRole("button", { name: "撤销", exact: true });
    assert(await undo.isDisabled());
    await body.locator('[data-block-id="editor-description"]').click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    const bubble = page.getByRole("toolbar", { name: "文本格式" });
    const bold = bubble.getByRole("button", { name: "加粗", exact: true });
    await bold.waitFor();
    await page.keyboard.press("Shift+Tab");
    assert(await bubble.evaluate((el) => el.contains(document.activeElement)));
    await bold.focus();
    await page.keyboard.press("Enter");
    assert.equal(await bold.getAttribute("aria-pressed"), "true");
    await page.waitForFunction(
      (el) => getComputedStyle(el).color === "rgb(26, 94, 72)",
      await bold.elementHandle(),
    );
    await shot(page, "after-bubble-1440");
    await page.keyboard.press("Escape");
    assert(await body.evaluate((el) => el === document.activeElement));
    await undo.click();
    assert.equal(
      await body.locator('[data-block-id="editor-description"] strong').count(),
      0,
    );

    const toolbar = page.locator(".editor-actionbar");
    const toolbarTop = await toolbar.evaluate(
      (el) => el.getBoundingClientRect().top,
    );
    const canvas = page.locator(".editor-canvas");
    const props = page.getByRole("complementary", { name: "文档属性" });
    await body.click();
    await page.keyboard.press("Control+End");
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Enter");
      await page.keyboard.insertText(`第 ${i + 1} 行滚动验证`);
    }
    await page.keyboard.press("Enter");
    await page.keyboard.press("/");
    await page.keyboard.insertText("表格");
    const slash = page.getByRole("listbox", { name: "斜杠插入面板" });
    await slash.getByRole("option", { name: "表格", exact: true }).waitFor();
    await shot(page, "after-slash-1440");
    const beforeScroll = await canvas.evaluate((el) => el.scrollTop);
    assert(beforeScroll > 0);
    assert.equal(await props.evaluate((el) => el.scrollTop), 0);
    await page.keyboard.press("Enter");
    const grid = page.locator(".table-grid-picker");
    await grid.locator(".grid > div").nth(11).click();
    const table = body.locator("table");
    await table.waitFor();
    assert.equal(await table.locator("tr").count(), 2);
    assert.equal(await table.locator("td, th").count(), 4);
    await table.locator("td, th").first().click();
    await page.getByTitle(/^选中第 1 列/).click();
    await page.locator(".table-pop-toolbar").waitFor();
    await shot(page, "after-table-1440");
    await canvas.evaluate((el) => (el.scrollTop = 0));
    assert.equal(await canvas.evaluate((el) => el.scrollTop), 0);
    assert.equal(
      await toolbar.evaluate((el) => el.getBoundingClientRect().top),
      toolbarTop,
    );
    console.log(
      "PASS document bold, undo, keyboard, slash table insertion and independent long scroll",
    );
  } finally {
    await page.close();
  }
}

{
  const page = await open(390, "faq");
  try {
    const body = page.getByRole("textbox", { name: "FAQ 答案", exact: true });
    await body.locator("p").first().click();
    await page.keyboard.press("Home");
    await page.keyboard.press("Shift+End");
    await page.getByRole("toolbar", { name: "文本格式" }).waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await page.keyboard.press("/");
    await page.keyboard.insertText("表格");
    await page.getByText(/无匹配的插入项/).waitFor();
    assert.equal(await body.locator("table").count(), 0);
    await page.keyboard.press("Escape");
    await page.getByTestId("slash-menu").waitFor({ state: "hidden" });
    console.log(
      "PASS FAQ shares formatter and dismisses an empty restricted slash menu",
    );
  } finally {
    await page.close();
  }
}

for (const [scenario, state] of [
  ["loading", "正在加载编辑器"],
  ["empty", "文档正文"],
  ["error", "无法打开文档"],
  ["unauthorized", "无法打开文档"],
  ["viewer", "文档正文"],
  ["conflict", "文档正文"],
]) {
  const page = await open(390, "document", `&scenario=${scenario}`);
  try {
    if (scenario === "loading") {
      await page.getByRole("status", { name: state }).waitFor();
    } else if (["error", "unauthorized"].includes(scenario)) {
      await page.getByRole("heading", { name: state }).waitFor();
      assert(await page.getByRole("button", { name: "重试加载" }).isEnabled());
    } else {
      const body = page.getByRole("textbox", { name: state });
      await body.waitFor();
      if (scenario === "empty") {
        // ProseMirror renders an empty paragraph with a trailing <br>, so the
        // text content of the blank document is a single newline.
        assert.equal((await body.innerText()).trim(), "");
        assert.equal(await body.locator("p[data-block-id]").count(), 1);
        assert.equal(await body.locator("p").first().textContent(), "");
      } else if (scenario === "viewer") {
        assert.equal(await body.getAttribute("contenteditable"), "false");
        assert(
          await page.getByRole("button", { name: "保存草稿" }).isDisabled(),
        );
        assert.equal(await page.locator(".block-handle").count(), 0);
        await shot(page, "readonly-390");
      } else {
        const title = page.getByRole("textbox", { name: "文档标题" });
        await title.fill("离线验证的本地草稿");
        await page.getByRole("button", { name: "保存草稿" }).click();
        await page.getByRole("button", { name: "比较服务器草稿" }).click();
        const dialog = page.getByRole("dialog");
        await dialog.waitFor();
        await page.keyboard.press("Escape");
        assert.equal(await title.inputValue(), "离线验证的本地草稿");
        await shot(page, "conflict-390");
      }
    }
    await shot(page, `state-${scenario}-390`);
    console.log("PASS fixture editor state", scenario);
  } finally {
    await page.close();
  }
}

assert.deepEqual(errors, []);
await browser.close();
