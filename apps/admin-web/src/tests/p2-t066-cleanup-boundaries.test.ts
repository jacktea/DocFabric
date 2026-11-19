import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminRoot = path.resolve(__dirname, "../..");
const repoRoot = resolveRepoRoot(adminRoot);

function resolveRepoRoot(start: string): string {
  return path.resolve(start, "../..");
}

test("P2-T066: check-ui-boundaries script enforces complete TSX inventory closure, shim retirement, and native control whitelists", () => {
  const result = spawnSync(
    process.execPath,
    [path.join(adminRoot, "scripts/check-ui-boundaries.mjs")],
    {
      cwd: repoRoot,
      encoding: "utf8",
    },
  );
  assert.equal(
    result.status,
    0,
    `check-ui-boundaries failed: ${result.stderr || result.stdout}`,
  );
  assert.match(result.stdout, /158 TSX files verified in inventory/);
});

test("P2-T066: kdoc-editor react barrel retires EditorDialog export and editor views preserve business contracts", () => {
  const reactBarrel = fs.readFileSync(
    path.join(repoRoot, "packages/kdoc-editor/src/react/index.ts"),
    "utf8",
  );
  assert.doesNotMatch(reactBarrel, /EditorDialog/);

  for (const relPath of [
    "src/components/editor/DocumentEditor.tsx",
    "src/components/editor/EditorProperties.tsx",
    "src/components/editor/DocumentReferencePicker.tsx",
    "src/components/editor/CrossSiteDocumentTargetPicker.tsx",
    "src/components/faqs/FaqEditorView.tsx",
    "src/components/snippets/SnippetEditorView.tsx",
    "src/components/spaces/SpaceDetailView.tsx",
    "src/components/dev/UiShowcasePage.tsx",
  ]) {
    const src = fs.readFileSync(path.join(adminRoot, relPath), "utf8");
    assert.doesNotMatch(
      src,
      /\bEditorDialog\b/,
      `${relPath} must not use EditorDialog`,
    );
    assert.doesNotMatch(
      src,
      /material-symbols/,
      `${relPath} must not reference material-symbols`,
    );
  }

  const docEditorSrc = fs.readFileSync(
    path.join(adminRoot, "src/components/editor/DocumentEditor.tsx"),
    "utf8",
  );
  assert.match(docEditorSrc, /\bModalDialog\b/);
  assert.match(docEditorSrc, /@docfabric\/ui/);
});
