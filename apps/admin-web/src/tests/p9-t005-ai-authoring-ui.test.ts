import { FixtureAiService } from "../fixtures/services/aiServiceFixture.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { KdocAiContextMeta } from "@docfabric/kdoc-editor/core";
import {
  AiServiceError,
  HttpAiService,
  describeAiProblem,
  isAiVariantTranslationPreview,
  parseAiAuthoringSseStream,
  parseVariantTranslationSseStream,
  type ProjectAiSettings,
} from "../services/aiService.ts";
import { buildKdocAiAssistant } from "../components/editor/createKdocAiAssistant.ts";
import {
  consumePendingLiveTranslation,
  queuePendingLiveTranslation,
} from "../components/editor/pendingVariantTranslation.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");

function makeSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

function makeProjectAiSettings(
  overrides: Partial<ProjectAiSettings> = {},
): ProjectAiSettings {
  return {
    projectId: "proj-1",
    organizationId: "org-1",
    organizationAiEnabled: true,
    authoringEnabled: true,
    knowledgeAssistantEnabled: true,
    updatedAt: "2026-11-25T10:00:00Z",
    ...overrides,
  };
}

test("parseAiAuthoringSseStream: decodes chunked UTF-8 deltas, citations, validated kdocPreview, and phase_a_degraded contextMeta", async () => {
  const validKdoc = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "b1",
        content: [{ type: "text", text: "重写后的规范段落" }],
      },
    ],
  };
  const stream = makeSseStream([
    'event: delta\ndata: {"text":"重写后的"}\n\n',
    'event: citations\ndata: {"citations":[{"kind":"document","title":"指南"}]}\n\n',
    `event: delta\ndata: {"text":"规范段落","kdocPreview":${JSON.stringify(validKdoc)}}\n\n`,
    'event: done\ndata: {"finishReason":"stop","contextMeta":{"knowledgeRequested":true,"knowledgeAvailable":false,"degradedReason":"测试阶段：项目知识库检索（RAG）将在后续阶段启用，本次已降级为当前文档上下文写作。"}}\n\n',
  ]);

  let text = "";
  let citationsCount = 0;
  let preview: unknown = null;
  let donePayload: {
    finishReason?: string;
    contextMeta?: KdocAiContextMeta | null;
  } | null = null;
  let errorCalled = false;

  await parseAiAuthoringSseStream(stream, {
    onDelta: (chunk) => {
      text += chunk;
    },
    onKdocPreview: (kdocDoc) => {
      preview = kdocDoc;
    },
    onCitations: (c) => {
      citationsCount = c.length;
    },
    onDone: (d) => {
      donePayload = d ?? null;
    },
    onError: () => {
      errorCalled = true;
    },
  });

  assert.equal(errorCalled, false);
  assert.equal(text, "重写后的规范段落");
  assert.equal(citationsCount, 1);
  assert.deepEqual(preview, validKdoc);
  assert.ok(donePayload);
  const done = donePayload as {
    finishReason?: string;
    contextMeta?: KdocAiContextMeta | null;
  };
  assert.equal(done.finishReason, "stop");
  assert.equal(done.contextMeta?.knowledgeRequested, true);
  assert.equal(done.contextMeta?.knowledgeAvailable, false);
  assert.match(done.contextMeta?.degradedReason ?? "", /测试阶段/);
});

test("parseAiAuthoringSseStream: propagates SSE error events and ignores abort noise", async () => {
  const errStream = makeSseStream([
    'event: delta\ndata: {"text":"partial"}\n\n',
    'event: error\ndata: {"status":429,"code":"AI_RATE_LIMITED","message":"rate limit"}\n\n',
  ]);
  const captured: Array<{ status?: number; code?: string; message: string }> =
    [];
  await parseAiAuthoringSseStream(errStream, {
    onDelta: () => {},
    onKdocPreview: () => {},
    onDone: () => {
      assert.fail("should not emit onDone after error frame");
    },
    onError: (err) => {
      captured.push(err);
    },
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].status, 429);
  assert.equal(captured[0].code, "AI_RATE_LIMITED");

  const controller = new AbortController();
  const neverEnding = new ReadableStream<Uint8Array>({
    start() {
      controller.abort();
    },
  });
  let abortedError = false;
  await parseAiAuthoringSseStream(
    neverEnding,
    {
      onDelta: () => {},
      onKdocPreview: () => {},
      onDone: () => {},
      onError: () => {
        abortedError = true;
      },
    },
    controller.signal,
  );
  assert.equal(abortedError, false);
});

test("HttpAiService authoring & variant translation preserve Idempotency-Key, If-Match, and Problem mappings (429/503/412/409)", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    url: string;
    method: string;
    headers: Headers;
    bodyText: string | null;
  }> = [];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = input instanceof Request ? input : new Request(input, init);
    const url = r.url;
    const method = r.method;
    const bodyText = method === "POST" ? await r.clone().text() : null;
    requests.push({ url, method, headers: new Headers(r.headers), bodyText });

    if (url.endsWith("/projects/proj-rate/ai/authoring/stream")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-rate-limited",
          title: "Too Many Requests",
          status: 429,
          code: "AI_RATE_LIMITED",
          traceId: "tr-429",
        }),
        {
          status: 429,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/projects/proj-down/ai/authoring/stream")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:ai-unavailable",
          title: "Service Unavailable",
          status: 503,
          code: "AI_UNAVAILABLE",
          traceId: "tr-503",
        }),
        {
          status: 503,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    if (url.endsWith("/documents/doc-1/ai/translate-variant")) {
      return new Response(
        JSON.stringify({
          jobId: "job-1",
          organizationId: "org-1",
          projectId: "proj-1",
          createdByUserId: "user-1",
          jobType: "translate_variant",
          status: "queued",
          targetKind: "document",
          targetId: "doc-1",
          progressCurrent: 0,
          progressTotal: 1,
          attempts: 0,
          maxAttempts: 3,
          errorCode: null,
          errorMessage: null,
          appliedAt: null,
          createdAt: "2026-11-25T10:00:00Z",
          updatedAt: "2026-11-25T10:00:00Z",
        }),
        { status: 202, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url.endsWith("/ai/jobs/job-1/apply")) {
      const ifMatch = r.headers.get("If-Match");
      if (ifMatch === '"stale-etag"') {
        return new Response(
          JSON.stringify({
            type: "urn:docfabric:problem:document-conflict",
            title: "Precondition Failed",
            status: 412,
            code: "DOCUMENT_CONFLICT",
            traceId: "tr-412",
            conflict: {
              documentId: "doc-1",
              locale: "en-US",
              expectedApprovedRevision: null,
              latestWorkingCopy: {
                documentId: "doc-1",
                locale: "en-US",
                workingCopyVersion: "wc-2",
                approvedRevision: null,
                title: "External Draft",
                audience: "Customer",
                body: {
                  schema: "kdoc",
                  version: 1,
                  type: "document",
                  content: [],
                },
              },
              latestETag: '"fresh-etag"',
              approvedBase: null,
            },
          }),
          {
            status: 412,
            headers: { "Content-Type": "application/problem+json" },
          },
        );
      }
      return new Response(
        JSON.stringify({
          documentId: "doc-1",
          locale: "en-US",
          workingCopyVersion: "wc-3",
          approvedRevision: null,
          title: "Translated Title",
          audience: "Customer",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            ETag: '"applied-etag"',
          },
        },
      );
    }

    if (url.endsWith("/ai/jobs/job-archived/apply")) {
      return new Response(
        JSON.stringify({
          type: "urn:docfabric:problem:archived",
          title: "Conflict",
          status: 409,
          code: "ARCHIVED",
          traceId: "tr-409",
        }),
        {
          status: 409,
          headers: { "Content-Type": "application/problem+json" },
        },
      );
    }

    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  try {
    const svc = new HttpAiService("https://core.example/api/v1");

    let streamErr429: {
      status?: number;
      code?: string;
      message: string;
    } | null = null;
    await svc.streamProjectAiAuthoring(
      "proj-rate",
      {
        targetType: "document",
        entityId: "doc-1",
        locale: "zh-CN",
        action: "rewrite",
      },
      {
        onDelta: () => {},
        onKdocPreview: () => {},
        onDone: () => {},
        onError: (e) => {
          streamErr429 = e;
        },
      },
    );
    assert.equal(streamErr429?.["status"], 429);
    assert.equal(streamErr429?.["code"], "AI_RATE_LIMITED");
    assert.match(streamErr429?.["message"] ?? "", /429/);

    let streamErr503: {
      status?: number;
      code?: string;
      message: string;
    } | null = null;
    await svc.streamProjectAiAuthoring(
      "proj-down",
      {
        targetType: "faq",
        entityId: "faq-1",
        locale: "zh-CN",
        action: "draft",
      },
      {
        onDelta: () => {},
        onKdocPreview: () => {},
        onDone: () => {},
        onError: (e) => {
          streamErr503 = e;
        },
      },
    );
    assert.equal(streamErr503?.["status"], 503);
    assert.equal(streamErr503?.["code"], "AI_UNAVAILABLE");

    const queued = await svc.translateDocumentVariant(
      "doc-1",
      { sourceLocale: "zh-CN", targetLocale: "en-US", basis: "working_copy" },
      "idem-key-translate-1",
    );
    assert.equal(queued.jobId, "job-1");
    const translateReq = requests.find((r) =>
      r.url.endsWith("/documents/doc-1/ai/translate-variant"),
    );
    assert.equal(
      translateReq?.headers.get("Idempotency-Key"),
      "idem-key-translate-1",
    );

    await assert.rejects(
      () =>
        svc.applyAiJob(
          "job-1",
          { expectedApprovedRevision: null },
          '"stale-etag"',
        ),
      (err: unknown) =>
        err instanceof AiServiceError &&
        err.status === 412 &&
        err.code === "DOCUMENT_CONFLICT" &&
        err.conflict?.latestETag === '"fresh-etag"',
    );

    const applied = await svc.applyAiJob(
      "job-1",
      { expectedApprovedRevision: null },
      '"fresh-etag"',
    );
    assert.equal(applied.etag, '"applied-etag"');
    assert.equal(applied.value.title, "Translated Title");

    await assert.rejects(
      () =>
        svc.applyAiJob(
          "job-archived",
          { expectedApprovedRevision: null },
          '"etag"',
        ),
      (err: unknown) =>
        err instanceof AiServiceError &&
        err.status === 409 &&
        err.code === "ARCHIVED",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("buildKdocAiAssistant gates Document and FAQ editors strictly on toggles, writability, archive, and previewMode", async () => {
  const aiService = new FixtureAiService();
  const base = {
    projectId: "proj-1",
    targetType: "document" as const,
    entityId: "doc-1",
    locale: "zh-CN",
    aiService,
    projectAiSettings: makeProjectAiSettings(),
    writable: true,
    previewMode: false,
  };

  assert.equal(
    buildKdocAiAssistant({ ...base, projectAiSettings: null }),
    undefined,
  );
  assert.equal(
    buildKdocAiAssistant({
      ...base,
      projectAiSettings: makeProjectAiSettings({
        organizationAiEnabled: false,
      }),
    }),
    undefined,
  );
  assert.equal(
    buildKdocAiAssistant({
      ...base,
      projectAiSettings: makeProjectAiSettings({ authoringEnabled: false }),
    }),
    undefined,
  );
  assert.equal(
    buildKdocAiAssistant({ ...base, writable: false }),
    undefined,
    "Viewer/Reviewer/Archived read-only state must render zero AI affordance",
  );
  assert.equal(buildKdocAiAssistant({ ...base, previewMode: true }), undefined);

  const docAssistant = buildKdocAiAssistant(base);
  assert.ok(docAssistant?.enabled);
  assert.equal(docAssistant.knowledgeAssistantEnabled, true);
  assert.equal(docAssistant.locale, "zh-CN");

  const faqAssistant = buildKdocAiAssistant({
    ...base,
    targetType: "faq",
    entityId: "faq-1",
    projectAiSettings: makeProjectAiSettings({
      knowledgeAssistantEnabled: false,
    }),
  });
  assert.ok(faqAssistant?.enabled);
  assert.equal(faqAssistant.knowledgeAssistantEnabled, false);

  const offlineAssistant = buildKdocAiAssistant({
    ...base,
    disabled: true,
    disabledReason: "离线状态下不可使用 AI 写作",
  });
  assert.ok(offlineAssistant);
  assert.equal(offlineAssistant.disabled, true);
  assert.match(offlineAssistant.disabledReason ?? "", /离线/);
});

test("P9-T005 helpers & UI contracts: isAiVariantTranslationPreview, describeAiProblem, and VariantTranslationModal invariants", () => {
  assert.equal(
    isAiVariantTranslationPreview({
      sourceLocale: "zh-CN",
      targetLocale: "en-US",
      sourceBasis: "approved_revision",
      sourceApprovedRevision: 3,
      title: "Hello",
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
    }),
    true,
  );
  assert.equal(isAiVariantTranslationPreview({ title: "Incomplete" }), false);
  assert.match(
    describeAiProblem(429, {
      type: "urn:docfabric:problem:ai-rate-limited",
      title: "Rate limit",
      status: 429,
      code: "AI_RATE_LIMITED",
      traceId: "t1",
    }),
    /429/,
  );
  assert.match(
    describeAiProblem(422, {
      type: "urn:docfabric:problem:validation-failed",
      title: "Invalid input",
      status: 422,
      code: "VALIDATION_FAILED",
      traceId: "t1",
      errors: [{ pointer: "/snippetRefs", code: "invalid" }],
    }),
    /目标语言批准该片段/,
  );

  const modalSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/VariantTranslationModal.tsx",
    ),
    "utf8",
  );
  assert.match(modalSrc, /applyAiJob/);
  assert.match(modalSrc, /KdocDiffView/);
  assert.match(modalSrc, /mode="preview"/);
  assert.match(modalSrc, /DOCUMENT_CONFLICT/);
  assert.match(modalSrc, /TranslationProgressCard/);
  assert.match(modalSrc, /从其他语言 AI 译入/);
  assert.doesNotMatch(modalSrc, /flushBody/);
  assert.doesNotMatch(modalSrc, /submitForReview|approveRevision|publish/);

  const docEditorSrc = documentEditorSource(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentEditor.tsx",
    ),
  );
  assert.match(docEditorSrc, /orderedVariants/);
  assert.match(docEditorSrc, /从其他语言 AI 译入/);
  assert.match(docEditorSrc, /properties-locale-list/);
  assert.match(docEditorSrc, /variant-translation-failed-banner/);
  assert.match(docEditorSrc, /dismiss-failed-translation-btn/);
  assert.match(docEditorSrc, /modal === "translate_variant"/);

  const progressSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/TranslationProgressCard.tsx",
    ),
    "utf8",
  );
  assert.match(progressSrc, /Worker 已接管/);
  assert.match(progressSrc, /等待 Worker 调度中/);

  const faqSrc = fs.readFileSync(
    path.join(repoRoot, "apps/admin-web/src/components/faqs/FaqEditorView.tsx"),
    "utf8",
  );
  assert.match(faqSrc, /aiAssistant=\{kdocAiAssistant\}/);
  assert.match(faqSrc, /projectRole !== "viewer"/);
  assert.match(faqSrc, /!projectArchived/);
});

test("parseVariantTranslationSseStream, pending live translation queue, whole-document AI modal, and closed-by-default properties contracts", async () => {
  const translatedBody = {
    schema: "kdoc",
    version: 1,
    type: "document",
    content: [
      {
        type: "paragraph",
        id: "tr_1",
        content: [{ type: "text", text: "Translated paragraph" }],
      },
    ],
  };
  const sseStream = makeSseStream([
    'event: delta\ndata: {"titleDelta":"Hello","progressCurrent":0,"progressTotal":2}\n\n',
    'event: delta\ndata: {"text":"Translated ","title":"Hello World","progressCurrent":1,"progressTotal":2}\n\n',
    'event: delta\ndata: {"text":"paragraph","progressCurrent":2,"progressTotal":2}\n\n',
    `event: done\ndata: {"finishReason":"stop","title":"Hello World","body":${JSON.stringify(translatedBody)}}\n\n`,
  ]);

  let streamedText = "";
  let latestTitle = "";
  let doneTitle = "";
  let doneBody: Record<string, unknown> | null = null;
  let errCalled = false;

  await parseVariantTranslationSseStream(sseStream, {
    onDelta: (d) => {
      if (d.text) streamedText += d.text;
      if (d.title) latestTitle = d.title;
    },
    onDone: (res) => {
      doneTitle = res.title;
      doneBody = res.body;
    },
    onError: () => {
      errCalled = true;
    },
  });

  assert.equal(errCalled, false);
  assert.equal(streamedText, "Translated paragraph");
  assert.equal(latestTitle, "Hello World");
  assert.equal(doneTitle, "Hello World");
  assert.deepEqual(doneBody, translatedBody);

  // FixtureAiService supports both document-scope authoring and live variant translation streaming.
  const fixtureAi = new FixtureAiService();
  const projSettings = await fixtureAi.getProjectAiSettings("proj-1");
  await fixtureAi.replaceProjectAiSettings(
    "proj-1",
    { authoringEnabled: true, knowledgeAssistantEnabled: false },
    projSettings.etag,
  );
  let docScopePreview: Record<string, unknown> | null = null;
  await fixtureAi.streamProjectAiAuthoring(
    "proj-1",
    {
      targetType: "document",
      entityId: "doc-1",
      locale: "zh-CN",
      action: "polish",
      scope: "document",
      selectedText: "原始正文内容",
    },
    {
      onDelta: () => {},
      onKdocPreview: (k) => {
        docScopePreview = k;
      },
      onDone: () => {},
      onError: (e) => assert.fail(e.message),
    },
  );
  assert.ok(docScopePreview);

  let liveStreamed = "";
  let liveDoneBody: Record<string, unknown> | null = null;
  await fixtureAi.streamTranslateDocumentVariant(
    "doc-1",
    { sourceLocale: "zh-CN", targetLocale: "en-US", basis: "working_copy" },
    {
      onDelta: (d) => {
        if (d.text) liveStreamed += d.text;
      },
      onDone: (r) => {
        liveDoneBody = r.body;
      },
      onError: (e) => assert.fail(e.message),
    },
  );
  assert.match(liveStreamed, /en-US/);
  assert.ok(liveDoneBody);

  // Pending live-translation handoff queue is consumed once per document+locale.
  queuePendingLiveTranslation("doc-1", "en-US", {
    sourceLocale: "zh-CN",
    basis: "working_copy",
  });
  const consumed = consumePendingLiveTranslation("doc-1", "en-US");
  assert.ok(consumed);
  assert.equal(consumed.sourceLocale, "zh-CN");
  assert.equal(consumePendingLiveTranslation("doc-1", "en-US"), null);

  // UI contracts: properties closed by default, AddLocaleVariantModal creates draft & queues live translation, DocumentEditor exposes whole-doc AI actions.
  const propsSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/EditorProperties.tsx",
    ),
    "utf8",
  );
  assert.match(propsSrc, /defaultOpen = false/);

  const addVariantSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/AddLocaleVariantModal.tsx",
    ),
    "utf8",
  );
  assert.match(addVariantSrc, /queuePendingLiveTranslation/);
  assert.match(addVariantSrc, /createVariant/);
  assert.doesNotMatch(addVariantSrc, /TranslationProgressCard/);

  const docAiModalSrc = fs.readFileSync(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentAiModal.tsx",
    ),
    "utf8",
  );
  assert.match(docAiModalSrc, /scope: "document"/);
  assert.match(docAiModalSrc, /KdocDiffView/);
  assert.doesNotMatch(docAiModalSrc, /flushBody/);

  const docEditorSrc = documentEditorSource(
    path.join(
      repoRoot,
      "apps/admin-web/src/components/editor/DocumentEditor.tsx",
    ),
  );
  assert.match(docEditorSrc, /ai-doc-actions-btn/);
  assert.match(docEditorSrc, /DocumentAiModal/);
  assert.match(docEditorSrc, /consumePendingLiveTranslation/);
  assert.match(docEditorSrc, /live-variant-translation-banner/);
});
