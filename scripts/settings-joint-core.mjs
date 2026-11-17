// P2-T052: run both settings browser journeys against one live Publication.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import {
  setupActivePublication,
  verifySpaceSettingsBrowser,
} from "./space-settings-browser.mjs";
import { verifyOrganizationSettingsBrowser } from "./organization-settings-browser.mjs";
import {
  verifyVersionManagementArchivedProject,
  verifyVersionManagementBrowser,
} from "./version-management-browser.mjs";

/** @typedef {Parameters<typeof verifySpaceSettingsBrowser>[0] & {member: Parameters<typeof setupActivePublication>[0], faqAnswer: unknown}} Options */

const key = () => ({ "Idempotency-Key": randomUUID() });
/** @param {string | Buffer} data */
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** @param {Options} options */
export async function verifyJointSettings(options) {
  const {
    base,
    projectId,
    spacePublic,
    spacePrivate,
    publishedDocument,
    sql,
    admin,
    member,
  } = options;
  const project = "/projects/" + projectId;
  const space = "/spaces/" + spacePublic;
  const profile = "/organizations/query-org";

  /** @param {number} status @param {Parameters<typeof admin>} request */
  async function checked(status, ...request) {
    const result = await admin(...request);
    assert.equal(
      result.status,
      status,
      `${request[0]} ${request[1]}: ${JSON.stringify(result.body)}`,
    );
    return result;
  }

  // Verify both role hierarchies with the same principal and current validators.
  // The disposable fixtures set roles directly. Core evaluates each request.
  const originalOrg = await member("GET", profile);
  assert.equal(originalOrg.status, 200);
  const originalOrgRole = originalOrg.body.authorization.role;
  const permissions = [];
  try {
    for (const [orgRole, projectRole] of [
      ["viewer", "administrator"],
      ["administrator", "viewer"],
      ["editor", "editor"],
      ["reviewer", "reviewer"],
    ]) {
      sql(`UPDATE organization_memberships SET role='${orgRole}' WHERE organization_id='query-org' AND user_id='member-user';
        UPDATE project_memberships SET role='${projectRole}' WHERE project_id='${projectId}' AND user_id='member-user';`);
      const organization = await member("GET", profile);
      const currentSpace = await member("GET", space);
      assert.equal(organization.status, 200);
      assert.equal(currentSpace.status, 200);
      assert.equal(organization.body.authorization.role, orgRole);
      assert.equal(currentSpace.body.authorization.role, projectRole);
      assert.match(organization.etag ?? "", /^"[^"]+"$/);
      assert.match(currentSpace.etag ?? "", /^"[^"]+"$/);
      const orgWrite = await member(
        "PATCH",
        profile,
        { name: organization.body.name },
        { "If-Match": organization.etag ?? "" },
      );
      const spaceWrite = await member(
        "PATCH",
        space,
        { name: currentSpace.body.name },
        { "If-Match": currentSpace.etag ?? "" },
      );
      assert.equal(orgWrite.status, orgRole === "administrator" ? 200 : 403);
      assert.equal(
        spaceWrite.status,
        projectRole === "administrator" ? 200 : 403,
      );
      if (orgWrite.status === 200)
        assert.equal(orgWrite.etag, organization.etag);
      if (spaceWrite.status === 200)
        assert.equal(spaceWrite.etag, currentSpace.etag);
      permissions.push({
        organizationRole: orgRole,
        projectRole,
        organizationPatch: orgWrite.status,
        spacePatch: spaceWrite.status,
      });
    }
  } finally {
    sql(`UPDATE organization_memberships SET role='${originalOrgRole}' WHERE organization_id='query-org' AND user_id='member-user';
      UPDATE project_memberships SET role='editor' WHERE project_id='${projectId}' AND user_id='member-user';`);
  }
  console.log("P2-T052 PERMISSIONS " + JSON.stringify(permissions));

  const { faqId } = (
    await checked(
      201,
      "POST",
      project + "/faqs",
      {
        locale: "zh",
        question: "Settings acceptance FAQ",
        audience: "Public",
        answer: options.faqAnswer,
      },
      key(),
    )
  ).body;
  const faq = "/faqs/" + faqId;
  const working = (await checked(200, "GET", faq + "/draft?locale=zh")).body;
  const { revision } = (
    await checked(
      201,
      "POST",
      faq + "/revisions?locale=zh",
      {
        expectedWorkingCopyVersion: working.workingCopyVersion,
        expectedApprovedRevision: working.approvedRevision,
      },
      key(),
    )
  ).body;
  const editorial = faq + "/editorial?locale=zh";
  let state = await checked(200, "GET", editorial);
  for (const action of ["submit", "approve"]) {
    state = await checked(
      200,
      "POST",
      editorial,
      {
        action,
        revision,
        expectedApprovedRevision: state.body.approvedRevision,
      },
      { ...key(), "If-Match": state.etag ?? "" },
    );
  }
  assert.equal(state.body.approvedRevision, revision);
  const { categoryId } = (
    await checked(
      201,
      "POST",
      project + "/faq-categories",
      {
        name: "Settings acceptance category",
      },
      key(),
    )
  ).body;
  const assignments = await checked(200, "GET", faq + "/categories");
  await checked(
    200,
    "POST",
    faq + "/categories",
    { categoryIds: [categoryId] },
    { ...key(), "If-Match": assignments.etag ?? "" },
  );

  const head = await setupActivePublication(
    admin,
    project,
    spacePublic,
    publishedDocument,
    categoryId,
  );
  const reader = "/public/sites/" + head.siteId + "/publication";
  assert.equal((await fetch(base + reader)).status, 401);

  /** @param {string} phase */
  async function observe(phase) {
    const active = (await checked(200, "GET", reader)).body;
    assert.equal(active.publicationId, head.publicationId);
    assert.equal(active.buildId, head.buildId);
    const document = active.manifest.documents.find(
      (/** @type {{documentId: string}} */ entry) =>
        entry.documentId === publishedDocument,
    );
    assert(document);
    const entry = active.manifest.faqs.find(
      (/** @type {{faqId: string}} */ item) => item.faqId === faqId,
    );
    assert(entry);
    assert.equal(entry.revision, revision);
    const resource = await checked(
      200,
      "GET",
      reader + "/resources?path=" + encodeURIComponent(entry.payload.path),
    );
    const { content, sha256: declaredDigest } = resource.body;
    const faqPayloadSha256 = sha256(Buffer.from(content, "base64"));
    assert.equal(faqPayloadSha256, declaredDigest);
    assert.equal(faqPayloadSha256, entry.payload.sha256);
    const { activation, artifact, contentRows } = JSON.parse(
      sql(`
      SELECT jsonb_build_object(
        'activation', (SELECT to_jsonb(h) FROM site_activation_heads h WHERE site_id='${head.siteId}'),
        'artifact', (SELECT jsonb_build_object('sha256', sha256, 'byteSize', byte_size, 'mediaType', media_type)
          FROM publication_build_artifacts WHERE build_id='${head.buildId}'),
        'contentRows', jsonb_build_object(
          'document', (SELECT to_jsonb(d) FROM documents d WHERE id='${publishedDocument}'),
          'documentLocales', (SELECT jsonb_agg(v ORDER BY locale) FROM document_variants v WHERE document_id='${publishedDocument}'),
          'documentWorkingCopy', (SELECT jsonb_agg(w ORDER BY locale) FROM document_working_copies w WHERE document_id='${publishedDocument}'),
          'documentRevisions', (SELECT jsonb_agg(r ORDER BY locale,revision_no) FROM document_revisions r WHERE document_id='${publishedDocument}'),
          'faq', (SELECT to_jsonb(f) FROM faqs f WHERE id='${faqId}'),
          'faqLocales', (SELECT jsonb_agg(v ORDER BY locale) FROM faq_variants v WHERE faq_id='${faqId}'),
          'faqWorkingCopy', (SELECT jsonb_agg(w ORDER BY locale) FROM faq_working_copies w WHERE faq_id='${faqId}'),
          'faqRevisions', (SELECT jsonb_agg(r ORDER BY locale,revision_no) FROM faq_revisions r WHERE faq_id='${faqId}')
        )
      )::text;`),
    );
    assert.equal(activation.build_id, head.buildId);
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
    assert(artifact.byteSize > 0);
    /** @type {Record<string, string>} */
    const contentSha256 = {};
    for (const [name, rows] of Object.entries(contentRows)) {
      assert(rows, `Expected populated PostgreSQL data for ${name}`);
      contentSha256[name] = sha256(JSON.stringify(rows));
    }
    const evidence = {
      ...head,
      activation,
      manifestSha256: sha256(JSON.stringify(active.manifest)),
      artifact,
      publishedDocument,
      documentRevision: document.revision,
      faqId,
      faqRevision: revision,
      faqPayloadSha256,
      contentSha256,
    };
    console.log(
      "P2-T052 PUBLICATION " + JSON.stringify({ phase, ...evidence }),
    );
    return evidence;
  }

  /** @param {string} phase */
  async function observeSettings(phase) {
    const spaceRead = await checked(200, "GET", space);
    const orgRead = await checked(200, "GET", profile);
    const values = {
      space: {
        id: spacePublic,
        defaultLocale: spaceRead.body.defaultLocale,
        defaultAudience: spaceRead.body.defaultAudience,
      },
      organization: {
        id: "query-org",
        name: orgRead.body.name,
        description: orgRead.body.description,
      },
    };
    assert.deepEqual(
      JSON.parse(
        sql(`SELECT jsonb_build_object(
        'space', (SELECT jsonb_build_object('id', id, 'defaultLocale', default_locale, 'defaultAudience', default_audience)
          FROM spaces WHERE id='${spacePublic}'),
        'organization', (SELECT jsonb_build_object('id', id, 'name', name, 'description', description)
          FROM organizations WHERE id='query-org')
      )::text;`),
      ),
      values,
    );
    assert.match(spaceRead.etag ?? "", /^"[^"]+"$/);
    assert.match(orgRead.etag ?? "", /^"[^"]+"$/);
    const evidence = {
      space: { ...values.space, etag: spaceRead.etag },
      organization: { ...values.organization, etag: orgRead.etag },
    };
    console.log(
      "P2-T052 PERSISTENCE " + JSON.stringify({ phase, ...evidence }),
    );
    return evidence;
  }

  const before = await observe("before-settings");
  const initialSettings = await observeSettings("before-settings");
  await verifySpaceSettingsBrowser({ ...options, activePublication: head });
  const afterSpace = await observeSettings("after-space-settings");
  assert.equal(afterSpace.space.defaultLocale, "ja-JP");
  assert.equal(afterSpace.space.defaultAudience, "Internal");
  assert.notEqual(afterSpace.space.etag, initialSettings.space.etag);
  assert.deepEqual(afterSpace.organization, initialSettings.organization);
  assert.deepEqual(await observe("after-space-settings"), before);

  await verifyVersionManagementBrowser({
    ...options,
    spaceId: spacePublic,
    documentId: publishedDocument,
    activePublication: head,
  });
  assert.deepEqual(await observe("after-version-management"), before);

  await verifyOrganizationSettingsBrowser({
    ...options,
    spaceId: spacePublic,
    documentId: publishedDocument,
    activePublication: head,
  });
  const afterOrg = await observeSettings("after-organization-settings");
  assert.equal(afterOrg.organization.name, "资料验收组织");
  assert.notEqual(afterOrg.organization.etag, afterSpace.organization.etag);
  assert.deepEqual(afterOrg.space, afterSpace.space);
  assert.deepEqual(await observe("after-organization-settings"), before);

  const archivedSpace = await checked(
    200,
    "POST",
    space + "/archive",
    undefined,
    key(),
  );
  const spaceReject = await checked(
    409,
    "PATCH",
    space,
    { defaultLocale: "de-DE" },
    { "If-Match": archivedSpace.etag ?? "" },
  );
  assert.equal(spaceReject.body.code, "ARCHIVED");
  assert.deepEqual(await observe("after-serving-space-archive"), before);
  await checked(200, "POST", project + "/archive", undefined, key());
  const otherSpace = "/spaces/" + spacePrivate;
  const projectFrozen = await checked(200, "GET", otherSpace);
  assert.equal(projectFrozen.body.lifecycle, "active");
  const projectReject = await checked(
    409,
    "PATCH",
    otherSpace,
    { defaultLocale: "de-DE" },
    { "If-Match": projectFrozen.etag ?? "" },
  );
  assert.equal(projectReject.body.code, "ARCHIVED");
  assert.deepEqual(await observe("after-project-archive"), before);
  await verifyVersionManagementArchivedProject({
    ...options,
    spaceId: spacePublic,
    documentId: publishedDocument,
    activePublication: head,
  });
  console.log(
    "PASS P2-T052: both settings journeys and archive preserve one live Active Publication and its pinned content",
  );
}
