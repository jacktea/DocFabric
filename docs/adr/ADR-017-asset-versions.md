# ADR-017 — Asset identity, immutable versions and default AltText

Status: Accepted, 2026-10-20, P1-T007. Extends ADR-001/002/003/010.

## Decision

An Asset is a Project-owned library identity (`assetId`, `name`,
`defaultAltText`) with an append-only history of immutable versions. OpenAPI
0.10.0 adds `GET/POST /projects/{projectId}/assets`, `GET/PATCH
/assets/{assetId}`, `GET/POST /assets/{assetId}/versions`,
`GET /assets/{assetId}/versions/{version}` and
`GET /assets/{assetId}/versions/{version}/content`. The exact reference
identity pinned by publication resolution is `(assetId, version)`, matching the
Publication `asset`/`assetBinding` contract and the KDoc `image.attrs.assetId`
reference. The identity never changes Project (storage trigger).

Replacement (`replaceAsset`) allocates exactly `currentVersion + 1` under the
locked identity row, writes the bytes under a new version-specific object key
(`<prefix>projects/<projectId>/assets/<assetId>/<version>-<sha256>`) and
commits the version row, its replay record and the identity's rotated
concurrency basis in one transaction. Earlier versions keep their bytes, digest,
media type and object; nothing rewrites a Document reference, Revision or
Publication. There is no delete, restore or in-place overwrite, and no Asset
editorial state machine: library resources are not reviewed content.

`defaultAltText` is library metadata changed by `updateAsset` under a strong
If-Match on the Asset representation (which includes `currentVersion`, so
appending a version also fails stale If-Matches). A Document `image` node keeps
its own `altText` override — an empty string is an explicit override — and the
server never writes the library default into references; publication
resolution snapshots the effective text (override, else the default at
resolution time) per ADR-001/003.

Bytes travel as standard padded base64 inside the JSON request/response
(`Base64Content`, decoded size 1..8 MiB; the transport cap for the two upload
routes is 12 MiB). The server derives `byteSize` and `sha256`; callers cannot
supply them. `getAssetVersionContent` fetches the object by the committed key
and refuses to answer when size or digest differ from the metadata (500), so
a tampered or swapped object is never served as the referenced version. This
in-band JSON representation keeps every existing contract check (fixtures,
codegen replay, live schema validation) applicable; a streaming or presigned
binary delivery for the Phase 2 picker and the Phase 3 build is a later
contract extension, not an implicit behavior of these operations.

Authorization follows ADR-010 at Project scope: every admitted Project member
reads the library (no per-asset ACL); `createAsset`, `replaceAsset` and
`updateAsset` require the Project-scope `edit` action (administrator, editor,
reviewer). Space and Document grants do not reach Project-level resources and
Organization roles never admit. An archived Project freezes all three writes
with 409 ARCHIVED; reads stay available. Absent, foreign and invisible Assets
share one masked 404.

Failure recovery: the object is written before any metadata insert, and the
version row, replay record and token rotation commit together. A storage
failure answers 503 `STORAGE_UNAVAILABLE` with no identity, version or replay
record, so the same Idempotency-Key may be retried. A database failure after the
object write rolls back and the session's compensating delete removes the new
object; an object orphaned by a crash in that window is unreferenced and never
served. Both POSTs persist 24-hour exact replays scoped to principal, path
parent and key with canonical-JSON fingerprints; replay rechecks permission and
archive first. Lists use the shared 15-minute permission-generation snapshot
cursors ordered by `assetId` / `version` ascending.

The object store is reached through a dependency-free SigV4 path-style client
(`backend/internal/storage`) configured from the standard AWS variables
(`AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`) plus `DOCFABRIC_S3_BUCKET`/`DOCFABRIC_S3_PREFIX`. The
server requires it, verifies/creates the bucket at startup with bounded retry
(RustFS answers `/health` before its S3 API is ready) and reports it in
`/readyz`. Local infrastructure stays RustFS per the 2026-10-19 decision;
production stays S3-compatible.

## Validation

Actual PostgreSQL, RustFS and HTTP evidence (986 contract-validated live
responses), failure repairs and the separate self-review are recorded in
`docs/issues/evidence/P1-T007.md`; offline fixtures are contract evidence only.
No UI, Snippet, publication, search or translation behavior is delivered.
