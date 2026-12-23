import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatTransferErrorMessage } from "../services/transferService.ts";
import {
  exportWarningLabel,
  formatTransferFailureReason,
} from "../components/transfer/transferLabels.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, "..");

function readSrc(relPath: string): string {
  return fs.readFileSync(path.join(srcRoot, relPath), "utf8");
}

test("P2-T175 non_kdoc_skipped warning and EXPORT_EMPTY_SCOPE message surface skipped counts", () => {
  const warningText = exportWarningLabel("non_kdoc_skipped");
  assert.match(warningText, /忽略/);
  assert.match(warningText, /文件/);
  assert.match(warningText, /画板/);

  const jobReason = formatTransferFailureReason({
    errorCode: "EXPORT_EMPTY_SCOPE",
    errorMessage: null,
    skippedNonKdocCount: 3,
  });
  assert.match(jobReason, /3 个文件或独立画板/);
  assert.match(jobReason, /\.dfpkg/);

  const apiMessage = formatTransferErrorMessage(422, {
    code: "EXPORT_EMPTY_SCOPE",
    status: 422,
    skippedNonKdocCount: 2,
  });
  assert.match(apiMessage, /2 个文件或独立画板/);
  assert.match(apiMessage, /\.dfpkg/);

  const crossKindMessage = formatTransferErrorMessage(422, {
    code: "INVALID_PACKAGE_KIND",
    status: 422,
    detail: "无法用文件文档原生包覆盖在线文档",
  });
  assert.equal(crossKindMessage, "无法用文件文档原生包覆盖在线文档（422）。");
});

test("P2-T175 UI enables single file/board .dfpkg export without duplicate menus or internal jargon", () => {
  const fileView = readSrc("components/spaces/FileDocumentView.tsx");
  const matches = fileView.match(/testId="file-export-native-menu"/g) ?? [];
  assert.equal(
    matches.length,
    1,
    "FileDocumentView must render one export menu",
  );
  assert.match(fileView, /documentKind="file"/);

  const boardView = readSrc("components/spaces/BoardDocumentView.tsx");
  assert.match(boardView, /board-export-native-latest/);
  assert.match(boardView, /board-export-native-approved/);
  assert.match(boardView, /approvedVersion !== null/);

  const docMenu = readSrc("components/transfer/DocumentExportMenu.tsx");
  assert.match(docMenu, /isLanguageIndependent/);
  assert.match(docMenu, /!isLanguageIndependent &&/);

  const wizard = readSrc("components/transfer/ImportSpaceWizardModal.tsx");
  const nonKdocBadges =
    wizard.match(/data-testid="import-native-non-kdoc-counts"/g) ?? [];
  assert.equal(
    nonKdocBadges.length,
    1,
    "Only NativePreviewSummary should display import-native-non-kdoc-counts",
  );

  const exportModal = readSrc("components/transfer/ExportSpaceModal.tsx");
  assert.match(exportModal, /自动忽略/);
  assert.match(exportModal, /\.dfpkg/);

  const drawer = readSrc("components/transfer/TransferJobsDrawer.tsx");
  assert.match(drawer, /skippedNonKdocCount/);
  assert.match(drawer, /filesCreated/);
  assert.match(drawer, /boardsCreated/);

  // Product red line: user-facing copy must not expose internal jargon.
  for (const snippet of [
    exportWarningLabel("non_kdoc_skipped"),
    exportModal,
    docMenu,
  ]) {
    assert.doesNotMatch(snippet, /\b(AST|S3|WorkingCopy|Git|PR|CI)\b/);
  }
});
