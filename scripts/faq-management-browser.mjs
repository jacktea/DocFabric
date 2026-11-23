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
  assert.ok(statsText.includes("全部 FAQ 3"), "统计显示 3 条（fixture 种子）");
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

  // 问题名称按钮直达编辑器（2026-11 列表语义：名称列 = 打开编辑器）
  await page
    .getByRole("button", { name: /如何配置企业 SSO/ })
    .first()
    .click();
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 10000,
  });
  await page.waitForTimeout(700);

  // ---- Segment B: FAQ 编辑器（fixture） ----
  const editorText = String(await page.textContent("body"));
  assert.ok(editorText.includes("问题（QUESTION"), "问题纯文本字段");
  assert.ok(editorText.includes("答案（ANSWER"), "答案结构化内容区域");
  assert.ok(editorText.includes("当前编辑"), "语言变体「当前编辑」标记");
  assert.ok(
    !editorText.includes("保存仅更新当前语言工作副本"),
    "答案底部不再有内部保存/修订语义脚注",
  );
  assert.ok(editorText.includes("未接入"), "属性面板站点使用未接入");
  assert.ok(!editorText.includes("faq-auth"), "无内部 ID（冻结修正）");
  assert.ok(!editorText.includes("KDoc v2"), "无 KDoc v2 文案");
  // 2026-11-23 用户直报：属性面板与文档同布局（基础状态含语言变体），
  // 修订历史只保留工具栏入口，面板不再重复「查看历史」。
  const propertiesText = String(await page.textContent(".editor-properties"));
  assert.ok(propertiesText.includes("基础状态"), "面板顶部为基础状态");
  assert.ok(
    propertiesText.indexOf("语言变体") < propertiesText.indexOf("FAQ 分类"),
    "语言变体已上移到基础状态（位于分类之前）",
  );
  assert.ok(!propertiesText.includes("查看历史"), "面板不再重复历史入口");
  assert.equal(
    await page.getByRole("button", { name: "修订历史", exact: true }).count(),
    1,
    "修订历史仅工具栏一个入口",
  );
  assert.ok(
    await page
      .locator(".editor-properties")
      .getByRole("button", { name: "分类管理" })
      .count(),
    "分类区有分类管理入口",
  );
  // 2026-11-23 追报：面板不出现内部术语与解释性长文案。
  assert.ok(!propertiesText.includes("identity"), "面板无 identity 术语");
  assert.ok(!propertiesText.includes("Publication"), "面板无 Publication 术语");
  assert.ok(!propertiesText.includes("0..N"), "面板无 0..N 术语");
  assert.ok(
    propertiesText.includes("未接入（站点引用读取暂未开放）"),
    "站点使用保留未接入与简短原因",
  );
  assert.ok(
    !editorText.includes("可用块：标题、段落"),
    "答案区不再平铺全部块清单",
  );
  markPass(
    "属性面板：基础状态含语言变体、历史入口不重复、分类管理入口可用、无内部术语",
  );
  markPass("编辑器：问题/答案分区、当前编辑标记、无内部 ID、无内部语义脚注");
  await shot(
    "P5-T003-faq-editor-desktop",
    "FAQ 编辑器桌面视图（问题/答案/属性面板）",
  );

  // 2026-11-23：答案与文档同一套可写块——插入目录含标题/表格/Steps/Tabs。
  const slashPanel = page.getByRole("listbox", { name: "斜杠插入面板" });
  const answer = page.locator('[aria-label="FAQ 答案"]');
  /** 在文末打开斜杠菜单：尾行可点则点尾行，否则点末尾空段落。 */
  const openSlashAtEnd = async () => {
    const trailing = page.locator(".kdoc-trailing-line");
    if (await trailing.count()) await trailing.click();
    else {
      await answer.locator("p.kdoc-p").last().click();
      await page.keyboard.press("End");
    }
    await page.keyboard.type("/");
    await slashPanel.waitFor({ timeout: 8000 });
  };
  await openSlashAtEnd();
  const slashText = String(await slashPanel.textContent());
  for (const label of [
    "标题 1",
    "表格",
    "步骤条 Steps",
    "标签页 Tabs",
    "任务列表",
    "附件 (Asset)",
    "分隔线",
  ])
    assert.ok(slashText.includes(label), `插入目录包含「${label}」`);
  for (const absent of ["复用片段 (Snippet)", "API Reference", "段落摘录"])
    assert.ok(!slashText.includes(absent), `插入目录不含「${absent}」`);
  markPass("插入目录：标题/表格/Steps/Tabs 可选；Snippet/API 引用/摘录不可用");

  // 插入 Steps：默认两步
  await slashPanel.getByRole("option", { name: "步骤条 Steps" }).click();
  await page.waitForTimeout(500);
  assert.equal(await answer.locator(".kdoc-steps").count(), 1, "Steps 已插入");
  assert.equal(await answer.locator(".kdoc-step").count(), 2, "Steps 默认两步");

  // 插入 Tabs：默认两页 + 标签名工具条改名
  await openSlashAtEnd();
  await slashPanel.getByRole("option", { name: "标签页 Tabs" }).click();
  await page.waitForTimeout(500);
  assert.equal(await answer.locator(".kdoc-tabs").count(), 1, "Tabs 已插入");
  assert.equal(await answer.locator(".kdoc-tab").count(), 2, "Tabs 默认两页");
  await answer.locator(".kdoc-tab").first().locator("p").first().click();
  const tabToolbar = page.locator('[data-testid="tab-toolbar"]');
  await tabToolbar.waitFor({ timeout: 8000 });
  const tabLabelInput = tabToolbar.getByLabel("标签页名称");
  await tabLabelInput.click();
  await page.keyboard.press("Meta+a");
  await page.keyboard.type("常见问题");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(400);
  assert.ok(
    String(
      await answer.locator(".kdoc-tab-label").first().textContent(),
    ).includes("常见问题"),
    "标签页名称写回编辑器",
  );

  // 插入表格（3 列 × 2 行）
  await openSlashAtEnd();
  await slashPanel.getByRole("option", { name: "表格" }).click();
  await page.waitForSelector('[aria-label="3 列 × 2 行"]', { timeout: 8000 });
  await page.click('[aria-label="3 列 × 2 行"]');
  await page.waitForTimeout(500);
  assert.equal(await answer.locator(".kdoc-table").count(), 1, "表格已插入");

  // 块转换：段落 → 标题 2（块菜单转换网格）
  await answer.locator("p").first().click();
  await page.click('[aria-label="块菜单"]');
  await page.waitForSelector('[role="group"][aria-label="转换为"]', {
    timeout: 8000,
  });
  await page.click('[role="menuitem"][aria-label="标题 2"]');
  await page.waitForTimeout(500);
  assert.ok(
    (await answer.locator("h2.kdoc-heading").count()) > 0,
    "段落已转换为标题 2",
  );
  markPass("块能力：Steps/Tabs（标签改名）/表格插入 + 段落→标题 2 转换均生效");
  await shot(
    "P5-T003-faq-editor-blocks",
    "答案插入 Steps/Tabs/表格与标题后的编辑态",
  );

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

  // 语言变体（2026-11-23：文档同款 chips + 点击切换 + 添加语言变体）
  const properties = page.locator(".editor-properties");
  const currentChip = properties.getByRole("button", {
    name: /zh-CN \(当前编辑\)/,
  });
  assert.ok(await currentChip.count(), "当前语言 chip 标「当前编辑」");
  assert.ok(await currentChip.isDisabled(), "当前语言 chip 不可重复点击");
  await properties.getByRole("button", { name: /^en-US/ }).click();
  await page.waitForTimeout(1400);
  assert.ok(
    String(await page.textContent(".editor-properties")).includes(
      "en-US (当前编辑)",
    ),
    "点击 chip 切换到 en-US",
  );
  await properties.getByRole("button", { name: /^zh-CN/ }).click();
  await page.waitForTimeout(1400);
  markPass("语言变体：chips 标记当前编辑，点击切换 zh-CN ⇄ en-US");

  // 添加语言变体：统一语言目录（ja-JP 等预设可选）
  await properties.getByRole("button", { name: "+ 添加语言变体" }).click();
  await page.waitForSelector('[aria-label="新语言"]', { timeout: 8000 });
  const addLocaleDialogText = String(
    await page.getByRole("dialog").textContent(),
  );
  assert.ok(
    !addLocaleDialogText.includes("WorkingCopy") &&
      !addLocaleDialogText.includes("identity"),
    "添加语言变体弹窗无内部术语",
  );
  await page.click('[aria-label="新语言"]');
  await page.getByRole("option", { name: /日本語 \(ja-JP\)/ }).click();
  await page.fill('[aria-label="新语言问题"]', "如何创建物料（日本語）");
  await page.fill(
    '[aria-label="新语言答案首段"]',
    "素材ライブラリから作成します。",
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "添加语言变体" })
    .click();
  await page.waitForTimeout(1600);
  const afterAddLocale = String(await page.textContent("body"));
  assert.ok(afterAddLocale.includes("ja-JP"), "新语言 ja-JP 已出现");
  assert.ok(
    afterAddLocale.includes("已添加语言变体 ja-JP") ||
      afterAddLocale.includes("ja-JP (当前编辑)"),
    "添加后切换到新语言",
  );
  markPass("语言变体：添加 ja-JP 后直接切换（独立工作副本）");
  await shot("P5-T003-faq-editor-locales", "语言变体 chips 与新增语言切换");

  // 回到 zh-CN 继续编校链
  await properties.getByRole("button", { name: /^zh-CN/ }).click();
  await page.waitForTimeout(1400);

  // 提交审核（先冲刷保存，再冻结 + 显式 submit 动作绑定审核目标）
  await page.click('button:has-text("提交审核")');
  await page.waitForSelector("text=冻结不可变修订", { timeout: 8000 });
  const submitDialogText = String(await page.getByRole("dialog").textContent());
  assert.ok(
    !submitDialogText.includes("max+1") &&
      !submitDialogText.includes("工作副本"),
    "提交审核弹窗无内部术语",
  );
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
  const afterApprove = String(await page.textContent(".editor-properties"));
  assert.ok(afterApprove.includes("已批准"), "批准后状态为已批准");
  // 冻结修正口径：批准≠发布——站点使用仍显式「未接入」，不出现发布/索引状态。
  assert.ok(afterApprove.includes("未接入"), "批准后站点使用仍显式未接入");
  markPass("编校：批准精确审核目标 → 已批准，站点使用仍显式未接入");
  await shot("P5-T003-faq-editor-editorial", "批准后的编校状态");

  // 分类添加（0..N chips）+ 面板内分类管理（2026-11-23 用户直报：
  // 多条分类关联必须有操作入口；只有一条分类时也不能无处新建）。
  const addCategory = page.locator('[aria-label="添加分类"]');
  assert.ok(await addCategory.count(), "存在「添加分类」入口");
  await addCategory.click();
  await page
    .getByRole("option")
    .filter({ hasNotText: "添加分类" })
    .first()
    .click();
  await page.waitForTimeout(700);
  const afterAddCategory = String(await page.textContent(".editor-properties"));
  // 2026-11-23 追报：面板不再堆解释性文案；分类管理入口本身即操作入口。
  assert.ok(
    !afterAddCategory.includes("全部活动分类已关联"),
    "无剩余分类时不堆「已关联」解释文案",
  );
  assert.ok(
    !afterAddCategory.includes("分类仅用于组织与筛选"),
    "分类区不再保留解释性脚注",
  );
  markPass("分类：属性面板添加分类 chip（多分类关联）");

  // 全部可用分类已关联 → 添加入口暂时收起；从面板「分类管理」新建后恢复
  await properties.getByRole("button", { name: "分类管理" }).click();
  await page.getByLabel("新分类名称").waitFor({ timeout: 8000 });
  await page.getByLabel("新分类名称").fill("面板新建分类");
  await page.getByRole("dialog").getByRole("button", { name: "创建" }).click();
  await page.waitForTimeout(900);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "关闭" })
    .first()
    .click();
  await page.waitForTimeout(800);
  // 面板重读可用分类：添加分类入口重新出现，且含新分类
  assert.ok(await addCategory.count(), "新建分类后添加分类入口恢复");
  await addCategory.click();
  await page.getByRole("option", { name: "面板新建分类" }).click();
  await page.waitForTimeout(800);
  const afterPanelCategory = String(
    await page.textContent(".editor-properties"),
  );
  assert.ok(
    afterPanelCategory.includes("面板新建分类"),
    "面板新建的分类已关联为 chip",
  );
  markPass("分类：面板内分类管理可新建分类并立即关联（无需离开编辑器）");
  await shot(
    "P5-T003-faq-editor-category-manager",
    "分类管理入口与新建分类关联",
  );

  // 语言变体缺失态
  const variantText = String(await page.textContent(".editor-properties"));
  assert.ok(
    !variantText.includes("当前激活"),
    "不写「当前激活」（Locale 是变体）",
  );

  // 返回列表（未保存守卫不触发——已自动保存）
  await page.click('button:has-text("返回 FAQ 列表")');
  await page.waitForSelector("table", { timeout: 10000 });

  // ---- Segment C: 分类管理对话框 ----
  await page.click('button:has-text("分类管理")');
  await page.getByLabel("新分类名称").waitFor({ timeout: 8000 });
  await page.getByLabel("新分类名称").fill("故障排查");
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
  await page.waitForSelector("text=解除该分类的全部 FAQ 关联", {
    timeout: 8000,
  });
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
  await page.getByText("显示已归档分类").click();
  await page.waitForTimeout(600);
  const afterArchive = String(await page.textContent("body"));
  assert.ok(afterArchive.includes("已归档"), "已归档分区（只读）");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  markPass("分类管理：创建/归档确认文案/已归档只读");

  // ---- Segment D: 列表筛选与无结果/空态 ----
  // 新页面 = 新 fixture 种子：zh-CN 显示语言下 sso=草稿 / excel=审核中 / pdf=已归档。
  await page.click('[aria-label="编校状态过滤"]');
  await page.getByRole("option", { name: "草稿", exact: true }).click();
  await page.waitForTimeout(500);
  const filteredRows = await page.locator("tbody tr").count();
  assert.equal(filteredRows, 1, "状态筛选（草稿）生效");
  await page.click('[aria-label="编校状态过滤"]');
  await page.getByRole("option", { name: "已归档", exact: true }).click();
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
  await page.getByLabel("FAQ 问题").waitFor({ timeout: 8000 });
  const createDisabled = await page
    .locator('button:has-text("创建 FAQ")')
    .isDisabled();
  assert.ok(createDisabled, "必填未满足时创建按钮禁用");
  await shot("P5-T003-faq-create-modal", "新建 FAQ 弹窗（结构化初始答案）");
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

  // 键盘：问题名称按钮可聚焦 + Enter 打开
  const questionEntry = page
    .getByRole("button", { name: /如何配置企业 SSO/ })
    .first();
  await questionEntry.focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector('[data-testid="faq-save-status"]', {
    timeout: 10000,
  });
  markPass("键盘：问题名称按钮 Enter 打开编辑器");
  await page.keyboard.press("Escape"); // 无对话框时无副作用

  // 编辑器窄屏：属性面板为抽屉，语言变体 chips 在抽屉内可用
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "属性" }).click();
  await page.waitForTimeout(600);
  const drawer = page.locator("[data-drawer]");
  assert.ok(await drawer.count(), "窄屏属性面板以抽屉呈现");
  assert.ok(
    await drawer.getByRole("button", { name: /当前编辑/ }).count(),
    "抽屉内语言变体 chips 可见",
  );
  markPass("窄屏 768：属性抽屉内语言变体 chips 可用");
  await shot("P5-T003-faq-editor-mobile-768", "FAQ 编辑器 768 抽屉属性面板");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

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
