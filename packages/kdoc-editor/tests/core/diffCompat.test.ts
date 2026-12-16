import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildKdocDocumentDiff,
  inlineTextDiff,
  kdocBlockText,
} from "../../src/core/diff.ts";
import { renderBlockDiffHtml } from "../../src/core/diffRender.ts";
import { kdocToMarkdown } from "../../src/core/kdocToMarkdown.ts";
import * as kdocCore from "../../dist/core/index.js";
import * as kdocReact from "../../dist/react/index.js";

test("kdoc-editor compatibility shims re-export @docfabric/kdoc-diff symbols", () => {
  assert.equal(typeof buildKdocDocumentDiff, "function");
  assert.equal(typeof inlineTextDiff, "function");
  assert.equal(typeof kdocBlockText, "function");
  assert.equal(typeof renderBlockDiffHtml, "function");
  assert.equal(typeof kdocToMarkdown, "function");
  assert.equal(typeof kdocCore.buildKdocDocumentDiff, "function");
  assert.equal(typeof kdocReact.KdocDiffView, "function");
});
