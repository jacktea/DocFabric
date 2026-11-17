// P4-T009 browser acceptance, called by admin-search-query-core.mjs --browser.
// The console uses a real session cookie over a same-origin Core proxy.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

/** @type {Record<string,string>} */
const mimeTypes = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/** @param {string} base */
export async function serveConsole(base) {
  const dist = path.resolve("apps/admin-web/dist");
  assert(fs.existsSync(path.join(dist, "index.html")), "Build admin-web first");
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    if (url.pathname.startsWith("/api/")) {
      const upstream = http.request(
        url,
        {
          method: req.method,
          headers: req.headers,
        },
        (response) => {
          res.writeHead(response.statusCode ?? 502, response.headers);
          response.pipe(res);
        },
      );
      upstream.on("error", () => {
        res.writeHead(502).end();
      });
      req.pipe(upstream);
      return;
    }
    const file = path.join(
      dist,
      url.pathname === "/" ? "index.html" : url.pathname,
    );
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      mimeTypes[path.extname(file)] ?? "application/octet-stream",
    );
    fs.createReadStream(file).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

/**
 * @param {{base:string, projectId:string, docId:string, faqId:string, apiId:string, email:string, password:string, setSearchEngineReachable:(reachable:boolean) => void, revoke:() => Promise<void>}} options
 */
export async function verifyAdminSearchNavigation(options) {
  const {
    base,
    projectId,
    docId,
    faqId,
    apiId,
    email,
    password,
    setSearchEngineReachable,
    revoke,
  } = options;
  const { server, origin } = await serveConsole(base);
  const screenshotDir = process.env.DOCFABRIC_SEARCH_SCREENSHOTS;
  /** @type {import("playwright").Browser | undefined} */
  let browser;
  try {
    const chrome =
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath: fs.existsSync(chrome) ? chrome : undefined,
    });
    console.log(`Browser: Chromium ${browser.version()}`);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.route("https://fonts.googleapis.com/**", (route) =>
      route.abort(),
    );
    await context.route("https://fonts.gstatic.com/**", (route) =>
      route.abort(),
    );
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    /** @type {string[]} */
    const searchRequests = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.endsWith("/search")) {
        searchRequests.push(url.pathname + url.search);
      }
    });
    /** @type {string[]} */
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    /** @param {string} name */
    async function screenshot(name) {
      if (!screenshotDir) return;
      fs.mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({
        path: path.join(screenshotDir, `P4-T009-${name}.png`),
        animations: "disabled",
      });
    }
    const app = `${origin}/#/project/${projectId}`;
    const searchPath = `/api/v1/projects/${projectId}/search`;
    const input = page
      .locator("main")
      .getByRole("textbox", { name: "搜索关键词", exact: true });
    const desktopInput = page
      .locator("header")
      .getByRole("textbox", { name: "项目快速搜索关键词" });
    const desktopSearchForm = page
      .locator("header")
      .getByRole("search", { name: /^在 .* 中快速搜索$/ });
    const desktopQuick = page.getByRole("region", { name: /^搜索 / });
    const mobileLauncher = page
      .locator("header")
      .getByRole("button", { name: "搜索知识、FAQ、API…" });
    const mobileQuick = page.getByRole("dialog", { name: /^搜索 / });
    const mobileInput = mobileQuick.getByRole("textbox", {
      name: "项目快速搜索关键词",
    });
    const submitButton = page
      .getByRole("button", { name: "搜索", exact: true })
      .and(page.locator("main form button"));
    const hits = page.getByTestId("search-hit-card");
    /** @param {string} term */
    const searchResponse = (term) =>
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.pathname === searchPath && url.searchParams.get("q") === term
        );
      });
    /** @param {string} term @param {"enter" | "button"} [via] */
    async function submit(term, via = "enter") {
      assert.equal(
        await input.inputValue(),
        term,
        `search input on ${page.url()}`,
      );
      const pending = searchResponse(term);
      if (via === "enter") await page.keyboard.press("Enter");
      else await submitButton.click();
      return await pending.catch((error) => {
        throw new Error(
          `Submit ${via} on ${page.url()}, requests: ${searchRequests.join(", ")}`,
          { cause: error },
        );
      });
    }

    /** @param {string} term @param {"enter" | "button"} [via] */
    async function submitQuick(term, via = "enter") {
      if (await mobileInput.isVisible().catch(() => false)) {
        await mobileInput.fill(term);
        const pending = searchResponse(term);
        if (via === "enter") await mobileInput.press("Enter");
        else
          await mobileQuick
            .getByRole("button", { name: "搜索", exact: true })
            .click();
        return await pending;
      }
      await desktopInput.click();
      await desktopInput.fill(term);
      const pending = searchResponse(term);
      if (via === "enter") await desktopInput.press("Enter");
      else
        await desktopSearchForm
          .getByRole("button", { name: "搜索", exact: true })
          .click();
      return await pending;
    }

    await page.goto(`${app}/overview`);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await desktopInput.waitFor();
    assert(
      (await context.cookies()).some(
        (cookie) => cookie.name === "docfabric_session" && cookie.httpOnly,
      ),
    );
    assert(!(await page.getByText("⌘K", { exact: true }).isVisible()));
    const overviewUrl = page.url();
    const requestCount = searchRequests.length;
    await desktopInput.click();
    await desktopInput.and(page.locator(":focus")).waitFor();
    assert.equal(await mobileQuick.count(), 0);
    await page.keyboard.insertText("单点登录");
    assert.equal(searchRequests.length, requestCount);
    const chinese = searchResponse("单点登录");
    await page.keyboard.press("Enter");
    const chineseResult = await chinese;
    assert.equal(chineseResult.status(), 200);
    assert.equal(new URL(chineseResult.url()).searchParams.get("limit"), "6");
    await desktopQuick
      .getByRole("link", { name: /单点登录常见故障排查手册/ })
      .waitFor();
    assert((await desktopQuick.locator("mark").count()) > 0);
    assert.equal(page.url(), overviewUrl);
    assert.equal(await page.getByTestId("project-search-view").count(), 0);
    await screenshot("quick-desktop");
    await desktopQuick
      .getByRole("link", { name: /查看全部 .* 条结果/ })
      .click();
    await desktopQuick.waitFor({ state: "hidden" });
    assert.equal(await input.inputValue(), "单点登录");
    await hits.filter({ hasText: "单点登录常见故障排查手册" }).waitFor();
    assert((await hits.locator("mark").count()) > 0);
    console.log(
      "PASS: real console login, inline desktop query from overview, highlighted snippet popover and explicit transfer to full results",
    );

    const filter = page.getByTestId("kind-chip-document");
    const filtered = page.waitForResponse(
      (response) =>
        response.url().includes(searchPath) &&
        new URL(response.url()).searchParams.get("kind") === "document",
    );
    await filter.click();
    const documentResults = await filtered;
    assert.equal(documentResults.status(), 200);
    await hits.filter({ hasText: "单点登录常见故障排查手册" }).waitFor();
    const hitText = await hits.allInnerTexts();
    const filterStyle = await filter.getAttribute("class");
    const filteredUrl = page.url();
    await desktopInput.click();
    await desktopInput.and(page.locator(":focus")).waitFor();
    await submitQuick("单点登录");
    await desktopQuick.waitFor();
    await page.keyboard.press("Escape");
    await desktopQuick.waitFor({ state: "hidden" });
    await desktopInput.and(page.locator(":focus")).waitFor();
    assert.equal(await input.inputValue(), "单点登录");
    assert.equal(await filter.getAttribute("class"), filterStyle);
    assert.deepEqual(await hits.allInnerTexts(), hitText);
    assert.equal(page.url(), filteredUrl);
    console.log(
      "PASS: quick search on the full search page preserves input, results, filters and URL; Escape closes popover while keeping focus",
    );

    await page.goto(`${app}/overview`);
    const unmatched = "p4t009zzunmatched";
    const empty = await submitQuick(unmatched, "button");
    assert.equal(empty.status(), 200);
    assert.equal((await empty.json()).total, 0);
    await desktopQuick.getByText("未找到匹配的内容。").waitFor();
    await page.mouse.click(15, 500);
    await desktopQuick.waitFor({ state: "hidden" });
    console.log(
      "PASS: inline button submit, real Core empty state and outside dismissal",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${app}/overview`);
    await mobileLauncher.click();
    await mobileInput.and(page.locator(":focus")).waitFor();
    assert.equal((await submitQuick("单点登录")).status(), 200);
    await mobileQuick
      .getByRole("link", { name: /单点登录常见故障排查手册/ })
      .waitFor();
    const panelBounds = await mobileQuick.boundingBox();
    assert(
      panelBounds &&
        panelBounds.x >= 0 &&
        panelBounds.x + panelBounds.width <= 390,
    );
    await screenshot("quick-390");
    await mobileQuick.getByRole("button", { name: "关闭项目搜索" }).click();
    await page.getByRole("button", { name: "打开项目导航" }).click();
    const drawer = page.getByRole("dialog", { name: "项目导航" });
    await drawer.getByRole("button", { name: "搜索", exact: true }).click();
    await drawer.waitFor({ state: "hidden" });
    await input.and(page.locator(":focus")).waitFor();
    assert.equal(await mobileLauncher.isVisible(), true);
    await page.keyboard.insertText("单点登录");
    assert.equal((await submit("单点登录")).status(), 200);
    await hits.first().waitFor();
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth),
      390,
    );
    const detailAtNarrow = hits.first().getByRole("link", { name: "查看详情" });
    assert(await detailAtNarrow.isVisible());
    assert.equal(
      await detailAtNarrow.evaluate((link) => getComputedStyle(link).opacity),
      "1",
    );
    await screenshot("390-search");
    console.log(
      "PASS: 390px quick search and full search drawer handoff with visible result actions",
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    const englishTitle = "Single Sign On Enterprise Overview";
    const englishBody =
      "Enterprise single sign on overview and authentication federation details.";
    const documentHash = `#/project/${projectId}/documents?documentId=${docId}&locale=en`;
    for (const via of ["title", "detail", "quick"]) {
      if (via === "quick") {
        await page.goto(`${app}/overview`);
        assert.equal((await submitQuick("Enterprise")).status(), 200);
        const quickHit = desktopQuick.getByRole("link", {
          name: new RegExp(englishTitle),
        });
        assert.equal(await quickHit.getAttribute("href"), documentHash);
        const draft = page.waitForResponse((response) =>
          response.url().endsWith(`/documents/${docId}/draft?locale=en`),
        );
        await quickHit.press("Enter");
        await page.waitForURL(`**${documentHash}`);
        assert.equal((await draft).status(), 200);
        await desktopQuick.waitFor({ state: "hidden" });
        await page
          .locator(".document-editor")
          .getByText(englishBody, { exact: true })
          .waitFor();
        continue;
      }
      await page.goto(`${app}/search?q=Enterprise`);
      const card = hits.filter({ hasText: englishTitle });
      const title = card.getByRole("link", { name: englishTitle });
      const detail = card.getByRole("link", { name: "查看详情" });
      assert.equal(await title.getAttribute("href"), documentHash);
      assert.equal(await detail.getAttribute("href"), documentHash);
      if (via === "title") await screenshot("desktop-search");
      const draft = page.waitForResponse((response) =>
        response.url().endsWith(`/documents/${docId}/draft?locale=en`),
      );
      if (via === "title") {
        await title.click();
      } else {
        await title.focus();
        await page.keyboard.press("Tab");
        await detail.and(page.locator(":focus-visible")).waitFor();
        await page.keyboard.press("Enter");
      }
      await page.waitForURL(`**${documentHash}`);
      assert.equal((await draft).status(), 200);
      await page
        .locator(".document-editor")
        .getByText(englishBody, { exact: true })
        .waitFor();
    }
    console.log(
      "PASS: full result title and details, and keyboard activation of quick results, open the exact document and non-default locale",
    );

    const editorUrl = page.url();
    const editorBody = page
      .locator(".document-editor .tiptap[contenteditable=true]")
      .first();
    const edit = " In-progress editing text.";
    await editorBody.press("End");
    await page.keyboard.insertText(edit);
    await desktopInput.click();
    await desktopInput.and(page.locator(":focus")).waitFor();
    let release = () => {};
    const holdRequest = new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    await page.route(
      `**${searchPath}?q=Navigation&limit=6`,
      async (route) => {
        await holdRequest;
        await route.continue();
      },
      { times: 1 },
    );
    const fromEditor = submitQuick("Navigation");
    try {
      await desktopQuick.getByRole("status").getByText("正在搜索…").waitFor();
    } finally {
      release();
    }
    assert.equal((await fromEditor).status(), 200);
    await desktopQuick
      .getByRole("link", { name: /Navigation Users API/ })
      .waitFor();
    await page.keyboard.press("Escape");
    await desktopQuick.waitFor({ state: "hidden" });
    assert.equal(page.url(), editorUrl);
    assert((await editorBody.innerText()).includes(edit.trim()));
    console.log(
      "PASS: document editor stays mounted with edits through quick search loading, results and closing",
    );

    await page.goto(`${app}/search?q=单点登录常见问题`);
    const faqCard = hits.filter({
      has: page.getByRole("link", { name: "单点登录常见问题", exact: true }),
    });
    await faqCard.waitFor();
    const [faqRead, faqDraft] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith(`/faqs/${faqId}`),
      ),
      page.waitForResponse((response) =>
        response.url().endsWith(`/faqs/${faqId}/draft?locale=zh-CN`),
      ),
      faqCard.getByRole("link", { name: "查看详情" }).click(),
    ]);
    await page.waitForURL(`**/faq?faqId=${faqId}`);
    assert.equal(faqRead.status(), 200);
    assert.equal(faqDraft.status(), 200);
    assert.equal((await faqDraft.json()).question, "单点登录常见问题");
    await page.getByTestId("faq-save-status").waitFor();

    assert.equal(
      (await submitQuick("Federated login questions")).status(),
      200,
    );
    const englishFaqDraft = page.waitForResponse((response) =>
      response.url().endsWith(`/faqs/${faqId}/draft?locale=en`),
    );
    await desktopQuick
      .getByRole("link", { name: /Federated login questions/ })
      .click();
    await page.waitForURL(`**/faq?faqId=${faqId}&locale=en`);
    const englishFaq = await englishFaqDraft;
    assert.equal(englishFaq.status(), 200);
    assert.equal(
      (await englishFaq.json()).question,
      "Federated login questions",
    );
    await page.getByTestId("faq-save-status").waitFor();

    assert.equal((await submitQuick("Navigation")).status(), 200);
    const [apiRead] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith(`/api-definitions/${apiId}`),
      ),
      desktopQuick.getByRole("link", { name: /Navigation Users API/ }).click(),
    ]);
    await page.waitForURL(`**/api?apiDefinitionId=${apiId}`);
    assert.equal(apiRead.status(), 200);
    await page.getByRole("heading", { name: "Navigation Users API" }).waitFor();
    console.log(
      "PASS: full search FAQ and quick search English FAQ and API hits render exact authorized Core detail",
    );

    setSearchEngineReachable(false);
    const unavailable = await submitQuick("Enterprise");
    assert.equal(unavailable.status(), 503);
    assert.equal((await unavailable.json()).code, "SEARCH_UNAVAILABLE");
    await desktopQuick
      .getByRole("alert")
      .getByText("检索服务不可用，请稍后重试。")
      .waitFor();
    const errorText = await desktopQuick.innerText();
    assert.doesNotMatch(errorText, /Meilisearch|docfabric_admin_v1/i);
    setSearchEngineReachable(true);
    const retry = searchResponse("Enterprise");
    await desktopQuick.getByRole("button", { name: "重试检索" }).click();
    assert.equal((await retry).status(), 200);
    await desktopQuick
      .getByRole("link", { name: new RegExp(englishTitle) })
      .waitFor();
    console.log(
      "PASS: interrupted Meilisearch connection returns Core 503 and friendly UI; reconnect and retry recover",
    );

    await revoke();
    const requested = /** @type {string[]} */ ([]);
    page.on("request", (request) => requested.push(request.url()));
    const denial = page.waitForResponse((response) =>
      response.url().endsWith(`/documents/${docId}`),
    );
    await page.goto(`${origin}/${documentHash}`);
    const denied = await denial;
    assert.equal(denied.status(), 404);
    const deniedBody = await denied.text();
    assert.equal(JSON.parse(deniedBody).code, "NOT_FOUND");
    assert(
      !deniedBody.includes(englishTitle) && !deniedBody.includes(englishBody),
    );
    await page.getByRole("heading", { name: "无法打开文档" }).waitFor();
    await page.getByText("文档不存在或不可见").waitFor();
    assert(!requested.some((url) => url.includes(`/documents/${docId}/draft`)));
    assert(!(await page.locator("body").innerText()).includes(englishBody));
    const result = await submitQuick("Enterprise");
    assert.equal(result.status(), 200);
    const data = await result.json();
    assert.equal(data.total, 0);
    assert.equal(data.items.length, 0);
    for (const counts of Object.values(data.facets)) {
      assert(Object.values(counts).every((count) => count === 0));
    }
    await desktopQuick.getByText("未找到匹配的内容。").waitFor();
    assert.equal(await desktopQuick.getByRole("link").count(), 0);
    console.log(
      "PASS: official grant removal with hit still indexed; 404 deep link, no draft request or body, and zero search items/total/facets",
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
