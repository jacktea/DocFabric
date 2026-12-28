import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import {
  checkOpenAPI,
  loadOpenAPI,
  compileAPI,
  checkCases,
  repoRoot,
} from "./openapi-contract.mjs";

const matrix = () =>
  JSON.parse(
    readFileSync(resolve(repoRoot, "api/fixtures/cases.json"), "utf8"),
  );

test("real OpenAPI validator, local KDoc reference and all 403 request/response cases", async () => {
  const report = await checkOpenAPI();
  // P4-T005 adds the anonymous searchSite operation and its cases.
  // P5-T003 adds the additive read-only Faq variants summary cases.
  // P5-T004 adds FAQ category source, FAQ resolution/summary and FAQ Audience cases.
  // P6-T001 adds seven API definition operations and fourteen valid exchanges.
  // P6-T002 adds preflight/import operations with four valid exchanges.
  // P6-T003 adds the management reads; P6-T004 adds the contract read and two cases.
  // P7-T001 adds six Team/Project-member operations plus owner metadata.
  // P7-T003 adds the Organization identity provider plus login/session ops.
  // P7-T004 adds private-reader 401/403 cases without new operations.
  // P7-T005 adds the restricted reader search 401/403 cases.
  // P7-T002 adds five member/permission-explanation operations and eleven exchanges.
  // P7-T007 adds one restricted RollbackPolicy comparison response case.
  // P7-T008/P7-T009 add nine local-account/session/member/token operations.
  // P2-T039 adds six Asset-folder/move operations, their read, and 23 cases.
  // P2-T040 adds two strict adminMedia request cases and one invalid mode.
  // P8-T001 adds Document governance get/replace operations and eight cases.
  // P8-T002 adds Document/Publication health reads and eight cases (two invalid).
  // P8-T003 adds the project governance dashboard read and five cases (two invalid).
  // P8-T004 adds three reader analytics operations and ten cases (three invalid).
  // P8-T005 adds an authenticated Analytics read with a nullable report and rates.
  // P3-T015 adds five Publication diagnostic cases, including two rejections.
  // P3-T019 cross-site target selection read was retired in P3-T032.
  // P2-T050 adds the Space owner candidate read and eleven Space contract cases.
  // P7-T010 adds two Organization profile operations and eleven cases.
  // 2026-11-19 adds the username login request and a short-password rejection.
  // 2026-11-19 adds mode-only valid/invalid PermissionUpdate cases (0.71.0).
  // P3-T020 adds the 0.72.0 SiteRuntime/entrypoint/slug/resolve surface.
  // P3-T026 adds the 0.73.0 same-Site entrypoint restore plus three cases.
  // P3-T027 adds the 0.74.0 terminal entrypoint release plus three cases.
  // P3-T037 (0.78.0) makes page-with-children valid; the case count is stable
  // while one rejection becomes a valid nested-page tree.
  // P2-T074 (0.79.0) retires multi-parent Collections & PATCH /documents/{documentId}
  // and adds unified Space tree, duplicateDocument, and createDocumentVariant.
  // P2-T080 (0.80.0) retires ProjectVersion endpoints, schemas, fields, and
  // version_excluded/version_mismatch diagnostics.
  // P3-T038 (0.81.0) additively extends ThemePreset, SiteTheme, ReplaceSiteTheme,
  // SiteThemeResolution, and SiteThemeResolutionV2 with SiteAppearance & darkTokens.
  // P9-T001 (0.82.0) additively introduces Phase 9 AI foundation operations and schemas.
  // P9-T003 (0.83.0) adds AI authoring SSE stream and variant translation/apply contracts.
  // P2-T086 (0.84.0) adds content two-stage deletion, trash, preflight, and FAQ variant contracts.
  // P9-T008 (0.85.0) adds hybrid search searchMode/anchors, AiAskRequest/AiCitation, and askProjectAi/askPublicSiteAi.
  // 0.86.0 adds deleteSitePublication, deletePublicationBuild, and deletePublicationRollback.
  // 0.88.0 (P2-T103) adds the seven document export / transfer job operations;
  // 0.89.0 (P2-T109) adds the four stage-2 import operations.
  // 0.90.0 adds deleteTransferJob (one terminal record + its stored artifact).
  // 0.91.0 adds findMissingMermaidRenders and putMermaidRenderCache.
  // 0.92.0 (P2-T115) adds the 12 Document annotation, @mention and inbox operations.
  // 0.93.0 (P9-T011) adds four Phase 9 stage 2 cross-entity generation operations.
  // 0.94.0 adds Space EPUB export (`epub` / `export_space_epub`), Space coverImageAssetId, and EpubOptions / CoverImageMode.
  // 0.95.0 (P2-T122) adds five Drawings operations and closed schema/svg/size problem codes.
  // 0.96.0 (P3-T044) adds six Site distribution/redirect operations and RuntimeEntrypointResolution extensions.
  // 0.97.0 (P3-T050) maintains 272 operations and additively adds ApiTokenAccessScope / accessScope / mcpEnabled.
  // 0.98.0 (P3-T064) adds the 18 outbound-webhook, delivery and SMTP operations.
  // 0.99.0 (P8-T013) adds getProjectCounts and getOrganizationCounts plus list totals, filters, entity counts, and conditional headers.
  // 0.100.0 (P8-T015) adds conditional GETs: no operation, schema or status of its own beyond 304 answers.
  // 0.103.0 (ADR-075) adds executeApiDefinitionTryIt and ApiTryIt* schemas (admin-only Try-It proxy).
  // 0.104.0 (P3-T077/ADR-076) adds listCliDownloads and downloadCliBuild (bundled CLI builds).
  // 0.105.0 (P2-T152/ADR-078) adds previewProjectSpaceImport and commitProjectSpaceImport plus native_package extensions.
  // 0.105.0 additive follow-up adds space delete-preflight/delete and space single-file DOCX export.
  // 0.106.0 (P2-T158) adds 14 editorial productivity operations, 28 valid and 2 invalid cases.
  // 0.106.0 follow-up adds 5 document template category operations, 10 valid and 1 invalid case.
  // 0.107.0 (P8-T035) adds 12 observability/audit/DLQ/webhook-replay operations and 24 valid cases.
  // 0.108.0 adds purgeOrganizationApiToken (revoked-record deletion) and 2 valid cases.
  // 0.109.0 (P2-T170) adds uploadSpaceFile, updateFileDocument, getDocumentFileContent and 11 valid + 1 invalid cases.
  // P2-T171 adds previewKind/previewDowngraded, disposition=inline|attachment, and 1 inline PDF response case.
  // 0.110.0: P2-T172 adds 6 file version/editorial operations (14 valid + 1 invalid),
  // P2-T173 adds 10 standalone board operations (20 valid + 1 invalid).
  assert.equal(report.operations, 350);
  assert.equal(report.cases, 1098);
  assert.equal(
    report.results.filter((/** @type {any} */ r) => r.verdict === "invalid")
      .length,
    276,
  );
});

test("0.97.0 keeps 272 operations and backward-compatibly extends ApiTokenAccessScope, accessScope, and mcpEnabled", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  assert.deepEqual(api.components.schemas.ApiTokenAccessScope?.enum, [
    "read_only",
    "read_write",
  ]);
  const apiToken = api.components.schemas.OrganizationApiToken;
  assert.ok(apiToken.required.includes("accessScope"));
  assert.equal(
    apiToken.properties.accessScope.$ref,
    "#/components/schemas/ApiTokenAccessScope",
  );
  const createToken = api.components.schemas.CreateOrganizationApiToken;
  assert.ok(!createToken.required.includes("accessScope"));
  assert.equal(
    createToken.properties.accessScope.$ref,
    "#/components/schemas/ApiTokenAccessScope",
  );
  for (const name of [
    "SiteDistributionSettings",
    "ReplaceSiteDistributionSettings",
    "RuntimeSiteDistribution",
  ]) {
    const schema = api.components.schemas[name];
    assert.ok(
      schema.required.includes("mcpEnabled"),
      `${name} missing required mcpEnabled`,
    );
    assert.equal(schema.properties.mcpEnabled?.type, "boolean");
  }
});

test("0.98.0 additively defines the 18 outbound-webhook, delivery and SMTP operations", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  // Every new operation keeps its exact path, method and declared status set:
  // a status may not appear or disappear silently, because each declared >=400
  // answer owns one protocol fixture.
  const webhookOperations =
    /** @type {[string, string, string, string[]][]} */ ([
      [
        "listOrganizationWebhookSubscriptions",
        "/organizations/{organizationId}/webhook-subscriptions",
        "get",
        ["200", "400", "401", "403", "404"],
      ],
      [
        "createOrganizationWebhookSubscription",
        "/organizations/{organizationId}/webhook-subscriptions",
        "post",
        ["201", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "getOrganizationWebhookSubscription",
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        "get",
        ["200", "304", "401", "403", "404"],
      ],
      [
        "updateOrganizationWebhookSubscription",
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        "patch",
        ["200", "400", "401", "403", "404", "409", "412", "422", "428"],
      ],
      [
        "deleteOrganizationWebhookSubscription",
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}",
        "delete",
        ["204", "401", "403", "404", "409", "422"],
      ],
      [
        "rotateOrganizationWebhookSecret",
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
        "post",
        ["200", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "testOrganizationWebhookSubscription",
        "/organizations/{organizationId}/webhook-subscriptions/{subscriptionId}/tests",
        "post",
        ["202", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "listOrganizationWebhookDeliveries",
        "/organizations/{organizationId}/webhook-deliveries",
        "get",
        ["200", "400", "401", "403", "404"],
      ],
      [
        "getOrganizationNotificationSmtpSettings",
        "/organizations/{organizationId}/notification-smtp-settings",
        "get",
        ["200", "304", "401", "403", "404"],
      ],
      [
        "updateOrganizationNotificationSmtpSettings",
        "/organizations/{organizationId}/notification-smtp-settings",
        "put",
        ["200", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "listProjectWebhookSubscriptions",
        "/projects/{projectId}/webhook-subscriptions",
        "get",
        ["200", "400", "401", "403", "404"],
      ],
      [
        "createProjectWebhookSubscription",
        "/projects/{projectId}/webhook-subscriptions",
        "post",
        ["201", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "getProjectWebhookSubscription",
        "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
        "get",
        ["200", "304", "401", "403", "404"],
      ],
      [
        "updateProjectWebhookSubscription",
        "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
        "patch",
        ["200", "400", "401", "403", "404", "409", "412", "422", "428"],
      ],
      [
        "deleteProjectWebhookSubscription",
        "/projects/{projectId}/webhook-subscriptions/{subscriptionId}",
        "delete",
        ["204", "401", "403", "404", "409", "422"],
      ],
      [
        "rotateProjectWebhookSecret",
        "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/secret-rotations",
        "post",
        ["200", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "testProjectWebhookSubscription",
        "/projects/{projectId}/webhook-subscriptions/{subscriptionId}/tests",
        "post",
        ["202", "400", "401", "403", "404", "409", "422"],
      ],
      [
        "listProjectWebhookDeliveries",
        "/projects/{projectId}/webhook-deliveries",
        "get",
        ["200", "400", "401", "403", "404"],
      ],
    ]);
  for (const [operationId, path, method, statuses] of webhookOperations) {
    const operation = api.paths[path]?.[method];
    assert.ok(operation, `missing ${method} ${path}`);
    assert.equal(operation.operationId, operationId);
    assert.deepEqual(
      Object.keys(operation.responses).sort(),
      statuses.slice().sort(),
    );
  }
  assert.deepEqual(api.components.schemas.WebhookSubscriptionChannel.enum, [
    "webhook",
    "feishu",
    "wecom",
    "dingtalk",
    "slack",
    "smtp",
  ]);
  assert.deepEqual(api.components.schemas.WebhookBusinessEventKind.enum, [
    "revision.submitted",
    "revision.returned",
    "revision.approved",
    "annotation.mentioned",
    "site.activated",
    "site.build_failed",
    "document.expiring",
    "document.expired",
  ]);
  assert.deepEqual(api.components.schemas.WebhookDeliveryState.enum, [
    "pending",
    "succeeded",
    "dead",
  ]);
  // A delivery record also carries the synthetic kind of POST .../tests, which
  // stays outside the filterable business kinds above.
  assert.deepEqual(api.components.schemas.WebhookDeliveryEventKind.enum, [
    ...api.components.schemas.WebhookBusinessEventKind.enum,
    "subscription.test",
  ]);
  assert.deepEqual(api.components.schemas.NotificationSmtpSecurity.enum, [
    "starttls",
    "tls",
    "none",
  ]);
  assert.deepEqual(api.components.schemas.WebhookEventFilters.required, [
    "business",
    "raw",
  ]);
  assert.equal(
    api.components.schemas.WebhookEventFilters.properties.business.minItems,
    0,
  );
  assert.equal(
    api.components.schemas.WebhookEventFilters.properties.business.uniqueItems,
    true,
  );
  // A stored secret is never readable: the subscription exposes the mask only,
  // and the plaintext exists solely in the create/rotate responses.
  const subscription = api.components.schemas.WebhookSubscription;
  assert.equal(subscription.properties.secret, undefined);
  assert.ok(Array.isArray(subscription.properties.secretPrefix.anyOf));
  assert.equal(subscription.properties.hasSecret.type, "boolean");
  for (const field of [
    "subscriptionId",
    "organizationId",
    "name",
    "channel",
    "eventFilters",
    "enabled",
    "hasSecret",
    "metadataVersion",
    "createdByUserId",
    "createdAt",
    "updatedAt",
  ])
    assert.ok(
      subscription.required.includes(field),
      `missing required ${field}`,
    );
  assert.deepEqual(api.components.schemas.WebhookSubscriptionCreated.required, [
    "subscription",
  ]);
  assert.ok(
    api.components.schemas.WebhookSubscriptionSecret.required.includes(
      "secret",
    ),
  );
  const smtp = api.components.schemas.NotificationSmtpSettings;
  const smtpUpdate =
    api.components.schemas.NotificationSmtpSettingsUpdateRequest;
  assert.equal(smtp.properties.password, undefined);
  assert.equal(smtp.properties.hasPassword.type, "boolean");
  assert.ok(!smtpUpdate.required.includes("password"));
  assert.ok(smtpUpdate.properties.password);
  assert.deepEqual(api.components.schemas.WebhookTestDelivery.required, [
    "deliveryId",
    "state",
  ]);
  const delivery = api.components.schemas.WebhookDelivery;
  assert.equal(delivery.properties.isTest.type, "boolean");
  assert.equal(delivery.properties.payload, undefined);
});

test("0.96.0 additively defines Site distribution settings, redirects, and RuntimeEntrypointResolution extensions", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "SiteDistributionSettings",
    "ReplaceSiteDistributionSettings",
    "SiteRedirectStatusCode",
    "SiteRedirect",
    "SiteRedirectList",
    "CreateSiteRedirect",
    "UpdateSiteRedirect",
    "RuntimeSiteDistribution",
    "RuntimeRedirectDirective",
    "SiteRedirectConflictProblem",
    "SiteRedirectCycleProblem",
    "SiteRedirectLimitExceededProblem",
    "SiteRedirectCreateConflictProblem",
    "SiteRedirectUpdateConflictProblem",
    "SiteRedirectRejectedProblem",
    "SiteRedirectUpdateRejectedProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(
    api.components.schemas.SiteRedirectStatusCode.enum,
    [301, 302, 307, 308],
  );
  const resProps =
    api.components.schemas.RuntimeEntrypointResolution.properties;
  const resReq = api.components.schemas.RuntimeEntrypointResolution.required;
  assert.ok(resProps.distribution);
  assert.ok(resProps.redirect);
  assert.ok(!resReq.includes("distribution"));
  assert.ok(!resReq.includes("redirect"));
  assert.equal(
    api.paths["/sites/{siteId}/distribution-settings"]?.get?.operationId,
    "getSiteDistributionSettings",
  );
  assert.equal(
    api.paths["/sites/{siteId}/distribution-settings"]?.put?.operationId,
    "replaceSiteDistributionSettings",
  );
  assert.equal(
    api.paths["/sites/{siteId}/redirects"]?.get?.operationId,
    "listSiteRedirects",
  );
  assert.equal(
    api.paths["/sites/{siteId}/redirects"]?.post?.operationId,
    "createSiteRedirect",
  );
  assert.equal(
    api.paths["/sites/{siteId}/redirects/{redirectId}"]?.patch?.operationId,
    "updateSiteRedirect",
  );
  assert.equal(
    api.paths["/sites/{siteId}/redirects/{redirectId}"]?.delete?.operationId,
    "deleteSiteRedirect",
  );
});

test("0.95.0 additively defines Drawing Board contracts and safety problems", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "CreateProjectDrawingRequest",
    "CreateDrawingRevisionRequest",
    "DrawingRevision",
    "DrawingRevisionSchema",
    "DrawingSchemaInvalidProblem",
    "DrawingSvgUnsafeProblem",
    "DrawingPayloadTooLargeProblem",
    "DrawingWriteConflictProblem",
    "DrawingRejectedProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.equal(
    api.paths["/projects/{projectId}/drawings"]?.post?.operationId,
    "createProjectDrawing",
  );
  assert.equal(
    api.paths["/projects/{projectId}/drawings/{drawingId}/revisions"]?.post
      ?.operationId,
    "createDrawingRevision",
  );
  assert.equal(
    api.paths["/projects/{projectId}/drawings/{drawingId}/revisions/{version}"]
      ?.get?.operationId,
    "getDrawingRevision",
  );
  assert.equal(
    api.paths[
      "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg"
    ]?.get?.operationId,
    "getDrawingRevisionSvg",
  );
  assert.equal(
    api.paths[
      "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/schema"
    ]?.get?.operationId,
    "getDrawingRevisionSchema",
  );
  const svgHeaders =
    api.paths[
      "/projects/{projectId}/drawings/{drawingId}/revisions/{version}/svg"
    ].get.responses["200"].headers;
  assert.ok(svgHeaders["Cache-Control"]);
  assert.ok(svgHeaders["X-Content-Type-Options"]);
  assert.ok(svgHeaders["Content-Security-Policy"]);
});

test("0.92.0 additively defines Document annotation and inbox contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "DocumentAnnotationThreadStatus",
    "DocumentAnnotationThreadStatusFilter",
    "DocumentAnnotationAnchorKind",
    "DocumentAnnotationTextRangeAnchor",
    "DocumentAnnotationBlockAnchor",
    "DocumentAnnotationAnchor",
    "DocumentAnnotationAnchorContext",
    "DocumentAnnotationThread",
    "DocumentAnnotationThreadList",
    "DocumentAnnotationComment",
    "DocumentAnnotationMentionCandidate",
    "DocumentAnnotationMentionCandidateList",
    "AnnotationInboxScope",
    "AnnotationInboxItem",
    "AnnotationInboxList",
    "MarkProjectAnnotationInboxReadRequest",
    "MarkProjectAnnotationInboxReadResponse",
    "AnnotationRootCommentUndeletableProblem",
    "AnnotationMentionForbiddenProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.DocumentAnnotationAnchorKind.enum, [
    "text_range",
    "block",
  ]);
  assert.equal(api.components.schemas.DocumentAnnotationAnchor.oneOf.length, 2);
  assert.deepEqual(
    api.components.schemas.DocumentAnnotationTextRangeAnchor.properties.kind
      .enum,
    ["text_range"],
  );
  assert.deepEqual(
    api.components.schemas.DocumentAnnotationBlockAnchor.properties.kind.enum,
    ["block"],
  );
  assert.ok(api.paths["/documents/{documentId}/annotation-threads"].get);
  assert.ok(api.paths["/documents/{documentId}/annotation-threads"].post);
  assert.ok(
    api.paths["/documents/{documentId}/annotation-threads/{threadId}"].get,
  );
  assert.ok(
    api.paths["/documents/{documentId}/annotation-threads/{threadId}"].delete,
  );
  assert.ok(
    api.paths["/documents/{documentId}/annotation-threads/{threadId}/comments"]
      .post,
  );
  assert.ok(
    api.paths[
      "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}"
    ].patch,
  );
  assert.ok(
    api.paths[
      "/documents/{documentId}/annotation-threads/{threadId}/comments/{commentId}"
    ].delete,
  );
  assert.ok(
    api.paths["/documents/{documentId}/annotation-threads/{threadId}/resolve"]
      .post,
  );
  assert.ok(
    api.paths["/documents/{documentId}/annotation-threads/{threadId}/reopen"]
      .post,
  );
  assert.ok(
    api.paths["/documents/{documentId}/annotation-mention-candidates"].get,
  );
  assert.ok(api.paths["/projects/{projectId}/annotations/inbox"].get);
  assert.ok(
    api.paths["/projects/{projectId}/annotations/inbox/mark-read"].post,
  );
});

test("0.93.0 additively defines Phase 9 stage 2 cross-entity generation contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "GenerateFaqDraftsRequest",
    "CommitAiFaqDraftItem",
    "CommitAiFaqDraftsRequest",
    "CommitAiFaqDraftResultItem",
    "CommitAiFaqDraftsResult",
    "GenerateApiGuideRequest",
    "CommitAiApiGuideRequest",
    "CommitAiApiGuideResult",
    "AiSourceScopeInvalidProblem",
    "AiJobAlreadyAppliedProblem",
  ]) {
    const schema = api.components.schemas[name];
    assert.ok(schema, `missing 0.93.0 schema ${name}`);
    assert.equal(
      schema.additionalProperties,
      false,
      `${name} must stay closed`,
    );
  }
  assert.equal(api.components.schemas.AiGeneratedDocumentTitle.type, "string");
  assert.equal(api.components.schemas.AiGeneratedDocumentTitle.maxLength, 200);
  assert.equal(
    api.components.schemas.AiSourceScopeInvalidProblem.properties.code.const,
    "AI_SOURCE_SCOPE_INVALID",
  );
  assert.equal(
    api.components.schemas.AiSourceScopeInvalidProblem.properties.status.const,
    422,
  );
  assert.equal(
    api.components.schemas.AiJobAlreadyAppliedProblem.properties.code.const,
    "AI_JOB_ALREADY_APPLIED",
  );
  assert.equal(
    api.components.schemas.AiJobAlreadyAppliedProblem.properties.status.const,
    409,
  );
  assert.ok(api.paths["/projects/{projectId}/ai/generate-faq-drafts"].post);
  assert.ok(api.paths["/ai/jobs/{jobId}/commit-faq-drafts"].post);
  assert.ok(
    api.paths[
      "/api-definitions/{apiDefinitionId}/revisions/{revision}/ai/generate-guide"
    ].post,
  );
  assert.ok(api.paths["/ai/jobs/{jobId}/commit-api-guide"].post);
});

test("0.88.0 additively defines document export and transfer job contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "DocumentExportRequest",
    "DocumentExportFormat",
    "DocumentExportSource",
    "DocumentPdfExportRequest",
    "SpaceExportRequest",
    "SpaceExportFormat",
    "SpaceContentMode",
    "PdfOptions",
    "PdfPaperSize",
    "PdfTemplate",
    "TransferJob",
    "TransferJobList",
    "TransferJobArtifact",
    "TransferJobDirection",
    "TransferJobType",
    "TransferJobStatus",
    "ExportWarning",
    "ExportWarningCode",
    "ExportEmptyScopeProblem",
    "ExportRendererUnavailableProblem",
    "TransferArtifactExpiredProblem",
    "TransferArtifactUnavailableProblem",
    "TransferJobConflictProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.TransferJobType.enum, [
    "export_document_pdf",
    "export_space_pdf",
    "export_space_docx",
    "export_space_docx_zip",
    "export_space_markdown_zip",
    "export_space_epub",
    "export_space_native",
    "import_markdown_zip",
    "import_space_native",
    "import_new_space_native",
  ]);
  assert.deepEqual(api.components.schemas.TransferJobStatus.enum, [
    "pending_confirm",
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
    "expired",
  ]);
  assert.deepEqual(api.components.schemas.SpaceExportFormat.enum, [
    "pdf",
    "docx",
    "docx_zip",
    "markdown_zip",
    "epub",
    "native_package",
  ]);
  assert.ok(api.paths["/spaces/{spaceId}/delete-preflight"].get);
  assert.ok(api.paths["/spaces/{spaceId}"].delete);
  for (const name of [
    "SpaceDeletePreflight",
    "DeleteSpaceRequest",
    "DeleteSpaceResult",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.ok(
    api.components.schemas.SiteDeletionBindingKind.enum.includes(
      "site_source_space",
    ),
  );
  const exportOperation = api.paths["/documents/{documentId}/export"].post;
  assert.deepEqual(
    Object.keys(exportOperation.responses["200"].content).sort(),
    [
      "application/vnd.docfabric.package+zip",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "application/zip",
      "text/markdown",
    ],
  );
  assert.ok(exportOperation.responses["200"].headers["Content-Disposition"]);
  assert.ok(
    exportOperation.responses["200"].headers["X-DocFabric-Export-Warnings"],
  );
  assert.ok(api.paths["/documents/{documentId}/export-jobs"].post);
  assert.ok(api.paths["/spaces/{spaceId}/export-jobs"].post);
  assert.ok(api.paths["/projects/{projectId}/transfer-jobs"].get);
  assert.ok(api.paths["/transfer-jobs/{jobId}"].get);
  assert.ok(api.paths["/transfer-jobs/{jobId}/cancel"].post);
  assert.ok(api.paths["/transfer-jobs/{jobId}/artifact"].get);
  // Additive PdfOptions fields (templates, cover image, cover footer, per-document page break, accent color).
  assert.deepEqual(api.components.schemas.PdfTemplate.enum, [
    "technical_handbook",
    "executive_report",
    "compact_print",
  ]);
  const validate = compileAPI(api).validateOperation;
  assert.equal(
    validate("createSpaceExportJob", "request", {
      path: { spaceId: "space-1" },
      headers: { "idempotency-key": "test-pdf-options-0001" },
      body: {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: {
          template: "executive_report",
          paperSize: "A4",
          includeCover: true,
          coverLogoAssetId: "asset-logo-1",
          coverImageAssetId: "asset-cover-1",
          coverFooterText: "© 2026 AirEdge",
          pageBreakPerDocument: true,
          accentColor: "#0F766E",
        },
      },
    }).valid,
    true,
  );
  assert.equal(
    validate("createSpaceExportJob", "request", {
      path: { spaceId: "space-1" },
      headers: { "idempotency-key": "test-pdf-options-0002" },
      body: {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: { template: "unknown_tpl" },
      },
    }).valid,
    false,
  );
  assert.equal(
    validate("createSpaceExportJob", "request", {
      path: { spaceId: "space-1" },
      headers: { "idempotency-key": "test-pdf-options-0003" },
      body: {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: { accentColor: "red" },
      },
    }).valid,
    false,
  );
  // The stage-2 import contract belongs to 0.89.0 (asserted in its own test).
});

test("0.89.0 freezes the four stage-2 import operations and their closed vocabularies", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const [operationId, path, method] of [
    ["previewSpaceImport", "/spaces/{spaceId}/import/preview", "post"],
    ["commitSpaceImport", "/spaces/{spaceId}/import/commit", "post"],
    ["previewDocumentImport", "/documents/{documentId}/import/preview", "post"],
    ["applyDocumentImport", "/documents/{documentId}/import/apply", "post"],
  ]) {
    const operation = api.paths[path]?.[method];
    assert.ok(operation, `missing ${path}`);
    assert.equal(operation.operationId, operationId);
    assert.ok(operation.requestBody.content["multipart/form-data"]);
  }
  for (const name of [
    "SpaceImportPreviewRequest",
    "SingleDocumentImportPreview",
    "ArchiveImportPreview",
    "SpaceImportPreview",
    "ImportTreeNode",
    "ImportImageRef",
    "ImportLinkStats",
    "ImportWarning",
    "ImportBlockingError",
    "SpaceImportCommitRequest",
    "ImportedDocument",
    "DocumentImportPreviewRequest",
    "DocumentImportPreview",
    "DocumentImportApplyRequest",
    "DocumentImportApplyResult",
    "ImportJobResult",
    "ImportUnsupportedFormatProblem",
    "ImportArchiveUnsafeProblem",
    "ImportTreeDepthExceededProblem",
    "ImportPreviewExpiredProblem",
    "ImportPayloadTooLargeProblem",
    "ImportCommitProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.ImportWarningCode.enum, [
    "html_stripped",
    "front_matter_removed",
    "style_ignored",
    "comment_removed",
    "tracked_changes_flattened",
    "text_box_flattened",
    "header_footer_ignored",
    "macro_ignored",
    "math_degraded",
    "table_merged_cells_flattened",
    "image_unavailable",
    "image_deduplicated",
    "external_image_skipped",
    "external_image_fetch_failed",
    "link_target_unresolved",
    "link_target_outside_archive",
    "path_normalized",
    "system_file_ignored",
    "empty_folder_skipped",
    "dangling_document_link_flattened",
    "unresolved_document_ref",
    "unresolved_api_ref",
    "unresolved_mention",
    "unresolved_owner_cleared",
    "slug_disambiguated",
    "snippet_inline_expanded",
  ]);
  assert.deepEqual(api.components.schemas.ImportBlockingCode.enum, [
    "IMPORT_UNSUPPORTED_FORMAT",
    "IMPORT_ARCHIVE_UNSAFE",
    "IMPORT_TREE_DEPTH_EXCEEDED",
    "IMPORT_PREVIEW_EXPIRED",
    "IMPORT_PAYLOAD_TOO_LARGE",
    "PACKAGE_INTEGRITY_FAILED",
    "INVALID_PACKAGE_STRUCTURE",
    "UNSUPPORTED_PACKAGE_VERSION",
    "INVALID_PACKAGE_KIND",
    "TRANSFER_LIMIT_EXCEEDED",
    "SNIPPET_APPROVAL_FORBIDDEN",
  ]);
  // `math_degraded` and `image_unavailable` exist in both vocabularies, so the
  // two Go enums must never share generated constants.
  assert.equal(
    api.components.schemas.ExportWarningCode.enum[6],
    "math_degraded",
  );
  assert.ok(
    api.components.schemas.ImportWarningCode["x-enum-varnames"].includes(
      "ImportWarningMathDegraded",
    ),
  );
  // A commit answers one of exactly two success shapes.
  const commit = api.paths["/spaces/{spaceId}/import/commit"].post;
  assert.deepEqual(
    Object.keys(commit.responses).filter((status) => Number(status) < 400),
    ["201", "202"],
  );
  assert.equal(
    api.paths["/spaces/{spaceId}/import/commit"].post.responses["410"].$ref,
    "#/components/responses/ImportPreviewExpired",
  );
  assert.deepEqual(
    Object.keys(api.components.responses.ImportPreviewExpired.content),
    ["application/problem+json"],
  );
  const apply = api.paths["/documents/{documentId}/import/apply"].post;
  assert.ok(
    apply.parameters.some(
      (/** @type {any} */ p) =>
        p.$ref === "#/components/parameters/IfMatch" ||
        (p.name === "If-Match" && p.required === true),
    ),
  );
  // The archive preview keeps a blocking archive uncommittable: no staging id.
  const archive = api.components.schemas.ArchiveImportPreview;
  assert.ok(archive.allOf?.length);
  assert.equal(
    api.components.schemas.TransferJob.properties.importResult.anyOf[0].$ref,
    "#/components/schemas/ImportJobResult",
  );
});

test("0.90.0 freezes deleteTransferJob and the not-deletable conflict problem", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  const operation = api.paths["/transfer-jobs/{jobId}"]?.delete;
  assert.ok(operation, "missing DELETE /transfer-jobs/{jobId}");
  assert.equal(operation.operationId, "deleteTransferJob");
  assert.equal(operation.tags[0], "Transfers");
  // Exactly one success answer: the record is gone, no body.
  assert.deepEqual(
    Object.keys(operation.responses).filter((status) => Number(status) < 400),
    ["204"],
  );
  assert.ok(!operation.responses["204"].content, "204 must declare no body");
  assert.deepEqual(Object.keys(operation.responses).sort(), [
    "204",
    "400",
    "401",
    "403",
    "404",
    "409",
    "422",
    "503",
  ]);
  assert.equal(
    operation.responses["503"].$ref,
    "#/components/responses/StorageUnavailable",
  );
  assert.equal(
    operation.responses["409"].$ref,
    "#/components/responses/TransferJobConflict",
  );
  // The shared conflict problem grows the closed deletion answer.
  const conflict = api.components.schemas.TransferJobConflictProblem;
  assert.deepEqual(
    conflict.oneOf.map((/** @type {any} */ s) => s.$ref),
    [
      "#/components/schemas/ArchivedProblem",
      "#/components/schemas/TransferJobNotCancellableProblem",
      "#/components/schemas/TransferJobNotDeletableProblem",
    ],
  );
  const notDeletable = api.components.schemas.TransferJobNotDeletableProblem;
  assert.equal(
    notDeletable.properties.type.const,
    "urn:docfabric:problem:transfer-job-not-deletable",
  );
  assert.equal(
    notDeletable.properties.code.const,
    "TRANSFER_JOB_NOT_DELETABLE",
  );
  assert.equal(notDeletable.properties.status.const, 409);
  // GET stays untouched on the same path item.
  assert.equal(
    api.paths["/transfer-jobs/{jobId}"].get.operationId,
    "getTransferJob",
  );
});

test("0.87.0 additively defines importAssetFromUrl and ImportAssetFromUrl schema", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  assert.ok(api.components.schemas.ImportAssetFromUrl);
  assert.ok(api.paths["/projects/{projectId}/assets/import-url"]?.post);
  assert.equal(
    api.paths["/projects/{projectId}/assets/import-url"].post.operationId,
    "importAssetFromUrl",
  );
});

test("0.85.0 additively defines hybrid search and Grounded RAG ask schemas", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "SearchMode",
    "AiAskHistoryRole",
    "AiAskHistoryTurn",
    "AiAskRequest",
    "AiCitation",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.SearchMode.enum, [
    "hybrid",
    "keyword_fallback",
  ]);
  for (const searchSchema of ["ProjectSearchResult", "SiteSearchResult"]) {
    assert.ok(
      api.components.schemas[searchSchema].properties.searchMode,
      `${searchSchema} missing searchMode`,
    );
  }
  for (const hitSchema of ["ProjectSearchHit", "SiteSearchHit"]) {
    assert.ok(
      api.components.schemas[hitSchema].properties.blockId,
      `${hitSchema} missing blockId`,
    );
    assert.ok(
      api.components.schemas[hitSchema].properties.headingPath,
      `${hitSchema} missing headingPath`,
    );
  }
  assert.ok(api.paths["/projects/{projectId}/ai/ask"]?.post);
  assert.ok(
    api.paths["/projects/{projectId}/ai/ask"].post.responses["200"]?.content?.[
      "text/event-stream"
    ],
  );
  assert.ok(api.paths["/public/sites/{siteId}/ai/ask"]?.post);
  assert.ok(
    api.paths["/public/sites/{siteId}/ai/ask"].post.responses["200"]?.content?.[
      "text/event-stream"
    ],
  );
});

test("0.84.0 defines content two-stage deletion, preflight, trash, and FAQ variant contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "LastActiveVariantProblem",
    "NotInTrashProblem",
    "AlreadyInTrashProblem",
    "ChildrenDeletionStrategy",
    "SiteDeletionBindingKind",
    "SiteDeletionBinding",
    "ConfirmTrashActionRequest",
    "DeletedDocumentVariantSummary",
    "DeletedFaqVariantSummary",
    "DocumentDeletePreflight",
    "DeleteDocumentRequest",
    "DeleteDocumentResult",
    "RestoreDocumentRequest",
    "TrashedDocumentItem",
    "TrashedDocumentVariantItem",
    "SpaceTrashList",
    "EmptySpaceTrashResult",
    "CreateFaqVariant",
    "DeleteFaqResult",
    "TrashedFaqItem",
    "TrashedFaqVariantItem",
    "ProjectFaqTrashList",
    "EmptyProjectFaqTrashResult",
    "ApiDefinitionDeletePreflight",
    "DeleteApiDefinitionRequest",
    "DeleteApiDefinitionResult",
    "TrashedApiDefinitionItem",
    "ProjectApiDefinitionTrashList",
    "EmptyProjectApiDefinitionTrashResult",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.ok(api.paths["/spaces/{spaceId}/trash"]?.get);
  assert.ok(api.paths["/spaces/{spaceId}/trash/empty"]?.post);
  assert.ok(api.paths["/documents/{documentId}"]?.delete);
  assert.ok(api.paths["/documents/{documentId}/delete-preflight"]?.get);
  assert.ok(api.paths["/documents/{documentId}/restore"]?.post);
  assert.ok(api.paths["/documents/{documentId}/purge"]?.delete);
  assert.ok(api.paths["/documents/{documentId}/variants/{locale}"]?.delete);
  assert.ok(api.paths["/projects/{projectId}/faqs/trash"]?.get);
  assert.ok(api.paths["/faqs/{faqId}"]?.delete);
  assert.ok(api.paths["/faqs/{faqId}/variants"]?.post);
  assert.ok(api.paths["/projects/{projectId}/api-definitions/trash"]?.get);
  assert.ok(api.paths["/api-definitions/{apiDefinitionId}"]?.delete);
  assert.ok(
    api.paths["/api-definitions/{apiDefinitionId}/delete-preflight"]?.get,
  );
  assert.ok(api.paths["/api-definitions/{apiDefinitionId}/restore"]?.post);
  assert.ok(api.paths["/api-definitions/{apiDefinitionId}/purge"]?.delete);
});

test("0.83.0 additively defines AI authoring SSE stream and variant translation/apply schemas", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "AiAuthoringTargetType",
    "AiAuthoringAction",
    "AiAuthoringTone",
    "AiAuthoringStreamRequest",
    "AiVariantTranslationBasis",
    "TranslateDocumentVariantRequest",
    "AiVariantTranslationPreview",
    "ApplyAiJobRequest",
    "AiRateLimitedProblem",
    "AiUnavailableProblem",
    "AiJobNotApplicableProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.AiAuthoringTargetType.enum, [
    "document",
    "faq",
  ]);
  assert.deepEqual(api.components.schemas.AiAuthoringAction.enum, [
    "draft",
    "continue",
    "rewrite",
    "polish",
    "expand",
    "shorten",
    "tone",
    "fix_grammar",
    "translate_selection",
    "structurize",
  ]);
  assert.ok(api.paths["/projects/{projectId}/ai/authoring/stream"]?.post);
  assert.ok(
    api.paths["/projects/{projectId}/ai/authoring/stream"].post.responses["200"]
      ?.content?.["text/event-stream"],
  );
  assert.ok(api.paths["/documents/{documentId}/ai/translate-variant"]?.post);
  assert.ok(api.paths["/ai/jobs/{jobId}/apply"]?.post);
});

test("0.82.0 additively defines closed Phase 9 AI foundation schemas with write-only apiKey", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "AiProviderType",
    "AiChatConfig",
    "AiChatConfigWrite",
    "AiEmbeddingConfig",
    "AiEmbeddingConfigWrite",
    "AiVisionConfig",
    "AiVisionConfigWrite",
    "OrganizationAiSettings",
    "ReplaceOrganizationAiSettings",
    "AiConnectionTestRequest",
    "AiConnectionTestResult",
    "ProjectAiSettings",
    "ReplaceProjectAiSettings",
    "SiteAiSettings",
    "ReplaceSiteAiSettings",
    "AiJob",
    "AiJobList",
    "AiJobType",
    "AiJobStatus",
    "AiUsageSummary",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.AiProviderType.enum, [
    "openai_compatible",
  ]);
  assert.deepEqual(api.components.schemas.AiJobType.enum, [
    "translate_variant",
    "generate_faq_drafts",
    "generate_api_guide",
    "generate_asset_alt_text",
  ]);
  assert.deepEqual(api.components.schemas.AiJobStatus.enum, [
    "queued",
    "running",
    "succeeded",
    "failed",
    "cancelled",
  ]);
  for (const readSchema of [
    "AiChatConfig",
    "AiEmbeddingConfig",
    "AiVisionConfig",
  ]) {
    assert.equal(
      api.components.schemas[readSchema].properties.apiKey,
      undefined,
      `${readSchema} must never expose apiKey`,
    );
    assert.ok(
      api.components.schemas[readSchema].properties.hasApiKey,
      `${readSchema} must expose hasApiKey`,
    );
  }
});

test("0.81.0 additively defines SiteAppearance schemas and preserves overrides-only compatibility", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const name of [
    "SiteColorMode",
    "SiteHomeMode",
    "SiteContentWidth",
    "SiteAppearance",
    "SiteAppearanceAnnouncement",
    "SiteAppearanceHero",
    "SiteAppearanceLink",
    "SiteAppearanceFooter",
    "SiteAppearanceFooterColumn",
  ]) {
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  }
  assert.deepEqual(api.components.schemas.SiteColorMode.enum, [
    "light",
    "dark",
    "system",
  ]);
  assert.deepEqual(api.components.schemas.SiteHomeMode.enum, [
    "portal",
    "first-doc",
  ]);
  assert.deepEqual(api.components.schemas.SiteContentWidth.enum, [
    "standard",
    "wide",
  ]);
  const preset = api.components.schemas.ThemePreset;
  assert.ok(preset.required.includes("tokens"));
  for (const field of [
    "lightTokens",
    "darkTokens",
    "recommendedHomeMode",
    "recommendedWidth",
    "description",
  ]) {
    assert.ok(preset.properties[field], `ThemePreset missing ${field}`);
  }
  const replaceReq = api.components.schemas.ReplaceSiteTheme;
  assert.equal(replaceReq.minProperties, 1);
  assert.equal(replaceReq.required, undefined);
  for (const field of ["presetKey", "overrides", "appearance"]) {
    assert.ok(
      replaceReq.properties[field],
      `ReplaceSiteTheme missing ${field}`,
    );
  }
});

test("0.80.0 retires all ProjectVersion operations, schemas, properties, and version_excluded", async () => {
  const rawYaml = readFileSync(resolve(repoRoot, "api/openapi.yaml"), "utf8");
  for (const retiredToken of [
    "listProjectVersions",
    "createProjectVersion",
    "getProjectVersion",
    "updateProjectVersion",
    "ProjectVersion",
    "ProjectVersionList",
    "CreateProjectVersion",
    "UpdateProjectVersion",
    "VersionKey",
    "VersionStatus",
    "ProductVersionIds",
    "VersionKeyProblem",
    "VERSION_KEY_EXISTS",
    "defaultProductVersionId",
    "applicableProductVersionIds",
    "applicableProductVersionKeys",
    "productVersionId",
    "excludedVersionMismatch",
    "version_excluded",
    "version_mismatch",
    "versionId",
  ]) {
    assert.doesNotMatch(
      rawYaml,
      new RegExp(`\\b${retiredToken}\\b`),
      `api/openapi.yaml must not contain retired token ${retiredToken}`,
    );
  }
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  assert.equal(api.paths["/projects/{projectId}/versions"], undefined);
  assert.equal(api.paths["/versions/{versionId}"], undefined);
});

test("0.79.0 retires all Collection operations, properties, and missing_collection lost reasons", async () => {
  const rawYaml = readFileSync(resolve(repoRoot, "api/openapi.yaml"), "utf8");
  for (const retiredToken of [
    "listCollections",
    "createCollection",
    "getCollection",
    "updateCollection",
    "updateDocument",
    "collectionIds",
    "primaryCollectionId",
    "missing_collection",
  ]) {
    assert.doesNotMatch(
      rawYaml,
      new RegExp(`\\b${retiredToken}\\b`),
      `api/openapi.yaml must not contain retired token ${retiredToken}`,
    );
  }
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  assert.equal(api.paths["/spaces/{spaceId}/collections"], undefined);
  assert.equal(api.paths["/collections/{collectionId}"], undefined);
  assert.ok(api.paths["/spaces/{spaceId}/tree"]?.get);
  assert.ok(api.paths["/spaces/{spaceId}/folders"]?.post);
  assert.ok(api.paths["/spaces/{spaceId}/nodes/{nodeId}"]?.patch);
  assert.ok(api.paths["/spaces/{spaceId}/nodes/{nodeId}"]?.delete);
  assert.ok(api.paths["/documents/{documentId}/duplicate"]?.post);
  assert.ok(api.paths["/documents/{documentId}/variants"]?.post);
});

test("0.100.0 declares conditional GETs exactly where the server answers them", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  // One strong tag, answered without a body; a list, a weak tag and the
  // wildcard stay outside the contract and answer the full representation.
  assert.deepEqual(api.components.parameters.IfNoneMatchETag, {
    name: "If-None-Match",
    in: "header",
    required: false,
    description: api.components.parameters.IfNoneMatchETag.description,
    schema: { $ref: "#/components/schemas/StrongETag" },
  });
  const immutable = "private, max-age=31536000, immutable";
  const headerSchema = (
    /** @type {any} */ response,
    /** @type {string} */ name,
  ) => response.headers[name]?.$ref?.split("/").at(-1);
  // Both 304 answers carry validators only: no content of any media type.
  for (const [name, cache] of [
    ["NotModified", "CacheControl"],
    ["NotModifiedImmutable", "ImmutableContentCacheControl"],
  ]) {
    const answer = api.components.responses[name];
    assert.equal(headerSchema(answer, "Cache-Control"), cache, name);
    assert.equal(headerSchema(answer, "ETag"), "ETag", name);
    assert.equal(answer.content, undefined, name);
  }
  assert.equal(api.components.headers.CacheControl.schema.const, "no-store");
  assert.deepEqual(
    api.components.headers.ImmutablePrivateCacheControl.schema.enum,
    ["no-store", immutable],
  );
  assert.equal(
    api.components.headers.ImmutableContentCacheControl.schema.const,
    immutable,
  );
  // The server names the same operations in its own testdata: a 304 the
  // contract declares on an operation the server never answers, or the
  // other way round, fails here.
  const server = JSON.parse(
    readFileSync(
      resolve(repoRoot, "backend/internal/core/testdata/conditional_get.json"),
      "utf8",
    ),
  );
  const document = new Map(
    server.document.map((/** @type {any} */ e) => [e.operationId, e.operation]),
  );
  const bytes = new Map(
    server.bytes.map((/** @type {any} */ e) => [e.operationId, e.operation]),
  );
  assert.equal(document.size, 40);
  assert.equal(bytes.size, 9);
  const revalidatedBytes = [
    "getAssetVersionPreview",
    "getBoardDraftSvg",
    "getBoardVersionContent",
    "getDocumentFileContent",
    "getDrawingRevisionSchema",
  ];
  const cachedBytes = [
    "getAssetVersionContent",
    "getDrawingRevisionSvg",
    "getPublicationBuildContent",
    "getSitePreviewAssetContent",
  ];
  const conditionalHeader = (/** @type {any} */ op) =>
    (op.parameters ?? []).some(
      (/** @type {any} */ p) =>
        p.$ref === "#/components/parameters/IfNoneMatchETag",
    );
  const seen = new Set();
  for (const item of Object.values(api.paths)) {
    const op = /** @type {any} */ (item).get;
    if (!op || op.operationId === "getPublicSitePublicationResource") continue;
    const answer = op.responses["304"];
    const id = op.operationId;
    if (!document.has(id) && !bytes.has(id)) {
      // The anonymous resource read keeps its own inline conditional form.
      assert.equal(
        answer,
        undefined,
        `${id} declares a 304 the server never answers`,
      );
      assert.ok(
        !conditionalHeader(op),
        `${id} declares If-None-Match without a 304`,
      );
      continue;
    }
    assert.ok(answer, `${id} declares no 304 answer`);
    assert.ok(conditionalHeader(op), `${id} declares no If-None-Match`);
    assert.equal(headerSchema(op.responses["200"], "ETag"), "ETag", id);
    if (document.has(id)) {
      // A principal-specific representation is revalidated, never cached.
      assert.equal(answer.$ref, "#/components/responses/NotModified", id);
      assert.equal(
        headerSchema(op.responses["200"], "Cache-Control"),
        "CacheControl",
        id,
      );
    } else {
      // Object-backed answers: immutable bytes are cached, the preview and the
      // schema carry more than their bytes and are only revalidated.
      assert.ok(cachedBytes.includes(id) || revalidatedBytes.includes(id), id);
      assert.equal(
        answer.$ref,
        `#/components/responses/${
          cachedBytes.includes(id) ? "NotModifiedImmutable" : "NotModified"
        }`,
        id,
      );
    }
    seen.add(id);
  }
  assert.deepEqual(
    [...seen].sort(),
    [...document.keys(), ...bytes.keys()].sort(),
  );
  // Only content-addressed bytes without principal-specific fields are
  // cached; a representation that carries a mutable field is revalidated.
  for (const id of [
    "getAssetVersionContent",
    "getPublicationBuildContent",
    "getSitePreviewAssetContent",
  ]) {
    const item = Object.values(api.paths).find(
      (/** @type {any} */ p) => p.get?.operationId === id,
    );
    assert.equal(
      headerSchema(item.get.responses["200"], "Cache-Control"),
      "ImmutablePrivateCacheControl",
      id,
    );
  }
});

test("real validator rejects malformed OAS metadata and unresolved formal refs", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "docfabric-openapi-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const api = await loadOpenAPI();
  // Use absolute local KDoc references only inside the negative parser fixtures.
  api.components.schemas.KDoc.$ref = resolve(
    repoRoot,
    "api/schemas/kdoc.schema.json",
  );
  const badInfo = structuredClone(api);
  delete badInfo.info.title;
  const metadataPath = join(directory, "bad-info.json");
  writeFileSync(metadataPath, JSON.stringify(badInfo));
  await assert.rejects(() => loadOpenAPI(metadataPath), /title|validation/i);
  api.components.schemas.KDoc.$ref = join(directory, "absent-schema.json");
  const refPath = join(directory, "bad-ref.json");
  writeFileSync(refPath, JSON.stringify(api));
  await assert.rejects(
    () => loadOpenAPI(refPath),
    /absent-schema|resolve|ENOENT/i,
  );
});

test("route, auth failure and strict schema drift fail closed", async () => {
  const api = await loadOpenAPI();
  const bad = structuredClone(api);
  bad.components.schemas.WorkingCopy.properties.body = {
    $ref: "#/components/schemas/Absent",
  };
  assert.throws(() => compileAPI(bad), /resolve|Absent/i);
  const unsafe = structuredClone(api);
  unsafe.components.schemas.Revision.properties.revision = {
    type: "impossible",
  };
  assert.throws(() => compileAPI(unsafe), /schema|type|allowed/i);
  const validate = compileAPI(api).validateOperation;
  const value = matrix().entries.find(
    (/** @type {any} */ e) => e.id === "saveWorkingCopy-request",
  ).input;
  const snapshot = structuredClone(value);
  assert.equal(validate("saveWorkingCopy", "request", value).valid, true);
  assert.deepEqual(
    value,
    snapshot,
    "validation must not default, coerce or mutate inputs",
  );
  assert.throws(
    () => validate("notARealEndpoint", "request", {}),
    /Unknown operation/,
  );
  assert.throws(
    () => validate("saveWorkingCopy", "response", {}, 299),
    /Unspecified/,
  );
  assert.equal(validate("saveWorkingCopy", "response", {}, 403).valid, false);
});

test("fixture expectations, coverage and identities cannot silently drift", async () => {
  const api = await loadOpenAPI();
  const wrong = matrix();
  wrong.entries.find(
    (/** @type {any} */ e) => e.id === "listProjects-request",
  ).expect = "invalid";
  assert.throws(() => checkCases(api, wrong), /listProjects-request/);
  const unknown = matrix();
  unknown.entries[0].expect = "skip";
  assert.throws(() => checkCases(api, unknown), /unknown expected verdict/);
  const missing = matrix();
  missing.entries = missing.entries.filter(
    (/** @type {any} */ e) => e.id !== "getProject-response",
  );
  assert.throws(() => checkCases(api, missing), /Missing success fixture/);
  const duplicate = matrix();
  duplicate.entries.push(duplicate.entries[0]);
  assert.throws(() => checkCases(api, duplicate), /duplicate fixture id/);
});

test("API embeds the complete existing KDoc acceptance language without a private copy", async () => {
  const api = await loadOpenAPI();
  const validate = compileAPI(api).validate;
  for (const rel of [
    "api/schemas/fixtures/kdoc-valid.json",
    "api/schemas/fixtures/kdoc-valid-document-links.json",
    "api/schemas/fixtures/kdoc-rich-document.json",
  ]) {
    const input = JSON.parse(readFileSync(resolve(repoRoot, rel), "utf8"));
    const result = validate({ $ref: "#/components/schemas/KDoc" }, input);
    assert.equal(result.valid, true, `${rel}: ${result.errors.join("; ")}`);
  }
  const baseValid = JSON.parse(
    readFileSync(
      resolve(repoRoot, "api/schemas/fixtures/kdoc-valid.json"),
      "utf8",
    ),
  );
  for (const [name, bad] of [
    ["unsupported-version", { ...baseValid, version: 2 }],
    [
      "forbidden-html",
      {
        ...baseValid,
        content: [{ type: "html", id: "bad-html" }],
      },
    ],
    [
      "duplicate-block-id",
      {
        ...baseValid,
        content: [
          { type: "paragraph", id: "dup", content: [] },
          { type: "paragraph", id: "dup", content: [] },
        ],
      },
    ],
  ]) {
    const result = validate({ $ref: "#/components/schemas/KDoc" }, bad);
    assert.equal(result.valid, false, String(name));
  }
});

test("0.101.0 declares includeBody defaulting to true on every revision list", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  // The three revision lists omit bodies only when the caller passes false.
  // The default is part of the contract: a client that sends nothing gets
  // bodies, which is what the server has always answered, and the list item
  // types keep the content optional because of that explicit false. The full
  // snapshot types single-revision reads answer keep it required.
  for (const [operationId, itemSchema, fullSchema, content] of [
    ["listRevisions", "RevisionListItem", "Revision", "body"],
    [
      "listSnippetRevisions",
      "SnippetRevisionListItem",
      "SnippetRevision",
      "body",
    ],
    ["listFaqRevisions", "FaqRevisionListItem", "FaqRevision", "answer"],
  ]) {
    const path = Object.entries(api.paths).find(
      ([, item]) => item.get?.operationId === operationId,
    )?.[0];
    assert.ok(path, operationId);
    const parameter = api.paths[path].get.parameters.find(
      (/** @type {any} */ item) => item.name === "includeBody",
    );
    assert.equal(parameter?.in, "query", operationId);
    assert.equal(parameter?.required, false, operationId);
    assert.deepEqual(
      parameter?.schema,
      { type: "boolean", default: true },
      operationId,
    );
    assert.equal(
      api.components.schemas[itemSchema].required.includes(content),
      false,
      itemSchema,
    );
    assert.ok(
      api.components.schemas[itemSchema].properties[content],
      itemSchema,
    );
    assert.ok(
      api.components.schemas[fullSchema].required.includes(content),
      fullSchema,
    );
  }
  // No other operation grew an includeBody parameter.
  const carriers = Object.entries(api.paths)
    .filter(([, item]) =>
      Object.values(item).some((/** @type {any} */ op) =>
        op?.parameters?.some(
          (/** @type {any} */ parameter) => parameter.name === "includeBody",
        ),
      ),
    )
    .map(([path]) => path);
  assert.equal(carriers.length, 3);
});

test("0.102.0 adds localized folder labels to SpaceNode, SpaceTreeNode, CreateSpaceFolder, and UpdateSpaceNode", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  for (const schemaName of [
    "SpaceNode",
    "SpaceTreeNode",
    "CreateSpaceFolder",
    "UpdateSpaceNode",
  ]) {
    const schema = api.components.schemas[schemaName];
    assert.ok(schema.properties.labels, `${schemaName} must define labels`);
    assert.equal(schema.properties.labels.type, "object");
    assert.equal(schema.properties.labels.maxProperties, 50);
  }
});

test("0.103.0 additively defines executeApiDefinitionTryIt and ApiTryIt schemas", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  const op =
    api.paths["/api-definitions/{apiDefinitionId}/revisions/{revision}/try-it"]
      ?.post;
  assert.ok(op, "executeApiDefinitionTryIt operation must exist");
  assert.equal(op.operationId, "executeApiDefinitionTryIt");
  assert.notEqual(op["x-docfabric-read-only-safe"], true);
  for (const schemaName of [
    "ApiTryItMethod",
    "ApiTryItHeader",
    "ApiTryItRequest",
    "ApiTryItResult",
  ]) {
    assert.ok(
      api.components.schemas[schemaName],
      `${schemaName} schema must exist`,
    );
  }
});

test("0.103.0 additively extends ApiContract* read models for schema/media/header fidelity", async () => {
  const api = await loadOpenAPI();
  for (const name of [
    "ApiContractExampleValue",
    "ApiContractNamedExample",
    "ApiContractVariantKind",
    "ApiContractMediaType",
    "ApiContractHeader",
  ]) {
    assert.ok(api.components.schemas[name], `${name} schema must exist`);
  }
  const constraintsProps =
    api.components.schemas.ApiContractConstraints.properties;
  for (const field of [
    "minItems",
    "maxItems",
    "uniqueItems",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "multipleOf",
    "const",
  ]) {
    assert.ok(
      constraintsProps[field],
      `ApiContractConstraints.${field} missing`,
    );
  }
  const typeRefProps = api.components.schemas.ApiContractTypeRef.properties;
  for (const field of [
    "description",
    "enum",
    "constraints",
    "additionalProperties",
    "required",
    "properties",
    "variantKind",
    "variants",
    "example",
  ]) {
    assert.ok(typeRefProps[field], `ApiContractTypeRef.${field} missing`);
  }
  const schemaProps = api.components.schemas.ApiContractSchema.properties;
  for (const field of [
    "enum",
    "constraints",
    "items",
    "additionalProperties",
    "variantKind",
    "variants",
    "example",
  ]) {
    assert.ok(schemaProps[field], `ApiContractSchema.${field} missing`);
  }
  const respProps = api.components.schemas.ApiContractResponse.properties;
  assert.ok(respProps.mediaTypes, "ApiContractResponse.mediaTypes missing");
  assert.ok(respProps.headers, "ApiContractResponse.headers missing");
  assert.ok(respProps.example, "ApiContractResponse.example missing");
});

test("saveWorkingCopy declares optional strong X-Document-ETag and X-Document-Governance-ETag headers", async () => {
  const api = await loadOpenAPI();
  const validate = compileAPI(api).validateOperation;
  const op = api.paths["/documents/{documentId}/draft"]?.put;
  assert.ok(op, "saveWorkingCopy operation must exist");
  const headers = op.responses?.["200"]?.headers;
  assert.ok(
    headers?.["X-Document-ETag"],
    "X-Document-ETag header must be declared",
  );
  assert.ok(
    headers?.["X-Document-Governance-ETag"],
    "X-Document-Governance-ETag header must be declared",
  );
  assert.equal(api.components.headers.DocumentETag?.required, false);
  assert.equal(api.components.headers.DocumentGovernanceETag?.required, false);

  const baseResponse = structuredClone(
    matrix().entries.find(
      (/** @type {any} */ e) => e.id === "saveWorkingCopy-response",
    ).input,
  );
  assert.equal(
    validate("saveWorkingCopy", "response", baseResponse, 200).valid,
    true,
    "saveWorkingCopy response with declared headers validates",
  );

  const withoutOptionalHeaders = structuredClone(baseResponse);
  delete withoutOptionalHeaders.headers["x-document-etag"];
  delete withoutOptionalHeaders.headers["x-document-governance-etag"];
  assert.equal(
    validate("saveWorkingCopy", "response", withoutOptionalHeaders, 200).valid,
    true,
    "omitting optional X-Document-* headers remains valid for backward compatibility",
  );

  const weakDocEtag = structuredClone(baseResponse);
  weakDocEtag.headers["x-document-etag"] = 'W/"weak"';
  assert.equal(
    validate("saveWorkingCopy", "response", weakDocEtag, 200).valid,
    false,
    "weak X-Document-ETag must fail validation",
  );

  const invalidGovEtag = structuredClone(baseResponse);
  invalidGovEtag.headers["x-document-governance-etag"] = "unquoted";
  assert.equal(
    validate("saveWorkingCopy", "response", invalidGovEtag, 200).valid,
    false,
    "malformed X-Document-Governance-ETag must fail validation",
  );
});

test("ExportWarningCode additively declares engine-neutral render degradation codes and PdfOptions excludes strictMode", async () => {
  const api = await loadOpenAPI();
  const validate = compileAPI(api).validateOperation;
  const warningSchema = api.components.schemas.ExportWarningCode;
  assert.ok(
    warningSchema.enum.includes("render_block_degraded"),
    "ExportWarningCode.enum must include render_block_degraded",
  );
  assert.ok(
    warningSchema.enum.includes("render_document_degraded"),
    "ExportWarningCode.enum must include render_document_degraded",
  );
  assert.ok(
    warningSchema["x-enum-varnames"].includes(
      "ExportWarningRenderBlockDegraded",
    ),
    "x-enum-varnames must include ExportWarningRenderBlockDegraded",
  );
  assert.ok(
    warningSchema["x-enum-varnames"].includes(
      "ExportWarningRenderDocumentDegraded",
    ),
    "x-enum-varnames must include ExportWarningRenderDocumentDegraded",
  );
  assert.equal(
    warningSchema.enum.length,
    warningSchema["x-enum-varnames"].length,
    "ExportWarningCode enum and x-enum-varnames lengths must match",
  );
  for (const code of warningSchema.enum) {
    assert.equal(
      /typst/i.test(code),
      false,
      `ExportWarningCode must stay engine-neutral, found ${code}`,
    );
  }
  assert.equal(
    "strictMode" in (api.components.schemas.PdfOptions?.properties ?? {}),
    false,
    "PdfOptions must not expose strictMode",
  );
  assert.equal(
    validate("createSpaceExportJob", "request", {
      path: { spaceId: "space-1" },
      headers: { "idempotency-key": "test-pdf-options-strict-0001" },
      body: {
        format: "pdf",
        locale: "zh-CN",
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: { strictMode: true },
      },
    }).valid,
    false,
    "createSpaceExportJob must reject unknown pdfOptions.strictMode",
  );
  assert.equal(
    validate("createDocumentExportJob", "request", {
      path: { documentId: "doc-1" },
      headers: { "idempotency-key": "test-doc-pdf-strict-0001" },
      body: {
        locale: "zh-CN",
        source: "working_copy",
        revision: null,
        pdfOptions: { strictMode: true },
      },
    }).valid,
    false,
    "createDocumentExportJob must reject unknown pdfOptions.strictMode",
  );

  const jobResp = structuredClone(
    matrix().entries.find(
      (/** @type {any} */ e) => e.id === "getTransferJob-response",
    ).input,
  );
  assert.equal(
    validate("getTransferJob", "response", jobResp, 200).valid,
    true,
    "getTransferJob response with render_block_degraded and render_document_degraded validates",
  );
  const badResp = structuredClone(jobResp);
  badResp.body.warnings = [
    {
      code: "typst_block_degraded",
      message: "bad",
      documentIds: ["doc-1"],
    },
  ];
  assert.equal(
    validate("getTransferJob", "response", badResp, 200).valid,
    false,
    "getTransferJob response with non-contract typst_* warning code must fail",
  );
});

test("0.105.0 additively defines native .dfpkg export/import extensions and Project space import operations", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  assert.equal(
    api.paths["/projects/{projectId}/spaces/import/preview"]?.post?.operationId,
    "previewProjectSpaceImport",
  );
  assert.equal(
    api.paths["/projects/{projectId}/spaces/import/commit"]?.post?.operationId,
    "commitProjectSpaceImport",
  );
  const artifact200 =
    api.paths["/transfer-jobs/{jobId}/artifact"]?.get?.responses?.["200"]
      ?.content;
  assert.ok(artifact200?.["application/vnd.docfabric.package+zip"]);
  for (const name of [
    "NativeSnippetFallbackMode",
    "NativePackageMissingSnippet",
    "NativePackageResourceSummary",
    "NativePackageSlugAdjustment",
    "NativePackageSpaceSummary",
    "NativePackageImportPreview",
    "ProjectSpaceImportCommitRequest",
    "DocumentNativeImportVariantPreview",
    "PackageIntegrityFailedProblem",
    "InvalidPackageStructureProblem",
    "UnsupportedPackageVersionProblem",
    "InvalidPackageKindProblem",
    "TransferLimitExceededProblem",
    "SnippetApprovalForbiddenProblem",
    "ImportCommitForbiddenProblem",
  ]) {
    assert.ok(api.components.schemas[name], `missing 0.105.0 schema ${name}`);
  }
  const validate = compileAPI(api).validateOperation;
  assert.equal(
    validate("exportDocument", "request", {
      path: { documentId: "doc-1" },
      body: {
        format: "native_package",
        locale: null,
        locales: ["zh-CN", "en-US"],
        source: "working_copy",
        revision: null,
      },
    }).valid,
    true,
  );
  assert.equal(
    validate("exportDocument", "request", {
      path: { documentId: "doc-1" },
      body: {
        format: "markdown",
        locale: null,
        locales: ["zh-CN"],
        source: "working_copy",
        revision: null,
      },
    }).valid,
    false,
    "markdown export must require single locale and reject locales[]",
  );
  assert.equal(
    validate("createSpaceExportJob", "request", {
      path: { spaceId: "space-1" },
      headers: { "idempotency-key": "test-native-space-export-01" },
      body: {
        format: "native_package",
        locale: null,
        locales: ["zh-CN", "en-US"],
        contentMode: "approved",
        rootNodeId: null,
        pdfOptions: null,
      },
    }).valid,
    true,
  );
});

test("0.106.0 adds editorial productivity templates, bulk actions, settings and reviewer assignment contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  const operations = /** @type {Record<string, [string, string]>} */ ({
    listDocumentTemplates: ["/projects/{projectId}/document-templates", "get"],
    createDocumentTemplate: [
      "/projects/{projectId}/document-templates",
      "post",
    ],
    getDocumentTemplate: [
      "/projects/{projectId}/document-templates/{templateId}",
      "get",
    ],
    updateDocumentTemplate: [
      "/projects/{projectId}/document-templates/{templateId}",
      "put",
    ],
    deleteDocumentTemplate: [
      "/projects/{projectId}/document-templates/{templateId}",
      "delete",
    ],
    createDocumentFromTemplate: [
      "/projects/{projectId}/document-templates/{templateId}/create-document",
      "post",
    ],
    saveDocumentAsTemplate: [
      "/documents/{documentId}/save-as-template",
      "post",
    ],
    exportDocumentTemplatePackage: [
      "/projects/{projectId}/document-templates/{templateId}/export",
      "get",
    ],
    importDocumentTemplatePackage: [
      "/projects/{projectId}/document-templates/import",
      "post",
    ],
    bulkOperateDocuments: ["/projects/{projectId}/documents/bulk", "post"],
    getProjectEditorialSettings: [
      "/projects/{projectId}/editorial-settings",
      "get",
    ],
    updateProjectEditorialSettings: [
      "/projects/{projectId}/editorial-settings",
      "put",
    ],
    listEditorialReviewerCandidates: [
      "/documents/{documentId}/editorial/reviewer-candidates",
      "get",
    ],
    assignEditorialReviewer: [
      "/documents/{documentId}/editorial/reviewer",
      "put",
    ],
  });
  for (const [operationId, [path, method]] of Object.entries(operations)) {
    assert.equal(api.paths[path][method]?.operationId, operationId);
  }
  assert.deepEqual(api.components.schemas.BulkDocumentAction.enum, [
    "assign_owner",
    "set_governance_dates",
    "set_audience",
    "move_to_node",
    "submit_review",
    "move_to_trash",
  ]);
  assert.ok(
    !api.components.schemas.BulkDocumentAction.enum.includes("approve"),
  );
  assert.ok(
    !api.components.schemas.BulkDocumentAction.enum.includes("publish"),
  );
  assert.deepEqual(api.components.schemas.UnresolvedAnnotationPolicy.enum, [
    "off",
    "warn",
    "block",
  ]);
  assert.equal(
    api.components.schemas.UnresolvedAnnotationPolicy.default,
    "warn",
  );
  assert.equal(
    api.components.schemas.ProjectEditorialSettings.properties
      .unresolvedAnnotationPolicy.default,
    "warn",
  );
  for (const field of [
    "assignedReviewerUserId",
    "assignedReviewerDisplayName",
    "assignedAt",
    "unresolvedAnnotationCount",
  ]) {
    assert.ok(
      api.components.schemas.VariantSummary.properties[field],
      `VariantSummary missing ${field}`,
    );
  }
  for (const field of [
    "assignedReviewerUserId",
    "assignedReviewerDisplayName",
    "assignedAt",
    "unresolvedAnnotationCount",
    "unresolvedAnnotationPolicy",
  ]) {
    assert.ok(
      api.components.schemas.Editorial.properties[field],
      `Editorial missing ${field}`,
    );
  }
  assert.ok(
    api.components.schemas.Document.properties.totalUnresolvedAnnotationCount,
  );
  for (const forbidden of [
    "assignedReviewerUserId",
    "assignedReviewerDisplayName",
    "assignedAt",
  ]) {
    assert.equal(
      api.components.schemas.Document.properties[forbidden],
      undefined,
      `Document must not carry singular ${forbidden}`,
    );
  }
  for (const field of ["assignedToMeDocuments", "ownedByMeDocuments"]) {
    assert.ok(
      api.components.schemas.ProjectCounts.properties[field],
      `ProjectCounts missing ${field}`,
    );
  }
  const listParams = api.paths[
    "/projects/{projectId}/documents"
  ].get.parameters.map((/** @type {any} */ p) => p.name);
  assert.ok(listParams.includes("assignedReviewerUserId"));
  assert.ok(listParams.includes("hasOpenAnnotations"));
  assert.ok(api.components.schemas.UnresolvedAnnotationsBlockApprovalProblem);
});

test("0.107.0 adds observability audit, Outbox DLQ and webhook replay contracts", async () => {
  const api = await loadOpenAPI();
  assert.equal(api.info.version, "0.110.0");
  const operations = /** @type {Record<string, [string, string]>} */ ({
    listOrganizationAuditLogs: [
      "/organizations/{organizationId}/audit-logs",
      "get",
    ],
    exportOrganizationAuditLogs: [
      "/organizations/{organizationId}/audit-logs/export",
      "get",
    ],
    listProjectAuditLogs: ["/projects/{projectId}/audit-logs", "get"],
    exportProjectAuditLogs: ["/projects/{projectId}/audit-logs/export", "get"],
    listOrganizationOutboxDlq: [
      "/organizations/{organizationId}/outbox-dlq",
      "get",
    ],
    replayOrganizationOutboxDlqEvent: [
      "/organizations/{organizationId}/outbox-dlq/{eventId}/replay",
      "post",
    ],
    bulkReplayOrganizationOutboxDlq: [
      "/organizations/{organizationId}/outbox-dlq/bulk-replay",
      "post",
    ],
    discardOrganizationOutboxDlqEvent: [
      "/organizations/{organizationId}/outbox-dlq/{eventId}/discard",
      "post",
    ],
    replayOrganizationWebhookDelivery: [
      "/organizations/{organizationId}/webhook-deliveries/{deliveryId}/replay",
      "post",
    ],
    bulkReplayOrganizationWebhookDeliveries: [
      "/organizations/{organizationId}/webhook-deliveries/bulk-replay",
      "post",
    ],
    replayProjectWebhookDelivery: [
      "/projects/{projectId}/webhook-deliveries/{deliveryId}/replay",
      "post",
    ],
    bulkReplayProjectWebhookDeliveries: [
      "/projects/{projectId}/webhook-deliveries/bulk-replay",
      "post",
    ],
  });
  for (const [operationId, [path, method]] of Object.entries(operations)) {
    assert.equal(api.paths[path][method]?.operationId, operationId);
  }
  for (const name of [
    "AuditLogEntry",
    "AuditLogList",
    "AuditLogScope",
    "OutboxDlqEvent",
    "OutboxDlqList",
    "OutboxDlqReplayResult",
    "DiscardOutboxDlqRequest",
    "OpsBulkItemResult",
    "OpsBulkResult",
    "WebhookDeliveryReplayResult",
  ])
    assert.ok(api.components.schemas[name], `missing schema ${name}`);
  assert.deepEqual(api.components.schemas.AuditLogScope.enum, [
    "all",
    "organization",
    "project",
  ]);
  assert.ok(
    !api.components.schemas.WebhookDelivery.required.includes("replayCount"),
  );
  assert.equal(
    api.components.schemas.WebhookDelivery.properties.replayCount.minimum,
    0,
  );
  assert.ok(
    !api.components.schemas.WebhookDelivery.required.includes("lastReplayedAt"),
  );
  for (const code of [
    "AUDIT_EXPORT_LIMIT_EXCEEDED",
    "OUTBOX_REPLAY_UNSUPPORTED_EVENT",
    "OUTBOX_EVENT_NOT_DEAD",
    "SUBSCRIPTION_DISABLED",
    "WEBHOOK_DELIVERY_NOT_REPLAYABLE",
  ]) {
    assert.ok(
      JSON.stringify(api.components.schemas).includes(`"const":"${code}"`) ||
        JSON.stringify(api.components.schemas).includes(`"const": "${code}"`) ||
        JSON.stringify(api.components.schemas).includes(code),
      `missing closed problem code ${code}`,
    );
  }
  for (const [path, method] of Object.values(operations)) {
    const response = api.paths[path][method].responses["200"];
    const headers = response.headers ?? {};
    assert.ok(headers["Cache-Control"], `${method} ${path} cache-control`);
    assert.ok(headers["X-Content-Type-Options"], `${method} ${path} nosniff`);
  }
});
