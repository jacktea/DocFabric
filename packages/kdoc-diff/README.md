# `@docfabric/kdoc-diff`

Standalone, framework-agnostic semantic document diff engine and self-contained multi-view UI for KDoc, Tiptap JSON, and HTML documents.

## Subpath Exports

- `@docfabric/kdoc-diff`: React `KdocDiffView` component and public types.
- `@docfabric/kdoc-diff/core`: Zero-React, zero-DOM diff engine (`buildKdocDocumentDiff`, `buildKdocSourceDiff`, `renderBlockDiffHtml`, `renderSplitSideBlockHtml`, `renderSourceDiffHtml`, `normalizeDiffInput`, `kdocToMarkdown`).
- `@docfabric/kdoc-diff/vanilla`: Framework-agnostic imperative mount `mountKdocDiff(target, options)` returning `{ update, setViewMode, setFullscreen, getStats, destroy }`.
- `@docfabric/kdoc-diff/web-component`: `<kdoc-diff>` custom element (`defineKdocDiffElement`, `KdocDiffElement`) with Shadow DOM style isolation.
- `@docfabric/kdoc-diff/styles.css`: Self-contained stylesheet with `--kdoc-diff-*` design tokens (falling back to `--console-*` and built-in light/dark palettes).

## Key Guarantees

- **Zero Tiptap editing runtime** (`@tiptap/react`, `@tiptap/pm`) and **zero `@docfabric/ui` / Tailwind runtime** dependencies.
- **Triple input format**: Accepts `format: "kdoc"`, `format: "tiptap"`, `format: "html"` (sanitized and normalized via `@docfabric/kdoc-renderer`'s `htmlToKdoc` with structured `KdocHtmlImportWarning[]`), and backward-compatible `{ label, blocks }`.
- **Resource adapter**: Integrates with `KdocResourceAdapter` (host upload, external `https://` URL, inline Base64) and legacy `resolveAssets` / `previewHost`, with zero-config direct display for safe external image URLs and Base64 raster images.
