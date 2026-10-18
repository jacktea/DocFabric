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
  void client.PATCH("/documents/{documentId}", {
    params: {
      path: { documentId: "doc-1" },
      header: { "If-Match": '"doc-1"' },
    },
    body: { collectionIds: [], primaryCollectionId: null },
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
}
