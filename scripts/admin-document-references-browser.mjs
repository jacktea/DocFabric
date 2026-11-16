// P2-T047 acceptance, using the isolated Core/Worker stack in admin-search-query-core.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { serveConsole } from "./admin-search-navigation-browser.mjs";

/** @typedef {{status: number, body: any, etag: string | null}} CoreResponse */
/** @typedef {(method: string, route: string, body?: unknown, headers?: Record<string, string>) => Promise<CoreResponse>} CoreRequest */
/** @typedef {{base: string, projectId: string, spacePublic: string, spacePrivate: string, email: string, password: string, admin: CoreRequest, member: CoreRequest, approveDoc: (id: string, locale: string) => Promise<number>}} ReferenceTestOptions */

const idem = () => ({ "Idempotency-Key": randomUUID() });
/** @param {CoreResponse} response */
function tag(response) {
  assert(response.etag);
  return { "If-Match": response.etag };
}
/** @param {string} id @param {string} text */
const paragraph = (id, text) => ({
  type: "paragraph",
  id,
  content: [{ type: "text", text }],
});
/** @param {unknown[]} content */
const kdoc = (content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
/** @param {CoreResponse} response @param {number} status */
function check(response, status) {
  assert.equal(response.status, status, JSON.stringify(response.body));
  return response;
}

/** @param {ReferenceTestOptions} options */
export async function verifyDocumentReferences(options) {
  const {
    base,
    projectId,
    spacePublic,
    spacePrivate,
    email,
    password,
    admin,
    member,
    approveDoc,
  } = options;
  const project = `/projects/${projectId}`;
  /** @param {string} space @param {string} title @param {string} locale @param {unknown[]} content */
  const create = async (space, title, locale, content) => {
    const response = check(
      await admin(
        "POST",
        `/spaces/${space}/documents`,
        {
          title,
          locale,
          audience: "Public",
          membership: { collectionIds: [], primaryCollectionId: null },
          body: kdoc(content),
        },
        idem(),
      ),
      201,
    );
    return /** @type {string} */ (response.body.documentId);
  };
  const source = await create(spacePublic, "Reference source", "zh", [
    paragraph("source-text", "Source input"),
    ...Array.from({ length: 6 }, (_, index) => ({
      type: "paragraph",
      id: `slot-${index}`,
      content: [],
    })),
  ]);
  const same = await create(spacePublic, "同名文档 References", "zh", [
    paragraph("same-text", "Same space"),
  ]);
  const crossSpace = check(
    await admin(
      "POST",
      `${project}/spaces`,
      { name: "文档引用第二空间" },
      idem(),
    ),
    201,
  ).body.spaceId;
  const approvedHeading = {
    type: "heading",
    id: "approved-heading",
    attrs: { level: 2 },
    content: [{ type: "text", text: "精确批准章节" }],
  };
  const cross = await create(crossSpace, "同名文档 References", "zh", [
    approvedHeading,
    paragraph("legacy-paragraph", "历史可定位块"),
  ]);
  const english = await create(crossSpace, "English-only reference", "en", [
    { ...approvedHeading, id: "english-heading" },
  ]);
  await approveDoc(english, "en");
  const secret = await create(
    spacePrivate,
    "Highly confidential reference target",
    "zh",
    [paragraph("secret-body", "Hidden target body")],
  );
  const secretPermission = `${project}/permissions?spaceId=${spacePrivate}&documentId=${secret}`;
  /** @param {"viewer" | null} role */
  const setSecretAccess = async (role) => {
    const before = check(await admin("GET", secretPermission), 200);
    check(
      await admin(
        "PUT",
        secretPermission,
        { userId: "member-user", role, mode: "custom" },
        tag(before),
      ),
      200,
    );
  };
  await setSecretAccess("viewer");
  const localizedApproval = await approveDoc(cross, "zh");
  /** @param {string} id @param {string} [locale] */
  const draftPath = (id, locale = "zh") =>
    `/documents/${id}/draft?locale=${locale}`;
  /** @param {string} id @param {(body: any) => any} change */
  const edit = async (id, change) => {
    const previous = check(await admin("GET", draftPath(id)), 200);
    const {
      title,
      audience,
      applicableProductVersionIds,
      approvedRevision,
      body,
    } = previous.body;
    return check(
      await admin(
        "PUT",
        draftPath(id),
        change({
          title,
          audience,
          applicableProductVersionIds,
          expectedApprovedRevision: approvedRevision,
          body,
        }),
        tag(previous),
      ),
      200,
    );
  };
  // Remove approved blocks from the current draft and make a reverse link.
  await edit(cross, (draft) => ({
    ...draft,
    body: kdoc([
      paragraph("draft-only", "新草稿没有批准章节"),
      { type: "documentRef", id: "reverse", attrs: { documentId: source } },
    ]),
  }));
  for (let index = 0; index < 11; index++) {
    await create(crossSpace, `分页文档 ${index}`, "zh", [
      paragraph("pagination", "Page data"),
    ]);
  }
  await edit(source, (draft) => ({
    ...draft,
    body: kdoc([
      ...draft.body.content,
      {
        type: "documentRef",
        id: "historic-anchor",
        attrs: { documentId: cross, blockId: "legacy-paragraph" },
      },
      {
        type: "documentRef",
        id: "reference-secret",
        attrs: { documentId: secret },
      },
      {
        type: "documentRef",
        id: "reference-missing",
        attrs: { documentId: "missing-reference-target" },
      },
    ]),
  }));

  const { server, origin } = await serveConsole(base);
  /** @type {import("playwright").Browser | undefined} */
  let browser;
  try {
    const chrome =
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      executablePath: fs.existsSync(chrome) ? chrome : undefined,
    });
    console.log(`P2-T047 Chromium ${browser.version()}`);
    const context = await browser.newContext({
      viewport: { width: 1440, height: 950 },
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    /** @type {string[]} */
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const dir = process.env.DOCFABRIC_REFERENCE_SCREENSHOTS ?? "logs/P2-T047";
    fs.mkdirSync(dir, { recursive: true });
    /** @param {string} name */
    const screenshot = (name) =>
      page.screenshot({
        path: path.join(dir, name + ".png"),
        animations: "disabled",
      });

    /** @param {string} id @param {string} [extra] */
    const route = (id, extra = "") =>
      `${origin}/#/project/${projectId}/documents?documentId=${id}&locale=zh${extra}`;
    const editor = page.getByRole("textbox", { name: "文档正文" });
    const sourceTitle = page.getByRole("textbox", { name: "文档标题" });
    const dialog = page.getByRole("dialog", {
      name: /插入文档引用|更换文档引用/,
    });
    const keyword = dialog.getByRole("searchbox", { name: "关键词" });
    /** @param {string} id */
    const card = (id) =>
      editor.locator(`.kdoc-ref-card[data-block-id="${id}"]`);
    /** @param {string} id */
    const open = (id) => card(id).getByRole("button", { name: "打开目标" });
    await page.goto(route(source));
    await page.getByLabel("邮箱").fill(email);
    await page.getByLabel("密码").fill(password);
    await page.getByRole("button", { name: "登录", exact: true }).click();
    await editor.waitFor();
    assert(
      (await context.cookies()).some(
        (cookie) => cookie.name === "docfabric_session" && cookie.httpOnly,
      ),
    );
    await card("reference-secret")
      .getByText("Highly confidential reference target")
      .waitFor();
    await card("reference-missing").getByText("目标不可用或不可见").waitFor();
    await open("reference-secret").click();
    await page.waitForURL((url) => url.hash.includes(`documentId=${secret}&`));
    await editor.getByText("Hidden target body").waitFor();
    assert.equal(await editor.getAttribute("contenteditable"), "false");
    await page.goto(route(source));
    await editor.waitFor();

    const startPicker = async (keyboard = false) => {
      await page.waitForFunction(
        () =>
          document.querySelector(".tiptap")?.getAttribute("contenteditable") ===
          "true",
      );
      await editor.locator('p[data-block-id^="slot-"]').first().click();
      if (keyboard) {
        await page.keyboard.press("/");
        await page.getByRole("listbox", { name: "斜杠插入面板" }).waitFor();
        await page.keyboard.insertText("文档引用");
        await page
          .getByRole("option", { name: "文档引用", exact: true })
          .waitFor();
        await page.keyboard.press("Enter");
      } else {
        await page
          .getByRole("button", { name: "插入内容块", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "文档引用", exact: true })
          .click();
      }
      await keyword.waitFor();
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("type") === "search",
      );
    };
    /** @param {string} id @param {string} q */
    const choose = async (id, q) => {
      await keyword.fill(q);
      await dialog.getByRole("button", { name: new RegExp(id) }).click();
      await dialog.getByRole("radio", { name: "整篇文档" }).waitFor();
    };
    const waitForSave = async () => {
      const response = page.waitForResponse(
        (r) =>
          r.url().includes(draftPath(source)) && r.request().method() === "PUT",
      );
      await page.keyboard.press("Control+s");
      assert.equal((await response).status(), 200);
      await page.getByText("已保存", { exact: true }).first().waitFor();
    };
    const refs = async () =>
      check(
        await member("GET", draftPath(source)),
        200,
      ).body.body.content.filter(
        (/** @type {{type: string}} */ block) => block.type === "documentRef",
      );

    await startPicker();
    const listRoute = `**/api/v1${project}/documents?*`;
    await page.route(
      listRoute,
      (request) => request.fulfill({ status: 503, body: "{}" }),
      { times: 1 },
    );
    await keyword.fill("不存在的标题");
    await dialog.getByText("正在读取文档…").waitFor();
    await dialog.getByRole("alert").waitFor();
    await dialog.getByRole("button", { name: "重试", exact: true }).click();
    await dialog.getByText("没有匹配的文档").waitFor();
    await keyword.fill("分页文档");
    await dialog.getByRole("button", { name: "下一页" }).click();
    await dialog.getByText("第 2 页").waitFor();
    assert.equal(await dialog.locator("li").count(), 1);
    await dialog.getByRole("button", { name: "上一页" }).click();
    await dialog.getByText("第 1 页").waitFor();
    await keyword.fill("同名文档");
    await dialog.getByRole("button", { name: new RegExp(same) }).waitFor();
    await dialog.getByRole("button", { name: new RegExp(cross) }).waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
    );
    await screenshot("P2-T047-picker-1440");
    await dialog
      .getByRole("combobox", { name: "知识空间" })
      .selectOption(crossSpace);
    await dialog.getByRole("button", { name: new RegExp(cross) }).waitFor();
    assert.equal(
      await dialog.getByRole("button", { name: new RegExp(same) }).count(),
      0,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document.activeElement?.classList.contains("ProseMirror"),
    );
    assert.equal(await editor.locator(".kdoc-ref-card").count(), 3);
    console.log(
      "PASS L12 1440px: API error and retry, empty, native Escape/focus, keyword/Space filters, real two-page cursor",
    );

    await startPicker(true);
    await choose(cross, "同名文档");
    const heading = dialog.getByRole("radio", { name: "精确批准章节" });
    await heading.focus();
    await page.keyboard.press("Space");
    assert(await heading.isChecked());
    assert.equal(await dialog.getByText("新草稿没有批准章节").count(), 0);
    await dialog
      .getByRole("button", { name: "插入引用", exact: true })
      .press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await waitForSave();
    const inserted = (await refs()).find(
      (/** @type {{id: string, attrs: {blockId?: string}}} */ ref) =>
        ref.attrs.blockId === "approved-heading",
    );
    assert(inserted);
    const refId = inserted.id;
    assert.deepEqual(inserted.attrs, {
      documentId: cross,
      blockId: "approved-heading",
    });
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await waitForSave();
    assert(
      !(await refs()).some(
        (/** @type {{id: string}} */ ref) => ref.id === refId,
      ),
    );
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await waitForSave();
    assert(
      (await refs()).some(
        (/** @type {{id: string}} */ ref) => ref.id === refId,
      ),
    );
    await page.reload();
    await card(refId).getByText("同名文档 References").waitFor();

    await card(refId).getByRole("button", { name: "更换目标" }).click();
    await choose(same, "同名文档");
    await dialog
      .getByText("zh 没有可选的已批准章节。可以引用整篇文档。")
      .waitFor();
    await dialog.getByRole("button", { name: "更换引用" }).click();
    await dialog.waitFor({ state: "hidden" });
    await waitForSave();
    /** @param {string} id */
    const savedRef = async (id) =>
      (await refs()).find((/** @type {{id: string}} */ ref) => ref.id === id);
    assert.deepEqual((await savedRef(refId)).attrs, { documentId: same });
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await waitForSave();
    assert.deepEqual((await savedRef(refId)).attrs, {
      documentId: cross,
      blockId: "approved-heading",
    });
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await waitForSave();
    assert.deepEqual((await savedRef(refId)).attrs, { documentId: same });
    await card(refId).getByRole("button", { name: "移除引用" }).click();
    await waitForSave();
    assert.equal(await savedRef(refId), undefined);
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await waitForSave();
    assert.deepEqual((await savedRef(refId)).attrs, { documentId: same });
    await page.getByRole("button", { name: "重做", exact: true }).click();
    await waitForSave();
    assert.equal(await savedRef(refId), undefined);
    assert.equal(
      (await savedRef("historic-anchor")).attrs.blockId,
      "legacy-paragraph",
    );
    console.log(
      "PASS L01: authorized cross/own-Space identical titles; exact identity, stable reference ID, persisted anchor, non-heading historical anchor, replace/remove undo & redo",
    );

    // Open before the autosave delay; Core must receive the save first.
    await sourceTitle.fill("Saved before opening target");
    await open("historic-anchor").click();
    await page.waitForURL((url) =>
      url.hash.includes(
        `documentId=${cross}&locale=zh&blockId=legacy-paragraph&mode=review&revision=${localizedApproval}&view=full`,
      ),
    );
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("data-block-id") ===
        "legacy-paragraph",
    );
    assert.equal(await page.getByText("新草稿没有批准章节").count(), 0);
    assert.equal(
      check(await member("GET", draftPath(source)), 200).body.title,
      "Saved before opening target",
    );
    assert.equal(
      await page.getByRole("button", { name: "更换目标" }).count(),
      0,
    );

    await page.goto(route(cross));
    await open("reverse").click();
    await page.waitForURL((url) => url.hash.includes(`documentId=${source}&`));
    await startPicker();
    await choose(source, "Saved before opening");
    await dialog.getByRole("button", { name: "插入引用", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await waitForSave();
    const selfId = (await refs()).find(
      (/** @type {{attrs: {documentId: string}}} */ ref) =>
        ref.attrs.documentId === source,
    ).id;
    await open(selfId).click();
    assert(page.url().includes(`documentId=${source}&`));
    assert.equal(await editor.locator(".kdoc-snippet").count(), 0);
    await startPicker();
    await choose(english, "English-only");
    await dialog
      .getByText("zh 没有可选的已批准章节。可以引用整篇文档。")
      .waitFor();
    assert.equal(await dialog.getByRole("radio").count(), 1);
    await dialog.getByRole("button", { name: "插入引用", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await waitForSave();
    const englishId = (await refs()).find(
      (/** @type {{attrs: {documentId: string}}} */ ref) =>
        ref.attrs.documentId === english,
    ).id;
    await open(englishId).click();
    const locales = page.getByRole("dialog", { name: "选择目标文档语言" });
    await locales.getByRole("button", { name: "en", exact: true }).click();
    await page.waitForURL((url) =>
      url.hash.includes(`documentId=${english}&locale=en`),
    );
    await page.goto(route(source));
    await editor.waitFor();
    console.log(
      "PASS L02/L11: save-first chapter open in exact approved management revision with anchor focus; reciprocal and self links, repeated references, whole-document language selection",
    );

    // Keep the drawer open with a live cached result and then revoke via Core.
    await startPicker();
    await keyword.fill("Highly confidential");
    await dialog.getByRole("button", { name: new RegExp(secret) }).waitFor();
    await setSecretAccess(null);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await dialog.getByText("没有匹配的文档").waitFor();
    assert.equal(
      await dialog.getByText("Highly confidential reference target").count(),
      0,
    );
    await page.keyboard.press("Escape");
    await card("reference-secret").getByText("目标不可用或不可见").waitFor();
    assert(await open("reference-secret").isDisabled());
    assert.equal(
      await page.getByText("Highly confidential reference target").count(),
      0,
    );
    const denied = check(
      await member("GET", `/documents/${secret}?projectId=${projectId}`),
      404,
    );
    assert.equal(denied.body.code, "NOT_FOUND");
    assert(!JSON.stringify(denied.body).includes("Highly confidential"));
    assert.equal((await savedRef("reference-secret")).attrs.documentId, secret);
    console.log(
      "PASS L03: real Document-only grant opened read-only; API revocation removes modal results and card title, preserves persisted reference ID",
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await startPicker();
    await choose(cross, "同名文档");
    await dialog.getByRole("radio", { name: "精确批准章节" }).waitFor();
    assert(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth + 1 &&
          [...document.querySelectorAll("dialog")].every(
            (el) => el.scrollWidth <= el.clientWidth + 1,
          ),
      ),
    );
    await screenshot("P2-T047-chapters-390");
    await page.keyboard.press("Escape");

    const draftUrl = `**/api/v1${draftPath(source)}`;
    await page.route(draftUrl, async (request) => {
      if (request.request().method() !== "PUT") return request.continue();
      await request.abort("failed");
    });
    await sourceTitle.fill("Local failed save retained");
    await open("historic-anchor").click();
    await page
      .getByText(/Failed to fetch|请求失败/)
      .first()
      .waitFor();
    assert(page.url().includes(`documentId=${source}&`));
    assert.equal(await sourceTitle.inputValue(), "Local failed save retained");
    await page.unroute(draftUrl);
    const recovery = page.getByRole("button", { name: "丢弃缓存并重新加载" });
    const startFromServer = async () => {
      await page.reload();
      await editor.waitFor();
      await recovery.waitFor();
      page.once("dialog", (popup) => popup.accept());
      await recovery.click();
      await recovery.waitFor({ state: "hidden" });
      await editor.waitFor();
      await card("historic-anchor").getByText("同名文档 References").waitFor();
    };
    await startFromServer();
    await context.setOffline(true);
    await sourceTitle.fill("Offline input retained");
    await page.getByText(/离线/).first().waitFor();
    assert(await open("historic-anchor").isDisabled());
    assert(page.url().includes(`documentId=${source}&`));
    assert.equal(await sourceTitle.inputValue(), "Offline input retained");
    await context.setOffline(false);
    await page.getByText(/网络已恢复；请比较服务器草稿/).waitFor();
    await startFromServer();

    // Change the server ETag while the browser still owns local input.
    await edit(source, (draft) => ({
      ...draft,
      title: "Remote conflict title",
    }));
    await sourceTitle.fill("Local conflict input retained");
    const conflict = page.waitForResponse(
      (r) =>
        r.url().includes(draftPath(source)) && r.request().method() === "PUT",
    );
    await open("historic-anchor").click();
    assert.equal((await conflict).status(), 412);
    await page
      .getByText(/本地输入已保留/)
      .first()
      .waitFor();
    assert(page.url().includes(`documentId=${source}&`));
    assert.equal(
      await sourceTitle.inputValue(),
      "Local conflict input retained",
    );
    await edit(same, (draft) => ({
      ...draft,
      body: kdoc([
        ...draft.body.content,
        {
          type: "documentRef",
          id: "archived-reference",
          attrs: { documentId: source },
        },
      ]),
    }));
    const editorialPath = `/documents/${same}/editorial?locale=zh`;
    const editorial = check(await admin("GET", editorialPath), 200);
    check(
      await admin(
        "POST",
        editorialPath,
        {
          action: "archive",
          revision: null,
          expectedApprovedRevision: null,
        },
        { ...tag(editorial), ...idem() },
      ),
      200,
    );
    const archivedPage = await context.newPage();
    await archivedPage.goto(route(same));
    const archivedRef = archivedPage.locator(
      '.kdoc-ref-card[data-block-id="archived-reference"]',
    );
    await archivedRef.getByRole("button", { name: "打开目标" }).waitFor();
    assert.equal(
      await archivedRef.getByRole("button", { name: "更换目标" }).count(),
      0,
    );
    assert.equal(
      await archivedRef.getByRole("button", { name: "移除引用" }).count(),
      0,
    );
    await archivedPage.close();
    assert.deepEqual(errors, []);
    console.log(
      "PASS L02/L12: network save failure, offline input and real 412 retain the source, local input and route; archived read-only actions, 390px layout and zero page errors",
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
