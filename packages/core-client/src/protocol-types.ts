// Compile-only usage checks: each @ts-expect-error must still produce an error.
import type { createCoreClient } from "./index.js";
import type { components, operations } from "./schema.gen.js";

export function protocolTypes(
  client: ReturnType<typeof createCoreClient>,
  save: components["schemas"]["SaveWorkingCopy"],
  revision: components["schemas"]["CreateRevision"],
) {
  void client.PUT("/documents/{documentId}/draft", {
    params: {
      path: { documentId: "doc-1" },
      query: { locale: "en" },
      header: { "If-Match": '"wc-1"' },
    },
    body: { ...save, expectedApprovedRevision: null },
  });
  void client.POST("/documents/{documentId}/revisions", {
    params: {
      path: { documentId: "doc-1" },
      query: { locale: "en" },
      header: { "Idempotency-Key": "new-intent" },
    },
    body: { ...revision, expectedWorkingCopyVersion: "wc-1" },
  });
  void client.PATCH("/spaces/{spaceId}/nodes/{nodeId}", {
    params: {
      path: { spaceId: "space-1", nodeId: "doc-1" },
      header: { "If-Match": '"node-1"' },
    },
    body: { parentNodeId: null, position: 1 },
  });
  void client.POST("/documents/{documentId}/duplicate", {
    params: {
      path: { documentId: "doc-1" },
      header: { "Idempotency-Key": "dup-intent" },
    },
    body: { targetSpaceId: "space-2", localeMode: "all" },
  });
  void client.POST("/documents/{documentId}/variants", {
    params: {
      path: { documentId: "doc-1" },
      header: { "Idempotency-Key": "var-intent" },
    },
    body: { locale: "zh", title: "用户指南" },
  });
  void client.GET("/projects", {
    params: {
      query: { organizationId: "org-1", limit: 1, cursor: "next-page" },
    },
  });
  const wrongSave: components["schemas"]["SaveWorkingCopy"] = {
    ...save,
    // @ts-expect-error A draft save cannot use Revision's body version field.
    expectedWorkingCopyVersion: "wc-1",
  };
  void wrongSave;
  const missingHeader: operations["saveWorkingCopy"]["parameters"] = {
    path: { documentId: "doc-1" },
    query: { locale: "en" },
    // @ts-expect-error If-Match is required; there is no alternate body version.
    header: {},
  };
  void missingHeader;
  // @ts-expect-error Revision still requires the unquoted draft token in its body.
  const missingVersion: components["schemas"]["CreateRevision"] = {
    expectedApprovedRevision: null,
  };
  void missingVersion;
  const conflict: operations["saveWorkingCopy"]["responses"][412]["content"]["application/problem+json"]["status"] = 412;
  // @ts-expect-error HTTP preconditions cannot be mistaken for business conflict 409.
  const wrongConflict: typeof conflict = 409;
  void wrongConflict;
  // @ts-expect-error KDoc is the domain format, not arbitrary HTML.
  const html: components["schemas"]["KDoc"] = "<p>html</p>";
  void html;
  void client.PUT("/organizations/{organizationId}/ai/settings", {
    params: {
      path: { organizationId: "org-1" },
      header: { "If-Match": '"org-ai-1"' },
    },
    body: {
      enabled: true,
      chat: {
        providerType: "openai_compatible",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        apiKey: "sk-secret",
      },
    },
  });
  void client.PUT("/sites/{siteId}/ai/settings", {
    params: {
      path: { siteId: "site-1" },
      header: { "If-Match": '"site-ai-1"' },
    },
    body: {
      hybridSearchEnabled: true,
      readerQaEnabled: false,
      rateLimitRpm: 20,
    },
  });
  const readChatConfig: components["schemas"]["AiChatConfig"] = {
    providerType: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    hasApiKey: true,
  };
  void readChatConfig;
  const leakedChatConfig: components["schemas"]["AiChatConfig"] = {
    providerType: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    hasApiKey: true,
    // @ts-expect-error Read config never exposes plaintext apiKey.
    apiKey: "sk-secret",
  };
  void leakedChatConfig;
  void client.POST("/projects/{projectId}/ai/authoring/stream", {
    params: { path: { projectId: "project-1" } },
    body: {
      targetType: "document",
      entityId: "doc-1",
      locale: "en",
      action: "rewrite",
      instruction: "Make this more concise",
      selectedText: "Original text",
      useProjectKnowledge: false,
    },
    parseAs: "text",
  });
  void client.POST("/documents/{documentId}/ai/translate-variant", {
    params: {
      path: { documentId: "doc-1" },
      header: { "Idempotency-Key": "translate-variant-intent-01" },
    },
    body: {
      sourceLocale: "en",
      targetLocale: "zh-CN",
      basis: "working_copy",
    },
  });
  void client.POST("/ai/jobs/{jobId}/apply", {
    params: {
      path: { jobId: "aij_1" },
      header: { "If-Match": '"wc-1"' },
    },
    body: { expectedApprovedRevision: null },
  });
  const badAuthoringAction: components["schemas"]["AiAuthoringStreamRequest"] =
    {
      targetType: "document",
      entityId: "doc-1",
      locale: "en",
      // @ts-expect-error Unsupported AI authoring action must be rejected at compile time.
      action: "delete_document",
    };
  void badAuthoringAction;
  const applyMissingIfMatch: operations["applyAiJob"]["parameters"] = {
    path: { jobId: "aij_1" },
    // @ts-expect-error applyAiJob requires strong If-Match on the target WorkingCopy.
    header: {},
  };
  void applyMissingIfMatch;
}
