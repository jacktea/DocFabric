# Core client spike

Generated OpenAPI types and a typed fetch factory for Core OpenAPI 0.4.0. See [generation, compatibility and limits](../../tools/codegen/README.md).

```ts
import { createCoreClient } from "@docfabric/core-client";

const client = createCoreClient({
  baseUrl: "https://your-core.example/api/v1",
  headers: { Authorization: "Bearer current-token" },
});
const result = await client.GET("/documents/{documentId}/draft", {
  params: { path: { documentId: "doc-1" }, query: { locale: "en" } },
});
```

Private workspace package; no publishing. Supply the service URL and current auth explicitly. Consumers handle response ETag, exact save/revision baselines, problem responses and idempotency intent according to [the formal protocol](../../api/PROTOCOL.md). The factory adds no implicit retries or business decisions.
