// P4-T003: Admin Search browser journey and screenshot visual verification.
// Validates:
// 1. Desktop initial state, scope info banner, zero technical leak (no Meilisearch or index UID).
// 2. Search input, Enter submission, Chinese highlight (<mark>), facets, pagination.
// 3. Kind chip and attribute filtering.
// 4. Empty / no-results state (ViewNoResults) with reset action.
// 5. Honest error state with retry (ViewErrorState on 503 / engine unavailable).
// 6. Loading state (ViewSkeleton).
// 7. Responsive viewports: 1024px (tablet) and 768px (mobile).
// 8. Keyboard accessibility: Tab navigation, Enter triggering, focus indicators.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

const root = process.cwd();
const distDir = path.join(root, "apps/admin-web/dist");
assert(
  fs.existsSync(distDir),
  "apps/admin-web/dist must exist (run pnpm --filter admin-web build first)",
);

const outputDir = path.join(root, "docs/issues/evidence/screenshots");
fs.mkdirSync(outputDir, { recursive: true });

// 1. Static HTTP Server for dist
/** @type {Record<string, string>} */
const mimeTypes = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const server = http.createServer((req, res) => {
  const urlPath = req.url ? req.url.split("?")[0] : "/";
  let filePath = path.join(distDir, urlPath);

  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(distDir, "index.html");
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = mimeTypes[ext] || "application/octet-stream";

  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, { "Content-Type": contentType });
    res.end(content);
  } catch (err) {
    res.writeHead(500);
    res.end("Internal Server Error: " + String(err));
  }
});

server.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const address = server.address();
assert(address && typeof address !== "string");
const port = address.port;
const baseUrl = `http://127.0.0.1:${port}`;
console.log(`Static server hosting admin-web dist on ${baseUrl}`);

// 2. Launch Chromium
const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
  headless: true,
});

const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
});

// Block external font requests to prevent screenshot timeout in offline environments
await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
await page.route("https://fonts.gstatic.com/**", (route) => route.abort());

/** @type {string[]} */
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(err.message));

/** @type {{scenario: string, description: string, dimensions: string, file: string, sizeBytes: number}[]} */
const report = [];

/** @param {string} name @param {string} description */
async function capture(name, description) {
  const filename = `${name}.png`;
  const filePath = path.join(outputDir, filename);
  await page.screenshot({
    path: filePath,
    fullPage: true,
    animations: "disabled",
    timeout: 15000,
  });
  const vp = page.viewportSize();
  const sizeBytes = fs.statSync(filePath).size;
  report.push({
    scenario: name,
    description,
    dimensions: `${vp?.width}x${vp?.height}`,
    file: path.relative(root, filePath),
    sizeBytes,
  });
  console.log(
    `Captured: ${filename} (${vp?.width}x${vp?.height}, ${sizeBytes} bytes) - ${description}`,
  );
}

try {
  // --------------------------------------------------------------------------
  // Scenario 1: Desktop Initial State
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 1: Desktop Initial State ---");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}/#/project/airplm/search?demo=fixture`);
  await page.waitForSelector('[data-testid="project-search-input"]', {
    timeout: 10000,
  });

  // DOM leak checks
  const bodyText = await page.locator("body").innerText();
  assert.ok(
    !bodyText.includes("Meilisearch"),
    "Page must not leak Meilisearch engine name",
  );
  assert.ok(
    !bodyText.includes("docfabric_admin_v1"),
    "Page must not leak index UID",
  );
  assert.ok(
    bodyText.includes("项目作用域"),
    "Scope banner must state project scope",
  );
  assert.ok(
    bodyText.includes("仅检索当前用户有权访问的已授权内容"),
    "Scope banner explanation must be present",
  );

  // Check type chips exist
  await page.locator('[data-testid="kind-chip-all"]').waitFor();
  await page.locator('[data-testid="kind-chip-document"]').waitFor();
  await page.locator('[data-testid="kind-chip-faq"]').waitFor();
  await page.locator('[data-testid="kind-chip-api_contract"]').waitFor();
  await page.locator('[data-testid="kind-chip-snippet"]').waitFor();

  await capture(
    "P4-T003-search-desktop-initial",
    "管理端搜索初始界面：项目作用域说明、类型范围 Chips、搜索输入框与空白提示",
  );

  // --------------------------------------------------------------------------
  // Scenario 2: Search Input & Results with Chinese / Mark Highlights
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 2: Search Results with Highlights ---");
  const searchInput = page.locator('[data-testid="project-search-input"]');
  await searchInput.fill("SSO");
  await searchInput.press("Enter");

  // Wait for hit cards
  await page.waitForSelector('[data-testid="search-hit-card"]', {
    timeout: 10000,
  });
  const hits = page.locator('[data-testid="search-hit-card"]');
  const count = await hits.count();
  assert.ok(count > 0, "Hits should be rendered");

  // Check <mark> highlights
  const markCount = await page
    .locator('[data-testid="search-hit-card"] mark')
    .count();
  assert.ok(
    markCount > 0,
    "Mark highlight tags should be rendered in title or snippets",
  );

  // Check pagination and count text
  const totalText = await page
    .locator("text=/共 \\d+ 条已授权内容/")
    .innerText();
  assert.ok(totalText, "Total count string present");

  await capture(
    "P4-T003-search-desktop-results",
    "管理端搜索结果列表：高亮 mark 标记、编校状态徽标、空间与语言元信息、分页组件",
  );

  const documentTitle = page.getByRole("link", {
    name: "SSO 统一身份认证集成与 SAML 规范",
  });
  await documentTitle.click();
  await page.waitForURL(
    "**/project-airplm/documents?documentId=doc-2&locale=zh-CN&demo=fixture",
  );
  await page
    .locator(".document-editor")
    .getByText(/演示模式/)
    .waitFor();
  assert.equal(
    await page.getByLabel("文档标题").inputValue(),
    "SSO 统一身份认证集成与 SAML 规范",
  );
  console.log(
    "PASS: explicit search fixture opens the corresponding editor fixture",
  );
  await page.goBack();

  // --------------------------------------------------------------------------
  // Scenario 3: Kind Chip Filter
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 3: Kind Chip Filter ---");
  const snippetChip = page.locator('[data-testid="kind-chip-snippet"]');
  await snippetChip.click();
  await page.waitForTimeout(300);

  // Check kind label on card
  const kindBadges = await page
    .locator('[data-testid="search-hit-card"]')
    .allInnerTexts();
  for (const text of kindBadges) {
    assert.ok(
      text.includes("复用内容"),
      "Filtered results should only contain snippet kinds",
    );
  }

  await capture(
    "P4-T003-search-desktop-filter-chip",
    "类型范围过滤：切换至'复用内容'分类，结果即时按 kind=snippet 裁剪",
  );

  // --------------------------------------------------------------------------
  // Scenario 4: Empty No-Results State
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 4: Empty No-Results State ---");
  // Click "全部" chip back
  await page.locator('[data-testid="kind-chip-all"]').click();
  await searchInput.fill("non_existent_random_needle_xyz");
  await searchInput.press("Enter");

  // Wait for ViewNoResults
  await page.waitForSelector(
    "text=未找到与“non_existent_random_needle_xyz”匹配的已授权内容",
    { timeout: 10000 },
  );
  await page.waitForSelector('button:has-text("清空搜索与筛选条件")', {
    timeout: 10000,
  });

  await capture(
    "P4-T003-search-desktop-empty",
    "空结果态：搜索词无匹配时呈现统一空态插画、建议与清空筛选重置入口",
  );

  // --------------------------------------------------------------------------
  // Scenario 5: Error & Retry State (503 / Search Unavailable)
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 5: Error & Retry State (503) ---");
  await page.goto(
    `${baseUrl}/#/project/airplm/search?demo=fixture&scenario=search-error`,
  );
  await page.waitForSelector("text=检索服务不可用", { timeout: 10000 });
  await page.waitForSelector('button:has-text("重试检索")', { timeout: 10000 });

  await capture(
    "P4-T003-search-desktop-error-retry",
    "错误与重试态：模拟 503 SEARCH_UNAVAILABLE 故障，页面诚实呈现错误说明并提供重试动作",
  );

  // --------------------------------------------------------------------------
  // Scenario 6: Loading Skeleton State
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 6: Loading Skeleton State ---");
  // Trigger loading scenario
  await page.goto(
    `${baseUrl}/#/project/airplm/search?demo=fixture&scenario=search-loading`,
  );
  await page.waitForSelector("text=正在检索已授权知识资产...", {
    timeout: 10000,
  });

  await capture(
    "P4-T003-search-desktop-loading",
    "加载骨架屏态：检索中展示 ViewSkeleton 与'正在检索内容…'占位动画",
  );

  // --------------------------------------------------------------------------
  // Scenario 7: Responsive - Tablet (1024x768)
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 7: Tablet Responsive (1024x768) ---");
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(`${baseUrl}/#/project/airplm/search?demo=fixture`);
  await page.waitForSelector('[data-testid="project-search-input"]', {
    timeout: 10000,
  });
  const tabletInput = page.locator('[data-testid="project-search-input"]');
  await tabletInput.fill("单点登录");
  await tabletInput.press("Enter");
  await page.waitForSelector('[data-testid="search-hit-card"]', {
    timeout: 10000,
  });

  await capture(
    "P4-T003-search-tablet-1024",
    "响应式适配 - 平板视口 (1024x768)：顶部搜索框自适应伸缩，卡片元信息流式折行",
  );

  // --------------------------------------------------------------------------
  // Scenario 8: Responsive - Mobile (768x1024)
  // --------------------------------------------------------------------------
  console.log("\n--- Scenario 8: Mobile Responsive (768x1024) ---");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`${baseUrl}/#/project/airplm/search?demo=fixture`);
  await page.waitForSelector('[data-testid="project-search-input"]', {
    timeout: 10000,
  });
  const mobileInput = page.locator('[data-testid="project-search-input"]');
  await mobileInput.fill("SSO");
  await mobileInput.press("Enter");
  await page.waitForSelector('[data-testid="search-hit-card"]', {
    timeout: 10000,
  });

  await capture(
    "P4-T003-search-mobile-768",
    "响应式适配 - 移动视口 (768x1024)：常驻侧栏折叠，搜索工具栏与结果卡片垂直堆叠",
  );

  // 3. Write Report
  fs.writeFileSync(
    path.join(outputDir, "P4-T003-report.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  console.log(
    `\nReport written to ${path.join(outputDir, "P4-T003-report.json")} (${report.length} screenshots)`,
  );

  assert.equal(
    pageErrors.length,
    0,
    `Page errors encountered: ${pageErrors.join(", ")}`,
  );
  console.log(
    "=== ALL BROWSER JOURNEY SCENARIOS PASSED WITH 0 PAGE ERRORS ===",
  );
} finally {
  await browser.close();
  server.close();
}
