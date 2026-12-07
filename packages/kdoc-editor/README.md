# @docfabric/kdoc-editor

Self-contained KDoc editing engine supporting React (`@docfabric/kdoc-editor`), Vanilla DOM (`@docfabric/kdoc-editor/vanilla`), Web Component (`@docfabric/kdoc-editor/web-component`), and framework-agnostic core (`@docfabric/kdoc-editor/core`).

## Integration Entrypoints

### 1. React (`@docfabric/kdoc-editor`)

Supports React 18.2+ and React 19 (`peerDependencies`). Works standalone with zero host config (`valueFormat="kdoc" | "tiptap" | "html"`), or inside DocFabric hosts with `imageDisplay` / `attachmentDisplay` / `previewHost`.

```tsx
import "@docfabric/kdoc-editor/styles.css";
import { KdocEditor } from "@docfabric/kdoc-editor";

<KdocEditor
  defaultValue="<p>Hello KDoc</p>"
  valueFormat="html"
  variant="classic"
  onValueChange={({ kdoc, html }) => console.log(kdoc, html)}
/>;
```

### 2. Vanilla DOM (`@docfabric/kdoc-editor/vanilla`)

Mount inside Vue, Svelte, Angular, or plain HTML without writing React JSX:

```ts
import "@docfabric/kdoc-editor/styles.css";
import { mountKdocEditor } from "@docfabric/kdoc-editor/vanilla";

const instance = mountKdocEditor("#editor", {
  value: "<p>Hello</p>",
  valueFormat: "html",
  variant: "classic",
});
```

### 3. Shadow DOM Web Component (`@docfabric/kdoc-editor/web-component`)

Renders inside an open `ShadowRoot` with embedded styling (`KDOC_EDITOR_SHADOW_CSS`) and emits `kdoc-ready`, `kdoc-change`, and `kdoc-import-warnings` composed `CustomEvent`s:

```html
<kdoc-editor variant="classic" theme="auto" value-format="html"></kdoc-editor>
```

## Boundary & Host Services

- `src/core`: framework-agnostic editor core (KDoc ↔ Tiptap adapter wiring, HTML codec, DOM root/Shadow DOM helpers, extension/block registry, NodeViews, theme/styles). It must not import `apps/admin-web` modules or depend on `@docfabric/ui` / Radix primitives.
- `src/react`: self-contained interaction shell (`KdocEditor`, `BlockEditorShell`, `ClassicEditorShell`) built from internal `.kdoc-ui-*` primitives and CSS variables (`--kdoc-editor-*`, `--console-*` fallback).
- `src/vanilla` & `src/web-component`: cross-framework adapters wrapping `KdocEditor`.
- Optional host capability slots (`imageDisplay`, `attachmentDisplay`, `previewHost`, `resourceAdapter`, `uploadImage`, `onRequestAsset`, `onRequestDocumentRef`, `onRequestSnippetRef`, `aiAssistant`, `annotations`) degrade cleanly when unconfigured.

## Host Layout

For block-rail mode inside a host scroll stage, mount inside an `.editor-page` element (`position: relative`) reserving at least 48px on the left for the block rail (both document and FAQ hosts use a 64px left gutter).

## Standards & Extension Guide

- [KDoc Editor Engine Spec](../../docs/design/kdoc-editor/spec.md)
- [Embeddable Editor & Standalone Diff Spec](../../docs/design/embeddable-editor-and-standalone-diff-spec.md)
- [ADR-066](../../docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
