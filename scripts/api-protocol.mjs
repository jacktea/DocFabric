// Offline exchange verifier, not an HTTP server, ACL engine or persistence implementation.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compileAPI, routes } from "./openapi-contract.mjs";
import { createKDocValidator } from "./kdoc-validator.mjs";

const sseKDocValidator = createKDocValidator();

/** List identity for ordering/duplicate checks: Revision and Asset version
 * numbers, then the entity identifiers. Assets carry assetId before projectId.
 * A webhook subscription and a delivery record are identified by their own id
 * (0.98.0): a Project-scoped subscription list shares one projectId and every
 * delivery record of a page shares its scope, so neither may fall through to a
 * scope field.
 * @param {any} item */
function listIdentity(item) {
  if (item.source && item.pointer)
    return `${item.documentId}|${item.locale}|${item.source}|${String(item.revision ?? 0).padStart(16, "0")}|${item.pointer}`;
  if (item.deliveryId || item.subscriptionId)
    return item.deliveryId ?? item.subscriptionId;
  if (item.eventId) return item.eventId;
  // AuditLogEntry carries a stable event id plus scope/mutationId; its
  // projectId is a filterable foreign key and must not be used as list identity.
  if (item.mutationId && item.scope && item.id) return item.id;
  return (
    item.build?.buildId ??
    item.buildId ??
    item.jobId ??
    item.publicationId ??
    item.revision ??
    item.version ??
    item.runtimeId ??
    item.entrypointId ??
    item.redirectId ??
    item.siteId ??
    item.assetId ??
    item.apiDefinitionId ??
    item.snippetId ??
    item.faqId ??
    item.categoryId ??
    item.teamId ??
    item.userId ??
    item.templateId ??
    item.threadId ??
    item.documentId ??
    item.nodeId ??
    item.spaceId ??
    item.projectId ??
    item.id
  );
}

/** @param {string} operation @param {number} status @param {any} input @returns {string[]} */
export function checkResponseSemantics(operation, status, input) {
  /** @type {string[]} */
  const errors = [];
  const body = input.body ?? {};
  const fail = (
    /** @type {boolean} */ condition,
    /** @type {string} */ message,
  ) => {
    if (!condition) errors.push(message);
  };
  if (
    status === 200 &&
    (operation === "streamProjectAiAuthoring" ||
      operation === "askProjectAi" ||
      operation === "askPublicSiteAi")
  ) {
    if (typeof input.body !== "string" || input.body.trim().length === 0) {
      errors.push("SSE AI response must be non-empty text/event-stream");
      return errors;
    }
    /** @type {string} */
    const rawText = input.body;
    const rawFrames = rawText
      .replaceAll("\r\n", "\n")
      .split("\n\n")
      .map((chunk) => chunk.trim())
      .filter((chunk) => chunk.length > 0 && !chunk.startsWith(":"));
    fail(rawFrames.length > 0, "SSE AI stream missing event frames");
    let lastEvent = "";
    let citationsCount = 0;
    let doneFinishReason = "";
    for (const rawFrame of rawFrames) {
      let eventName = "";
      /** @type {string[]} */
      const dataLines = [];
      for (const line of rawFrame.split("\n")) {
        if (line.startsWith("event:")) {
          eventName = line.slice("event:".length).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice("data:".length).trimStart());
        }
      }
      fail(
        ["delta", "citations", "done", "error"].includes(eventName),
        `unexpected SSE event name: ${eventName || "(missing)"}`,
      );
      if (dataLines.length === 0) {
        errors.push(`SSE frame ${eventName} missing data payload`);
        continue;
      }
      /** @type {any} */
      let payload;
      try {
        payload = JSON.parse(dataLines.join("\n"));
      } catch {
        errors.push(`SSE frame ${eventName} data is not valid JSON`);
        continue;
      }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        errors.push(`SSE frame ${eventName} payload must be a JSON object`);
        continue;
      }
      if (eventName === "delta") {
        fail(typeof payload.text === "string", "SSE delta missing text string");
        if (payload.kdocPreview !== undefined && payload.kdocPreview !== null) {
          const verdict = sseKDocValidator.validate(payload.kdocPreview);
          for (const issue of verdict.issues) {
            errors.push(
              `SSE delta kdocPreview ${issue.path}: ${issue.message}`,
            );
          }
        }
      } else if (eventName === "citations") {
        fail(
          Array.isArray(payload.citations),
          "SSE citations frame must carry citations array",
        );
        if (Array.isArray(payload.citations)) {
          citationsCount += payload.citations.length;
          for (const cite of payload.citations) {
            fail(
              cite &&
                typeof cite === "object" &&
                ["document", "faq", "api_contract"].includes(cite.kind) &&
                typeof cite.id === "string" &&
                cite.id.length > 0 &&
                typeof cite.title === "string" &&
                cite.title.length > 0 &&
                Array.isArray(cite.headingPath) &&
                typeof cite.snippet === "string",
              "SSE citation item missing required fields",
            );
          }
        }
      } else if (eventName === "done") {
        fail(
          ["stop", "grounded_refusal", "cancelled"].includes(
            payload.finishReason,
          ),
          "SSE done invalid finishReason",
        );
        doneFinishReason = payload.finishReason;
        fail(
          payload.usage &&
            Number.isInteger(payload.usage.promptTokens) &&
            payload.usage.promptTokens >= 0 &&
            Number.isInteger(payload.usage.completionTokens) &&
            payload.usage.completionTokens >= 0,
          "SSE done missing valid integer token usage",
        );
        if (payload.contextMeta !== undefined && payload.contextMeta !== null) {
          fail(
            typeof payload.contextMeta.knowledgeRequested === "boolean" &&
              typeof payload.contextMeta.knowledgeAvailable === "boolean" &&
              (payload.contextMeta.degradedReason === null ||
                typeof payload.contextMeta.degradedReason === "string"),
            "SSE done contextMeta invalid",
          );
        }
      } else if (eventName === "error") {
        fail(
          typeof payload.code === "string" &&
            payload.code.length > 0 &&
            typeof payload.message === "string" &&
            payload.message.length > 0 &&
            Number.isInteger(payload.status) &&
            payload.status >= 400,
          "SSE error frame must carry code, message and status >= 400",
        );
      }
      lastEvent = eventName;
    }
    if (
      (operation === "askProjectAi" || operation === "askPublicSiteAi") &&
      doneFinishReason === "grounded_refusal"
    ) {
      fail(
        citationsCount === 0,
        "grounded_refusal must not emit any citations",
      );
    }
    fail(
      lastEvent === "done" || lastEvent === "error",
      "SSE stream must terminate with done or error frame",
    );
    return errors;
  }
  if (status < 400) {
    if (body.workingCopyVersion)
      fail(
        input.headers.etag === `"${body.workingCopyVersion}"`,
        "draft ETag/version mismatch",
      );
    if (Object.hasOwn(body, "nextCursor")) {
      fail(
        body.nextCursor === null || body.items.length > 0,
        "nonterminal page makes no progress",
      );
      if (typeof body.total === "number") {
        fail(
          body.total >= body.items.length,
          "list total smaller than returned items",
        );
      }
      const identities = body.items.map(listIdentity);
      fail(
        new Set(identities).size === identities.length,
        "duplicate list identity",
      );
      // Asset query, project governance, AI job, publication history and
      // transfer job lists use explicit or descending creation sorting rather
      // than strictly ascending identity: publication history is newest build
      // first (build_no DESC, b8fef2d7) and the transfer job drawer is newest
      // first (createdAt DESC, ADR-061 D2). Webhook delivery records are newest
      // first too (createdAt DESC, deliveryId DESC, 0.98.0) and are checked
      // against that exact order below. 0.99.0 operations with configurable
      // sort/order (Documents, Spaces, FAQs, Snippets) and descending API
      // definitions/revisions also support non-ID ordering.
      const descendingDeliveries = operation.endsWith("WebhookDeliveries");
      if (
        operation !== "queryAssets" &&
        operation !== "listProjectGovernance" &&
        operation !== "listProjectAiJobs" &&
        operation !== "listSitePublicationHistory" &&
        operation !== "listProjectTransferJobs" &&
        operation !== "listProjectAnnotationInbox" &&
        operation !== "listSiteRedirects" &&
        operation !== "listOrganizationAuditLogs" &&
        operation !== "exportOrganizationAuditLogs" &&
        operation !== "listProjectAuditLogs" &&
        operation !== "exportProjectAuditLogs" &&
        operation !== "listOrganizationOutboxDlq" &&
        operation !== "listProjectDocuments" &&
        operation !== "listSpaceDocuments" &&
        operation !== "listFaqs" &&
        operation !== "listSnippets" &&
        operation !== "listSpaces" &&
        operation !== "listApiDefinitions" &&
        operation !== "listApiDefinitionRevisions" &&
        !descendingDeliveries
      )
        fail(
          identities.every(
            (/** @type {string|number} */ id, /** @type {number} */ index) =>
              index === 0 || id > identities[index - 1],
          ),
          "list order is not strictly ascending",
        );
      if (descendingDeliveries) {
        // Date.parse keeps milliseconds only; the stored instants carry
        // microseconds, so the remaining digits decide before the delivery id.
        const micros = (/** @type {string} */ text) =>
          Date.parse(text) * 1000 + (Number(/\.(\d+)/.exec(text)?.[1]) % 1000);
        fail(
          body.items.every(
            (/** @type {any} */ item, /** @type {number} */ index) =>
              index === 0 ||
              micros(item.createdAt) <
                micros(body.items[index - 1].createdAt) ||
              (micros(item.createdAt) ===
                micros(body.items[index - 1].createdAt) &&
                item.deliveryId < body.items[index - 1].deliveryId),
          ),
          "webhook delivery records are not newest first",
        );
      }
    }
    // Source and derived bytes each carry their own size and digest.
    const assetBytes =
      operation === "getAssetVersionPreview" ? body.preview : body;
    if (
      assetBytes &&
      (typeof assetBytes.content === "string" ||
        typeof assetBytes.contentBase64 === "string") &&
      assetBytes.sha256
    ) {
      const content = assetBytes.content ?? assetBytes.contentBase64;
      const bytes = Buffer.from(content, "base64");
      fail(
        bytes.toString("base64") === content,
        "asset content is not canonical base64",
      );
      fail(bytes.length === assetBytes.byteSize, "asset content size differs");
      fail(
        createHash("sha256").update(bytes).digest("hex") === assetBytes.sha256,
        "asset content digest differs",
      );
      if (operation === "getAssetVersionPreview") {
        const thumbnail = body.variant === "thumbnail";
        const maxSide = thumbnail ? 320 : 1600;
        fail(
          bytes.length <= (thumbnail ? 262144 : 2097152),
          "preview exceeds byte budget",
        );
        fail(
          bytes.length >= 33 &&
            bytes
              .subarray(0, 8)
              .equals(Buffer.from("89504e470d0a1a0a", "hex")) &&
            bytes.toString("ascii", 12, 16) === "IHDR" &&
            bytes.readUInt32BE(16) === assetBytes.width &&
            bytes.readUInt32BE(20) === assetBytes.height &&
            assetBytes.width <= maxSide &&
            assetBytes.height <= maxSide,
          "preview PNG dimensions differ or exceed budget",
        );
      }
      // 0.100.0: a content-addressed answer is tagged by the quoted digest of
      // its stored bytes. The preview and the drawing schema carry more than
      // their bytes and are tagged opaquely.
      if (
        status === 200 &&
        [
          "getAssetVersionContent",
          "getSitePreviewAssetContent",
          "getPublicationBuildContent",
        ].includes(operation)
      )
        fail(
          input.headers.etag === `"${assetBytes.sha256}"`,
          "ETag differs from the digest of the content",
        );
    }
    if (
      status === 200 &&
      operation === "getDrawingRevisionSvg" &&
      typeof input.body === "string"
    )
      fail(
        input.headers.etag ===
          `"${createHash("sha256").update(Buffer.from(input.body, "base64")).digest("hex")}"`,
        "ETag differs from the digest of the SVG bytes",
      );
    if (["createSitePreview", "getSitePreview"].includes(operation)) {
      fail(
        body.stale === body.staleReasons.length > 0,
        "preview stale/reasons disagree",
      );
      for (const key of ["siteId", "projectId", "publicationId"])
        fail(
          body[key] === body.snapshot[key],
          "preview snapshot identity mismatch",
        );
      if (
        body.snapshotNo !== undefined &&
        body.snapshot?.snapshotNo !== undefined
      ) {
        fail(
          body.snapshotNo === body.snapshot.snapshotNo,
          "preview snapshotNo mismatch",
        );
      }
    }
    if (operation === "getSiteRollbackComparison") {
      for (const side of ["current", "target"]) {
        for (const k of ["siteId", "projectId", "publicationId"])
          fail(
            body[side][k] === body[side + "Build"][k],
            "rollback snapshot/build scope mismatch",
          );
        fail(
          body[side + "Build"].state === "succeeded",
          "rollback requires successful artifacts",
        );
      }
      fail(
        body.currentBuild.buildId !== body.targetBuild.buildId,
        "rollback target is already current",
      );
      fail(
        body.policyChanged ===
          (canonical(body.currentPolicy) !== canonical(body.targetPolicy)),
        "rollback policy difference hidden",
      );
    }
    if (operation === "rollbackSitePublication") {
      fail(
        body.buildId !== body.previousBuildId,
        "rollback switched to current build",
      );
      fail(
        !body.policyChanged || body.policyConfirmed,
        "rollback policy change unacknowledged",
      );
    }
    if (operation === "listSitePublicationHistory") {
      for (const item of body.items) {
        fail(
          item.build.siteId === body.siteId &&
            item.snapshot.siteId === body.siteId &&
            item.build.projectId === body.projectId &&
            item.snapshot.projectId === body.projectId &&
            item.build.publicationId === item.snapshot.publicationId,
          "history scope mismatch",
        );
        fail(
          item.isCurrent === (item.build.buildId === body.currentBuildId),
          "history current marker mismatch",
        );
        fail(
          item.rollbackEligible === (item.disabledReason === null),
          "history eligibility reason mismatch",
        );
        fail(
          !item.rollbackEligible ||
            (!item.isCurrent &&
              item.build.state === "succeeded" &&
              item.artifactStatus === "available" &&
              body.currentBuildId !== null),
          "unavailable history can roll back",
        );
      }
    }
    if (operation === "getSiteActivationComparison") {
      fail(
        body.targetBuild.state === "succeeded",
        "activation requires successful build",
      );
      for (const k of ["siteId", "projectId", "publicationId"])
        fail(
          body.target[k] === body.targetBuild[k],
          "activation candidate scope mismatch",
        );
      fail(
        (body.current === null) === (body.currentBuild === null),
        "active snapshot/build must pair",
      );
      if (body.current)
        for (const k of ["siteId", "projectId", "publicationId"])
          fail(
            body.current[k] === body.currentBuild[k],
            "active candidate scope mismatch",
          );
      fail(
        body.autoActivate || body.autoActivationStatus === "not_requested",
        "automatic outcome without queue-time intent",
      );
    }
    if (operation === "resolveSiteThemeV2") {
      fail(
        (body.activePublicationId === null) === (body.activeTokens === null) &&
          (body.activePublicationId === null) === (body.activeBuildId === null),
        "active theme/build must pair with pointer",
      );
      if (body.activeSnapshotNo !== undefined) {
        fail(
          (body.activePublicationId === null) ===
            (body.activeSnapshotNo === null),
          "active theme snapshotNo must pair with pointer",
        );
      }
      if (body.activeBuildNo !== undefined) {
        fail(
          (body.activeBuildId === null) === (body.activeBuildNo === null),
          "active theme buildNo must pair with build pointer",
        );
      }
      if (
        body.activeAppearance !== undefined &&
        body.activePublicationId === null
      ) {
        fail(
          body.activeAppearance === null,
          "active appearance requires an active publication",
        );
      }
    }
    if (operation === "getSpaceTree") {
      fail(
        body.summary.totalNodes ===
          body.summary.folderCount + body.summary.documentCount &&
          body.nodes.length === body.summary.totalNodes,
        "space tree summary count mismatch",
      );
    }
    if (operation === "searchProject") {
      fail(
        body.total >= body.items.length,
        "search total cannot be less than returned items count",
      );
      fail(body.offset >= 0, "search offset must be non-negative");
      fail(body.limit >= 1, "search limit must be positive");
      fail(Boolean(body.facets?.kinds), "search facets must include kinds");
      fail(
        Boolean(body.facets?.editorialStates),
        "search facets must include editorialStates",
      );
      fail(Boolean(body.facets?.locales), "search facets must include locales");
      fail(Boolean(body.facets?.spaces), "search facets must include spaces");
    }
    if (operation === "searchSite") {
      fail(
        body.total >= body.items.length,
        "search total cannot be less than returned items count",
      );
      fail(body.offset >= 0, "search offset must be non-negative");
      fail(body.limit >= 1, "search limit must be positive");
      fail(Boolean(body.facets?.kinds), "search facets must include kinds");
      fail(Boolean(body.facets?.locales), "search facets must include locales");
    }
    return errors;
  }
  if (body.code === "PREVIEW_STALE")
    fail(
      operation === "createSitePreviewBuild",
      "preview expiry on wrong operation",
    );
  fail(body.status === status, "problem status differs from HTTP status");
  if (body.code === "INVALID_CURSOR")
    fail(
      operation.startsWith("list") || operation === "queryAssets",
      "cursor error on non-list",
    );
  // Idempotency keys belong to POST creation/archive/replace commands only.
  if (body.code.startsWith("IDEMPOTENCY_"))
    fail(
      operation.startsWith("create") ||
        operation.startsWith("archive") ||
        operation === "importApiDefinitionRevision" ||
        operation === "duplicateDocument" ||
        operation === "translateDocumentVariant" ||
        operation === "applyEditorialAction" ||
        operation === "applyFaqEditorialAction" ||
        operation === "replaceAsset" ||
        operation === "importAssetFromUrl" ||
        operation === "moveAssets" ||
        operation === "replaceFaqCategoryAssignments" ||
        operation === "approveSnippetRevision" ||
        operation === "confirmSiteAudienceRisk" ||
        operation === "activateSitePublication" ||
        operation === "rollbackSitePublication" ||
        operation === "deactivateSite" ||
        // 0.109.0 (P2-T170): file upload requires Idempotency-Key replay.
        operation === "uploadSpaceFile" ||
        // 0.110.0 (P2-T173): standalone board create/snapshot/restore require Idempotency-Key replay.
        operation === "createSpaceBoard" ||
        operation === "createBoardVersion" ||
        operation === "restoreBoardVersion" ||
        // P2-T109/P2-T152: import commit/apply commands require Idempotency-Key.
        operation === "commitSpaceImport" ||
        operation === "applyDocumentImport" ||
        operation === "commitProjectSpaceImport" ||
        // P9-T013: cross-entity generation enqueue and commit are POST
        // commands that require Idempotency-Key.
        operation === "generateProjectFaqDrafts" ||
        operation === "commitAiFaqDraftsJob" ||
        operation === "generateApiDefinitionGuide" ||
        operation === "commitAiApiGuideJob" ||
        // P2-T158: reviewer assignment uses revision_action_requests replay.
        operation === "assignEditorialReviewer" ||
        // P8-T035: audit/DLQ/webhook replay commands use ops_replay_requests.
        operation === "replayOrganizationOutboxDlqEvent" ||
        operation === "bulkReplayOrganizationOutboxDlq" ||
        operation === "discardOrganizationOutboxDlqEvent" ||
        operation === "replayOrganizationWebhookDelivery" ||
        operation === "bulkReplayOrganizationWebhookDeliveries" ||
        operation === "replayProjectWebhookDelivery" ||
        operation === "bulkReplayProjectWebhookDeliveries",
      "idempotency error on non-POST",
    );
  if (body.code === "STORAGE_UNAVAILABLE")
    fail(
      [
        "createAsset",
        "importAssetFromUrl",
        "replaceAsset",
        "getAssetVersionContent",
        "getAssetVersionPreview",
        "getPublicationBuildContent",
        "getSitePreviewAssetContent",
        "getSiteActivationComparison",
        "getSiteRollbackComparison",
        "rollbackSitePublication",
        "listSitePublicationHistory",
        "activateSitePublication",
        "resolveSiteThemeV2",
        "createSiteActivationBuild",
        "getPublicSitePublication",
        "getPublicSitePublicationResource",
        // 0.90.0 deleteTransferJob reclaims the stored bytes before deleting
        // the record, so a failing object deletion is a real answer.
        "deleteTransferJob",
        // 0.91.0 putMermaidRenderCache writes rendered PNG bytes to object storage.
        "putMermaidRenderCache",
        // 0.95.0 drawing operations read/write ViewSchema JSON, SVG, and PNG in object storage.
        "createProjectDrawing",
        "createDrawingRevision",
        "getDrawingRevisionSvg",
        "getDrawingRevisionSchema",
        // 0.109.0 (P2-T170/T172) file documents stream bytes to/from isolated object storage.
        "uploadSpaceFile",
        "uploadDocumentFileVersion",
        "getDocumentFileContent",
        // 0.110.0 (P2-T173) standalone board documents read/write draft & snapshot artifacts.
        "createSpaceBoard",
        "getBoardDraft",
        "saveBoardDraft",
        "getBoardDraftSvg",
        "createBoardVersion",
        "getBoardVersionContent",
      ].includes(operation),
      "storage error on an operation that never touches object storage",
    );
  if (body.code === "SEARCH_UNAVAILABLE")
    fail(
      operation === "searchProject" || operation === "searchSite",
      "search unavailable error on non-search operation",
    );
  if (body.code === "RESOURCE_CONFLICT")
    fail(
      [
        "updateSite",
        "saveSiteDraft",
        "replaceSitePins",
        "replaceSiteSources",
        "replaceSiteNavigation",
        "replaceSiteTheme",
        "updateProject",
        "updateSpace",
        "updateSpaceNode",
        "updateFileDocument",
        "uploadDocumentFileVersion",
        "restoreDocumentFileVersion",
        "actOnDocumentFileEditorial",
        "assignDocumentFileReviewer",
        "saveBoardDraft",
        "actOnBoardEditorial",
        "deleteSpaceFolder",
        "updateDocumentGovernance",
        "updateFaqCategory",
        "replaceFaqCategoryAssignments",
        "updatePermissions",
        "updateAsset",
        "renameAssetFolder",
        "moveAssets",
        "updateApiDefinition",
        "updateTeam",
        "updateOrganizationMember",
        "updateOrganizationProfile",
        "replaceTeamMembers",
        "putOrganizationIdentityProvider",
        "deleteOrganizationIdentityProvider",
        "applyEditorialAction",
        "applyFaqEditorialAction",
        "saveSnippetDraft",
        "approveSnippetRevision",
        "archiveSnippet",
        "updateOrganizationSiteRuntime",
        "updateSiteSlug",
        "setSiteDefaultRuntime",
        "replaceOrganizationAiSettings",
        "replaceProjectAiSettings",
        "replaceSiteAiSettings",
        "deleteDocument",
        "restoreDocument",
        "purgeDocument",
        "deleteSpace",
        "deleteDocumentVariant",
        "restoreDocumentVariant",
        "purgeDocumentVariant",
        "deleteFaq",
        "restoreFaq",
        "purgeFaq",
        "deleteFaqVariant",
        "restoreFaqVariant",
        "purgeFaqVariant",
        "deleteApiDefinition",
        "restoreApiDefinition",
        "purgeApiDefinition",
        "updateDocumentAnnotationComment",
        "deleteDocumentAnnotationComment",
        "resolveDocumentAnnotationThread",
        "reopenDocumentAnnotationThread",
        "deleteDocumentAnnotationThread",
        "replaceSiteDistributionSettings",
        "updateSiteRedirect",
        "deleteSiteRedirect",
        // 0.98.0 (P3-T064) webhook subscription writes defend a concurrent edit
        // with the same strong If-Match metadata basis.
        "updateOrganizationWebhookSubscription",
        "updateProjectWebhookSubscription",
        // P2-T158 template, editorial settings and reviewer assignment writes.
        "updateDocumentTemplateCategory",
        "deleteDocumentTemplateCategory",
        "updateDocumentTemplate",
        "deleteDocumentTemplate",
        "updateProjectEditorialSettings",
        "assignEditorialReviewer",
      ].includes(operation),
      "metadata conflict on wrong operation",
    );
  if (["DOCUMENT_CONFLICT", "FAQ_CONFLICT"].includes(body.code)) {
    fail(
      [
        "saveWorkingCopy",
        "createRevision",
        "saveFaqWorkingCopy",
        "createFaqRevision",
        "applyAiJob",
        // P2-T109: an import apply is a WorkingCopy write under If-Match, so a
        // stale draft is the same 412 DOCUMENT_CONFLICT shape.
        "applyDocumentImport",
      ].includes(operation),
      "document conflict on wrong operation",
    );
    const c = body.conflict,
      latest = c.latestWorkingCopy,
      base = c.approvedBase;
    fail(
      (c.documentId ?? c.faqId) === (latest.documentId ?? latest.faqId) &&
        c.locale === latest.locale,
      "latest identity/Locale mismatch",
    );
    fail(
      c.latestETag === `"${latest.workingCopyVersion}"`,
      "latest ETag/version mismatch",
    );
    fail(
      c.comparable === (c.expectedApprovedRevision === latest.approvedRevision),
      "false comparison basis",
    );
    fail(
      latest.approvedRevision === null
        ? base === null
        : base !== null &&
            (base.documentId ?? base.faqId) === (c.documentId ?? c.faqId) &&
            base.locale === c.locale &&
            base.revision === latest.approvedRevision,
      "approved snapshot is not exact current basis",
    );
  }
  return errors;
}

/** @param {any} api @param {any} exchange @param {ReturnType<typeof compileAPI>} [validator] */
export function validateExchange(api, exchange, validator = compileAPI(api)) {
  const originalRequest = exchange.request;
  assert.deepEqual(
    Object.keys(exchange.response).sort(),
    ["input", "status"],
    "Unknown response envelope member",
  );
  assert(
    Number.isInteger(exchange.response.status),
    "Missing numeric HTTP status",
  );
  exchange = {
    ...exchange,
    request: {
      ...exchange.request,
      ...(exchange.request.headers
        ? {
            headers: Object.fromEntries(
              Object.entries(exchange.request.headers).map(([key, value]) => [
                key.toLowerCase(),
                value,
              ]),
            ),
          }
        : {}),
    },
  };
  const { operationId, request, response } = exchange;
  assert(Object.hasOwn(routes, operationId), "Unknown protocol operation");
  const [path, method] =
    routes[/** @type {keyof typeof routes} */ (operationId)];
  if (!api.paths[path][method].responses[String(response.status)])
    return { valid: false, errors: ["Unspecified protocol response status"] };
  const result = validator.validateOperation(
    operationId,
    "response",
    response.input,
    response.status,
  );
  const errors = [...result.errors];
  const req = validator.validateOperation(
    operationId,
    "request",
    originalRequest,
  );
  if (!req.valid && ![400, 401, 403, 404, 422, 428].includes(response.status))
    errors.push(...req.errors);
  if (!result.valid) return { valid: false, errors };
  // A conditional answer (0.100.0) carries validators only: there is no body
  // to hold against the request, and the tag it echoes must be the one the
  // request presented.
  if (response.status === 304) {
    if (request.headers?.["if-none-match"] !== response.input.headers.etag)
      errors.push("304 answer does not echo the presented If-None-Match tag");
    return { valid: errors.length === 0, errors };
  }
  const body = response.input.body ?? {};
  if (response.status < 400 && operationId.includes("SitePreview")) {
    if (body.siteId && body.siteId !== request.path?.siteId)
      errors.push("preview Site mismatch");
    if (
      operationId === "getSitePreview" &&
      body.previewId !== request.path?.previewId
    )
      errors.push("preview identity mismatch");
    if (
      operationId === "getSitePreviewAssetContent" &&
      body.assetId !== request.path?.assetId
    )
      errors.push("preview Asset mismatch");
  }
  if (
    response.status < 400 &&
    [
      "getSiteRollbackComparison",
      "rollbackSitePublication",
      "listSitePublicationHistory",
    ].includes(operationId)
  ) {
    if (body.siteId !== request.path?.siteId)
      errors.push("rollback/history Site mismatch");
    if (
      operationId === "getSiteRollbackComparison" &&
      body.targetBuild.buildId !== request.path?.buildId
    )
      errors.push("rollback target mismatch");
    if (
      operationId === "rollbackSitePublication" &&
      (body.buildId !== request.path?.buildId ||
        body.reason !== request.body?.reason ||
        body.policyConfirmed !== request.body?.policyConfirmed)
    )
      errors.push("rollback intent mismatch");
    if (
      operationId === "deactivateSite" &&
      (body.siteId !== request.path?.siteId ||
        body.reason !== request.body?.reason)
    )
      errors.push("deactivation intent mismatch");
  }
  const c = body.conflict;
  if (c) {
    if (
      operationId !== "applyAiJob" &&
      ((request.path?.documentId ?? request.path?.faqId) !==
        (c.documentId ?? c.faqId) ||
        request.query?.locale !== c.locale)
    )
      errors.push("conflict differs from requested identity/Locale");
    // An import apply replaces the whole body and never asserts an approved
    // basis, so its rejected context reports the current basis as-is. The 412
    // proof is the strong If-Match, exactly like saveWorkingCopy.
    const importApply = operationId === "applyDocumentImport";
    if (
      !importApply &&
      (operationId !== "applyAiJob" ||
        request.body?.expectedApprovedRevision !== undefined) &&
      request.body?.expectedApprovedRevision !== c.expectedApprovedRevision
    )
      errors.push("conflict does not echo request approval basis");
    const versionMatches = importApply
      ? request.headers?.["if-match"] === c.latestETag
      : ["saveWorkingCopy", "saveFaqWorkingCopy", "applyAiJob"].includes(
            operationId,
          )
        ? request.headers?.["if-match"] === c.latestETag
        : request.body?.expectedWorkingCopyVersion ===
          c.latestWorkingCopy.workingCopyVersion;
    if (response.status === 412 && versionMatches)
      errors.push("412 requires false If-Match");
    if (
      response.status === 409 &&
      ["saveWorkingCopy", "saveFaqWorkingCopy"].includes(operationId) &&
      (!versionMatches || c.comparable)
    )
      errors.push(
        "409 draft conflict requires matching version and changed approval context",
      );
    if (
      response.status === 409 &&
      ["createRevision", "createFaqRevision"].includes(operationId) &&
      versionMatches &&
      c.comparable
    )
      errors.push("Revision conflict has no stale basis");
  }
  if (response.status === 428 && request.headers?.["if-match"] !== undefined)
    errors.push("428 requires missing If-Match");
  if (response.status < 400) {
    if (
      [
        "listOrganizationSiteRuntimes",
        "createOrganizationSiteRuntime",
        "getOrganizationSiteRuntime",
        "updateOrganizationSiteRuntime",
        "checkOrganizationSiteRuntimeHealth",
      ].includes(operationId) &&
      body.organizationId !== request.path?.organizationId
    )
      errors.push("SiteRuntime Organization mismatch");
    if (
      [
        "getOrganizationSiteRuntime",
        "updateOrganizationSiteRuntime",
        "checkOrganizationSiteRuntimeHealth",
      ].includes(operationId) &&
      body.runtimeId !== request.path?.runtimeId
    )
      errors.push("SiteRuntime identity mismatch");
    if (
      [
        "listSiteEntrypoints",
        "createSiteEntrypoint",
        "verifySiteEntrypoint",
        "setSitePrimaryEntrypoint",
        "revokeSiteEntrypoint",
        "restoreSiteEntrypoint",
        "releaseSiteEntrypoint",
        "updateSiteSlug",
        "setSiteDefaultRuntime",
      ].includes(operationId) &&
      body.siteId !== request.path?.siteId
    )
      errors.push("SiteEntrypoint Site mismatch");
    if (
      [
        "verifySiteEntrypoint",
        "setSitePrimaryEntrypoint",
        "revokeSiteEntrypoint",
        "restoreSiteEntrypoint",
        "releaseSiteEntrypoint",
      ].includes(operationId) &&
      body.entrypointId !== request.path?.entrypointId
    )
      errors.push("SiteEntrypoint identity mismatch");
    if (
      ["getOrganizationProfile", "updateOrganizationProfile"].includes(
        operationId,
      ) &&
      body.organizationId !== request.path?.organizationId
    )
      errors.push("Organization identity mismatch");
    if (
      ["getApiDefinitionContract", "executeApiDefinitionTryIt"].includes(
        operationId,
      ) &&
      (body.apiDefinitionId !== request.path?.apiDefinitionId ||
        body.revision !== request.path?.revision)
    )
      errors.push("API definition contract/try-it identity mismatch");
    if (
      [
        "getOrganizationAiSettings",
        "replaceOrganizationAiSettings",
        "testOrganizationAiConnection",
        "getOrganizationAiUsage",
      ].includes(operationId) &&
      body.organizationId !== request.path?.organizationId
    )
      errors.push("AI Organization identity mismatch");
    if (
      [
        "getProjectAiSettings",
        "replaceProjectAiSettings",
        "listProjectAiJobs",
        "getProjectAiUsage",
      ].includes(operationId) &&
      body.projectId !== request.path?.projectId
    )
      errors.push("AI Project identity mismatch");
    if (
      ["getSiteAiSettings", "replaceSiteAiSettings"].includes(operationId) &&
      body.siteId !== request.path?.siteId
    )
      errors.push("AI Site identity mismatch");
    if (
      [
        "getSiteDistributionSettings",
        "replaceSiteDistributionSettings",
        "listSiteRedirects",
        "createSiteRedirect",
        "updateSiteRedirect",
      ].includes(operationId) &&
      body.siteId !== request.path?.siteId
    )
      errors.push("Site distribution/redirect Site identity mismatch");
    if (
      operationId === "updateSiteRedirect" &&
      body.redirectId !== request.path?.redirectId
    )
      errors.push("Site redirect identity mismatch");
    if (
      operationId === "replaceSiteDistributionSettings" &&
      (body.robotsDisallowAll !== request.body?.robotsDisallowAll ||
        body.robotsExtraRules !== request.body?.robotsExtraRules ||
        body.llmsTxtEnabled !== request.body?.llmsTxtEnabled ||
        body.llmsFullTxtEnabled !== request.body?.llmsFullTxtEnabled ||
        body.llmsFullMaxBytes !== request.body?.llmsFullMaxBytes ||
        body.markdownEndpointsEnabled !==
          request.body?.markdownEndpointsEnabled ||
        body.mcpEnabled !== request.body?.mcpEnabled)
    )
      errors.push("Site distribution settings mismatch");
    if (operationId === "createOrganizationApiToken") {
      const expectedScope = request.body?.accessScope ?? "read_write";
      if (body.apiToken?.accessScope !== expectedScope)
        errors.push("API token accessScope mismatch");
    }
    if (operationId === "listSiteRedirects") {
      if (body.total < body.items.length)
        errors.push("Site redirect total cannot be less than returned items");
      for (const item of body.items) {
        if (item.siteId !== request.path?.siteId)
          errors.push("Site redirect list Site scope mismatch");
      }
    }
    if (
      ["getAiJob", "cancelAiJob"].includes(operationId) &&
      body.jobId !== request.path?.jobId
    )
      errors.push("AI job identity mismatch");
    if (operationId === "cancelAiJob" && body.status !== "cancelled")
      errors.push("cancelled AI job must report status cancelled");
    if (
      ["getOrganizationAiSettings", "replaceOrganizationAiSettings"].includes(
        operationId,
      )
    ) {
      for (const slot of ["chat", "embedding", "vision"]) {
        if (body[slot] && Object.hasOwn(body[slot], "apiKey"))
          errors.push("AI settings response must never expose apiKey");
      }
      if (
        operationId === "replaceOrganizationAiSettings" &&
        body.enabled !== request.body?.enabled
      )
        errors.push("Organization AI enabled mismatch");
    }
    if (
      operationId === "replaceProjectAiSettings" &&
      (body.authoringEnabled !== request.body?.authoringEnabled ||
        body.knowledgeAssistantEnabled !==
          request.body?.knowledgeAssistantEnabled)
    )
      errors.push("Project AI settings mismatch");
    if (
      operationId === "replaceSiteAiSettings" &&
      (body.hybridSearchEnabled !== request.body?.hybridSearchEnabled ||
        body.readerQaEnabled !== request.body?.readerQaEnabled ||
        body.rateLimitRpm !== request.body?.rateLimitRpm)
    )
      errors.push("Site AI settings mismatch");
    if (
      ["getOrganizationAiUsage", "getProjectAiUsage"].includes(operationId) &&
      (body.totals.totalTokens !==
        body.totals.promptTokens + body.totals.completionTokens ||
        body.totals.requests <
          body.totals.succeededRequests + body.totals.failedRequests)
    )
      errors.push("AI usage totals invariant violated");
    if (
      operationId === "updateOrganizationProfile" &&
      body.authorization.role !== "administrator"
    )
      errors.push(
        "Organization update success requires the Organization administrator role",
      );
    if (
      [
        "getFaq",
        "createFaqLocale",
        "getFaqWorkingCopy",
        "saveFaqWorkingCopy",
        "createFaqRevision",
      ].includes(operationId) &&
      body.faqId !== request.path?.faqId
    )
      errors.push("FAQ identity mismatch");
    if (
      ["getFaqWorkingCopy", "saveFaqWorkingCopy", "createFaqRevision"].includes(
        operationId,
      ) &&
      body.locale !== request.query?.locale
    )
      errors.push("FAQ Locale mismatch");
    if (
      operationId === "createFaq" &&
      body.projectId !== request.path?.projectId
    )
      errors.push("FAQ Project mismatch");
    if (operationId === "listFaqs")
      for (const item of body.items)
        if (item.projectId !== request.path?.projectId)
          errors.push("FAQ list Project mismatch");
    if (operationId === "listFaqRevisions")
      for (const item of body.items)
        if (
          item.faqId !== request.path?.faqId ||
          item.locale !== request.query?.locale ||
          (request.query?.revision !== undefined &&
            item.revision !== request.query.revision)
        )
          errors.push("FAQ revision scope mismatch");
    if (
      [
        "getSite",
        "updateSite",
        "saveSiteDraft",
        "getSiteSources",
        "replaceSiteSources",
        "resolveSiteSources",
        "getSiteNavigation",
        "replaceSiteNavigation",
        "resolveSiteNavigation",
        "getSiteTheme",
        "replaceSiteTheme",
        "resolveSiteTheme",
      ].includes(operationId) &&
      body.siteId !== request.path?.siteId
    )
      errors.push("Site identity mismatch");
    if (
      ["createSite", "getSitePins", "replaceSitePins"].includes(operationId) &&
      body.projectId !== request.path?.projectId
    )
      errors.push("Site Project mismatch");
    if (
      operationId === "replaceSiteSources" &&
      canonical(body.sources) !== canonical(request.body?.sources)
    )
      errors.push("Site sources mismatch");
    if (
      operationId === "replaceSiteNavigation" &&
      canonical(body.nodes) !== canonical(request.body?.nodes)
    )
      errors.push("Site navigation mismatch");
    if (
      operationId === "replaceSiteTheme" &&
      ((request.body?.overrides !== undefined &&
        canonical(body.overrides) !== canonical(request.body.overrides)) ||
        (request.body?.presetKey !== undefined &&
          body.presetKey !== undefined &&
          body.presetKey !== request.body.presetKey) ||
        (request.body?.appearance !== undefined &&
          body.appearance !== undefined &&
          canonical(body.appearance) !== canonical(request.body.appearance)))
    )
      errors.push("Site theme mismatch");
    if (
      operationId === "createSite" &&
      (body.draft.name !== request.body?.name ||
        body.ownerUserId !== request.body?.ownerUserId ||
        body.currentPublicationId !== null)
    )
      errors.push("Site creation mismatch");
    if (
      operationId === "saveSiteDraft" &&
      canonical(body.draft) !== canonical(request.body)
    )
      errors.push("Site draft replacement mismatch");
    if (
      operationId === "updateSite" &&
      body.ownerUserId !== request.body?.ownerUserId
    )
      errors.push("Site owner mismatch");
    if (
      operationId === "replaceSitePins" &&
      canonical(body.siteIds) !== canonical(request.body?.siteIds)
    )
      errors.push("Site pins mismatch");
    if (
      operationId === "listSites" &&
      body.items.some(
        (/** @type {any} */ item) => item.projectId !== request.path?.projectId,
      )
    )
      errors.push("Site list scope mismatch");
    if (operationId.includes("Snippet") && body.snippetId) {
      if (operationId === "createSnippet") {
        if (
          body.projectId !== request.path?.projectId ||
          body.name !== request.body?.name ||
          body.lifecycle !== "active"
        )
          errors.push("Snippet creation identity mismatch");
      } else if (body.snippetId !== request.path?.snippetId)
        errors.push("Snippet identity mismatch");
      if (body.locale !== undefined && body.locale !== request.query?.locale)
        errors.push("Snippet Locale mismatch");
      if (
        operationId === "approveSnippetRevision" &&
        (body.revision !== request.path?.revision ||
          body.approvedAt === null ||
          body.approvedBy === null)
      )
        errors.push("Snippet approval target mismatch");
      if (
        operationId === "saveSnippetDraft" &&
        canonical(body.body) !== canonical(request.body?.body)
      )
        errors.push("Snippet saved body mismatch");
      if (operationId === "archiveSnippet" && body.lifecycle !== "archived")
        errors.push("Snippet archive mismatch");
    }
    if (operationId === "listSnippets")
      for (const item of body.items) {
        if (item.projectId !== request.path?.projectId)
          errors.push("Snippet Project scope mismatch");
      }
    if (["listSnippetRevisions", "listSnippetReferences"].includes(operationId))
      for (const item of body.items) {
        if (item.snippetId !== request.path?.snippetId)
          errors.push("Snippet list scope mismatch");
        if (
          operationId === "listSnippetRevisions" &&
          (item.locale !== request.query?.locale ||
            (request.query?.revision !== undefined &&
              item.revision !== request.query.revision))
        )
          errors.push("Snippet revision filter mismatch");
      }
    if (
      [
        "getEditorial",
        "applyEditorialAction",
        "assignEditorialReviewer",
        "getFaqEditorial",
        "applyFaqEditorialAction",
      ].includes(operationId)
    ) {
      if (
        (body.documentId ?? body.faqId) !==
          (request.path?.documentId ?? request.path?.faqId) ||
        body.locale !== request.query?.locale
      )
        errors.push("editorial identity/Locale mismatch");
      if (
        (body.editorialState === "in_review") !==
          (body.reviewRevision !== null) ||
        (body.editorialState === "approved" && body.approvedRevision === null)
      )
        errors.push("editorial state lacks exact pointer");
      if (
        !body.decisions.every(
          (/** @type {any} */ d, /** @type {number} */ i) =>
            d.sequence === i + 1,
        )
      )
        errors.push("editorial decision order mismatch");
      if (
        ["applyEditorialAction", "applyFaqEditorialAction"].includes(
          operationId,
        )
      ) {
        const d = body.decisions.at(-1),
          action = request.body?.action;
        if (
          !d ||
          d.action !== action ||
          d.revision !== request.body?.revision ||
          d.reason !== (request.body?.reason ?? null)
        )
          errors.push("decision differs from exact requested action");
        const states = {
          submit: "in_review",
          approve: "approved",
          return: "draft",
          archive: "archived",
        };
        if (
          body.editorialState !==
          states[/** @type {keyof typeof states} */ (action)]
        )
          errors.push("wrong editorial transition result");
        if (
          (action === "submit" &&
            body.reviewRevision !== request.body.revision) ||
          (action === "approve" &&
            body.approvedRevision !== request.body.revision)
        )
          errors.push("editorial decision moved exact target");
      }
    }
    if (
      operationId === "listProjectDocuments" &&
      request.query?.subtreeRootNodeId &&
      !request.query?.spaceId
    )
      errors.push("Subtree filter requires a Space");
    if (
      ["createRevision", "createFaqRevision"].includes(operationId) &&
      body.sourceWorkingCopyVersion !== request.body.expectedWorkingCopyVersion
    )
      errors.push("Revision source is not the requested saved version");
    if (["saveWorkingCopy", "saveFaqWorkingCopy"].includes(operationId)) {
      for (const key of [
        operationId === "saveFaqWorkingCopy" ? "question" : "title",
        "audience",
        operationId === "saveFaqWorkingCopy" ? "answer" : "body",
      ])
        if (canonical(body[key]) !== canonical(request.body[key]))
          errors.push("saved content differs from request: " + key);
      if (body.approvedRevision !== request.body.expectedApprovedRevision)
        errors.push("saved approval basis differs from request");
      if (response.input.headers.etag === request.headers?.["if-match"])
        errors.push("successful save did not rotate version");
    }
    if (
      ["getProject", "updateProject", "archiveProject"].includes(operationId) &&
      body.projectId !== request.path?.projectId
    )
      errors.push("Project response identity mismatch");
    if (
      [
        "getSpace",
        "updateSpace",
        "archiveSpace",
        "getSpaceDeletePreflight",
        "deleteSpace",
      ].includes(operationId) &&
      body.spaceId !== request.path?.spaceId
    )
      errors.push("Space response identity mismatch");
    if (
      ["getSpaceTree", "createSpaceFolder", "updateSpaceNode"].includes(
        operationId,
      ) &&
      body.spaceId !== request.path?.spaceId
    )
      errors.push("Space node Space mismatch");
    if (
      operationId === "updateSpaceNode" &&
      body.nodeId !== request.path?.nodeId
    )
      errors.push("Space node identity mismatch");
    if (
      operationId === "duplicateDocument" &&
      body.documentId === request.path?.documentId
    )
      errors.push("Duplicated Document must allocate a new identity");
    if (
      ["getAsset", "updateAsset"].includes(operationId) &&
      body.assetId !== request.path?.assetId
    )
      errors.push("Asset response identity mismatch");
    if (operationId === "createAsset") {
      if (body.projectId !== request.path?.projectId)
        errors.push("Asset parent differs from creation path");
      if (body.currentVersion !== 1)
        errors.push("new Asset must start at version 1");
      if (
        body.name !== request.body?.name ||
        body.defaultAltText !== (request.body?.defaultAltText ?? "")
      )
        errors.push("Asset library metadata differs from request");
    }
    if (operationId === "importAssetFromUrl") {
      if (body.projectId !== request.path?.projectId)
        errors.push("Asset parent differs from creation path");
      if (body.currentVersion !== 1)
        errors.push("new Asset must start at version 1");
      if (
        Object.hasOwn(request.body ?? {}, "name") &&
        body.name !== request.body.name
      )
        errors.push("Asset library metadata differs from request");
      if (body.defaultAltText !== (request.body?.defaultAltText ?? ""))
        errors.push("Asset library metadata differs from request");
    }
    if (operationId === "updateAsset") {
      for (const key of ["name", "defaultAltText"])
        if (
          Object.hasOwn(request.body ?? {}, key) &&
          body[key] !== request.body[key]
        )
          errors.push("updated Asset metadata differs from request: " + key);
    }
    if (
      [
        "replaceAsset",
        "getAssetVersion",
        "getAssetVersionContent",
        "getAssetVersionPreview",
      ].includes(operationId) &&
      body.assetId !== request.path?.assetId
    )
      errors.push("Asset version identity mismatch");
    if (
      [
        "getAssetVersion",
        "getAssetVersionContent",
        "getAssetVersionPreview",
      ].includes(operationId) &&
      body.version !== request.path?.version
    )
      errors.push("Asset version differs from requested exact version");
    if (
      operationId === "getAssetVersionPreview" &&
      body.variant !== request.path?.variant
    )
      errors.push("Preview differs from requested variant");
    if (
      ["createAsset", "replaceAsset"].includes(operationId) &&
      request.body?.content
    ) {
      const bytes = Buffer.from(request.body.content, "base64");
      const digest = createHash("sha256").update(bytes).digest("hex");
      if (
        operationId === "replaceAsset" &&
        (body.mediaType !== request.body.mediaType ||
          body.byteSize !== bytes.length ||
          body.sha256 !== digest)
      )
        errors.push("appended version differs from uploaded content");
    }
    if (
      ["getDocument", "createDocumentVariant"].includes(operationId) &&
      body.documentId !== request.path?.documentId
    )
      errors.push("Document response identity mismatch");
    if (
      operationId === "createSpace" &&
      body.projectId !== request.path?.projectId
    )
      errors.push("Space parent differs from creation path");
    if (
      operationId === "createDocument" &&
      body.spaceId !== request.path?.spaceId
    )
      errors.push("Document Space differs from creation path");
    if (
      ["saveWorkingCopy", "getWorkingCopy", "createRevision"].includes(
        operationId,
      ) &&
      ((body.documentId ?? body.faqId) !==
        (request.path?.documentId ?? request.path?.faqId) ||
        body.locale !== request.query?.locale)
    )
      errors.push("success differs from requested identity/Locale");
    if (
      operationId === "listSpaceTrash" &&
      (body.spaceId !== request.path?.spaceId ||
        body.documents.some(
          (/** @type {any} */ d) => d.spaceId !== request.path?.spaceId,
        ) ||
        body.variants.some(
          (/** @type {any} */ v) => v.spaceId !== request.path?.spaceId,
        ))
    )
      errors.push("listSpaceTrash Space scope mismatch");
    if (
      operationId === "listProjectFaqTrash" &&
      (body.projectId !== request.path?.projectId ||
        body.faqs.some(
          (/** @type {any} */ f) => f.projectId !== request.path?.projectId,
        ) ||
        body.variants.some(
          (/** @type {any} */ v) => v.projectId !== request.path?.projectId,
        ))
    )
      errors.push("listProjectFaqTrash Project scope mismatch");
    if (
      operationId === "listProjectApiDefinitionTrash" &&
      (body.projectId !== request.path?.projectId ||
        body.items.some(
          (/** @type {any} */ d) => d.projectId !== request.path?.projectId,
        ))
    )
      errors.push("listProjectApiDefinitionTrash Project scope mismatch");
    if (
      (operationId.startsWith("list") &&
        operationId !== "listSpaceTrash" &&
        operationId !== "listProjectFaqTrash" &&
        // The bundled CLI inventory is a fixed small array, never a cursor page.
        operationId !== "listCliDownloads") ||
      operationId === "queryAssets"
    ) {
      if (body.items.length > (request.query?.limit ?? 50))
        errors.push("page exceeds limit");
      for (const item of body.items) {
        if (
          ["listProjectDocuments", "listSpaceDocuments"].includes(operationId)
        ) {
          if (request.query?.spaceId && item.spaceId !== request.query.spaceId)
            errors.push("Document Space filter mismatch");
          if (
            request.query?.subtreeRootNodeId &&
            item.documentId !== request.query.subtreeRootNodeId &&
            !(item.ancestorPath ?? []).some(
              (/** @type {any} */ ancestor) =>
                ancestor.nodeId === request.query.subtreeRootNodeId,
            )
          )
            errors.push("Document subtree filter mismatch");
        }
        if (
          operationId === "listProjects" &&
          item.organizationId !== request.query?.organizationId
        )
          errors.push("list Organization scope mismatch");
        if (
          operationId === "listSpaceOwnerCandidates" &&
          request.query?.candidateId &&
          item.id !== request.query.candidateId
        )
          errors.push("candidate identity filter mismatch");
        if (
          ["listSpaces", "listProjectDocuments"].includes(operationId) &&
          item.projectId !== request.path?.projectId
        )
          errors.push("list Project scope mismatch");
        if (
          operationId === "listSpaceDocuments" &&
          item.spaceId !== request.path?.spaceId
        )
          errors.push("list Space scope mismatch");
        if (
          operationId === "listAssets" &&
          item.projectId !== request.path?.projectId
        )
          errors.push("list Project scope mismatch");
        if (operationId === "listProjectAiJobs") {
          if (item.projectId !== request.path?.projectId)
            errors.push("AI job list Project scope mismatch");
          if (request.query?.status && item.status !== request.query.status)
            errors.push("AI job list status filter mismatch");
          if (request.query?.jobType && item.jobType !== request.query.jobType)
            errors.push("AI job list jobType filter mismatch");
        }
        if (operationId === "listProjectTransferJobs") {
          if (item.projectId !== request.path?.projectId)
            errors.push("transfer job list Project scope mismatch");
          if (
            request.query?.direction &&
            item.direction !== request.query.direction
          )
            errors.push("transfer job list direction filter mismatch");
          if (request.query?.status && item.status !== request.query.status)
            errors.push("transfer job list status filter mismatch");
          if (request.query?.jobType && item.jobType !== request.query.jobType)
            errors.push("transfer job list jobType filter mismatch");
        }
        if (
          operationId === "listAssetVersions" &&
          item.assetId !== request.path?.assetId
        )
          errors.push("list Asset scope mismatch");
        if (
          operationId === "queryAssets" &&
          request.query?.mediaType &&
          item.currentVersion.mediaType !== request.query.mediaType
        )
          errors.push("Asset query current version media type mismatch");
        if (
          operationId === "queryAssets" &&
          request.query?.canInsertImage !== undefined &&
          item.currentVersion.image.inspection.canInsertImage !==
            request.query.canInsertImage
        )
          errors.push(
            "Asset query current version insertion capability mismatch",
          );
      }
      if (operationId === "listRevisions") {
        for (const item of body.items)
          if (
            item.documentId !== request.path.documentId ||
            item.locale !== request.query.locale ||
            (request.query.revision !== undefined &&
              item.revision !== request.query.revision)
          )
            errors.push("revision list scope/filter mismatch");
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Canonical JSON for comparing fixture intents, not a durable idempotency store.
 * @param {any} value @returns {string} */
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => JSON.stringify(k) + ":" + canonical(value[k]))
      .join(",")}}`;
  return JSON.stringify(value);
}

/** @param {any} api @param {any} sequence @param {ReturnType<typeof compileAPI>} [validator] */
export function validateSequence(api, sequence, validator = compileAPI(api)) {
  assert(
    ["cursor", "idempotency"].includes(sequence.kind),
    "Unknown sequence kind",
  );
  assert(
    Array.isArray(sequence.exchanges) && sequence.exchanges.length >= 2,
    "Missing sequence exchanges",
  );
  const errors = sequence.exchanges.flatMap(
    (/** @type {any} */ e) => validateExchange(api, e, validator).errors,
  );
  const first = sequence.exchanges[0];
  if (sequence.kind === "cursor") {
    const seen = new Set(),
      cursors = new Set();
    let previousId;
    for (let i = 0; i < sequence.exchanges.length; i++) {
      const current = sequence.exchanges[i],
        previous = sequence.exchanges[i - 1];
      if (
        !current.operationId.startsWith("list") ||
        current.response.status !== 200
      ) {
        errors.push("cursor sequence must contain successful lists");
        continue;
      }
      const query = { ...current.request.query };
      delete query.cursor;
      const initial = { ...first.request.query };
      delete initial.cursor;
      if (
        current.operationId !== first.operationId ||
        canonical(current.request.path) !== canonical(first.request.path) ||
        canonical(query) !== canonical(initial)
      )
        errors.push("cursor scope/filter/limit changed");
      if (
        i === 0
          ? current.request.query?.cursor !== undefined
          : previous.response.input.body.nextCursor === null ||
            current.request.query?.cursor !==
              previous.response.input.body.nextCursor
      )
        errors.push("broken cursor continuation");
      const page = current.response.input.body;
      if (page.nextCursor !== null) {
        if (cursors.has(page.nextCursor)) errors.push("cursor cycle");
        cursors.add(page.nextCursor);
      }
      for (const item of page.items) {
        const id = listIdentity(item);
        if (seen.has(id)) errors.push("duplicate identity across pages");
        if (
          previousId !== undefined &&
          id <= previousId &&
          !first.request.query?.sort &&
          first.request.query?.order !== "desc" &&
          current.operationId !== "listProjectGovernance" &&
          current.operationId !== "listProjectAiJobs" &&
          current.operationId !== "listProjectAnnotationInbox" &&
          current.operationId !== "listSiteRedirects" &&
          current.operationId !== "listApiDefinitions" &&
          current.operationId !== "listApiDefinitionRevisions"
        )
          errors.push("list order is not strictly ascending");
        previousId = id;
        seen.add(id);
      }
    }
    if (sequence.exchanges.at(-1).response.input.body.nextCursor !== null)
      errors.push("incomplete traversal");
  } else {
    for (const current of sequence.exchanges.slice(1)) {
      if (
        !(
          first.operationId.startsWith("create") ||
          first.operationId.startsWith("archive") ||
          first.operationId === "duplicateDocument" ||
          first.operationId === "translateDocumentVariant" ||
          first.operationId === "replaceAsset" ||
          first.operationId === "approveSnippetRevision" ||
          first.operationId === "rollbackSitePublication" ||
          first.operationId === "deactivateSite" ||
          first.operationId === "commitProjectSpaceImport"
        ) ||
        current.operationId !== first.operationId ||
        canonical(current.request.path) !== canonical(first.request.path) ||
        canonical(current.request.query) !== canonical(first.request.query) ||
        current.request.headers?.["idempotency-key"] !==
          first.request.headers?.["idempotency-key"]
      )
        errors.push("replay scope/key changed");
      const same =
        canonical(current.request.body) === canonical(first.request.body);
      // Preview replay retains its immutable context but derives live expiry.
      // Only those two derived fields may differ; identities, snapshot, time,
      // status and response headers retain the ordinary replay guarantees.
      const replayResponse = (/** @type {any} */ response) => {
        const comparable = structuredClone(response);
        if (first.operationId === "createSitePreview") {
          delete comparable.input.body.stale;
          delete comparable.input.body.staleReasons;
        }
        return canonical(comparable);
      };
      if (
        current.response.status < 400 &&
        (!same ||
          first.response.status >= 400 ||
          replayResponse(current.response) !== replayResponse(first.response))
      )
        errors.push("replay differs from original success");
      if (current.response.input.body.code === "IDEMPOTENCY_KEY_REUSED" && same)
        errors.push("reused-key error needs different fingerprint");
      if (
        current.response.input.body.code === "IDEMPOTENCY_IN_PROGRESS" &&
        !same
      )
        errors.push("pending-key error needs same fingerprint");
    }
  }
  return { valid: errors.length === 0, errors };
}

/** @param {any} api @param {any} matrix @param {ReturnType<typeof compileAPI>} [validator] */
export function checkProtocolCases(api, matrix, validator = compileAPI(api)) {
  assert.deepEqual(Object.keys(matrix).sort(), [
    "entries",
    "sequences",
    "version",
  ]);
  assert.equal(matrix.version, 1);
  assert(Array.isArray(matrix.entries) && matrix.entries.length > 0);
  assert(Array.isArray(matrix.sequences) && matrix.sequences.length > 0);
  const ids = new Set();
  const covered = new Set();
  const results = [];
  for (const entry of [...matrix.entries, ...matrix.sequences]) {
    assert.deepEqual(
      Object.keys(entry).sort(),
      (entry.kind
        ? ["id", "kind", "exchanges", "expect"]
        : ["id", "operationId", "request", "response", "expect"]
      ).sort(),
    );
    assert(
      typeof entry.id === "string" && entry.id.length > 0 && !ids.has(entry.id),
      "duplicate/invalid protocol id",
    );
    ids.add(entry.id);
    assert(
      ["valid", "invalid"].includes(entry.expect),
      "unknown protocol expectation",
    );
    /** @type {{valid: boolean, errors: string[]}} */
    const result = entry.kind
      ? validateSequence(api, entry, validator)
      : validateExchange(api, entry, validator);
    assert.equal(
      result.valid,
      entry.expect === "valid",
      `${entry.id}: ${result.errors.join("; ")}`,
    );
    results.push({ id: entry.id, verdict: result.valid ? "valid" : "invalid" });
    if (!entry.kind && entry.expect === "valid")
      covered.add(entry.operationId + ":" + entry.response.status);
  }
  for (const [id, [path, method]] of Object.entries(routes))
    for (const status of Object.keys(api.paths[path][method].responses).filter(
      (s) => Number(s) >= 400,
    ))
      assert(
        covered.has(id + ":" + status),
        `Missing protocol error fixture ${id}:${status}`,
      );
  return {
    cases: matrix.entries.length,
    sequences: matrix.sequences.length,
    results,
  };
}
