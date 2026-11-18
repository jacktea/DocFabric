// @ts-nocheck
// Run with node scripts/p2-t069-acceptance.mjs --content-slugs. The predecessor
// scenario supplies a real stack, browser session and a successful old build.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { chromium, firefox, webkit } from "playwright";

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const key = () => ({ "Idempotency-Key": randomUUID() });
const write = (method, data, headers = {}) => ({
  method,
  headers,
  body: JSON.stringify(data),
});
const kdoc = (title, target) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content: [
    {
      id: "b-6081b953-aba7-4ae5-87a8-b9c2581848a4",
      type: "paragraph",
      content: [{ type: "text", text: title }],
    },
    ...(target
      ? [
          {
            type: "documentRef",
            id: "b_0z9x8w7v6t5s",
            attrs: { documentId: target },
          },
        ]
      : []),
  ],
});

export async function verifyContentSlugs({
  api,
  apiJson,
  until,
  waitValue,
  command,
  page,
  axeZero,
  shot,
  markPass,
  consoleOrigin,
  coreBase,
  auth,
  adminUserId,
  projectId,
  orgId,
  siteId,
  spaceId,
  chineseDocId,
  pub1,
  build1,
  evidenceDir,
  temp,
}) {
  const sitePath = `/sites/${siteId}`;
  const publicHead = `/public${sitePath}/publication`;
  const oldSnapshotPath = `${sitePath}/publications/${pub1}`;
  const oldBuildPath = `${sitePath}/builds/${build1}/content`;
  const oldSnapshot = Buffer.from(
    await (await api(oldSnapshotPath)).arrayBuffer(),
  );
  const oldArtifact = await apiJson(oldBuildPath);
  const oldArtifactBytes = Buffer.from(oldArtifact.contentBase64, "base64");
  assert.equal(sha256(oldArtifactBytes), oldArtifact.sha256);
  const originalHead = await apiJson(publicHead);
  assert.equal(originalHead.publicationId, pub1);
  const oldRoute = originalHead.manifest.documents.find(
    ({ documentId }) => documentId === chineseDocId,
  ).route;
  const consoleURL = consoleOrigin + `/#/project/${projectId}`;
  const spacesURL = consoleURL + `/spaces?spaceId=${spaceId}&tab=structure`;
  const editorURL = (id) =>
    consoleURL + `/documents?documentId=${id}&locale=zh-CN`;
  const navigationURL =
    consoleURL + `/sites?siteId=${siteId}&siteTab=navigation`;
  const collectionsPath = `/spaces/${spaceId}/collections`;
  const documentTitle = "新手指南";
  const collectionName = "产品手册";
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(spacesURL);
  const newCollection = page.getByRole("button", {
    name: "新建集合",
    exact: true,
  });
  await newCollection.click();
  const collectionDialog = page.getByRole("dialog", { name: "新建顶级集合" });
  await collectionDialog.getByLabel("集合 Slug（可选）").waitFor();
  await axeZero("collection-create");
  await page.keyboard.press("Escape");
  await collectionDialog.waitFor({ state: "detached" });
  assert.equal(
    await newCollection.evaluate((button) => button === document.activeElement),
    true,
  );
  await newCollection.click();
  await collectionDialog.getByLabel("集合名称").fill(collectionName);
  await collectionDialog.getByRole("button", { name: "确认创建" }).click();
  await collectionDialog.waitFor({ state: "detached" });
  const collection = (await apiJson(collectionsPath)).items.find(
    ({ name }) => name === collectionName,
  );
  assert.equal(collection.slug, "chan-pin-shou-ce");
  assert.match(collection.collectionId, /^c_[0-9a-hjkmnp-tv-z]{16}$/);
  const collectionPath = `/collections/${collection.collectionId}`;
  await page.getByText(collectionName, { exact: true }).first().click();
  await page.getByRole("button", { name: "编辑集合 Slug" }).click();
  const editCollectionSlug = page.getByRole("textbox", {
    name: "集合 Slug",
    exact: true,
  });
  await editCollectionSlug.fill("guides");
  // A second client changes the same metadata basis. The draft input stays
  // visible on 412 and only an explicit re-read adopts the newer basis.
  const collectionTag = (await api(collectionPath)).headers.get("etag");
  await apiJson(
    collectionPath,
    write("PATCH", { slug: "product-guides" }, { "If-Match": collectionTag }),
  );
  await page.getByRole("button", { name: "保存集合 Slug" }).click();
  await page
    .getByRole("alert")
    .filter({ hasText: /并发修改/ })
    .waitFor();
  assert.equal(await editCollectionSlug.inputValue(), "guides");
  await page.getByRole("button", { name: "重新读取集合" }).click();
  await until(
    async () => (await editCollectionSlug.inputValue()) === "product-guides",
    "fresh collection basis",
  );
  await editCollectionSlug.fill("guides");
  await page.getByRole("button", { name: "保存集合 Slug" }).click();
  await page.getByText("集合 Slug 已保存。").waitFor();
  assert.equal((await apiJson(collectionPath)).slug, "guides");
  await axeZero("collection-properties");
  await shot("05-collection-slug-properties");

  const documentPath = `/spaces/${spaceId}/documents`;
  await page.getByRole("button", { name: "新建文档", exact: true }).click();
  const createDialog = page.getByRole("dialog", { name: "新建知识文档" });
  await createDialog.getByLabel("文档标题").fill(documentTitle);
  await createDialog.getByLabel("文档 Slug（可选）").waitFor();
  await createDialog.getByRole("combobox", { name: "受众分类" }).click();
  await page.getByRole("option", { name: "Public（公开）" }).click();
  await axeZero("document-create");
  await createDialog
    .getByRole("button", { name: "创建文档", exact: true })
    .click();
  await createDialog.waitFor({ state: "detached" });
  const manual = await waitValue(async () => {
    const { items } = await apiJson(documentPath);
    return items.find((item) =>
      item.variants.some((variant) => variant.title === documentTitle),
    );
  }, "created Document");
  assert.equal(manual.slug, "xin-shou-zhi-nan");
  assert.match(manual.documentId, /^d_[0-9a-hjkmnp-tv-z]{16}$/);
  await page.goto(editorURL(manual.documentId));
  const props = page.getByRole("button", { name: "属性", exact: true });
  await props.waitFor();
  if ((await props.getAttribute("aria-expanded")) === "false")
    await props.click();
  const editDocumentSlug = page.getByRole("textbox", {
    name: "文档 Slug",
    exact: true,
  });
  await editDocumentSlug.fill("quick-start");
  await page.getByRole("button", { name: "保存治理设置" }).click();
  await page.getByText("治理设置已保存").waitFor();
  assert.equal(
    (await apiJson(`/documents/${manual.documentId}`)).slug,
    "quick-start",
  );
  await axeZero("document-slug-properties");
  await shot("06-document-slug-properties");
  markPass(
    "PASS 9: Real Console Document and Collection Slug creation, edit, stale Collection ETag, keyboard focus and axe.",
  );

  const createDoc = async (space, collectionId, title, target) =>
    apiJson(
      `/spaces/${space}/documents`,
      write(
        "POST",
        {
          locale: "zh-CN",
          title,
          audience: "Public",
          membership: {
            collectionIds: [collectionId],
            primaryCollectionId: collectionId,
          },
          body: kdoc(title, target),
        },
        key(),
      ),
    );
  const dynamic = await createDoc(
    spaceId,
    collection.collectionId,
    "Getting Started",
    manual.documentId,
  );
  const secondSpace = await apiJson(
    `/projects/${projectId}/spaces`,
    write("POST", { name: "验收独立空间" }, key()),
  );
  const secondCollection = await apiJson(
    `/spaces/${secondSpace.spaceId}/collections`,
    write("POST", { name: "Second Guides" }, key()),
  );
  const other = await createDoc(
    secondSpace.spaceId,
    secondCollection.collectionId,
    "Getting Started",
  );
  assert.equal(dynamic.slug, "getting-started");
  assert.equal(other.slug, dynamic.slug);

  const approve = async (doc) => {
    const locale = "?locale=zh-CN";
    const p = `/documents/${doc.documentId}`;
    const draft = await apiJson(p + "/draft" + locale);
    const revision = await apiJson(
      p + "/revisions" + locale,
      write(
        "POST",
        {
          expectedWorkingCopyVersion: draft.workingCopyVersion,
          expectedApprovedRevision: draft.approvedRevision,
        },
        key(),
      ),
    );
    for (const action of ["submit", "approve"]) {
      const editorial = p + "/editorial" + locale;
      const current = await api(editorial);
      await apiJson(
        editorial,
        write(
          "POST",
          {
            action,
            revision: revision.revision,
            expectedApprovedRevision: draft.approvedRevision,
            ...(action === "approve" ? { reason: "P2-T073 联合验收" } : {}),
          },
          { ...key(), "If-Match": current.headers.get("etag") },
        ),
      );
    }
  };
  for (const doc of [manual, dynamic, other]) await approve(doc);
  assert.equal((await apiJson(publicHead)).publicationId, pub1);

  const sourcesPath = sitePath + "/sources";
  const sources = await api(sourcesPath);
  const sourceBody = await sources.json();
  const entries = [
    ...sourceBody.sources,
    {
      kind: "space",
      label: "验收独立空间",
      spaceId: secondSpace.spaceId,
      collectionId: null,
    },
  ];
  await apiJson(
    sourcesPath,
    write(
      "PUT",
      { sources: entries },
      { "If-Match": sources.headers.get("etag") },
    ),
  );

  await page.goto(navigationURL);
  const addPage = page.getByRole("combobox", { name: "选择要链接的文档" });
  await addPage.click();
  await page.getByRole("option", { name: new RegExp(documentTitle) }).click();
  const addScope = page.getByRole("combobox", { name: "选择要引用的集合" });
  await addScope.click();
  await page.getByRole("option", { name: new RegExp(collectionName) }).click();
  await addScope.click();
  await page.getByRole("option", { name: /Second Guides/ }).click();
  await page.getByRole("button", { name: "保存导航草稿" }).click();
  await page
    .getByText("导航已保存到站点草稿；当前 Publication 保持不变。")
    .waitFor();
  const navPath = sitePath + "/navigation";
  const navigation = await api(navPath);
  const { nodes } = await navigation.json();
  assert.equal(
    nodes.find(({ documentId }) => documentId === manual.documentId).route,
    "/quick-start",
  );
  assert.equal(
    nodes.find(({ collectionId }) => collectionId === collection.collectionId)
      .route,
    "/guides",
  );
  const foreignNode = nodes.find(
    ({ collectionId }) => collectionId === secondCollection.collectionId,
  );
  assert.equal(foreignNode.route, "/second-guides");
  // Two stored paths can share the same folder once a trailing slash is
  // normalized. The generated routes must keep the two identities distinct.
  foreignNode.route = "/guides/";
  await apiJson(
    navPath,
    write("PUT", { nodes }, { "If-Match": navigation.headers.get("etag") }),
  );
  const resolution = await apiJson(navPath + "/resolution");
  const previewRoutes = Object.fromEntries(
    resolution.nodes.flatMap((node) =>
      (node.children ?? []).map((child) => [child.documentId, child.route]),
    ),
  );
  assert.equal(previewRoutes[dynamic.documentId], "/guides/getting-started");
  assert.match(
    previewRoutes[other.documentId],
    /^\/guides\/getting-started-[a-f0-9]{8}$/,
  );
  assert.match(previewRoutes[chineseDocId], /\/page-[a-f0-9]{10}$/);
  assert.equal(resolution.conflicts.length, 0);

  for (const theme of ["pine", "slate", "warm", "midnight"]) {
    await page.evaluate(
      (value) => localStorage.setItem("docfabric:console-theme", value),
      theme,
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("tree", { name: "站点导航树" }).waitFor();
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await axeZero("slug-navigation-" + theme);
  }
  await shot("07-readable-navigation-390");
  markPass(
    "PASS 10: Persisted manual and dynamic Slugs, deterministic cross-Space suffix, legacy alias and four Console themes at 390px with zero axe violations.",
  );

  const publish = async (p) => {
    const snapshot = await apiJson(
      p + "/publications",
      write("POST", {}, key()),
    );
    const build = await apiJson(
      p + `/publications/${snapshot.publicationId}/builds`,
      write("POST", { retryOf: null }, key()),
    );
    const buildPath = p + `/builds/${build.buildId}`;
    const successful = await waitValue(async () => {
      const value = await apiJson(buildPath);
      assert.notEqual(value.state, "failed", JSON.stringify(value.error));
      return value.state === "succeeded" ? value : null;
    }, "Slug build");
    const activation = await apiJson(buildPath + "/activation");
    await apiJson(
      buildPath + "/activation",
      write(
        "POST",
        {
          confirmed: true,
          comparisonToken: activation.comparisonToken,
        },
        key(),
      ),
    );
    return { snapshot, build: successful };
  };
  const preceding = (await apiJson(sitePath + "/publications")).items;
  const current = await publish(sitePath);
  assert.equal(
    current.snapshot.snapshotNo,
    Math.max(...preceding.map(({ snapshotNo }) => snapshotNo)) + 1,
  );
  assert.equal(
    (
      await apiJson(
        sitePath + "/publications/" + current.snapshot.publicationId,
      )
    ).snapshotNo,
    current.snapshot.snapshotNo,
  );
  assert.equal(current.build.buildNo, 3);
  const head = await apiJson(publicHead);
  const readerRoutes = Object.fromEntries(
    head.manifest.documents.map((item) => [item.documentId, item.route]),
  );
  assert.equal(readerRoutes[manual.documentId], "/zh-CN/quick-start");
  for (const doc of [dynamic, other]) {
    assert.equal(
      readerRoutes[doc.documentId],
      "/zh-CN" + previewRoutes[doc.documentId],
    );
  }
  assert.equal(readerRoutes[chineseDocId], oldRoute);
  assert.deepEqual(
    Buffer.from(await (await api(oldSnapshotPath)).arrayBuffer()),
    oldSnapshot,
  );
  assert.deepEqual(
    Buffer.from((await apiJson(oldBuildPath)).contentBase64, "base64"),
    oldArtifactBytes,
  );

  const dist = path.join(temp, "public-reader");
  const renderer = path.resolve("apps/site-renderer");
  const renderEnv = {
    ...process.env,
    DOCFABRIC_SITE_ID: siteId,
    DOCFABRIC_CORE_URL: coreBase,
  };
  command("pnpm", ["exec", "astro", "build", "--outDir", dist], {
    cwd: renderer,
    env: renderEnv,
  });
  const listener = createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      const name = path.join(dist, pathname);
      const file = path.extname(name) ? name : path.join(name, "index.html");
      const content = await readFile(file);
      res.setHeader(
        "Content-Type",
        {
          ".css": "text/css",
          ".js": "text/javascript",
          ".html": "text/html; charset=utf-8",
          ".woff2": "font/woff2",
        }[path.extname(file)] ?? "application/octet-stream",
      );
      res.end(content);
    } catch {
      res.writeHead(404).end();
    }
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const publicOrigin = `http://127.0.0.1:${listener.address().port}`;
  let privateReader;
  const browsers = [];
  try {
    const restrictedName = "P2-T073 受限可读路由";
    const restricted = await apiJson(
      `/projects/${projectId}/sites`,
      write(
        "POST",
        {
          name: restrictedName,
          template: "internal-knowledge",
          ownerUserId: adminUserId,
        },
        key(),
      ),
    );
    const restrictedPath = `/sites/${restricted.siteId}`;
    const basis = await api(restrictedPath);
    const draft = (await basis.json()).draft;
    await apiJson(
      restrictedPath + "/draft",
      write(
        "PUT",
        {
          ...draft,
          accessMode: "restricted",
          defaultLocale: "zh-CN",
          enabledLocales: ["zh-CN"],
        },
        { "If-Match": basis.headers.get("etag") },
      ),
    );
    const restrictedSources = await api(restrictedPath + "/sources");
    await apiJson(
      restrictedPath + "/sources",
      write(
        "PUT",
        { sources: entries },
        { "If-Match": restrictedSources.headers.get("etag") },
      ),
    );
    const restrictedNav = await api(restrictedPath + "/navigation");
    await apiJson(
      restrictedPath + "/navigation",
      write(
        "PUT",
        { nodes },
        { "If-Match": restrictedNav.headers.get("etag") },
      ),
    );
    await publish(restrictedPath);

    const out = path.join(temp, "private-reader");
    const privateEnv = {
      ...renderEnv,
      DOCFABRIC_SITE_MODE: "private",
      DOCFABRIC_SITE_ID: restricted.siteId,
      DOCFABRIC_ORGANIZATION_ID: orgId,
      HOST: "127.0.0.1",
      PORT: "0",
    };
    command("pnpm", ["exec", "astro", "build", "--outDir", out], {
      cwd: renderer,
      env: privateEnv,
    });
    privateReader = spawn(
      process.execPath,
      [path.join(out, "server/entry.mjs")],
      { env: privateEnv, stdio: ["ignore", "pipe", "inherit"] },
    );
    const privateOrigin = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("SSR startup timed out")),
        15000,
      );
      privateReader.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error("SSR exited " + code));
      });
      privateReader.stdout.on("data", (chunk) => {
        const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
    });
    const dynamicRoute = readerRoutes[dynamic.documentId];
    const blocked = await fetch(privateOrigin + dynamicRoute);
    assert.equal(blocked.status, 401);
    assert.match(blocked.headers.get("cache-control") ?? "", /no-store/);
    assert(!(await blocked.text()).includes("Getting Started"));

    const browserReport = {};
    const adminState = await page.context().storageState();
    for (const engine of [chromium, webkit, firefox]) {
      let reader;
      try {
        reader = await engine.launch();
      } catch (error) {
        if (
          engine !== firefox ||
          !String(error).includes("Could not find profile folder")
        )
          throw error;
        browserReport[engine.name()] = {
          status: "NOT_VERIFIED",
          reason: "Could not find profile folder",
        };
        console.log(
          "NOT VERIFIED: Firefox could not find its Playwright profile folder.",
        );
        continue;
      }
      browsers.push(reader);
      const readerContext = await reader.newContext();
      const active = await readerContext.newPage();
      const checkReader = async (url, route, locked) => {
        const response = await active.goto(url);
        assert.equal(response.status(), 200, url);
        if (locked)
          assert.match(response.headers()["cache-control"] ?? "", /no-store/);
        await active
          .getByRole("heading", { name: "Getting Started", exact: true })
          .first()
          .waitFor();
        await active
          .locator(`#reader-nav a[aria-current="page"][href="${route}"]`)
          .first()
          .waitFor();
        const result = await new AxeBuilder({ page: active })
          .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
          .analyze();
        assert.deepEqual(
          result.violations,
          [],
          `${engine.name()} axe: ${JSON.stringify(result.violations)}`,
        );
        const target = active
          .locator("main")
          .getByRole("link", { name: documentTitle })
          .first();
        await target.click();
        await active.waitForURL("**" + readerRoutes[manual.documentId]);
      };
      await checkReader(publicOrigin + dynamicRoute, dynamicRoute, false);
      await active.goto(publicOrigin + oldRoute);
      await active.getByText("如何创建过程", { exact: true }).first().waitFor();
      await active.goto(publicOrigin + readerRoutes[other.documentId]);
      await active
        .getByRole("heading", { name: "Getting Started", exact: true })
        .first()
        .waitFor();
      await active.setExtraHTTPHeaders({ Authorization: auth.Authorization });
      await checkReader(privateOrigin + dynamicRoute, dynamicRoute, true);
      if (engine === chromium)
        await active.screenshot({
          path: path.join(evidenceDir, "08-restricted-readable-reader.png"),
        });
      await readerContext.close();
      const consoleContext = await reader.newContext({
        storageState: adminState,
        viewport: { width: 390, height: 844 },
      });
      const consolePage = await consoleContext.newPage();
      await consolePage.goto(navigationURL);
      await consolePage.getByRole("tree", { name: "站点导航树" }).waitFor();
      assert(
        await consolePage.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      );
      const consoleScan = await new AxeBuilder({ page: consolePage })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
        .analyze();
      assert.deepEqual(
        consoleScan.violations,
        [],
        `${engine.name()} Admin Web axe`,
      );
      await consoleContext.close();
      browserReport[engine.name()] = {
        status: "PASS",
        version: reader.version(),
      };
      console.log(
        `PASS: ${engine.name()} ${reader.version()} renders public static and authorized SSR Slug routes and links, with 0 axe violations.`,
      );
    }
    markPass(
      "PASS 11: Real Worker and Astro static/SSR routes, exact links and highlights, authorization, old URL and old manifest/artifact bytes.",
    );

    const rollback = await apiJson(sitePath + `/builds/${build1}/rollback`);
    await apiJson(
      sitePath + `/builds/${build1}/rollback`,
      write(
        "POST",
        {
          confirmed: true,
          comparisonToken: rollback.comparisonToken,
          policyConfirmed: rollback.policyChanged,
          reason: "P2-T073 联合验收",
        },
        key(),
      ),
    );
    const restored = await apiJson(publicHead);
    assert.equal(restored.buildId, build1);
    assert.equal(
      restored.manifest.documents.find(
        ({ documentId }) => documentId === chineseDocId,
      ).route,
      oldRoute,
    );
    assert.deepEqual(
      Buffer.from((await apiJson(oldBuildPath)).contentBase64, "base64"),
      oldArtifactBytes,
    );
    assert.equal(
      (await apiJson(sitePath + `/publications/${pub1}/builds`)).items.length,
      1,
    );
    const legacyDocument = `/documents/${chineseDocId}/governance`;
    const legacyBasis = await api(legacyDocument);
    const legacyMetadata = await legacyBasis.json();
    assert.equal(legacyMetadata.slug, undefined);
    await apiJson(
      legacyDocument,
      write(
        "PUT",
        {
          ownerUserId: legacyMetadata.ownerUserId,
          reviewDate: legacyMetadata.reviewDate,
          expirationDate: legacyMetadata.expirationDate,
          slug: "legacy-quickstart",
        },
        { "If-Match": legacyBasis.headers.get("etag") },
      ),
    );
    const afterSlugUpdate = await apiJson(publicHead);
    assert.equal(afterSlugUpdate.buildId, build1);
    assert.deepEqual(afterSlugUpdate.manifest, restored.manifest);
    assert.deepEqual(
      Buffer.from(await (await api(oldSnapshotPath)).arrayBuffer()),
      oldSnapshot,
    );
    assert.deepEqual(
      Buffer.from((await apiJson(oldBuildPath)).contentBase64, "base64"),
      oldArtifactBytes,
    );
    markPass(
      "PASS 12: Rollback reuses the original artifact; editing an identity in the active legacy snapshot preserves the exact manifest and artifact.",
    );
    return {
      browserReport,
      readerRoutes,
      oldRoute,
      snapshotNo: current.snapshot.snapshotNo,
      buildNo: current.build.buildNo,
      oldManifestEnvelopeSHA256: sha256(oldSnapshot),
      oldArtifactSHA256: oldArtifact.sha256,
      oldArtifactBytes: oldArtifactBytes.length,
    };
  } finally {
    for (const browser of browsers) await browser.close();
    privateReader?.kill("SIGTERM");
    await new Promise((resolve) => listener.close(resolve));
  }
}
