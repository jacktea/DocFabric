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
Publication. Versions support append and exact reads. Library resources have no editorial state machine. The P2-T035 amendment below defines the conditional retirement path for the entire identity.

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

## P2-T035 project cleanup amendment

Accepted 2026-11-12. A Project administrator may scan the library, inspect
the frozen set of candidate identities and separately confirm permanent
retirement. A scan never deletes bytes or metadata. Every candidate is
rechecked against current references and the scanned metadata basis. A
replacement, rename or new reference makes that candidate ineligible.
Versions created during the 15 minutes preceding the scan are excluded,
including uploads awaiting their first editorial save.

The 0038 migration indexes Asset IDs from all retained Document, FAQ and
Snippet working copies and revisions, Publication manifests and independent
FAQ payloads. Previews retain their underlying immutable Publication. A
Snippet dependency is covered by its own saved content, including retained
exact revisions. API payloads carry an OpenAPI contract without a DocFabric
Asset binding. Backfill and write triggers commit together. The ledger
records source keys internally. The API discloses only library candidates
and cleanup dispositions. Project access is checked on every read or
command. The Worker rechecks Project lifecycle and the confirmer's effective
administrator role before retiring each identity.

Reference inserts and retirement serialize on the Asset row. An accepted
retirement commits all version keys to a durable journal, removes the
library rows and invalidates affected Asset list snapshots atomically.
Existing create replays retain their key and return a masked 404 for a
retired identity during their original replay window. A later write that
adds a retired Asset ID receives a validation issue with code
`asset_unavailable`. Editors preserve the attempted content for repair.

The Worker scans at most 200 identities per step. It retires one identity
per transaction and reclaims one exact object per storage request in a
separate loop from builds. Each committed retirement emits the existing
Asset and Asset-version delete event and paired Core audit records under
`asset-cleanup-retire`. The journal records job actors, candidate outcomes,
object attempts and completed deletions. Reclamation starts after the
metadata transaction commits. Repeated deletion of a missing object is
idempotent. Failed object requests pause the job after bounded attempts
and resume from the recorded keys on administrator retry, including after
archive for keys whose retirement already committed. This uses the
same unversioned S3-compatible bucket as the library.

## P2-T036 Project asset query

Accepted 2026-11-12. OpenAPI 0.49.0 adds `queryAssets` at
`GET /projects/{projectId}/assets/query`. It returns each page's library
metadata and current version number, declared media type, size and creation
time. The first version's creation time is the addition time. The highest
committed version supplies the current summary and media-type filter. The
version's creation time determines recent order, so editing a library name
or default AltText does not change that time.

PostgreSQL filters the Project and applies literal, case-insensitive substring
matching to name and library default AltText. It uses the database locale for
case folding. Name sorting uses the bytewise `C` collation. Name defaults to
ascending; size, addition time and current version time default to descending.
The Asset ID always breaks ties in ascending bytewise order. One statement
reads identities and both versions at a consistent committed snapshot. It
limits the result to the page plus one lookahead row. The query uses the
existing Project/Asset and Asset/version indexes; it reads metadata only and
does not fetch storage objects.

Migration 0039 stores an opaque random handle, Project and principal IDs,
the Organization permission generation, a fingerprint of the effective role
and normalized query (including the page size), the last sort value and Asset
ID, and the original expiry. Each request performs normal Project admission
before checking its cursor. The first page starts a fixed 15-minute window
using the database clock. Descendant cursors inherit the same expiry. Successful
queries prune at most 100 expired handles at a time. Malformed, expired,
foreign and otherwise mismatched handles return `400 INVALID_CURSOR` after
admission. A revoked member receives the usual masked `404`.

A cursor is a position in live data. With no intervening changes, every match
is visited once. Concurrent changes to membership or sort values can cause
missed or repeated rows; clients restart the query when they need a fresh
traversal. P2-T035 retirement removes a row from subsequent queries as soon
as retirement commits. A cursor remains usable even when its boundary Asset
was retired because it stores the sort value and ID independently. The legacy
identity and version lists keep their snapshot and retirement invalidation
behavior. The exact version and original byte operations keep their existing
contracts. P2-T037 owns image capability, dimensions and derived previews.

## P2-T037 exact-version image inspection and previews

The generation budget is one source per Worker process at a time. Original
input is at most 8 MiB. Raster decode accepts at most 16 million pixels and
8192 pixels per side, with at most 128 MiB of decoded pixel storage (8 bytes
per pixel). Raster dimensions come from the source header, with no orientation
transform. Previews preserve aspect ratio without upscaling. The thumbnail
fits 320 × 320 (102,400 pixels, at most 256 KiB of PNG). The large preview
fits 1600 × 1600 (2,560,000 pixels, at most 2 MiB of PNG). Encoding may
downscale further to fit the byte budget. Both variants are raster PNG.
Decode and conversion run in a credential-free subprocess with a five-second
deadline, a 224 MiB Go heap target and bounded input and output. The heap
target supplements the input, pixel, SVG complexity and concurrency bounds.

OpenAPI 0.50.0 adds `image` to the exact-version metadata GET and the
current-version query summary. `canInsertImage` optionally filters the
query before pagination and is bound to the cursor. Omitting the filter
preserves the prior cursor fingerprint. Inspection can change membership
between pages. It is independent of the version's declared MIME and reports
the detected format, content status, and dimensions when known. Source
dimensions for SVG require two positive unitless or px lengths. A viewBox
sets preview proportions without supplying intrinsic pixel dimensions.
Static PNG, JPEG, WebP and checked SVG can qualify for image insertion.
Animated WebP and recognized legacy formats remain available through the
original bytes operation. PDF recognition uses the header and end marker
for attachment classification. The existing upload API still stores
originals under its existing contract.

SVG inspection caps input at 512 KiB, XML tokens at 16,000 and nesting at 64. The renderer takes a restricted set of SVG drawing elements from the
normalized XML stream. It has no filesystem, URL or font resolver. DTDs,
non-declaration processing instructions, active elements, stylesheets and
external links are rejected before rasterization. Local fragment paint
references may be rendered. Safe features outside the supported drawing
subset, such as SVG text, can report `unsupportedSvg` for the preview.
SVG source XML is never returned by the preview operation. The WebP
decoder checks both canvas and frame dimensions before full decode.

`GET /assets/{assetId}/versions/{version}/previews/{variant}` applies
the same live Project admission and exact identity lookup as the original
read. The variants are `thumbnail` and `large`. The endpoint returns a
200 with metadata and state. Only `ready` includes Base64 PNG, with its
own byte count, dimensions and SHA-256. Both dimensions and digest are
verified before return. Unavailable or altered derived storage returns 503. All responses use `Cache-Control: no-store`. Neither operation sends
the object key or a URL. Archive preserves authorized reads and background
derivation, and the existing Project write rules still apply.

Forward migration 0040 adds an exact-version queue, attempt records and a
backfill cursor. New versions enqueue in the insert transaction. A Worker
advances the historic cursor in committed batches of at most 100. Each
generation reserves two distinct keys and a 30-second lease in PostgreSQL
before writing storage. The Worker takes the Asset key-share lock before the
job lock and rechecks the attempt. It verifies the source size and digest
before invoking the subprocess. There are three total generation attempts,
with one- and two-second backoff for recorded transient failures. Expired
leases can be reclaimed after process failure. A single transaction exposes
both receipts and their inspection after both PUTs are acknowledged. An
earlier attempt cannot overwrite the keys selected by a later one.

Retirement and derivative PUTs serialize on the Asset identity. Retirement
copies acknowledged and potentially written keys into the existing cleanup
journal, tagged with variant and generation attempt, then cascades away
the derivative state in the same transaction that retires the originals.
Partially written pairs remain inaccessible and are reclaimed with the
version. Original and derived DELETEs share the existing bounded retry and
administrator retry mechanism. Ambiguous PUTs retain an internal tombstone.
A Worker rechecks at most one due tombstone per cleanup iteration, with a
five-minute first check and 24-hour checks after a successful DELETE.
Recheck failures retry after five minutes. This handles storage writes that
complete after the client disconnects and after retirement already deleted
the key. Authorized reads stop at retirement commit. Publication and
rollback continue to pin and verify the exact immutable source bytes.

## P2-T039 flat Project folders and the batch move

A Project member may organize the Asset library into first-level folders.
Folders are Project-scoped rows with a stable `assetFolderId`, a display name
and a metadata basis. They are flat: there is no parent, no depth, no tree and
no recursive delete. They are library organization only — never an ACL,
Collection membership, Site navigation, publication structure or Document
concept. The existing Project-scope read (`any member`, archived included) and
write (`administrator`/`editor`/`reviewer`, unarchived) rules already cover
every folder operation, so no new permission, role or grant exists.

An Asset has one nullable primary location. `assets.folder_id` is guarded by a
composite foreign key on `(project_id, folder_id)`, so an Asset can only
reference a folder of its own Project and a folder holding Assets cannot be
deleted. Names are trimmed of surrounding Unicode whitespace by Core and unique
per Project case-insensitively in the database locale (`lower(name)`), which is
the same comparison the search path uses. A duplicate is
`409 ASSET_FOLDER_NAME_CONFLICT`; a non-empty delete is
`409 ASSET_FOLDER_NOT_EMPTY` and is decided by both a locked count and the
foreign key, so a concurrent upload or move cannot orphan or delete Assets.

`moveAssets` is all-or-nothing for one page-sized batch. The body names exact
`assetId`s plus the library metadata basis each client read from
`queryAssets`; any absent, retired or cross-Project Asset is a masked 404, any
changed basis is `412 RESOURCE_CONFLICT` with one `errors[]` pointer per
offending `items[i]`, and nothing is written. Locks are taken in Asset-ID order
so concurrent batches cannot deadlock. A successful move rewrites only
`folder_id` and rotates the metadata basis; the Asset identity, every immutable
version, object key, digest, inspection, preview, AltText default, Document/FAQ
reference and pinned Publication version are untouched. Cleanup confirmation
therefore observes the rotated basis exactly like any other concurrent library
edit, and the retired-identity checks are unchanged.

`queryAssets` gains `folderId` (one exact folder) and `scope=ungrouped`
(Assets without a folder), mutually exclusive, both bound into the cursor
fingerprint so a continuation cannot silently change the folder. Items carry
the current `folderId`/`folderName` and the metadata basis. "最近添加" needs no
new filter: it is `sort=addedAt&direction=desc`. `listAssetFolders` returns the
flat navigation with an accurate per-folder count and the ungrouped count, all
in the same authorized Project scope as the query. `getAssetFolder` exposes the
representation ETag that `renameAssetFolder` requires; renames keep the id.

Folder create/rename/delete and the move produce the existing paired private
change/audit events under the new `asset_folder` source kind and the
`asset-folder-create`/`asset-folder-update`/`asset-folder-delete`/`asset-move`
mutations. Both search projections classify `asset_folder` as irrelevant: a
folder never enters projected text or reader content. Migration 0041 adds the
folder table, the nullable location, the composite foreign key and the two
24-hour replay tables; no existing Asset row is rewritten and every existing
Asset starts "未分组".

## P2-T040 strict console upload and full-screen viewing

The console declares exactly five management upload capabilities: PNG, JPEG,
WebP, SVG and PDF, under the existing 8 MiB decoded limit. Because P2-T037
inspection is asynchronous, `createAsset` and `replaceAsset` gain an optional
`validation` field whose only value is `adminMedia`. In that mode Core
synchronously confirms the decoded bytes are one of the five types, match the
declared media type, and decode or parse before writing any object or
metadata. Raster input requires positive dimensions and a full decode within
the 8192-side / 16-million-pixel bounded canvas (larger headers are accepted
and the Worker records `budgetExceeded` instead of previewing them). SVG
requires a complete, well-formed XML document whose root element is `<svg>` in
any namespace. PDF requires the same `%PDF-` header and `%%EOF` end marker as
the renderer. Rejections are `422 VALIDATION_FAILED` with InputIssue codes
`unsupported_media_type` (`/mediaType` or `/content`), `media_type_mismatch`
(`/content`) or `content_corrupt` (`/content`). Omitting `validation` leaves
the legacy generic upload contract, existing other media types and older
clients unchanged; replacement of an existing other type remains readable and
downloadable even though the console only uploads the five types.

The console uses this mode for every new Asset and every replacement. A
replacement keeps an image Asset in the image types and a PDF Asset in PDF;
changing purpose is a new Asset. A batch is uploaded file by file with real
`XMLHttpRequest` byte progress, a per-file failure reason and retry with the
same Idempotency-Key, so a retry after an ambiguous response replays the
original creation rather than duplicating it. A same-name file in the target
folder is a warning, not an error: keeping it creates an independent Asset,
and the explicit replacement action binds the existing `assetId`. PDF remains
an attachment: the image picker filters by `canInsertImage=true`, the
attachment picker filters `application/pdf`, shows file information and
downloads the exact version, and no inline PDF reader exists.

The full-screen viewer is a console component, not a new operation. It opens
from the management inspector and the image picker, captures the exact
`(assetId, version)` at open time, reads only the `large` derived preview for
fit/zoom/pan/reset, and restores focus to the triggering control on Esc or
close. Only an explicit "view original" or "download" action reads
`GET /assets/{assetId}/versions/{version}/content`. Version history selection
switches the inspector preview, metadata and download to that exact version;
an already-open viewer keeps its captured version when the Asset is replaced
in another session. The nested viewer is the top of a shared overlay stack, so
its Esc does not close an underlying picker. No schema, migration, event,
search projection or publication contract changes.

The acceptance repair applies the strict mode to Document and FAQ image
uploads from the editor and rejects SVG with multiple roots or text outside
its root. A batch retry keeps the first request's destination, AltText or
explicit replacement ID together with its idempotency key. Retrying an
unchanged file in the replacement dialog replays the same request. The
same-name control offers replacement only for a compatible media category.

An open viewer can refresh pending inspection or preview state for its
captured version and renders the derived preview once ready. The history
entry supplies exact metadata while the version detail is loading. The
management inspector clears an Asset when the post-cleanup refresh confirms
its identity is unavailable.
