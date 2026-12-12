import { FixtureAiService } from "../fixtures/services/aiServiceFixture.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  HttpAiService,
  parseProjectAiAskSseStream,
  type AiAskError,
  type AiCitation,
  type OrganizationAiSettings,
  type ProjectAiSettings,
} from "../services/aiService.ts";
import {
  adminCitationHref,
  adminQaStorageKey,
  loadAdminQaSession,
  saveAdminQaSession,
  trimAdminQaMessages,
  type ProjectKnowledgeMessage,
} from "../components/ai/knowledgeDrawerState.ts";
import {
  buildKdocAiAssistant,
  isOrgEmbeddingReady,
} from "../components/editor/createKdocAiAssistant.ts";
import { projectSearchHitHref } from "../components/search/searchNavigation.ts";

function findRepoRoot(): string {
  let dir = process.cwd();
  while (dir !== path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir;
    dir = path.dirname(dir);
  }
  return process.cwd();
}

function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      for (const chunk of chunks) {
        ctrl.enqueue(enc.encode(chunk));
      }
      ctrl.close();
    },
  });
}

function makeOrgSettings(
  overrides: Partial<OrganizationAiSettings> = {},
): OrganizationAiSettings {
  return {
    organizationId: "org-1",
    enabled: true,
    chat: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      hasApiKey: true,
      temperature: 0.2,
      maxOutputTokens: 2048,
    },
    embedding: {
      providerType: "openai_compatible",
      baseUrl: "https://api.openai.com/v1",
      model: "text-embedding-3-small",
      dimensions: 1536,
      hasApiKey: true,
    },
    vision: null,
    envChatConfigured: false,
    envEmbeddingConfigured: false,
    updatedAt: "2026-11-27T01:00:00Z",
    ...overrides,
  };
}

function makeProjectSettings(
  overrides: Partial<ProjectAiSettings> = {},
): ProjectAiSettings {
  return {
    projectId: "proj-1",
    organizationId: "org-1",
    organizationAiEnabled: true,
    authoringEnabled: true,
    knowledgeAssistantEnabled: true,
    updatedAt: "2026-11-27T01:00:00Z",
    ...overrides,
  };
}

test("parseProjectAiAskSseStream parses deltas, blockId citations, and grounded_refusal", async () => {
  const stream = makeSseStream([
    'event: citations\ndata: {"citations":[{"index":1,"kind":"document","id":"doc_1","title":"安装手册","headingPath":["快速开始","依赖检查"],"blockId":"blk_go","route":"/zh-CN/install","snippet":"需要 Go 1.25"}]}\n\n',
    'event: delta\ndata: {"text":"先确认 Go 版本 [1]。"}\n\n',
    'event: done\ndata: {"finishReason":"grounded_refusal"}\n\n',
  ]);

  let text = "";
  let citations: AiCitation[] = [];
  let finishReason = "";
  await parseProjectAiAskSseStream(stream, {
    onDelta: (t) => {
      text += t;
    },
    onCitations: (c) => {
      citations = c;
    },
    onDone: (meta) => {
      finishReason = meta?.finishReason ?? "";
    },
    onError: (e) => assert.fail(e.message),
  });

  assert.equal(text, "先确认 Go 版本 [1]。");
  assert.equal(citations.length, 1);
  assert.equal(citations[0].blockId, "blk_go");
  assert.deepEqual(citations[0].headingPath, ["快速开始", "依赖检查"]);
  assert.equal(finishReason, "grounded_refusal");
});

test("HttpAiService.askProjectAi sends POST /projects/{projectId}/ai/ask and preserves 429 Retry-After / 403 disabled", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let mode: "ok" | "429" | "403" = "ok";

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    capturedUrl = String(input instanceof Request ? input.url : input);
    if (mode === "429") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:rate",
          title: "Rate Limited",
          status: 429,
          code: "AI_RATE_LIMITED",
          traceId: "tr-429",
        }),
        {
          status: 429,
          headers: {
            "content-type": "application/problem+json",
            "retry-after": "15",
          },
        },
      );
    }
    if (mode === "403") {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:disabled",
          title: "Disabled",
          status: 403,
          code: "AI_FEATURE_DISABLED",
          traceId: "tr-403",
        }),
        {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        },
      );
    }
    return new Response(
      makeSseStream([
        'event: delta\ndata: {"text":"OK"}\n\n',
        'event: done\ndata: {"finishReason":"stop"}\n\n',
      ]),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  }) as typeof fetch;

  try {
    const svc = new HttpAiService("https://core.example/api/v1");
    let got = "";
    await svc.askProjectAi(
      "prj_99",
      { query: "hello", history: [] },
      {
        onDelta: (t) => {
          got += t;
        },
        onCitations: () => {},
        onDone: () => {},
        onError: (e) => assert.fail(e.message),
      },
    );
    assert.match(capturedUrl, /\/projects\/prj_99\/ai\/ask$/);
    assert.equal(got, "OK");

    mode = "429";
    const err429: { value: AiAskError | null } = { value: null };
    await svc.askProjectAi(
      "prj_99",
      { query: "hello" },
      {
        onDelta: () => {},
        onCitations: () => {},
        onDone: () => {},
        onError: (e) => {
          err429.value = e;
        },
      },
    );
    assert.equal(err429.value?.status, 429);
    assert.equal(err429.value?.retryAfterSeconds, 15);
    assert.match(err429.value?.message ?? "", /15 秒/);

    mode = "403";
    let err403Code = "";
    await svc.askProjectAi(
      "prj_99",
      { query: "hello" },
      {
        onDelta: () => {},
        onCitations: () => {},
        onDone: () => {},
        onError: (e) => {
          err403Code = e.code ?? "";
        },
      },
    );
    assert.equal(err403Code, "AI_FEATURE_DISABLED");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("FixtureAiService.askProjectAi + admin sessionStorage retention + citation links + search blockId", async () => {
  const fixture = new FixtureAiService();
  const initialProj = await fixture.getProjectAiSettings("project-airplm");
  await fixture.replaceProjectAiSettings(
    "project-airplm",
    { authoringEnabled: true, knowledgeAssistantEnabled: true },
    initialProj.etag,
  );
  let answer = "";
  let cites: AiCitation[] = [];
  let reason = "";
  await fixture.askProjectAi(
    "project-airplm",
    { query: "Space 和 Site 权限区别" },
    {
      onDelta: (t) => {
        answer += t;
      },
      onCitations: (c) => {
        cites = c;
      },
      onDone: (m) => {
        reason = m?.finishReason ?? "";
      },
      onError: (e) => assert.fail(e.message),
    },
  );
  assert.match(answer, /Space/);
  assert.equal(cites.length, 2);
  assert.equal(reason, "stop");

  let refusalReason = "";
  await fixture.askProjectAi(
    "project-airplm",
    { query: "不存在火星数据库吗" },
    {
      onDelta: () => {},
      onCitations: () => {},
      onDone: (m) => {
        refusalReason = m?.finishReason ?? "";
      },
      onError: (e) => assert.fail(e.message),
    },
  );
  assert.equal(refusalReason, "grounded_refusal");

  // 5-round session cap & project scoping
  const turns: ProjectKnowledgeMessage[] = [];
  for (let i = 1; i <= 7; i += 1) {
    turns.push({ id: `u${i}`, role: "user", content: `Q${i}` });
    turns.push({ id: `a${i}`, role: "assistant", content: `A${i}` });
  }
  assert.equal(trimAdminQaMessages(turns).length, 10);
  assert.equal(trimAdminQaMessages(turns)[0].id, "u3");
  assert.notEqual(adminQaStorageKey("prj_1"), adminQaStorageKey("prj_2"));

  const store = new Map<string, string>();
  const winStub = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  (globalThis as unknown as { window?: unknown }).window = winStub;
  try {
    saveAdminQaSession("prj_1", turns);
    assert.equal(loadAdminQaSession("prj_1").length, 10);
    assert.equal(loadAdminQaSession("prj_2").length, 0);
  } finally {
    delete (globalThis as unknown as { window?: unknown }).window;
  }

  // Citation href builders for Document (with #blockId), FAQ, API
  assert.equal(
    adminCitationHref(
      "prj_1",
      {
        index: 1,
        kind: "document",
        id: "doc_1",
        title: "安装",
        headingPath: ["入门"],
        blockId: "blk_go",
        snippet: "",
      },
      "zh-CN",
      false,
    ),
    "#/projects/prj_1/documents/doc_1?locale=zh-CN&blockId=blk_go",
  );
  assert.equal(
    adminCitationHref(
      "prj_1",
      {
        index: 2,
        kind: "faq",
        id: "faq_1",
        title: "FAQ",
        headingPath: [],
        blockId: null,
        snippet: "",
      },
      "zh-CN",
      true,
    ),
    "#/projects/prj_1/faq?faqId=faq_1&demo=fixture",
  );

  // Admin project search href carries blockId for documents
  const href = projectSearchHitHref(
    "prj_1",
    {
      documentKey: "doc:doc_1:zh-CN",
      indexId: "idx-1",
      kind: "document",
      projectId: "prj_1",
      documentId: "doc_1",
      locale: "zh-CN",
      title: "安装指南",
      headingPath: ["环境"],
      blockId: "blk_node",
      bodySnippet: "pnpm install",
      highlights: { title: "安装指南", bodyText: "pnpm install" },
      updatedAt: "2026-11-27T01:00:00Z",
    },
    false,
  );
  assert.equal(
    href,
    "#/projects/prj_1/documents/doc_1?locale=zh-CN&blockId=blk_node",
  );
});

test("Authoring linkage lights up knowledgeAssistantEnabled only when org Embedding AND project toggle are ready", async () => {
  const aiService = new FixtureAiService();

  const readyOrg = makeOrgSettings();
  const envOnlyOrg = makeOrgSettings({
    embedding: null,
    envEmbeddingConfigured: true,
  });
  const noEmbedOrg = makeOrgSettings({
    embedding: null,
    envEmbeddingConfigured: false,
  });
  const projOn = makeProjectSettings({ knowledgeAssistantEnabled: true });
  const projOff = makeProjectSettings({ knowledgeAssistantEnabled: false });

  assert.equal(isOrgEmbeddingReady(readyOrg), true);
  assert.equal(isOrgEmbeddingReady(envOnlyOrg), true);
  assert.equal(isOrgEmbeddingReady(noEmbedOrg), false);
  assert.equal(isOrgEmbeddingReady(makeOrgSettings({ enabled: false })), false);

  const lit = buildKdocAiAssistant({
    projectId: "proj-1",
    targetType: "document",
    entityId: "doc-1",
    locale: "zh-CN",
    aiService,
    projectAiSettings: projOn,
    orgAiSettings: readyOrg,
    writable: true,
  });
  assert.equal(lit?.knowledgeAssistantEnabled, true);

  const unlitNoEmbed = buildKdocAiAssistant({
    projectId: "proj-1",
    targetType: "document",
    entityId: "doc-1",
    locale: "zh-CN",
    aiService,
    projectAiSettings: projOn,
    orgAiSettings: noEmbedOrg,
    writable: true,
  });
  assert.equal(unlitNoEmbed?.knowledgeAssistantEnabled, false);

  const unlitProjOff = buildKdocAiAssistant({
    projectId: "proj-1",
    targetType: "document",
    entityId: "doc-1",
    locale: "zh-CN",
    aiService,
    projectAiSettings: projOff,
    orgAiSettings: readyOrg,
    writable: true,
  });
  assert.equal(unlitProjOff?.knowledgeAssistantEnabled, false);

  // Fixture authoring stream returns citations & knowledgeAvailable: true when org Embedding + project toggle are active
  const projInit = await aiService.getProjectAiSettings("project-airplm");
  await aiService.replaceProjectAiSettings(
    "project-airplm",
    { authoringEnabled: true, knowledgeAssistantEnabled: true },
    projInit.etag,
  );
  let availMeta = false;
  let authoringCites = 0;
  await aiService.streamProjectAiAuthoring(
    "project-airplm",
    {
      targetType: "document",
      entityId: "doc-1",
      locale: "zh-CN",
      action: "polish",
      selectedText: "测试正文",
      useProjectKnowledge: true,
    },
    {
      onDelta: () => {},
      onKdocPreview: () => {},
      onCitations: (c) => {
        authoringCites = c.length;
      },
      onDone: (meta) => {
        availMeta = Boolean(meta?.contextMeta?.knowledgeAvailable);
      },
      onError: (e) => assert.fail(e.message),
    },
  );
  assert.equal(availMeta, true);
  assert.equal(authoringCites, 1);

  // UI integration contracts
  const repoRoot = findRepoRoot();
  const shellSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/shell/ProjectAppShell.tsx",
    ),
    "utf8",
  );
  assert.match(shellSrc, /topbar-knowledge-assistant-btn/);
  assert.match(shellSrc, /ProjectKnowledgeDrawer/);
  assert.match(shellSrc, /knowledgeAssistantEnabled/);

  const topBarSrc = fs.readFileSync(
    path.join(repoRoot, "apps/admin-web/src/components/layout/TopBar.tsx"),
    "utf8",
  );
  assert.match(topBarSrc, /actions\?: ReactNode/);

  const searchViewSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/search/ProjectSearchView.tsx",
    ),
    "utf8",
  );
  assert.match(searchViewSrc, /searchMode/);
  assert.match(searchViewSrc, /search-hit-heading-path/);

  const quickSearchSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/search/ProjectQuickSearch.tsx",
    ),
    "utf8",
  );
  assert.match(quickSearchSrc, /quick-search-mode-badge/);
  assert.match(quickSearchSrc, /headingPath/);
});
