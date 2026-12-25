import assert from "node:assert/strict";
import test from "node:test";
import { composeKdocDocuments, decomposeKdocDocument } from "../src/compose.ts";
import { validateKdocDocument, type KDocDocument } from "../src/index.ts";

const KDOC_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

function makeDoc(content: KDocDocument["content"]): KDocDocument {
  return {
    schema: "kdoc",
    version: 1,
    type: "document",
    content,
  };
}

test("composes multiple sources and reused module with flat sections, deterministic unique blockIds, and bidirectional sourceMap", () => {
  const sharedModule = makeDoc([
    {
      type: "section",
      id: "req-1",
      content: [
        {
          type: "heading",
          id: "h-1",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Shared Requirement" }],
        },
        {
          type: "paragraph",
          id: "p-1",
          content: [{ type: "text", text: "Must be reliable." }],
        },
      ],
    },
  ]);

  const longId = "x".repeat(120);
  const specialSource = "mod:alpha/v2";
  const otherSourceDoc = makeDoc([
    {
      type: "paragraph",
      id: "req-1",
      content: [{ type: "text", text: "Colliding paragraph id" }],
    },
    {
      type: "paragraph",
      id: longId,
      content: [{ type: "text", text: "Very long id first" }],
    },
  ]);
  const longCollisionDoc = makeDoc([
    {
      type: "paragraph",
      id: longId,
      content: [{ type: "text", text: "Very long id duplicate" }],
    },
  ]);

  const result = composeKdocDocuments([
    {
      sourceId: "m1",
      documentId: "mod-shared",
      document: sharedModule,
      headerSection: {
        type: "section",
        id: "hdr-1",
        content: [
          {
            type: "heading",
            id: "hdr-h1",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Module 1" }],
          },
        ],
      },
    },
    {
      sourceId: "m2",
      documentId: "mod-shared",
      document: sharedModule,
    },
    {
      sourceId: specialSource,
      documentId: "mod-other",
      document: otherSourceDoc,
    },
    {
      sourceId: "very-long-source-identifier-for-collision-check",
      documentId: "mod-long",
      document: longCollisionDoc,
    },
  ]);

  // Valid KDoc with flat top-level sections and zero duplicate or invalid IDs.
  const validated = validateKdocDocument(result.document);
  assert.equal(validated.ok, true);
  assert.equal(result.document.content[0]?.type, "section");
  assert.equal(result.document.content[0]?.id, "hdr-1");
  assert.equal(result.document.content[1]?.type, "section");
  assert.equal(result.document.content[1]?.id, "req-1");
  assert.equal(result.document.content[2]?.type, "section");
  for (const top of result.document.content) {
    assert.ok(top.id && KDOC_ID_RE.test(top.id));
    if (top.type === "section") {
      for (const child of top.content ?? []) {
        assert.notEqual(child.type, "section");
      }
    }
  }

  // First occurrence keeps original id; collisions get deterministic valid namespaced ids.
  assert.equal(result.sourceMap.bySourceKey["m1::req-1"], "req-1");
  assert.equal(result.sourceMap.bySourceKey["m1::h-1"], "h-1");
  assert.equal(result.sourceMap.bySourceKey["m1::hdr-1"], "hdr-1");
  assert.equal(
    result.sourceMap.byCompositeId["hdr-1"]?.isSyntheticHeader,
    true,
  );

  const m2ReqId = result.sourceMap.bySourceKey["m2::req-1"];
  assert.equal(m2ReqId, "m2__req-1");
  assert.equal(
    result.sourceMap.byCompositeId[m2ReqId]?.originalBlockId,
    "req-1",
  );
  assert.equal(result.sourceMap.byCompositeId[m2ReqId]?.sourceId, "m2");

  const otherReqId = result.sourceMap.bySourceKey[`${specialSource}::req-1`];
  assert.ok(otherReqId && KDOC_ID_RE.test(otherReqId));
  assert.notEqual(otherReqId, "req-1");
  assert.notEqual(otherReqId, m2ReqId);

  const longFirst = result.sourceMap.bySourceKey[`${specialSource}::${longId}`];
  const longSecond =
    result.sourceMap.bySourceKey[
      `very-long-source-identifier-for-collision-check::${longId}`
    ];
  assert.equal(longFirst, longId);
  assert.ok(longSecond && KDOC_ID_RE.test(longSecond));
  assert.ok(longSecond.length <= 128);
  assert.notEqual(longSecond, longFirst);

  // Determinism across repeated runs.
  const rerun = composeKdocDocuments([
    {
      sourceId: "m1",
      documentId: "mod-shared",
      document: sharedModule,
      headerSection: {
        type: "section",
        id: "hdr-1",
        content: [
          {
            type: "heading",
            id: "hdr-h1",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Module 1" }],
          },
        ],
      },
    },
    {
      sourceId: "m2",
      documentId: "mod-shared",
      document: sharedModule,
    },
    {
      sourceId: specialSource,
      documentId: "mod-other",
      document: otherSourceDoc,
    },
    {
      sourceId: "very-long-source-identifier-for-collision-check",
      documentId: "mod-long",
      document: longCollisionDoc,
    },
  ]);
  assert.deepEqual(rerun.sourceMap, result.sourceMap);
  assert.deepEqual(rerun.document, result.document);

  // Round-trip decompose drops synthetic header and restores original IDs.
  const decomposed = decomposeKdocDocument(result.document, result.sourceMap);
  assert.equal(decomposed.ok, true);
  assert.equal(decomposed.unassignedBlockIds.length, 0);
  assert.deepEqual(decomposed.sources[0]?.document, sharedModule);
  assert.deepEqual(decomposed.sources[1]?.document, sharedModule);
  assert.deepEqual(decomposed.sources[2]?.document, otherSourceDoc);
  assert.deepEqual(decomposed.sources[3]?.document, longCollisionDoc);
  assert.equal(decomposed.sources[0]?.changed, false);
});

test("locks pinned revision and readOnly sources, applies headingOffset, and restores original heading levels losslessly", () => {
  const pinnedDoc = makeDoc([
    {
      type: "section",
      id: "pin-sec",
      content: [
        {
          type: "heading",
          id: "pin-h1",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Pinned title" }],
        },
        {
          type: "heading",
          id: "pin-h5",
          attrs: { level: 5 },
          content: [{ type: "text", text: "Deep pinned heading" }],
        },
      ],
    },
  ]);

  const editableDoc = makeDoc([
    {
      type: "section",
      id: "ed-sec",
      content: [
        {
          type: "heading",
          id: "ed-h2",
          attrs: { level: 2 },
          content: [{ type: "text", text: "Editable title" }],
        },
        {
          type: "heading",
          id: "ed-h5",
          attrs: { level: 5 },
          content: [{ type: "text", text: "Clamped heading" }],
        },
        {
          type: "paragraph",
          id: "ed-p1",
          content: [{ type: "text", text: "Original body" }],
        },
      ],
    },
  ]);

  const composed = composeKdocDocuments([
    {
      sourceId: "pinned",
      documentId: "doc-pinned",
      revision: 3,
      document: pinnedDoc,
      headerSection: {
        type: "section",
        id: "pin-hdr",
        content: [
          {
            type: "heading",
            id: "pin-hdr-h",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Pinned Header" }],
          },
        ],
      },
      headingOffset: 1,
    },
    {
      sourceId: "editable",
      documentId: "doc-editable",
      document: editableDoc,
      headingOffset: 2,
      blockPermissions: {
        blocks: {
          "ed-h2": { edit: false, delete: false, move: false },
        },
      },
    },
  ]);

  // Pinned source and its synthetic header are strictly locked readonly.
  assert.equal(composed.permissionPolicy.blocks?.["pin-hdr"], "readonly");
  assert.equal(composed.permissionPolicy.blocks?.["pin-sec"], "readonly");
  assert.equal(composed.permissionPolicy.blocks?.["pin-h1"], "readonly");

  // Headings offset with clamp(level + offset, 1, 6); synthetic header stays unshifted.
  assert.equal(composed.document.content[0]?.content?.[0]?.attrs?.level, 2);
  assert.equal(composed.document.content[1]?.content?.[0]?.attrs?.level, 2);
  assert.equal(composed.document.content[1]?.content?.[1]?.attrs?.level, 6);
  assert.equal(composed.document.content[2]?.content?.[0]?.attrs?.level, 4);
  assert.equal(composed.document.content[2]?.content?.[1]?.attrs?.level, 6);

  // Edit body paragraph in editable source and insert a new heading inside it.
  const edited = structuredClone(composed.document);
  edited.content[2].content![2].content = [
    { type: "text", text: "Updated body" },
  ];
  edited.content[2].content!.push({
    type: "heading",
    id: "new-h",
    attrs: { level: 5 },
    content: [{ type: "text", text: "New child heading" }],
  });

  const decomposed = decomposeKdocDocument(edited, composed.sourceMap, {
    baseDocuments: {
      pinned: pinnedDoc,
      editable: editableDoc,
    },
    validateWithPolicy: {
      editable: {
        blocks: {
          "ed-h2": { edit: false, delete: false, move: false },
        },
      },
    },
  });

  assert.equal(decomposed.ok, true);
  assert.equal(decomposed.sources[0]?.changed, false);
  assert.deepEqual(decomposed.sources[0]?.document, pinnedDoc);
  assert.equal(decomposed.sources[1]?.changed, true);
  assert.deepEqual(decomposed.sources[1]?.insertedBlockIds, ["new-h"]);
  // Clamped heading h5 -> h6 restores back to original h5!
  assert.equal(
    decomposed.sources[1]?.document.content[0]?.content?.[1]?.attrs?.level,
    5,
  );
  // Newly created heading reverses headingOffset (5 - 2 = 3).
  assert.equal(
    decomposed.sources[1]?.document.content[0]?.content?.[3]?.attrs?.level,
    3,
  );

  // Tampering with pinned source is caught by validateBlockPermissionChanges during decompose.
  const tampered = structuredClone(composed.document);
  tampered.content[1].content![0].content = [
    { type: "text", text: "Tampered pinned title" },
  ];
  const tamperResult = decomposeKdocDocument(tampered, composed.sourceMap, {
    baseDocuments: { pinned: pinnedDoc, editable: editableDoc },
  });
  assert.equal(tamperResult.ok, false);
  assert.equal(
    tamperResult.violations.some(
      (v) => v.blockId === "pin-h1" && v.code === "edit_forbidden",
    ),
    true,
  );
});

test("blocks cross-boundary drag/merge and enforces boundaryInsertPolicy and attachTo ownership", () => {
  const docA = makeDoc([
    {
      type: "section",
      id: "a-sec-1",
      content: [
        {
          type: "paragraph",
          id: "a-p1",
          content: [{ type: "text", text: "A1" }],
        },
      ],
    },
    {
      type: "section",
      id: "a-sec-2",
      content: [
        {
          type: "paragraph",
          id: "a-p2",
          content: [{ type: "text", text: "A2" }],
        },
      ],
    },
  ]);
  const docB = makeDoc([
    {
      type: "section",
      id: "b-sec-1",
      content: [
        {
          type: "paragraph",
          id: "b-p1",
          content: [{ type: "text", text: "B1" }],
        },
      ],
    },
  ]);

  const rejected = composeKdocDocuments(
    [
      { sourceId: "A", documentId: "doc-a", document: docA },
      { sourceId: "B", documentId: "doc-b", document: docB },
    ],
    { boundaryInsertPolicy: "reject" },
  );

  // canInsertAt blocks dragging a-sec-1 across B boundary and merging a-p1 into b-sec-1.
  const crossDrag = rejected.structureConstraint.canInsertAt?.({
    doc: rejected.document,
    parentType: "doc",
    parentId: null,
    parentPos: null,
    index: 3,
    candidateType: "section",
    candidateNode: rejected.document.content[0],
    source: "drop",
  });
  assert.equal(
    typeof crossDrag === "object" && crossDrag.allowed === false,
    true,
  );

  const crossMerge = rejected.structureConstraint.canInsertAt?.({
    doc: rejected.document,
    parentType: "section",
    parentId: "b-sec-1",
    parentPos: 0,
    index: 0,
    candidateType: "paragraph",
    candidateNode: rejected.document.content[0].content?.[0],
    source: "drop",
  });
  assert.equal(
    typeof crossMerge === "object" && crossMerge.allowed === false,
    true,
  );

  // New block at boundary between A and B is rejected under boundaryInsertPolicy="reject".
  const boundaryInsert = rejected.structureConstraint.canInsertAt?.({
    doc: rejected.document,
    parentType: "doc",
    parentId: null,
    parentPos: null,
    index: 2,
    candidateType: "paragraph",
    candidateNode: {
      type: "paragraph",
      id: "new-boundary",
      content: [{ type: "text", text: "x" }],
    },
    source: "menu",
  });
  assert.equal(
    typeof boundaryInsert === "object" && boundaryInsert.allowed === false,
    true,
  );

  // Interleaving top-level sections fails validateStructure.
  const interleaved = makeDoc([
    rejected.document.content[0],
    rejected.document.content[2],
    rejected.document.content[1],
  ]);
  const interleaveViolations =
    rejected.structureConstraint.validateStructure?.(interleaved) ?? [];
  assert.equal(
    interleaveViolations.some(
      (v) => v.code === "cross_boundary_move_forbidden",
    ),
    true,
  );

  // Cross-source child nesting (merge) fails validateStructure & decompose.
  const merged = structuredClone(rejected.document);
  merged.content[2].content!.push(merged.content[0].content!.pop()!);
  merged.content[0].content!.push({
    type: "paragraph",
    id: "a-filler",
    content: [{ type: "text", text: "filler" }],
  });
  const mergeViolations =
    rejected.structureConstraint.validateStructure?.(merged) ?? [];
  assert.equal(
    mergeViolations.some((v) => v.code === "cross_boundary_move_forbidden"),
    true,
  );

  // Decompose boundary insertion policies: internal -> auto assign; boundary -> attachTo / ambiguity / reject.
  const withInternalNew = structuredClone(rejected.document);
  withInternalNew.content.splice(1, 0, {
    type: "paragraph",
    id: "internal-new",
    content: [{ type: "text", text: "Inside A" }],
  });
  const internalRes = decomposeKdocDocument(
    withInternalNew,
    rejected.sourceMap,
  );
  assert.equal(internalRes.ok, true);
  assert.deepEqual(internalRes.sources[0]?.insertedBlockIds, ["internal-new"]);
  assert.deepEqual(internalRes.sources[1]?.insertedBlockIds, []);

  const withBoundaryNew = structuredClone(rejected.document);
  withBoundaryNew.content.splice(2, 0, {
    type: "paragraph",
    id: "boundary-new",
    content: [{ type: "text", text: "Between A and B" }],
  });

  // Both writable without explicit attachTo -> ambiguous rejection.
  const ambiguous = decomposeKdocDocument(withBoundaryNew, rejected.sourceMap);
  assert.equal(ambiguous.ok, false);
  assert.deepEqual(ambiguous.unassignedBlockIds, ["boundary-new"]);

  // Explicit attachTo: "reject" rejects.
  const explicitReject = decomposeKdocDocument(
    withBoundaryNew,
    rejected.sourceMap,
    { attachTo: "reject" },
  );
  assert.equal(explicitReject.ok, false);
  assert.deepEqual(explicitReject.unassignedBlockIds, ["boundary-new"]);

  // Explicit attachTo: "previous" assigns to A; "next" assigns to B.
  const prevRes = decomposeKdocDocument(withBoundaryNew, rejected.sourceMap, {
    attachTo: "previous",
  });
  assert.equal(prevRes.ok, true);
  assert.deepEqual(prevRes.sources[0]?.insertedBlockIds, ["boundary-new"]);

  const nextRes = decomposeKdocDocument(withBoundaryNew, rejected.sourceMap, {
    attachTo: "next",
  });
  assert.equal(nextRes.ok, true);
  assert.deepEqual(nextRes.sources[1]?.insertedBlockIds, ["boundary-new"]);

  // Default inference picks the unique allowed side based on insertAfter / insertBefore.
  const inferred = decomposeKdocDocument(withBoundaryNew, rejected.sourceMap, {
    baseDocuments: { A: docA, B: docB },
    validateWithPolicy: {
      A: { blocks: { "a-sec-2": { insertAfter: false } } },
      B: { blocks: { "b-sec-1": { insertBefore: true } } },
    },
  });
  assert.equal(inferred.ok, true);
  assert.deepEqual(inferred.sources[1]?.insertedBlockIds, ["boundary-new"]);
});

test("validateStructure accepts nested children inside a top-level synthetic headerSection while rejecting misplaced synthetic headers", () => {
  const composed = composeKdocDocuments([
    {
      sourceId: "live",
      documentId: "doc-live",
      headerSection: {
        type: "section",
        id: "hdr-live",
        content: [
          {
            type: "heading",
            id: "hdr-live-h",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Live Header" }],
          },
        ],
      },
      document: makeDoc([
        {
          type: "section",
          id: "req-1",
          content: [
            {
              type: "paragraph",
              id: "req-1-p",
              content: [{ type: "text", text: "Body" }],
            },
          ],
        },
      ]),
    },
  ]);

  const initialViolations =
    composed.structureConstraint.validateStructure?.(composed.document) ?? [];
  assert.deepEqual(initialViolations, []);

  // Moving the synthetic heading child out into a normal body section must still be rejected.
  const misplaced = structuredClone(composed.document);
  const movedChild = misplaced.content[0].content!.pop()!;
  misplaced.content[0].content!.push({
    type: "paragraph",
    id: "hdr-filler",
    content: [{ type: "text", text: "filler" }],
  });
  misplaced.content[1].content!.push(movedChild);
  const misplacedViolations =
    composed.structureConstraint.validateStructure?.(misplaced) ?? [];
  assert.equal(
    misplacedViolations.some((v) => v.code === "synthetic_header_misplaced"),
    true,
  );
});
