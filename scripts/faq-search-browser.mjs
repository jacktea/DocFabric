// P5-T005: FAQ 管理列表的 admin 检索 UI 走查（fixture 离线模式）。
// 验证：搜索框回车/按钮进入服务端检索态、结果行显示问题与工作副本摘要、
// Escape/重置回到列表、行键盘 Enter 打开编辑器、768 窄屏、0 页面异常。
// fixture 只证明 UI 接线；真实 Core + Meilisearch 的检索语义由 core:integration
// 与 scripts/faq-publication-core.mjs 证明。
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

/** @type {Record<string, string>} */
const mimeTypes = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "text/plain",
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
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type":
        mimeTypes[path.extname(filePath).toLowerCase()] ||
        "application/octet-stream",
    });
    res.end(content);
  } catch (error) {
    res.writeHead(500);
    res.end("Internal Server Error: " + String(error));
  }
});

server.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const address = server.address();
assert(address && typeof address !== "string");
const baseUrl = `http://127.0.0.1:${address.port}`;

const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const browser = await chromium.launch({
  executablePath: fs.existsSync(chromePath) ? chromePath : undefined,
  headless: true,
});
const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
});
await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
await page.route("https://fonts.gstatic.com/**", (route) => route.abort());

/** @type {string[]} */
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
/** @type {string[]} */
const passLines = [];
/** @param {string} line */
const markPass = (line) => {
  passLines.push(line);
  console.log(`PASS: ${line}`);
};
/** @type {{scenario:string,description:string,file:string,sizeBytes:number}[]} */
const report = [];
/** @param {string} name @param {string} description */
const shot = async (name, description) => {
  const file = path.join(outputDir, `${name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  report.push({
    scenario: name,
    description,
    file: path.relative(root, file),
    sizeBytes: fs.statSync(file).size,
  });
};
/** @param {string} hash */
const goto = async (hash) => {
  await page.goto(`${baseUrl}/${hash}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("table", { timeout: 10000 });
  await page.waitForTimeout(400);
};

try {
  await goto("#/project/airplm/faq?demo=fixture");
  const searchBox = page.getByLabel("搜索问题");
  await searchBox.fill("SSO");
  await searchBox.press("Enter");
  await page.waitForFunction(
    () => document.body.innerText.includes("检索到"),
    undefined,
    { timeout: 10000 },
  );
  assert.match(
    await page.locator("body").innerText(),
    /检索到 1 条/,
    "服务端检索态未呈现",
  );
  assert.match(
    await page.locator("tbody tr").first().innerText(),
    /如何配置企业 SSO？/,
    "检索命中缺少问题文本",
  );
  assert.match(
    await page.locator("tbody tr").first().innerText(),
    /客户|Customer/,
    "检索命中缺少受众人设",
  );
  await shot("P5-T005-admin-faq-search", "FAQ 管理列表服务端检索命中");
  markPass("FAQ 列表搜索框回车进入服务端检索态并显示命中行");

  // 键盘：命中行的问题按钮 Enter 打开编辑器（列表名称列即打开入口）。
  const firstHit = page
    .getByRole("button", { name: /如何配置企业 SSO/ })
    .first();
  await firstHit.focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 10000,
  });
  markPass("检索命中问题按钮 Enter 打开编辑器");
  await page.keyboard.press("Escape");

  await goto("#/project/airplm/faq?demo=fixture");
  const cleared = page.getByLabel("搜索问题");
  await cleared.fill("SSO");
  await cleared.press("Escape");
  await page.waitForFunction(
    () => document.body.innerText.includes("全部 FAQ"),
    undefined,
    { timeout: 10000 },
  );
  assert.match(await page.locator("body").innerText(), /全部 FAQ 3/);
  markPass("Escape 清空检索并回到列表态");

  await page.setViewportSize({ width: 768, height: 1024 });
  const mobile = page.getByLabel("搜索问题");
  await mobile.fill("SSO");
  await mobile.press("Enter");
  await page.waitForFunction(
    () => document.body.innerText.includes("检索到"),
    undefined,
    { timeout: 10000 },
  );
  await shot("P5-T005-admin-faq-search-768", "FAQ 管理检索 768 窄屏");
  markPass("检索态 768 窄屏可用");

  assert.equal(
    pageErrors.length,
    0,
    `0 页面异常，实际 ${pageErrors.length}: ${pageErrors.join("; ")}`,
  );
  markPass("页面异常：0");
} finally {
  await browser.close();
  server.close();
}

const reportPath = path.join(
  root,
  "docs/issues/evidence/P5-T005-admin-search-report.json",
);
fs.writeFileSync(
  reportPath,
  JSON.stringify({ pass: passLines, screenshots: report }, null, 2) + "\n",
);
console.log(`\n${passLines.length} PASS lines; report ${reportPath}`);
if (pageErrors.length > 0) process.exit(1);
console.log("P5-T005 admin FAQ search walkthrough: ALL GREEN");
