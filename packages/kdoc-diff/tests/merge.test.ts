import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Window } from "happy-dom";
import { validateKdocDocument } from "@docfabric/kdoc-tiptap";
import {
  buildKdocDocumentDiff,
  createDiffViewerController,
  mergeKdocDiff,
  safeImageSrc,
  type JSONContent,
  type KdocDiffMergeDecisions,
} from "../dist/core/index.js";
import { KdocDiffView } from "../dist/index.js";
import { mountKdocDiff } from "../dist/vanilla/index.js";

let win: Window;

before(() => {
  win = new Window({ url: "http://localhost:5173/", width: 1280, height: 900 });
  if (typeof win.ResizeObserver === "undefined") {
    class MockResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    (win as unknown as { ResizeObserver: unknown }).ResizeObserver =
      MockResizeObserver;
  }
  if (!win.HTMLElement.prototype.scrollIntoView) {
    win.HTMLElement.prototype.scrollIntoView = () => {};
  }
  for (const key of [
    "window",
    "document",
    "navigator",
    "customElements",
    "CustomEvent",
    "HTMLElement",
    "Element",
    "Node",
    "ShadowRoot",
    "DocumentFragment",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "MutationObserver",
    "ResizeObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "getComputedStyle",
  ] as const) {
    const val =
      key === "window" ? win : (win as unknown as Record<string, unknown>)[key];
    if (val !== undefined) {
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          typeof val === "function" && !/^[A-Z]/.test(key)
            ? val.bind(win)
            : val,
      });
    }
  }
});

after(() => {
  win.document.body.innerHTML = "";
});

const p = (id: string, text: string): JSONContent => ({
  type: "paragraph",
  attrs: { id },
  content: [{ type: "text", text }],
});

test("mergeKdocDiff merges added/removed/modified/moved blocks and restores left/right order", () => {
  const left = [
    p("a", "Alpha"),
    p("b", "Beta"),
    p("c", "Gamma"),
    p("r", "Old"),
  ];
  const right = [
    p("c", "Gamma"),
    p("a", "Alpha v2"),
    p("b", "Beta"),
    p("n", "New"),
  ];
  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });

  const allLeftDecisions: KdocDiffMergeDecisions = {};
  const allRightDecisions: KdocDiffMergeDecisions = {};
  for (const blk of diff.blocks) {
    if (blk.status === "unchanged") continue;
    allLeftDecisions[blk.anchorId] = "left";
    allRightDecisions[blk.anchorId] = "right";
  }

  const mergedLeft = mergeKdocDiff(left, right, diff, allLeftDecisions);
  assert.equal(validateKdocDocument(mergedLeft).ok, true);
  assert.deepEqual(
    mergedLeft.content.map((n) => n.id),
    ["a", "b", "c", "r"],
  );

  const mergedRight = mergeKdocDiff(left, right, diff, allRightDecisions);
  assert.equal(validateKdocDocument(mergedRight).ok, true);
  assert.deepEqual(
    mergedRight.content.map((n) => n.id),
    ["c", "a", "b", "n"],
  );
  assert.equal(mergedRight.content[1]?.content?.[0]?.text, "Alpha v2");
});

test("mergeKdocDiff deduplicates duplicate block IDs and documentLink occurrenceIds while passing KDoc V1 validation", () => {
  const dupLeft = {
    schema: "kdoc" as const,
    version: 1 as const,
    type: "document" as const,
    content: [
      {
        type: "paragraph" as const,
        id: "dup_id",
        content: [
          {
            type: "text" as const,
            text: "Link 1",
            marks: [
              {
                type: "documentLink" as const,
                attrs: {
                  documentId: "doc_1",
                  occurrenceId: "occ_shared",
                },
              },
            ],
          },
        ],
      },
    ],
  };
  const dupRightBlocks: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "dup_id" },
      content: [
        {
          type: "text",
          text: "Link 1",
          marks: [
            {
              type: "documentLink",
              attrs: {
                documentId: "doc_1",
                occurrenceId: "occ_shared",
              },
            },
          ],
        },
      ],
    },
    {
      type: "paragraph",
      attrs: { id: "dup_id" },
      content: [
        {
          type: "text",
          text: "Split ",
          marks: [
            {
              type: "documentLink",
              attrs: {
                documentId: "doc_2",
                occurrenceId: "occ_shared",
              },
            },
          ],
        },
        { type: "hardBreak" },
        {
          type: "text",
          text: "after break",
          marks: [
            {
              type: "documentLink",
              attrs: {
                documentId: "doc_2",
                occurrenceId: "occ_shared",
              },
            },
          ],
        },
      ],
    },
  ];

  const diff = buildKdocDocumentDiff(dupLeft.content, dupRightBlocks, {
    collapseUnchanged: false,
  });
  const decisions: KdocDiffMergeDecisions = {};
  for (const blk of diff.blocks) {
    if (blk.status !== "unchanged") decisions[blk.anchorId] = "right";
  }

  const merged = mergeKdocDiff(dupLeft, dupRightBlocks, diff, decisions);
  const check = validateKdocDocument(merged);
  assert.equal(check.ok, true, JSON.stringify(check.ok ? [] : check.issues));
  assert.equal(merged.content.length, 2);
  const ids = new Set(merged.content.map((n) => n.id));
  assert.equal(ids.size, 2, "block IDs must be globally unique");
});

test("mergeKdocDiff normalizes Tiptap JSONContent (horizontalRule, strong, em) and allows empty merged doc", () => {
  const left: JSONContent[] = [
    {
      type: "paragraph",
      attrs: { id: "p1" },
      content: [
        { type: "text", text: "Hello", marks: [{ type: "strong" }] },
        { type: "text", text: " world", marks: [{ type: "em" }] },
      ],
    },
    { type: "horizontalRule", attrs: { id: "hr1" } },
  ];
  const right: JSONContent[] = [];
  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });

  const kept = mergeKdocDiff(left, right, diff, {});
  assert.equal(validateKdocDocument(kept).ok, true);
  assert.equal(kept.content[1]?.type, "divider");
  assert.equal(kept.content[0]?.content?.[0]?.marks?.[0]?.type, "bold");
  assert.equal(kept.content[0]?.content?.[1]?.marks?.[0]?.type, "italic");

  const allRight: KdocDiffMergeDecisions = {};
  for (const blk of diff.blocks) {
    if (blk.status !== "unchanged") allRight[blk.anchorId] = "right";
  }
  const empty = mergeKdocDiff(left, right, diff, allRight);
  assert.equal(validateKdocDocument(empty).ok, true);
  assert.equal(empty.content.length, 0);
});

test("mergeKdocDiff always enforces KDoc V1 validation and rejects external-only image attrs", () => {
  const left: JSONContent[] = [
    {
      type: "image",
      attrs: {
        id: "img1",
        src: "http://127.0.0.1:4321/local.png",
        altText: "loopback",
      },
    },
  ];
  const right: JSONContent[] = [];
  const diff = buildKdocDocumentDiff(left, right, { collapseUnchanged: false });
  assert.throws(
    () => mergeKdocDiff(left, right, diff, {}),
    /mergeKdocDiff produced invalid KDoc V1 document/,
  );
});

test("KdocDiffView review mode stays free of merge controls; merge mode exposes per-block and bulk decision UI", () => {
  const left = {
    label: "Left",
    blocks: [p("p1", "old text"), p("p2", "same")],
  };
  const right = {
    label: "Right",
    blocks: [p("p1", "new text"), p("p2", "same")],
  };

  const reviewHtml = renderToStaticMarkup(
    React.createElement(KdocDiffView, { left, right }),
  );
  assert.doesNotMatch(reviewHtml, /data-diff-merge-bar/);
  assert.doesNotMatch(reviewHtml, /data-diff-merge-toolbar/);

  const mergeHtml = renderToStaticMarkup(
    React.createElement(KdocDiffView, { left, right, mode: "merge" }),
  );
  assert.match(mergeHtml, /data-diff-merge-toolbar/);
  assert.match(mergeHtml, /data-diff-merge-bar/);
  assert.match(mergeHtml, /保留左侧/);
  assert.match(mergeHtml, /采用右侧/);

  const mergeSplitHtml = renderToStaticMarkup(
    React.createElement(KdocDiffView, {
      left,
      right,
      mode: "merge",
      defaultViewMode: "split",
    }),
  );
  assert.match(mergeSplitHtml, /kdoc-diff-split-merge-span/);

  // Interactive vanilla controller & DOM test
  const host = win.document.createElement("div");
  win.document.body.appendChild(host);
  const events: Array<{ decisions: KdocDiffMergeDecisions; choice: string }> =
    [];
  const handle = mountKdocDiff(host, {
    left,
    right,
    mode: "merge",
    onDecisionChange: (decisions, change) => {
      events.push({ decisions, choice: change.choice });
    },
  });
  try {
    const rightBtn = host.querySelector<HTMLButtonElement>(
      '[data-diff-merge-pick="right"]',
    );
    assert.ok(rightBtn, "expected merge pick right button");
    rightBtn.click();
    assert.equal(events.length, 1);
    assert.equal(events[0]?.choice, "right");
    assert.equal(rightBtn.getAttribute("aria-pressed"), "true");
    assert.match(
      host.querySelector("[data-diff-merge-progress]")?.textContent ?? "",
      /1 \/ 1/,
    );
    assert.equal(Object.values(handle.getMergeDecisions())[0], "right");

    const allLeftBtn = host.querySelector<HTMLButtonElement>(
      '[data-diff-merge-all="left"]',
    );
    allLeftBtn?.click();
    assert.equal(Object.values(handle.getMergeDecisions())[0], "left");
  } finally {
    handle.destroy();
    host.remove();
  }

  // Controller pure state check
  const ctrl = createDiffViewerController({ left, right, mode: "merge" });
  const anchor = ctrl.getSnapshot().diffResult.changedBlockIds[0];
  ctrl.setMergeDecision(anchor, "right");
  assert.equal(ctrl.getSnapshot().mergeStats.rightCount, 1);
  assert.equal(ctrl.getSnapshot().mergeStats.undecidedCount, 0);
  ctrl.destroy();
});

test("safeImageSrc enforces allowLoopbackHttp and allowedImageSchemes while blocking dangerous schemes", () => {
  assert.equal(safeImageSrc("mygo://asset/1.png"), null);
  assert.equal(
    safeImageSrc("mygo://asset/1.png", { allowedImageSchemes: ["mygo"] }),
    "mygo://asset/1.png",
  );
  assert.equal(
    safeImageSrc("javascript:alert(1)", {
      allowedImageSchemes: ["javascript"],
    }),
    null,
  );
  assert.equal(
    safeImageSrc("vbscript:msgbox(1)", { allowedImageSchemes: ["vbscript"] }),
    null,
  );
  assert.equal(
    safeImageSrc("file:///etc/passwd", { allowedImageSchemes: ["file"] }),
    null,
  );
  assert.equal(
    safeImageSrc("http://cdn.example.com/a.png"),
    null,
    "remote http must be rejected by default",
  );
  assert.equal(
    safeImageSrc("http://cdn.example.com/a.png", { allowLoopbackHttp: true }),
    null,
    "allowLoopbackHttp must never allow remote http",
  );
  assert.equal(
    safeImageSrc("http://127.0.0.1:4310/a.png", { allowLoopbackHttp: true }),
    "http://127.0.0.1:4310/a.png",
  );
  assert.equal(
    safeImageSrc("http://127.0.0.1:4310/a.png", { allowLoopbackHttp: false }),
    null,
  );
  assert.equal(
    safeImageSrc("http://cdn.example.com/a.png", {
      allowedImageSchemes: ["http"],
    }),
    "http://cdn.example.com/a.png",
    "explicit http whitelist should be honored",
  );
});
