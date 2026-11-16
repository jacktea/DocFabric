// P3-T015. Uses the disposable PostgreSQL/Core/Worker stack of the query runner.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "playwright";
import { compileAPI, loadOpenAPI } from "./openapi-contract.mjs";
import { serveConsole } from "./admin-search-navigation-browser.mjs";

/** @typedef {{status:number,body:any,etag:string|null}} Result */
/** @typedef {(method:string,route:string,body?:unknown,headers?:Record<string,string>)=>Promise<Result>} Request */
/** @typedef {{base:string,projectId:string,temp:string,sql:(sql:string)=>string,email:string,password:string,admin:Request,member:Request,outsiderToken:string,approveDoc:(id:string,locale:string)=>Promise<number>}} Options */

/** @param {Result} result @param {number} status */
function expect(result, status) {
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}

/** @param {string} id @param {string} documentId @param {string} [blockId] */
const ref = (id, documentId, blockId) => ({
  type: "documentRef",
  id,
  attrs: { documentId, ...(blockId ? { blockId } : {}) },
});
/** @param {string} id @param {string} label */
const heading = (id, label) => ({
  type: "heading",
  id,
  attrs: { level: 2 },
  content: [{ type: "text", text: label }],
});
/** @param {unknown[]} content */
const body = (content) => ({
  schema: "kdoc",
  version: 1,
  type: "document",
  content,
});
/** @param {unknown[]} content */
const disclosure = (content) => ({
  type: "details",
  id: "disclosure",
  attrs: { summary: "折叠章节" },
  content,
});
/** @param {Result} [result] */
function key(result) {
  const headers = { "Idempotency-Key": randomUUID() };
  if (!result) return headers;
  assert(result.etag);
  return { ...headers, "If-Match": result.etag };
}

/** @param {Options} input */
export async function verifyPublicationReferences(input) {
  const {
    base,
    projectId,
    temp,
    sql,
    email,
    password,
    admin,
    member,
    outsiderToken,
    approveDoc,
  } = input;
  const output = process.env.DOCFABRIC_P3_T015_EVIDENCE_DIR ?? temp;
  mkdirSync(output, { recursive: true });
  const project = `/projects/${projectId}`;
  const schema = compileAPI(await loadOpenAPI());
  /** @param {string} name */
  const space = async (name) =>
    expect(await admin("POST", project + "/spaces", { name }, key()), 201)
      .spaceId;
  const sourceSpace = await space("Publication source");
  const targetSpace = await space("Publication target");
  const privateSpace = await space("Publication confidential");
  const product = expect(
    await admin(
      "POST",
      project + "/versions",
      { key: "links-v1", name: "Links V1" },
      key(),
    ),
    201,
  ).versionId;
  assert(product);

  /** @param {string} spaceId @param {string} title @param {string} locale @param {unknown[]} content @param {string[]} [versions] */
  const doc = async (spaceId, title, locale, content, versions = []) =>
    expect(
      await admin(
        "POST",
        `/spaces/${spaceId}/documents`,
        {
          title,
          locale,
          audience: "Public",
          applicableProductVersionIds: versions,
          membership: { collectionIds: [], primaryCollectionId: null },
          body: body(content),
        },
        key(),
      ),
      201,
    ).documentId;
  /** @param {string} documentId @param {string} locale @param {unknown[]} blocks */
  const edit = async (documentId, locale, blocks) => {
    const url = `/documents/${documentId}/draft?locale=${locale}`;
    const read = await admin("GET", url);
    const current = expect(read, 200);
    expect(
      await admin(
        "PUT",
        url,
        {
          expectedApprovedRevision: current.approvedRevision,
          title: current.title,
          audience: current.audience,
          applicableProductVersionIds: current.applicableProductVersionIds,
          body: body(blocks),
        },
        key(read),
      ),
      200,
    );
  };
  const target = await doc(targetSpace, "链接目标", "en", [
    disclosure([heading("target-anchor", "固定目标章节")]),
  ]);
  const source = await doc(sourceSpace, "链接来源", "zh", [], [product]);
  await edit(source, "zh", [
    heading("source-anchor", "来源章节"),
    ref("cross-ref", target, "target-anchor"),
    ref("whole-ref", target),
    ref("self-ref", source, "source-anchor"),
    {
      type: "paragraph",
      id: "local-link",
      content: [
        {
          type: "text",
          text: "本页章节",
          marks: [{ type: "link", attrs: { href: "#source-anchor" } }],
        },
      ],
    },
  ]);
  await edit(target, "en", [
    disclosure([heading("target-anchor", "固定目标章节")]),
    ref("back-ref", source, "source-anchor"),
  ]);
  // Core has no Document Locale creation operation. Seed the additional
  // WorkingCopy, then freeze, submit and approve it through actual APIs.
  const english = body([
    heading("source-anchor", "English source heading"),
    ref("cross-ref", target, "target-anchor"),
  ]);
  sql(`INSERT INTO document_variants(document_id,locale) VALUES('${source}','en');
    INSERT INTO document_working_copies(document_id,locale,version,title,audience,applicable_product_version_ids,body)
    VALUES('${source}','en','links-en-seed','English source','Public','${JSON.stringify([product])}','${JSON.stringify(english)}');`);
  await approveDoc(source, "zh");
  await approveDoc(source, "en");
  await approveDoc(target, "en");

  const site = expect(
    await admin(
      "POST",
      project + "/sites",
      {
        name: "Publication links acceptance",
        template: "internal-knowledge",
        ownerUserId: "member-user",
      },
      key(),
    ),
    201,
  ).siteId;
  const sitePath = "/sites/" + site;
  /** @param {Record<string,unknown>} patch */
  const draft = async (patch) => {
    const current = await admin("GET", sitePath);
    expect(
      await admin(
        "PUT",
        sitePath + "/draft",
        { ...expect(current, 200).draft, ...patch },
        key(current),
      ),
      200,
    );
  };
  /** @param {string[]} ids */
  const sources = async (ids) => {
    const current = await admin("GET", sitePath + "/sources");
    expect(current, 200);
    expect(
      await admin(
        "PUT",
        sitePath + "/sources",
        {
          sources: ids.map((spaceId, index) => ({
            kind: "space",
            label: "Source " + index,
            spaceId,
            collectionId: null,
          })),
        },
        key(current),
      ),
      200,
    );
  };
  /** @param {string} targetRoute */
  const navigation = async (targetRoute) => {
    const current = await admin("GET", sitePath + "/navigation");
    expect(current, 200);
    expect(
      await admin(
        "PUT",
        sitePath + "/navigation",
        {
          nodes: [
            {
              nodeId: "source-page",
              kind: "page",
              label: "Source",
              route: "/source",
              spaceId: null,
              collectionId: null,
              children: null,
              documentId: source,
            },
            {
              nodeId: "target-page",
              kind: "page",
              label: "Target",
              route: "/" + targetRoute,
              spaceId: null,
              collectionId: null,
              children: null,
              documentId: target,
            },
          ],
        },
        key(current),
      ),
      200,
    );
  };
  /** @param {"/previews"|"/publications"} endpoint @param {Request} [actor] */
  const reject = async (endpoint, actor = admin) => {
    const result = expect(
      await actor("POST", sitePath + endpoint, {}, key()),
      422,
    );
    assert.deepEqual(result.errors, [
      { pointer: "/references", code: "inconsistent" },
    ]);
    const valid = schema.validateOperation(
      endpoint === "/previews" ? "createSitePreview" : "createSitePublication",
      "response",
      {
        headers: {
          "content-type": "application/problem+json",
          "cache-control": "no-store",
        },
        body: result,
      },
      422,
    );
    assert(valid.valid, JSON.stringify(valid.errors));
    return result;
  };
  /** @param {any} report @param {string} reason @param {string} [locale] */
  function find(report, reason, locale = "zh") {
    const item = report.referenceDiagnostics.find(
      (/** @type {any} */ row) =>
        row.blockId === "cross-ref" && row.targetLocale === locale,
    );
    assert.equal(item?.reason, reason, JSON.stringify(report));
    assert.equal(item.pointer, "/content/1");
    return item;
  }
  await draft({
    accessMode: "restricted",
    defaultLocale: "en",
    enabledLocales: ["en", "zh"],
    missingLocalePolicy: "hide",
    fallbackLocale: null,
  });
  await sources([sourceSpace]);
  find(await reject("/previews"), "source_excluded");
  find(await reject("/publications"), "source_excluded");
  expect(await member("GET", sitePath), 200);
  await sources([sourceSpace, targetSpace]);
  find(await reject("/previews"), "locale_hidden");
  await draft({ productVersionId: product });
  find(await reject("/publications"), "version_excluded", "en");
  await draft({ productVersionId: null });
  sql(
    `INSERT INTO document_variants(document_id,locale) VALUES('${target}','zh');`,
  );
  find(await reject("/previews"), "target_unapproved");
  console.log(
    "L04/L05: source and product version exclusion, missing translation and unapproved target block snapshot generation.",
  );

  const hidden = await doc(privateSpace, "Private source title", "zh", [
    ref("hidden-ref", "missing-hidden"),
  ]);
  await approveDoc(hidden, "zh");
  const permissions = project + `/permissions?spaceId=${privateSpace}`;
  /** @param {string|null} role */
  const grant = async (role) => {
    const current = await admin("GET", permissions);
    expect(current, 200);
    expect(
      await admin(
        "PUT",
        permissions,
        {
          mode: "restricted",
          userId: "member-user",
          role,
        },
        key(current),
      ),
      200,
    );
  };
  await grant("viewer");
  await sources([privateSpace]);
  assert.equal(
    (await reject("/previews", member)).referenceDiagnostics[0].sourceId,
    hidden,
  );
  await grant(null);
  const mask = await reject("/previews", member);
  assert.deepEqual(mask.referenceDiagnostics, []);
  assert.equal(mask.diagnosticsTruncated, false);
  for (const secret of [
    hidden,
    "hidden-ref",
    "missing-hidden",
    "Private source title",
  ])
    assert(!JSON.stringify(mask).includes(secret));
  console.log(
    "L03: actual grant revocation masks source identity, block and count from a Site owner.",
  );

  const maskSpace = await space("Reference masking cases");
  sql(`INSERT INTO projects(id,organization_id,name,default_locale,metadata_version)
      VALUES('links-foreign-project','query-org','Unrelated project','en','links-foreign-meta');
    INSERT INTO spaces(id,project_id,name) VALUES('links-foreign-space','links-foreign-project','Unrelated space');
    INSERT INTO documents(id,project_id,space_id,metadata_version)
      VALUES('links-foreign-doc','links-foreign-project','links-foreign-space','links-foreign-doc-meta');`);
  const maskSource = await doc(maskSpace, "Reference masking source", "zh", [
    ref("private-target", hidden),
    ref("cross-project-target", "links-foreign-doc"),
    ref("missing-target", "absent-reference"),
    ...Array.from({ length: 100 }, (_, index) =>
      ref("extra-" + index, "absent-reference"),
    ),
  ]);
  await approveDoc(maskSource, "zh");
  await sources([maskSpace]);
  const maskedTargets = await reject("/previews", member);
  assert.equal(maskedTargets.referenceDiagnostics.length, 100);
  assert.equal(maskedTargets.diagnosticsTruncated, true);
  for (const item of maskedTargets.referenceDiagnostics) {
    assert.equal(item.reason, "target_unavailable");
    assert.equal(item.sourceId, maskSource);
    assert(!Object.hasOwn(item, "targetDocumentId"));
  }
  for (const id of [hidden, "links-foreign-doc", "absent-reference"])
    assert(!JSON.stringify(maskedTargets).includes(id));
  console.log(
    "L03: cross-Project, missing and unreadable targets share one mask; bounds and truncation cover only visible occurrences.",
  );

  await sources([sourceSpace, targetSpace]);
  await navigation("target");
  const { server, origin } = await serveConsole(base);
  const browser = await chromium.launch();
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let reader;
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    });
    const login = await context.request.post(origin + "/api/v1/auth/login", {
      data: { email, password },
    });
    assert.equal(login.status(), 200, await login.text());
    const page = await context.newPage();
    /** @type {string[]} */
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(String(error)));
    const consoleLink =
      origin + `/#/project/${projectId}/sites?siteId=${site}&siteTab=preview`;
    await page.goto(consoleLink);
    await page.getByText("还没有草稿预览", { exact: true }).waitFor();
    const parse = page.getByRole("button", {
      name: "重新解析并预览",
      exact: true,
    });
    await page.route("**/api/v1/sites/*/previews", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.abort("failed");
    });
    await parse.focus();
    await page.keyboard.press("Enter");
    await page.getByText("正在处理预览请求…", { exact: true }).waitFor();
    await parse.waitFor();
    await page.unroute("**/api/v1/sites/*/previews");
    await parse.click();
    const report = page.getByRole("region", { name: "发布引用诊断" });
    await report
      .getByText("目标文档没有可供发布的已批准修订。")
      .first()
      .waitFor();
    await page.waitForFunction(
      () => document.documentElement.scrollWidth === innerWidth,
    );
    const inspect = report.getByRole("link", { name: "定位源引用" }).first();
    assert.match(
      (await inspect.getAttribute("href")) ?? "",
      /blockId=cross-ref.*revision=1/,
    );
    await page.screenshot({
      path: path.join(output, "P3-T015-diagnostics-390.png"),
    });

    await inspect.click();
    await page.waitForFunction(
      () =>
        document.activeElement?.getAttribute("data-block-id") === "cross-ref",
    );
    await page.goBack();
    await parse.waitFor();
    console.log(
      "L07: the diagnostic link focuses the source block in the exact approved revision.",
    );

    await draft({ missingLocalePolicy: "fallback", fallbackLocale: "en" });
    await page.setViewportSize({ width: 1440, height: 900 });
    const success = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith(sitePath + "/previews"),
    );
    await parse.click();
    const previewResponse = await success;
    assert.equal(previewResponse.status(), 201, await previewResponse.text());
    await page
      .getByRole("navigation", { name: "预览目录" })
      .getByRole("link", { name: "Source", exact: true })
      .click();
    const preview = page.getByRole("article", { name: "快照正文" });
    await preview
      .getByRole("heading", { name: "English source", exact: true })
      .waitFor();
    const sourceLink = preview.locator("#preview-block-cross-ref");
    await sourceLink.focus();
    await page.keyboard.press("Enter");
    const previewAnchor = preview.locator("#preview-block-target-anchor");
    await previewAnchor.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.id === "preview-block-target-anchor",
    );
    assert.equal(
      await previewAnchor
        .locator("xpath=ancestor::details")
        .getAttribute("open"),
      "",
    );
    await page.reload();
    await previewAnchor.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.id === "preview-block-target-anchor",
    );
    await page.screenshot({
      path: path.join(output, "P3-T015-preview-1440.png"),
    });
    await page.goBack();
    await preview
      .getByRole("heading", { name: "English source", exact: true })
      .waitFor();
    await page.waitForFunction(
      () => document.documentElement.scrollWidth === innerWidth,
    );
    assert.deepEqual(pageErrors, []);
    console.log(
      "L07/L12: real console empty/loading, injected transport failure/retry, diagnostic layout, keyboard chapter focus, reload and browser Back at 390/1440 CSS px.",
    );

    const fresh = expect(
      await admin("POST", sitePath + "/previews", {}, key()),
      201,
    );
    assert(
      fresh.snapshot.manifest.documents.some(
        (/** @type {any} */ entry) =>
          entry.documentId === target &&
          entry.locale.target === "zh" &&
          entry.locale.fallback,
      ),
    );
    assert(fresh.snapshot.summary.fallback > 0);
    /** @param {string} buildId @param {string} [state] */
    const complete = async (buildId, state = "succeeded") => {
      for (let i = 0; i < 150; i++) {
        const b = expect(
          await admin("GET", sitePath + "/builds/" + buildId),
          200,
        );
        if (["succeeded", "failed"].includes(b.state)) {
          assert.equal(b.state, state, JSON.stringify(b));
          return b;
        }
        await new Promise((r) => setTimeout(r, 150));
      }
      assert.fail("Worker did not finish build");
    };
    /** @param {string} buildId */
    const activate = async (buildId) => {
      const url = sitePath + `/builds/${buildId}/activation`;
      const comparison = expect(await admin("GET", url), 200);
      return expect(
        await admin(
          "POST",
          url,
          { confirmed: true, comparisonToken: comparison.comparisonToken },
          key(),
        ),
        201,
      );
    };
    const first = expect(
      await admin(
        "POST",
        sitePath + `/previews/${fresh.previewId}/builds`,
        {},
        key(),
      ),
      201,
    );
    assert.equal(first.publicationId, fresh.publicationId);
    assert((await complete(first.buildId)).warnings.length > 0);
    await activate(first.buildId);
    const active = async () =>
      expect(await admin("GET", sitePath), 200).currentPublicationId;
    assert.equal(await active(), fresh.publicationId);

    const out = path.join(temp, "restricted-reader");
    const readerEnv = {
      ...process.env,
      DOCFABRIC_SITE_MODE: "private",
      DOCFABRIC_SITE_ID: site,
      DOCFABRIC_CORE_URL: base,
      DOCFABRIC_ORGANIZATION_ID: "query-org",
      HOST: "127.0.0.1",
      PORT: "0",
    };
    const build = spawnSync(
      "pnpm",
      ["exec", "astro", "build", "--outDir", out],
      {
        cwd: path.resolve("apps/site-renderer"),
        env: readerEnv,
        encoding: "utf8",
      },
    );
    assert.equal(build.status, 0, build.stdout + build.stderr);
    reader = spawn(process.execPath, [path.join(out, "server/entry.mjs")], {
      env: readerEnv,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const readerOrigin = await new Promise((resolve, reject) => {
      const pending = setTimeout(
        () => reject(new Error("Reader server startup timed out")),
        15000,
      );
      reader?.once("exit", (code) => {
        clearTimeout(pending);
        reject(new Error("Reader exited " + code));
      });
      reader?.stdout?.on("data", (chunk) => {
        const address = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (address) {
          clearTimeout(pending);
          resolve(address[0]);
        }
      });
      reader?.stderr?.on("data", (chunk) => process.stderr.write(chunk));
    });
    const readerPage = await context.newPage();
    const sourceUrl = readerOrigin + "/zh/source";
    const oldLink = readerOrigin + "/zh/target#target-anchor";
    for (const [headers, status] of [
      [{}, 401],
      [{ authorization: `Bearer ${outsiderToken}` }, 403],
      [
        { authorization: "Bearer expired-fixture-token-for-restricted-reader" },
        401,
      ],
    ]) {
      const denied = await fetch(oldLink, {
        headers: /** @type {Record<string,string>} */ (headers),
      });
      assert.equal(denied.status, status);
      const html = await denied.text();
      assert(!html.includes("链接目标") && !html.includes("固定目标章节"));
      assert.match(denied.headers.get("cache-control") ?? "", /no-store/);
    }
    await readerPage.goto(sourceUrl);
    const card = readerPage.locator("#cross-ref");
    assert.equal(await card.getAttribute("href"), "/zh/target#target-anchor");
    assert.equal(
      await readerPage.locator("#whole-ref").getAttribute("href"),
      "/zh/target",
    );
    await readerPage.locator("#self-ref").click();
    await readerPage.waitForFunction(
      () => document.activeElement?.id === "source-anchor",
    );
    await card.focus();
    await readerPage.keyboard.press("Enter");
    const targetHeading = readerPage.locator("#target-anchor");
    await targetHeading.waitFor();
    await readerPage.waitForFunction(
      () => document.activeElement?.id === "target-anchor",
    );
    await readerPage.reload();
    await targetHeading.waitFor();
    await readerPage.locator("#back-ref").click();
    await readerPage.waitForURL(sourceUrl + "#source-anchor");
    const [tab] = await Promise.all([
      context.waitForEvent("page"),
      card.click({ modifiers: ["ControlOrMeta"] }),
    ]);
    await tab.locator("#target-anchor").waitFor();
    console.log(
      "L06/L09/L11: manifest-native links, self and mutual navigation, direct new tab, reload and disclosure focus. Restricted route denies absent, invalid and non-member credentials.",
    );

    await edit(target, "en", [
      heading("replacement-anchor", "替换章节"),
      ref("back-ref", source, "source-anchor"),
    ]);
    assert.equal((await readerPage.goto(oldLink))?.status(), 200);
    await approveDoc(target, "en");
    const stale = expect(
      await admin(
        "POST",
        sitePath + `/previews/${fresh.previewId}/builds`,
        {},
        key(),
      ),
      409,
    );
    assert.equal(stale.code, "PREVIEW_STALE");
    find(await reject("/publications"), "anchor_missing");
    assert.equal(await active(), fresh.publicationId);
    await readerPage.locator("#target-anchor").waitFor();

    // Fault injection into an isolated, unactivated snapshot proves the Worker
    // itself validates the bytes it builds, independently of preview admission.
    const damaged = expect(
      await admin("POST", sitePath + "/publications", {}, key()),
      422,
    );
    assert(damaged.referenceDiagnostics.length > 0);
    await edit(target, "en", [
      disclosure([heading("target-anchor", "更新后的固定章节")]),
      ref("back-ref", source, "source-anchor"),
    ]);
    await approveDoc(target, "en");
    await navigation("target-new");
    const next = expect(
      await admin("POST", sitePath + "/publications", {}, key()),
      201,
    );
    const faulty = expect(
      await admin("POST", sitePath + "/publications", {}, key()),
      201,
    );
    sql(`BEGIN; ALTER TABLE publications DISABLE TRIGGER USER;
      UPDATE publications SET manifest=jsonb_set(manifest,'{documents}', (SELECT jsonb_agg(d)
      FROM jsonb_array_elements(manifest->'documents') d WHERE d->>'documentId'<>'${target}'))
      WHERE id='${faulty.publicationId}';
      ALTER TABLE publications ENABLE TRIGGER USER; COMMIT;`);
    /** @param {string} id */
    const queue = async (id) =>
      expect(
        await admin(
          "POST",
          sitePath + `/publications/${id}/builds`,
          { retryOf: null },
          key(),
        ),
        201,
      );
    const badBuild = await queue(faulty.publicationId);
    assert.equal(
      (await complete(badBuild.buildId, "failed")).error,
      "SNAPSHOT_INVALID",
    );
    assert.equal(await active(), fresh.publicationId);
    const nextBuild = await queue(next.publicationId);
    await complete(nextBuild.buildId);
    await activate(nextBuild.buildId);
    await readerPage.goto(sourceUrl);
    assert.equal((await readerPage.goto(oldLink))?.status(), 404);
    await readerPage.goto(sourceUrl);
    assert.equal(
      await card.getAttribute("href"),
      "/zh/target-new#target-anchor",
    );
    const rollback = sitePath + `/builds/${first.buildId}/rollback`;
    const comparison = expect(await admin("GET", rollback), 200);
    expect(
      await admin(
        "POST",
        rollback,
        {
          confirmed: true,
          comparisonToken: comparison.comparisonToken,
          policyConfirmed: comparison.policyChanged,
          reason: "P3-T015 reference validation",
        },
        key(),
      ),
      201,
    );
    assert.equal((await readerPage.goto(oldLink))?.status(), 200);
    await readerPage.locator("#target-anchor").waitFor();
    assert.equal(await active(), fresh.publicationId);
    console.log(
      "L08: draft and approval changes preserve old bytes; stale preview 409; actual corrupt build SNAPSHOT_INVALID preserves Active; new route activation gives safe old-route 404 and retained-artifact rollback restores it.",
    );
    expect(
      await admin(
        "POST",
        "/spaces/" + targetSpace + "/archive",
        undefined,
        key(),
      ),
      200,
    );
    find(await reject("/publications"), "target_archived");
    assert.equal((await readerPage.reload())?.status(), 200);
    assert.equal(await active(), fresh.publicationId);
    console.log(
      "L04/L08: archiving the target Space blocks a later snapshot and preserves the active route.",
    );

    sql(
      "UPDATE auth_sessions SET created_at=clock_timestamp()-interval '2 seconds',expires_at=clock_timestamp()-interval '1 second' WHERE user_id='member-user'",
    );
    const expired = await readerPage.reload();
    assert.equal(expired?.status(), 401);
    assert(!(await readerPage.content()).includes("固定目标章节"));
    console.log(
      "L09: an actually expired local session is denied on restricted chapter refresh.",
    );
  } finally {
    if (reader?.exitCode === null) {
      const exited = once(reader, "exit");
      reader.kill("SIGTERM");
      await exited;
    }
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}
