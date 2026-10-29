# P0-T011 codegen spike

The input is [Core OpenAPI 3.1, version 0.22.0](../../api/openapi.yaml), including all 87 operations. P3-T004 adds the Site theme draft, preset catalog and contrast resolution models; P3-T003 adds the Site navigation draft and resolution models; P3-T002 adds the Site source configuration and resolution models and the external [KDoc V1 Schema](../../packages/kdoc-schema/schema.json). Neither formal input is changed by generation. P1-T008 adds generated Snippet identity/draft/exact revision/reference models, ten strict methods and numeric revision approval targets; ADR-018 owns runtime semantics. P1-T007 adds generated Asset/AssetVersion/AssetVersionContent models, the integer `version` path parameter and the 503 storage problem; the fixture replay adapter renders numeric path values as decimal text. P1-T006 adds generated editorial context/action models and transports; fixture replay remains separate from real HTTP/PostgreSQL acceptance.

P1-T004 additionally generates `backend/internal/kdoc/schema.gen.go` from the exact
formal Schema for runtime validation. It preserves all Unicode and definitions;
codegen:check and a complete source-equality test guard drift. The service uses
the existing Go validator, including duplicate block IDs, without runtime file I/O.

From the repository root, with the pinned toolchain installed:

```sh
pnpm install --frozen-lockfile
GOWORK=off GOTOOLCHAIN=local go -C tools/codegen mod download
pnpm codegen
pnpm codegen:check
pnpm lint
pnpm test
pnpm build
pnpm validate-contracts
```

`pnpm codegen` writes the Go models, standard net/http server interface and strict interface, TypeScript paths/models, fixture-only Go adapter glue and provenance manifest. `codegen:check` regenerates into a temporary directory and compares all output bytes without updating them. Root contract validation also runs that check; missing inputs/outputs fail. Root lint retains checkJs/noEmit and discovers the client workspace; build runs real TypeScript emission and Go compilation. The generator module is isolated from the backend runtime and uses `GOWORK=off`, `GOTOOLCHAIN=local`, and `GOFLAGS=-mod=readonly`. Module sums and the pnpm lockfile pin transitive dependencies.

Generators are `oapi-codegen v2.8.0` and `openapi-typescript 7.13.0`, with `openapi-fetch 0.17.0` as the typed transport. Go runtime dependencies are `runtime v1.6.0` and `nullable v1.2.0`. `json-schema-to-ts 3.1.1` supplies a missing declaration dependency of Redocly used by openapi-typescript; full library checking remains enabled.

## Compatibility findings

Direct Go generation against the original OpenAPI failed with:

```text
error converting Schema KDoc to Go type ... unexpected reference depth: 3 for ref: #/$defs/block local: true
```

The script creates an ephemeral generator view by moving KDoc `$defs` to named `KDoc_*` OpenAPI components and relocating their references. It clears the standalone KDoc `$id` only in that view so relocated local references resolve against the OpenAPI resource. Every KDoc assertion survives; reverse transformations compare the complete source Schema and original OpenAPI. The relocated schema is also actually compiled with Ajv and compared with the source on all 49 fixtures. Other schemas, paths, response media, headers, nullable unions and constraints remain unchanged. The view is not a new contract or validation schema. Original external references and all historical fixture bytes remain authoritative. There is no OpenAPI 3.0 downgrade, raw-JSON substitute or edited generated code.

Direct TypeScript generation succeeded. Both final generators use the same relocated view to avoid tool-specific external-definition handling. Native Go nullable wrappers preserve required null values and optional omitted/null/value distinctions. Some Go constant-only fields remain `interface{}`, and generated unions use raw JSON internally. Generated Go and TS types do not enforce every JSON Schema assertion; strict JSON validation and semantic checks remain required at a future service boundary.

Generated Go binding errors default to `text/plain 400`. The fixture adapter explicitly serializes generated problem response models for missing If-Match (428) and missing Idempotency-Key (400). This demonstrates the required integration hook; it is not a production error/authentication layer. Future runtime code must authenticate and mask visibility before disclosing conflict details or performing precondition checks.

## What the tests establish

[The integration test](../../scripts/api-codegen.test.mjs) starts an ephemeral loopback Go `httptest` server, calls the actual client factory and all 21 generated routes, and compares complete request paths/query/headers/body, generated Go typed request round trips, response status/contract headers/full bodies and the original T010 exchange validator result. The 216 exchanges comprise 165 valid protocol entries, 30 exchanges from the 15 valid sequences and 21 base successes. The invalid protocol entries and sequences remain negative tests in the original validator; they are not replayed as successes. Fixture input mutation, stale generated bytes and missing source inputs also fail.

The client has compile-only positive/negative examples for If-Match, the retained POST Revision body token, nullable approved revisions and membership Primary, problem+json and 409/412 distinction, cursor and KDoc. The shared fixture bridge accepts runtime JSON; these explicit compile checks establish the public typed client surface separately.

This is a generator/transport spike. The adapter only returns named expected fixtures and refuses a different input. It proves no ACL decisions, permission revocation, archived-state enforcement, database transaction, actual concurrent save, immutable persistence, 24-hour durable idempotency, cursor storage, publication activation or UI behavior. No production server or UI skeleton is delivered; T014 and later business tasks own those. P0-EXIT remains closed.

Official references: [oapi-codegen configuration and Go 3.1 support](https://github.com/oapi-codegen/oapi-codegen/tree/v2.8.0), [TypeScript generation API](https://openapi-ts.dev/node), [typed fetch client](https://openapi-ts.dev/openapi-fetch/).

P3-T001 adds generated Site/SiteDraft/SitePins models and seven strict operations. Template enums are creation input only; owner/draft conditional writes and Project pins follow ADR-020. Generator outputs are regenerated from the formal input, including provenance.

P3-T010 extends generated contracts to OpenAPI 0.22.0 / 87 operations: the two anonymous public reader reads (`getPublicSitePublication`, `getPublicSitePublicationResource`) with explicit empty security in the formal input. Generation adds their strict methods; the server implements anonymous exact-head serving per ADR-028.

P3-T006 extends generated contracts to OpenAPI 0.17.0 / 72 operations: exact-Publication build create/list, candidate detail and authenticated content. Binding generation does not prove Worker or artifact persistence; see P3-T006 integration evidence.

P3-T007 generates OpenAPI 0.18.0 / 76 operations (46 paths): four authenticated Site preview operations, with SitePreview wrapping the existing PublicationSnapshotDetail. The Manifest and KDoc schemas remain their owning frozen contracts; reproducible Go/TS/replay/provenance outputs are regenerated from the increment.
