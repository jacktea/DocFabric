import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  DocumentTemplateServiceError,
  describeTemplateProblem,
  HttpDocumentTemplateService,
  templateWarningSummary,
} from "../services/documentTemplateService.ts";
import {
  bulkDocumentHttpError,
  HttpDocumentService,
} from "../services/documentService.ts";
import { DefaultDocumentService } from "../fixtures/services/documentServiceFixture.ts";
import { FixtureDocumentTemplateService } from "../fixtures/services/documentTemplateServiceFixture.ts";
import {
  buildAssignOwnerPayload,
  buildAudiencePayload,
  buildGovernanceDatesPayload,
  buildMoveToNodePayload,
  buildMoveToTrashPayload,
  buildSubmitReviewPayload,
  bulkItemFailureDetail,
  collectBulkFailures,
  failedDocumentIds,
  moveTargetSpace,
  validateBulkSelection,
} from "../components/documents/bulkActionModel.ts";
import {
  buildSpaceDocumentTreeRows,
  collectExpandableTreeNodeIds,
} from "../components/spaces/spaceDocumentTreeModel.ts";
import {
  buildCloneTemplateInput,
  buildTemplateCategoryOptions,
  filterTemplatesByViewSource,
  projectCanWriteTemplate,
  resolveTemplateCategoryLabel,
  spaceCanWriteTemplate,
  templateCanCreateInScope,
  templateCreateReadOnlyReason,
  templateListQueryForView,
  templateReadOnlyReason,
  templateScopeOptions,
  titlePatternPreview,
} from "../components/templates/templateModels.ts";
import {
  loadAllProjectMembers,
  projectMemberOptions,
  projectMembersToReviewerCandidates,
  projectReviewerCandidates,
} from "../components/members/memberDirectoryModel.ts";
import type { TeamService } from "../services/teamService.ts";
import type { SpaceItem } from "../types.ts";

const adminSrcRoot = path.resolve(import.meta.dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(adminSrcRoot, relPath), "utf8");
}

function extractOpeningTags(source: string, tagName: string): string[] {
  const tags: string[] = [];
  const needle = `<${tagName}`;
  let idx = 0;

  while (idx < source.length) {
    const start = source.indexOf(needle, idx);
    if (start === -1) break;
    const nextChar = source[start + needle.length];
    if (nextChar && !/[\s/>]/.test(nextChar)) {
      idx = start + needle.length;
      continue;
    }

    let i = start + needle.length;
    let braceDepth = 0;
    let quote: "'" | '"' | null = null;
    let inTemplate = false;
    let templateExprDepths: number[] = [];

    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];

      if (quote) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === quote) quote = null;
        i += 1;
        continue;
      }

      if (inTemplate) {
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "`") {
          inTemplate = false;
          i += 1;
          continue;
        }
        if (ch === "$" && next === "{") {
          templateExprDepths.push(braceDepth);
          braceDepth += 1;
          inTemplate = false;
          i += 2;
          continue;
        }
        i += 1;
        continue;
      }

      if (ch === "/" && next === "/") {
        const nl = source.indexOf("\n", i + 2);
        i = nl === -1 ? source.length : nl + 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        const end = source.indexOf("*/", i + 2);
        i = end === -1 ? source.length : end + 2;
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        i += 1;
        continue;
      }
      if (ch === "`") {
        inTemplate = true;
        i += 1;
        continue;
      }
      if (ch === "{") {
        braceDepth += 1;
        i += 1;
        continue;
      }
      if (ch === "}") {
        braceDepth = Math.max(0, braceDepth - 1);
        if (
          templateExprDepths.length > 0 &&
          templateExprDepths[templateExprDepths.length - 1] === braceDepth
        ) {
          templateExprDepths.pop();
          inTemplate = true;
        }
        i += 1;
        continue;
      }
      if (ch === ">" && braceDepth === 0) {
        tags.push(source.slice(start, i + 1));
        i += 1;
        break;
      }
      i += 1;
    }

    idx = i;
  }

  return tags;
}

function assertModalDialogHasNoDescription(source: string, label: string) {
  const openingTags = extractOpeningTags(source, "ModalDialog");
  assert.ok(
    openingTags.length >= 1,
    `${label}: expected at least one <ModalDialog> opening tag`,
  );
  for (const tag of openingTags) {
    assert.doesNotMatch(
      tag,
      /\bdescription=/,
      `${label}: <ModalDialog> must not pass description prop`,
    );
  }
}

function jsonResponse(body: unknown, status = 200, headers = {}) {
  return new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type":
        status >= 400 ? "application/problem+json" : "application/json",
      ...headers,
    },
  });
}

test("P2-T161 HttpDocumentTemplateService covers list/create/edit/delete/create-document/save-as/export/import wire contracts", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  let templateResponse: unknown = {
    templateId: "tpl_1",
    projectId: "prj_1",
    spaceId: null,
    name: "Release Template",
    description: "",
    category: "custom",
    locale: "zh-CN",
    defaultAudience: "Internal",
    titlePattern: "",
    source: "project",
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
    createdByUserId: "usr_1",
    createdAt: "2026-12-20T00:00:00Z",
    updatedAt: "2026-12-20T00:00:00Z",
  };

  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers: Record<string, string> = {};
    if (init.headers instanceof Headers) {
      init.headers.forEach((value, key) => {
        headers[key] = value;
      });
    } else if (init.headers) {
      for (const [key, value] of Object.entries(
        init.headers as Record<string, string>,
      )) {
        headers[key] = value;
      }
    }
    const method = (init.method ?? "GET").toUpperCase();
    requests.push({ url, method, headers, body: init.body });

    if (url.includes("/export")) {
      return new Response(new Blob(["PK\u0003\u0004template"]), {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.docfabric.package+zip",
          "Content-Disposition":
            'attachment; filename="release-template.dfpkg"',
        },
      });
    }
    if (url.endsWith("/document-templates/import")) {
      return jsonResponse(templateResponse, 201, { ETag: '"tpl-import-1"' });
    }
    if (url.endsWith("/document-templates/tpl_1/create-document")) {
      return jsonResponse(
        {
          documentId: "doc_new",
          projectId: "prj_1",
          spaceId: "spc_1",
          parentNodeId: null,
          position: 1,
          ancestorPath: [],
          variants: [
            {
              locale: "zh-CN",
              title: "新建文档",
              editorialState: "draft",
              approvedRevision: null,
              reviewRevision: null,
            },
          ],
          authorization: {
            principalId: "usr_1",
            organizationId: "org_1",
            projectId: "prj_1",
            spaceId: "spc_1",
            role: "editor",
          },
        },
        201,
        { ETag: '"doc-etag-1"' },
      );
    }
    if (url.endsWith("/documents/doc_1/save-as-template")) {
      return jsonResponse(
        { ...(templateResponse as object), warnings: [] },
        201,
        { ETag: '"tpl-saved-1"' },
      );
    }
    if (url.endsWith("/document-templates/tpl_1") && method === "DELETE") {
      return new Response(null, { status: 204 });
    }
    if (url.endsWith("/document-templates/tpl_1") && method === "PUT") {
      templateResponse = {
        ...(templateResponse as object),
        name: "Updated Template",
      };
      return jsonResponse(templateResponse, 200, { ETag: '"tpl-2"' });
    }
    if (url.endsWith("/document-templates/tpl_1") && method === "GET") {
      return jsonResponse(templateResponse, 200, { ETag: '"tpl-1"' });
    }
    if (url.endsWith("/document-templates") && method === "POST") {
      return jsonResponse(templateResponse, 201, { ETag: '"tpl-1"' });
    }
    if (url.includes("/document-templates?")) {
      return jsonResponse({
        items: [],
        nextCursor: null,
        total: 0,
      });
    }
    return jsonResponse({}, 404);
  }) as typeof fetch;

  try {
    const svc = new HttpDocumentTemplateService("https://core.example/api/v1");
    const list = await svc.listTemplates("prj_1", {
      spaceId: "spc_1",
      category: "prd",
      scope: "space",
      q: "  Roadmap ",
      includeBuiltins: true,
      cursor: "cur_1",
      limit: 20,
    });
    assert.equal(list.items.length, 0);
    assert.match(requests[0].url, /\/projects\/prj_1\/document-templates\?/);
    const query = new URL(requests[0].url).searchParams;
    assert.equal(query.get("spaceId"), "spc_1");
    assert.equal(query.get("category"), "prd");
    assert.equal(query.get("scope"), "space");
    assert.equal(query.get("q"), "Roadmap");
    assert.equal(query.get("includeBuiltins"), "true");
    assert.equal(query.get("cursor"), "cur_1");
    assert.equal(query.get("limit"), "20");

    const created = await svc.createTemplate("prj_1", {
      name: "Release Template",
      locale: "zh-CN",
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
    });
    assert.equal(created.etag, '"tpl-1"');
    assert.equal(created.value.templateId, "tpl_1");

    const detail = await svc.getTemplate("prj_1", "tpl_1");
    assert.equal(detail.etag, '"tpl-1"');

    const updated = await svc.updateTemplate(
      "prj_1",
      "tpl_1",
      {
        name: "Updated Template",
        description: "",
        category: "custom",
        locale: "zh-CN",
        defaultAudience: "Internal",
        titlePattern: "",
        body: { schema: "kdoc", version: 1, type: "document", content: [] },
      },
      '"tpl-1"',
    );
    assert.equal(updated.etag, '"tpl-2"');
    const updateReq = requests.find(
      (req) => req.method === "PUT" && req.url.endsWith("/tpl_1"),
    );
    assert.equal(updateReq?.headers["If-Match"], '"tpl-1"');

    const fromTemplate = await svc.createDocumentFromTemplate(
      "prj_1",
      "tpl_1",
      { targetSpaceId: "spc_1", title: "新建文档" },
      "idem-key-1234567890",
    );
    assert.equal(fromTemplate.document.documentId, "doc_new");
    const createDocReq = requests.find((req) =>
      req.url.endsWith("/tpl_1/create-document"),
    );
    assert.equal(
      createDocReq?.headers["Idempotency-Key"],
      "idem-key-1234567890",
    );

    const saved = await svc.saveDocumentAsTemplate("doc_1", {
      name: "Saved Template",
      locale: "zh-CN",
    });
    assert.equal(saved.etag, '"tpl-saved-1"');

    const exported = await svc.exportTemplatePackage("prj_1", "tpl_1");
    assert.equal(exported.filename, "release-template.dfpkg");
    assert.equal(exported.mediaType, "application/vnd.docfabric.package+zip");
    assert.ok(exported.blob.size > 0);

    const imported = await svc.importTemplatePackage("prj_1", {
      file: new Blob(["pkg"]),
      fileName: "imported.dfpkg",
      locale: "zh-CN",
      spaceId: "spc_1",
      name: "Imported",
      description: "desc",
      category: "custom",
      defaultAudience: "Internal",
      titlePattern: "T — {title}",
      inlineMissingSnippets: true,
    });
    assert.equal(imported.etag, '"tpl-import-1"');
    const importReq = requests.find((req) =>
      req.url.endsWith("/document-templates/import"),
    );
    assert.ok(importReq?.body instanceof FormData);
    const form = importReq.body as FormData;
    assert.equal(form.get("fileName"), "imported.dfpkg");
    assert.equal(form.get("locale"), "zh-CN");
    assert.equal(form.get("spaceId"), "spc_1");
    assert.equal(form.get("inlineMissingSnippets"), "true");
    assert.equal(importReq?.headers["Content-Type"], undefined);

    await svc.deleteTemplate("prj_1", "tpl_1", '"tpl-2"');
    const deleteReq = requests.find((req) => req.method === "DELETE");
    assert.equal(deleteReq?.headers["If-Match"], '"tpl-2"');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T161 template problem mapping covers 409 conflict/read-only, 412, 413 and multi-locale 422", async () => {
  assert.match(
    describeTemplateProblem(409, { code: "TEMPLATE_NAME_CONFLICT" }),
    /同名模板/,
  );
  assert.match(
    describeTemplateProblem(409, { code: "BUILTIN_TEMPLATE_READ_ONLY" }),
    /内置模板为只读/,
  );
  assert.match(
    describeTemplateProblem(412, { code: "RESOURCE_CONFLICT" }),
    /并发修改.*输入已保留/,
  );
  assert.match(
    describeTemplateProblem(413, { code: "IMPORT_PAYLOAD_TOO_LARGE" }),
    /过大/,
  );
  assert.match(
    describeTemplateProblem(422, {
      code: "VALIDATION_FAILED",
      errors: [{ pointer: "/locale" }],
    }),
    /多个语种.*显式选择/,
  );
  assert.deepEqual(
    templateWarningSummary([
      { code: "missing_snippet_inlined", message: "" },
      { code: "document_link_unavailable", message: "" },
    ]),
    [
      "缺失的复用内容片段已展开为普通正文块",
      "部分跨文档引用不可用或无权访问，已降级为纯文本",
    ],
  );

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    jsonResponse(
      { code: "TEMPLATE_NAME_CONFLICT", title: "conflict", status: 409 },
      409,
    )) as typeof fetch;
  try {
    const svc = new HttpDocumentTemplateService("https://core.example/api/v1");
    await assert.rejects(
      () =>
        svc.createTemplate("prj_1", {
          name: "dup",
          locale: "zh-CN",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
        }),
      (err: unknown) =>
        err instanceof DocumentTemplateServiceError &&
        err.status === 409 &&
        err.code === "TEMPLATE_NAME_CONFLICT" &&
        /同名模板/.test(err.message),
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T161 HttpDocumentService.bulkOperateDocuments sends real bulk endpoint and maps problems", async () => {
  const originalFetch = globalThis.fetch;
  const requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
    body: unknown;
  }> = [];
  let mode: "partial" | "invalid" | "archived" = "partial";
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers: Record<string, string> = {};
    if (init.headers instanceof Headers) {
      init.headers.forEach((value, key) => (headers[key] = value));
    } else if (init.headers) {
      Object.assign(headers, init.headers as Record<string, string>);
    }
    requests.push({
      url,
      method: (init.method ?? "GET").toUpperCase(),
      headers,
      body: init.body,
    });
    if (mode === "invalid") {
      return jsonResponse(
        {
          code: "VALIDATION_FAILED",
          title: "Invalid",
          status: 422,
          errors: [{ pointer: "/documentIds", code: "invalid" }],
        },
        422,
      );
    }
    if (mode === "archived") {
      return jsonResponse(
        { code: "ARCHIVED", title: "Archived", status: 409 },
        409,
      );
    }
    return jsonResponse({
      action: "submit_review",
      total: 1,
      succeeded: 0,
      failed: 1,
      items: [
        {
          documentId: "doc_1",
          locale: "zh-CN",
          ok: false,
          status: 422,
          code: "VALIDATION_FAILED",
          detail: "Invalid /reviewerUserId",
        },
      ],
    });
  }) as typeof fetch;

  try {
    const svc = new HttpDocumentService("https://core.example/api/v1");
    const result = await svc.bulkOperateDocuments(
      "prj_1",
      {
        action: "submit_review",
        documentIds: ["doc_1"],
        locale: "zh-CN",
        reviewerUserId: "usr_r",
      },
      "bulk-key-1234567890",
    );
    assert.equal(result.failed, 1);
    assert.equal(
      requests[0].url,
      "https://core.example/api/v1/projects/prj_1/documents/bulk",
    );
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].headers["Idempotency-Key"], "bulk-key-1234567890");
    assert.deepEqual(JSON.parse(String(requests[0].body)), {
      action: "submit_review",
      documentIds: ["doc_1"],
      locale: "zh-CN",
      reviewerUserId: "usr_r",
    });

    mode = "invalid";
    await assert.rejects(
      () =>
        svc.bulkOperateDocuments("prj_1", {
          action: "move_to_trash",
          documentIds: ["doc_1"],
        }),
      (err: unknown) => {
        const e = err as Error & { status?: number; code?: string };
        return (
          e.status === 422 &&
          e.code === "VALIDATION_FAILED" &&
          /1 至 50 篇/.test(e.message)
        );
      },
    );
    mode = "archived";
    await assert.rejects(
      () =>
        svc.bulkOperateDocuments("prj_1", {
          action: "move_to_trash",
          documentIds: ["doc_1"],
        }),
      (err: unknown) => /已归档/.test((err as Error).message),
    );
    const top = bulkDocumentHttpError(403, { code: "FORBIDDEN" }, "x");
    assert.equal(top.status, 403);
    assert.equal(top.code, "FORBIDDEN");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("P2-T161 FixtureDocumentService implements all six bulk actions with per-item failures", async () => {
  const svc = new DefaultDocumentService();
  const owner = await svc.bulkOperateDocuments("project-airplm", {
    action: "assign_owner",
    documentIds: ["doc-1"],
    ownerUserId: "user-new",
  });
  assert.equal(owner.succeeded, 1);
  let listed = await svc.listDocuments("project-airplm");
  assert.equal(
    listed.documents.find((doc) => doc.id === "doc-1")?.ownerUserId,
    "user-new",
  );
  const cleared = await svc.bulkOperateDocuments("project-airplm", {
    action: "assign_owner",
    documentIds: ["doc-1"],
    clearFields: ["owner_user_id"],
  });
  assert.equal(cleared.succeeded, 1);
  listed = await svc.listDocuments("project-airplm");
  assert.equal(
    listed.documents.find((doc) => doc.id === "doc-1")?.ownerUserId,
    null,
  );

  const dates = await svc.bulkOperateDocuments("project-airplm", {
    action: "set_governance_dates",
    documentIds: ["doc-1"],
    reviewDate: "2027-01-01",
  });
  assert.equal(dates.succeeded, 1);

  const audience = await svc.bulkOperateDocuments("project-airplm", {
    action: "set_audience",
    documentIds: ["doc-1", "doc-999"],
    audience: "Public",
    applyAllVariants: true,
  });
  assert.equal(audience.succeeded, 1);
  assert.equal(audience.failed, 1);
  assert.equal(audience.items[1].code, "NOT_FOUND");

  const move = await svc.bulkOperateDocuments("project-airplm", {
    action: "move_to_node",
    documentIds: ["doc-1"],
    targetParentNodeId: "f_admin_guide",
  });
  assert.equal(move.succeeded, 1);
  listed = await svc.listDocuments("project-airplm");
  assert.equal(
    listed.documents.find((doc) => doc.id === "doc-1")?.parentNodeId,
    "f_admin_guide",
  );

  const review = await svc.bulkOperateDocuments("project-airplm", {
    action: "submit_review",
    documentIds: ["doc-1"],
    locale: "zh-CN",
  });
  assert.equal(review.succeeded, 1);
  const replay = await svc.bulkOperateDocuments("project-airplm", {
    action: "submit_review",
    documentIds: ["doc-1"],
    locale: "zh-CN",
  });
  assert.equal(replay.failed, 1);
  assert.equal(replay.items[0].code, "EDITORIAL_CONFLICT");

  const trash = await svc.bulkOperateDocuments("project-airplm", {
    action: "move_to_trash",
    documentIds: ["doc-1"],
  });
  assert.equal(trash.succeeded, 1);
  listed = await svc.listDocuments("project-airplm");
  assert.equal(
    listed.documents.some((doc) => doc.id === "doc-1"),
    false,
  );
});

test("P2-T161 bulk action model builds exact payloads, validates limits and maps failures", () => {
  assert.match(validateBulkSelection([]) ?? "", /至少 1 篇/);
  assert.match(
    validateBulkSelection(Array.from({ length: 51 }, (_, i) => `d${i}`)) ?? "",
    /最多批量操作 50 篇/,
  );
  assert.match(validateBulkSelection(["d1", "d1"]) ?? "", /重复/);
  assert.equal(validateBulkSelection(["d1", "d2"]), null);

  assert.deepEqual(buildAssignOwnerPayload(["d1"], "user-1"), {
    action: "assign_owner",
    documentIds: ["d1"],
    ownerUserId: "user-1",
  });
  assert.deepEqual(buildAssignOwnerPayload(["d1"], null), {
    action: "assign_owner",
    documentIds: ["d1"],
    clearFields: ["owner_user_id"],
  });

  const datePayload = buildGovernanceDatesPayload(["d1"], {
    reviewMode: "set",
    reviewDate: "2027-02-03",
    expirationMode: "clear",
    expirationDate: "",
  });
  assert.deepEqual(datePayload.payload, {
    action: "set_governance_dates",
    documentIds: ["d1"],
    reviewDate: "2027-02-03",
    clearFields: ["expiration_date"],
  });
  assert.match(
    buildGovernanceDatesPayload(["d1"], {
      reviewMode: "keep",
      reviewDate: "",
      expirationMode: "keep",
      expirationDate: "",
    }).error ?? "",
    /至少更新或清空/,
  );
  assert.match(
    buildGovernanceDatesPayload(["d1"], {
      reviewMode: "set",
      reviewDate: "",
      expirationMode: "keep",
      expirationDate: "",
    }).error ?? "",
    /有效日期/,
  );

  assert.deepEqual(
    buildAudiencePayload(["d1"], {
      audience: "Customer",
      localeMode: "all",
      locale: "",
    }).payload,
    {
      action: "set_audience",
      documentIds: ["d1"],
      audience: "Customer",
      applyAllVariants: true,
    },
  );
  assert.deepEqual(
    buildAudiencePayload(["d1"], {
      audience: "Internal",
      localeMode: "one",
      locale: "zh-CN",
    }).payload,
    {
      action: "set_audience",
      documentIds: ["d1"],
      audience: "Internal",
      locale: "zh-CN",
    },
  );

  assert.deepEqual(buildMoveToNodePayload(["d1"], null), {
    action: "move_to_node",
    documentIds: ["d1"],
    targetParentNodeId: null,
  });
  assert.deepEqual(
    buildSubmitReviewPayload(["d1"], {
      locale: "zh-CN",
      reviewerUserId: "user-r",
    }).payload,
    {
      action: "submit_review",
      documentIds: ["d1"],
      locale: "zh-CN",
      reviewerUserId: "user-r",
    },
  );
  assert.match(
    buildSubmitReviewPayload(["d1"], { locale: "", reviewerUserId: "" })
      .error ?? "",
    /语言/,
  );
  assert.deepEqual(buildMoveToTrashPayload(["d1"]), {
    action: "move_to_trash",
    documentIds: ["d1"],
  });

  const same = moveTargetSpace([
    { spaceId: "spc_1", spaceName: "指南" },
    { spaceId: "spc_1", spaceName: "指南" },
  ]);
  assert.equal(same.enabled, true);
  const cross = moveTargetSpace([
    { spaceId: "spc_1", spaceName: "指南" },
    { spaceId: "spc_2", spaceName: "API" },
  ]);
  assert.equal(cross.enabled, false);
  if (!cross.enabled) assert.match(cross.reason, /不同知识空间/);

  const result = {
    action: "submit_review" as const,
    total: 3,
    succeeded: 1,
    failed: 2,
    items: [
      { documentId: "doc_1", ok: true, status: 200 },
      {
        documentId: "doc_2",
        locale: "zh-CN",
        ok: false,
        status: 422,
        code: "VALIDATION_FAILED",
      },
      {
        documentId: "doc_3",
        ok: false,
        status: 409,
        code: "NODE_IN_USE",
      },
    ],
  };
  const failures = collectBulkFailures(result, [
    { id: "doc_2", title: "受限文档" },
    { id: "doc_3", title: "被引用文档" },
  ]);
  assert.equal(failures.length, 2);
  assert.equal(failures[0].title, "受限文档");
  assert.match(failures[0].detail, /受限文档的审阅人可能无权/);
  assert.match(failures[1].detail, /不会强制断开线上站点/);
  assert.deepEqual(failedDocumentIds(result), ["doc_2", "doc_3"]);
  assert.match(
    bulkItemFailureDetail({
      documentId: "x",
      ok: false,
      status: 409,
      code: "EDITORIAL_CONFLICT",
    }),
    /不在可提交审核状态/,
  );
});

test("P2-T161 template model enforces read-only states, scope options and clone/query rules", () => {
  const spaces: SpaceItem[] = [
    {
      id: "spc_1",
      projectId: "prj_1",
      name: "用户指南",
      lifecycle: "active",
      role: "editor",
    },
    {
      id: "spc_2",
      projectId: "prj_1",
      name: "归档空间",
      lifecycle: "archived",
      role: "editor",
    },
    {
      id: "spc_3",
      projectId: "prj_1",
      name: "只读空间",
      lifecycle: "active",
      role: "viewer",
    },
  ];
  const ctx = {
    projectArchived: false,
    projectRole: "editor",
    spaces,
    demo: false,
  };
  assert.equal(templateCanCreateInScope(ctx), true);
  assert.deepEqual(
    templateScopeOptions(ctx).map((option) => option.value),
    ["", "spc_1"],
  );
  assert.equal(
    templateReadOnlyReason({ source: "builtin", spaceId: null }, ctx),
    "内置模板只读，可克隆为自定义模板后编辑或删除。",
  );
  assert.match(
    templateReadOnlyReason({ source: "space", spaceId: "spc_2" }, ctx) ?? "",
    /已归档/,
  );
  assert.match(
    templateReadOnlyReason({ source: "space", spaceId: "spc_3" }, ctx) ?? "",
    /没有编辑权限/,
  );
  assert.equal(
    templateReadOnlyReason({ source: "project", spaceId: null }, ctx),
    null,
  );
  assert.match(
    templateCreateReadOnlyReason({
      ...ctx,
      projectArchived: true,
    }) ?? "",
    /项目已归档/,
  );
  assert.match(
    templateCreateReadOnlyReason({
      ...ctx,
      projectRole: "viewer",
      spaces: [spaces[2]!],
    }) ?? "",
    /没有可写入的模板作用域/,
  );
  assert.deepEqual(
    templateScopeOptions({
      ...ctx,
      projectRole: "viewer",
      spaces: [spaces[2]!],
    }),
    [],
  );

  const clone = buildCloneTemplateInput(
    {
      name: "很长".repeat(70),
      description: "desc",
      category: "custom",
      locale: "zh-CN",
      defaultAudience: "Internal",
      titlePattern: "T — {title}",
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
      spaceId: null,
    },
    "spc_1",
  );
  assert.equal(clone.name.length, 120);
  assert.match(clone.name, /（副本）$/);
  assert.equal(clone.spaceId, "spc_1");
  assert.equal(titlePatternPreview("PRD — {title}", "需求"), "PRD — 需求");
  assert.equal(titlePatternPreview("", "需求"), "需求");
  assert.deepEqual(
    templateListQueryForView({
      q: "  prd ",
      scope: "all",
      category: "all",
      spaceId: "all",
    }),
    { q: "prd", scope: "all", includeBuiltins: true },
  );
  assert.deepEqual(
    templateListQueryForView({
      q: "",
      scope: "space",
      category: "sop",
      spaceId: "spc_1",
    }),
    {
      scope: "space",
      category: "sop",
      spaceId: "spc_1",
      includeBuiltins: true,
    },
  );
  assert.equal(
    templateListQueryForView({
      q: "",
      scope: "builtin",
      category: "all",
      spaceId: "all",
    }).scope,
    "all",
  );
  assert.deepEqual(
    filterTemplatesByViewSource(
      [
        { templateId: "builtin_prd", source: "builtin" },
        { templateId: "tpl_1", source: "project" },
        { templateId: "tpl_2", source: "space" },
      ],
      "builtin",
    ).map((item) => item.templateId),
    ["builtin_prd"],
  );
});

test("P2-T161 shared member directory loader collapses pagination, preserves team sources and filters reviewers", async () => {
  const calls: Array<string | undefined> = [];
  const fakeTeamService = {
    demo: false,
    async listProjectMembers(
      _projectId: string,
      options?: { cursor?: string; limit?: number },
    ) {
      calls.push(options?.cursor);
      if (!options?.cursor) {
        return {
          items: [
            {
              userId: "u_1",
              displayName: "王敏",
              role: "editor" as const,
              sources: [{ kind: "direct" as const, role: "editor" as const }],
            },
          ],
          nextCursor: "page-2",
        };
      }
      return {
        items: [
          {
            userId: "u_1",
            displayName: "王敏",
            role: "editor" as const,
            sources: [
              {
                kind: "team" as const,
                role: "editor" as const,
                teamId: "team-1",
                teamName: "平台工程",
              },
            ],
          },
          {
            userId: "u_2",
            displayName: "陈晨",
            role: "reviewer" as const,
            sources: [
              {
                kind: "team" as const,
                role: "reviewer" as const,
                teamId: "team-review",
                teamName: "内容治理",
              },
            ],
          },
          {
            userId: "u_3",
            displayName: "李文华",
            role: "administrator" as const,
            sources: [
              { kind: "direct" as const, role: "administrator" as const },
            ],
          },
          {
            userId: "u_4",
            displayName: "只读成员",
            role: "viewer" as const,
            sources: [{ kind: "direct" as const, role: "viewer" as const }],
          },
        ],
        nextCursor: null,
      };
    },
    async listTeams() {
      return { items: [], nextCursor: null };
    },
    async createTeam() {
      throw new Error("not used");
    },
    async getTeam() {
      throw new Error("not used");
    },
    async updateTeam() {
      throw new Error("not used");
    },
    async replaceTeamMembers() {
      throw new Error("not used");
    },
  } as unknown as TeamService;

  const members = await loadAllProjectMembers(fakeTeamService, "prj_1");
  assert.deepEqual(calls, [undefined, "page-2"]);
  assert.equal(members.length, 4);
  const wang = members.find((member) => member.userId === "u_1");
  assert.equal(wang?.sources.length, 2);
  const options = projectMemberOptions(members);
  assert.match(
    options.find((option) => option.value === "u_1")?.description ?? "",
    /直接成员.*团队 · 平台工程/,
  );
  const reviewers = projectReviewerCandidates(members);
  assert.deepEqual(reviewers.map((member) => member.userId).sort(), [
    "u_2",
    "u_3",
  ]);
  const reviewerCandidates = projectMembersToReviewerCandidates(members);
  assert.match(
    reviewerCandidates.find((candidate) => candidate.userId === "u_2")
      ?.description ?? "",
    /团队 · 内容治理/,
  );
});

test("P2-T161 FixtureDocumentTemplateService supports builtin 4, custom CRUD, ETag conflicts, clone/create-doc/import/export", async () => {
  const documents = new DefaultDocumentService();
  const svc = new FixtureDocumentTemplateService(documents);
  const builtin = await svc.listTemplates("project-airplm", {
    includeBuiltins: true,
  });
  assert.deepEqual(
    builtin.items.map((item) => item.templateId),
    [
      "builtin_prd",
      "builtin_sop",
      "builtin_postmortem",
      "builtin_release_notes",
    ],
  );
  assert.ok(builtin.items.every((item) => item.source === "builtin"));
  const defaultList = await svc.listTemplates("project-airplm");
  assert.equal(defaultList.items.length, 0);

  const created = await svc.createTemplate("project-airplm", {
    name: "发布检查清单",
    description: "desc",
    category: "custom",
    locale: "zh-CN",
    defaultAudience: "Internal",
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  assert.match(created.value.templateId, /^tpl_/);
  await assert.rejects(
    () =>
      svc.createTemplate("project-airplm", {
        name: "发布检查清单",
        locale: "zh-CN",
        body: { schema: "kdoc", version: 1, type: "document", content: [] },
      }),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError &&
      err.status === 409 &&
      err.code === "TEMPLATE_NAME_CONFLICT",
  );
  await assert.rejects(
    () =>
      svc.updateTemplate(
        "project-airplm",
        "builtin_prd",
        {
          name: "PRD",
          description: "",
          category: "prd",
          locale: "zh-CN",
          defaultAudience: "Internal",
          titlePattern: "",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
        },
        '"builtin_prd-readonly"',
      ),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError &&
      err.status === 409 &&
      err.code === "BUILTIN_TEMPLATE_READ_ONLY",
  );
  await assert.rejects(
    () =>
      svc.updateTemplate(
        "project-airplm",
        created.value.templateId,
        {
          name: "发布检查清单 2",
          description: "",
          category: "custom",
          locale: "zh-CN",
          defaultAudience: "Internal",
          titlePattern: "",
          body: { schema: "kdoc", version: 1, type: "document", content: [] },
        },
        '"stale"',
      ),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError && err.status === 412,
  );
  const updated = await svc.updateTemplate(
    "project-airplm",
    created.value.templateId,
    {
      name: "发布检查清单 2",
      description: "updated",
      category: "custom",
      locale: "zh-CN",
      defaultAudience: "Internal",
      titlePattern: "Release — {title}",
      body: { schema: "kdoc", version: 1, type: "document", content: [] },
    },
    created.etag,
  );
  assert.notEqual(updated.etag, created.etag);

  const fromTemplate = await svc.createDocumentFromTemplate(
    "project-airplm",
    "builtin_prd",
    { targetSpaceId: "space-user-guide", title: "新 PRD 草稿" },
    "template-create-key-1",
  );
  assert.equal(fromTemplate.document.variants[0]?.editorialState, "draft");
  const replay = await svc.createDocumentFromTemplate(
    "project-airplm",
    "builtin_prd",
    { targetSpaceId: "space-user-guide", title: "新 PRD 草稿" },
    "template-create-key-1",
  );
  assert.equal(replay.document.documentId, fromTemplate.document.documentId);
  const docs = await documents.listDocuments("project-airplm");
  assert.ok(
    docs.documents.some((doc) => doc.id === fromTemplate.document.documentId),
  );

  const saved = await svc.saveDocumentAsTemplate("doc-2", {
    name: "另存模板",
    locale: "zh-CN",
  });
  assert.equal(saved.value.source, "project");

  const exported = await svc.exportTemplatePackage(
    "project-airplm",
    "builtin_prd",
  );
  assert.match(exported.filename, /\.dfpkg$/);
  assert.ok(exported.blob.size > 0);

  const imported = await svc.importTemplatePackage("project-airplm", {
    file: new Blob(["x"]),
    fileName: "导入模板.dfpkg",
    locale: "zh-CN",
    inlineMissingSnippets: true,
  });
  assert.equal(imported.value.warnings?.[0]?.code, "missing_snippet_inlined");

  await svc.deleteTemplate(
    "project-airplm",
    created.value.templateId,
    updated.etag,
  );
  await assert.rejects(
    () => svc.getTemplate("project-airplm", created.value.templateId),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError && err.status === 404,
  );
});

test("P2-T161 UI entry points, bulk action bar wiring and template flows stay aligned", () => {
  const bulkBar = readSrc("components/documents/DocumentBulkActionBar.tsx");
  assert.doesNotMatch(bulkBar, /项目成员用户 ID/);
  assert.match(bulkBar, /documentService\.bulkOperateDocuments/);
  assert.match(bulkBar, /notifyNavCountsChanged\("documents"\)/);
  assert.match(bulkBar, /bulk-assign-owner-btn/);
  assert.match(bulkBar, /bulk-governance-dates-btn/);
  assert.match(bulkBar, /bulk-set-audience-btn/);
  assert.match(bulkBar, /bulk-move-to-node-btn/);
  assert.match(bulkBar, /bulk-submit-review-btn/);
  assert.match(bulkBar, /bulk-move-to-trash-btn/);
  assert.match(bulkBar, /ProjectMemberPicker/);
  assert.match(bulkBar, /ReviewerPicker/);
  assert.match(bulkBar, /不会直接变更线上站点/);
  assert.match(bulkBar, /不会强制断开线上站点/);
  assert.match(bulkBar, /受限权限文档/);
  assert.match(bulkBar, /不会自动批准或发布/);
  assert.match(bulkBar, /bulk-move-cross-space-hint/);
  assert.match(bulkBar, /bulk-result-panel/);
  assert.doesNotMatch(bulkBar, /批量批准|批量发布/);

  const navSrc = readSrc("constants/navigation.ts");
  assert.match(navSrc, /id:\s*"templates"/);
  assert.match(navSrc, /label:\s*"模板库"/);
  assert.doesNotMatch(navSrc, /id:\s*"documents"/);

  const slotSrc = readSrc("components/shell/WorkspaceSlot.tsx");
  assert.match(slotSrc, /activeRoute === "templates"/);
  assert.match(slotSrc, /TemplateLibraryView/);
  assert.match(slotSrc, /RetiredDocumentsRedirect/);
  assert.doesNotMatch(slotSrc, /DocumentManagementView/);

  const spaceWorkspace = readSrc("components/spaces/SpaceWorkspaceView.tsx");
  assert.match(spaceWorkspace, /SpaceDocumentsTab/);
  assert.match(spaceWorkspace, /id:\s*"documents"/);
  assert.match(spaceWorkspace, /label:\s*"文档管理"/);
  assert.match(spaceWorkspace, /onOpenDocumentManager/);
  assert.match(spaceWorkspace, /onOpenFolderBulkManage/);

  const treePanel = readSrc("components/spaces/SpaceTreePanel.tsx");
  assert.match(treePanel, /tree-bulk-manage-btn/);
  assert.match(treePanel, /批量管理/);

  const folderView = readSrc("components/spaces/SpaceFolderView.tsx");
  assert.match(folderView, /folder-bulk-manage-btn/);
  assert.match(folderView, /批量管理此目录/);

  const spaceDocs = readSrc("components/spaces/SpaceDocumentsTab.tsx");
  assert.match(spaceDocs, /DocumentBulkActionBar/);
  assert.match(spaceDocs, /spaces=\{\[space\]\}/);
  assert.match(spaceDocs, /hideSpaceFilter:\s*true/);
  assert.match(spaceDocs, /subtreeOptions/);
  assert.match(
    spaceDocs,
    /invalidateHttpCache\(\{ projectId: currentProject\.id \}\)/,
  );
  assert.match(spaceDocs, /onSpaceMutated/);

  const createDoc = readSrc("components/documents/CreateDocumentModal.tsx");
  assert.match(createDoc, /CreateDocumentFromTemplateModal/);
  assert.match(createDoc, /create-document-mode-template/);
  assert.match(createDoc, /从模板新建/);

  const editor = readSrc("components/editor/DocumentEditor.tsx");
  const overlays = readSrc(
    "components/editor/document-editor-parts/EditorOverlays.tsx",
  );
  assert.match(editor, /editor-more-save-template-item/);
  assert.match(editor, /另存为模板/);
  assert.match(overlays, /SaveDocumentAsTemplateModal/);

  const library = readSrc("components/templates/TemplateLibraryView.tsx");
  assert.match(library, /title:\s*"模板库"/);
  assert.match(library, /\{onBack && \(/);
  assert.match(library, /spaceService\s*\.listSpaces/);
  assert.match(library, /initialCreateDocOpen/);
  assert.match(library, /TemplatePreviewModal/);
  assert.match(library, /CreateTemplateModal/);
  assert.match(library, /TemplateCategoryManagerModal/);
  assert.match(library, /TemplateImportModal/);
  assert.match(library, /CreateDocumentFromTemplateModal/);
  assert.match(library, /downloadTemplatePackage/);
  assert.match(library, /templates-categories-btn/);
  assert.match(library, /templates-create-btn/);
  assert.match(library, /templates-import-btn/);
  assert.match(library, /templates-readonly-banner/);
  assert.match(library, /templateReadOnlyReason/);

  const importModal = readSrc("components/templates/TemplateImportModal.tsx");
  assert.match(importModal, /ImportFileDropzone/);
  assert.match(importModal, /inlineMissingSnippets/);
  assert.match(importModal, /多语种包必填/);
  assert.match(importModal, /缺失的复用内容片段/);
  assert.match(importModal, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(importModal, "TemplateImportModal.tsx");

  const createFromTemplate = readSrc(
    "components/templates/CreateDocumentFromTemplateModal.tsx",
  );
  assert.match(createFromTemplate, /createDocumentFromTemplate/);
  assert.match(createFromTemplate, /idempotencyKey|lastRequest/);
  assert.match(createFromTemplate, /parentNodeId/);
  assert.match(createFromTemplate, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(
    createFromTemplate,
    "CreateDocumentFromTemplateModal.tsx",
  );

  const createTemplateModal = readSrc(
    "components/templates/CreateTemplateModal.tsx",
  );
  assert.match(createTemplateModal, /createTemplate/);
  assert.doesNotMatch(createTemplateModal, /KdocEditor/);
  assert.match(createTemplateModal, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(
    createTemplateModal,
    "CreateTemplateModal.tsx",
  );

  const categoryManagerModal = readSrc(
    "components/templates/TemplateCategoryManagerModal.tsx",
  );
  assert.match(categoryManagerModal, /listCategories/);
  assert.match(categoryManagerModal, /createCategory/);
  assert.match(categoryManagerModal, /updateCategory/);
  assert.match(categoryManagerModal, /deleteCategory/);
  assert.match(categoryManagerModal, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(
    categoryManagerModal,
    "TemplateCategoryManagerModal.tsx",
  );

  const previewModal = readSrc("components/templates/TemplatePreviewModal.tsx");
  assert.match(previewModal, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(previewModal, "TemplatePreviewModal.tsx");

  const editorView = readSrc("components/templates/TemplateEditorView.tsx");
  assert.match(editorView, /updateTemplate/);
  assert.match(editorView, /KdocEditor/);
  assert.match(editorView, /EditorVariantToggle/);
  assert.match(editorView, /EditorProperties/);
  assert.match(editorView, /registerLeave/);

  assert.match(bulkBar, /titleAction=\{/);
  assertModalDialogHasNoDescription(bulkBar, "DocumentBulkActionBar.tsx");

  const saveAsModal = readSrc(
    "components/templates/SaveDocumentAsTemplateModal.tsx",
  );
  assert.match(saveAsModal, /saveDocumentAsTemplate/);
  assert.match(saveAsModal, /不会创建文档、修订、审阅或发布/);
  assert.match(saveAsModal, /titleAction=\{\s*<HelpTip/);
  assertModalDialogHasNoDescription(
    saveAsModal,
    "SaveDocumentAsTemplateModal.tsx",
  );

  const picker = readSrc("components/members/ProjectMemberPicker.tsx");
  assert.match(picker, /ReviewerPicker/);
  assert.match(picker, /ProjectMemberPicker/);

  for (const rel of [
    "components/documents/DocumentBulkActionBar.tsx",
    "components/spaces/SpaceDocumentsTab.tsx",
    "components/spaces/SpaceDocumentTreeTable.tsx",
    "components/templates/TemplateLibraryView.tsx",
    "components/templates/TemplatePreviewModal.tsx",
    "components/templates/CreateTemplateModal.tsx",
    "components/templates/TemplateEditorView.tsx",
    "components/templates/TemplateCategoryManagerModal.tsx",
    "components/templates/TemplateImportModal.tsx",
    "components/templates/CreateDocumentFromTemplateModal.tsx",
    "components/templates/SaveDocumentAsTemplateModal.tsx",
    "components/members/ProjectMemberPicker.tsx",
  ]) {
    const source = readSrc(rel);
    assert.doesNotMatch(
      source,
      /\b(?:WorkingCopy|Keyset|AST|S3|Schema)\b/,
      `${rel} author-facing UI must not expose internal technical vocabulary`,
    );
  }
});

test("template write permission helpers include Reviewer and reject Viewer/archived scopes", () => {
  const activeSpace = (
    role: "administrator" | "reviewer" | "editor" | "viewer",
  ) => ({
    id: `space-${role}`,
    projectId: "proj-1",
    name: role,
    lifecycle: "active" as const,
    role,
  });
  const archivedSpace = {
    id: "space-archived",
    projectId: "proj-1",
    name: "archived",
    lifecycle: "archived" as const,
    role: "administrator" as const,
  };
  assert.equal(
    spaceCanWriteTemplate(activeSpace("reviewer"), { demo: false }),
    true,
  );
  assert.equal(
    spaceCanWriteTemplate(activeSpace("editor"), { demo: false }),
    true,
  );
  assert.equal(
    spaceCanWriteTemplate(activeSpace("administrator"), { demo: false }),
    true,
  );
  assert.equal(
    spaceCanWriteTemplate(activeSpace("viewer"), { demo: false }),
    false,
  );
  assert.equal(spaceCanWriteTemplate(archivedSpace, { demo: false }), false);

  assert.equal(
    projectCanWriteTemplate({
      projectArchived: false,
      projectRole: "reviewer",
      spaces: [],
      demo: false,
    }),
    true,
  );
  assert.equal(
    projectCanWriteTemplate({
      projectArchived: false,
      projectRole: "viewer",
      spaces: [],
      demo: false,
    }),
    false,
  );
  assert.equal(
    projectCanWriteTemplate({
      projectArchived: true,
      projectRole: "reviewer",
      spaces: [],
      demo: false,
    }),
    false,
  );

  // Import modal uses __inherit__ sentinels and omits empty override fields so
  // manifest.templateMeta and package variant audience are preserved.
  const importModal = readSrc("components/templates/TemplateImportModal.tsx");
  assert.match(importModal, /INHERIT_FROM_PACKAGE = "__inherit__"/);
  assert.match(
    importModal,
    /trimmedDescription \? \{ description: trimmedDescription \}/,
  );
  assert.match(importModal, /category !== INHERIT_FROM_PACKAGE/);
  assert.match(importModal, /defaultAudience !== INHERIT_FROM_PACKAGE/);
  assert.match(
    importModal,
    /trimmedTitlePattern \? \{ titlePattern: trimmedTitlePattern \}/,
  );
  assert.doesNotMatch(importModal, /flushBody/);

  const previewModal = readSrc("components/templates/TemplatePreviewModal.tsx");
  assert.match(
    previewModal,
    /resolveTemplateCategoryLabel\(state\.template, categories\)/,
  );
  assert.match(previewModal, /titleAction=\{\s*<HelpTip/);
  assert.doesNotMatch(previewModal, /<ModalDialog[\s\S]*?\bdescription=/);
  assert.doesNotMatch(previewModal, /flushBody/);
  assert.doesNotMatch(previewModal, /onEdit\?:/);

  const library = readSrc("components/templates/TemplateLibraryView.tsx");
  assert.match(library, /listAllDocumentTemplates/);
  assert.match(library, /template-more-\$\{template\.templateId\}/);
  assert.doesNotMatch(library, /text-\[11px\]/);
});

test("HttpDocumentService.listDocumentsPage keeps non-default-locale in_review documents", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/projects/proj-1/spaces")) {
      return new Response(
        JSON.stringify({
          items: [{ spaceId: "sp-1", name: "Space 1" }],
          nextCursor: null,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.includes("/projects/proj-1/documents")) {
      return new Response(
        JSON.stringify({
          items: [
            {
              documentId: "doc-multi",
              projectId: "proj-1",
              spaceId: "sp-1",
              parentNodeId: null,
              position: 1,
              ancestorPath: [],
              variants: [
                {
                  locale: "zh-CN",
                  title: "主语言已批准",
                  editorialState: "approved",
                  audience: "Internal",
                  hasUnapprovedChanges: false,
                },
                {
                  locale: "en-US",
                  title: "Secondary in review",
                  editorialState: "in_review",
                  audience: "Internal",
                  hasUnapprovedChanges: true,
                },
              ],
            },
          ],
          nextCursor: null,
          total: 1,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/projects/proj-1")) {
      return new Response(
        JSON.stringify({
          projectId: "proj-1",
          organizationId: "org-1",
          name: "Project 1",
          defaultLocale: "zh-CN",
          lifecycle: "active",
          authorization: { role: "editor", actions: ["read", "edit"] },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  try {
    const service = new HttpDocumentService(
      "http://127.0.0.1:8080/api/v1",
      () => ({
        Authorization: "Bearer tok",
      }),
    );
    const page = await service.listDocumentsPage("proj-1", {
      view: "in_review",
    });
    assert.deepEqual(
      page.documents.map((d) => d.id),
      ["doc-multi"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("spaceDocumentTreeModel preserves folder/parent-doc hierarchy, tri-state folder selection, filter ancestors, and fallback docs", () => {
  const treeNodes = [
    {
      nodeId: "f-root",
      kind: "folder" as const,
      parentNodeId: null,
      position: 1,
      etag: '"f1"',
      name: "入门指南",
      documentId: null,
      ownerUserId: null,
      displayTitle: "入门指南",
      missingRequestedLocale: false,
      editorialState: null,
      variants: [],
    },
    {
      nodeId: "n-parent",
      kind: "document" as const,
      parentNodeId: "f-root",
      position: 1,
      etag: '"n1"',
      name: null,
      documentId: "doc-parent",
      ownerUserId: null,
      displayTitle: "父文档",
      missingRequestedLocale: false,
      editorialState: "approved" as const,
      variants: [],
    },
    {
      nodeId: "n-child",
      kind: "document" as const,
      parentNodeId: "n-parent",
      position: 1,
      etag: '"n2"',
      name: null,
      documentId: "doc-child",
      ownerUserId: null,
      displayTitle: "子文档",
      missingRequestedLocale: false,
      editorialState: "draft" as const,
      variants: [],
    },
    {
      nodeId: "f-empty",
      kind: "folder" as const,
      parentNodeId: null,
      position: 2,
      etag: '"f2"',
      name: "空目录",
      documentId: null,
      ownerUserId: null,
      displayTitle: "空目录",
      missingRequestedLocale: false,
      editorialState: null,
      variants: [],
    },
  ];
  const makeDoc = (id: string, title: string, parentNodeId: string | null) => ({
    id,
    projectId: "p1",
    spaceId: "s1",
    spaceName: "S1",
    parentNodeId,
    position: 1,
    ancestorPath: [],
    title,
    summary: "",
    editorialState: "draft" as const,
    revisionText: "",
    approvedRevision: null,
    reviewRevision: null,
    variants: [],
    locales: ["zh-CN"],
    audience: "Internal",
    audiences: ["Internal"],
    ownerUserId: null,
    ownerName: "",
    ownerTeam: "",
    lastUpdated: "",
    lastUpdatedBy: "",
    icon: "article",
  });
  const docChild = makeDoc("doc-child", "子文档", "n-parent");
  const docParent = makeDoc("doc-parent", "父文档", "f-root");
  const docFallback = makeDoc("doc-fallback", "滞后文档", null);

  // Filtered view retains ancestor_document and hides empty folders.
  const filteredRes = buildSpaceDocumentTreeRows({
    treeNodes,
    documents: [docChild],
    filtered: true,
    showEmptyFolders: false,
    expandedIds: new Set(["f-root", "n-parent"]),
    canEdit: () => true,
    selectedDocIds: new Set(["doc-child"]),
  });
  assert.deepEqual(
    filteredRes.rows.map((r) => [r.kind, r.nodeId, r.depth]),
    [
      ["folder", "f-root", 1],
      ["ancestor_document", "n-parent", 2],
      ["document", "n-child", 3],
    ],
  );
  const folderRow = filteredRes.rows[0]!;
  assert.equal(folderRow.kind, "folder");
  assert.equal(folderRow.selectionState, "all");
  assert.deepEqual(folderRow.editableDescendantDocIds, ["doc-child"]);

  // Partial selection & fallback document & empty folder when unfiltered.
  const fullRes = buildSpaceDocumentTreeRows({
    treeNodes,
    documents: [docParent, docChild, docFallback],
    filtered: false,
    showEmptyFolders: true,
    expandedIds: new Set(["f-root", "n-parent"]),
    canEdit: () => true,
    selectedDocIds: new Set(["doc-child"]),
  });
  const fullFolder = fullRes.rows[0]!;
  assert.equal(fullFolder.kind, "folder");
  assert.equal(fullFolder.selectionState, "some");
  assert.equal(
    fullRes.rows.some((r) => r.nodeId === "f-empty"),
    true,
  );
  assert.equal(
    fullRes.rows.some((r) => r.nodeId === "doc-fallback-doc-fallback"),
    true,
  );
  assert.deepEqual(collectExpandableTreeNodeIds(fullRes.rows), [
    "f-root",
    "n-parent",
  ]);
});

test("FixtureDocumentTemplateService supports custom category CRUD, conflicts, built-in read-only, and delete reset", async () => {
  const fixture = new FixtureDocumentTemplateService();
  const initial = await fixture.listCategories("p1");
  assert.equal(initial.length, 5);
  assert.equal(initial[0]?.categoryId, "prd");

  await assert.rejects(
    () => fixture.createCategory("p1", { name: "PRD" }),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError &&
      err.code === "TEMPLATE_CATEGORY_NAME_CONFLICT",
  );
  await assert.rejects(
    () => fixture.updateCategory("p1", "prd", { name: "New" }, '"etag"'),
    (err: unknown) =>
      err instanceof DocumentTemplateServiceError &&
      err.code === "BUILTIN_TEMPLATE_CATEGORY_READ_ONLY",
  );

  const createdCat = await fixture.createCategory("p1", { name: "设计评审" });
  assert.equal(createdCat.value.source, "project");
  const renamed = await fixture.updateCategory(
    "p1",
    createdCat.value.categoryId,
    { name: "架构评审" },
    createdCat.etag,
  );
  assert.equal(renamed.value.name, "架构评审");

  const tpl = await fixture.createTemplate("p1", {
    name: "评审单模板",
    category: createdCat.value.categoryId,
    locale: "zh-CN",
    body: { schema: "kdoc", version: 1, type: "document", content: [] },
  });
  assert.equal(tpl.value.categoryName, "架构评审");
  assert.equal(
    resolveTemplateCategoryLabel(tpl.value, [renamed.value]),
    "架构评审",
  );
  assert.equal(
    buildTemplateCategoryOptions([renamed.value])[0]?.label,
    "架构评审",
  );

  await fixture.deleteCategory("p1", createdCat.value.categoryId, renamed.etag);
  const afterDel = await fixture.getTemplate("p1", tpl.value.templateId);
  assert.equal(afterDel.value.category, "custom");
  assert.equal(afterDel.value.categoryName, "自定义");
});
