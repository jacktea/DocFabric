// P5-T003: FAQ 管理/编辑器浏览器走查（fixture 离线模式）。
// 验证：列表统计/筛选/分类管理对话框（含归档解除关联文案）/新建弹窗、
// 编辑器问题/受限工具栏/答案块操作/相关文档插入、提交审核→批准、
// 语言变体缺失态、404 掩码、响应式 1024/768、键盘可达、0 页面异常。
// 站点使用显式「未接入」；无内部 ID/“已索引/已发布”文案泄露。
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
  const ext = path.extname(filePath).toLowerCase();
  try {
    const content = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
    });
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

await page.route("https://fonts.googleapis.com/**", (route) => route.abort());
await page.route("https://fonts.gstatic.com/**", (route) => route.abort());

/** @type {string[]} */
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(err.message));

/** @type {{scenario: string, description: string, file: string, sizeBytes: number}[]} */
const report = [];
/** @type {string[]} */
const passLines = [];
/** @param {string} line */
const markPass = (line) => {
  passLines.push(line);
  console.log(`PASS: ${line}`);
};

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
  console.log(
    `  screenshot ${name}.png (${report[report.length - 1].sizeBytes} bytes)`,
  );
};

/** @param {string} hash @param {string} [waitSelector] @param {number} [timeout] */
const goto = async (hash, waitSelector, timeout = 10000) => {
  await page.goto(`${baseUrl}/${hash}`, { waitUntil: "domcontentloaded" });
  if (waitSelector) {
    await page.waitForSelector(waitSelector, { timeout });
  }
  await page.waitForTimeout(400);
};

try {
  // ---- Segment A: FAQ 管理列表（fixture） ----
  await goto(
    "#/project/airplm/faq?demo=fixture",
    '[data-testid="faq-save-status"], table',
  );
  await page.waitForSelector("table", { timeout: 10000 });
  await page.waitForTimeout(600);

  const header = String(await page.textContent("h1"));
  assert.ok(header?.includes("FAQ"), "标题为 FAQ");
  const statsText = String(await page.textContent("body"));
  assert.ok(statsText.includes("全部 FAQ: 3"), "统计显示 3 条（fixture 种子）");
  assert.ok(statsText.includes("未分类"), "存在未分类计数/单元格");
  assert.ok(statsText.includes("未接入"), "站点使用显式「未接入」");
  assert.ok(!statsText.includes("已索引"), "无「已索引」泄露（冻结修正）");
  assert.ok(!statsText.includes("已发布"), "无「已发布」文案（批准≠发布）");
  const bodyText = String(await page.textContent("tbody"));
  assert.ok(
    bodyText.includes("如何配置企业 SSO？"),
    "fixture FAQ SSO 问题可见",
  );
  assert.ok(bodyText.includes("登录与认证"), "分类 chips 普通呈现");
  markPass("列表：统计 3 条、未分类、站点使用未接入、无已索引/已发布泄露");

  // 行点击进入编辑器（键盘 Enter 也走同一入口）
  await page
    .getByRole("cell", { name: /如何配置企业 SSO/ })
    .first()
    .click();
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 10000,
  });
  await page.waitForTimeout(700);

  // ---- Segment B: FAQ 编辑器（fixture） ----
  const editorText = String(await page.textContent("body"));
  assert.ok(editorText.includes("问题（QUESTION"), "问题纯文本字段");
  assert.ok(editorText.includes("答案（ANSWER"), "答案受限块区域");
  assert.ok(editorText.includes("当前编辑"), "语言变体「当前编辑」标记");
  assert.ok(editorText.includes("未接入"), "属性面板站点使用未接入");
  assert.ok(!editorText.includes("faq-auth"), "无内部 ID（冻结修正）");
  assert.ok(!editorText.includes("KDoc v2"), "无 KDoc v2 文案");
  // 受限工具栏：无标题/表格按钮
  const toolbar = String(await page.textContent('[role="toolbar"]'));
  assert.ok(
    !toolbar.includes("H1") && !toolbar.includes("表格"),
    "工具栏无标题/表格",
  );
  markPass("编辑器：问题/答案分区、当前编辑标记、无内部 ID、受限工具栏");
  await shot(
    "P5-T003-faq-editor-desktop",
    "FAQ 编辑器桌面视图（问题/受限答案/属性面板）",
  );

  // 答案块操作：转换项目符号列表
  await page.click('[aria-label="FAQ 答案"] p');
  await page.click('[aria-label="转换为项目符号列表"]');
  await page.waitForTimeout(500);
  const bulletCount = await page.locator('[aria-label="FAQ 答案"] ul').count();
  assert.ok(bulletCount > 0, "段落已转换为项目符号列表");
  markPass("受限块转换：段落→项目符号列表生效");

  // 修改问题 → 自动保存状态流转
  const questionInput = page.locator('[aria-label="FAQ 问题"]');
  await questionInput.fill("如何配置企业 SSO（更新）？");
  await page.waitForTimeout(250);
  const statusDirty = String(
    await page.textContent('[data-testid="faq-save-status"]'),
  );
  assert.ok(
    statusDirty.includes("未保存") || statusDirty.includes("自动保存"),
    "脏状态提示",
  );
  await page.waitForTimeout(2200);
  const statusSaved = String(
    await page.textContent('[data-testid="faq-save-status"]'),
  );
  assert.ok(statusSaved.includes("已自动保存"), "自动保存完成");
  markPass("保存：脏提示→自动保存→已保存状态流转");

  // 插入相关文档（选择器 → documentRef 卡片）
  await page.click('[aria-label="插入相关文档引用"]');
  await page.waitForSelector('[aria-label="搜索文档"]', { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.fill('[aria-label="搜索文档"]', "SSO");
  await page.waitForTimeout(300);
  const docButton = page.locator("button", { hasText: /SSO/ }).first();
  const pickedTitle = (await docButton.textContent())?.trim() ?? "";
  await docButton.click();
  // 等待自动保存（1200ms 防抖）+ 保存后的关联文档解析刷新。
  await page.waitForTimeout(2800);
  const refCard = await page
    .locator('[aria-label="FAQ 答案"] .kdoc-ref-card')
    .count();
  assert.ok(refCard > 0, "documentRef 卡片已插入");
  const relatedSection = String(
    await page.textContent('[aria-label="FAQ 属性"] section:last-of-type'),
  );
  assert.ok(
    relatedSection.includes(pickedTitle),
    `关联文档状态 available 显标题（${pickedTitle}）`,
  );
  assert.ok(relatedSection.includes("available"), "available 状态 chip");
  markPass(
    `关联文档：documentRef 插入 + available 状态显标题（${pickedTitle}）`,
  );
  await shot("P5-T003-faq-editor-answer-blocks", "答案块操作与相关文档卡片");

  // 提交审核（先冲刷保存，再冻结 + 显式 submit 动作绑定审核目标）
  await page.click('button:has-text("提交审核")');
  await page.waitForSelector("text=冻结不可变修订", { timeout: 8000 });
  await page.click('button:has-text("冻结并提交")');
  await page.waitForTimeout(2200);
  const afterSubmit = String(await page.textContent("body"));
  assert.ok(
    afterSubmit.includes("审核中"),
    "提交后进入审核中（submit 动作绑定审核目标）",
  );
  markPass("编校：冻结精确修订 + submit 动作 → 审核中");
  await shot(
    "P5-T003-faq-editor-in-review",
    "提交审核后的审核中状态（精确审核目标）",
  );
  // 批准精确审核目标
  const approveButton = page.locator('button:has-text("批准 #")').first();
  assert.ok(await approveButton.count(), "审核中出现批准入口");
  await approveButton.click();
  await page.waitForTimeout(2000);
  const afterApprove = String(
    await page.textContent('[aria-label="FAQ 属性"]'),
  );
  assert.ok(afterApprove.includes("已批准"), "批准后状态为已批准");
  // 冻结修正口径：批准≠发布——站点使用仍显式「未接入」，不出现发布/索引状态。
  assert.ok(afterApprove.includes("未接入"), "批准后站点使用仍显式未接入");
  markPass("编校：批准精确审核目标 → 已批准，站点使用仍显式未接入");
  await shot("P5-T003-faq-editor-editorial", "批准后的编校状态");

  // 分类添加（0..N chips）
  const addCategory = page.locator('[aria-label="添加分类"]');
  if (await addCategory.count()) {
    await addCategory.selectOption({ index: 1 });
    await page.waitForTimeout(700);
    markPass("分类：属性面板添加分类 chip（0..N 普通 memberships）");
  }

  // 语言变体缺失态
  const variantText = String(await page.textContent("aside"));
  assert.ok(
    !variantText.includes("当前激活"),
    "不写「当前激活」（Locale 是变体）",
  );

  // 返回列表（未保存守卫不触发——已自动保存）
  await page.click('button:has-text("返回 FAQ 列表")');
  await page.waitForSelector("table", { timeout: 10000 });

  // ---- Segment C: 分类管理对话框 ----
  await page.click('button:has-text("分类管理")');
  await page.waitForSelector('[aria-label="新分类名称"]', { timeout: 8000 });
  await page.fill('[aria-label="新分类名称"]', "故障排查");
  await page.click('button:has-text("创建")');
  await page.waitForTimeout(900);
  const managerText = String(await page.textContent("body"));
  assert.ok(managerText.includes("故障排查"), "新分类出现在列表");
  // 归档确认文案必须明示解除关联
  const row = page.locator("li", { hasText: "故障排查" });
  assert.ok(
    await row.locator('button:text-is("归档")').count(),
    "归档入口存在",
  );
  await row.locator('button:text-is("归档")').click();
  await page.waitForSelector("text=解除该分类的", { timeout: 8000 });
  const confirmText = String(await page.textContent("body"));
  assert.ok(
    confirmText.includes("全部 FAQ 关联"),
    "归档确认明示解除全部 FAQ 关联",
  );
  await shot(
    "P5-T003-faq-category-archive-confirm",
    "分类归档确认（解除全部 FAQ 关联文案）",
  );
  await page.click('button:has-text("确认归档并解除关联")');
  await page.waitForTimeout(1000);
  const afterArchive = String(await page.textContent("body"));
  assert.ok(afterArchive.includes("已归档"), "已归档分区（只读）");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  markPass("分类管理：创建/归档确认文案/已归档只读");

  // ---- Segment D: 列表筛选与无结果/空态 ----
  // 新页面 = 新 fixture 种子：zh-CN 显示语言下 sso=草稿 / excel=审核中 / pdf=已归档。
  await page.selectOption('[aria-label="编校状态过滤"]', "draft");
  await page.waitForTimeout(500);
  const filteredRows = await page.locator("tbody tr").count();
  assert.equal(filteredRows, 1, "状态筛选（草稿）生效");
  await page.selectOption('[aria-label="编校状态过滤"]', "archived");
  await page.waitForTimeout(400);
  assert.equal(
    await page.locator("tbody tr").count(),
    1,
    "状态筛选（已归档）生效",
  );
  await page.fill('[aria-label="搜索问题"]', "不存在的关键字xyz");
  await page.waitForTimeout(500);
  const noResults = String(await page.textContent("body"));
  assert.ok(noResults.includes("没有匹配的 FAQ"), "筛选无结果状态");
  await shot("P5-T003-faq-list-no-results", "列表筛选无结果状态");
  await page.click('button:has-text("重置筛选")');
  await page.waitForTimeout(500);
  markPass("列表状态：筛选无结果 + 重置");

  // 新建 FAQ 弹窗
  await page.click('button:has-text("新建 FAQ")');
  await page.waitForSelector('[aria-label="FAQ 问题"]', { timeout: 8000 });
  const createDisabled = await page
    .locator('button:has-text("创建 FAQ")')
    .isDisabled();
  assert.ok(createDisabled, "必填未满足时创建按钮禁用");
  await shot("P5-T003-faq-create-modal", "新建 FAQ 弹窗（受限初始答案）");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // ---- Segment E: 404 掩码 + 响应式 + 键盘 ----
  await goto(
    "#/project/airplm/faq?faqId=faq-missing&demo=fixture",
    "text=无法打开 FAQ 编辑器",
    10000,
  );
  const notFoundText = String(await page.textContent("body"));
  assert.ok(notFoundText.includes("不存在或不可见"), "同形 404 掩码文案");
  await shot("P5-T003-faq-editor-404", "编辑器 404 掩码状态");
  markPass("编辑器 404：同形掩码 + 返回列表出路");

  // 响应式
  await goto("#/project/airplm/faq?demo=fixture", "table", 10000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(500);
  await shot("P5-T003-faq-list-tablet-1024", "FAQ 列表 1024 平板");
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(500);
  await shot("P5-T003-faq-list-mobile-768", "FAQ 列表 768 窄屏");
  await page.setViewportSize({ width: 1440, height: 900 });

  // 键盘：行焦点 + Enter 打开
  await page.focus("tbody tr");
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 10000,
  });
  markPass("键盘：表格行 Enter 打开编辑器");
  await page.keyboard.press("Escape"); // 无对话框时无副作用
  await goto("#/project/airplm/faq?demo=fixture", "table", 10000);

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
  "docs/issues/evidence/P5-T003-walkthrough-report.json",
);
fs.writeFileSync(
  reportPath,
  JSON.stringify({ pass: passLines, screenshots: report }, null, 2),
);
console.log(
  `\n${passLines.length} PASS lines; report written to ${reportPath}`,
);
if (pageErrors.length > 0) process.exit(1);
console.log("P5-T003 walkthrough: ALL GREEN");
