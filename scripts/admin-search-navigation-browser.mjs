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
async function serveConsole(base) {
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
    const input = page.getByRole("textbox", { name: "搜索关键词" });
    const launcher = page.getByRole("button", { name: "搜索知识、FAQ、API…" });
    const submitButton = page
      .getByRole("button", { name: "搜索", exact: true })
      .and(page.locator("form button"));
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

    await page.goto(`${app}/overview`);
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await launcher.waitFor();
    assert(
      (await context.cookies()).some(
        (cookie) => cookie.name === "docfabric_session" && cookie.httpOnly,
      ),
    );
    assert(!(await page.getByText("⌘K", { exact: true }).isVisible()));
    await launcher.click();
    await input.and(page.locator(":focus")).waitFor();
    await page.keyboard.insertText("单点登录");
    assert.equal((await submit("单点登录")).status(), 200);
    await hits.filter({ hasText: "单点登录常见故障排查手册" }).waitFor();
    assert((await hits.locator("mark").count()) > 0);
    console.log(
      "PASS: real console login, pointer launch, immediate Chinese input, Enter and highlighted hit",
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
    await page.keyboard.press("Tab");
    await launcher.click();
    await input.and(page.locator(":focus")).waitFor();
    assert.equal(await input.inputValue(), "单点登录");
    assert.equal(await filter.getAttribute("class"), filterStyle);
    assert.deepEqual(await hits.allInnerTexts(), hitText);
    assert.equal(page.url(), filteredUrl);
    console.log(
      "PASS: project search reactivation preserves input, results, type filter and URL",
    );

    await page.goto(`${app}/overview`);
    await launcher.focus();
    await page.keyboard.press("Space");
    await input.and(page.locator(":focus")).waitFor();
    const unmatched = "p4t009zzunmatched";
    await page.keyboard.insertText(unmatched);
    const empty = await submit(unmatched, "button");
    assert.equal(empty.status(), 200);
    assert.equal((await empty.json()).total, 0);
    await page.getByText(`未找到与“${unmatched}”匹配的已授权内容`).waitFor();
    console.log(
      "PASS: keyboard Space activation and submit button show real Core empty state",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${app}/overview`);
    await page.getByRole("button", { name: "打开项目导航" }).click();
    const drawer = page.getByRole("dialog", { name: "项目导航" });
    await drawer.getByRole("button", { name: "搜索", exact: true }).click();
    await drawer.waitFor({ state: "hidden" });
    await input.and(page.locator(":focus")).waitFor();
    assert.equal(await launcher.isVisible(), false);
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
      "PASS: 390px drawer focus handoff and visible result action without hover",
    );

    await page.setViewportSize({ width: 1440, height: 900 });
    const englishTitle = "Single Sign On Enterprise Overview";
    const englishBody =
      "Enterprise single sign on overview and authentication federation details.";
    const documentHash = `#/project/${projectId}/documents?documentId=${docId}&locale=en`;
    for (const via of ["title", "detail"]) {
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
      "PASS: title click and Tab/Enter detail share the exact Project, Document and non-default Locale; real WorkingCopy is shown",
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

    await page.goto(`${app}/search?q=Navigation`);
    const apiCard = hits.filter({ hasText: "Navigation Users API" });
    const [apiRead] = await Promise.all([
      page.waitForResponse((response) =>
        new URL(response.url()).pathname.endsWith(`/api-definitions/${apiId}`),
      ),
      apiCard.getByRole("link", { name: "Navigation Users API" }).click(),
    ]);
    await page.waitForURL(`**/api?apiDefinitionId=${apiId}`);
    assert.equal(apiRead.status(), 200);
    await page.getByRole("heading", { name: "Navigation Users API" }).waitFor();
    console.log(
      "PASS: FAQ detail and API title retain their routes and render authorized Core detail",
    );

    await page.goto(`${app}/search`);
    await input.waitFor();
    setSearchEngineReachable(false);
    await input.fill("Enterprise");
    const unavailable = await submit("Enterprise");
    assert.equal(unavailable.status(), 503);
    assert.equal((await unavailable.json()).code, "SEARCH_UNAVAILABLE");
    await page.getByText("检索服务不可用", { exact: true }).waitFor();
    const errorText = await page.getByTestId("project-search-view").innerText();
    assert.doesNotMatch(errorText, /Meilisearch|docfabric_admin_v1/i);
    setSearchEngineReachable(true);
    const retry = searchResponse("Enterprise");
    await page.getByRole("button", { name: "重试检索" }).click();
    assert.equal((await retry).status(), 200);
    await hits.filter({ hasText: englishTitle }).waitFor();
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
    const trimmed = searchResponse("Enterprise");
    await page.goto(`${app}/search?q=Enterprise`);
    const result = await trimmed;
    assert.equal(result.status(), 200);
    const data = await result.json();
    assert.equal(data.total, 0);
    assert.equal(data.items.length, 0);
    for (const counts of Object.values(data.facets)) {
      assert(Object.values(counts).every((count) => count === 0));
    }
    await page.getByText("未找到与“Enterprise”匹配的已授权内容").waitFor();
    console.log(
      "PASS: official grant removal with hit still indexed; 404 deep link, no draft request or body, and zero search items/total/facets",
    );
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
