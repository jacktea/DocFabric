import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { documentEditorSource } from "./documentEditorSource.ts";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_EDITOR_VARIANT,
  EDITOR_VARIANT_OPTIONS,
  EDITOR_VARIANT_STORAGE_KEY,
  getEditorVariantOption,
  loadEditorVariantPreference,
  parseEditorVariantPreference,
  saveEditorVariantPreference,
} from "../components/layout/editorVariantPreference.ts";
import { LAYOUT_PREFERENCES_STORAGE_KEY } from "../components/layout/layoutPreferenceModel.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const adminSrcRoot = path.resolve(__dirname, "..");
const adminRoot = path.resolve(adminSrcRoot, "..");
const repoRoot = path.resolve(adminRoot, "../..");

function readAdminSrc(relPath: string): string {
  return documentEditorSource(path.join(adminSrcRoot, relPath));
}

function readRepoFile(relPath: string): string {
  return documentEditorSource(path.join(repoRoot, relPath));
}

function withMockWindowStorage(
  localStorageImpl: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
  } | null,
  fn: () => void,
) {
  const originalWindow = (globalThis as { window?: unknown }).window;
  try {
    if (localStorageImpl === null) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = {
        localStorage: localStorageImpl,
      };
    }
    fn();
  } finally {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = originalWindow;
    }
  }
}

test("P2-T136: all 6 admin-web diff entries import KdocDiffView and styles from @docfabric/kdoc-diff while keeping kdoc-editor/react compat", () => {
  const adminPkg = JSON.parse(readRepoFile("apps/admin-web/package.json"));
  assert.equal(adminPkg.dependencies["@docfabric/kdoc-diff"], "workspace:*");

  const diffFiles = [
    "components/editor/ContentReviewWorkbench.tsx",
    "components/editor/ContentConflictDialog.tsx",
    "components/editor/DocumentAiModal.tsx",
    "components/editor/VariantTranslationModal.tsx",
    "components/transfer/ImportOverwriteModal.tsx",
  ] as const;

  for (const rel of diffFiles) {
    const src = readAdminSrc(rel);
    assert.match(
      src,
      /import\s+\{[^}]*\bKdocDiffView\b[^}]*\}\s+from\s+["']@docfabric\/kdoc-diff["']/,
      `${rel} must import KdocDiffView directly from @docfabric/kdoc-diff`,
    );
    assert.match(
      src,
      /import\s+["']@docfabric\/kdoc-diff\/styles\.css["'];/,
      `${rel} must import @docfabric/kdoc-diff/styles.css`,
    );
    assert.doesNotMatch(
      src,
      /from\s+["']@docfabric\/kdoc-editor\/react["']/,
      `${rel} must no longer import KdocDiffView from @docfabric/kdoc-editor/react`,
    );
  }

  // ContentReviewWorkbench also takes inlineTextDiff from @docfabric/kdoc-diff
  const workbenchSrc = readAdminSrc(
    "components/editor/ContentReviewWorkbench.tsx",
  );
  assert.match(
    workbenchSrc,
    /import\s+\{[^}]*\binlineTextDiff\b[^}]*\}\s+from\s+["']@docfabric\/kdoc-diff["']/,
  );

  // Backward-compatible re-export in @docfabric/kdoc-editor/react remains intact
  const kdocReactBarrel = readRepoFile(
    "packages/kdoc-editor/src/react/index.ts",
  );
  assert.match(
    kdocReactBarrel,
    /export\s+\*\s+from\s+["']\.\/chrome\/KdocDiffView\.tsx["']/,
  );
  const kdocDiffShim = readRepoFile(
    "packages/kdoc-editor/src/react/chrome/KdocDiffView.tsx",
  );
  assert.match(kdocDiffShim, /from\s+["']@docfabric\/kdoc-diff["']/);
});

test("P2-T136: editorVariantPreference defaults to block, persists safely, and degrades on SSR / storage errors", () => {
  assert.equal(DEFAULT_EDITOR_VARIANT, "block");
  assert.equal(EDITOR_VARIANT_STORAGE_KEY, "docfabric.admin.editorVariant.v1");
  assert.deepEqual(
    EDITOR_VARIANT_OPTIONS.map((o) => o.variant),
    ["block", "classic"],
  );
  assert.equal(getEditorVariantOption("classic").shortLabel, "传统");
  assert.equal(getEditorVariantOption("block").shortLabel, "块式");
  assert.equal(parseEditorVariantPreference(null), "block");
  assert.equal(parseEditorVariantPreference("unknown"), "block");
  assert.equal(parseEditorVariantPreference("classic"), "classic");

  withMockWindowStorage(null, () => {
    assert.equal(loadEditorVariantPreference(), "block");
    assert.doesNotThrow(() => saveEditorVariantPreference("classic"));
  });

  const backing = new Map<string, string>();
  withMockWindowStorage(
    {
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => {
        backing.set(k, v);
      },
    },
    () => {
      assert.equal(loadEditorVariantPreference(), "block");
      saveEditorVariantPreference("classic");
      assert.equal(backing.get(EDITOR_VARIANT_STORAGE_KEY), "classic");
      assert.equal(backing.has(LAYOUT_PREFERENCES_STORAGE_KEY), false);
      assert.equal(loadEditorVariantPreference(), "classic");
      saveEditorVariantPreference("block");
      assert.equal(loadEditorVariantPreference(), "block");
    },
  );

  withMockWindowStorage(
    {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    },
    () => {
      assert.equal(loadEditorVariantPreference(), "block");
      assert.doesNotThrow(() => saveEditorVariantPreference("classic"));
    },
  );
});

test("P2-T136: Document, FAQ, and Snippet editors wire classic-full variant switching and explicit asset-only across all KdocEditor mounts", () => {
  const actionBarSrc = readAdminSrc(
    "components/editor/ContentEditorActionBar.tsx",
  );
  assert.match(actionBarSrc, /<EditorVariantToggle\b/);
  assert.match(actionBarSrc, /!previewMode && \(\s*<EditorVariantToggle\b/);

  const toggleSrc = readAdminSrc("components/editor/EditorVariantToggle.tsx");
  assert.match(toggleSrc, /data-testid="editor-variant-toggle"/);
  assert.match(
    toggleSrc,
    /data-testid=\{`editor-variant-option-\$\{option\.variant\}`\}/,
  );
  assert.match(toggleSrc, /from\s+["']@docfabric\/ui["']/);

  for (const rel of [
    "components/editor/DocumentEditor.tsx",
    "components/faqs/FaqEditorView.tsx",
    "components/snippets/SnippetEditorView.tsx",
  ] as const) {
    const src = readAdminSrc(rel);
    assert.match(
      src,
      /editorVariant=\{editorVariant\}/,
      `${rel} must wire editorVariant to ContentEditorActionBar`,
    );
    assert.match(
      src,
      /onEditorVariantChange=\{setEditorVariant\}/,
      `${rel} must wire onEditorVariantChange to ContentEditorActionBar`,
    );
    assert.match(
      src,
      /<KdocEditor[\s\S]*?variant=\{?(?:editorVariant|variant)\}?[\s\S]*?preset="classic-full"[\s\S]*?imageSourceMode="asset-only"/,
      `${rel} must pass variant, preset="classic-full", and imageSourceMode="asset-only" to KdocEditor`,
    );
  }

  // Every KdocEditor call across admin-web must explicitly keep asset-only and never allow external URLs
  const allAdminTsx = fs
    .readdirSync(adminSrcRoot, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".tsx") && !f.startsWith("tests/"));
  for (const rel of allAdminTsx) {
    const src = readAdminSrc(rel);
    assert.doesNotMatch(
      src,
      /external-allowed/,
      `${rel} must never relax imageSourceMode to external-allowed in admin-web`,
    );
    if (/<KdocEditor\b/.test(src)) {
      assert.match(
        src,
        /imageSourceMode="asset-only"/,
        `${rel} mounts <KdocEditor> and must explicitly enforce imageSourceMode="asset-only"`,
      );
    }
  }

  // Classic .editor-page CSS removes block-rail left gutter without breaking P2-T094 data-width rules
  const css = readAdminSrc("index.css");
  assert.match(
    css,
    /\.editor-workspace\s+\.editor-canvas\s+\.editor-page:has\(\.kdoc-editor-shell\[data-variant="classic"\]\)/,
  );
});

test("P2-T136: check-ui-boundaries enforces standalone kdoc-diff & kdoc-editor boundaries", () => {
  const result = spawnSync(
    process.execPath,
    [path.join(adminRoot, "scripts/check-ui-boundaries.mjs")],
    { cwd: repoRoot, encoding: "utf8" },
  );
  assert.equal(
    result.status,
    0,
    `check-ui-boundaries failed: ${result.stderr || result.stdout}`,
  );
  const scriptSrc = fs.readFileSync(
    path.join(adminRoot, "scripts/check-ui-boundaries.mjs"),
    "utf8",
  );
  assert.match(scriptSrc, /packages\/kdoc-diff\/src/);
  assert.match(scriptSrc, /packages\/kdoc-diff\/package\.json/);
  assert.match(scriptSrc, /packages\/kdoc-diff\/src\/react\/KdocDiffView\.tsx/);
});
