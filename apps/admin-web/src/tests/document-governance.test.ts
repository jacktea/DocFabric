import { test } from "node:test";
import assert from "node:assert/strict";
import { FixtureEditorService } from "../fixtures/editorFixture.ts";
import { EditorSession } from "../editor/editorSession.ts";
import {
  EditorError,
  HttpEditorService,
  type DocumentGovernance,
} from "../services/editorService.ts";

async function fixture(scenario = "") {
  const service = new FixtureEditorService(scenario);
  return {
    service,
    session: new EditorSession(service, await service.load("doc-1", "zh-CN")),
  };
}

test("Governance fixture: due date marks review due and owner metadata is editable", async () => {
  const { service, session } = await fixture();
  const initial = session.governance.value;
  assert.equal(initial.needsReview, true);
  assert.equal(initial.expired, false);
  assert.equal(initial.ownerUserId, "user-lf");
  const updated = await session.updateGovernance({
    ownerUserId: "user-admin",
    reviewDate: initial.reviewDate,
    expirationDate: initial.expirationDate,
  });
  assert.equal(updated.ownerUserId, "user-admin");
  assert.equal(session.snapshot.document.ownerUserId, "user-admin");
  assert.notEqual(session.governance.etag, '"demo-gov-v1"');
  assert.equal(service.snapshot?.governance.value.ownerUserId, "user-admin");
});

test("Governance fixture: no-op does not rotate ETag, conflict and invalid dates fail", async () => {
  const { session } = await fixture();
  const before = session.governance.etag;
  const current = session.governance.value;
  await session.updateGovernance({
    ownerUserId: current.ownerUserId,
    reviewDate: current.reviewDate,
    expirationDate: current.expirationDate,
  });
  assert.equal(session.governance.etag, before);
  await assert.rejects(
    () =>
      session.updateGovernance({
        ownerUserId: current.ownerUserId,
        reviewDate: "2026-02-30",
        expirationDate: null,
      }),
    (error: unknown) => error instanceof EditorError && error.status === 422,
  );
  await assert.rejects(
    () =>
      session.updateGovernance({
        ownerUserId: "not-a-member",
        reviewDate: null,
        expirationDate: null,
      }),
    (error: unknown) => error instanceof EditorError && error.status === 422,
  );
  const conflict = await fixture("conflict");
  await assert.rejects(
    () =>
      conflict.session.updateGovernance({
        ownerUserId: null,
        reviewDate: null,
        expirationDate: null,
      }),
    (error: unknown) => error instanceof EditorError && error.status === 412,
  );
});

test("Governance fixture: viewers and archived Documents stay read-only", async () => {
  const viewer = await fixture("viewer");
  assert.equal(viewer.session.writable, false);
  await assert.rejects(
    () =>
      viewer.session.updateGovernance({
        ownerUserId: null,
        reviewDate: null,
        expirationDate: null,
      }),
    (error: unknown) => error instanceof Error,
  );
  const archived = await fixture("archived");
  assert.equal(archived.session.governance.value.documentId, "doc-1");
  assert.equal(archived.session.writable, false);
  await assert.rejects(
    () =>
      archived.session.updateGovernance({
        ownerUserId: null,
        reviewDate: null,
        expirationDate: null,
      }),
    (error: unknown) => error instanceof Error,
  );
  const archivedService = new FixtureEditorService("archived");
  await archivedService.load("doc-1", "zh-CN");
  await assert.rejects(
    () =>
      archivedService.updateGovernance(
        "doc-1",
        { ownerUserId: null, reviewDate: null, expirationDate: null },
        '"demo-gov-v1"',
      ),
    (error: unknown) => error instanceof EditorError && error.status === 409,
  );
});

test("HttpEditorService: governance reads and writes the exact subresource with If-Match", async () => {
  const { service } = await fixture();
  const snapshot = service.snapshot!;
  const requests: { path: string; init: RequestInit }[] = [];
  const transport: typeof fetch = async (input, init = {}) => {
    const path = String(input);
    requests.push({ path, init });
    const value: DocumentGovernance = {
      documentId: "doc-1",
      ownerUserId: "user-admin",
      reviewDate: "2026-01-01",
      expirationDate: null,
      needsReview: true,
      expired: false,
      evaluatedOn: "2026-11-15",
    };
    return new Response(JSON.stringify(value), {
      headers: { ETag: '"governance-token"' },
    });
  };
  const api = new HttpEditorService(
    "https://core.invalid",
    "test-token",
    transport,
  );
  const loaded = await api.getGovernance("doc-1");
  assert.equal(loaded.value.documentId, "doc-1");
  assert.equal(loaded.etag, '"governance-token"');
  const updated = await api.updateGovernance(
    "doc-1",
    {
      ownerUserId: "user-admin",
      reviewDate: "2026-01-01",
      expirationDate: null,
    },
    loaded.etag,
  );
  assert.equal(updated.value.needsReview, true);
  assert.equal(
    requests[0].path,
    "https://core.invalid/documents/doc-1/governance",
  );
  assert.equal(
    requests[1].path,
    "https://core.invalid/documents/doc-1/governance",
  );
  assert.equal(requests[1].init.method, "PUT");
  assert.equal(
    new Headers(requests[1].init.headers).get("If-Match"),
    '"governance-token"',
  );
  assert.deepEqual(JSON.parse(String(requests[1].init.body)), {
    ownerUserId: "user-admin",
    reviewDate: "2026-01-01",
    expirationDate: null,
  });
  assert.equal(snapshot.governance.value.documentId, "doc-1");
});
