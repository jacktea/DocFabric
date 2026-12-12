import { before, test } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import {
  DocumentRefNodeView,
  documentRefSchedulerStats,
} from "../../src/core/kdocRefNodeViews.ts";
import type { KdocPreviewHostRef } from "../../src/core/kdocPreview.ts";

let window: Window;

before(() => {
  window = new Window({ url: "http://editor.example.test/" });
  globalThis.window = window as unknown as typeof globalThis.window;
  globalThis.document =
    window.document as unknown as typeof globalThis.document;
});

test("30 documentRef nodes register one global scheduler and release it on destroy", () => {
  const hostRef: KdocPreviewHostRef = {
    current: {
      locale: "zh-CN",
      documentTitles: { getDocumentTitle: async () => null },
      documentReferences: {
        refreshMs: 60_000,
        resolve: async () => ({
          title: "Target",
          excerpt: null,
          issue: null,
        }),
        open: async () => {},
        replace: () => {},
        remove: () => {},
      },
    } as never,
  };
  const views = Array.from(
    { length: 30 },
    (_, index) =>
      new DocumentRefNodeView(
        {
          node: {
            type: { name: "documentRef" },
            attrs: {
              id: `ref_${index}`,
              documentId: "doc-1",
              blockId: `block_${index}`,
            },
          } as never,
          view: { editable: true } as never,
        },
        hostRef,
      ),
  );
  const stats = documentRefSchedulerStats();
  assert.equal(stats.members, 30);
  assert.equal(stats.listening, true);
  assert.equal(stats.intervalMs, 60_000);

  for (const view of views) view.destroy();
  const after = documentRefSchedulerStats();
  assert.equal(after.members, 0);
  assert.equal(after.listening, false);
});
