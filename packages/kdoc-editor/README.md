# @docfabric/kdoc-editor

Shared KDoc editing engine used by the document editor and the FAQ editor.

## Boundary

- `src/core`: framework-agnostic editor core (KDoc ↔ Tiptap adapter wiring,
  extension/block registry, commands, restrictions, NodeViews, styles). It
  must not import `apps/admin-web` modules and must not read browser location
  state.
- `src/react`: one interaction shell (`KdocEditor`) built from the core. Host
  applications provide data, services and callbacks through props.
- `src/index.ts` exports only `KdocEditor` and public types.

Host workflow UI (document submit/archive/history/publish and FAQ
draft/revision/review) stays in the host. The engine only edits and compares
content. Optional editor chrome (such as `chrome.toc` for the floating
collapsible heading outline, which works in both `edit` and `preview` modes)
is configured via `KdocEditorProps.chrome`.

## Host services

`src/core/services.ts` defines the only service surface the engine may use
(asset metadata/bytes, document titles, snippet revisions, upload). Host
adapters translate their concrete clients into these interfaces.

## Host layout

Mount `KdocEditor` inside a `.editor-page` element (`position: relative`) that
reserves at least 48px on the left for the block rail. The rail handle, insert
menu, block menu, slash menu and selection bubble use `.editor-page` as their
coordinate stage; without it they are positioned against the viewport and the
rail cannot be clicked. Both document and FAQ hosts use a 64px left gutter.

## Standards & Extension Guide

- [KDoc Editor Engine Spec](../../docs/design/kdoc-editor/spec.md)
- [KDoc 内容排版、块间距统一与编辑器扩展规范](../../docs/design/kdoc-editor/content-typography-and-block-spacing-standard.md)（Draft）
