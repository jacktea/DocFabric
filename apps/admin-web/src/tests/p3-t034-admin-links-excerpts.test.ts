import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../../..");
const read = (...segments: string[]) =>
  fs.readFileSync(path.join(repoRoot, ...segments), "utf8");

function sourceFiles(root: string, relative = ""): string[] {
  const dir = path.join(root, relative);
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const next = path.join(relative, entry.name);
    if (entry.isDirectory()) return sourceFiles(root, next);
    return /\.(ts|tsx|css)$/.test(entry.name) ? [path.join(root, next)] : [];
  });
}

test("P3-T034: the admin and editor packages no longer reference cross-site authoring", () => {
  const roots = [
    path.join(repoRoot, "apps/admin-web/src"),
    path.join(repoRoot, "packages/kdoc-editor/src"),
    path.join(repoRoot, "packages/kdoc-renderer/src"),
  ];
  const offenders = roots.flatMap((root) =>
    sourceFiles(root)
      .filter((file) => !file.includes(`${path.sep}tests${path.sep}`))
      .filter((file) =>
        /crossSite|cross_site|CrossSite/.test(fs.readFileSync(file, "utf8")),
      )
      .map((file) => path.relative(repoRoot, file)),
  );
  assert.deepEqual(offenders, []);
  assert.equal(
    fs.existsSync(
      path.join(
        repoRoot,
        "apps/admin-web/src/components/editor/CrossSiteDocumentTargetPicker.tsx",
      ),
    ),
    false,
  );
  assert.equal(
    fs.existsSync(
      path.join(
        repoRoot,
        "apps/admin-web/src/components/editor/useCrossSiteDocumentLinks.tsx",
      ),
    ),
    false,
  );
});

test("P3-T034: the block picker renders the target page read-only and selects by block", () => {
  const picker = read(
    "apps/admin-web/src/components/editor/DocumentReferencePicker.tsx",
  );
  // The content area is the shared read-only KDoc rendering, wide enough for
  // the page, not a plain radio list of extracted text.
  assert.match(picker, /prepareKdocPreview/);
  assert.match(picker, /dangerouslySetInnerHTML/);
  assert.match(picker, /data-testid="reference-block-preview"/);
  assert.match(picker, /size="4xl"/);
  assert.match(picker, /attachKdocTabs/);
  assert.match(picker, /attachKdocMermaid/);
  // Only excerpt-root block ids resolve from a click; inner blocks walk up.
  assert.match(picker, /resolveSelectableBlockId\(/);
  assert.match(picker, /data-picker-selectable/);
  assert.match(picker, /data-picker-selected/);
  assert.match(picker, /const blocks = blocksForSource/);
  assert.match(picker, /blocks\.length === 0/);
  assert.match(picker, /disabled=\{confirming \|\| !choice\}/);
  // P3-T037: inline links may choose the whole document; block references
  // keep the non-empty block rule because the picker is only opened with
  // allowWholeDocument by useInlineDocumentLinks.
  assert.match(picker, /allowWholeDocument/);
  assert.match(picker, /const commitWholeDocument/);
  assert.match(
    picker,
    /if \(!target \|\| confirming \|\| !allowWholeDocument\)/,
  );
});

test("P3-T034: site preview consumes Publication V2 excerpts with accessible popovers", () => {
  // P3-T035 moved the marker/popover markup into the shared renderer; P3-T037
  // moved the interaction layer there too, so the preview host selects the
  // frozen excerpt and attaches the one shared helper instead of duplicating
  // focus/click/Escape behaviour in React.
  const preview = read("apps/admin-web/src/components/sites/PreviewReader.tsx");
  assert.match(preview, /manifest\.version !== 2 && manifest\.version !== 3/);
  assert.match(preview, /manifest\.excerpts/);
  assert.match(preview, /resolveExcerpt\(blockId\)/);
  assert.match(preview, /candidate\.sourceLocale === document\.locale\.target/);
  assert.match(preview, /hrefFor\(targetDocument\.route/);
  assert.match(preview, /attachExcerptPopovers\(container\)/);
  assert.doesNotMatch(preview, /hoverOpened|onMouseOver/);
  assert.doesNotMatch(preview, /onFocus=|onBlur=|onKeyDown=/);
  assert.match(preview, /preview-block-/);
  assert.doesNotMatch(preview, /相关文档/);

  const shared = read("packages/kdoc-renderer/src/render.ts");
  assert.match(shared, /kdoc-ref-marker/);
  assert.match(shared, /aria-haspopup="dialog"/);
  assert.match(shared, /aria-expanded="false"/);
  // Reader chrome copy lives in labels.ts and is injected per surface; the
  // Chinese defaults stay the editor/console behaviour.
  const labels = read("packages/kdoc-renderer/src/labels.ts");
  assert.match(labels, /missingExcerpt: "段落摘录不可用。"/);
  assert.match(labels, /openOriginal: "打开原文"/);
  assert.match(shared, /labelsOf\(options\)\.missingExcerpt/);
  assert.match(shared, /t\.openOriginal/);
  assert.match(shared, /class="kdoc-missing"/);
});

test("P3-T034: snapshot diagnostics expose every new excerpt reason and masked targets", () => {
  const diagnostics = read(
    "apps/admin-web/src/components/sites/PublicationReferenceDiagnostics.tsx",
  );
  for (const reason of [
    "anchor_missing",
    "document_link_text_only",
    "excerpt_outside_sources",
    "excerpt_scope_restricted",
    "excerpt_unavailable",
    "excerpt_binding_unsupported",
    "excerpt_audience_risk",
  ])
    assert.match(diagnostics, new RegExp(`${reason}:`));
  assert.match(diagnostics, /referenceKind/);
  assert.match(diagnostics, /occurrenceId/);
  assert.match(diagnostics, /不可用或无权访问的目标/);
  assert.doesNotMatch(diagnostics, /cross_site/);

  const build = read(
    "apps/admin-web/src/components/sites/PublicationBuildPanel.tsx",
  );
  for (const warning of [
    "document_link_text_only",
    "anchor_missing",
    "excerpt_outside_sources",
    "excerpt_scope_restricted",
    "excerpt_unavailable",
    "excerpt_binding_unsupported",
    "excerpt_audience_risk",
  ])
    assert.match(build, new RegExp(`${warning}:`));
  assert.doesNotMatch(build, /cross_site_text_only/);

  const activation = read(
    "apps/admin-web/src/components/sites/siteActivation.ts",
  );
  assert.match(activation, /\["excerpts", "冻结段落摘录"\]/);
  assert.doesNotMatch(activation, /cross_site_text_only/);

  const publicationTab = read(
    "apps/admin-web/src/components/sites/SitePublicationTab.tsx",
  );
  assert.match(publicationTab, /selected\.referenceDiagnostics/);
  assert.match(publicationTab, /本快照的文档链接与摘录诊断/);

  const previewTab = read(
    "apps/admin-web/src/components/sites/SitePreviewTab.tsx",
  );
  assert.match(previewTab, /preview\.snapshot\.referenceDiagnostics/);
});

test("P3-T034: the editor documentRef node is a block marker with a content popover", () => {
  const nodeView = read("packages/kdoc-editor/src/core/kdocRefNodeViews.ts");
  assert.match(nodeView, /段落引用/);
  assert.match(nodeView, /kdoc-ref-popover/);
  assert.match(nodeView, /目标不可用或不可见/);
  assert.doesNotMatch(nodeView, /相关文档/);
  assert.match(nodeView, /result\.excerpt/);
  assert.match(nodeView, /result\.warning/);
  assert.match(nodeView, /renderKdocHtml\(excerpt\.content/);
  assert.match(nodeView, /event\.key === "Escape"/);
  assert.match(nodeView, /positionKdocPopover/);
  assert.match(nodeView, /focus\(\{ preventScroll: true \}\)/);
  assert.doesNotMatch(
    nodeView,
    /mouseenter|mouseleave/,
    "hover is not an opener/close trigger",
  );
  assert.match(nodeView, /trigger\?\.focus\(\)/);
  assert.match(
    nodeView,
    /if \(!isBlockEditableInView\(this\.view, this\.getPos\)\) return;/,
  );

  const editor = read(
    "apps/admin-web/src/components/editor/DocumentEditor.tsx",
  );
  assert.match(editor, /findBodyBlock/);
  assert.match(editor, /excerpt: approvedExcerpt/);
  assert.match(editor, /warning: approved/);
  assert.match(editor, /不能作为段落摘录/);
});

test("P3-T034: preview navigation routes anchors and document links without changing the route", () => {
  const editor = read("packages/kdoc-editor/src/react/KdocEditor.tsx");
  assert.match(editor, /data-kdoc-document-id/);
  assert.match(editor, /previewNavigate/);
  assert.match(editor, /onClickCapture=\{previewNavigate\}/);
  assert.match(editor, /target\.closest\("\.kdoc-ref-wrapper"\)/);
  assert.match(editor, /element\.scrollIntoView\(\{ block: "center" \}\)/);
});
