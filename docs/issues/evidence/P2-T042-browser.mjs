import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const origin = process.env.DOCFABRIC_VISUAL_ORIGIN ?? "http://127.0.0.1:5192";
const screenshotDir = process.env.DOCFABRIC_VISUAL_SCREENSHOTS;
const project = `${origin}/#/project/airplm`;
const pages = {
  overview: "AirPLM",
  documents: "文档",
  faq: "FAQ",
  api: "API 定义",
  snippets: "复用内容",
  assets: "素材库",
  spaces: "知识空间",
  versions: "产品版本管理",
  members: "成员与权限",
  settings: "项目设置",
};
const browser = await chromium.launch({ channel: "chrome" });
const errors = [];

async function pageAt(width) {
  const page = await browser.newPage({
    viewport: { width, height: width === 390 ? 844 : 900 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
}

async function open(page, route, params = "") {
  await page.goto(`${project}/${route}?demo=fixture${params}`);
  const heading = page.getByRole("heading", {
    name: pages[route],
    exact: true,
    level: 1,
  });
  await heading.waitFor();
  return heading;
}

async function screenshot(page, name) {
  if (!screenshotDir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: path.join(screenshotDir, `${name}.png`),
    animations: "disabled",
  });
}

async function layouts(width) {
  const page = await pageAt(width);
  try {
    for (const route of Object.keys(pages)) {
      const heading = await open(page, route);
      const geometry = await heading.evaluate((title) => {
        const root = title.closest(".console-management, .console-page");
        return {
          font: getComputedStyle(title).fontSize,
          viewport: document.documentElement.scrollWidth,
          width: root.clientWidth,
          scroll: root.scrollWidth,
        };
      });
      assert.equal(geometry.font, "28px", route);
      assert(
        geometry.viewport <= width && geometry.scroll <= geometry.width + 1,
        route,
      );
      if (width === 1440) {
        await page.waitForFunction(() => {
          const current = document.querySelector(
            'nav[aria-label="项目导航"] [aria-current="page"]',
          );
          return (
            current && getComputedStyle(current).color === "rgb(26, 94, 72)"
          );
        });
      }
      if (width === 1440 || width === 390)
        await screenshot(page, `${route}-${width}`);
      console.log("PASS layout", width, route, geometry);
    }
  } finally {
    await page.close();
  }
}

async function mobileInteraction() {
  const page = await pageAt(390);
  try {
    async function openDrawer(trigger, name) {
      await trigger.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByRole("dialog", { name, exact: true });
      await dialog.waitFor();
      assert(
        await dialog.evaluate((node) => node.contains(document.activeElement)),
      );
      await page.keyboard.press("Shift+Tab");
      assert(
        await dialog.evaluate((node) => node.contains(document.activeElement)),
      );
      await screenshot(page, `drawer-${name}`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await trigger.and(page.locator(":focus")).waitFor();
      console.log("PASS keyboard drawer and focus restore", name);
    }

    await open(page, "api");
    const apiTable = page.getByRole("region", { name: "API 定义表格" });
    await apiTable.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="API 定义表格"]').scrollLeft > 0,
    );
    assert.equal(
      await apiTable.evaluate((node) => getComputedStyle(node).outlineColor),
      "rgb(26, 94, 72)",
    );
    const query = page.getByRole("textbox", { name: "搜索 API 定义" });
    await query.fill("no_api_matches_this_query");
    await page.getByText("未找到匹配的结果", { exact: true }).waitFor();
    await page.getByRole("button", { name: "清除筛选条件" }).click();
    await apiTable.waitFor();
    console.log(
      "PASS keyboard table scroll, focus ring, API no results and reset",
    );

    await open(page, "faq");
    const faqTable = page.getByRole("region", { name: "FAQ 表格" });
    await faqTable.waitFor();
    const category = page.getByRole("combobox", { name: "分类过滤" });
    await category.click();
    await page.getByRole("option", { name: "登录与认证", exact: true }).click();
    const faqQuery = page.getByRole("textbox", { name: "搜索问题" });
    await faqQuery.fill("no_faq_matches_this_query");
    await faqQuery.press("Enter");
    await page.getByText("没有匹配的 FAQ", { exact: true }).waitFor();
    await page.getByRole("button", { name: "清除筛选条件" }).click();
    await faqTable.waitFor();
    assert.equal(await faqQuery.inputValue(), "");
    assert.match(await category.innerText(), /全部 FAQ 分类/);
    console.log(
      "PASS FAQ search no-results reset clears the query and category",
    );

    await open(page, "snippets");
    const snippetTable = page.getByRole("region", { name: "复用内容表格" });
    assert((await snippetTable.boundingBox()).width >= 385);
    await openDrawer(
      snippetTable.locator("tbody tr").first(),
      "片段详情与内容预览",
    );

    await open(page, "assets");
    await openDrawer(
      page.getByRole("button", { name: "打开文件夹导航" }),
      "素材库文件夹导航",
    );
    await openDrawer(
      page.locator("main [role=button][aria-pressed]").first(),
      "素材详情面板",
    );
    await page.getByRole("button", { name: "列表视图" }).click();
    await page.getByRole("region", { name: "素材表格" }).waitFor();

    await open(page, "spaces");
    const space = page
      .getByRole("region", { name: "知识空间表格" })
      .getByRole("button", { name: "用户指南", exact: true });
    await openDrawer(space, "空间详情检查器");
    await page.goto(
      `${project}/spaces?demo=fixture&spaceId=space-user-guide&tab=structure`,
    );
    await page
      .getByRole("heading", { name: "用户指南", exact: true, level: 1 })
      .waitFor();
    const structure = page.locator(".console-management main");
    const width = await structure.evaluate((node) => ({
      client: node.clientWidth,
      scroll: node.scrollWidth,
    }));
    assert(width.scroll <= width.client + 1);
    assert(
      await structure
        .locator("aside")
        .evaluate((node) => node.getBoundingClientRect().width >= node.parentElement.clientWidth - 2),
    );
    console.log("PASS space structure panel uses one column on mobile");

    await open(page, "versions");
    await openDrawer(
      page.getByRole("button", { name: "新建产品版本" }),
      "新建产品版本",
    );
  } finally {
    await page.close();
  }
}

async function apiStates() {
  const page = await pageAt(390);
  try {
    await open(page, "api", "&role=viewer");
    await page
      .getByText("当前角色为 viewer，只能查看 API 定义与修订。", {
        exact: true,
      })
      .waitFor();
    assert.equal(
      await page.getByRole("button", { name: "新建 API 定义" }).count(),
      0,
    );

    const actor = {
      principalId: "member",
      displayName: "验收用户",
      organizationId: "org-a",
      organizationName: "验收组织",
      role: "administrator",
      expiresAt: "2099-01-01T00:00:00Z",
    };
    const coreProject = {
      projectId: "airplm",
      organizationId: actor.organizationId,
      name: "AirPLM",
      code: "AIRPLM",
      lifecycle: "active",
      defaultLocale: "zh-CN",
      defaultProductVersionId: null,
      authorization: { role: actor.role, source: "direct" },
    };
    await page.goto("about:blank");
    let release;
    const hold = new Promise((resolve) => {
      release = resolve;
    });
    let status = 503;
    await page.route("**/api/v1/**", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.endsWith("/auth/session"))
        return route.fulfill({ json: actor });
      if (pathname.endsWith("/auth/organizations"))
        return route.fulfill({
          json: {
            items: [
              {
                organizationId: actor.organizationId,
                name: actor.organizationName,
                current: true,
                role: actor.role,
              },
            ],
          },
        });
      if (pathname.endsWith("/projects"))
        return route.fulfill({
          json: { items: [coreProject], nextCursor: null },
        });
      if (/\/projects\/[^/]+$/.test(pathname))
        return route.fulfill({
          json: coreProject,
          headers: { etag: '"project"' },
        });
      if (pathname.endsWith("/api-definitions")) {
        await hold;
        if (status === 200)
          return route.fulfill({ json: { items: [], nextCursor: null } });
        return route.fulfill({
          status,
          json: { code: status === 403 ? "FORBIDDEN" : "SERVICE_UNAVAILABLE" },
        });
      }
      return route.fulfill({ status: 404, json: { code: "NOT_FOUND" } });
    });
    await page.goto(`${project}/api`);
    await page.getByRole("status", { name: "正在加载 API 定义…" }).waitFor();
    await screenshot(page, "api-loading-390");
    release();
    await page
      .getByRole("alert")
      .getByRole("heading", { name: "API 定义加载失败" })
      .waitFor();
    await screenshot(page, "api-error-390");
    status = 403;
    await page.getByRole("button", { name: "重试加载" }).click();
    await page
      .getByRole("alert")
      .getByRole("heading", { name: "当前账号无访问权限" })
      .waitFor();
    await screenshot(page, "api-forbidden-390");
    status = 200;
    await page.getByRole("button", { name: "重试加载" }).click();
    await page
      .getByText("还没有 API 定义", { exact: true })
      .waitFor()
      .catch(async (error) => {
        console.error(
          "API empty diagnostics",
          page.url(),
          await page.locator("body").innerText(),
        );
        throw error;
      });
    await screenshot(page, "api-empty-390");
    console.log(
      "PASS API browser-controlled loading, 503, 403, retry, first empty and viewer permissions",
    );
  } finally {
    await page.close();
  }
}

try {
  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  const results = await Promise.allSettled([
    ...[1440, 1024, 768, 390].map(layouts),
    mobileInteraction(),
    apiStates(),
  ]);
  for (const result of results) {
    if (result.status === "rejected") console.error(result.reason);
  }
  assert(results.every((result) => result.status === "fulfilled"));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
