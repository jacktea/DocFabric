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
- `src/react`: self-contained interaction shell (`KdocEditor`, `BlockEditorShell`, `ClassicEditorShell`) built from pure semantic `.kdoc-ui-*` primitives (zero Tailwind utilities, zero `tw-animate-css`, zero `:where(...)` / `@layer` wrappers) and CSS variables (`--kdoc-editor-*`, `--console-*` fallback).
- `src/vanilla` & `src/web-component`: cross-framework adapters wrapping `KdocEditor`.
- Optional host capability slots (`imageDisplay`, `attachmentDisplay`, `previewHost`, `resourceAdapter`, `uploadImage`, `onRequestAsset`, `onRequestDocumentRef`, `onRequestSnippetRef`, `aiAssistant`, `annotations`) degrade cleanly when unconfigured.

## Styling Architecture, Portals & Theme Modes

- **Zero-Tailwind Stylesheet Pipeline**: Source partials live in `src/core/styles/01-primitives.css` through `06-classic-shell.css` (unlayered `(0,1,0)` selectors with `01-primitives.css` loaded first so specialized chrome overrides primitives deterministically). Run `pnpm --filter @docfabric/kdoc-editor generate:styles` after editing CSS partials or `src/core/theme.css` to regenerate `src/core/styles.css` (`./styles.css`) and `src/web-component/shadowCss.ts`, and `pnpm --filter @docfabric/kdoc-editor check:styles` to verify synchronization and dark/`auto` token parity.
- **Unified Portal & Focus Restoration**: Popovers, dropdowns, floating color/border panels, dialogs, and inline math popovers mount through `<KdocEditorPortal>` (`data-kdoc-editor-portal=""` + `data-kdoc-editor-theme`), resolving to `ShadowRoot` inside `<kdoc-editor>` and `document.body` in Light DOM. `DialogContent` captures external focus before `autoFocus` and restores focus synchronously on unmount across Light DOM and Shadow DOM.
- **Theme Inheritance vs Explicit Control**: `KdocEditor` leaves `theme` `undefined` by default so host `.dark` / `[data-theme="dark"]` / `[data-console-appearance="dark"]` or `[data-mode="dark"]` tokens cascade cleanly. Passing `theme="dark"`, `theme="auto"` (prefers-color-scheme), or `theme="light"` pins light/dark polarity while continuing to read host `--console-*` variables (so custom light themes such as warm paper or sky blue apply under `theme="light"`). When `theme="light"` is embedded inside a dark Light DOM host, pure literal light isolation activates automatically so dark `--console-*` tokens never bleed through; to force built-in default white/green light tokens inside a custom light host or Shadow DOM (including dark-host `<kdoc-editor>`), pass `isolateTheme` (or `isolate-theme` on `<kdoc-editor>`). Code block and syntax tokens can be customized via `--kdoc-editor-code-*` / `--console-code-*` and `--kdoc-editor-tok-*`, and inline code follows `--console-inline-code-*` → `--kdoc-editor-recessed` / `--kdoc-editor-border` in both light and dark modes. `<kdoc-editor>` defaults its `theme` attribute to `"light"`.

## Host Layout & Standalone Block Rail

- **Inside `.editor-page` (DocFabric Console)**: Mount inside `.editor-page` (`position: relative`); `.editor-page` owns the 64px left gutter and resets `--kdoc-editor-rail-gutter: 0px` and `--kdoc-editor-rail-top-gutter: 0px`.
- **Standalone `variant="block"`**: `.kdoc-editor-shell` sets `data-has-rail="true"` when editable and `chrome.blockRail` is active (`!disabled && chromeOptions.blockRail`), automatically reserving `--kdoc-editor-rail-gutter` (`64px`, `52px` at `<=640px`) and `--kdoc-editor-rail-top-gutter` (`40px`) on `.editor-body` so outer handles and first-block table column-0 handles are never clipped. Read-only / preview / `classic` shells set `data-has-rail="false"` with `0px` rail gutter.

## One-Command Acceptance Demo

`node scripts/classic-editor-demo.mjs` builds the workspace packages, bundles a zero-Tailwind host page, and starts a local server with React / Vanilla / Shadow DOM classic editors side by side. On-page controls cover theme switching (including explicit light inside a dark host), toolbar breakpoints, conflicting host global CSS, and sample content reset.

- Three-form page: `http://127.0.0.1:<port>/`
- Shadow-DOM self-contained (`?wc=only`): `http://127.0.0.1:<port>/?wc=only`
- Dark start: `http://127.0.0.1:<port>/?theme=dark`

## Standards & Extension Guide

- [KDoc Editor Engine Spec](../../docs/design/kdoc-editor/spec.md)
- [Embeddable Editor & Standalone Diff Spec](../../docs/design/embeddable-editor-and-standalone-diff-spec.md)
- [ADR-066](../../docs/adr/ADR-066-classic-editor-embeddable-components-and-standalone-diff.md)
