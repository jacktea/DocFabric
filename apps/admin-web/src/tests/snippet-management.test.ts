import { FixtureSnippetService } from "../fixtures/services/snippetServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  HttpSnippetService,
  snippetContentKinds,
  snippetUpgradeState,
  type CoreSnippetReference,
} from "../services/snippetService.ts";

const kdoc = (id: string, text: string) => ({
  schema: "kdoc" as const,
  version: 1 as const,
  type: "document" as const,
  content: [
    {
      type: "paragraph" as const,
      id,
      content: [{ type: "text" as const, text }],
    },
  ],
});

test("Snippet: listing isolated by Project with search, status, usage filters and cursor pagination", async () => {
  const service = new FixtureSnippetService();

  // 1. Project isolation: other projects see nothing
  const other = await service.listSnippets("project-other");
  assert.equal(other.items.length, 0);
  assert.equal(other.totalCount, 0);

  // 2. Pagination
  const page1 = await service.listSnippets("project-airplm", { limit: 4 });
  assert.equal(page1.items.length, 4);
  assert.equal(page1.totalCount, 6);
  assert.equal(page1.nextCursor, "4");
  const page2 = await service.listSnippets("project-airplm", {
    cursor: page1.nextCursor!,
    limit: 4,
  });
  assert.equal(page2.items.length, 2);
  assert.equal(page2.nextCursor, null);
  const seen = new Set(page1.items.map((i) => i.snippetId));
  for (const item of page2.items)
    assert(!seen.has(item.snippetId), "duplicate across pages");

  // 3. Search by name fragment
  const byName = await service.listSnippets("project-airplm", {
    search: "oauth2",
  });
  assert.equal(byName.items.length, 1);
  assert.equal(byName.items[0].snippetId, "snp-oauth2-token");

  // 4. Status filter derives from the per-Locale approved pointer
  const approved = await service.listSnippets("project-airplm", {
    status: "approved",
  });
  const drafts = await service.listSnippets("project-airplm", {
    status: "draft",
  });
  for (const s of approved.items)
    assert(
      !drafts.items.some((d) => d.snippetId === s.snippetId),
      "approved and draft sets are disjoint",
    );
  // snp-cad-naming has never been approved (approvedRevision null) → draft
  assert(drafts.items.some((s) => s.snippetId === "snp-cad-naming"));
  // snp-sdk-install has pending draft edits on top of approved #2 → draft
  assert(drafts.items.some((s) => s.snippetId === "snp-sdk-install"));

  // 5. Usage filter from reverse references
  const referenced = await service.listSnippets("project-airplm", {
    usage: "referenced",
  });
  const unreferenced = await service.listSnippets("project-airplm", {
    usage: "unreferenced",
  });
  assert.equal(unreferenced.items.length, 1);
  assert.equal(unreferenced.items[0].snippetId, "snp-cad-naming");
  assert(referenced.items.every((s) => s.snippetId !== "snp-cad-naming"));
});

test("Snippet: display state derives approved pointer, latest approved revision, dirty draft and archived lifecycle", async () => {
  const service = new FixtureSnippetService();

  // Clean approved: pointer == latest, body identical
  const clean = await service.getSnippetDisplayState(
    "snp-oauth2-token",
    "zh-CN",
  );
  assert.equal(clean.approvedRevision, 1);
  assert.equal(clean.latestApprovedRevision, 1);
  assert.equal(clean.draftDirty, false);
  assert.equal(clean.lifecycle, "active");

  // Dirty draft on top of approved #2
  const dirty = await service.getSnippetDisplayState(
    "snp-sdk-install",
    "zh-CN",
  );
  assert.equal(dirty.approvedRevision, 2);
  assert.equal(dirty.latestApprovedRevision, 2);
  assert.equal(dirty.draftDirty, true);

  // Never-approved snippet: no pointer, no latest
  const fresh = await service.getSnippetDisplayState("snp-cad-naming", "zh-CN");
  assert.equal(fresh.approvedRevision, null);
  assert.equal(fresh.latestApprovedRevision, null);
  assert.equal(fresh.draftDirty, true);

  // Archived lifecycle freezes nothing about reads
  const tagged = await service.archiveSnippet(
    "snp-sla-table",
    '"snp-etag-snp-sla-table-active"',
  );
  assert.equal(tagged.value.lifecycle, "archived");
  const archived = await service.getSnippetDisplayState(
    "snp-sla-table",
    "zh-CN",
  );
  assert.equal(archived.lifecycle, "archived");
  assert.equal(archived.latestApprovedRevision, 3);
});

test("Snippet: create opens one Locale with no approved revision; save rotates ETag even on identical input and guards basis", async () => {
  const service = new FixtureSnippetService();
  const created = await service.createSnippet("project-airplm", {
    name: "回归测试片段",
    locale: "zh-CN",
    body: kdoc("snp-new-1", "初始内容") as never,
  });
  assert.equal(created.lifecycle, "active");
  assert.equal(created.projectId, "project-airplm");

  const draft1 = await service.getSnippetDraft(created.snippetId, "zh-CN");
  assert.equal(draft1.value.approvedRevision, null);

  // Missing locale draft is 404, never synthesized (ADR-018)
  await assert.rejects(
    () => service.getSnippetDraft(created.snippetId, "en-US"),
    (e: any) => e.status === 404,
  );

  // Successful save rotates the strong token
  const bodyA = kdoc("snp-new-1", "第一次保存");
  const draft2 = await service.saveSnippetDraft(
    created.snippetId,
    "zh-CN",
    { body: bodyA as never, expectedApprovedRevision: null },
    draft1.etag,
  );
  assert.notEqual(draft2.etag, draft1.etag);

  // Identical input still rotates (ADR-018)
  const draft3 = await service.saveSnippetDraft(
    created.snippetId,
    "zh-CN",
    { body: bodyA as never, expectedApprovedRevision: null },
    draft2.etag,
  );
  assert.notEqual(draft3.etag, draft2.etag);

  // Stale ETag → 412
  await assert.rejects(
    () =>
      service.saveSnippetDraft(
        created.snippetId,
        "zh-CN",
        { body: bodyA as never, expectedApprovedRevision: null },
        draft1.etag,
      ),
    (e: any) => e.status === 412,
  );

  // Stale approved basis → 409 (approved pointer changed under the draft)
  await service.createSnippetRevision(created.snippetId, "zh-CN", {
    expectedWorkingCopyVersion: draft3.value.workingCopyVersion,
    expectedApprovedRevision: null,
  });
  await service.approveSnippetRevision(
    created.snippetId,
    "zh-CN",
    1,
    { expectedApprovedRevision: null },
    (await service.getSnippet(created.snippetId)).etag,
  );
  await assert.rejects(
    () =>
      service.saveSnippetDraft(
        created.snippetId,
        "zh-CN",
        { body: bodyA as never, expectedApprovedRevision: null },
        draft3.etag,
      ),
    (e: any) => e.status === 409,
  );
});

test("Snippet: freeze allocates max+1, keeps revisions immutable and never approves", async () => {
  const service = new FixtureSnippetService();
  const before = await service.listSnippetRevisions(
    "snp-security-disclaimer",
    "zh-CN",
  );
  assert.equal(before.length, 4);
  const draft = await service.getSnippetDraft(
    "snp-security-disclaimer",
    "zh-CN",
  );

  const frozen = await service.createSnippetRevision(
    "snp-security-disclaimer",
    "zh-CN",
    {
      expectedWorkingCopyVersion: draft.value.workingCopyVersion,
      expectedApprovedRevision: draft.value.approvedRevision,
    },
  );
  assert.equal(frozen.revision, 5);
  assert.equal(frozen.approvedAt, null);
  assert.equal(frozen.approvedBy, null);

  // Historical revisions untouched; numbering strictly max+1
  const after = await service.listSnippetRevisions(
    "snp-security-disclaimer",
    "zh-CN",
  );
  assert.equal(after.length, 5);
  assert.deepEqual(
    after.filter((r) => r.revision <= 4).map((r) => r.revision),
    before.map((r) => r.revision),
  );

  // Stale saved basis → 409
  await assert.rejects(
    () =>
      service.createSnippetRevision("snp-security-disclaimer", "zh-CN", {
        expectedWorkingCopyVersion: "bogus-version",
        expectedApprovedRevision: draft.value.approvedRevision,
      }),
    (e: any) => e.status === 409,
  );
});

test("Snippet: approval is an explicit one-time pair on an exact revision; pointer moves; history untouched", async () => {
  const service = new FixtureSnippetService();
  const identity = await service.getSnippet("snp-oauth2-token");
  const draft = await service.getSnippetDraft("snp-oauth2-token", "zh-CN");
  // dirty the draft so revision 2 can exist independently of the pointer
  await service.saveSnippetDraft(
    "snp-oauth2-token",
    "zh-CN",
    {
      body: kdoc("snp-oa-draft", "草稿编辑内容") as never,
      expectedApprovedRevision: draft.value.approvedRevision,
    },
    draft.etag,
  );
  const rev2 = await service.createSnippetRevision(
    "snp-oauth2-token",
    "zh-CN",
    {
      expectedWorkingCopyVersion: (
        await service.getSnippetDraft("snp-oauth2-token", "zh-CN")
      ).value.workingCopyVersion,
      expectedApprovedRevision: 1,
    },
  );
  assert.equal(rev2.revision, 2);
  assert.equal(rev2.approvedAt, null);

  const approved = await service.approveSnippetRevision(
    "snp-oauth2-token",
    "zh-CN",
    2,
    { expectedApprovedRevision: 1 },
    identity.etag,
  );
  assert.equal(approved.revision, 2);
  assert.notEqual(approved.approvedAt, null);
  assert.notEqual(approved.approvedBy, null);

  // Pointer moved to #2
  const after = await service.getSnippetDraft("snp-oauth2-token", "zh-CN");
  assert.equal(after.value.approvedRevision, 2);

  // One-time pair: re-approval under a new key is 409 (ADR-018)
  const identityAfterApprove = await service.getSnippet("snp-oauth2-token");
  await assert.rejects(
    () =>
      service.approveSnippetRevision(
        "snp-oauth2-token",
        "zh-CN",
        2,
        { expectedApprovedRevision: 2 },
        identityAfterApprove.etag,
      ),
    (e: any) => e.status === 409,
  );

  // Stale identity ETag → 412
  await assert.rejects(
    () =>
      service.approveSnippetRevision(
        "snp-oauth2-token",
        "zh-CN",
        1,
        { expectedApprovedRevision: 2 },
        '"snp-etag-stale"',
      ),
    (e: any) => e.status === 412,
  );

  // Unknown exact revision → 404 (same-shape masked response)
  await assert.rejects(
    () =>
      service.approveSnippetRevision(
        "snp-oauth2-token",
        "zh-CN",
        99,
        { expectedApprovedRevision: 2 },
        identityAfterApprove.etag,
      ),
    (e: any) => e.status === 404,
  );

  // Historical revision #1 still readable with its original approval pair
  const rev1 = await service.getSnippetRevision("snp-oauth2-token", "zh-CN", 1);
  assert.equal(rev1?.revision, 1);
  assert.equal(rev1?.approvedAt, "2026-10-09T16:20:00Z");
});

test("Snippet: archive is one-way, freezes all writes in every Locale and keeps reads/references valid; replay succeeds", async () => {
  const service = new FixtureSnippetService();
  const tagged = await service.archiveSnippet(
    "snp-error-codes",
    '"snp-etag-snp-error-codes-active"',
  );
  assert.equal(tagged.value.lifecycle, "archived");

  // Draft read still valid
  const draft = await service.getSnippetDraft("snp-error-codes", "zh-CN");
  assert.equal(draft.value.approvedRevision, 5);
  // References still readable (archive never rewrites consumers)
  const refs = await service.listSnippetReferences("snp-error-codes");
  assert(refs.length > 0);

  // Write paths frozen: save / freeze / approve
  await assert.rejects(
    () =>
      service.saveSnippetDraft(
        "snp-error-codes",
        "zh-CN",
        {
          body: kdoc("snp-err-x", "归档后写入") as never,
          expectedApprovedRevision: 5,
        },
        draft.etag,
      ),
    (e: any) => e.status === 409,
  );
  await assert.rejects(
    () =>
      service.createSnippetRevision("snp-error-codes", "zh-CN", {
        expectedWorkingCopyVersion: draft.value.workingCopyVersion,
        expectedApprovedRevision: 5,
      }),
    (e: any) => e.status === 409,
  );
  await assert.rejects(
    () =>
      service.approveSnippetRevision(
        "snp-error-codes",
        "zh-CN",
        4,
        { expectedApprovedRevision: 5 },
        tagged.etag,
      ),
    (e: any) => e.status === 409,
  );

  // Exact replay of archive returns the archived representation
  const replay = await service.archiveSnippet("snp-error-codes", tagged.etag);
  assert.equal(replay.value.lifecycle, "archived");
});

test("Snippet: reference occurrences pin exact revisions; upgrade candidates only target consumer WorkingCopy", async () => {
  const service = new FixtureSnippetService();
  const refs = await service.listSnippetReferences("snp-security-disclaimer");
  assert(refs.length >= 4);
  for (const ref of refs) {
    assert(Number.isInteger(ref.snippetRevision) && ref.snippetRevision >= 1);
    if (ref.source === "working_copy") assert.equal(ref.revision, null);
    else assert(Number.isInteger(ref.revision) && ref.revision! >= 1);
  }

  const display = await service.getSnippetDisplayState(
    "snp-security-disclaimer",
    "zh-CN",
  );
  assert.equal(display.latestApprovedRevision, 4);

  const byDoc = (documentId: string) =>
    refs.filter((r) => r.documentId === documentId);

  // Consumer draft pinned at #3 while #4 is approved → upgradable
  const doc1 = byDoc("doc-1").find((r) => r.source === "working_copy")!;
  const up = snippetUpgradeState(doc1, display);
  assert.deepEqual(up, {
    state: "upgradable",
    fromRevision: 3,
    toRevision: 4,
  });

  // Consumer immutable revision source → frozen history, never upgrades
  const frozenRef = refs.find((r) => r.source === "revision")!;
  const frozen = snippetUpgradeState(frozenRef, display);
  assert.equal(frozen.state, "frozen");
  assert.equal(frozen.revision, frozenRef.snippetRevision);

  // Already current draft reference
  const currentRef = byDoc("doc-6").find((r) => r.source === "working_copy")!;
  assert.deepEqual(snippetUpgradeState(currentRef, display), {
    state: "current",
    revision: 4,
  });

  // No approved revision at all → unpublished; nothing to upgrade to
  const unpublished = snippetUpgradeState(doc1, {
    latestApprovedRevision: null,
  });
  assert.equal(unpublished.state, "unpublished");

  // Reverse lookup of unknown snippet is empty, not an error
  const empty = await service.listSnippetReferences("snp-missing");
  assert.deepEqual(empty, []);
});

test("Snippet: content kinds are a display derivation of the block types present in the body", async () => {
  assert.deepEqual(snippetContentKinds(null), []);
  // 单段落正文
  assert.deepEqual(snippetContentKinds(kdoc("x", "t") as never), ["段落"]);

  // 用户直报案例：标题 + 有序列表 + 无序列表（不再是「类型」分类，而是内容构成）
  assert.deepEqual(
    snippetContentKinds({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "heading",
          id: "h",
          attrs: { level: 2 },
          content: [{ type: "text", text: "其他可选路径及其局限" }],
        },
        {
          type: "orderedList",
          id: "ol",
          content: [
            {
              type: "listItem",
              id: "ol-li",
              content: [{ type: "paragraph", id: "ol-p", content: [] }],
            },
          ],
        },
        {
          type: "bulletList",
          id: "ul",
          content: [
            {
              type: "listItem",
              id: "ul-li",
              content: [{ type: "paragraph", id: "ul-p", content: [] }],
            },
          ],
        },
      ],
    } as never),
    ["标题", "有序列表", "无序列表"],
  );

  // 容器只统计自身：表格单元格与提示块内段落不算独立「段落」，内部图片照常统计
  assert.deepEqual(
    snippetContentKinds({
      schema: "kdoc",
      version: 1,
      type: "document",
      content: [
        {
          type: "table",
          id: "t",
          content: [
            {
              type: "tableRow",
              id: "r",
              content: [
                {
                  type: "tableCell",
                  id: "c",
                  content: [{ type: "paragraph", id: "cp", content: [] }],
                },
              ],
            },
          ],
        },
        {
          type: "callout",
          id: "c1",
          attrs: { kind: "warning" },
          content: [
            { type: "paragraph", id: "c1-p", content: [] },
            { type: "image", id: "c1-img", attrs: { assetId: "as-1" } },
          ],
        },
        { type: "divider", id: "d1" },
      ],
    } as never),
    ["表格", "提示块", "图片", "分隔线"],
  );

  // 与显示状态同源：Fixture 正文推导一致（重复类型只出现一次）
  const service = new FixtureSnippetService();
  const sla = await service.getSnippetDisplayState("snp-sla-table", "zh-CN");
  assert.deepEqual(sla.contentKinds, ["表格", "段落"]);
  const security = await service.getSnippetDisplayState(
    "snp-security-disclaimer",
    "zh-CN",
  );
  assert.deepEqual(security.contentKinds, ["提示块", "段落"]);
  assert.equal(
    new Set(security.contentKinds).size,
    security.contentKinds.length,
  );
});

test("Snippet: HTTP client issues contract-shaped requests (paths, If-Match, Idempotency-Key, locales)", async () => {
  const calls: { url: string; method: string; headers: any; body?: any }[] = [];
  const mockFetch = (input: any, init: any = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const headers = {};
    for (const [k, v] of new Headers(init.headers ?? {}).entries())
      (headers as any)[k] = v;
    calls.push({
      url,
      method,
      headers,
      body: init.body ? JSON.parse(init.body) : undefined,
    });
    if (url.includes("/projects/proj-1/snippets"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippetId: "snp-1",
                projectId: "proj-1",
                name: "HTTP 片段",
                lifecycle: "active",
                authorization: {
                  principalId: "u1",
                  organizationId: "o1",
                  projectId: "proj-1",
                  spaceId: null,
                  role: "editor",
                },
              },
            ],
            nextCursor: null,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    if (url.includes("/snippets/snp-1/revisions?locale=zh-CN&revision=2"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippetId: "snp-1",
                locale: "zh-CN",
                revision: 2,
                body: kdoc("r2", "rev body"),
                approvedAt: "2026-10-21T00:00:00Z",
                approvedBy: "u2",
                createdAt: "2026-10-20T00:00:00Z",
              },
            ],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    if (url.includes("/snippets/snp-1/revisions/2/approve"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            snippetId: "snp-1",
            locale: "zh-CN",
            revision: 2,
            body: kdoc("r2", "rev body"),
            approvedAt: "2026-10-21T01:00:00Z",
            approvedBy: "u2",
            createdAt: "2026-10-20T00:00:00Z",
          }),
          { status: 200 },
        ),
      );
    if (url.includes("/snippets/snp-1/revisions"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            snippetId: "snp-1",
            locale: "zh-CN",
            revision: 3,
            body: kdoc("r3", "frozen"),
            approvedAt: null,
            approvedBy: null,
            createdAt: "2026-10-21T02:00:00Z",
          }),
          { status: 201 },
        ),
      );
    if (url.includes("/snippets/snp-1/draft"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            snippetId: "snp-1",
            locale: "zh-CN",
            workingCopyVersion: "wc-1",
            approvedRevision: 2,
            body: kdoc("d1", "draft body"),
          }),
          {
            status: 200,
            headers: { ETag: '"etag-draft-1"' },
          },
        ),
      );
    if (url.endsWith("/snippets/snp-1/archive"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            snippetId: "snp-1",
            projectId: "proj-1",
            name: "HTTP 片段",
            lifecycle: "archived",
            authorization: {
              principalId: "u1",
              organizationId: "o1",
              projectId: "proj-1",
              spaceId: null,
              role: "editor",
            },
          }),
          { status: 200, headers: { ETag: '"etag-snp-archived"' } },
        ),
      );
    if (url.includes("/snippets/snp-1/references"))
      return Promise.resolve(
        new Response(
          JSON.stringify({
            items: [
              {
                snippetId: "snp-1",
                snippetRevision: 2,
                documentId: "doc-9",
                locale: "zh-CN",
                source: "working_copy",
                revision: null,
                blockId: "blk-1",
                pointer: "/content/0",
              },
            ],
            nextCursor: null,
          }),
          { status: 200 },
        ),
      );
    return Promise.resolve(
      new Response(
        JSON.stringify({
          snippetId: "snp-1",
          projectId: "proj-1",
          name: "HTTP 片段",
          lifecycle: "active",
          authorization: {
            principalId: "u1",
            organizationId: "o1",
            projectId: "proj-1",
            spaceId: null,
            role: "editor",
          },
        }),
        { status: 200, headers: { ETag: '"etag-snp-1"' } },
      ),
    );
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockFetch as any;
  try {
    const client = new HttpSnippetService("/api/v1", () => ({
      Authorization: "Bearer token-abc",
    }));

    const list = await client.listSnippets("proj-1", { limit: 10 });
    assert.equal(list.items.length, 1);
    assert.equal(calls[0].url, "/api/v1/projects/proj-1/snippets?limit=10");
    assert.equal(calls[0].headers["authorization"], "Bearer token-abc");

    const draft = await client.getSnippetDraft("snp-1", "zh-CN");
    assert.equal(draft.etag, '"etag-draft-1"');
    assert.ok(calls.at(-1)!.url.includes("/draft?locale=zh-CN"));

    const saved = await client.saveSnippetDraft(
      "snp-1",
      "zh-CN",
      { body: kdoc("d2", "saved") as never, expectedApprovedRevision: 2 },
      '"etag-draft-1"',
    );
    assert.equal(saved.value.approvedRevision, 2);
    const saveCall = calls.at(-1)!;
    assert.equal(saveCall.method, "PUT");
    assert.equal(saveCall.headers["if-match"], '"etag-draft-1"');
    assert.deepEqual(saveCall.body, {
      body: kdoc("d2", "saved"),
      expectedApprovedRevision: 2,
    });

    const frozen = await client.createSnippetRevision(
      "snp-1",
      "zh-CN",
      {
        expectedWorkingCopyVersion: "wc-1",
        expectedApprovedRevision: 2,
      },
      "idemp-freeze-key",
    );
    assert.equal(frozen.revision, 3);
    const freezeCall = calls.at(-1)!;
    assert.equal(freezeCall.headers["idempotency-key"], "idemp-freeze-key");
    assert.ok(freezeCall.url.includes("/revisions?locale=zh-CN"));

    const approved = await client.approveSnippetRevision(
      "snp-1",
      "zh-CN",
      2,
      { expectedApprovedRevision: 2 },
      '"etag-snp-1"',
      "idemp-approve-key",
    );
    assert.equal(approved.approvedAt, "2026-10-21T01:00:00Z");
    const approveCall = calls.at(-1)!;
    assert.equal(approveCall.headers["if-match"], '"etag-snp-1"');
    assert.equal(approveCall.headers["idempotency-key"], "idemp-approve-key");
    assert.ok(approveCall.url.includes("/revisions/2/approve"));

    const exact = await client.getSnippetRevision("snp-1", "zh-CN", 2);
    assert.equal(exact?.revision, 2);

    const archived = await client.archiveSnippet(
      "snp-1",
      '"etag-snp-1"',
      "idemp-archive-key",
    );
    assert.equal(archived.value.lifecycle, "archived");
    const archiveCall = calls.at(-1)!;
    assert.equal(archiveCall.method, "POST");
    assert.equal(archiveCall.headers["idempotency-key"], "idemp-archive-key");

    const refs = await client.listSnippetReferences("snp-1");
    assert.equal(refs.length, 1);
    const ref: CoreSnippetReference = refs[0];
    assert.equal(ref.source, "working_copy");
    assert.equal(ref.revision, null);
    assert.equal(ref.snippetRevision, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
