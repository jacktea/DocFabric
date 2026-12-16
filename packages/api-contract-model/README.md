# `@docfabric/api-contract-model`

Zero-runtime-dependency, framework-agnostic OpenAPI contract read-model helpers and safe Markdown parser shared by `@docfabric/admin-web` and `@docfabric/site-renderer`.

## Exports

- `.`: Structural contract read-model types (`ApiContract*`, `ApiDefinitionContract`), schema reference graph queries (`schemaUsage`, `referencingOperations`, `schemaReferences`), constraint label extraction (`extractConstraints`, `formatConstraintLabels`), unified field tree & flattened row traversal (`buildSchemaFieldTree`, `buildTypeRefFieldTree`, `flattenSchemaFieldTree`), and deterministic sample generation (`buildSampleValueForSchema`, `buildSampleValueForTypeRef`, `buildCoreSampleCandidates`).
- `./safe-markdown`: Whitelist AST Markdown parser, URL safety validation, plain-text summary extractor, and escaped HTML renderer (`.api-md*`).
