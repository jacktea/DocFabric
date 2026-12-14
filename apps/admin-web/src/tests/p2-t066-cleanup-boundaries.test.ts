import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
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
  // The script reports how many inventoried TSX files it verified. Compare
  // that against the inventory itself rather than a literal count, which
  // drifted (251 → 252) when P3-T080 registered AgentInstallGuide.tsx.
  const inventory = JSON.parse(
    fs.readFileSync(
      path.join(repoRoot, "docs/design/admin-ui-migration-inventory.json"),
      "utf8",
    ),
  ) as { files: { path: string }[] };
  const tsxCount = inventory.files.filter((file) =>
    file.path.endsWith(".tsx"),
  ).length;
  assert.match(
    result.stdout,
    new RegExp(`${tsxCount} TSX files verified in inventory`),
  );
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
    "src/components/faqs/FaqEditorView.tsx",
    "src/components/snippets/SnippetEditorView.tsx",
    "src/components/spaces/SpaceWorkspaceView.tsx",
    "src/components/dev/UiShowcasePage.tsx",
  ]) {
    const src = documentEditorSource(path.join(adminRoot, relPath));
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

  const docEditorSrc = documentEditorSource(
    path.join(adminRoot, "src/components/editor/DocumentEditor.tsx"),
  );
  assert.match(docEditorSrc, /\bModalDialog\b/);
  assert.match(docEditorSrc, /@docfabric\/ui/);
});
